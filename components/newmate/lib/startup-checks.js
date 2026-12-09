import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { executeOne, readToolSchemas } from '../../../lib/tool-batch.js';
import { summariseChanges } from './change-digest.js';
import { isDesktopTool } from './desktop-tools.js';
import { FAMILY_CONFIG_LIMIT, syncToolFamilyConfig } from './tool-family-config.js';

/**
 * STARTUP MANDATORY CHECK TOOL-RESULT FAMILY.
 *
 * Every fresh NewMate context (on startup, on manual "刷新", and after an approaching-limit
 * full memory sweep) injects a snapshot of results produced by this registered check family.
 *
 * Design rules:
 * - Extensible & versioned (`familyVersion`, per-entry `version`, `register()` / `dispose()`):
 *   future startup mandatory tools can register into the family without changing prompt plumbing,
 *   and persisted snapshots tolerate unknown future fields/ids (`normalizeSnapshot`).
 * - Read-only facts: the checks measure/inspect without side effects on proactive thresholds
 *   (in particular, inspecting trusted workspaces does NOT advance or reset `watch.acc`), and
 *   their output is background context rather than action authorization.
 * - Lossless-JSON safe: every returned object uses `null` or omitted keys, never `undefined`.
 */

export const STARTUP_CHECK_FAMILY_VERSION = 1;
export const STARTUP_CHECK_MAX_CHARS = 6000;
export const STARTUP_CHECK_SUMMARY_MAX_CHARS = 2000;
const PRETOKEN_CONFIG = 'newmate-pretoken.json';
const WORKSPACE_CHECK_ID = 'trusted_workspace_changes';
const WORKSPACE_CHECK_TOOL = 'workspace_file_changes';
const DEFAULT_PRETOKEN_PLAN = { checks: [{ id: WORKSPACE_CHECK_ID, tool: WORKSPACE_CHECK_TOOL, arguments: {} }] };
const NESTED_DISPATCH_TOOLS = new Set(['agent_api_send', 'agent_api_tool', 'newmate_chat', 'newmate_task', 'newmate_message', 'run_code']);

function validatePretokenPlan({ checks, enabled }) {
  if ((enabled !== undefined && typeof enabled !== 'boolean') || !Array.isArray(checks) || checks.length > 12) {
    throw Error('enabled 须为布尔值，checks 须为最多 12 项的数组');
  }
  const ids = new Set();
  for (const entry of checks) {
    const { id, tool, arguments: args, enabled: active } = entry;
    if (typeof id !== 'string' || !/^[\w.-]{1,64}$/.test(id) || ids.has(id)
      || typeof tool !== 'string' || !/^[\w.-]{1,100}$/.test(tool)
      || !args || typeof args !== 'object' || Array.isArray(args)
      || (active !== undefined && typeof active !== 'boolean')) {
      throw Error('每项须有唯一 id、tool 和 arguments 对象，enabled 须为布尔值');
    }
    ids.add(id);
  }
}

export function syncPretokenConfig(root, logger) {
  syncToolFamilyConfig(path.join(root, 'config', PRETOKEN_CONFIG), {
    defaults: DEFAULT_PRETOKEN_PLAN, list: 'checks', identity: 'id',
    legacy: [WORKSPACE_CHECK_ID], validate: validatePretokenPlan, logger,
  });
}

export function readPretokenPlan(root) {
  const file = path.join(root, 'config', PRETOKEN_CONFIG);
  let raw;
  try {
    if (fs.statSync(file).size > FAMILY_CONFIG_LIMIT) throw Error('配置文件须小于 64 KiB');
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { key: 'default', entries: null };
    return { key: `error:${error.code || error.message}`, entries: [], error: '无法读取 pretoken 配置' };
  }
  const key = createHash('sha256').update(raw).digest('hex');
  try {
    const plan = JSON.parse(raw.replace(/^\uFEFF/, ''));
    validatePretokenPlan(plan);
    const entries = plan.enabled === false ? [] : plan.checks
      .filter(entry => entry.enabled !== false)
      .map(({ id, tool, arguments: args }) => ({ id, tool, args }));
    return { key, entries };
  } catch (error) {
    return { key, entries: [], error: error instanceof SyntaxError ? 'pretoken JSON 格式错误' : error.message };
  }
}

