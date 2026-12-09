import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { executeOne, readToolSchemas } from '../../../lib/tool-batch.js';
import { isDesktopTool } from './desktop-tools.js';
import { FAMILY_CONFIG_LIMIT, syncToolFamilyConfig } from './tool-family-config.js';

export const COMMUNICATION_FAMILY = '通信工具族';
export const COMMUNICATION_CONFIG = 'newmate-communication.json';
export const CLAWBOT_TEXT = 'newmate_wechat_send_text';
export const CLAWBOT_FILE = 'newmate_wechat_send_file';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const refused = (code, error) => ({ ok: false, code, error });
const boundedString = (maxLength, minLength = 0) => ({ type: 'string', minLength, maxLength });
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
export const CLAWBOT_FILE_SCHEMA = schema({
  path: boundedString(1024, 1), caption: boundedString(500), receiver: boundedString(200),
}, ['path']);
export const DEFAULT_COMMUNICATION_PLAN = {
  family: COMMUNICATION_FAMILY,
  tools: [
    {
      name: CLAWBOT_TEXT, tool: 'clawbot.sendText', allowAutomatic: true,
      description: '向已绑定的微信 ClawBot 用户发送简短汇报。仅在有已确认的结果、问题或行动建议时主动发送，最多 800 字。',
      schema: schema({ text: boundedString(800, 1) }, ['text']),
    },
    {
      name: CLAWBOT_FILE, tool: 'clawbot.sendFile', allowAutomatic: false,
      description: '受用户委托时通过微信 ClawBot 发送一个现有文件。相对路径基于调用会话，文件上限 20 MiB，仍执行通道的路径与类型检查。',
      schema: CLAWBOT_FILE_SCHEMA,
    },
  ],
};

const schemaFields = {
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items', 'minItems', 'maxItems'],
  string: ['minLength', 'maxLength'],
  integer: ['minimum', 'maximum'],
  number: ['minimum', 'maximum'],
  boolean: [],
};
const owns = (value, key) => Object.hasOwn(value, key);

function supportedSchema(spec, depth = 0) {
  if (!object(spec) || depth > 8 || !owns(schemaFields, spec.type)) return false;
  if (Object.keys(spec).some(key => !['type', 'description', 'enum', ...schemaFields[spec.type]].includes(key))) return false;
  if (spec.description !== undefined && typeof spec.description !== 'string') return false;
  if (spec.enum !== undefined && (!Array.isArray(spec.enum) || !spec.enum.length
    || spec.enum.some(item => !['string', 'number', 'boolean'].includes(typeof item)))) return false;
  for (const key of ['minimum', 'maximum', 'minLength', 'maxLength', 'minItems', 'maxItems']) {
    if (spec[key] !== undefined && (!Number.isFinite(spec[key]) || (!['minimum', 'maximum'].includes(key)
      && (!Number.isInteger(spec[key]) || spec[key] < 0)))) return false;
  }
  if (spec.type === 'object') {
    return object(spec.properties) && spec.additionalProperties === false
      && (spec.required === undefined || (Array.isArray(spec.required) && spec.required.every(key => typeof key === 'string' && owns(spec.properties, key))))
      && Object.values(spec.properties).every(item => supportedSchema(item, depth + 1));
  }
  return spec.type !== 'array' || supportedSchema(spec.items, depth + 1);
}

function matches(spec, value) {
  if (spec.enum && !spec.enum.includes(value)) return false;
  switch (spec.type) {
    case 'object': return object(value) && (spec.required || []).every(key => owns(value, key))
      && Object.entries(value).every(([key, item]) => owns(spec.properties, key) && matches(spec.properties[key], item));
    case 'array': return Array.isArray(value) && value.length >= (spec.minItems ?? 0)
      && value.length <= (spec.maxItems ?? Infinity) && value.every(item => matches(spec.items, item));
    case 'string': return typeof value === 'string' && value.length >= (spec.minLength ?? 0) && value.length <= (spec.maxLength ?? Infinity);
    case 'integer':
    case 'number': return Number.isFinite(value) && (spec.type === 'number' || Number.isInteger(value))
      && value >= (spec.minimum ?? -Infinity) && value <= (spec.maximum ?? Infinity);
    case 'boolean': return typeof value === 'boolean';
    default: return false;
  }
}

