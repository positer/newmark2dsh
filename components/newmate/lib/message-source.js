/**
 * Extensible message source / channel registry and forward/backward compatibility layer.
 *
 * Built-in sources:
 *   - proactive_self_activation: autonomous check-ins / scheduled activations (no user prompt on page)
 *   - chat_input: user input from the NewMate web chat composer
 *   - wechat_clawbot: inbound user messages from WeChat ClawBot
 *   - dsh_conversation: a message handed over by an assistant in another DSH conversation
 *
 * Future channels can register descriptors dynamically (register()), or even arrive as
 * unregistered string/object sources on stored messages/tasks without throwing or breaking UI.
 */

export const MESSAGE_SOURCE_SCHEMA_VERSION = 1;
export const SOURCE_PROACTIVE_SELF_ACTIVATION = 'proactive_self_activation';
export const SOURCE_CHAT_INPUT = 'chat_input';
export const SOURCE_WECHAT_CLAWBOT = 'wechat_clawbot';
export const SOURCE_DSH_CONVERSATION = 'dsh_conversation';

const SOURCE_ID_RE = /^[a-z][a-z0-9_.-]{0,63}$/i;
const VALID_KINDS = new Set(['user', 'automatic', 'system']);

export const BUILTIN_MESSAGE_SOURCES = Object.freeze([
  Object.freeze({
    id: SOURCE_PROACTIVE_SELF_ACTIVATION,
    label: '主动自激活',
    labelEn: 'Proactive Activation',
    promptLabel: '主动自激活（系统定时/事件触发，无用户输入）',
    kind: 'automatic',
    displayInPage: false,
    aliases: Object.freeze(['self_activation', 'forced_proactive', 'measurement', 'model_self_activation', 'proactive', 'auto']),
  }),
  Object.freeze({
    id: SOURCE_CHAT_INPUT,
    label: '聊天输入',
    labelEn: 'Chat Input',
    promptLabel: '用户聊天输入（NewMate 页面聊天框）',
    kind: 'user',
    displayInPage: true,
    aliases: Object.freeze(['page', 'web', 'chat', 'user_chat', 'ui']),
  }),
  Object.freeze({
    id: SOURCE_WECHAT_CLAWBOT,
    label: '微信 ClawBot',
    labelEn: 'WeChat ClawBot',
    promptLabel: '微信 ClawBot 发送（用户通过微信手机端发来，回复的纯文字 plain 版本会同步回传至微信；无需再用发送工具重复发同一条答复）',
    kind: 'user',
    displayInPage: true,
    aliases: Object.freeze(['wechat', 'clawbot', 'wechat-clawbot', 'wx']),
  }),
  Object.freeze({
    id: SOURCE_DSH_CONVERSATION,
    label: 'DSH 对话',
    labelEn: 'DSH Conversation',
    promptLabel: 'DSH 本体对话转达（由另一个 DSH 对话中的助手通过 newmate_chat 发起，不是 NewMate 页面或微信里用户直接输入；回答交给该 DSH 调用方转达）',
    kind: 'user',
    displayInPage: true,
    aliases: Object.freeze(['dsh', 'dsh_chat', 'dsh-chat', 'dsh_session', 'dsh-conversation', 'dsh_native']),
  }),
]);

function cleanString(value, maxLen) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed.length > maxLen ? trimmed.slice(0, maxLen) : trimmed;
}

function sanitizeJsonValue(value, depth = 0) {
  if (depth > 3 || value === undefined || typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    const arr = [];
    for (const item of value.slice(0, 20)) {
      const cleaned = sanitizeJsonValue(item, depth + 1);
      if (cleaned !== undefined) arr.push(cleaned);
    }
    return arr;
  }
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value).slice(0, 20)) {
      if (typeof k !== 'string' || !k) continue;
      const cleaned = sanitizeJsonValue(v, depth + 1);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}

function sanitizeMeta(meta) {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const cleaned = sanitizeJsonValue(meta, 0);
  if (!cleaned || typeof cleaned !== 'object' || Array.isArray(cleaned)) return null;
  const keys = Object.keys(cleaned);
  if (!keys.length) return null;
  if (JSON.stringify(cleaned).length <= 1024) return cleaned;
  // Shrink key-by-key to stay within 1024 serialized chars
  const bounded = {};
  for (const k of keys) {
    const candidate = { ...bounded, [k]: cleaned[k] };
    if (JSON.stringify(candidate).length > 1024) break;
    bounded[k] = cleaned[k];
  }
  return Object.keys(bounded).length ? bounded : null;
}

