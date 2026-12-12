import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { officialCuActive } from '../../computeruse/lib/official-cu-provider.js';
import { executeOneWithContexts, safeGetTool } from '../../../lib/tool-batch.js';
import { ASK_LABEL_MAX_CHARS, ASK_MAX_OPTIONS, ASK_MIN_OPTIONS, ASK_QUESTION_MAX_CHARS } from './ask.js';

export const OFFICIAL_CU_TOOLS = Object.freeze(['cua_run_code', 'cua']);
export const NATIVE_WEB_ALIASES = Object.freeze({ newmate_search: 'web_search', newmate_fetch: 'web_fetch' });
const CUA_PROMPT_SECTION_NAME = 'computer-use:dsh-cua';
const SIDE_AGENT_PREFIX = 'newmate-cua-';

let cachedSessionModules = null;
function hostModule(name) {
  // The Desktop host is loaded from app.asar; a profile plugin is installed outside
  // that dependency tree and may even see a second copy from the standalone CLI.
  for (const anchor of [process.argv[1], process.resourcesPath && path.join(process.resourcesPath,
    'app.asar', 'dsh', 'package.json'), import.meta.url]) {
    if (!anchor) continue;
    try {
      return import(pathToFileURL(createRequire(anchor).resolve('@deepseek-ai/' + name)).href);
    } catch {
      // Try the next host/package layout.
    }
  }
  return Promise.resolve(null);
}

async function loadSessionModules() {
  if (cachedSessionModules) return cachedSessionModules;
  try {
    const [data, session] = await Promise.all([
      hostModule('dsh-session-data'),
      hostModule('dsh-session'),
    ]);
    const { ArraySessionData } = data || {};
    const { buildSessionHeader } = session || {};
    if (typeof ArraySessionData === 'function' && typeof buildSessionHeader === 'function') {
      cachedSessionModules = { ArraySessionData, buildSessionHeader };
      return cachedSessionModules;
    }
  } catch {
    /* Legacy or mock hosts without DSH session modules fall back cleanly. */
  }
  return null;
}

let cachedQuestionError = null;
async function createCancelledError(message) {
  if (!cachedQuestionError) {
    try {
      const mod = await hostModule('dsh-user-questions');
      if (typeof mod?.UserQuestionError === 'function') cachedQuestionError = mod.UserQuestionError;
    } catch {
      /* Fallback below when dsh-user-questions is not installed in unit tests. */
    }
  }
  if (cachedQuestionError) return new cachedQuestionError(message, 'ASK_CANCELLED');
  return Object.assign(new Error(message), { name: 'UserQuestionError', code: 'ASK_CANCELLED' });
}

function clampQuestionText(q) {
  const headline = String(q?.intent?.display?.question?.zh || q?.question || '请确认桌面操作授权').trim();
  const detail = String(q?.intent?.display?.detail?.zh || q?.detail || '').trim();
  const combined = detail ? `${headline}\n${detail}` : headline;
  if (combined.length <= ASK_QUESTION_MAX_CHARS) return combined;
  return `${combined.slice(0, ASK_QUESTION_MAX_CHARS - 1)}…`;
}

function normalizeConsentOptions(q) {
  const raw = Array.isArray(q?.options) ? q.options : [];
  const options = [];
  const seen = new Set();
  for (const item of raw) {
    const label = String(item?.label ?? '').trim().slice(0, ASK_LABEL_MAX_CHARS);
    if (!label || seen.has(label)) continue;
    seen.add(label);
    const desc = typeof item?.description === 'string' && item.description.trim()
      ? item.description.trim()
      : q?.intent?.kind === 'approval' && label === q.intent.approve
        ? '允许本次桌面操作请求'
        : q?.intent?.kind === 'approval' && label === q.intent.reject
          ? '拒绝本次桌面操作请求'
          : undefined;
    options.push({ label, ...(desc ? { description: desc } : {}) });
    if (options.length >= ASK_MAX_OPTIONS) break;
  }
  if (options.length < ASK_MIN_OPTIONS) {
    for (const fallback of ['Allow', 'Deny']) {
      if (options.length >= ASK_MIN_OPTIONS) break;
      if (!seen.has(fallback)) {
        seen.add(fallback);
        options.push({ label: fallback });
      }
    }
  }
  return options;
}

/**
 * Bridge between NewMate's own agent loop and DSH's official CUA provider (`dsh-cua`).
 *
 * Official `cua_run_code` / `cua` tools are registered per-Agent rather than globally, require a
 * live `execution.agent` (with `provider`/`model` options for screenshot sizing), publish their API
 * reference through `ctx.systemPrompt`, and ask for app/system-input consent via
 * `user-questions/request`. This bridge maintains a dedicated in-memory side Agent (`origin: 'side'`)
 * so official CUA works seamlessly from standalone NewMate chats, WeChat, scheduled todos, and
 * PTC conversations alike, while routing consent prompts back to `mate.ask` and passing through
 * screenshot attachments intact.
 */
