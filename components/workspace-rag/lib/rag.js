/**
 * Workspace RAG — pure text chunking, tokenisation and lexical retrieval.
 *
 * This module is deliberately independent of MemoryLab: it is a small, self-contained
 * bigram/word index over the workspace-local memory entries, with no shared store,
 * index cache or helper from the global Memory Lab. It keeps CJK bigrams so Chinese
 * queries retrieve without a segmentation service, and uses ASCII word tokens for
 * identifiers, paths and English prose. Scoring is a local BM25-style term score
 * with title/tag boosts and an exact-phrase bonus; every score is reproducible from
 * the entry text alone.
 */

const CJK_RUN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g;
const ASCII_TOKEN = /[a-z0-9_]+/g;
const OTHER_WORD = /[\p{L}\p{N}]+/gu;

/** Conversational filler that is down-weighted only when the query has a specific term. */
const STOP_TERMS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'will', 'what', 'when',
  'how', 'are', 'was', 'were', 'you', 'your', 'can', 'not', 'but', 'has', 'had', 'into',
  'about', 'over', 'then', 'than', 'them', 'they', 'its', 'our', 'use', 'using',
  '一下', '我们', '这个', '那个', '可以', '需要', '怎么', '什么', '没有', '已经', '就是',
  '还是', '但是', '如果', '因为', '所以', '帮我', '请问', '是否', '现在', '一个', '一些',
  '这里', '那里', '时候', '看看', '工作', '内容', '问题', '处理', '整理', '确认', '继续',
  '刚才', '刚刚', '之前', '上次', '前面', '顺便', '觉得', '今天', '明天', '昨天', '哪里',
]);

const PASSAGE_CHARS = 700;
const PASSAGE_OVERLAP = 80;
const BM25_K1 = 1.2;
const BM25_B = 0.75;
const RELATIVE_SCORE_FLOOR = 0.15;

/** NFKC + lowercase, the canonical form used by query and document matching. */
export function normalizeText(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase();
}

function asciiTokens(normalized) {
  const out = [];
  for (const match of normalized.matchAll(ASCII_TOKEN)) {
    if (match[0].length >= 2) out.push(match[0]);
  }
  return out;
}

function cjkRuns(normalized) {
  const out = [];
  for (const match of normalized.matchAll(CJK_RUN)) out.push(match[0]);
  return out;
}

/** Tokens stored in the index: ASCII words, CJK unigrams + bigrams, other-script words. */
export function documentTokens(text) {
  const normalized = normalizeText(text);
  const tokens = [...asciiTokens(normalized)];
  for (const run of cjkRuns(normalized)) {
    for (let index = 0; index < run.length; index += 1) {
      tokens.push(run[index]);
      if (index + 1 < run.length) tokens.push(run.slice(index, index + 2));
    }
  }
  const remainder = normalized.replace(ASCII_TOKEN, ' ').replace(CJK_RUN, ' ');
  for (const match of remainder.matchAll(OTHER_WORD)) {
    if (match[0].length >= 2) tokens.push(match[0]);
  }
  return tokens;
}

/**
 * Query terms with their base weights. A single CJK character stays a unigram; any
 * longer CJK run contributes its overlapping bigrams. Stop terms remain available
 * for a query made only of fillers, but are down-weighted once a specific term exists.
 */
export function queryTerms(query) {
  const normalized = normalizeText(query);
  const terms = new Set();
  for (const token of asciiTokens(normalized)) terms.add(token);
  for (const run of cjkRuns(normalized)) {
    if (run.length === 1) {
      terms.add(run);
      continue;
    }
    for (let index = 0; index + 1 < run.length; index += 1) terms.add(run.slice(index, index + 2));
  }
  const remainder = normalized.replace(ASCII_TOKEN, ' ').replace(CJK_RUN, ' ');
  for (const match of remainder.matchAll(OTHER_WORD)) {
    if (match[0].length >= 2) terms.add(match[0]);
  }
  const list = [...terms];
  const hasSpecific = list.some((term) => !STOP_TERMS.has(term));
  return list.map((term) => ({
    term,
    weight: hasSpecific && STOP_TERMS.has(term) ? 0.15 : 1,
    stop: STOP_TERMS.has(term),
  }));
}

/**
 * Split content into bounded, overlapping character passages. Boundaries prefer a
 * blank line, newline or sentence punctuation in the second half of the window so a
 * passage usually ends on a readable boundary; start/end are offsets in the
 * original content string and text === content.slice(start, end).
 */