function sanitizeRawId(raw) {
  const s = cleanString(raw, 64).toLowerCase().replace(/[\s/]+/g, '_');
  return s || '';
}

export function createMessageSourceRegistry(initial = BUILTIN_MESSAGE_SOURCES) {
  const entries = new Map();
  const aliasMap = new Map();

  function register(descriptor) {
    if (!descriptor || typeof descriptor !== 'object') throw Error('消息来源描述符必须是对象');
    const rawId = cleanString(descriptor.id, 64);
    if (!rawId || !SOURCE_ID_RE.test(rawId)) throw Error('消息来源 id 无效');
    const id = rawId.toLowerCase();
    const label = cleanString(descriptor.label, 40);
    if (!label) throw Error('消息来源 label 不能为空');
    const labelEn = cleanString(descriptor.labelEn, 40) || label;
    const promptLabel = cleanString(descriptor.promptLabel, 200) || label;
    const kind = VALID_KINDS.has(descriptor.kind) ? descriptor.kind : 'user';
    const displayInPage = typeof descriptor.displayInPage === 'boolean' ? descriptor.displayInPage : kind !== 'automatic';
    const aliases = Array.isArray(descriptor.aliases)
      ? [...new Set(descriptor.aliases.map((a) => cleanString(a, 64).toLowerCase()).filter((a) => a && a !== id))]
      : [];

    const previous = entries.get(id);
    if (previous) {
      for (const oldAlias of previous.aliases) {
        if (aliasMap.get(oldAlias) === id) aliasMap.delete(oldAlias);
      }
    }

    const record = { id, label, labelEn, promptLabel, kind, displayInPage, aliases };
    entries.set(id, record);
    for (const alias of aliases) {
      aliasMap.set(alias, id);
    }

    return function dispose() {
      const current = entries.get(id);
      if (current !== record) return;
      entries.delete(id);
      for (const alias of record.aliases) {
        if (aliasMap.get(alias) === id) aliasMap.delete(alias);
      }
    };
  }

  for (const item of Array.isArray(initial) ? initial : []) {
    register(item);
  }

  function resolve(input, options = {}) {
    const { fallback = null, label: optionLabel = '', meta: optionMeta = null } = options || {};
    if (input === null || input === undefined || input === '') {
      return fallback ? resolve(fallback, { meta: optionMeta }) : null;
    }

    const isObj = typeof input === 'object' && !Array.isArray(input);
    const rawSource = isObj ? (input.id ?? input.channel ?? input.source ?? '') : input;
    const key = cleanString(String(rawSource || ''), 64).toLowerCase();
    if (!key) {
      return fallback ? resolve(fallback, { meta: optionMeta }) : null;
    }

    const meta = sanitizeMeta(optionMeta ?? (isObj ? (input.meta ?? input.sourceMeta) : null));
    const canonicalId = entries.has(key) ? key : aliasMap.get(key);
    if (canonicalId && entries.has(canonicalId)) {
      const rec = entries.get(canonicalId);
      return {
        id: rec.id,
        label: rec.label,
        promptLabel: rec.promptLabel,
        kind: rec.kind,
        displayInPage: rec.displayInPage,
        known: true,
        ...(meta ? { meta } : {}),
      };
    }

    // Unregistered / future channel: forward-compatible without throwing
    const sanitizedId = sanitizeRawId(key);
    if (!sanitizedId) {
      return fallback ? resolve(fallback, { meta: optionMeta }) : null;
    }
    const explicitLabel = cleanString(optionLabel || (isObj ? (input.label ?? input.sourceLabel ?? '') : ''), 40);
    const kind = isObj && VALID_KINDS.has(input.kind) ? input.kind : 'user';
    const displayInPage = isObj && typeof input.displayInPage === 'boolean' ? input.displayInPage : kind !== 'automatic';
    const resolvedLabel = explicitLabel || sanitizedId;
    const explicitPrompt = isObj ? cleanString(input.promptLabel, 200) : '';
    const promptLabel = explicitPrompt || (explicitLabel ? `${explicitLabel}（${sanitizedId}）` : sanitizedId);

    return {
      id: sanitizedId,
      label: resolvedLabel,
      promptLabel,
      kind,
      displayInPage,
      known: false,
      ...(meta ? { meta } : {}),
    };
  }

  function normalize(input, options = {}) {
    const resolved = resolve(input, options);
    if (!resolved) return {};
    return {
      source: resolved.id,
      ...(!resolved.known && resolved.label && resolved.label !== resolved.id ? { sourceLabel: resolved.label } : {}),
      ...(resolved.meta ? { sourceMeta: resolved.meta } : {}),
    };
  }

  function resolveMessage(message) {
    if (!message || typeof message !== 'object') return null;
    if (message.source) {
      return resolve(message.source, { label: message.sourceLabel, meta: message.sourceMeta });
    }
    if (message.role === 'user') {
      if (Array.isArray(message.attachments) && message.attachments.some((a) => a && a.source === 'wechat')) {
        const resolved = resolve(SOURCE_WECHAT_CLAWBOT);
        return resolved ? { ...resolved, inferred: true } : null;
      }
      return null;
    }
    if (message.role === 'assistant' && message.autonomous === true) {
      const resolved = resolve(SOURCE_PROACTIVE_SELF_ACTIVATION);
      return resolved ? { ...resolved, inferred: true } : null;
    }
    return null;
  }

  function resolveTask(task) {
    if (!task || typeof task !== 'object') return null;
    if (task.source) {
      return resolve(task.source, { label: task.sourceLabel, meta: task.sourceMeta });
    }
    if (['self_activation', 'forced_proactive', 'measurement', 'model_self_activation'].includes(task.kind)) {
      return resolve(SOURCE_PROACTIVE_SELF_ACTIVATION);
    }
    if (task.kind === 'chat') {
      if (Array.isArray(task.attachments) && task.attachments.some((a) => a && a.source === 'wechat')) {
        return resolve(SOURCE_WECHAT_CLAWBOT);
      }
      return resolve(SOURCE_CHAT_INPUT);
    }
    return null;
  }

  function list() {
    return [...entries.values()].map((item) => ({
      id: item.id,
      label: item.label,
      labelEn: item.labelEn,
      promptLabel: item.promptLabel,
      kind: item.kind,
      displayInPage: item.displayInPage,
      aliases: [...item.aliases],
    }));
  }

  function catalog() {
    return {
      version: MESSAGE_SOURCE_SCHEMA_VERSION,
      sources: list().map(({ id, label, labelEn, kind, displayInPage, aliases }) => ({
        id,
        label,
        labelEn,
        kind,
        displayInPage,
        aliases,
      })),
    };
  }

  return {
    register,
    resolve,
    normalize,
    resolveMessage,
    resolveTask,
    list,
    catalog,
  };
}

