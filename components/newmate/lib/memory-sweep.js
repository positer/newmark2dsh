import { CORE_MEMORY_TOOL_NAME } from './core-memory.js';
import { resolveMessageSource } from './message-source.js';

/**
 * FULL THREE-TIER MEMORY SWEEP & CONTEXT EPOCH MANAGEMENT.
 *
 * Replaces lossy in-place compaction (`compact_context`) and split multi-thread rotation with:
 *   1. All messages stay in ONE continuous chronological history (`state.messages`) so the user can
 *      always scroll upward across time.
 *   2. When approaching context limits (or when the user clicks "刷新"), the runtime runs a full
 *      three-tier memory sweep across:
 *        - 短期记忆 (`shortMemory`): temporary active context, ongoing tasks, near-term plans;
 *        - 核心记忆 (`coreMemory`): long-term sustainable core behaviors, user profile, style, focus;
 *        - RAG 记忆树 (`memoryLab`): retrievable peripheral important facts/decisions/project context;
 *      and then opens a fresh context epoch (`contextEpoch`) that re-injects fresh memory + tool
 *      schemas + the startup mandatory check tool-result family.
 */

/** Transcript caps passed into a sweep turn. */
export const MEMORY_SWEEP_MAX_TRANSCRIPT_MESSAGES = 80;
export const MEMORY_SWEEP_MAX_TRANSCRIPT_CHARS = 48000;
/** Minimum cooldown between automatic background sweeps unless hardLimit is hit. */
export const AUTO_SWEEP_COOLDOWN_MS = 10 * 60 * 1000;
export const MEMORY_SWEEP_TIMEOUT_MS = 90000;
export const MEMORY_SWEEP_MAX_STEPS = 10;

/** Tools granted to a full three-tier memory sweep turn (strictly memory + read/write, no side effects). */
export const MEMORY_SWEEP_TOOLS = Object.freeze([
  CORE_MEMORY_TOOL_NAME,
  'shortMemory_add',
  'shortMemory_recall',
  'shortMemory_where',
  'shortMemory_size',
  'memory_lab_read',
  'memory_lab_query',
  'memory_lab_root_tags',
  'memory_lab_subtag_tree',
  'memory_lab_update',
  'memory_lab_reindex',
  'memory_lab_tag_review',
  'memory_lab_tag_apply',
]);

export const MEMORY_SWEEP_OUTPUT_SCHEMA = Object.freeze({
  type: 'object',
  properties: {
    shortUpdated: { type: 'boolean' },
    coreUpdated: { type: 'boolean' },
    ragUpdated: { type: 'boolean' },
    summary: { type: 'string', maxLength: 2000 },
    openItems: { type: 'array', maxItems: 12, items: { type: 'string', maxLength: 300 } },
    keyFacts: { type: 'array', maxItems: 16, items: { type: 'string', maxLength: 300 } },
    ragHints: { type: 'array', maxItems: 8, items: { type: 'string', maxLength: 200 } },
  },
  required: ['shortUpdated', 'coreUpdated', 'ragUpdated', 'summary'],
  additionalProperties: false,
});

/** Messages belonging to the active context epoch (after the most recent sweep/refresh boundary). */
export function activeEpochMessages(state) {
  const all = Array.isArray(state?.messages) ? state.messages : [];
  const epochAt = Number(state?.contextEpoch?.at) || 0;
  return all.filter((message) => message && (Number(message.at) || 0) >= epochAt);
}

/** Timeline size for display. The provider context meter controls the sweep. */
export function contextHistorySize(state) {
  const messages = activeEpochMessages(state);
  const chars = messages.reduce((total, message) => total + (typeof message.text === 'string' ? message.text.length : 0), 0);
  return { messages: messages.length, chars };
}