function validateCommunicationPlan(plan) {
  if (plan.family !== COMMUNICATION_FAMILY || !Array.isArray(plan.tools) || plan.tools.length > 24
    || (plan.enabled !== undefined && typeof plan.enabled !== 'boolean')) throw Error('family、enabled 或 tools 格式无效');
  const names = new Set();
  for (const entry of plan.tools) {
    if (!object(entry) || typeof entry.name !== 'string' || !/^newmate_(?:comm_[a-z0-9_]{1,40}|wechat_send_(?:text|file))$/.test(entry.name)
      || names.has(entry.name) || typeof entry.tool !== 'string'
      || !/^[A-Za-z_][\w.-]{0,99}$/.test(entry.tool) || typeof entry.description !== 'string'
      || !entry.description.trim() || entry.description.length > 500 || entry.schema?.type !== 'object' || !supportedSchema(entry.schema)
      || (entry.enabled !== undefined && typeof entry.enabled !== 'boolean')
      || (entry.allowAutomatic !== undefined && typeof entry.allowAutomatic !== 'boolean')
      || (entry.arguments !== undefined && !object(entry.arguments))
      || (entry.name === CLAWBOT_FILE && entry.tool !== 'clawbot.sendFile')
      || (entry.name === CLAWBOT_TEXT && entry.tool !== 'clawbot.sendText')
      || (/^(?:newmate_|agent_api_|heartbeat_)/i.test(entry.tool) || entry.tool === 'run_code'
        || isDesktopTool(entry.tool))) throw Error('通信工具条目无效');
    names.add(entry.name);
  }
}

export function syncCommunicationConfig(root, logger) {
  syncToolFamilyConfig(path.join(root, 'config', COMMUNICATION_CONFIG), {
    defaults: DEFAULT_COMMUNICATION_PLAN, list: 'tools', identity: 'name',
    legacy: [CLAWBOT_TEXT, CLAWBOT_FILE], validate: validateCommunicationPlan, logger,
  });
}

export function createCommunicationFamily({ root, tools, getChannel, logger }) {
  const file = path.join(root, 'config', COMMUNICATION_CONFIG);
  let cached;
  function read() {
    let raw = null;
    try {
      if (fs.statSync(file).size > FAMILY_CONFIG_LIMIT) throw Error('配置不得超过 64 KiB');
      raw = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code !== 'ENOENT') raw = 'unreadable';
    }
    if (cached?.raw === raw) return cached;
    try {
      const plan = raw === null ? DEFAULT_COMMUNICATION_PLAN : JSON.parse(raw.replace(/^\uFEFF/, ''));
      validateCommunicationPlan(plan);
      const entries = plan.enabled === false ? [] : plan.tools.filter(entry => entry.enabled !== false);
      cached = { raw, entries, targets: new Set(plan.tools.map(entry => entry.tool)) };
    } catch {
      logger?.warn?.('NewMate 通信工具族配置无效，已暂停模型发送工具');
      cached = { raw, entries: [], targets: cached?.targets ?? new Set(), error: '通信工具族配置无效' };
    }
    return cached;
  }

  function snapshot({ automatic = false, scope, cwd, canSend = () => true } = {}) {
    const plan = read();
    const definitions = Object.create(null);
    const names = new Set(readToolSchemas(tools, scope).map(entry => entry.name));
    for (const entry of plan.entries) {
      const internal = entry.tool === 'clawbot.sendText' || entry.tool === 'clawbot.sendFile';
      if (automatic && (entry.allowAutomatic !== true || entry.tool === 'clawbot.sendFile')) continue;
      if (!internal && !names.has(entry.tool)) continue;
      definitions[entry.name] = {
        name: entry.name,
        description: `${COMMUNICATION_FAMILY} · ${entry.description}`,
        parameters: entry.schema,
        async execute(args, { signal } = {}) {
          if (signal?.aborted || !canSend()) return refused('communication_blocked', '当前回合已取消或通信时机已关闭。');
          if (read() !== plan) return refused('communication_config_changed', '通信配置已更新，下一回合将使用新配置。');
          if (!matches(entry.schema, args) || JSON.stringify(args).length > 16000) return refused('communication_invalid_arguments', '发送参数与通信工具 schema 不符。');
          const payload = { ...args, ...entry.arguments };
          if (entry.tool === 'clawbot.sendText') return getChannel().sendText({ text: payload.text });
          if (entry.tool === 'clawbot.sendFile') return getChannel().sendFile({ ...payload, cwd });
          const result = await executeOne(tools, { callId: `communication:${randomUUID()}`, name: entry.tool, arguments: payload, signal, agent: scope });
          if (result?.isError || result?.value?.ok === false) return refused('communication_send_failed', '配置的发送工具报告失败。');
          return result?.value ?? refused('communication_unconfirmed', '发送工具未返回结构化回执。');
        },
      };
    }
    return { family: COMMUNICATION_FAMILY, error: plan.error ?? null, definitions, targets: new Set(plan.targets) };
  }
  return { snapshot };
}
