/**
 * Workspace RAG — pure text chunking, tokenisation and lexical retrieval.
 *
 * This module is deliberately independent of MemoryLab: it is a small, self-contained
 * lexical index over the workspace-local memory entries, with no shared store, index
 * cache or helper from the global Memory Lab. Documents keep CJK unigrams/bigrams for
 * substring recall plus longer segmented words. Queries use the runtime's built-in
 * ICU word segmenter (Intl.Segmenter, no external dependency or network service) to
 * avoid cross-word noise bigrams, with a functional-character splitter and the old
 * bigram scheme as fallback when no segmenter exists. ASCII word tokens cover
 * identifiers, paths and English prose. Scoring is a local BM25-style term score with
 * title/tag boosts and an exact-phrase bonus; every score is reproducible from the
 * entry text alone.
 */

const CJK_RUN = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/g;
const ASCII_TOKEN = /[a-z0-9_]+/g;
const OTHER_WORD = /[\p{L}\p{N}]+/gu;

/**
 * Conversational filler. When a query has at least one specific term, filler gets
 * weight 0 and is excluded from scoring (it used to keep 0.15, which still let common
 * function words contribute noise). A stop-only query keeps weight 1 so short
 * conversational searches remain usable. English reasoning boilerplate is included
 * because autonomous recall derives its query from the model's own thinking text.
 */
const STOP_TERMS = new Set([
  'the', 'and', 'for', 'with', 'this', 'that', 'from', 'have', 'will', 'what', 'when',
  'how', 'are', 'was', 'were', 'you', 'your', 'can', 'not', 'but', 'has', 'had', 'into',
  'about', 'over', 'then', 'than', 'them', 'they', 'its', 'our', 'use', 'using',
  'should', 'could', 'would', 'might', 'must', 'may', 'need', 'needs', 'needed', 'now',
  'just', 'also', 'only', 'very', 'really', 'maybe', 'perhaps', 'please', 'let', 'lets',
  'okay', 'well', 'think', 'thinking', 'thought', 'know', 'want', 'wants', 'like', 'make',
  'made', 'get', 'got', 'see', 'seen', 'look', 'looking', 'check', 'checking', 'first',
  'next', 'actually', 'basically', 'simply', 'probably', 'likely', 'instead', 'still',
  'already', 'even', 'much', 'many', 'most', 'such', 'same', 'other', 'another', 'each',
  'every', 'both', 'either', 'neither', 'because', 'since', 'while', 'although', 'though',
  'however', 'therefore', 'thus', 'hence', 'yet', 'etc', 'ok', 'yes', 'yeah', 'hey',
  'something', 'anything', 'nothing', 'everything', 'thing', 'things', 'way', 'ways',
  'right', 'sure', 'good', 'better', 'best', 'try', 'trying', 'go', 'going', 'do', 'does',
  'did', 'done', 'doing', 'is', 'am', 'be', 'been', 'being', 'to', 'of', 'in', 'on', 'at',
  'as', 'by', 'or', 'if', 'it', 'we', 'he', 'she', 'me', 'my', 'we', 'us', 'so', 'no',
  '一下', '我们', '你们', '他们', '这个', '那个', '这些', '那些', '可以', '需要', '怎么',
  '什么', '没有', '已经', '就是', '还是', '但是', '如果', '因为', '所以', '帮我', '请问',
  '是否', '现在', '一个', '一些', '这里', '那里', '时候', '看看', '工作', '内容', '问题',
  '处理', '整理', '确认', '继续', '刚才', '刚刚', '之前', '上次', '前面', '顺便', '觉得',
  '今天', '明天', '昨天', '哪里', '应该', '能够', '可能', '必须', '一定', '直接', '真正',
  '具体', '一般', '通常', '往往', '总是', '目前', '当前', '如今', '以前', '以后', '之后',
  '后来', '首先', '其次', '最后', '另外', '此外', '同时', '当时', '这时', '那时', '然后',
  '接着', '于是', '以及', '或者', '不过', '而且', '其实', '如何', '为何', '为什么', '哪些',
  '哪个', '多少', '有没有', '有关', '关于', '所有', '自己', '别人', '大家', '东西', '事情',
  '情况', '地方', '方面', '方式', '方法', '记得', '回忆', '回想', '思考', '考虑', '检查',
  '核对', '需要', '想要', '打算', '准备', '开始', '结束', '完成', '尝试', '比如', '例如',
]);

/**
 * CJK function characters that carry no topic signal on their own. They break a run
 * into content segments before fallback bigrams are formed, so pairs like 是实/时的/的吗
 * never become query terms. 时 is intentionally absent: keeping it lets adjacent
 * content characters 实+时 form the useful word 实时.
 */
const CJK_SINGLE_STOP = new Set([...'的了吗呢吧啊呀嘛么着过地得是而在和与及或并会被把对从到为以于之其这那哪个些等们我你他她它们就都也又很更最不要将已由至如若则却但且因所让给向跟上下里外前后中来去有没可需要能']);
for (const character of CJK_SINGLE_STOP) STOP_TERMS.add(character);