const ANCHOR_PATTERNS = [
  /(?:[a-zA-Z]:\\[^\s"'`<>|\]]+|(?:[a-zA-Z0-9._-]+\/)+[a-zA-Z0-9._-]+(?:\.[a-zA-Z0-9]+)?)/g,
  /https?:\/\/[^\s"'`<>]+/g,
  /\b[A-Z][A-Z0-9]{1,}(?:_[A-Z0-9]+){1,}\b/g,
  /\b\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?\b/g,
  /(?:端口|port|p99|p95|阈值|上限|quota|limit)\s*[:=<>]?\s*\d+(?:\.\d+)?(?:ms|s|m|h|KB|MB|GB|%)?/gi,
  /(?:\b\d{2,5}\s*端口|\b\d+(?:\.\d+)?\s*(?:ms|KB|MB|GB)\b)/gi,
  /(?:禁止|不要|必须|严格)[^\n。；;，,\]]{2,24}/g,
];

/** Count concrete anchor hits to score middle turns during transcript truncation. */
function signalScore(text) {
  let hits = 0;
  for (const rx of ANCHOR_PATTERNS) {
    rx.lastIndex = 0;
    const m = text.match(rx);
    if (m) hits += m.length;
  }
  return hits;
}

/**
 * Extract concrete deterministic anchors (file paths, URLs, error codes, ISO dates, key constraints)
 * from swept messages so terse or degraded model summaries still carry critical identifiers across epochs.
 */
export function extractContextAnchors(messages = [], { maxAnchors = 12, maxChars = 600 } = {}) {
  const anchors = [];
  const seen = new Set();
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const body = typeof list[i]?.text === 'string' ? list[i].text : '';
    if (!body) continue;
    for (const rx of ANCHOR_PATTERNS) {
      rx.lastIndex = 0;
      let match;
      while ((match = rx.exec(body)) !== null) {
        const token = String(match[0] || '').trim().replace(/[),.;:]+$/, '');
        if (!token || token.length < 3 || token.length > 120) continue;
        // Extract trailing standalone port number too if matched as "端口 6380"
        const key = token.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          anchors.push(token);
        }
        const trailingNum = token.match(/\b\d{4,5}\b/);
        if (trailingNum && !seen.has(trailingNum[0])) {
          seen.add(trailingNum[0]);
          anchors.push(trailingNum[0]);
        }
      }
    }
  }
  const bounded = [];
  let used = 0;
  for (const item of anchors) {
    if (bounded.length >= maxAnchors) break;
    if (used + item.length + 2 > maxChars && bounded.length > 0) break;
    bounded.push(item);
    used += item.length + 2;
  }
  return bounded;
}

/**
 * Convert raw `runAgentLoop` messages (`user`, `assistant` with `tool-call`, `toolResult`)
 * into sweep-friendly `{ role, text }` records without losing tool arguments or tool outputs.
 */
export function formatLoopMessagesForSweep(messages = []) {
  const out = [];
  for (const msg of Array.isArray(messages) ? messages : []) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role === 'toolResult') {
      const blocks = Array.isArray(msg.content) ? msg.content : [];
      const text = blocks.map((b) => (b && b.type === 'text' ? String(b.text || '') : '')).filter(Boolean).join('\n').trim();
      const toolLabel = String(msg.toolName || msg.toolCallId || 'tool');
      const statusLabel = msg.isError ? 'ERR' : 'OK';
      const clipped = text.length > 1500 ? text.slice(0, 1200) + '\n…\n' + text.slice(-250) : text;
      if (clipped) out.push({ role: 'tool', text: `[工具结果 ${toolLabel} (${statusLabel})] ${clipped}` });
      continue;
    }
    const blocks = Array.isArray(msg.content) ? msg.content : [];
    const parts = [];
    if (typeof msg.content === 'string' && msg.content.trim()) parts.push(msg.content.trim());
    for (const block of blocks) {
      if (!block || typeof block !== 'object') continue;
      if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
        parts.push(block.text.trim());
      } else if (block.type === 'tool-call') {
        const rawArgs = typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {});
        const clippedArgs = rawArgs.length > 360 ? rawArgs.slice(0, 360) + '…' : rawArgs;
        parts.push(`[工具调用 ${block.name || 'tool'}] ${clippedArgs}`);
      }
    }
    const joined = parts.join('\n').trim();
    if (joined) out.push({ role: msg.role === 'assistant' ? 'assistant' : 'user', text: joined });
  }
  return out;
}

/**
 * Format chronological messages into a bounded transcript for the sweep model using
 * Head (~20%) + High-Signal Middle (~15%) + Tail (~65%) retention when the epoch overflows.
 */