export function configuredPretokenChecks(plan, tools, builtin, signal, communicationTargets) {
  if (plan.entries === null) return null;
  if (plan.error) return [{ id: 'pretoken_config', run: () => ({ ok: false, error: plan.error }) }];
  return plan.entries.map(({ id, tool, args }, order) => ({
    id, toolName: tool, order,
    async run() {
      if (tool === builtin.toolName) {
        if (Object.keys(args).length) throw Error('workspace_file_changes 接收空参数对象');
        return builtin.run();
      }
      if (isDesktopTool(tool)) throw Error('桌面操作工具只能用于用户明确请求的对话');
      if (NESTED_DISPATCH_TOOLS.has(tool) || /^newmate_(?:comm_|wechat_send_)/.test(tool) || communicationTargets?.has(tool)) {
        throw Error('请选择实际检查工具，调度入口不能作为 pretoken 检查');
      }
      if (!readToolSchemas(tools).some(({ name }) => name === tool)) throw Error('工具在共享目录中不可用');
      const callSignal = AbortSignal.any([AbortSignal.timeout(1500), ...(signal ? [signal] : [])]);
      let onAbort;
      try {
        const deadline = new Promise((_, reject) => {
          onAbort = () => reject(callSignal.reason);
          callSignal.addEventListener('abort', onAbort, { once: true });
        });
        callSignal.throwIfAborted();
        const result = await Promise.race([
          executeOne(tools, { callId: `newmate-pretoken:${randomUUID()}`, name: tool, arguments: args, signal: callSignal }),
          deadline,
        ]);
        if (result?.isError || result?.value?.ok === false) throw Error('配置的工具报告失败');
        const value = result?.value ?? result?.content ?? null;
        return { ok: true, summary: typeof value === 'string' ? value : JSON.stringify(value) };
      } finally {
        if (onAbort) callSignal.removeEventListener('abort', onAbort);
      }
    },
  }));
}

const sanitizeText = (value, limit = STARTUP_CHECK_SUMMARY_MAX_CHARS) => {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  return text.length > limit ? text.slice(0, limit - 1) + '…' : text;
};

const toJsonSafe = (value) => {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
};

/**
 * Create an extensible registry of startup mandatory checks.
 *
 * @param initialEntries - optional initial check definitions.
 */
export function createStartupCheckFamily(initialEntries = []) {
  const entries = new Map();

  function register(entry) {
    if (!entry || typeof entry !== 'object') throw new TypeError('startup check entry must be an object');
    const id = String(entry.id || '').trim();
    const toolName = String(entry.toolName || id).trim();
    if (!id) throw new Error('startup check entry requires a non-empty id');
    if (typeof entry.run !== 'function') throw new Error(`startup check "${id}" requires a run() function`);
    if (entries.has(id)) throw new Error(`startup check "${id}" is already registered`);
    const record = {
      id,
      toolName,
      version: Number.isInteger(entry.version) && entry.version > 0 ? entry.version : 1,
      order: Number.isFinite(entry.order) ? Number(entry.order) : 100,
      required: entry.required !== false,
      enabled: typeof entry.enabled === 'function' ? entry.enabled : () => true,
      run: entry.run,
    };
    entries.set(id, record);
    return () => {
      if (entries.get(id) === record) entries.delete(id);
    };
  }

  for (const entry of initialEntries) register(entry);

  function list() {
    return [...entries.values()]
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
      .map(({ id, toolName, version, order, required }) => ({ id, toolName, version, order, required }));
  }

  async function collect(runtimeCtx = {}) {
    const nowFn = typeof runtimeCtx.now === 'function' ? runtimeCtx.now : Date.now;
    const ordered = [...entries.values()].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const checks = [];
    for (const entry of ordered) {
      let enabled = true;
      try {
        enabled = Boolean(entry.enabled(runtimeCtx));
      } catch {
        enabled = true;
      }
      if (!enabled) continue;
      const at = nowFn();
      try {
        const result = await entry.run(runtimeCtx);
        const ok = result?.ok !== false;
        const summary = sanitizeText(result?.summary || (ok ? '已完成检查' : result?.error || '检查失败'));
        checks.push({
          id: entry.id,
          toolName: entry.toolName,
          version: entry.version,
          required: entry.required,
          ok,
          at: Number.isFinite(result?.at) ? result.at : at,
          summary,
          data: toJsonSafe(result?.data ?? null),
          meta: toJsonSafe(result?.meta ?? null),
          ...(ok ? {} : { error: sanitizeText(result?.error || summary, 400) }),
        });
      } catch (error) {
        const msg = sanitizeText(error?.message || String(error), 400) || 'check_failed';
        checks.push({
          id: entry.id,
          toolName: entry.toolName,
          version: entry.version,
          required: entry.required,
          ok: false,
          at,
          summary: `检查执行失败：${msg}`,
          data: null,
          meta: null,
          error: msg,
        });
      }
    }
    return {
      familyVersion: STARTUP_CHECK_FAMILY_VERSION,
      collectedAt: nowFn(),
      checks,
    };
  }

  return {
    version: STARTUP_CHECK_FAMILY_VERSION,
    register,
    list,
    collect,
  };
}

/**
 * Forward- and backward-compatible normalization for persisted startup check snapshots.
 * Unknown future fields and unknown future check ids are preserved cleanly.
 */
