// One reply, two renderings: the page gets the rich version, the bubble (and anything that will
// speak for NewMate outside this UI, such as a WeChat clawbot bridge) gets plain text.
//
// Both are produced by the model in one envelope, because deriving the second from the first has
// already gone wrong twice: a Markdown list rendered as literal asterisks in a bubble, and a code
// fence shown as a wall of text. The local toPlain() stays as the fallback for a model that
// ignores the envelope - it must never be the primary path, only the safety net.
export const REPLY_PROTOCOL = '输出协议：最终只输出一个合法 JSON 对象。若无需给用户回复（例如用户仅致谢、确认收到，或自动检查没有值得说的新信息），返回 {"reply":false}；自动轮用 {"reply":false,"notify":false,"text":""}。静默时不要调用中间回复，仍须完成用户委托的工作。直接问题、需要交付或告知失败的任务应正常回复。回复时用 text 写完整正文（可用 Markdown，自动轮最多 400 字），plain 写桌宠和外部渠道使用的纯文本摘要（最多 80 字），自动轮必填布尔 notify，可选 topic。两版应表达同一结论。';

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
  if (value.startsWith('{') && value.endsWith('}')) {
    try { parsed = JSON.parse(value); } catch { /* Fall back to the raw reply. */ }
  }
  if (parsed?.reply === false) {
    if ([parsed.text, parsed.plain].some(text => text !== undefined && (typeof text !== 'string' || text.trim()))
      || (parsed.notify !== undefined && parsed.notify !== false)) throw Error('静默回复协议不能同时包含正文或通知');
    return { rich: '', plain: '', notify: false, topic: undefined, protocol: true, noReply: true };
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
    };
  }
  return { rich: value, plain: toPlain(value), notify: undefined, topic: undefined, protocol: false };
}

/** The value a bubble or an external channel may show: plain if the run produced one. */
export const bubbleText = (message) => (message?.plain && String(message.plain).trim()) || toPlain(message?.text || '');