export function chunkContent(content, { maxChars = PASSAGE_CHARS, overlap = PASSAGE_OVERLAP } = {}) {
  const text = String(content ?? '');
  const limit = Math.max(80, Math.floor(maxChars));
  const overlapChars = Math.max(0, Math.min(Math.floor(overlap), Math.floor(limit / 2)));
  if (text.length === 0) return [];
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + limit, text.length);
    if (end < text.length) {
      const floor = start + Math.max(1, Math.floor(limit * 0.55));
      for (const separator of ['\n\n', '\n', '。', '！', '？', '. ', '; ', '；', '，', ', ']) {
        const at = text.lastIndexOf(separator, end - 1);
        if (at >= floor) {
          end = at + separator.length;
          break;
        }
      }
    }
    if (end <= start) end = Math.min(start + limit, text.length);
    const raw = text.slice(start, end);
    const lead = raw.length - raw.trimStart().length;
    const tail = raw.length - raw.trimEnd().length;
    const trimmed = raw.trim();
    if (trimmed.length > 0) {
      chunks.push({ start: start + lead, end: end - tail, text: trimmed });
    }
    if (end >= text.length) break;
    const next = end - overlapChars;
    start = next > start ? next : end;
  }
  return chunks;
}

/** One indexed chunk. */
function addTerm(counts, term, amount) {
  counts.set(term, (counts.get(term) ?? 0) + amount);
}

/**
 * In-memory lexical index over the active entries of one workspace store.
 * Built from plain entry objects; never persisted as a cache outside the store.
 */
export class RagIndex {
  constructor(entries, options = {}) {
    this.chunkChars = options.chunkChars ?? PASSAGE_CHARS;
    this.chunks = [];
    this.postings = new Map();
    this.documentFreq = new Map();
    this.totalEntries = entries.length;
    this.totalChars = 0;
    this.avgLength = 1;

    for (const entry of entries) {
      const chunks = chunkContent(entry.content, { maxChars: this.chunkChars });
      this.totalChars += entry.content.length;
      const titleCounts = new Map();
      for (const token of documentTokens(entry.title ?? '')) addTerm(titleCounts, token, 2);
      const tagCounts = new Map();
      for (const token of documentTokens((entry.tags ?? []).join(' '))) addTerm(tagCounts, token, 2);
      for (const chunk of chunks) {
        const counts = new Map(titleCounts);
        for (const [token, value] of tagCounts) counts.set(token, (counts.get(token) ?? 0) + value);
        let contentLength = 0;
        const contentLower = chunk.text.toLowerCase();
        for (const token of documentTokens(chunk.text)) {
          addTerm(counts, token, 1);
          contentLength += 1;
        }
        if (contentLength === 0) continue;
        const index = this.chunks.length;
        this.chunks.push({
          entryId: entry.id,
          title: entry.title,
          kind: entry.kind,
          tags: entry.tags ?? [],
          revision: entry.revision,
          updatedAt: entry.updatedAt,
          start: chunk.start,
          end: chunk.end,
          text: chunk.text,
          contentLower,
          length: contentLength,
        });
        for (const [token, frequency] of counts) {
          let posting = this.postings.get(token);
          if (!posting) {
            posting = new Map();
            this.postings.set(token, posting);
          }
          posting.set(index, frequency);
          this.documentFreq.set(token, (this.documentFreq.get(token) ?? 0) + 1);
        }
      }
    }
    if (this.chunks.length > 0) {
      let total = 0;
      for (const chunk of this.chunks) total += chunk.length;
      this.avgLength = total / this.chunks.length;
    }
  }

  idf(term) {
    const total = this.chunks.length;
    const df = this.documentFreq.get(term) ?? 0;
    if (total === 0 || df === 0) return 0;
    return Math.log(1 + (total - df + 0.5) / (df + 0.5));
  }