const CJK_ONLY = /^[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+$/;

/** Built-in ICU word segmentation when available; null falls back to the old bigram scheme. */
const CJK_WORD_SEGMENTER = (() => {
  try {
    return typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
      : null;
  } catch {
    return null;
  }
})();

/**
 * Split one CJK run into ICU word-like pieces. Returns null when no usable segmenter
 * exists so callers can keep the portable bigram fallback.
 */
function cjkWordParts(run) {
  if (CJK_WORD_SEGMENTER === null) return null;
  try {
    const parts = [];
    for (const piece of CJK_WORD_SEGMENTER.segment(run)) {
      if (piece.isWordLike === true && CJK_ONLY.test(piece.segment)) parts.push(piece.segment);
    }
    return parts.length > 0 ? parts : null;
  } catch {
    return null;
  }
}

/**
 * Noise-filtered units for one CJK run.
 *
 * ICU gives real word boundaries for most modern Chinese, so bigrams are no longer
 * formed across separate words (自动抓取关键词 => 自动/抓取/关键, never 动抓/取关/键词).
 * Consecutive single-character content words not attached to a recognized specific
 * word are kept as a fallback run (实+时 => 实时, 写+入 => 写入). Single-character
 * fragments that trail a recognized word (数据+库, 关键+词, 第二次+写+入) are dropped
 * from the query instead of fabricating 库锁 / 第二次写. The document index still
 * contains every CJK unigram and bigram, so substring recall is preserved.
 */
function cjkQueryUnits(run) {
  const parts = cjkWordParts(run);
  if (parts === null) {
    const legacy = [];
    if (run.length === 1) return [{ term: run, kind: 'fallback', stop: STOP_TERMS.has(run) }];
    for (let index = 0; index + 1 < run.length; index += 1) {
      const term = run.slice(index, index + 2);
      legacy.push({ term, kind: 'word', stop: STOP_TERMS.has(term) });
    }
    return legacy;
  }
  const units = [];
  let pending = '';
  let previousSpecificWord = false;
  const flushPending = (adjacentToSpecificWord) => {
    if (pending.length === 0) return;
    if (!adjacentToSpecificWord) units.push({ term: pending, kind: 'fallback', stop: STOP_TERMS.has(pending) });
    pending = '';
  };
  for (const word of parts) {
    if (word.length === 1 && CJK_SINGLE_STOP.has(word)) {
      flushPending(previousSpecificWord);
      previousSpecificWord = false;
      continue;
    }
    if (word.length >= 2) {
      flushPending(previousSpecificWord);
      const stop = STOP_TERMS.has(word);
      units.push({ term: word, kind: 'word', stop });
      previousSpecificWord = !stop;
      continue;
    }
    pending += word;
  }
  flushPending(previousSpecificWord);
  return units;
}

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

/**
 * Tokens stored in the index: ASCII words, CJK unigrams + bigrams (substring recall),
 * ICU segmenter words / fallback runs longer than two characters, other-script words.
 */
export function documentTokens(text) {
  const normalized = normalizeText(text);
  const tokens = [...asciiTokens(normalized)];
  for (const run of cjkRuns(normalized)) {
    for (let index = 0; index < run.length; index += 1) {
      tokens.push(run[index]);
      if (index + 1 < run.length) tokens.push(run.slice(index, index + 2));
    }
    for (const unit of cjkQueryUnits(run)) {
      if (unit.term.length > 2) tokens.push(unit.term);
    }
  }
  const remainder = normalized.replace(ASCII_TOKEN, ' ').replace(CJK_RUN, ' ');
  for (const match of remainder.matchAll(OTHER_WORD)) {
    if (match[0].length >= 2) tokens.push(match[0]);
  }
  return tokens;
}

/**
 * Query terms with their base weights.
 *
 * Specific terms (ICU words, ASCII identifiers, multi-character fallback runs) carry
 * weight 1. Stop terms carry weight 0 as soon as any specific term exists, so filler
 * and function characters cannot score; a query made only of stop terms keeps weight 1
 * so short conversational searches still work. Single-character CJK fragments are only
 * used when the query has no stronger term (e.g. the one-character query 锁).
 */
export function queryTerms(query) {
  const normalized = normalizeText(query);
  const raw = [];
  for (const token of asciiTokens(normalized)) raw.push({ term: token, kind: 'word', stop: STOP_TERMS.has(token) });
  for (const run of cjkRuns(normalized)) raw.push(...cjkQueryUnits(run));
  const remainder = normalized.replace(ASCII_TOKEN, ' ').replace(CJK_RUN, ' ');
  for (const match of remainder.matchAll(OTHER_WORD)) {
    if (match[0].length >= 2) raw.push({ term: match[0], kind: 'word', stop: STOP_TERMS.has(match[0]) });
  }
  const hasStrong = raw.some((unit) => !unit.stop && !(unit.kind === 'fallback' && unit.term.length === 1));
  const seen = new Set();
  const terms = [];
  for (const unit of raw) {
    if (hasStrong && unit.kind === 'fallback' && unit.term.length === 1) continue;
    if (seen.has(unit.term)) continue;
    seen.add(unit.term);
    const stop = unit.stop || STOP_TERMS.has(unit.term);
    terms.push({
      term: unit.term,
      weight: hasStrong && stop ? 0 : 1,
      stop,
    });
  }
  return terms;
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
    // Weight-0 stop terms are diagnostics only; they never enter scoring or matched lists.
    const terms = queryTerms(query).filter((item) => item.weight > 0);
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
      specific_terms: 0,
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
      candidates.push({ index, chunk, score, matched, specificMatched });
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
        specific_matched: candidate.specificMatched,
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
        specific_terms: specificCount,
        stop_reason: stopReason ?? (exhausted ? 'exhausted' : 'limit'),
        truncated: selected.length < candidates.length || selected.some((match) => match.truncated),
      },
    };
  }
}
