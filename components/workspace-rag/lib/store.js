/**
 * Workspace RAG — the workspace-local durable memory store.
 *
 * Every workspace owns its own store directory (default `<workspace>/.newmark-rag/`):
 *
 *   .newmark-rag/
 *     entries/<id>.json        active memory entries (one JSON document each)
 *     archive/<id>/<file>.json prior revisions kept on update / removal
 *     index.json               derived catalogue for inspection, never the source of truth
 *     .gitignore               keeps agent-local memory out of version control
 *
 * The store deliberately shares no path, index or helper with MemoryLab: MemoryLab's
 * `~/.Newmark/Memory Lab` is a global knowledge graph and stays untouched. This store
 * is scoped to one workspace root and only ever reads/writes below its own directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { RagIndex, normalizeText } from './rag.js';

export const STORE_VERSION = 1;
export const DEFAULT_STORE_DIR = '.newmark-rag';
export const ACTIVE_KINDS = ['note', 'decision', 'fact', 'procedure', 'reference'];
export const TURN_KIND = 'turn';

const MAX_TITLE = 200;
const MAX_CONTENT = 120000;
const MAX_SUMMARY = 6000;
const MAX_DETAILS = 60000;
const MAX_QUERY = 4000;
const MAX_TAGS = 30;
const MAX_TAG_LENGTH = 48;
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{4,79}$/;
const DIR_PATTERN = /^[A-Za-z0-9._-]+$/;

/** A stable failure carrying a machine code the model and tests can rely on. */
export class WorkspaceRagError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'WorkspaceRagError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.details === undefined ? {} : { details: this.details }),
    };
  }
}

function fail(code, message, details) {
  throw new WorkspaceRagError(code, message, details);
}

