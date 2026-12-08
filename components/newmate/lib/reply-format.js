// One reply, two renderings: the page gets the rich version, the bubble (and anything that will
// speak for NewMate outside this UI, such as a WeChat clawbot bridge) gets plain text.
//
// Both are produced by the model in one envelope, because deriving the second from the first has
// already gone wrong twice: a Markdown list rendered as literal asterisks in a bubble, and a code
// fence shown as a wall of text. The local toPlain() stays as the fallback for a model that
// ignores the envelope - it must never be the primary path, only the safety net.
export const MIN_SELF_ACTIVATE_DELAY_MS = 5 * 1000;
export const MAX_SELF_ACTIVATE_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_SELF_ACTIVATE_PROMPT_CHARS = 2000;
export const MAX_SELF_ACTIVATE_CHAIN = 12;

export const REPLY_PROTOCOL = '输出协议：最终只输出一个合法 JSON 对象。若无需给用户回复（例如用户仅致谢、确认收到，或自动检查没有值得说的新信息），返回 {"reply":false}；自动轮用 {"reply":false,"notify":false,"text":""}。静默时不要调用中间回复，仍须完成用户委托的工作。直接问题、需要交付或告知失败的任务应正常回复。回复时用 text 写完整正文（可用 Markdown，自动轮最多 400 字），plain 写桌宠和外部渠道使用的纯文本摘要（最多 80 字），自动轮必填布尔 notify，可选 topic。两版应表达同一结论。可选 selfActivate（与是否输出回复相互独立）：需要稍后自主复查或续做时附带 "selfActivate":{"enabled":true,"afterSeconds":秒数(5..604800),"prompt":"到时要执行的自激活指令"}；不设或设为 false 则不安排。若期间用户从任意渠道发起对话，该自激活会自动取消或打断。';

export function normalizeSelfActivate(raw) {
  if (raw === undefined) return { action: 'none' };
  if (raw === null || raw === false) return { action: 'cancel' };
  if (typeof raw !== 'object' || Array.isArray(raw)) return { action: 'invalid', reason: 'invalid_shape' };
  if (raw.enabled === false) return { action: 'cancel' };

  let delayMs = NaN;
  if (raw.afterMs !== undefined) delayMs = Number(raw.afterMs);
  else if (raw.afterSeconds !== undefined) delayMs = Number(raw.afterSeconds) * 1000;
  else if (raw.afterMinutes !== undefined) delayMs = Number(raw.afterMinutes) * 60 * 1000;

  if (!Number.isFinite(delayMs)) return { action: 'invalid', reason: 'invalid_delay' };
  delayMs = Math.round(delayMs);
  if (delayMs < MIN_SELF_ACTIVATE_DELAY_MS || delayMs > MAX_SELF_ACTIVATE_DELAY_MS) {
    return { action: 'invalid', reason: 'delay_out_of_range' };
  }

  const prompt = typeof raw.prompt === 'string' ? raw.prompt.trim() : '';
  if (!prompt || prompt.length > MAX_SELF_ACTIVATE_PROMPT_CHARS) {
    return { action: 'invalid', reason: 'invalid_prompt' };
  }
  return { action: 'schedule', delayMs, prompt };
}

/** Strip the syntax a plain-text channel cannot render, then shorten. */
export function toPlain(text, limit = 80) {
  const value = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+[.)、]\s+|>\s?)/gm, '')
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (value.length <= limit) return value;
  const cut = value.slice(0, limit);
  const stop = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'), cut.lastIndexOf('；'), cut.lastIndexOf('. '));
  return (stop >= limit * 0.5 ? cut.slice(0, stop + 1) : cut) + '…';
}

/**
 * Read one run's answer into the two versions.
 *
 * The envelope is JSON with text/plain; anything else is treated as the rich version alone, so a
 * model that ignores the protocol still produces a displayable reply with a derived plain text.
 */
export function normalizeReply(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  let parsed = raw && typeof raw === 'object' ? raw : null;
  const fenced = readFencedReply(value);
  if (fenced) parsed = fenced;
  else if (value.startsWith('{') && value.endsWith('}')) {
    try { parsed = JSON.parse(value); } catch { /* Fall back to the raw reply. */ }
  }
  const selfActivate = parsed ? normalizeSelfActivate(parsed.selfActivate) : { action: 'none' };
  if (parsed?.reply === false) {
    if ([parsed.text, parsed.plain].some(text => text !== undefined && (typeof text !== 'string' || text.trim()))
      || (parsed.notify !== undefined && parsed.notify !== false)) throw Error('静默回复协议不能同时包含正文或通知');
    return { rich: '', plain: '', notify: false, topic: undefined, protocol: true, noReply: true, selfActivate };
  }
  if (typeof parsed?.text === 'string') {
    const rich = parsed.text.trim();
    return {
      rich,
      plain: typeof parsed.plain === 'string' && parsed.plain.trim() ? parsed.plain.trim() : toPlain(rich),
      notify: typeof parsed.notify === 'boolean' ? parsed.notify : undefined,
      topic: typeof parsed.topic === 'string' ? parsed.topic : undefined,
      brief: typeof parsed.brief === 'string' ? parsed.brief.trim() : undefined,
      protocol: true,
      selfActivate,
    };
  }
  return { rich: value, plain: toPlain(value), notify: undefined, topic: undefined, protocol: false, selfActivate: { action: 'none' } };
}

/** The value a bubble or an external channel may show: plain if the run produced one. */
export const bubbleText = (message) => (message?.plain && String(message.plain).trim()) || toPlain(message?.text || '');

/** Recognize a standalone protocol envelope while preserving ordinary JSON code. */
export function readFencedReply(text) {
  const payload = typeof text === 'string' && text.trim().match(/^(`{3,}|~{3,})[ \t]*json[ \t]*\r?\n([\s\S]*?)\r?\n\1[ \t]*$/i)?.[2];
  if (!payload) return null;
  try {
    const value = JSON.parse(payload);
    if (value?.reply === false || (typeof value?.text === 'string' &&
      (typeof value.plain === 'string' || typeof value.notify === 'boolean' || value.selfActivate !== undefined))) return value;
  } catch { /* A malformed envelope remains Markdown. */ }
  return null;
}