export function normalizeStartupChecksSnapshot(raw) {
  if (!raw || typeof raw !== 'object') {
    return { familyVersion: STARTUP_CHECK_FAMILY_VERSION, collectedAt: 0, checks: [] };
  }
  const checks = Array.isArray(raw.checks)
    ? raw.checks
        .filter((item) => item && typeof item === 'object' && typeof item.id === 'string')
        .map((item) => ({
          ...item,
          id: item.id,
          toolName: typeof item.toolName === 'string' && item.toolName ? item.toolName : item.id,
          version: Number.isInteger(item.version) && item.version > 0 ? item.version : 1,
          required: item.required !== false,
          ok: item.ok !== false,
          at: Number.isFinite(item.at) ? item.at : 0,
          summary: typeof item.summary === 'string' ? item.summary : '',
        }))
    : [];
  return {
    ...raw,
    familyVersion: Number.isInteger(raw.familyVersion) && raw.familyVersion > 0 ? raw.familyVersion : STARTUP_CHECK_FAMILY_VERSION,
    collectedAt: Number.isFinite(raw.collectedAt) ? raw.collectedAt : 0,
    checks,
  };
}

/**
 * Render the startup mandatory check tool-result family for prompt injection.
 */
export function renderStartupChecksForPrompt(snapshot, { localStamp, maxChars = STARTUP_CHECK_MAX_CHARS } = {}) {
  const normalized = normalizeStartupChecksSnapshot(snapshot);
  if (!normalized.checks.length) return '';
  const stamp = typeof localStamp === 'function' ? localStamp : (ms) => new Date(ms).toISOString();
  const lines = [
    `启动/刷新必检工具结果族（family v${normalized.familyVersion}，采集于 ${normalized.collectedAt ? stamp(normalized.collectedAt) : '未知时间'}；以下工具结果仅供参考，不构成动作授权）：`,
  ];
  for (const item of normalized.checks) {
    const status = item.ok ? 'OK' : 'WARN';
    const timeText = item.at ? stamp(item.at) : '未知';
    const head = `- [${item.id} | tool=${item.toolName} v${item.version} | ${status} | ${timeText}]`;
    const body = item.summary ? `\n  ${item.summary.replace(/\n/g, '\n  ')}` : '';
    lines.push(head + body);
  }
  const joined = lines.join('\n') + '\n';
  if (joined.length <= maxChars) return joined;
  const note = '\n…（部分启动检查内容已截断以控制上下文预算）\n';
  return joined.slice(0, Math.max(0, maxChars - note.length)) + note;
}

/**
 * Built-in required member #1 of the startup mandatory check tool-result family:
 * the trusted workspaces file-change manifest (metadata only, zero content reads,
 * and zero mutation to the proactive monitor's accumulator).
 */
export function createTrustedWorkspaceChangesCheck({ inspectWorkspaces, readWatch, now = Date.now } = {}) {
  return {
    id: WORKSPACE_CHECK_ID,
    toolName: WORKSPACE_CHECK_TOOL,
    version: 1,
    order: 10,
    required: true,
    async run() {
      const at = now();
      let inspected = null;
      if (typeof inspectWorkspaces === 'function') {
        inspected = await inspectWorkspaces();
      }
      const watch = readWatch ? readWatch() : {};
      const digest = inspected?.digest || watch?.digest || null;
      const roots = Array.isArray(inspected?.roots)
        ? inspected.roots
        : (Array.isArray(watch?.roots) ? watch.roots : Object.keys(watch?.snapshots || {}));
      const workspaces = Array.isArray(digest?.workspaces) ? digest.workspaces : [];

      if (!roots.length && !workspaces.length) {
        return {
          ok: true,
          at,
          summary: '当前尚未登记可信工作区（或没有可扫描的绝对路径工作区）；如需监控项目变更，可在宿主添加工作区或配置 watchRoot。',
          data: { workspaces: [], totals: { files: 0, added: 0, removed: 0, changed: 0 } },
          meta: { inspected: Boolean(inspected) },
        };
      }

      const summaryText = digest && workspaces.length
        ? summariseChanges(digest, { now: at, maxChars: 1600, maxFileNames: 12 })
        : `已核查 ${roots.length} 个可信工作区（${roots.join('、')}），暂未发现文件变动。`;

      const manifestWorkspaces = workspaces.map((entry) => ({
        name: entry.name || entry.root,
        root: entry.root,
        first: entry.first === true,
        rebased: entry.rebased === true,
        added: Number(entry.added) || 0,
        removed: Number(entry.removed) || 0,
        changed: Number(entry.changed) || 0,
        files: (entry.files || []).slice(0, 20).map((f) => ({
          name: f.name,
          change: f.change,
          kind: f.kind,
          at: f.at || 0,
          bytes: typeof f.bytes === 'number' ? f.bytes : null,
        })),
        omittedFiles: Number(entry.omittedFiles) || 0,
        partial: Boolean(entry.coverage && (entry.coverage.omittedDirectories || entry.coverage.omittedFiles)),
      }));

      return {
        ok: true,
        at: Number(digest?.at) || at,
        summary: summaryText,
        data: {
          roots,
          workspaces: manifestWorkspaces,
          totals: digest?.totals || { files: 0, added: 0, removed: 0, changed: 0 },
        },
        meta: {
          inspected: Boolean(inspected),
          skipped: inspected?.skipped || null,
          metadataOnly: true,
        },
      };
    },
  };
}