export function formatSweepTranscript(messages = [], { maxMessages = MEMORY_SWEEP_MAX_TRANSCRIPT_MESSAGES, maxChars = MEMORY_SWEEP_MAX_TRANSCRIPT_CHARS } = {}) {
  const entries = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue;
    const body = typeof m.text === 'string' ? m.text.trim() : '';
    if (!body) continue;
    const src = m.role === 'user' ? resolveMessageSource(m) : null;
    const who = m.role === 'user' ? (src && src.displayInPage !== false ? '用户·' + src.label : '用户') : m.role === 'tool' ? '工具' : 'NewMate';
    const clipped = body.length > 2000 ? body.slice(0, 1600) + '…' + body.slice(-380) : body;
    const line = `[${who}] ${clipped}`;
    entries.push({ line, length: line.length + 1, score: signalScore(body) });
  }
  if (!entries.length) return '';

  const totalChars = entries.reduce((sum, e) => sum + e.length, 0);
  if (entries.length <= maxMessages && totalChars <= maxChars) {
    return entries.map((e) => e.line).join('\n');
  }

  const chosen = new Set();
  let usedChars = 0;

  // 1. Reserve Tail (~65% of budget) for newest continuity
  const tailMsgCap = Math.max(1, Math.floor(maxMessages * 0.65));
  const tailCharCap = Math.max(200, Math.floor(maxChars * 0.65));
  let tailChars = 0;
  let tailCount = 0;
  for (let i = entries.length - 1; i >= 0 && tailCount < tailMsgCap; i -= 1) {
    const e = entries[i];
    if (tailChars + e.length > tailCharCap && tailCount > 0) break;
    chosen.add(i);
    tailChars += e.length;
    usedChars += e.length;
    tailCount += 1;
  }

  // 2. Reserve Head (~20% of budget) for initial problem framing / early constraints
  const headMsgCap = Math.max(1, Math.floor(maxMessages * 0.20));
  const headCharCap = Math.max(120, Math.floor(maxChars * 0.20));
  let headChars = 0;
  let headCount = 0;
  for (let i = 0; i < entries.length && headCount < headMsgCap; i += 1) {
    if (chosen.has(i)) continue;
    const e = entries[i];
    if (headChars + e.length > headCharCap && headCount > 0) break;
    if (usedChars + e.length > maxChars) break;
    chosen.add(i);
    headChars += e.length;
    usedChars += e.length;
    headCount += 1;
  }

  // 3. Allocate remaining (~15%+) to highest-signal middle turns carrying concrete anchors
  const midRanked = [];
  for (let i = 0; i < entries.length; i += 1) {
    if (!chosen.has(i) && entries[i].score > 0) midRanked.push({ i, score: entries[i].score, length: entries[i].length });
  }
  midRanked.sort((a, b) => b.score - a.score || b.i - a.i);
  for (const item of midRanked) {
    if (chosen.size >= maxMessages) break;
    if (usedChars + item.length > maxChars) continue;
    chosen.add(item.i);
    usedChars += item.length;
  }

  // 4. Fill any remaining slack with contiguous newer pre-tail turns
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (chosen.size >= maxMessages) break;
    if (chosen.has(i)) continue;
    if (usedChars + entries[i].length > maxChars) continue;
    chosen.add(i);
    usedChars += entries[i].length;
  }

  const ordered = [...chosen].sort((a, b) => a - b);
  const out = [];
  let prev = -1;
  for (const idx of ordered) {
    if (idx > prev + 1) {
      out.push(`…（此处省略 ${idx - prev - 1} 条低信息密度过渡消息）…`);
    }
    out.push(entries[idx].line);
    prev = idx;
  }
  return out.join('\n');
}

/** Build the prompt for a full three-tier memory sweep turn. */
export function buildMemorySweepPrompt({ transcript, reason = 'manual_refresh', source = 'user', localTime = '' } = {}) {
  const triggerText = reason === 'loop_context_near_limit'
    ? '单轮运行上下文接近上限，正在切换为全新上下文并重新注入记忆与启动检查'
    : reason === 'context_near_limit' || reason === 'context_hard_limit'
      ? '对话上下文已接近/达到上限，正在执行全量记忆扫掠更新并重新注入新上下文'
      : '用户手动触发了「刷新」按键，立即执行一次全量记忆扫掠更新并重新注入新上下文';
  return [
    `当前时间：${localTime}`,
    `全量记忆扫掠更新任务（触发来源：${source}，原因：${reason} — ${triggerText}）。`,
    '请依次审查下方待归档的当前对话上文，并按三层记忆职责完成全量扫掠更新（不要发消息给用户，不要调用桌面或外部工具）：',
    '1. 短期记忆（shortMemory_add）：提炼当前正在推进的工作状态、临时上文、精确文件路径/端口/报错码/时间约束、待核查事项与关键线索写入短期记忆（承载临时上文，确保下一轮新上下文无缝衔接）。',
    '2. 核心记忆（newmate_core_memory）：先 read 再决定是否需要以「更替」方式改写用户画像、对话风格、长期偏好或当前重点（承载长期可持续核心行为；严守 5000 字符预算；无实质变化则不要改）。',
    '3. RAG 记忆树（memory_lab_query / memory_lab_read / memory_lab_update / memory_lab_tag_*）：将值得长期留存以供检索的边缘重要记忆（项目事实、决策结论、重要参数、人物/环境脉络等）先检索查重，再新建或携带 expectedUpdatedAt 增量更新到 MemoryLab 记忆树；禁止删除记忆。',
    '4. 完成后仅输出合法 JSON：{"shortUpdated":boolean,"coreUpdated":boolean,"ragUpdated":boolean,"summary":"简明衔接摘要（<=500字，保留关键路径/参数/约束）","openItems":["尚未完成的待办或下一步"],"keyFacts":["核心参数/路径/约束"],"ragHints":["便于后续自动召回 MemoryLab 的主题词/slug"]}。',
    '',
    '待扫掠的近期上文：',
    transcript || '（当前窗口暂无新增对话文本，请快速核查三层记忆是否需要补充整理后返回 JSON。）',
  ].join('\n');
}