export function createOfficialCuaBridge({ ctx, root, getModel = () => null, getMate = () => null,
  logger, sessionModules = loadSessionModules, loadHostModule = hostModule } = {}) {
  let handle = null;
  let agent = null;
  let creating = null;
  let disposed = false;
  let webFallback;
  const registry = () => ctx?.get?.('agents') ?? ctx?.agents;

  const syncAgentModel = (target) => {
    const model = getModel?.();
    if (!handle || !target?.options || !model?.provider || !model?.model) return;
    target.options.provider = model.provider;
    target.options.model = model.model;
  };

  const isOwnedAgent = (candidate) => {
    if (!candidate) return false;
    if (agent && candidate === agent) return true;
    return false;
  };

  const unregisterQuestions = typeof ctx?.on === 'function'
    ? ctx.on('user-questions/request', async (request, next) => {
        if (disposed || !agent || request?.agent !== agent) return next();
        const mate = getMate?.();
        if (typeof mate?.ask !== 'function') {
          throw await createCancelledError('NewMate question bridge is unavailable');
        }
        const answers = [];
        for (const q of Array.isArray(request.questions) ? request.questions : []) {
          const outcome = await mate.ask(
            { question: clampQuestionText(q), options: normalizeConsentOptions(q) },
            { signal: request.signal, approval: q.intent?.kind === 'approval' },
          );
          if (!outcome?.ok) {
            throw await createCancelledError(outcome?.error || 'The user dismissed the Computer Use approval request');
          }
          if (outcome.answer?.label) {
            answers.push({ id: q.id, selected: [outcome.answer.label] });
          } else if (outcome.answer?.text) {
            answers.push({ id: q.id, selected: [], custom: outcome.answer.text });
          } else {
            throw await createCancelledError('No valid consent choice was provided');
          }
        }
        return { answers };
      }, { global: true, prepend: true })
    : null;

  async function disposeAgent() {
    const current = handle;
    handle = null;
    agent = null;
    if (current && typeof current.dispose === 'function') {
      try { await current.dispose(); } catch (error) {
        logger?.warn?.(`newmate/official-cua: side agent dispose failed: ${error?.message ?? error}`);
      }
    }
  }

  async function ensureAgent() {
    if (disposed) return null;
    if (agent) {
      const agents = registry();
      const alive = typeof agents?.get === 'function' ? agents.get(agent.id) === agent : true;
      if (alive) {
        syncAgentModel(agent);
        return agent;
      }
      await disposeAgent();
    }
    if (!creating) {
      creating = (async () => {
        const agents = registry();
        const modules = await sessionModules();
        if (agents && typeof agents.createFromData === 'function' && modules) {
          const cwd = path.resolve(root || process.cwd(), 'Work');
          fs.mkdirSync(cwd, { recursive: true });
          const model = getModel?.();
          const id = `${SIDE_AGENT_PREFIX}${randomUUID()}`;
          // NewMate calls the exposed CUA program directly. The PTC root exposes
          // only run_code, so inheriting the desktop's default preset can hide it.
          const header = modules.buildSessionHeader(id, { cwd, origin: 'side', delegationDepth: 0, agentPreset: 'standard' });
          const data = new modules.ArraySessionData({ header, inheritedEventCount: 0, events: [] });
          const created = await agents.createFromData(data, {
            mode: 'create',
            agentOptions: model?.provider && model?.model ? { provider: model.provider, model: model.model } : {},
          });
          if (disposed) {
            await created?.dispose?.().catch(() => {});
            return null;
          }
          handle = created;
          agent = created?.agent ?? null;
          syncAgentModel(agent);
          return agent;
        }
        return null;
      })().catch((error) => {
        logger?.warn?.(`newmate/official-cua: create side agent failed: ${error?.message ?? error}`);
        return null;
      }).finally(() => { creating = null; });
    }
    return creating;
  }

  async function readGuidance(targetAgent) {
    try {
      const prompt = ctx?.get?.('systemPrompt') ?? ctx?.systemPrompt;
      if (typeof prompt?.assemble !== 'function') return '';
      const assembly = await prompt.assemble({ scope: targetAgent });
      const section = (assembly?.sections || []).find((entry) => entry?.name === CUA_PROMPT_SECTION_NAME);
      return typeof section?.text === 'string' ? section.text.trim() : '';
    } catch {
      return '';
    }
  }

  async function prepare() {
    if (disposed || !officialCuActive(ctx)) return null;
    const targetAgent = await ensureAgent();
    if (!targetAgent) return null;
    const def = safeGetTool(ctx?.tools, 'cua_run_code', targetAgent)
      || safeGetTool(ctx?.tools, 'cua', targetAgent);
    if (!def) return null;
    const guidance = await readGuidance(targetAgent);
    const toolName = String(def.name);
    return { agent: targetAgent, toolName, guidance, definition: bindTool(targetAgent, def, toolName) };
  }

  async function prepareWeb() {
    const targetAgent = await ensureAgent();
    if (!targetAgent) return {};
    const direct = Object.fromEntries(Object.entries(NATIVE_WEB_ALIASES).flatMap(([alias, name]) => {
      const def = safeGetTool(ctx?.tools, name, targetAgent);
      return def ? [[alias, bindTool(targetAgent, def, alias, { web: true })]] : [];
    }));
    if (Object.keys(direct).length === Object.keys(NATIVE_WEB_ALIASES).length) return direct;
    try {
      const fallback = await (webFallback ??= import('./native-web.js').then(({ createNativeWebFallback }) =>
        createNativeWebFallback({ ctx, loadHostModule, logger })));
      const local = await fallback?.(targetAgent, getModel?.(), direct) ?? {};
      return { ...local, ...direct };
    } catch (error) {
      logger?.warn?.(`newmate/web: native tools unavailable: ${error?.message ?? error}`);
      return direct;
    }
  }

  function bindTool(targetAgent, def, alias, { web = false } = {}) {
    const toolName = def.name;
    return {
      name: alias,
      description: String(def.description ?? ''),
      parameters: def.parameters ?? { type: 'object' },
      async execute(args, { signal } = {}) {
        if (disposed || (!web && !officialCuActive(ctx))) {
          throw Object.assign(new Error('Official DSH Computer Use is not active'), { code: 'official_cu_inactive' });
        }
        syncAgentModel(targetAgent);
        const invoke = (opSignal) => {
          if (web) {
            const route = getModel?.();
            const request = targetAgent.session?.requestContext?.();
            if (route?.provider && route?.model &&
              (request?.provider !== route.provider || request?.model !== route.model)) {
              targetAgent.session?.append?.('request/context', { provider: route.provider, model: route.model });
            }
          }
          const call = () => executeOneWithContexts(ctx.tools, {
            callId: `newmate-cua:${randomUUID()}`,
            name: toolName,
            arguments: args ?? {},
            signal: opSignal ?? signal,
            agent: targetAgent,
          });
          const agents = registry();
          return typeof agents?.withInitiator === 'function'
            ? agents.withInitiator(targetAgent, call)
            : call();
        };
        const batch = typeof targetAgent.runMaintenance === 'function'
          ? await targetAgent.runMaintenance((maintenance) => {
              const opSignal = signal && maintenance ? AbortSignal.any([signal, maintenance]) : (signal ?? maintenance);
              return invoke(opSignal);
            })
          : await invoke(signal);
        return {
          __newmarkToolResult: true,
          outcome: batch.result,
          additionalContexts: batch.additionalContexts,
        };
      },
    };
  }

  /**
   * THE NATIVE TOOL SCOPE NEWMATE'S OWN RUNS BORROW.
   *
   * Not a Computer Use concern, and deliberately the same Agent: this side Agent is the one
   * place this bundle keeps a live `execution.agent` outside any conversation, and it is created
   * on the `standard` preset for the reason stated in `ensureAgent` — a PTC preset's root
   * exposes nothing but `run_code`, so inheriting the desktop's default would hide every tool
   * behind the program transport. That property is exactly what NewMate's general tools need:
   *
   *   - a conversation whose preset presents PTC lists only `run_code`, and
   *   - a standalone chat (page, pet, WeChat) has no conversation and reads the host
   *     composition, which carries no file or shell tool at all.
   *
   * In both cases the run was offered nothing it could execute by name. Handing it this scope
   * gives it the host's own `pwsh`/`read`/`write` registrations with a real Agent behind them,
   * so host policy, approvals and the sandbox decision still apply — the difference between a
   * shell that is aligned and one that is merely listed.
   */
  async function hostScope() {
    return ensureAgent();
  }

  async function releaseInputs() {
    if (!agent) return;
    try {
      await ctx?.get?.('cuaPrograms')?.releaseInputs?.(agent);
    } catch (error) {
      logger?.warn?.(`newmate/official-cua: releaseInputs failed: ${error?.message ?? error}`);
    }
  }

  async function dispose() {
    disposed = true;
    try { unregisterQuestions?.(); } catch {}
    await creating;
    await disposeAgent();
  }

  return {
    prepare,
    prepareWeb,
    hostScope,
    releaseInputs,
    dispose,
    isOwnedAgent,
    currentAgent: () => agent,
  };
}
