import fs from 'node:fs';
import path from 'node:path';

const PASSAGE_CHARS = 1000;
const PASSAGE_OVERLAP = 160;

function indexDocument(file, content, sourcePath, revision, postings) {
  const passages = [];
  for (let start = 0; start < content.length;) {
    let end = Math.min(start + PASSAGE_CHARS, content.length);
    if (end < content.length) {
      const line = content.lastIndexOf('\n', end - 1);
      if (line > start + PASSAGE_CHARS / 2) end = line + 1;
    }
    const excerpt = content.slice(start, end);
    const lower = excerpt.toLowerCase();
    const grams = new Set();
    for (let at = 0; at + 1 < lower.length; at += 1) grams.add(lower.slice(at, at + 2));
    const passage = { file, start, excerpt, lower, grams };
    passages.push(passage);
    for (const gram of grams) {
      if (!postings.has(gram)) postings.set(gram, new Set());
      postings.get(gram).add(passage);
    }
    if (end === content.length) break;
    start = end - PASSAGE_OVERLAP;
  }
  return { sourcePath, revision, chars: content.length, passages };
}

/** A process-local derivative of the registered Markdown, refreshed at query time. */
export class MemoryPassageIndex {
  #documents = new Map();
  #postings = new Map();

  #remove(file) {
    for (const passage of this.#documents.get(file)?.passages ?? []) {
      for (const gram of passage.grams) {
        const posting = this.#postings.get(gram);
        posting.delete(passage);
        if (!posting.size) this.#postings.delete(gram);
      }
    }
    this.#documents.delete(file);
  }

  refresh(root, files) {
    const current = new Set(files);
    for (const file of this.#documents.keys()) if (!current.has(file)) this.#remove(file);
    if (!current.size) return;
    let realRoot;
    try {
      realRoot = fs.realpathSync(root);
    } catch {
      for (const file of current) this.#remove(file);
      return;
    }
    for (const file of current) {
      try {
        const real = fs.realpathSync(file);
        const relative = path.relative(realRoot, real);
        if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
          this.#remove(file);
          continue;
        }
        const stat = fs.statSync(real, { bigint: true });
        if (!stat.isFile()) {
          this.#remove(file);
          continue;
        }
        const revision = [real, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('|');
        if (this.#documents.get(file)?.revision === revision) continue;
        this.#remove(file);
        const content = fs.readFileSync(real, 'utf8');
        const sourcePath = path.relative(root, file).split(path.sep).join('/');
        this.#documents.set(file, indexDocument(file, content, sourcePath, revision, this.#postings));
      } catch {
        this.#remove(file);
      }
    }
  }

  get(file) {
    return this.#documents.get(file);
  }

  matching(query, terms) {
    const matches = new Set();
    for (const term of [query, ...terms]) {
      if (term.length < 2) continue;
      // Every substring hit contains all its bigrams. Use the smallest posting to
      // shortlist passages, then let the caller score exact substring hits.
      let smallest;
      for (let at = 0; at + 1 < term.length; at += 1) {
        const posting = this.#postings.get(term.slice(at, at + 2));
        if (!posting) {
          smallest = undefined;
          break;
        }
        if (!smallest || posting.size < smallest.size) smallest = posting;
      }
      for (const passage of smallest ?? []) matches.add(passage);
    }
    const byFile = new Map();
    for (const passage of matches) {
      if (!byFile.has(passage.file)) byFile.set(passage.file, []);
      byFile.get(passage.file).push(passage);
    }
    return byFile;
  }
}