/** Validate the configured store directory: one relative path segment below the workspace. */
export function normalizeStoreDir(value) {
  const name = value === undefined || value === null || String(value).trim() === ''
    ? DEFAULT_STORE_DIR
    : String(value).trim();
  if (name === '.' || name === '..' || !DIR_PATTERN.test(name)) {
    fail('INVALID_STORE_DIR', 'The workspace RAG store directory must be a single relative folder name such as .newmark-rag.');
  }
  return name;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireText(value, code, label, { min = 1, max }) {
  if (typeof value !== 'string') fail(code, `${label} must be a string.`);
  const text = value.trim();
  if (text.length < min) fail(code, `${label} must not be empty.`);
  if (typeof max === 'number' && text.length > max) fail(code, `${label} may contain at most ${max} characters (got ${text.length}).`);
  return text;
}

function normalizeTitle(value) {
  return requireText(value, 'INVALID_TITLE', 'title', { min: 1, max: MAX_TITLE });
}

function normalizeContent(value, label = 'content') {
  return requireText(value, 'INVALID_CONTENT', label, { min: 1, max: MAX_CONTENT });
}

function normalizeKind(value, allowed, fallback) {
  if (value === undefined || value === null) return fallback;
  const kind = String(value).trim().toLowerCase();
  if (!allowed.includes(kind)) fail('INVALID_KIND', `kind must be one of: ${allowed.join(', ')}.`);
  return kind;
}

function normalizeTags(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) fail('INVALID_TAGS', 'tags must be an array of strings.');
  if (value.length > MAX_TAGS) fail('INVALID_TAGS', `tags may contain at most ${MAX_TAGS} entries.`);
  const seen = new Set();
  const tags = [];
  for (const raw of value) {
    if (typeof raw !== 'string') fail('INVALID_TAGS', 'each tag must be a string.');
    const tag = raw.trim().replace(/^#+/, '').trim();
    if (tag.length === 0 || tag.length > MAX_TAG_LENGTH) {
      fail('INVALID_TAGS', `each tag must contain 1-${MAX_TAG_LENGTH} characters.`);
    }
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

function clampInt(value, fallback, min, max) {
  const number = Number(value);
  if (value === undefined || value === null || value === '' || !Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function nowIso() {
  return new Date().toISOString();
}

function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx');
    fs.writeFileSync(fd, text, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temp, file);
  } catch (error) {
    try { if (fd !== undefined) fs.closeSync(fd); } catch { /* close best effort */ }
    try { fs.rmSync(temp, { force: true }); } catch { /* cleanup best effort */ }
    throw error;
  }
}

function generateId(existing) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const id = `m-${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`;
    if (!existing?.has(id) && !/\.tmp$/.test(id) && ID_PATTERN.test(id)) return id;
  }
  fail('ID_GENERATION_FAILED', 'Could not allocate a unique memory id.');
}

function validateLoadedEntry(raw, id) {
  if (!isPlainObject(raw)) return null;
  if (raw.id !== id || typeof raw.title !== 'string' || typeof raw.content !== 'string') return null;
  if (typeof raw.kind !== 'string' || typeof raw.revision !== 'number' || !Number.isFinite(raw.revision)) return null;
  if (!Array.isArray(raw.tags) || raw.tags.some((tag) => typeof tag !== 'string')) return null;
  return {
    version: STORE_VERSION,
    id: raw.id,
    title: raw.title,
    kind: raw.kind,
    tags: [...raw.tags],
    content: raw.content,
    revision: raw.revision,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    ...(isPlainObject(raw.source) || typeof raw.source === 'string' ? { source: raw.source } : {}),
  };
}

/** One workspace's RAG memory store. Instantiate with the resolved workspace root. */
export class WorkspaceRagStore {
  constructor(workspaceRoot, options = {}) {
    if (typeof workspaceRoot !== 'string' || workspaceRoot.trim().length === 0) {
      fail('INVALID_WORKSPACE', 'A workspace root directory is required for workspace RAG memory.');
    }
    this.workspace = path.resolve(workspaceRoot);
    this.dirName = normalizeStoreDir(options.dirName ?? options.storeDir);
    this.storeDir = path.join(this.workspace, this.dirName);
    this.entriesDir = path.join(this.storeDir, 'entries');
    this.archiveDir = path.join(this.storeDir, 'archive');
    this.indexFile = path.join(this.storeDir, 'index.json');
    this.gitignoreFile = path.join(this.storeDir, '.gitignore');
    this.#cache = null;
  }

  #cache;

  /** Relative path from the workspace root, using forward slashes. */
  relative(file) {
    return path.relative(this.workspace, file).split(path.sep).join('/');
  }

  fileFor(id) {
    return path.join(this.entriesDir, `${id}.json`);
  }

  ensureLayout() {
    fs.mkdirSync(this.entriesDir, { recursive: true });
    fs.mkdirSync(this.archiveDir, { recursive: true });
    if (!fs.existsSync(this.gitignoreFile)) {
      try {
        fs.writeFileSync(this.gitignoreFile, '*\n', 'utf8');
      } catch {
        // A pre-existing read-only file must not make a writable entries folder unusable.
      }
    }
  }

  #signature() {
    let names;
    try {
      names = fs.readdirSync(this.entriesDir).filter((name) => name.endsWith('.json')).sort();
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return '';
      throw error;
    }
    return names.map((name) => {
      let stat;
      try { stat = fs.statSync(path.join(this.entriesDir, name)); } catch { return `${name}:missing`; }
      return `${name}:${stat.size}:${stat.mtimeMs}`;
    }).join('|');
  }

  #loadState() {
    const signature = this.#signature();
    if (this.#cache !== null && this.#cache.signature === signature) return this.#cache;
    const entries = [];
    let skipped = 0;
    if (signature !== '') {
      let names;
      try {
        names = fs.readdirSync(this.entriesDir).filter((name) => name.endsWith('.json')).sort();
      } catch {
        names = [];
      }
      for (const name of names) {
        const id = name.slice(0, -'.json'.length);
        if (!ID_PATTERN.test(id)) { skipped += 1; continue; }
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(this.entriesDir, name), 'utf8'));
          const entry = validateLoadedEntry(raw, id);
          if (entry === null) { skipped += 1; continue; }
          entries.push(entry);
        } catch {
          skipped += 1;
        }
      }
    }
    const index = new RagIndex(entries);
    this.#cache = { signature, entries, skipped, index };
    return this.#cache;
  }

  #writeIndex(state) {
    const document = {
      version: STORE_VERSION,
      updatedAt: nowIso(),
      store: this.dirName,
      total: state.entries.length,
      ...(state.skipped > 0 ? { skipped: state.skipped } : {}),
      entries: state.entries
        .slice()
        .sort((left, right) => (right.updatedAt || '').localeCompare(left.updatedAt || '') || left.id.localeCompare(right.id))
        .map((entry) => ({
          id: entry.id,
          title: entry.title,
          kind: entry.kind,
          tags: entry.tags,
          revision: entry.revision,
          createdAt: entry.createdAt,
          updatedAt: entry.updatedAt,
        })),
    };
    writeFileAtomic(this.indexFile, JSON.stringify(document, null, 2));
  }

  #refreshAndVerify(expectedId, expectedRevision, expectedContent) {
    this.#cache = null;
    const state = this.#loadState();
    const stored = state.entries.find((entry) => entry.id === expectedId);
    if (stored === undefined || stored.revision !== expectedRevision || stored.content !== expectedContent) {
      fail('WRITE_VERIFY_FAILED', `The workspace RAG store did not read back entry ${expectedId} revision ${expectedRevision} after writing.`);
    }
    this.#writeIndex(state);
    return state;
  }

  #readRawEntry(id) {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
      fail('INVALID_ID', 'A valid memory id is required.');
    }
    const file = this.fileFor(id);
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error?.code === 'ENOENT') fail('NOT_FOUND', `Workspace memory entry not found: ${id}`);
      fail('STORE_READ_FAILED', `Could not read workspace memory entry ${id}: ${error?.message ?? error}`);
    }
    let raw;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      fail('STORE_CORRUPT', `Workspace memory entry ${id} is not valid JSON: ${error?.message ?? error}`);
    }
    const entry = validateLoadedEntry(raw, id);
    if (entry === null) fail('STORE_CORRUPT', `Workspace memory entry ${id} has an invalid shape.`);
    return entry;
  }

  #archive(entry, reason) {
    const stamp = nowIso().replace(/[:.]/g, '-');
    const dir = path.join(this.archiveDir, entry.id);
    const file = path.join(dir, `r${entry.revision}-${stamp}-${randomBytes(2).toString('hex')}.json`);
    const payload = {
      ...entry,
      archivedAt: nowIso(),
      ...(reason === undefined ? {} : { archiveReason: String(reason) }),
    };
    writeFileAtomic(file, JSON.stringify(payload, null, 2));
    return file;
  }

  #writeNewEntry(entry, stateBefore) {
    this.ensureLayout();
    writeFileAtomic(this.fileFor(entry.id), JSON.stringify(entry, null, 2));
    return this.#refreshAndVerify(entry.id, entry.revision, entry.content);
  }

  #writeUpdatedEntry(previous, next) {
    this.ensureLayout();
    const archiveFile = this.#archive(previous, 'superseded');
    writeFileAtomic(this.fileFor(next.id), JSON.stringify(next, null, 2));
    const state = this.#refreshAndVerify(next.id, next.revision, next.content);
    return { state, archiveFile };
  }

  /**
   * Active memory: create a new entry, or update an existing one by id.
   * Updating can replace title/content/kind/tags or append to content.
   */
  remember(input = {}) {
    if (!isPlainObject(input)) fail('INVALID_INPUT', 'remember expects an object.');
    const requestedId = input.id === undefined || input.id === null || input.id === '' ? null : String(input.id).trim();
    if (requestedId !== null) {
      const previous = this.#readRawEntry(requestedId);
      const hasTitle = input.title !== undefined;
      const hasContent = input.content !== undefined;
      const hasKind = input.kind !== undefined;
      const hasTags = input.tags !== undefined;
      const append = input.append === true;
      if (!hasTitle && !hasContent && !hasKind && !hasTags) {
        fail('INVALID_INPUT', 'Updating a memory entry needs at least one of title, content, kind or tags.');
      }
      if (append && !hasContent) fail('INVALID_INPUT', 'append: true requires content.');
      const expected = input.expected_revision ?? input.expectedRevision;
      if (expected !== undefined && expected !== null && Number(expected) !== previous.revision) {
        fail('REVISION_CONFLICT', `Memory ${requestedId} is at revision ${previous.revision}, not ${expected}.`, {
          id: requestedId,
          currentRevision: previous.revision,
          expectedRevision: Number(expected),
        });
      }
      const title = hasTitle ? normalizeTitle(input.title) : previous.title;
      let body = previous.content;
      if (hasContent) {
        const nextContent = normalizeContent(input.content);
        body = append ? `${previous.content}\n\n${nextContent}` : nextContent;
      }
      const kind = hasKind ? normalizeKind(input.kind, ACTIVE_KINDS, previous.kind) : previous.kind;
      const tags = hasTags ? normalizeTags(input.tags) : previous.tags;
      const next = {
        ...previous,
        title,
        kind,
        tags,
        content: body,
        revision: previous.revision + 1,
        updatedAt: nowIso(),
      };
      const { state, archiveFile } = this.#writeUpdatedEntry(previous, next);
      return {
        ok: true,
        action: 'updated',
        id: next.id,
        title: next.title,
        kind: next.kind,
        tags: next.tags,
        revision: next.revision,
        updatedAt: next.updatedAt,
        path: this.relative(this.fileFor(next.id)),
        archived: this.relative(archiveFile),
        total: state.entries.length,
        verified: true,
      };
    }
    const stateBefore = this.#loadState();
    const title = normalizeTitle(input.title);
    const body = normalizeContent(input.content);
    const kind = normalizeKind(input.kind, ACTIVE_KINDS, 'note');
    const tags = normalizeTags(input.tags);
    const existingIds = new Set(stateBefore.entries.map((entry) => entry.id));
    const id = generateId(existingIds);
    const timestamp = nowIso();
    const entry = {
      version: STORE_VERSION,
      id,
      title,
      kind,
      tags,
      content: body,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      source: { kind: 'workspace_rag_remember' },
    };
    const state = this.#writeNewEntry(entry, stateBefore);
    return {
      ok: true,
      action: 'created',
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      tags: entry.tags,
      revision: entry.revision,
      updatedAt: entry.updatedAt,
      path: this.relative(this.fileFor(entry.id)),
      total: state.entries.length,
      verified: true,
    };
  }

  /**
   * Mandatory closing write-back: record one turn's summary. Idempotent per
   * (sessionId, turn): repeated checkpoints update the same turn entry rather than
   * creating duplicates. auto=true marks a deterministic fallback record.
   */
  checkpoint(input = {}) {
    if (!isPlainObject(input)) fail('INVALID_INPUT', 'checkpoint expects an object.');
    const summary = requireText(input.summary, 'INVALID_SUMMARY', 'summary', { min: 1, max: MAX_SUMMARY });
    let details = '';
    if (input.details !== undefined && input.details !== null) {
      if (typeof input.details !== 'string') fail('INVALID_DETAILS', 'details must be a string.');
      const trimmed = input.details.trim();
      if (trimmed.length > MAX_DETAILS) fail('INVALID_DETAILS', `details may contain at most ${MAX_DETAILS} characters (got ${trimmed.length}).`);
      details = trimmed;
    }
    const hasTags = input.tags !== undefined;
    const tags = hasTags ? normalizeTags(input.tags) : undefined;
    const auto = input.auto === true;
    const sessionIdRaw = input.sessionId ?? input.session_id;
    const sessionId = sessionIdRaw === undefined || sessionIdRaw === null || String(sessionIdRaw).trim() === ''
      ? undefined
      : String(sessionIdRaw).trim();
    if (sessionId !== undefined && sessionId.length > 300) fail('INVALID_SESSION', 'session id is too long.');
    const turnRaw = input.turn;
    let turn;
    if (turnRaw !== undefined && turnRaw !== null) {
      if (!Number.isFinite(Number(turnRaw))) fail('INVALID_TURN', 'turn must be a finite number.');
      turn = Math.floor(Number(turnRaw));
    }
    const firstLine = summary.split(/\r?\n/)[0].trim();
    const prefix = turn === undefined ? 'Checkpoint' : `Turn ${turn}`;
    const title = `${prefix}: ${firstLine.length > 120 ? firstLine.slice(0, 120) + '…' : firstLine}`;
    const content = `## Summary\n${summary}${details.length > 0 ? `\n\n## Details\n${details}` : ''}`;
    const stateBefore = this.#loadState();
    const existing = sessionId !== undefined && turn !== undefined
      ? stateBefore.entries.find((entry) =>
        entry.kind === TURN_KIND &&
        entry.source?.sessionId === sessionId &&
        entry.source?.turn === turn)
      : undefined;
    const timestamp = nowIso();
    if (existing !== undefined) {
      const source = {
        kind: 'workspace-rag-checkpoint',
        sessionId,
        turn,
        ...(auto || existing.source?.auto === true ? { auto: true } : {}),
      };
      const next = {
        ...existing,
        title: title.slice(0, MAX_TITLE),
        tags: tags !== undefined ? tags : existing.tags,
        content,
        revision: existing.revision + 1,
        updatedAt: timestamp,
        source,
      };
      const { state, archiveFile } = this.#writeUpdatedEntry(existing, next);
      return {
        ok: true,
        action: 'updated',
        id: next.id,
        revision: next.revision,
        updatedAt: next.updatedAt,
        kind: TURN_KIND,
        turn,
        session_id: sessionId,
        ...(source.auto === true ? { auto: true } : {}),
        path: this.relative(this.fileFor(next.id)),
        archived: this.relative(archiveFile),
        total: state.entries.length,
        verified: true,
      };
    }
    const id = generateId(new Set(stateBefore.entries.map((entry) => entry.id)));
    const source = {
      kind: 'workspace-rag-checkpoint',
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(turn === undefined ? {} : { turn }),
      ...(auto ? { auto: true } : {}),
    };
    const entry = {
      version: STORE_VERSION,
      id,
      title: title.slice(0, MAX_TITLE),
      kind: TURN_KIND,
      tags: tags ?? [],
      content,
      revision: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      source,
    };
    const state = this.#writeNewEntry(entry, stateBefore);
    return {
      ok: true,
      action: 'created',
      id: entry.id,
      revision: entry.revision,
      updatedAt: entry.updatedAt,
      kind: TURN_KIND,
      ...(turn === undefined ? {} : { turn }),
      ...(sessionId === undefined ? {} : { session_id: sessionId }),
      ...(auto ? { auto: true } : {}),
      path: this.relative(this.fileFor(entry.id)),
      total: state.entries.length,
      verified: true,
    };
  }

  /** Archive and remove one obsolete entry. */
  forget(input = {}) {
    if (!isPlainObject(input)) fail('INVALID_INPUT', 'forget expects an object.');
    const id = typeof input.id === 'string' ? input.id.trim() : '';
    if (id === '') fail('INVALID_ID', 'forget requires an entry id.');
    const previous = this.#readRawEntry(id);
    const archiveFile = this.#archive(previous, input.reason ?? 'forgotten');
    try {
      fs.rmSync(this.fileFor(id), { force: false });
    } catch (error) {
      if (error?.code !== 'ENOENT') fail('STORE_WRITE_FAILED', `Could not remove workspace memory entry ${id}: ${error?.message ?? error}`);
    }
    this.#cache = null;
    const state = this.#loadState();
    if (state.entries.some((entry) => entry.id === id)) {
      fail('DELETE_VERIFY_FAILED', `Workspace memory entry ${id} was still present after removal.`);
    }
    this.#writeIndex(state);
    return {
      ok: true,
      action: 'removed',
      id,
      archived: this.relative(archiveFile),
      total: state.entries.length,
      verified: true,
    };
  }

  /** Read one entry (by id) or the bounded catalogue (without id). */
  read(input = {}) {
    if (!isPlainObject(input)) fail('INVALID_INPUT', 'read expects an object.');
    const id = input.id === undefined || input.id === null ? '' : String(input.id).trim();
    if (id !== '') {
      const entry = this.#readRawEntry(id);
      return {
        ok: true,
        root: this.workspace,
        store: this.storeDir,
        path: this.relative(this.fileFor(entry.id)),
        entry,
      };
    }
    const limit = clampInt(input.limit, 20, 1, 100);
    const offset = clampInt(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const state = this.#loadState();
    const sorted = state.entries.slice().sort((left, right) =>
      (right.updatedAt || '').localeCompare(left.updatedAt || '') || left.id.localeCompare(right.id));
    const slice = sorted.slice(offset, offset + limit).map((entry) => ({
      id: entry.id,
      title: entry.title,
      kind: entry.kind,
      tags: entry.tags,
      revision: entry.revision,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      chars: entry.content.length,
      ...(typeof entry.source?.sessionId === 'string' ? { session_id: entry.source.sessionId } : {}),
      ...(typeof entry.source?.turn === 'number' ? { turn: entry.source.turn } : {}),
    }));
    return {
      ok: true,
      root: this.workspace,
      store: this.storeDir,
      total: sorted.length,
      offset,
      limit,
      entries: slice,
      omitted: {
        before: Math.min(offset, sorted.length),
        after: Math.max(0, sorted.length - offset - slice.length),
      },
    };
  }

  /** Active query: rank passages from the workspace memory store. */
  query(input = {}) {
    if (!isPlainObject(input)) fail('INVALID_INPUT', 'query expects an object.');
    const rawQuery = typeof input.query === 'string' ? input.query.trim() : '';
    if (rawQuery.length === 0) fail('INVALID_QUERY', 'A workspace memory query string is required.');
    if (rawQuery.length > MAX_QUERY) fail('INVALID_QUERY', `A workspace memory query may contain at most ${MAX_QUERY} characters.`);
    const limit = clampInt(input.limit, 5, 1, 12);
    const maxChars = clampInt(input.maxChars ?? input.max_chars, 4000, 100, 20000);
    const maxPerEntry = clampInt(input.maxPerEntry ?? input.max_per_entry, 2, 1, 5);
    const state = this.#loadState();
    const result = state.index.search(rawQuery, {
      limit,
      maxChars,
      maxPerEntry,
      kind: input.kind,
      tags: input.tags,
      storeLabel: this.dirName,
    });
    return {
      ok: true,
      root: this.workspace,
      store: this.storeDir,
      query: rawQuery,
      terms: result.terms,
      matches: result.matches,
      budget: result.budget,
      total_entries: state.entries.length,
      ...(state.skipped > 0 ? { skipped_entries: state.skipped } : {}),
    };
  }

  /** Derived statistics for diagnosis and gates. */
  snapshot() {
    const state = this.#loadState();
    const kinds = {};
    for (const entry of state.entries) kinds[entry.kind] = (kinds[entry.kind] ?? 0) + 1;
    return {
      workspace: this.workspace,
      store: this.storeDir,
      dirName: this.dirName,
      entries: state.entries.length,
      skipped: state.skipped,
      chunks: state.index.chunks.length,
      chars: state.index.totalChars,
      kinds,
      layout: this.relative(this.storeDir),
    };
  }
}

export { normalizeText };