  /**
   * Rank passages against a query. Filters are optional: kind (string or string[]) and
   * tags (all listed tags must match, case-insensitively). Selection caps passages per
   * entry and respects maxChars; results are ordered by score, then recency, then id.
   */
  search(query, { limit = 5, maxChars = 4000, kind, tags, maxPerEntry = 2, storeLabel = '.newmark-rag' } = {}) {
    const normalizedQuery = normalizeText(query).trim();
    const terms = queryTerms(query);
    const safeLimit = Math.min(12, Math.max(1, Math.floor(Number(limit) || 5)));
    const budget = Math.max(100, Math.floor(Number(maxChars) || 4000));
    const kindFilter = kind === undefined || kind === null || kind === ''
      ? null
      : new Set((Array.isArray(kind) ? kind : [kind]).map((value) => String(value)));
    const tagFilter = Array.isArray(tags) && tags.length > 0
      ? tags.map((value) => String(value).trim().toLowerCase()).filter(Boolean)
      : null;

    const emptyBudget = {
      limit: safeLimit,
      max_chars: budget,
      used_chars: 0,
      remaining_chars: budget,
      total_entries: this.totalEntries,
      total_chunks: this.chunks.length,
      scanned_chars: this.totalChars,
      matched_candidates: 0,
      stop_reason: 'empty',
      truncated: false,
    };
    if (this.chunks.length === 0 || terms.length === 0 || normalizedQuery.length === 0) {
      return { terms: terms.map((item) => item.term), matches: [], budget: emptyBudget };
    }

    const nonStop = terms.filter((item) => !item.stop);
    const specificCount = nonStop.length;
    const queryTermInfo = terms.map((item) => ({
      ...item,
      idf: this.idf(item.term),
      posting: this.postings.get(item.term),
    }));
    const usable = queryTermInfo.filter((item) => item.idf > 0 && item.posting);
    if (usable.length === 0) {
      return { terms: terms.map((item) => item.term), matches: [], budget: { ...emptyBudget, stop_reason: 'no_term_match' } };
    }
    const maxIdf = Math.max(...usable.map((item) => item.idf));

    const candidates = [];
    for (let index = 0; index < this.chunks.length; index += 1) {
      const chunk = this.chunks[index];
      if (kindFilter && !kindFilter.has(chunk.kind)) continue;
      if (tagFilter) {
        const own = new Set(chunk.tags.map((tag) => String(tag).toLowerCase()));
        if (!tagFilter.every((tag) => own.has(tag))) continue;
      }
      let score = 0;
      const matched = [];
      let specificMatched = 0;
      for (const item of usable) {
        const frequency = item.posting.get(index);
        if (frequency === undefined) continue;
        matched.push(item.term);
        if (!item.stop) specificMatched += 1;
        const norm = BM25_K1 * (1 - BM25_B + BM25_B * (chunk.length / this.avgLength));
        score += item.weight * item.idf * ((frequency * (BM25_K1 + 1)) / (frequency + norm));
      }
      if (score <= 0 || matched.length === 0) continue;
      if (specificCount > 0 && specificMatched === 0) continue;
      if (specificCount > 1) score *= 0.7 + 0.3 * (specificMatched / specificCount);
      if (normalizedQuery.length >= 2 && chunk.contentLower.includes(normalizedQuery)) {
        score += 4 * maxIdf;
      }
      candidates.push({ index, chunk, score, matched });
    }
    if (candidates.length === 0) {
      return { terms: terms.map((item) => item.term), matches: [], budget: { ...emptyBudget, stop_reason: 'no_match' } };
    }
    candidates.sort((left, right) =>
      right.score - left.score ||
      (right.chunk.updatedAt || '').localeCompare(left.chunk.updatedAt || '') ||
      left.chunk.entryId.localeCompare(right.chunk.entryId) ||
      left.chunk.start - right.chunk.start);
    const best = candidates[0].score;
    const floor = best * RELATIVE_SCORE_FLOOR;
    const perEntry = new Map();
    const selected = [];
    let used = 0;
    let stopReason = null;
    for (const candidate of candidates) {
      if (selected.length >= safeLimit) { stopReason = 'limit'; break; }
      if (candidate.score < floor) { stopReason = 'floor'; break; }
      const count = perEntry.get(candidate.chunk.entryId) ?? 0;
      if (count >= maxPerEntry) continue;
      const remaining = budget - used;
      if (remaining <= 0) { stopReason = 'chars'; break; }
      const available = candidate.chunk.text.slice(0, remaining);
      if (available.length === 0) { stopReason = 'chars'; break; }
      const truncated = available.length < candidate.chunk.text.length;
      perEntry.set(candidate.chunk.entryId, count + 1);
      used += available.length;
      selected.push({
        id: candidate.chunk.entryId,
        title: candidate.chunk.title,
        kind: candidate.chunk.kind,
        tags: candidate.chunk.tags,
        revision: candidate.chunk.revision,
        updatedAt: candidate.chunk.updatedAt,
        score: Number(candidate.score.toFixed(4)),
        matched: candidate.matched,
        excerpt: available,
        truncated,
        source: {
          path: `${storeLabel}/entries/${candidate.chunk.entryId}.json`,
          start: candidate.chunk.start,
          end: candidate.chunk.start + available.length,
          chars: candidate.chunk.text.length,
        },
      });
      if (truncated) { stopReason = 'chars'; break; }
    }
    const exhausted = selected.length === candidates.length;
    return {
      terms: terms.map((item) => item.term),
      matches: selected,
      budget: {
        limit: safeLimit,
        max_chars: budget,
        used_chars: used,
        remaining_chars: budget - used,
        total_entries: this.totalEntries,
        total_chunks: this.chunks.length,
        scanned_chars: this.totalChars,
        matched_candidates: candidates.length,
        stop_reason: stopReason ?? (exhausted ? 'exhausted' : 'limit'),
        truncated: selected.length < candidates.length || selected.some((match) => match.truncated),
      },
    };
  }
}