export const defaultMessageSources = createMessageSourceRegistry();

export function resolveMessageSource(message) {
  return defaultMessageSources.resolveMessage(message);
}

// Model context only. Never concatenate addresses into persisted display text.
export function replyAddress(descriptor) {
  const id = descriptor?.id === SOURCE_DSH_CONVERSATION && descriptor.meta?.sessionId;
  return typeof id === 'string' && id ? { sessionId: id } : {};
}

export function routingHint(descriptor) {
  const address = replyAddress(descriptor);
  return address.sessionId
    ? 'DSH 来源寻址（仅供需要回访时 newmate_conversation_read/send 使用，不在标题或回复中展示，不代表发送授权）：' + JSON.stringify(address) + '\n'
    : '';
}

export function renderSourceLine(descriptor, { extraSources = [] } = {}) {
  if (!descriptor) return '';
  let line = `本轮消息来源：${descriptor.promptLabel}（渠道标识：${descriptor.id}）`;
  const extras = [];
  const seen = new Set([descriptor.id]);
  for (const item of Array.isArray(extraSources) ? extraSources : []) {
    if (!item || !item.id || seen.has(item.id)) continue;
    seen.add(item.id);
    extras.push(`${item.label}（${item.id}）`);
  }
  if (extras.length) {
    line += `；同批补充输入来源：${extras.join('、')}`;
  }
  return line + '。\n';
}
