export const HINT_REFRESH_MS = 60 * 60 * 1000;
export const HINT_RETRY_MS = 10 * 60 * 1000;
export const HINT_MAX_CHARS = 20;
export const HINT_OUTPUT_SCHEMA = {
  type: 'object',
  properties: { hints: { type: 'array', minItems: 2, maxItems: 5, items: { type: 'string', maxLength: HINT_MAX_CHARS } } },
  required: ['hints'],
  additionalProperties: false,
};

export function fallbackHints(at) {
  const hour = new Date(at).getHours();
  const greeting = hour < 5 ? '夜深了。' : hour < 11 ? '早上好！' : hour < 18 ? '下午好！' : '晚上好！';
  return [greeting, '今天顺利吗？', '想聊点什么？'];
}

export function cleanHints(input) {
  if (!Array.isArray(input)) return [];
  const list = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const text = item.trim();
    if (!text || text.length > HINT_MAX_CHARS || /[\r\n<>\\`]|https?:|[\u0000-\u001f\u007f]/i.test(text)) continue;
    if (!list.includes(text)) list.push(text);
    if (list.length === 5) break;
  }
  return list;
}
