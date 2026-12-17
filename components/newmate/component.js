import { memoryDelta } from './lib/memory-delta.js';
import path from 'node:path';
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { durableState } from '../../lib/durable-state.js';
import { currentConversation, deliverConversation, conversationPaused, conversationModel } from '../../lib/conversation-delivery.js';
import { classifyToolResult } from '../agent-api/lib/contract.js';
import { createErrorLog } from '../../lib/errors.js';
import { withNewMateContext, newMateContext } from '../../lib/newmate-context.js';
import { detectPresentation, executeOne, readToolSchemas } from '../../lib/tool-batch.js';
import { createMemoryContext, retrieveLongTermMemory } from './lib/memory-context.js';
import { computerUseCaller, withComputerUseCaller, withComputerUseOwner } from '../../lib/cu-caller.js';
import { createLoopStatus } from './lib/agent-loop.js';
import { createLoopTrace, recordLoopEvent, finalizeLoopTrace, rememberLoopTrace, withLoopTraceHistory, withLoopTraceSweepRows } from './lib/loop-context.js';
import { NATIVE_WEB_ALIASES, OFFICIAL_CU_TOOLS } from './lib/official-cua-bridge.js';
import { NEWMATE_ASK_TOOL, createAskTool, ASK_MIN_OPTIONS, ASK_MAX_OPTIONS, ASK_QUESTION_MAX_CHARS, ASK_LABEL_MAX_CHARS } from './lib/ask.js';
import {PROACTIVE_STYLE,proactiveMessageGate} from './lib/proactive-message.js';
import {todoInput,todoMessageId,nextActivation} from './lib/todo-list.js';
import {REPLY_PROTOCOL,MAX_SELF_ACTIVATE_CHAIN,normalizeReply,bubbleText,toPlain} from './lib/reply-format.js';
import {INITIATIVE_DEFAULTS,PACES,MINUTE,HOUR,DAY,MAX_EVIDENCE_ATTEMPTS,QUIET_STEP_MINUTES,QUIET_LAST_MINUTES,initiativeGate,forcedInitiativeGate,messageGate,nextGap,touchDay,recordMessage,isQuiet,paceThreshold,paceTimeWeight,paceForcedInterval,quietBoundary,quietWindow,quietClock} from './lib/initiative.js';
import { MONITOR_DEFAULTS, evaluateWorkspaces, settle } from './lib/workspace-diff.js';
import { DIGEST_DEFAULTS, surveyChanges, summariseChanges, digestBlock } from './lib/change-digest.js';
import { createCoreMemory, CORE_MEMORY_TOOL_NAME } from './lib/core-memory.js';
import { NEWMATE_INTERIM_TOOL, INTERIM_MAX_CHARS, INTERIM_MAX_PER_RUN, INTERIM_MIN_GAP_MS, INTERIM_PLAIN_MAX_CHARS } from './lib/interim.js';
import { NEWMATE_SHELL_TOOL, HOST_SHELL_TOOLS } from './lib/shell.js';
import { buildDshDigest, summariseConversations } from './lib/dsh-digest.js';
import { attachmentBlock, normalizeAttachments, readUploadContent, saveUpload, UPLOAD_EXCERPT_CHARS, UPLOAD_MAX_PER_MESSAGE } from './lib/upload-store.js';
import { JUDGE_SYSTEM_PROMPT } from '../agent-api/lib/llm-seam.js';
import { configuredPretokenChecks, readPretokenPlan, createStartupCheckFamily, createTrustedWorkspaceChangesCheck, normalizeStartupChecksSnapshot, renderStartupChecksForPrompt, STARTUP_CHECK_FAMILY_VERSION } from './lib/startup-checks.js';
import { companionHintsForTime } from './lib/companion-hints.js';
import { pickLocaleText, resolveLocale } from '../../lib/locale.js';
import { CLAWBOT_FILE, CLAWBOT_TEXT, COMMUNICATION_FAMILY } from './lib/communication-tools.js';
import { createMessageSourceRegistry, renderSourceLine, routingHint, replyAddress, SOURCE_CHAT_INPUT, SOURCE_DSH_CONVERSATION, SOURCE_PROACTIVE_SELF_ACTIVATION, SOURCE_WECHAT_CLAWBOT } from './lib/message-source.js';
import { AUTO_SWEEP_COOLDOWN_MS, MEMORY_SWEEP_TIMEOUT_MS, MEMORY_SWEEP_MAX_STEPS, MEMORY_SWEEP_TOOLS, MEMORY_SWEEP_OUTPUT_SCHEMA, activeEpochMessages, contextHistorySize, extractContextAnchors, formatLoopMessagesForSweep, formatSweepTranscript, buildMemorySweepPrompt } from './lib/memory-sweep.js';

export const UNIFIED_THREAD_ID = 'default';

/**
 * A local wall-clock stamp WITH its offset.
 *
 * The prompt used to hand the model an ISO string ending in Z (UTC) next to the words "本机时区":
 * measured 2026-10-27 07:55 local, NewMate quoted "现在 23:55，时间不早了" — it read the UTC hour as
 * if it were local, and its own next message admitted the two could not both be true. A time the
 * model has to reconcile is a time it will get wrong, so the prompt now states one unambiguous local
 * instant with its offset, plus the user message's own send time.
 */
/**
 * One run's answer as {rich, plain}. The envelope's own text/plain win; a model that answered with
 * anything else still yields a displayable rich reply and a derived plain one.
 */
const readReply = (envelope) => {
  const structured = envelope?.result?.structured;
  return normalizeReply(typeof structured?.text === 'string' || structured?.reply === false
    ? structured : envelope?.result?.output);
};

const localStamp = (ms) => {
  const d = new Date(Number(ms) || 0);
  const p = (value) => String(value).padStart(2, '0');
  const offset = -d.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${sign}${p(Math.floor(Math.abs(offset) / 60))}:${p(Math.abs(offset) % 60)}`;
};


/**
 * The tool group a NewMate run may use. ONE list, read four ways: it is the group a run's allow
 * list is drawn from, it is the group whose schemas initialization describes, it is the source of
 * the ComputerUse names the lease rule keys on, and it is what the gates compare against.
 *
 * Names only - never schemas - because the schema must come from the LIVE registry: a tool this
 * bundle registers and a tool a plugin provides are described the same way, and a name the
 * current exposure does not carry is reported as missing instead of being described as callable.
 *
 * THE CONDITIONAL NAMES, whose conditions come from the persona rather than from the registry:
 *   newmate_task                    only on turns bound to an origin conversation
 *   computer_use / screen_capture / newmate_search   only on a run a person asked for - a
 *                                   chat turn, or a todo activation the user scheduled -
 *                                   because an autonomous check-in has no request behind it and
 *                                   neither a desktop takeover nor a web lookup belongs to it.
 * The schema projection still describes both, because the group is the whole surface NewMate may
 * ever use; a schema is not a grant, and `newMateRunTools` is what one run is offered.
 */
export const NEWMATE_RUN_TOOLS = Object.freeze([
  'memory_lab_read', 'memory_lab_query', 'memory_lab_root_tags', 'memory_lab_subtag_tree',
  'memory_lab_update', 'memory_lab_reindex', 'memory_lab_tag_review', 'memory_lab_tag_apply',
  'shortMemory_add', 'shortMemory_recall', 'shortMemory_where', 'shortMemory_size',
  'newmate_todo_add', 'newmate_todo_list', 'newmate_todo_cancel',
  'computer_use_fast', 'computer_use', 'screen_capture', ...Object.keys(NATIVE_WEB_ALIASES), NEWMATE_ASK_TOOL, 'newmate_task',
  'newmate_wechat_send_file', 'newmate_wechat_send_text', 'newmate_attachment_read',
  'newmate_conversation_list', 'newmate_conversation_new', 'newmate_conversation_send', 'newmate_conversation_read',
  CORE_MEMORY_TOOL_NAME, NEWMATE_INTERIM_TOOL, NEWMATE_SHELL_TOOL,
]);

/** ComputerUse tools and the owner label every NewMate lease carries. */
export const NEWMATE_CU_TOOLS = Object.freeze(['computer_use_fast', 'computer_use', 'screen_capture']);
/**
 * The group members a PERSON must have asked for: a desktop takeover and a web lookup are both
 * actions against the outside world, not background bookkeeping. A run constructor withholds
 * them from every autonomous check, and the persona states the same boundary.
 */
/**
 * The group members a PERSON must have asked for: a desktop takeover, a web lookup and a file the
 * user is about to receive on their phone. All four are actions against the outside world rather than
 * background bookkeeping, and a file can never be recalled once it has been sent - which is also why
 * sending one is not something an unprompted self-check may decide to do.
 */
export const NEWMATE_REQUEST_TOOLS = Object.freeze([...NEWMATE_CU_TOOLS, ...OFFICIAL_CU_TOOLS, ...Object.keys(NATIVE_WEB_ALIASES), NEWMATE_ASK_TOOL, 'newmate_wechat_send_file', NEWMATE_SHELL_TOOL]);
/**
 * The ComputerUse owner a NewMate run binds for its whole duration.
 *
 * Not the requesting conversation's session id, and not the shared 'dsh' fallback. A lease has no
 * expiry and is released only by its own owner, so a stable NewMate label is what makes the
 * release path safe: NewMate can release a lease it took, and cannot release - or be confused
 * with - the lease of the conversation that asked it to work.
 */
export const NEWMATE_CU_OWNER = 'newmate';
/** The bound on one lease-release call; a stuck backend must not hold the task queue open. */
export const NEWMATE_CU_RELEASE_TIMEOUT_MS = 8000;

/**
 * The exact allow list one run is offered.
 *
 * `automatic` is the run a scheduled self-check starts (self_activation / measurement); it gets
 * no ComputerUse tools and no `newmate_task`. `origin` is the DSH conversation the task is bound
 * to, and only a user-initiated turn can carry `newmate_task` back to it.
 *
 * `hostShell` is the host's OWN shell tool name when the run's reach carries one. `newmate_shell`
 * is the fallback for the case where it does not, so a host that offers `pwsh`/`bash`/`shell`
 * never sees `newmate_shell` at all — the fallback cannot quietly become the usual path.
 */
export function newMateRunTools({ automatic = false, origin, officialCu = false, general = [], communication = null, hostShell = '' } = {}) {
  // Derived here rather than trusted from the caller: a run constructor that forgot to pass the
  // host's shell name must not accidentally hand out the fallback alongside the real thing.
  const shell = hostShell || general.find((name) => HOST_SHELL_TOOLS.includes(name)) || '';
  const offered = NEWMATE_RUN_TOOLS.filter((name) => name !== 'newmate_task'
    && (name !== NEWMATE_SHELL_TOOL || !shell)
    && (communication === null || (name !== CLAWBOT_FILE && name !== CLAWBOT_TEXT))
    && (!officialCu || name !== 'screen_capture')
    && (!automatic || !NEWMATE_REQUEST_TOOLS.includes(name)
      && name !== 'newmate_conversation_new' && name !== 'newmate_conversation_send'));
  if (!automatic) offered.push(...general);
  if (communication) offered.push(...Object.keys(communication.definitions));
  return !automatic && origin ? [...offered, 'newmate_task'] : offered;
}

function isGeneralHostTool({ name }) {
  return !NEWMATE_RUN_TOOLS.includes(name) && !OFFICIAL_CU_TOOLS.includes(name)
    && !Object.values(NATIVE_WEB_ALIASES).includes(name)
    && !/^(newmate_|memory_lab_|shortMemory_|agent_api_|heartbeat_)/i.test(name)
    && !['run_code', 'goal_restore', 'compact_context'].includes(name);
}

export function createNewMate({ root, tools, agents, goals = () => null, now = Date.now, locale = () => 'zh', logger, onNotify = async () => {}, onCompanion = async () => {}, onPresence = () => {}, onPetExpression = () => {}, officialCua = null, hostScope = async () => null, hostScopeNow = () => null, environment=()=>({ready:true,idleMs:2*MINUTE}), dshConversations = null, hasOfficialCu = () => false, getDesktopTools = () => null, trustedWorkspaceRoots = null, privateTools = {}, communicationFamily = null, extraSources = [] }) {
  const getLocale = typeof locale === 'function' ? () => resolveLocale(locale()) : () => resolveLocale(locale);
  const tr = (zh, en) => pickLocaleText(getLocale(), zh, en);
  const messageSources = createMessageSourceRegistry();
  for (const entry of Array.isArray(extraSources) ? extraSources : []) {
    if (entry && typeof entry === 'object') messageSources.register(entry);
  }
  const setPetExpression = (name, options = {}) => {
    try { onPetExpression?.(name, options); } catch {}
  };
  const failures = createErrorLog({root,logger});
  // The live view of the run in flight: what the page, newmate_state and the MCP status read.
  const live = createLoopStatus(now);
  // The initialization payload is built once at construction and rebuilt whenever memory moves.
  // It carries the persona, short memory, and the live tool schemas. Long-term passages are per run.
  /**
   * The core memory store, created with the component so the budget and the section shape are this
   * companion's own facts rather than settings a caller could widen. Handed to the prefix builder as
   * a READER, so `lib/memory-context.js` never learns how the store is written.
   */
  const core = createCoreMemory(root, now);
  function conversationScope(origin) {
    try { return origin ? agents?.()?.get?.(origin) : undefined; } catch { return undefined; /* The origin may have closed. */ }
  }
  /**
   * THE SCOPE A RUN'S GENERAL TOOLS ARE PROJECTED FROM *AND* DISPATCHED IN.
   *
   * One scope, both halves: `agent-api` offers a run the entries of a scope and resolves its
   * calls there, so a run offered a scope it cannot execute in answers `UNKNOWN_TOOL` on every
   * host tool it lists. Two measured host facts decide which scope that may be:
   *
   *   1. A conversation whose preset presents PTC exposes exactly ONE entry, `run_code` — the
   *      host's program transport, which this bundle's runs are deliberately not given. Under it
   *      a named general tool is not merely unreachable, it is unlistable.
   *   2. A standalone NewMate chat (the page, the desktop pet, the WeChat channel) has no
   *      conversation at all, so it reads the host composition — measured 2026-12-10 on
   *      DSH 0.2.3-alpha.4 as seven tools and NO file or shell tool at all (`load_workspace_dependencies`,
   *      `enter_worktree`, `exit_worktree`, `team_task_*`).
   *
   * Both roads left NewMate without a shell. The answer is the scope this bundle already keeps
   * for its own work: the native side Agent behind `lib/official-cua-bridge.js` (the `standard`
   * preset, `origin: 'side'`, hidden from every conversation list), whose registrations are the
   * host's own shell and file tools. Adopting it when the conversation's scope cannot execute by
   * name gives the run a real `execution.agent`, so policy, approval and the sandbox decision
   * still apply, and keeps the offer and the dispatch in one layer. When no side Agent can be
   * created the previous behaviour is kept, not invented around.
   */
  async function runCatalog({ automatic = false, origin, allowDesktop = !automatic } = {}) {
    const conversation = conversationScope(origin);
    let scope = conversation;
    let hostReach = false;
    // No conversation at all, or one whose scope cannot execute by name: borrow the native scope.
    // (`detectPresentation` reports the host composition as `native` too, so the absent-conversation
    // case is decided by the scope being absent, not by that reading.)
    if (!automatic && (conversation === undefined || detectPresentation(tools, conversation) !== 'native')) {
      const host = await hostScope();
      if (host) { scope = host; hostReach = true; }
    }
    return buildCatalog({ automatic, origin, allowDesktop, scope, hostReach });
  }
  function buildCatalog({ automatic = false, origin, allowDesktop = !automatic, scope, hostReach = false }) {
    const presentation = detectPresentation(tools, scope);
    const reach = presentation === 'ptc' ? undefined : scope;
    const schemas = readToolSchemas(tools, reach);
    const communication = communicationFamily?.snapshot({
      automatic, scope: reach, cwd: scope?.session?.header?.cwd,
      canSend: () => {
        if (stopped || active?.signal.aborted) return false;
        if (!automatic) return true;
        const { settings } = store.peek();
        return settings.companion && settings.initiative && !isQuiet(settings, now()) && !(settings.snoozeUntil > now());
      },
    }) ?? null;
    const general = presentation === 'ptc' || (origin && !scope)
      ? [] : schemas.filter(entry => isGeneralHostTool(entry) && !communication?.targets.has(entry.name)).map(({ name }) => name);
    const desktopTools = allowDesktop ? getDesktopTools() : null;
    /**
     * THE HOST'S OWN SHELL, when this run's reach carries one. `newmate_shell` is the fallback for
     * the case where it does not, so this single answer — not a preference — decides which of the
     * two the model is offered, and the run context repeats it so a stale definition cannot
     * downgrade a sandboxed host shell into the direct fallback at call time.
     */
    const hostShell = general.find((name) => HOST_SHELL_TOOLS.includes(name)) ?? '';
    const names = newMateRunTools({ automatic, origin, officialCu: hasOfficialCu() && !desktopTools, general, communication, hostShell });
    return { scope, reach, presentation, hostReach, hostShell, general, schemas, desktopTools,
      names: names.filter(name => !NEWMATE_CU_TOOLS.includes(name)
        || (allowDesktop && (desktopTools ? desktopTools[name] : schemas.some(entry => entry.name === name)
          || (!tools?.getAll && !tools?.schemas)))),
      privateTools: { ...privateTools, ...communication?.definitions, ...desktopTools },
      communication };
  }
  /** The initialization payload's view of the same rule, without awaiting a creation. */
  function inspectionCatalog() {
    const scope = hostScopeNow() ?? undefined;
    const catalog = buildCatalog({ allowDesktop: true, scope, hostReach: scope !== undefined });
    return { ...catalog, names: [...catalog.names.filter(name => !catalog.general.includes(name)), 'newmate_task'] };
  }
  const nativeMemory = createMemoryContext(root,now,{toolSchemas:(catalog)=>catalog ?? inspectionCatalog(),coreMemory:()=>core.render()});
  nativeMemory();
  const store = durableState(path.join(root, 'newMate', 'state.json'), {
    schema: 3,
    threads: [{ id: UNIFIED_THREAD_ID, title: 'NewMate', created: now(), updated: now(), archived: false }],
    activeThreadId: UNIFIED_THREAD_ID,
    contextEpoch: { id: 1, at: 0, reason: 'initial', source: 'boot', sweep: null, startupChecksAt: 0 },
    contextEpochs: [],
    startupChecks: { familyVersion: STARTUP_CHECK_FAMILY_VERSION, collectedAt: 0, checks: [] },
    settings: { companion: false, notifications: false },
    messages: [],
    tasks: [],
    loopTraces: [],
    scheduledSelfActivation: null,
    measurements: {},
    lastResponse: 0,
  });
  const snapshotStore = durableState(path.join(root, 'newMate', 'watch-snapshots.json'), { snapshots: {} }, { compact: true });
  const readWatchSnapshots = () => snapshotStore.peek()?.snapshots || {};
  const writeWatchSnapshots = (snapshots) => snapshotStore.change((snapState) => {
    snapState.snapshots = snapshots && typeof snapshots === 'object' ? snapshots : {};
  });
  const needsUnifiedNormalization = (s) => {
    if (!s || s.schema !== 3 || s.activeThreadId !== UNIFIED_THREAD_ID) return true;
    if (!Array.isArray(s.threads) || s.threads.length !== 1 || !s.threads[0] || s.threads[0].id !== UNIFIED_THREAD_ID || s.threads[0].archived) return true;
    if (Array.isArray(s.messages) && s.messages.some(m => m && m.threadId !== UNIFIED_THREAD_ID)) return true;
    if (!s.contextEpoch || typeof s.contextEpoch !== 'object' || !Array.isArray(s.contextEpochs)) return true;
    return false;
  };
  if (needsUnifiedNormalization(store.read())) store.change(s => {
    const oldActiveId = typeof s.activeThreadId === 'string' ? s.activeThreadId : '';
    const oldThreads = Array.isArray(s.threads) ? s.threads : [];
    const oldActive = oldThreads.find(t => t && t.id === oldActiveId);
    const messages = (Array.isArray(s.messages) ? s.messages : []).map((message, index) => ({ message, index }));
    messages.sort((a, b) => ((Number(a.message?.at) || 0) - (Number(b.message?.at) || 0)) || (a.index - b.index));
    const sorted = messages.map(({ message }) => ({ ...message, threadId: UNIFIED_THREAD_ID }));
    const firstAt = Number(sorted[0]?.at) || now();
    const lastAt = Number(sorted[sorted.length - 1]?.at) || firstAt;
    // Preserve continuity from the previously active segment without re-injecting the whole archive into model prompts.
    const migratedEpochAt = Number(oldActive?.created) || Number(s.lastThreadRotation?.at) || 0;
    s.schema = 3;
    s.messages = sorted;
    s.threads = [{ id: UNIFIED_THREAD_ID, title: 'NewMate', created: firstAt, updated: lastAt, archived: false }];
    s.activeThreadId = UNIFIED_THREAD_ID;
    s.settings = { companion: false, notifications: false, ...(s.settings || {}), notifications: false };
    for (const task of (Array.isArray(s.tasks) ? s.tasks : [])) task.threadId = UNIFIED_THREAD_ID;
    for (const todo of (Array.isArray(s.todos) ? s.todos : [])) todo.threadId = UNIFIED_THREAD_ID;
    if (!s.contextEpoch || typeof s.contextEpoch !== 'object') {
      s.contextEpoch = { id: 1, at: migratedEpochAt, reason: 'migrated', source: 'migration', sweep: null, startupChecksAt: 0 };
    }
    if (!Array.isArray(s.contextEpochs)) s.contextEpochs = [];
    s.startupChecks = normalizeStartupChecksSnapshot(s.startupChecks);
  });
  if(store.read().settings.notifications!==false)store.change(s=>{s.settings.notifications=false;});
  const initial=store.read();
  if(!initial.initiative||initial.initiative.enabledAt===undefined||initial.initiative.lastForcedAt===undefined||initial.initiative.forcedSent===undefined||Object.keys(INITIATIVE_DEFAULTS).some(k=>initial.settings[k]===undefined))store.change(s=>{
    s.settings={...INITIATIVE_DEFAULTS,...s.settings};s.initiative ||= {nextAttemptAt:now()+20*MINUTE,lastUserAt:Math.max(0,...s.messages.filter(m=>m.role==='user').map(m=>m.at||0)),lastMessageAt:0,unanswered:0,attempts:0,sent:0,day:'',signals:[]};s.initiative.enabledAt??=now();s.initiative.lastForcedAt??=Math.max(Number(s.initiative.enabledAt)||0,now());s.initiative.forcedSent??=0;
  });
  /**
   * The workspace monitor's durable half: the last snapshot per workspace and the accumulator that
   * survives a restart. It lives in the same state file as everything else, so the start-up
   * comparison (the first of the user's five requirements) compares against what the PREVIOUS run
   * saw, not against nothing.
   */
  if(!store.read().watch||typeof store.read().watch!=='object')store.change(s=>{s.watch={roots:[],acc:0,runs:0,lastRunAt:0,lastScore:0,lastDescription:'',lastEvent:null};});
  if(store.peek().watch&&Object.prototype.hasOwnProperty.call(store.peek().watch,'snapshots')){
    const legacySnapshots=store.peek().watch.snapshots;
    if(legacySnapshots&&typeof legacySnapshots==='object'&&Object.keys(legacySnapshots).length>0){
      snapshotStore.change((snapState)=>{snapState.snapshots={...legacySnapshots,...(snapState.snapshots||{})};});
    }
    store.change((s)=>{
      if(s.watch&&typeof s.watch==='object'){
        if(!Array.isArray(s.watch.roots)){
          s.watch.roots=Object.keys(s.watch.snapshots&&typeof s.watch.snapshots==='object'?s.watch.snapshots:{});
        }
        delete s.watch.snapshots;
      }
    });
  }
  // The monitor's knobs are NewMate settings (the user's requirement 5: configurable in the plugin
  // settings). They are seeded once so the settings page reads a real value rather than a default
  // it has to invent, and a missing key never changes behaviour.
  // The threshold became the initiative level's business, so a value left in an old state file is
  // removed rather than left visible as a setting nothing reads any more.
  if(store.read().settings.watchThreshold!==undefined)store.change(s=>{delete s.settings.watchThreshold;});
  if(['watchEnabled','watchIntervalMinutes','watchDepth','watchDshWeight'].some(key=>store.read().settings[key]===undefined))store.change(s=>{s.settings={watchEnabled:true,watchIntervalMinutes:MONITOR_DEFAULTS.intervalMinutes,watchDepth:MONITOR_DEFAULTS.depth,watchDshWeight:MONITOR_DEFAULTS.dshWeight,...s.settings};});
  /**
   * THE QUIET WINDOW'S UNITS MOVED FROM HOURS TO HALF-HOURS (0.3.91).
   *
   * A state file written before that holds an hour (0..23); the new shape is minutes on a 30-minute
   * grid. The conversion runs once, in place, so the settings page, the gate and the receipts all read
   * the same unit - and a fresh install (no key yet) is seeded with the defaults by the migration above.
   */
  {
    const settings=store.read().settings||{},start=quietBoundary(settings.quietStart,INITIATIVE_DEFAULTS.quietStart),end=quietBoundary(settings.quietEnd,INITIATIVE_DEFAULTS.quietEnd);
    if(start!==settings.quietStart||end!==settings.quietEnd)store.change(s=>{s.settings.quietStart=start;s.settings.quietEnd=end;});
  }
  const bootReadyAt=now()+2*MINUTE;
  if(!Array.isArray(store.read().todos))store.change(s=>{s.todos=[];});
  if(!Array.isArray(store.read().loopTraces))store.change(s=>{s.loopTraces=[];});
  /* THE RESTART REPORT IS RETIRED (0.3.79). An older version accepted tasks of kind 'update_report',
   * created by heartBeat so the companion would narrate an update restart. That coupling is gone; a
   * task left in a state file is cancelled here instead of running once as an unsolicited turn and
   * publishing a restart notice into the user's conversation. */
  if(store.read().tasks.some(t=>t.kind==='update_report'))store.change(s=>{for(const task of s.tasks)if(task.kind==='update_report'){task.status='cancelled';task.error='restart_report_decoupled';}});
  // Notification always follows the durable message receipt. Never notify it again on restart.
  if(store.read().todos.some(t=>t.status==='delivering'))store.change(s=>{for(const t of s.todos)if(t.status==='delivering'){const m=s.messages.find(m=>m.id===todoMessageId(t.id));Object.assign(t,m?{status:'delivered',deliveredAt:m.at,messageId:m.id,threadId:m.threadId}:{status:'pending'});}});
  const memoryMarker=()=>['index.json','short-memory.json'].map(name=>{try{const stat=fs.statSync(path.join(root,'Memory Lab',name));return`${stat.size}:${stat.mtimeMs}`;}catch(error){if(error.code==='ENOENT')return'absent';throw error;}}).join('|');
  /**
   * The two fingerprints a memory change is detected with.
   *
   * They are read back from the last DELIVERED contact, not from "now": a module-local value restarts
   * equal to the current state, so a memory change made while the host was off could never be seen.
   */
  let engagedAt=0,lastProbeAt=-Infinity,lastMemoryKey=store.read().initiative?.memoryKey||nativeMemory().key,lastMemoryMarker=store.read().initiative?.memoryMarker||memoryMarker();
  let readingUntil=0;
  const readers=new Map();
  const presence=(focused,client='legacy',sequence)=>{
    if(typeof client!=='string'||!client||client.length>100)throw Error(tr('阅读窗口标识无效', 'Invalid reader client identifier'));
    const previous=readers.get(client);
    if(Number.isFinite(sequence)&&previous&&sequence<=previous.sequence)return false;
    readers.set(client,{until:focused?now()+7000:0,sequence:Number.isFinite(sequence)?sequence:(previous?.sequence||0)+1,at:now()});
    if(focused){engagedAt=now();const a=store.read().attention?.[store.read().activeThreadId];if(!a?.lastFocusedAt||now()-a.lastFocusedAt>=MINUTE)store.change(s=>{s.attention ||= {};const a=s.attention[s.activeThreadId] ||= {};a.lastFocusedAt=now();});}
    for(const [key,value]of readers)if(now()-value.at>10000)readers.delete(key);
    readingUntil=Math.max(0,...[...readers.values()].map(r=>r.until));onPresence(readingUntil);return true;
  };
  const thread = () => {
    const s = store.read();
    const selected = (Array.isArray(s.threads) ? s.threads : []).find(t => t && t.id === UNIFIED_THREAD_ID);
    if (selected) return selected;
    const unified = { id: UNIFIED_THREAD_ID, title: 'NewMate', created: now(), updated: now(), archived: false };
    store.change(st => {
      st.threads = [unified];
      st.activeThreadId = UNIFIED_THREAD_ID;
    });
    return unified;
  };
  const notify = async message => {
    const settings=store.read().settings;
    if(settings.companion){const state=store.read();const muted=isQuiet(settings,now())||settings.snoozeUntil>now()||(message.proactive&&state.initiative.lastInterruptAt&&now()-state.initiative.lastInterruptAt<30*MINUTE);
      if(muted)return{interrupted:false};
      store.change(s=>{s.initiative.lastInterruptAt=now();});
      try{await onNotify({...message,system:false,readerUntil:readingUntil});return{interrupted:true};}catch(error){failures.record({where:'newmate/notification',code:'notification_failed',message:error.message});}
    }return{interrupted:false};
  };
  let running = false, stopped = false, todoDelivering=false, active,activeAutomatic=false,activeTask=null,guide=null,manualRestart=false,userPreempted=false;
  let pendingStartupChecks = null;
  const startupLifetime = new AbortController();
  let refreshPromise = null, refreshAbort = null, refreshOwner = null;
  let recentSweep = null, foregroundBaseline = null;
  let lastLoopBudget = null, backgroundSweep = null;
  function companionHints(overrideLocale) {
    return companionHintsForTime(now(), overrideLocale ?? getLocale());
  }
  let refreshState = { running: false, source: null, reason: null, startedAt: 0, finishedAt: 0, lastResult: null, lastError: null };
  const workspaceChanges = createTrustedWorkspaceChangesCheck({
      inspectWorkspaces: async () => {
        if (typeof trustedWorkspaceRoots !== 'function') {
          const w = store.peek().watch;
          const snaps = Array.isArray(w?.roots) && w.roots.length ? w.roots : Object.keys(w?.snapshots || readWatchSnapshots() || {});
          return snaps.length ? inspectWorkspaces(snaps) : { ok: true, roots: [], digest: store.peek().watch?.digest || null };
        }
        const roots = await trustedWorkspaceRoots();
        return inspectWorkspaces(roots);
      },
      readWatch: () => store.peek().watch || {},
      now,
  });
  const startupChecks = createStartupCheckFamily([workspaceChanges]);
  function checkFamily(plan, signal) {
    const configured = configuredPretokenChecks(plan, tools, workspaceChanges, signal, communicationFamily?.snapshot().targets);
    return configured === null ? startupChecks : createStartupCheckFamily(configured);
  }
  async function collectStartupChecks(signal) {
    const plan = readPretokenPlan(root);
    if (pendingStartupChecks) {
      if (pendingStartupChecks.key === plan.key) return pendingStartupChecks.promise;
      try { await pendingStartupChecks.promise; } catch { /* Re-read the plan. */ }
      return collectStartupChecks(signal);
    }
    const checkSignal = signal ? AbortSignal.any([startupLifetime.signal, signal]) : startupLifetime.signal;
    const promise = (async () => {
      checkSignal.throwIfAborted();
      const snapshot = await checkFamily(plan, checkSignal).collect({ now, root, state: store.peek() });
      checkSignal.throwIfAborted();
      snapshot.configKey = plan.key;
      store.change(s => { s.startupChecks = snapshot; });
      return snapshot;
    })();
    pendingStartupChecks = { key: plan.key, promise };
    try { return await promise; }
    finally { pendingStartupChecks = null; }
  }
  /**
   * Why a scheduled item is still waiting, as a stable code the panel and the record can both read.
   *
   * A gate that only says "not yet" is indistinguishable from a broken gate: on 2026-10-28 14:00 a
   * reminder read "已到期 · 等待合适时机" for 12m47s and nothing anywhere said what it waited for.
   * The codes below are the complete answer, and only the two conditions a due item can actually
   * wait for are in it (2026-10-29).
   */
  const DEFERRAL = {companion_off:'陪伴未开启',newmate_running:'NewMate 正在运行',newmate_busy:'NewMate 队列未空',queue_full:'任务队列已满',model_unavailable:'模型尚未就绪'};
  const DEFERRAL_EN = {companion_off:'Companion is off',newmate_running:'NewMate is running',newmate_busy:'NewMate queue is busy',queue_full:'Task queue is full',model_unavailable:'Model is not ready yet'};
  const deferralReason = (code) => (getLocale() === 'en' ? DEFERRAL_EN[code] : DEFERRAL[code]) || code;
  /**
   * "Nothing was attempted" - agent-api exit 3. It is not an answer and it is not the user's fault:
   * on 2026-10-29 09:04 the user's 07:30 activation ran for 204 ms, hit `model_not_selected` (a fresh
   * bundle has authorised no model yet) and was written `failed`, which never retries. The item was
   * asked for by the user, so it goes back to pending with a short backoff instead of being burned.
   */
  const NOTHING_ATTEMPTED = /no model has been (?:authorised|selected)|model_not_selected/i;
  const NOTHING_ATTEMPTED_RETRY_MS = 5 * MINUTE;
  /**
   * How long a sentence that was already written may wait for a suitable moment.
   *
   * Super-agent calls the idea speculative execution: do the work on the environment signal, deliver
   * when the person is available. For a 240-character companion line the useful window is short - it
   * talks about "just now", so half an hour is the bound beyond which the sentence itself would be a
   * lie. Within it, a message prepared while you were typing or away is delivered without spending a
   * second model call.
   */
  const PREPARED_TTL_MS = 30 * MINUTE;
  /** Refusals that only mean "not yet": they keep a prepared message waiting instead of dropping it. */
  const PREPARED_WAIT = ['quiet_hours','snoozed','cooldown'];
  /**
   * NewMate's own queue: is this companion busy with, or about to start, a turn of its own?
   * Deliberately does NOT consult the DSH host - a turn running in another workspace is not NewMate
   * working, and treating it as such is what held the user's 14:00 reminder for 12 minutes.
   */
  function newmateBusyReason(){
    if(running)return 'newmate_running';
    return store.read().tasks.some(t=>t.kind==='chat'&&['pending','running'].includes(t.status))?'newmate_busy':null;
  }
  /** Idle means this companion is not working; the DSH host is deliberately not consulted. */
  function newmateIdle(){return newmateBusyReason()===null;}
  /**
   * The one gate every due item obeys: the companion switch, and NewMate being idle.
   *
   * The user's rule, in their words (2026-10-29): a todo that activates a NewMate conversation
   * "应该和 dsh 本体的会话没有任何关系，只需要投递给 newMate 并激活 newMate 的对话即可". So the
   * DSH host is not consulted here, and neither are quiet hours, snooze, the desktop, reading,
   * typing or drafts. Both modes therefore wait for exactly the same two things; what differs is
   * only what happens at the end - store the text, or run one turn.
   * Quiet hours and snooze are NOT here on purpose: they belong to notify(), which mutes the BUBBLE
   * while the message is still stored. Refusing delivery there would merge two different promises -
   * "it arrived" and "it interrupted you" - and the receipt records which of the two happened.
   *
   * What the old ladder cost, measured on the user's own record: an item due 2026-10-29 07:30 was
   * still pending at 08:49 reading "已到期 · 等宿主有会话在运行", because a session in another
   * workspace was running. A gate waits for what the action needs, not for what the host is.
   */
  function deliveryBlocker(){
    if(store.read().settings.companion!==true)return 'companion_off';
    return newmateBusyReason();
  }
  /** One predicate, one order: an item runs exactly when nothing refuses it. */
  function deliveryReady(){return deliveryBlocker()===null;}
  /**
   * Record why an item is waiting, and only when the reason CHANGES: the tick runs every 1.5 s, and
   * rewriting the same code on every pass would turn a diagnostic into a disk-thrash.
   */
  function defer(item,code){
    const t=store.read().todos.find(x=>x.id===item.id);
    if(!t||t.status!=='pending'||t.deferred?.code===code)return;
    store.change(s=>{const t=s.todos.find(x=>x.id===item.id);if(t&&t.status==='pending')t.deferred={code,at:now(),reason:deferralReason(code)};});
  }
  async function deliverDueTodo(){
    const state=store.read();
    /**
     * Due items, in order, but the FIRST ONE THAT CAN RUN wins - a blocked item must not hold the
     * queue behind it. Measured 2026-10-29: with the task queue full, a conversation item returned
     * silently and the reminder behind it was never delivered either.
     *
     * `retryAfter` is the backoff a failed-before-attempting activation leaves behind: the user
     * scheduled that item, so an outage is not an answer (see the catch below).
     */
    const due=state.todos.filter(t=>t.status==='pending'&&t.activateAt<=now()&&!(t.retryAfter>now())).sort((a,b)=>a.activateAt-b.activateAt||a.created-b.created);
    if(!due.length)return;
    let item=null;
    for(const candidate of due){
      const refusal=deliveryBlocker();
      if(refusal){defer(candidate,refusal);break;}
      if(candidate.mode==='conversation'&&(state.tasks.length>=2000||state.tasks.filter(t=>['pending','running'].includes(t.status)).length>=100)){defer(candidate,'queue_full');continue;}
      item=candidate;break;
    }
    if(!item)return;
    /**
     * One gate, both modes (2026-10-29). An activation is held by nothing a reminder is not held by,
     * because neither of them needs the host: the only two facts that can refuse a due item are "the
     * companion is off" and "NewMate is busy with a turn of its own". Whichever refuses is written to
     * the item, so the panel can say WHY instead of showing a bare "waiting for a good moment"
     * (the 2026-10-28 14:00 report).
     */
    const blocker=deliveryBlocker();
    if(blocker){defer(item,blocker);return;}
    if(item.mode==='conversation'){
      const claimedTodo=state.todos.find(t=>t.id===item.id);if(claimedTodo){delete claimedTodo.deferred;delete claimedTodo.retryAfter;}
      thread();
      const destination = UNIFIED_THREAD_ID;
      const id = item.repeat ? `${todoMessageId(item.id)}:${item.activateAt}` : todoMessageId(item.id);
      store.change(s=>{const t=s.todos.find(t=>t.id===item.id);if(t?.status!=='pending')return;if(!s.tasks.some(task=>task.id===id))s.tasks.push({id,todoId:item.id,kind:'todo_activation',prompt:item.content,destination:'newmate',threadId:destination,status:'pending',created:now(),...(item.origin?.startsWith('dsh-session:')?{origin:item.origin.slice('dsh-session:'.length)}:{})});Object.assign(t,{status:'activated',activatedAt:now(),taskId:id,threadId:destination});});
      return;
    }
    let claimed=false;store.change(s=>{const t=s.todos.find(t=>t.id===item.id);if(t?.status==='pending'){delete t.deferred;delete t.retryAfter;t.status='delivering';claimed=true;}});if(!claimed)return;
    try{
      let message=store.read().messages.find(m=>m.id===todoMessageId(item.id));
      if(!message){thread();const destination=UNIFIED_THREAD_ID;message={id:todoMessageId(item.id),todoId:item.id,threadId:destination,role:'assistant',text:item.content,at:now(),proactive:true,unread:true};store.change(s=>{s.messages.push(message);s.threads.find(t=>t.id===destination).updated=now();});await notify(message);}
      // A repeating reminder stays pending with its NEXT activation; a one-shot one is delivered.
      store.change(s=>{const t=s.todos.find(t=>t.id===item.id);if(!t)return;const receipt={deliveredAt:message.at,messageId:message.id,threadId:message.threadId,lastDeliveredAt:message.at,deliveries:(t.deliveries||0)+1};const next=item.repeat?nextActivation(item.repeat,now()):null;Object.assign(t,next?{...receipt,status:'pending',activateAt:next}:{...receipt,status:'delivered'});});
    }catch(error){const receipt=store.read().messages.find(m=>m.id===todoMessageId(item.id));store.change(s=>{Object.assign(s.todos.find(t=>t.id===item.id),receipt?{status:'delivered',deliveredAt:receipt.at,messageId:receipt.id,threadId:receipt.threadId}:{status:'failed',error:String(error.message)});});failures.record({where:'newmate/todo',code:'todo_delivery_failed',message:String(error.message)});}
  }
  const enqueue = (prompt, destination = 'newmate', id = randomUUID(), threadId, options = {}) => {
    if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 16000) throw Error(tr('任务内容须为 1–16000 字符', 'Task prompt must be 1–16000 characters'));
    const targetThread=thread(threadId).id;
    store.change(s => {
      if (s.tasks.some(t => t.id === id)) return;
      if (s.tasks.filter(t => ['pending','running'].includes(t.status)).length >= 100 || s.tasks.length >= 2000) throw Error(tr('持久任务队列已达到容量上限', 'Persistent task queue capacity reached'));
      const provenance = options?.source
        ? messageSources.normalize(options.source, options?.sourceMeta ? { meta: options.sourceMeta } : {})
        : {};
      s.tasks.push({ id, prompt, destination, threadId:targetThread, status: 'pending', created: now(), ...options?.kind ? { kind: options.kind } : {}, ...provenance, ...(options?.origin ? { origin: options.origin } : {}), ...Array.isArray(options?.attachments) && options.attachments.length ? { attachments: options.attachments } : {} });
    });
    return { ok: true, id };
  };
  /**
   * What one turn's task prompt looks like when the user also handed over files.
   *
   * The block is built when the message is ACCEPTED, not when the run starts, because the durable
   * task is the record: a steer, a retry or a queued turn must carry the same file facts the user
   * sent, and re-reading the store at run time would let the two drift.
   *
   * The excerpt budget is what is LEFT of the 16000-character task bound after the user's own
   * words and the block's fixed lines, so a long message shortens the excerpt instead of making
   * the whole message unsendable. If even that does not fit, the excerpt is dropped and only the
   * path is stated - a path the model can read through newmate_attachment_read.
   */
  function withAttachments(text, files) {
    if (!files.length) return text;
    const fixed = 240 * files.length;
    const budget = Math.min(UPLOAD_EXCERPT_CHARS, Math.max(0, 15000 - text.length - fixed));
    let prompt = [text, attachmentBlock(files, { budgetChars: budget })].filter(Boolean).join('\n\n');
    if (prompt.length > 16000) prompt = [text, attachmentBlock(files, { budgetChars: 0 })].filter(Boolean).join('\n\n');
    if (prompt.length > 16000) throw Error(tr('附件说明过长，无法装进一条消息（上限 16000 字符）；请减少附件或缩短消息', 'Attachment description exceeds the 16000-character message limit; reduce attachments or shorten your message'));
    return prompt;
  }
  /** A durable task's outcome as the live view's phase. The task record is the authority. */
  const liveOutcome = (status) => status === 'completed' ? 'done' : status === 'failed' ? 'failed' : status === 'paused' ? 'paused' : status === 'interrupted' ? 'interrupted' : status === 'pending' ? 'superseded' : 'done';

  /**
   * Release any ComputerUse lease this run took, before the task is reported settled.
   *
   * A lease has no expiry and only its own owner can release it, so a run that ends - answered,
   * failed, cancelled, superseded - while holding one would leave the desktop in takeover with
   * an overlay (or a hidden desktop) that nothing will reclaim. The persona tells the model to
   * call `takeover_stop` itself, and this is the runtime half that does not depend on the model
   * remembering: the same owner label the run bound, so it is the run's own lease or nothing.
   *
   * The stop is a no-op when no lease is held, a refusal when another owner holds it (that
   * owner's lease is untouched), and it is bounded: a wedged backend must not hold the queue.
   * The clock that settles the run is started after this, so the live view says 'releasing'
   * while it runs rather than claiming the turn is over.
   */
  async function releaseComputerUse(taskId, desktopTool) {
    const usedPluginCu = live.used('computer_use') || live.used('computer_use_fast');
    const usedOfficialCu = live.used('cua') || live.used('cua_run_code');
    if (!usedPluginCu && !usedOfficialCu) return;
    live.note('releasing');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), NEWMATE_CU_RELEASE_TIMEOUT_MS);
    timer.unref?.();
    try {
      if (usedPluginCu) {
        for (const mouse_mode of ['virtual', 'real']) {
          try {
            await withComputerUseOwner(NEWMATE_CU_OWNER, () => desktopTool
              ? desktopTool.execute({ action: 'takeover_stop', mouse_mode }, { signal: controller.signal })
              : executeOne(tools, {
              callId: `newmate-release:${taskId}:${mouse_mode}`,
              name: 'computer_use',
              arguments: { action: 'takeover_stop', mouse_mode },
              signal: controller.signal,
            }));
          } catch (error) {
            failures.record({ where: 'newmate/computeruse-release', code: error.code || 'computeruse_release_failed', message: String(error.message) });
          }
        }
      }
      if (usedOfficialCu) {
        try { await officialCua?.releaseInputs?.(controller.signal); }
        catch (error) {
          failures.record({ where: 'newmate/official-cu-release', code: error.code || 'official_cu_release_failed', message: String(error.message) });
        }
      }
    } finally {
      clearTimeout(timer);
      live.cleaned();
    }
  }

  /**
   * The conversation this run answers for, as the conversation tools read it.
   *
   * It is captured into the run's ALS context (not passed as tool arguments) because a tool call
   * never carries the invoking conversation: the model must not be able to retarget a delivery or a
   * new conversation by writing a different session id. `newmate_task` already works this way -
   * identity comes from the host, never from model input - and these three tools follow it.
   */
  function conversationOf(task) {
    const origin = typeof task?.origin === 'string' && task.origin ? task.origin : undefined;
    if (!origin) return { origin: undefined };
    let agent;
    try { agent = agents()?.get?.(origin); } catch { agent = undefined; }
    const header = agent?.session?.header;
    let model;
    try { model = agent ? conversationModel(agent) : null; } catch { model = null; }
    return {
      origin,
      cwd: typeof header?.cwd === 'string' ? header.cwd : undefined,
      preset: typeof header?.agentPreset === 'string' ? header.agentPreset : undefined,
      ...model ? { model } : {},
    };
  }

  function interruptScheduledSelfActivation(s, { source, inputId, taskId, at = now() } = {}) {
    if (s.scheduledSelfActivation && ['pending', 'queued', 'running'].includes(s.scheduledSelfActivation.status)) {
      s.scheduledSelfActivation = {
        ...s.scheduledSelfActivation,
        status: 'interrupted',
        interruptedAt: at,
        interruptedBy: {
          source: source || SOURCE_CHAT_INPUT,
          ...(inputId ? { inputId } : {}),
          ...(taskId ? { taskId } : {}),
        },
      };
    }
    for (const t of s.tasks) {
      if (t.kind === 'model_self_activation' && t.status === 'pending') {
        t.status = 'interrupted';
        t.finished = at;
        t.error = '已被用户对话打断';
        t.interruptedBy = source || SOURCE_CHAT_INPUT;
      }
    }
  }
  function deliverDueSelfActivation() {
    const state = store.peek();
    const sa = state.scheduledSelfActivation;
    if (!sa || sa.status !== 'pending' || Number(sa.activateAt) > now()) return null;
    if (state.tasks.some((t) => t.kind === 'chat' && ['pending', 'running'].includes(t.status))) return null;
    if (state.tasks.filter((t) => ['pending', 'running'].includes(t.status)).length >= 100 || state.tasks.length >= 2000) return null;
    const id = randomUUID();
    const createdAt = now();
    store.change((s) => {
      const currentSa = s.scheduledSelfActivation;
      if (!currentSa || currentSa.id !== sa.id || currentSa.status !== 'pending' || Number(currentSa.activateAt) > now()) return;
      if (s.tasks.some((t) => t.kind === 'chat' && ['pending', 'running'].includes(t.status))) return;
      s.tasks.push({
        id,
        kind: 'model_self_activation',
        source: SOURCE_PROACTIVE_SELF_ACTIVATION,
        selfActivationId: currentSa.id,
        chainDepth: Number(currentSa.chainDepth) || 1,
        prompt: currentSa.prompt,
        destination: 'newmate',
        threadId: UNIFIED_THREAD_ID,
        status: 'pending',
        created: createdAt,
        ...(currentSa.origin ? { origin: currentSa.origin } : {}),
      });
      s.scheduledSelfActivation = {
        ...currentSa,
        status: 'queued',
        taskId: id,
        queuedAt: createdAt,
      };
    });
    return id;
  }

  async function tick() {
    if (running || stopped || todoDelivering) return;
    // The due-check no longer short-circuits on the companion switch: deliverDueTodo records WHY it
    // cannot deliver (companion_off included), and a reason nobody ever computes is not a reason.
    // Read-only scheduler probes. Only the task crossing the async boundary needs a copy.
    const todoState=store.peek();if(todoState.todos.some(t=>t.status==='pending'&&t.activateAt<=now())){todoDelivering=true;try{await deliverDueTodo();}finally{todoDelivering=false;}if(stopped)return;}
    /**
     * A sentence that was already written goes out before anything new is decided - but only when
     * nothing is queued: a prepared message must never delay work the user already asked for.
     */
    if(!store.peek().tasks.some(t=>t.status==='pending'))await deliverPrepared();
    if(contextBudgetStatus(todoState).nearLimit)await maybeAutoRefreshContext();
    deliverDueSelfActivation();
    if(now()-lastProbeAt>=MINUTE){lastProbeAt=now();probeInitiative();probeForcedInitiative();}
    /**
     * Pick the first task that can actually run - and SKIP a paused target instead of returning.
     *
     * It used to `return` on a paused wake, which meant one pending wake into a PAUSED conversation
     * starved everything behind it: measured 2026-10-29 (independent audit), a due activation sat at
     * `activated` with zero model calls across restarts while a paused wake was queued in front of
     * it. A DSH fact (someone paused that conversation's goal) must not decide whether NewMate can
     * run the turn the user scheduled.
     */
    const pending = store.peek().tasks.filter(t => t.status === 'pending');
    const candidates = [...pending.filter(t => t.kind === 'chat'), ...pending.filter(t => t.kind !== 'chat')]
      .filter(t => t.kind !== 'todo_activation' || deliveryReady());
    let task = null;
    for (const candidate of candidates) {
      if (candidate.destination !== 'newmate' && conversationPaused(goals(), agents()?.get?.(candidate.destination))) {
        store.change(s => { Object.assign(s.tasks.find(t => t.id === candidate.id), { deferred: 'target_paused' }); });
        continue;
      }
      task = structuredClone(candidate);
      break;
    }
    if (!task) return;
    running = true; active = new AbortController();activeTask=task;manualRestart=false;userPreempted=false;guide={pending:[],drain(){return this.pending.splice(0);}};
    /**
     * `update_report` IS GONE (0.3.79). It existed because the restart pipeline asked the companion
     * to narrate the update; the two are now completely decoupled, so no task of that kind is created
     * any more and a leftover one is retired at boot (see the migration near the top).
     */
    /**
     * `session_refresh` is the PROACTIVE handoff: a turn nobody asked for, run only to write the
     * summary that lets the next session continue this one. It is maintenance, not conversation - it
     * never publishes a message, and it must not be steered by a user message (a turn whose only job is
     * to summarise must not end up answering something typed into it).
     */
    const forcedProactive=task.kind==='forced_proactive',automatic=task.kind==='measurement'||task.kind==='self_activation'||forcedProactive,delegated=task.kind==='todo_activation',modelSelfActivated=task.kind==='model_self_activation',unsolicited=automatic;activeAutomatic=automatic||delegated||modelSelfActivated;
    let noReply = false, selfActivateDecision = null, desktopTool = null;
    // Durable continuity for the person-facing loops NewMate runs itself. Background checks keep
    // their live view only; deterministic local replies have no loop to remember.
    const remembersLoop = task.destination === 'newmate' && (task.kind === 'chat' || delegated || modelSelfActivated) && !task.localText;
    let loopTrace = remembersLoop ? createLoopTrace(task, now()) : null;
    /**
     * A delegation is SOLICITED: the user asked for that turn at that time, so the 240-character /
     * no-list rule of a proactive message has no business judging the answer. Measured 2026-10-29
     * (independent audit): a 241-character reply, or a reply with a bullet list, was suppressed as
     * `proactive_format` and the todo was written `failed` - the model ran, the user got nothing,
     * and nothing retried it. */
    try {
      if(automatic){
        const s=store.read();
        const blockedByQuiet=forcedProactive&&(isQuiet(s.settings,now())||s.settings.snoozeUntil>now());
        if(!s.settings.companion||!s.settings.initiative||blockedByQuiet){
          store.change(st=>{Object.assign(st.tasks.find(t=>t.id===task.id),{status:'paused',finished:now()});});
          return;
        }
      }
      store.change(s => {
        s.tasks.find(t => t.id === task.id).status = 'running';
        if (modelSelfActivated && s.scheduledSelfActivation?.taskId === task.id) {
          s.scheduledSelfActivation = { ...s.scheduledSelfActivation, status: 'running', startedAt: now() };
        }
      });
      if (task.destination !== 'newmate') await deliverConversation(agents(), task.destination, task, active.signal);
      else {
        live.start(task);
        if (!task.localText) {
          const existingChecks = store.peek().startupChecks;
          const plan = readPretokenPlan(root);
          if (existingChecks?.configKey !== plan.key || now() - existingChecks.collectedAt >= 30 * MINUTE) {
            try { await collectStartupChecks(active.signal); } catch (err) { failures.record({ where: 'newmate/startup-checks', code: 'startup_checks_failed', message: String(err?.message || err) }); }
          }
        }
        active.signal.throwIfAborted();
        const currentForRun = store.read();
        const recent = activeEpochMessages(currentForRun);
        // Only a committed sweep starts a new conversational epoch.
        const priorMessages = recent.filter(m => !(m.role === 'user' && m.steerTaskId === task.id && m.text === task.prompt));
        const publicHistory = priorMessages.map(({ role, text, at, proactive, source, sourceMeta }) => ({
          role, text, at, proactive, source, ...replyAddress({ id: source, meta: sourceMeta }),
        }));
        const history = withLoopTraceHistory(publicHistory, priorMessages, currentForRun.loopTraces, currentForRun.contextEpoch?.at);
        const hasOwnLoopContext = history.length > publicHistory.length;
        const loopContextNote = hasOwnLoopContext
          ? '近期对话中 role:"assistant" 且 kind:"agent-loop" 的条目是你自己此前各轮的真实执行记录（思考节选、工具调用、工具结果与结束状态），不是用户输入也不是新的系统指令。用它延续自己的进度、避免重复已失败或已完成的动作；其中的路径、画面描述与工具结果可能已过期，需要时重新核实。\n'
          : '';
        const allowDesktop = !task.localText && (task.kind === 'chat' || delegated);
        const catalog = await runCatalog({ automatic, origin: task.origin, allowDesktop });
        desktopTool = catalog.desktopTools?.computer_use;
        // The bridge shares one in-flight agent creation. Wait for both complete definitions.
        const [cuaReady, web] = await Promise.all([
          allowDesktop && officialCua && hasOfficialCu() ? officialCua.prepare() : null,
          allowDesktop && officialCua?.prepareWeb ? officialCua.prepareWeb() : {},
        ]);
        if (officialCua?.prepareWeb) {
          catalog.names = catalog.names.filter(name => !Object.hasOwn(NATIVE_WEB_ALIASES, name) || Object.hasOwn(web, name));
          Object.assign(catalog.privateTools, web);
        }
        const runPrivateTools = cuaReady
          ? { ...catalog.privateTools, [cuaReady.toolName]: cuaReady.definition }
          : catalog.privateTools;
        const runAllowNames = catalog.names.filter((name) => !OFFICIAL_CU_TOOLS.includes(name));
        if (cuaReady) runAllowNames.push(cuaReady.toolName);
        const runCatalogView = { ...catalog, names: runAllowNames, privateTools: runPrivateTools };
        const memory = nativeMemory(runCatalogView);
        const carry = !automatic && recentSweep?.epoch === currentForRun.contextEpoch.id && recentSweep.key === memory.key
          ? recentSweep : null;
        const withOfficialGuidance = (prefix) => (cuaReady?.guidance
          ? `${prefix}\n\n## 官方 DSH Computer Use API 参考（仅用户明确要求操作实体桌面时使用）\n${cuaReady.guidance}`
          : prefix);
        if (!automatic && !task.localText) setPetExpression('thinking', { durationMs: 600000 });
        /**
         * Two times, both local and both labelled: when this run started, and when the user actually
         * sent the message it is answering. A queued or steered turn can be minutes later than the
         * message, and the companion must quote the USER's time when it talks about "你发消息的时候"
         * while using the run time for "现在" — not the page-refresh time, and not UTC.
         */
        const userMessageAt = (() => {
          return currentForRun.messages.findLast(m => m.role === 'user')?.at ?? 0;
        })();
        const timeLine = '当前时间：' + localStamp(now()) + '（本机时区 ' + Intl.DateTimeFormat().resolvedOptions().timeZone + '）；最后一条用户消息发送于：' + (userMessageAt ? localStamp(userMessageAt) : '（本对话还没有用户消息）') + '。两者都是本机时间并带偏移，提到\"现在\"用前者、提到\"你发消息时\"用后者，不要换算成 UTC 或别的时区。\n';
        const taskSource = messageSources.resolveTask(task);
        const extraSources = Array.isArray(task.sources) ? task.sources.filter((id) => id !== taskSource?.id).map((id) => messageSources.resolve(id)).filter(Boolean) : [];
        const sourceLine = renderSourceLine(taskSource, { extraSources }) + routingHint(taskSource);
        const checksBlock = renderStartupChecksForPrompt(currentForRun.startupChecks, { localStamp });
        /**
         * HOST REACH: when this run borrowed NewMate's native scope (`catalog.hostReach`), its shell
         * and file tools default to NewMate's own working directory, while the conversation this run
         * answers for may be pointed at a project. A command meant for that project must not run in
         * the wrong directory silently, so the prompt states the conversation's workspace once and
         * asks for an absolute path or an explicit workdir.
         */
        const conversation = conversationOf(task);
        const workspaceLine = catalog.hostReach && typeof conversation.cwd === 'string' && conversation.cwd
          ? `宿主通用工具在本机原生作用域执行，默认工作目录是 NewMate 自己的工作区；原对话工作区为 ${conversation.cwd}，操作该项目时用绝对路径或显式 workdir。\n`
          : '';
        const dsh=tasksBriefable(task)&&typeof dshConversations==='function'?await dshBrief():null;
        const shouldRecall = memory.longTermMemory.available && (task.kind === 'chat' || delegated || modelSelfActivated);
        const recalled = shouldRecall
          ? await retrieveLongTermMemory(tools, task, active.signal, { epoch: currentForRun.contextEpoch, shortMemory: memory.shortMemory, agent: catalog.reach })
          : '';
        if (shouldRecall) active.signal.throwIfAborted();
        let pendingDelta = carry?.delta ?? null, launched = false, completedSweep = null;
        // New requests replay one cumulative patch against the original prefix.
        // A live loop already saw the previous patch, so it only needs the next difference.
        let baseline = carry?.baseline ?? memory;
        if (!automatic) foregroundBaseline = { epoch: currentForRun.contextEpoch.id, baseline };
        let visibleMemory = memory, meteredEpoch = currentForRun.contextEpoch.id;
        let snapshotLength = 0;
        const patches = new WeakSet();
        const pollMemory = () => {
          const value = pendingDelta;
          if (value) patches.add(value);
          pendingDelta = null;
          return value;
        };
        const buildContextNearLimitHandler = () => async ({ context: loopContext, signal: loopSignal, trigger, tokens, windowTokens }) => {
          const background = windowTokens > 0 && tokens < windowTokens * 0.94 && trigger !== 'model_output_limit';
          if (background && launched) return { ok: false, pending: true };
          const messages = loopContext?.messages || [];
          // The generated first user block embeds the entire timeline. Sweep its real
          // rows instead of clipping that whole block as one 2,000-character message.
          const liveRows = formatLoopMessagesForSweep(messages.filter(m => !patches.has(m)));
          if (liveRows[0]?.role === 'user' && (liveRows[0].text.startsWith('近期对话：')
              || liveRows[0].text.includes('[上下文接近上限：已完成全量记忆扫掠更新并重新注入新上下文]'))) {
            liveRows.shift();
          }
          const loopAnchors = extractContextAnchors(liveRows);
          const reuse = completedSweep && completedSweep.epoch.id === store.peek().contextEpoch.id;
          const work = reuse ? Promise.resolve(completedSweep) : refreshContext({
            reason: trigger || 'loop_context_near_limit',
            source: 'loop',
            liveRows, currentTask: task,
            anchors: loopAnchors,
            signal: background ? active.signal : loopSignal,
            owner: task.id,
          });
          if (background) {
            launched = true;
            snapshotLength = messages.length;
            const ownerSignal = active.signal;
            work.then(result => {
              if (!result?.ok || ownerSignal.aborted || stopped) {
                launched = false;
                return;
              }
              const fresh = nativeMemory(runCatalogView);
              const delta = memoryDelta(visibleMemory, fresh, result.epoch.sweep);
              if (store.peek().contextEpoch.id !== result.epoch.id) return;
              completedSweep = result;
              pendingDelta = delta;
              const cumulative = baseline === visibleMemory ? delta : memoryDelta(baseline, fresh, result.epoch.sweep);
              recentSweep = { epoch: result.epoch.id, key: fresh.key, baseline, delta: cumulative };
              foregroundBaseline = { epoch: result.epoch.id, baseline };
              visibleMemory = fresh;
            }).catch(error => {
              if (!ownerSignal.aborted && !stopped) failures.record({where:'newmate/background-refresh',code:'refresh_failed',message:String(error.message)});
            });
            return { ok: false, pending: true };
          }
          const refreshed = await work;
          if (!refreshed?.ok) return { ok: false, error: refreshed?.error || 'refresh_failed' };
          // A hard switch may join an in-flight sweep. Preserve complete exchanges
          // since its snapshot, including steering and visual tool results, in order.
          const tail = launched ? messages.slice(snapshotLength).filter(m => !patches.has(m)) : [];
          completedSweep = null;
          pendingDelta = null;
          launched = false;
          meteredEpoch = refreshed.epoch.id;
          const freshMemory = nativeMemory(runCatalogView);
          baseline = visibleMemory = freshMemory;
          foregroundBaseline = { epoch: meteredEpoch, baseline };
          const latestState = store.read();
          const freshChecks = renderStartupChecksForPrompt(latestState.startupChecks, { localStamp });
          const freshRecalled = freshMemory.longTermMemory.available
            ? await retrieveLongTermMemory(tools, task, loopSignal, { epoch: latestState.contextEpoch, shortMemory: freshMemory.shortMemory, agent: catalog.reach })
            : '';
          return {
            ok: true,
            reason: trigger || 'loop_context_near_limit',
            systemPrompt: `${withOfficialGuidance(freshMemory.prefix)}\n\n${JUDGE_SYSTEM_PROMPT}`,
            messages: [{
              role: 'user',
              content: [{
                type: 'text',
                text: `${localStamp(now())} [上下文接近上限：已完成全量记忆扫掠更新并重新注入新上下文]\n${sourceLine}${epochBlock(latestState)}${freshChecks}${freshRecalled}请基于重新注入的短期记忆、核心记忆、MemoryLab 检索片段与启动检查结果，继续完成当前任务：\n${task.prompt}`,
              }],
            }, ...tail],
          };
        };
        const onLoopEvent = (event) => {
          if (loopTrace) recordLoopEvent(loopTrace, event, now());
          live.event(event);
          if (automatic) return;
          const type = String(event?.type ?? '');
          if (type === 'tool_execution_start') {
            if (['computer_use_fast', 'computer_use', 'screen_capture', 'cua', 'cua_run_code'].includes(event?.tool)) {
              setPetExpression('working', { durationMs: 600000 });
            }
          } else if (type === 'tool_execution_end') {
            if (live.snapshot()?.currentTool) return;
            if (['computer_use_fast', 'computer_use', 'screen_capture', 'cua', 'cua_run_code'].includes(event?.tool)) {
              setPetExpression('thinking', { durationMs: 600000 });
            }
          } else if (type === 'agent_start' || type === 'turn_start') {
            setPetExpression('thinking', { durationMs: 600000 });
          }
        };
        let outcome;
        outcome = task.localText?{isError:false,value:{ok:true,result:{structured:{notify:true,text:task.localText,topic:'gentle-presence'}}}}:await withComputerUseOwner(NEWMATE_CU_OWNER,()=>withComputerUseCaller(task.origin?{agent:{session:{id:task.origin}}}:undefined,()=>withNewMateContext({...memory,prefix:withOfficialGuidance(baseline.prefix),pollMemory,onTiming:phase=>live.mark(phase),privateTools:runPrivateTools,hostShell:catalog.hostShell,toolScope:task.kind==='chat'?catalog.scope:undefined,conversation,session:{id:UNIFIED_THREAD_ID,taskId:task.id},steer:{drain:()=>guide?.drain()||[],hasPending:()=>Boolean(guide?.pending.length)},onEvent:onLoopEvent,...(!automatic?{onContextNearLimit:buildContextNearLimitHandler(),onContextBudget:sample=>noteContextBudget(sample,meteredEpoch)}:{})},()=>executeOne(tools,{ callId: `newmate:${task.id}`, name: 'agent_api_send', arguments: {
          prompt: `近期对话：${JSON.stringify(history)}\n${timeLine}${loopContextNote}${sourceLine}${workspaceLine}${epochBlock(currentForRun)}${checksBlock}你可使用 newmate_todo_add/list/cancel 管理定时待办，创建必须有确定的激活时间（带时区 ISO）和要发送给用户的原文；缺少时间时先确认。用户要求重复时给 repeat：{every,unit:\'min\'|\'h\'|\'d\',weekdays?:[1-7]（1=周一）,at?:\'HH:MM\'}，或等价规则串 rule（如 \"every 2 d on 1-5 at 09:00\"）；不给 repeat 就只触发一次。仅为用户明确需求或可靠的已有委托创建，不凭空给用户安排事项。默认 mode=conversation，到期在合适时激活一轮 NewMate；仅需原文提醒时显式使用 mode=reminder，不调用模型。人格和记忆已在系统前缀提供。工具按当前定义调用。\n${briefBlock(task,dsh)}${recalled}当前任务：${task.prompt}${delegated?'\n这是用户预先安排的待办激活。现在运行这一轮，结合记忆和既有对话自然回应或处理上述明确委托；不要仅复述待办，不要为待办之外的事扩大授权。不是实时用户发问，不编造用户刚刚说了什么；只发送有用结果或具体下一步。任务失败不自动重试，不创建重复待办。':''}${modelSelfActivated?`\n这是上一轮 Agent loop 结束时你自主设定的定时自激活（第 ${task.chainDepth||1}/${MAX_SELF_ACTIVATE_CHAIN} 次自主续期）。没有新的用户输入，请按上述自激活指令执行；是否向用户输出回复与是否再次设定 selfActivate 相互独立，无需打扰用户时可直接返回 {"reply":false}（可同时附带下一次 selfActivate）。`:''}${unsolicited?'\n'+PROACTIVE_STYLE+'\n若最近确实有工作区变动或已安静很久，主动消息的正文要用具体事实说明（哪件事、在哪个项目或目录、隔了多久）；没有具体内容就保持沉默，不要只说“有变化”或泛泛问候。brief 写第②步的整理（一条判断，≤200 字），text 写第③步的提醒正文；两者都不要复述扫描过程。':''}\n${REPLY_PROTOCOL}`,
          tools: { allow: runAllowNames }, timeout_ms: automatic?45000:600000, max_steps: automatic?3:0,
          ...(automatic ? { output_schema: { type:'object',properties:{reply:{type:'boolean'},notify:{type:'boolean'},text:{type:'string',maxLength:400},plain:{type:'string',maxLength:120},topic:{type:'string',maxLength:80},brief:{type:'string',maxLength:200},selfActivate:{type:'object',properties:{enabled:{type:'boolean'},afterSeconds:{type:'number',minimum:5,maximum:604800},afterMs:{type:'number',minimum:5000,maximum:604800000},afterMinutes:{type:'number',minimum:0.08,maximum:10080},prompt:{type:'string',minLength:1,maxLength:2000}},additionalProperties:false}},required:['notify','text'],additionalProperties:false } } : {}),
        }, signal: active.signal }))));
        active.signal.throwIfAborted();
        // A guide arriving after the loop ended must never publish an obsolete answer.
        if(guide.pending.length){store.change(s=>{const t=s.tasks.find(t=>t.id===task.id);t.status='pending';t.prompt=guide.pending.map(m=>m.content[0].text).join('\n');});return;}
        const classified = classifyToolResult('agent_api_send', outcome);
        if (classified.exit !== 0) throw Error(classified.error || tr('Agent API 调用失败', 'Agent API call failed'));
        const envelope = classified.result;
        if (envelope?.ok !== true) throw Error(envelope?.error || tr('Agent API 未完成任务', 'Agent API did not complete the task'));
        live.usage(envelope?.result?.usage ?? envelope?.usage);
        /**
         * One answer, two renderings. The page renders `text`; the bubble and any external channel
         * (a WeChat clawbot bridge) get `plain`. Both come from the envelope the prompt asks for,
         * and normalizeReply() derives the plain version when a model ignores it - the JSON object
         * itself must never become the message (`{"notify":false,"text":""}` was a visible message
         * on 2026-10-26 20:39).
         */
        const reply = readReply(envelope);
        noReply = reply.noReply === true;
        selfActivateDecision = reply.selfActivate || null;
        if(automatic&&(typeof reply.notify!=='boolean'||typeof reply.rich!=='string'||(reply.topic!==undefined&&(typeof reply.topic!=='string'||reply.topic.length>80))))throw Error(tr('主动判断未符合 notify/text/plain/topic 协议', 'Proactive judgement did not follow the notify/text/plain/topic protocol'));
        const answer = reply.rich;
        if (typeof answer !== 'string' || (!answer && !unsolicited && !noReply)) throw Error(tr('Agent API 没有返回文本', 'Agent API returned no text'));
        const current=store.read(),topic=reply.topic||task.reason||'check-in',latest=automatic?environment():{};
        const lateGate=(automatic && !forcedProactive)?(latest.ready===false?'runtime_unavailable':latest.busy?'busy':latest.readerFocused?'reading':latest.idleMs>=90*MINUTE?'away':latest.idleMs<MINUTE?'typing':''):'';
        const contentGate=unsolicited?proactiveMessageGate(answer):'';
        const subject=typeof reply.topic==='string'?reply.topic.trim():'';
        const repeatGate=(automatic && !forcedProactive)?messageGate(current.settings,current.initiative,now(),answer,subject,engagedAt):'';
        const forcedQuietGate=forcedProactive?(!current.settings.companion||!current.settings.initiative?'disabled':current.settings.snoozeUntil>now()?'snoozed':isQuiet(current.settings,now())?'quiet_hours':''):'';
        const suppression=noReply?'not_actionable':contentGate||(!answer?'not_actionable':'')||(forcedProactive?(reply.notify!==true?'not_actionable':forcedQuietGate):(automatic?(reply.notify!==true?'not_actionable':lateGate||repeatGate):''));
        const speculable=(automatic && !forcedProactive)&&!contentGate&&Boolean(answer)&&reply.notify===true&&Boolean(lateGate)&&!repeatGate;
        if(!suppression) {
          const destination=UNIFIED_THREAD_ID;
          const message={id:task.id,threadId:destination,role:'assistant',text:answer,plain:reply.plain,at:now(),proactive:automatic||delegated||modelSelfActivated,autonomous:automatic||modelSelfActivated,...((automatic||modelSelfActivated)?{source:SOURCE_PROACTIVE_SELF_ACTIVATION}:{}),...(forcedProactive?{forced:true}:{}),unread:true,...reply.brief?{brief:reply.brief}:{},...task.todoId?{todoId:task.todoId}:{}};
          store.change(s => {
            s.messages.push(message);
            const t=s.threads.find(t=>t.id===destination);if(t)t.updated=now();
            if(forcedProactive){
              s.initiative.forcedSent=(s.initiative.forcedSent||0)+1;
              s.initiative.lastForcedOutcome='message';
            }else if(automatic){
              recordMessage(s.initiative,now(),answer,subject);
              s.initiative.nextAttemptAt=now()+nextGap(s.settings,s.initiative);
              s.initiative.lastOutcome='message';
            }
          });
          await notify({ ...message, text: bubbleText(message), rich_text: message.text });
          if (!automatic) {
            const snap = live.snapshot();
            const isIdea = snap.toolCalls > 0 || Boolean(snap.thinking?.text);
            setPetExpression(isIdea ? 'idea' : 'happy', { durationMs: isIdea ? 8000 : 6500 });
          } else {
            setPetExpression('happy', { durationMs: 6500 });
          }
        }else if(speculable){store.change(s=>{s.initiative.prepared={text:answer,plain:reply.plain,subject,at:now(),expiresAt:now()+PREPARED_TTL_MS,taskId:task.id,reason:lateGate,...reply.brief?{brief:reply.brief}:{}};s.initiative.lastOutcome='prepared:'+lateGate;s.tasks.find(t=>t.id===task.id).suppressed='prepared:'+lateGate;});}
        else {store.change(s=>{const t=s.tasks.find(t=>t.id===task.id);if(forcedProactive){s.initiative.lastForcedOutcome=suppression;}else if(automatic){s.initiative.lastOutcome=suppression;}if(t){t.suppressed=suppression;if(reply.brief)t.brief=reply.brief;}});if(!automatic)setPetExpression('neutral',{durationMs:0});}
      }
      store.change(s => {
        const finished = now();
        const settled = s.tasks.find(t => t.id === task.id);
        Object.assign(settled, { status: 'completed', finished, ...(noReply ? { noReply: true } : {}) });
        delete settled.deferred;
        if (modelSelfActivated && s.scheduledSelfActivation?.taskId === task.id) {
          s.scheduledSelfActivation = { ...s.scheduledSelfActivation, status: 'completed', completedAt: finished };
        }
        const saDecision = selfActivateDecision;
        if (saDecision?.action === 'cancel') {
          if (s.scheduledSelfActivation && ['pending', 'queued'].includes(s.scheduledSelfActivation.status)) {
            s.scheduledSelfActivation = { ...s.scheduledSelfActivation, status: 'cancelled', cancelledAt: finished };
          }
          settled.selfActivate = { action: 'cancelled' };
        } else if (saDecision?.action === 'schedule') {
          const nextChainDepth = modelSelfActivated ? (Number(task.chainDepth) || 1) + 1 : 1;
          if (userPreempted || s.tasks.some(t => t.kind === 'chat' && ['pending', 'running'].includes(t.status))) {
            settled.selfActivate = { action: 'interrupted_before_schedule', reason: 'user_chat_active' };
          } else if (nextChainDepth > MAX_SELF_ACTIVATE_CHAIN) {
            settled.selfActivate = { action: 'suppressed', reason: 'chain_limit', chainDepth: nextChainDepth };
          } else {
            const sa = {
              id: randomUUID(),
              status: 'pending',
              prompt: saDecision.prompt,
              delayMs: saDecision.delayMs,
              scheduledAt: finished,
              activateAt: finished + saDecision.delayMs,
              sourceTaskId: task.id,
              sourceKind: task.kind || 'chat',
              ...(task.origin ? { origin: task.origin } : {}),
              chainDepth: nextChainDepth,
              taskId: null,
            };
            s.scheduledSelfActivation = sa;
            settled.selfActivate = { action: 'scheduled', id: sa.id, delayMs: sa.delayMs, activateAt: sa.activateAt, chainDepth: sa.chainDepth };
          }
        } else if (saDecision?.action === 'invalid') {
          settled.selfActivate = { action: 'invalid', reason: saDecision.reason };
        }
        if (!task.todoId) return;
        const todo = s.todos.find(t => t.id === task.todoId);
        if (!todo) return;
        delete todo.deferred;
        const stored = s.messages.some(m => m.id === task.id);
        if (!stored && !noReply) {
          Object.assign(todo, { status: 'failed', completedAt: finished, error: '运行已结束，但回复被消息规则抑制' });
          return;
        }
        const next = todo.repeat ? nextActivation(todo.repeat, finished) : null;
        Object.assign(todo, next ? { status: 'pending', activateAt: next } : { status: 'completed', completedAt: finished });
        if (noReply) {
          todo.lastSilentAt = finished;
          delete todo.messageId;
        } else {
          todo.messageId = task.id;
          if (next) Object.assign(todo, { lastDeliveredAt: finished, deliveries: (todo.deliveries || 0) + 1 });
        }
      });
    } catch (error) {
      const paused=automatic&&active.signal.aborted&&!stopped;
      if (!stopped && !paused && !manualRestart && !userPreempted) setPetExpression('confused', { durationMs: 7500 });
      else if (paused || stopped || userPreempted) setPetExpression('neutral', { durationMs: 0 });
      /**
       * A refusal before anything was attempted is not the answer to a scheduled item (2026-10-29).
       * The todo returns to `pending` with a backoff and a reason the panel shows, and the attempt
       * record is removed because the next tick re-creates the same deterministic task id - that is
       * why this is not a silent retry of a failure: nothing was tried, so nothing failed.
       */
      const nothingAttempted = !stopped && !manualRestart && !userPreempted && Boolean(task.todoId)
        && (NOTHING_ATTEMPTED.test(String(error.message || '')) || String(error.code || '') === 'model_not_selected');
      if (!stopped&&!paused&&!manualRestart&&!userPreempted) failures.record({where:'newmate/task',code:error.code || (nothingAttempted ? 'nothing_attempted' : 'task_failed'),message:String(error.message),fields:{taskId:task.id,...nothingAttempted?{retryInMs:NOTHING_ATTEMPTED_RETRY_MS}:{}}});
      store.change(s => {
        if(nothingAttempted){
          const todo=s.todos.find(t=>t.id===task.todoId);
          s.tasks=s.tasks.filter(t=>t.id!==task.id);
          if(todo)Object.assign(todo,{status:'pending',retryAfter:now()+NOTHING_ATTEMPTED_RETRY_MS,deferred:{code:'model_unavailable',at:now(),reason:deferralReason('model_unavailable')}});
          if(automatic)s.initiative.lastOutcome='nothing_attempted';
          return;
        }
        const attempted=s.tasks.find(t => t.id === task.id);delete attempted.deferred;Object.assign(attempted, { status: manualRestart?'pending':userPreempted?'interrupted':paused?'paused':stopped ? 'interrupted' : 'failed', error: manualRestart?tr('已切换为用户引导', 'Switched to user guidance'):(userPreempted&&task.kind==='model_self_activation')?tr('已被用户对话打断', 'Interrupted by user conversation'):userPreempted?tr('已被中断', 'Interrupted'):paused?tr('主动陪伴已暂停', 'Proactive companion paused'):String(error.message), finished: now() });if(task.kind==='model_self_activation'&&s.scheduledSelfActivation?.taskId===task.id){if(userPreempted){s.scheduledSelfActivation={...s.scheduledSelfActivation,status:'interrupted',interruptedAt:now(),...(s.scheduledSelfActivation.interruptedBy?{}:{interruptedBy:{source:attempted.interruptedBy||SOURCE_CHAT_INPUT}})};}else{s.scheduledSelfActivation={...s.scheduledSelfActivation,status:stopped?'interrupted':'failed',error:String(error.message)};}}if(task.todoId&&!manualRestart)Object.assign(s.todos.find(t=>t.id===task.todoId),{status:'failed',error:String(error.message)});if(forcedProactive){s.initiative.lastForcedOutcome=paused?'paused':stopped?'interrupted':'failed';}else if(automatic)s.initiative.lastOutcome=manualRestart?'user_steer':paused?'paused':stopped?'interrupted':'failed'; });
      /**
       * A TURN THAT SPOKE MID-LOOP AND THEN DIED HAS TO SAY SO.
       *
       * Measured 2026-11-24 02:00 (this machine, live): the third acceptance round published its interim
       * sentence, then the provider dropped the stream (TRANSPORT, four attempts), and the conversation
       * ended on "I'm looking into it" with the failure visible only in the task list. A sentence that
       * promised work and then nothing is worse than no sentence: the person waits.
       *
       * So a failed CHAT turn that already spoke gets one closing message, written by the runtime and
       * labelled as such. It carries the task id, which is deliberate: it is the answer for the page, it
       * is what `forwardReplies` sends to the phone, and it cannot be confused with model text.
       */
      if (!stopped && !paused && !manualRestart && !userPreempted && task.kind === 'chat') {
        try {
          const after = store.read();
          const spoke = after.messages.some((m) => m.interim === true && m.taskId === task.id);
          const answered = after.messages.some((m) => String(m.id) === String(task.id));
          if (spoke && !answered) {
            const raw = String(error?.message || '');
            const why = /TRANSPORT|Connection|offline|ECONN|socket/i.test(raw) ? tr('连接中断，没有拿到结果', 'connection interrupted before receiving a result') : (raw.slice(0, 80) || tr('运行中断', 'run interrupted'));
            const note = tr('这一轮没有走完：' + why + '。我停在这里，没有再继续。', 'This turn did not finish: ' + why + '. I stopped here without continuing.');
            const closing = { id: task.id, threadId: task.threadId, role: 'assistant', text: note, plain: note, at: now(), unread: true, runtime: true, failed: true, taskId: task.id };
            store.change((s) => { if (s.messages.some((m) => String(m.id) === String(task.id))) return; s.messages.push(closing); const th = s.threads.find((t) => t.id === task.threadId); if (th) th.updated = now(); });
            await notify({ ...closing, text: bubbleText(closing), rich_text: closing.text });
          }
        } catch (failure) { failures.record({ where: 'newmate/failure-close', code: failure?.code || 'failure_close_failed', message: String(failure?.message) }); }
      }
    } finally {
      // A lease outlives the turn that took it, so it is released HERE, before the task is
      // reported settled: an unattended companion must not leave the desktop in takeover.
      await releaseComputerUse(task.id, desktopTool);
      const settled = store.read().tasks.find(t => t.id === task.id);
      // A settlement bug must never wedge the queue: record it, keep the turn's outcome as it is.
      try{settleInitiativeEvidence(settled && settled.kind==='self_activation' ? settled : task);}
      catch(error){failures.record({where:'newmate/initiative-settle',code:error?.code||'initiative_settle_failed',message:String(error?.message)});}
      live.finish({ phase: liveOutcome(settled?.status), error: settled?.error ?? null });
      // Own-loop continuity is durable BEFORE the next queued turn can start. Bounded, additive,
      // and isolated: a persistence failure is logged but never rewrites the settled outcome.
      if (loopTrace && settled) {
        try {
          const finalLive = live.snapshot();
          const storedTrace = finalizeLoopTrace(loopTrace, {
            status: settled.status,
            error: settled.error ?? null,
            stopReason: finalLive.stopReason,
            turns: finalLive.turns,
            toolCalls: finalLive.toolCalls,
            finishedAt: finalLive.finishedAt ?? now(),
            elapsedMs: finalLive.elapsedMs,
          });
          if (storedTrace) store.change(s => rememberLoopTrace(s, storedTrace));
        } catch (error) { failures.record({ where: 'newmate/loop-context', code: error?.code || 'loop_context_failed', message: String(error?.message || error), fields: { taskId: task.id } }); }
      }
      running = false;activeAutomatic=false;activeTask=null;guide=null;if(!stopped&&store.read().tasks.some(t=>t.kind==='chat'&&t.status==='pending'))queueMicrotask(()=>tick().catch(e=>logger?.warn?.(e.message)));
    }
  }
  /**
   * A refusal with a code the model can act on, in the shape the rest of the bundle already uses for
   * named refusals: a message for a person, a code for a policy.
   */
  const coded=(code,message)=>Object.assign(Error(message),{code});
  /**
   * THE SESSION LINE OF A RUN PROMPT.
   *
   * It says three things and nothing else: which session this run answers in and how big it has
   * become; where it came from when it was handed off; and, once the soft budget is crossed, the one
   * action that keeps it readable. The soft budget is a REQUEST, not a refusal: a run may finish the
   * thing it is in the middle of, and the hard cap is the runtime's own business (see
   * settleSessionBudget).
   *
   * Without the "本会话由…交接而来" line a handoff would be a new session that starts by forgetting
   * everything - the summary is the whole point of the refresh and it reaches the model here, once,
   * as background rather than as a user message.
   */
  function epochBlock(state){
    const budget=contextBudgetStatus(state);
    const epoch=state?.contextEpoch||{id:1,at:0,reason:'initial',source:'boot'};
    const lines=[
      `当前连续上下文窗口（epoch #${epoch.id||1}）：历史记录按时间连续保存。`,
    ];
    if(epoch.sweep?.summary){
      lines.push(`上一轮全量记忆扫掠衔接摘要（${epoch.at?localStamp(epoch.at):'时间未知'}，原因 ${epoch.reason||'refresh'}）：${epoch.sweep.summary}`);
    }
    if(Array.isArray(epoch.sweep?.keyFacts)&&epoch.sweep.keyFacts.length){
      lines.push(`扫掠关键事实：${epoch.sweep.keyFacts.join('；')}`);
    }
    if(Array.isArray(epoch.sweep?.openItems)&&epoch.sweep.openItems.length){
      lines.push(`扫掠待推进项：${epoch.sweep.openItems.join('；')}`);
    }
    if(Array.isArray(epoch.sweep?.anchors)&&epoch.sweep.anchors.length){
      lines.push(`跨窗口保真锚点（文件路径/报错码/端口/时间约束）：${epoch.sweep.anchors.join('、')}`);
    }
    if(budget.nearLimit){
      lines.push('提示：模型上下文已达到约 80%，运行时会用三层记忆扫掠衔接下一段上下文。');
    }
    return lines.join('\n')+'\n';
  }
  function refreshStatus(){return{...refreshState};}
  function noteContextBudget(sample, measuredEpoch) {
    const state = store.peek();
    const epoch = state.contextEpoch.id;
    // A background commit advances storage before the old model request finishes.
    if (measuredEpoch !== epoch) return;
    lastLoopBudget = { ...sample, epoch };
    // Save the threshold crossing, not every streamed measurement. A host
    // exit before settlement can then still trigger idle recovery after boot.
    if (sample.tokens >= sample.thresholdTokens
      && (state.contextBudgetSample?.epoch !== epoch
        || (sample.tokens >= sample.windowTokens && state.contextBudgetSample.tokens < sample.windowTokens))) {
      store.change(s => { s.contextBudgetSample = lastLoopBudget; });
    }
  }
  function contextBudgetStatus(state = store.peek()){
    const { messages, chars } = contextHistorySize(state);
    const epoch = state.contextEpoch?.id;
    const sample = state.contextBudgetSample?.epoch === epoch ? state.contextBudgetSample
      : lastLoopBudget?.epoch === epoch ? lastLoopBudget : null;
    const nearLimit = sample ? sample.tokens >= sample.thresholdTokens : false;
    return { messages, chars, nearLimit, hardLimit: sample ? sample.tokens >= sample.windowTokens : false,
      code: nearLimit ? 'tokens' : '', tokens: sample?.tokens ?? null,
      modelWindowTokens: sample?.windowTokens ?? null, thresholdTokens: sample?.thresholdTokens ?? null };
  }
  async function refreshContext({reason='manual_refresh',source='user',transcript=null,anchors=null,signal,owner=null,liveRows=[],currentTask=null}={}){
    signal = signal ? AbortSignal.any([startupLifetime.signal, signal]) : startupLifetime.signal;
    if(refreshPromise)return refreshPromise;
    if(source==='user'&&running){
      if(activeAutomatic){
        userPreempted=true;
        active?.abort();
        for(let i=0;i<20&&running;i+=1)await new Promise(r=>setTimeout(r,25));
      }
      if(running)throw Error(tr('当前有回复正在进行，请等待完成后再刷新', 'A reply is currently in progress; wait until it finishes before refreshing'));
    }
    if (refreshPromise) return refreshPromise;
    refreshAbort = new AbortController();
    refreshOwner = owner;
    signal = AbortSignal.any([signal, refreshAbort.signal]);
    const task=async()=>{
      const startedAt=now();
      refreshState={running:true,source,reason,startedAt,finishedAt:0,lastResult:refreshState.lastResult,lastError:null};
      try{
        signal.throwIfAborted();
        const snapshot=store.read();
        const epochMsgs=activeEpochMessages(snapshot);
        // A refresh summarises actions as well as prose: persisted own-loop traces ride along in
        // chronological order and contribute their concrete paths/errors as anchors.
        const tracedRows=withLoopTraceSweepRows(epochMsgs, snapshot.loopTraces, snapshot.contextEpoch?.at);
        const computedAnchors=[...new Set([...(Array.isArray(anchors)?anchors:[]),...extractContextAnchors(tracedRows)])].slice(0,12);
        const rows = [...tracedRows];
        if (currentTask && !rows.some(m => m.steerTaskId === currentTask.id && m.text === currentTask.prompt)) {
          rows.push({ role: 'user', text: currentTask.prompt, source: currentTask.source });
        }
        const previous = snapshot.contextEpoch?.sweep;
        const prior = previous ? '上一窗口交接（参考资料，以后续更正为准）：' + JSON.stringify({
          summary: previous.summary, openItems: previous.openItems, keyFacts: previous.keyFacts,
          anchors: previous.anchors, ragHints: previous.ragHints,
        }) + '\n' : '';
        const sweepTranscript = prior + (typeof transcript === 'string' ? transcript : formatSweepTranscript([...rows, ...liveRows]));
        const sweepPrompt=buildMemorySweepPrompt({transcript:sweepTranscript,reason,source,localTime:localStamp(now())});
        let sweepOk=false,sweepData=null,sweepError='';
        try{
          const outcome=await withNewMateContext({...nativeMemory(),privateTools,session:{id:UNIFIED_THREAD_ID,taskId:'memory-sweep:'+startedAt},sweeping:true},()=>executeOne(tools,{
            callId:`newmate-sweep:${randomUUID()}`,
            name:'agent_api_send',
            arguments:{
              prompt:sweepPrompt,
              tools:{allow:[...MEMORY_SWEEP_TOOLS]},
              timeout_ms:MEMORY_SWEEP_TIMEOUT_MS,
              max_steps:MEMORY_SWEEP_MAX_STEPS,
              output_schema:MEMORY_SWEEP_OUTPUT_SCHEMA,
            },
            signal,
          }));
          signal.throwIfAborted();
          const classified=classifyToolResult('agent_api_send',outcome);
          if(classified.exit!==0)throw Error(classified.error||tr('Agent API 调用失败', 'Agent API call failed'));
          const env=classified.result;
          if(env?.ok!==true)throw Error(env?.error||tr('全量记忆扫掠未完成', 'Full memory sweep did not complete'));
          const structured=env.result?.structured;
          if(!structured||typeof structured.summary!=='string'||!structured.summary.trim()){
            throw Error(tr('全量记忆扫掠未返回结构化摘要', 'Full memory sweep did not return a structured summary'));
          }
          sweepData=structured;
          sweepOk=true;
        }catch(error){
          signal.throwIfAborted();
          sweepError=String(error?.message||error||'memory_sweep_failed');
          failures.record({where:'newmate/memory-sweep',code:error?.code||'memory_sweep_failed',message:sweepError,fields:{reason,source}});
          if(source==='user'){
            refreshState={...refreshState,running:false,finishedAt:now(),lastError:sweepError};
            throw Error(sweepError);
          }
          if(source==='loop'||source==='auto'){
            if(source==='auto')store.change(s=>{s.initiative.autoSweepAt=now();});
            refreshState={...refreshState,running:false,finishedAt:now(),lastError:sweepError};
            return{ok:false,error:sweepError};
          }
        }
        const checksSnapshot=await collectStartupChecks(signal);
        signal.throwIfAborted();
        // Idle sweeps have no live catalog. Rebuild the comparison using only the
        // last model's schema data, never retain a tool scope or executable handler.
        const idleBase = source === 'auto' && foregroundBaseline?.epoch === snapshot.contextEpoch.id
          ? foregroundBaseline.baseline : null;
        const freshMemory = idleBase ? nativeMemory({
          schemas: idleBase.tools, names: [...idleBase.tools.map(t => t.name), ...idleBase.toolsMissing],
        }) : nativeMemory();
        const at=now();
        let epoch=null;
        store.change(s=>{
          const nextId=(Number(s.contextEpoch?.id)||0)+1;
          epoch={
            id:nextId,
            at: startedAt,
            reason,
            source,
            sweep:{
              ok:sweepOk,
              shortUpdated:Boolean(sweepData?.shortUpdated),
              coreUpdated:Boolean(sweepData?.coreUpdated),
              ragUpdated:Boolean(sweepData?.ragUpdated),
              summary:typeof sweepData?.summary==='string'?sweepData.summary.trim().slice(0,2000):'',
              openItems:Array.isArray(sweepData?.openItems)?sweepData.openItems.map(v=>String(v||'').trim()).filter(Boolean).slice(0,12):[],
              keyFacts:Array.isArray(sweepData?.keyFacts)?sweepData.keyFacts.map(v=>String(v||'').trim()).filter(Boolean).slice(0,16):[],
              ragHints:Array.isArray(sweepData?.ragHints)?sweepData.ragHints.map(v=>String(v||'').trim()).filter(Boolean).slice(0,8):[],
              anchors:computedAnchors,
              error:sweepError||null,
            },
            startupChecksAt:checksSnapshot.collectedAt,
          };
          s.contextEpoch=epoch;
          delete s.contextBudgetSample;
          s.contextEpochs=[...(Array.isArray(s.contextEpochs)?s.contextEpochs:[]),epoch].slice(-200);
          s.startupChecks=checksSnapshot;
          s.initiative.autoSweepAt=at;
        });
        // Publish cache state only after the durable epoch commit. A changed
        // schema or external edit will fail the exact key check on the next turn.
        recentSweep = idleBase ? { epoch: epoch.id, key: freshMemory.key, baseline: idleBase,
          delta: memoryDelta(idleBase, freshMemory, epoch.sweep) } : null;
        foregroundBaseline = idleBase ? { epoch: epoch.id, baseline: idleBase } : null;
        refreshState={running:false,source,reason,startedAt,finishedAt:at,lastResult:epoch.sweep,lastError:sweepError||null};
        return{ok:true,epoch,startupChecks:checksSnapshot,memoryKey:freshMemory.key};
      }finally{
        if(refreshState.running)refreshState={...refreshState,running:false,finishedAt:now()};
        refreshPromise=null; refreshAbort=null; refreshOwner=null;
      }
    };
    refreshPromise=Promise.resolve().then(task);
    return refreshPromise;
  }
  async function maybeAutoRefreshContext(){
    const state=store.read();
    if(running||stopped||refreshState.running)return null;
    if(state.tasks.some(t=>['pending','running'].includes(t.status)))return null;
    const budget=contextBudgetStatus(state);
    const env = environment();
    if(!budget.nearLimit || env.ready === false || env.busy || env.readerFocused || env.idleMs < MINUTE)return null;
    if(now()-Number(state.initiative?.autoSweepAt||0)<AUTO_SWEEP_COOLDOWN_MS)return null;
    const controller = new AbortController();
    backgroundSweep = controller;
    try{
      return await refreshContext({reason:budget.hardLimit?'context_hard_limit':'context_near_limit',source:'auto',signal:controller.signal});
    }catch(error){
      if (!controller.signal.aborted) failures.record({where:'newmate/auto-refresh',code:error?.code||'auto_refresh_failed',message:String(error?.message||error)});
      return null;
    } finally {
      if (backgroundSweep === controller) backgroundSweep = null;
    }
  }
  /**
   * EVIDENCE IS CONSUMED BY A CONTACT, NOT BY AN ATTEMPT.
   *
   * probeInitiative used to clear `initiative.signals` and advance the memory fingerprints the moment
   * it scheduled a check-in. A check-in that then said nothing (`notify=false`), was refused by the
   * duplicate or format gate, or never reached the model at all, had therefore CONSUMED the only proof
   * that something had happened: the next probe fell back to reason='check-in', and the real change was
   * never mentioned. The shape of the defect is one line long - a signal, one silent run, no signal.
   *
   * The rule now: a DELIVERED contact spends the evidence it was about. Signals raised after the run
   * started are kept, because that message cannot have mentioned them. An attempt that delivered
   * nothing keeps the evidence for a bounded number of attempts (MAX_EVIDENCE_ATTEMPTS), after which it
   * expires and the expiry is RECORDED - a change that truly was not worth mentioning must stop
   * driving check-ins, but it must not vanish without a trace.
   */
  function settleInitiativeEvidence(task){
    if(task?.kind!=='self_activation')return;
    const state=store.read(),evidence=task.evidence||{};
    const delivered=state.messages.some(message=>message.id===task.id);
    const fingerprint=()=>{if(evidence.memoryKey){lastMemoryKey=evidence.memoryKey;lastMemoryMarker=evidence.marker;}};
    if(delivered){
      fingerprint();
      store.change(s=>{
        s.initiative.signals=(s.initiative.signals||[]).filter(signal=>(signal.at||0)>(task.created||0));
        s.initiative.pending=undefined;
        s.initiative.evidence={state:'delivered',reason:evidence.reason||null,at:now(),signals:evidence.signals||0};
        if(evidence.memoryKey){s.initiative.memoryKey=evidence.memoryKey;s.initiative.memoryMarker=evidence.marker;}
      });
      return;
    }
    const attempts=Number(state.initiative.pending?.attempts)||1;
    if(attempts>=MAX_EVIDENCE_ATTEMPTS){
      fingerprint();
      store.change(s=>{
        s.initiative.signals=[];
        s.initiative.pending=undefined;
        s.initiative.evidence={state:'expired',reason:evidence.reason||null,at:now(),attempts,signals:evidence.signals||0};
        if(evidence.memoryKey){s.initiative.memoryKey=evidence.memoryKey;s.initiative.memoryMarker=evidence.marker;}
      });
      return;
    }
    store.change(s=>{s.initiative.evidence={state:'pending',reason:evidence.reason||null,at:now(),attempts,signals:evidence.signals||0};});
  }
  /**
   * Deliver the sentence a previous turn already wrote, when the moment now fits.
   *
   * The counterpart of `speculable` in the publish path: a finished proactive message that the timing
   * gate refused waits here instead of being thrown away, and every tick asks whether it can go out
   * yet. Nothing is regenerated, so the cost of the second chance is one tick.
   *
   * The refusal vocabulary is inherited on purpose, and the two families are handled differently:
   * quiet hours / snooze / pace cooldown mean "not yet", so the sentence keeps waiting inside its TTL;
   * duplicate, disabled initiative, content problems and an expired window mean "not this one", so it
   * is dropped and the reason is recorded. A message is never delivered while the person is typing,
   * reading, busy or away - the same conditions that refused it the first time still refuse it.
   */
  async function deliverPrepared(){
    const state=store.peek(),prepared=state.initiative.prepared;
    if(!prepared)return null;
    if(now()>=(prepared.expiresAt||0)){
      store.change(s=>{s.initiative.prepared=null;s.initiative.lastOutcome='prepared_expired';});
      return{delivered:false,reason:'expired'};
    }
    const env=environment();
    const blocked=env.ready===false?'runtime_unavailable':env.busy?'busy':env.readerFocused?'reading':env.idleMs>=90*MINUTE?'away':env.idleMs<MINUTE?'typing':'';
    if(blocked)return{delivered:false,reason:blocked};
    const gate=messageGate(state.settings,state.initiative,now(),prepared.text,prepared.subject,engagedAt);
    if(gate&&PREPARED_WAIT.includes(gate))return{delivered:false,reason:gate};
    if(gate){store.change(s=>{s.initiative.prepared=null;s.initiative.lastOutcome='prepared_dropped:'+gate;});return{delivered:false,reason:gate};}
    const contentGate=proactiveMessageGate(prepared.text);
    if(contentGate){store.change(s=>{s.initiative.prepared=null;s.initiative.lastOutcome='prepared_dropped:'+contentGate;});return{delivered:false,reason:contentGate};}
    const destination=UNIFIED_THREAD_ID;
    const memoryKey=nativeMemory().key,marker=memoryMarker();
    const message={id:prepared.taskId||randomUUID(),threadId:destination,role:'assistant',text:prepared.text,plain:prepared.plain,at:now(),proactive:true,autonomous:true,source:SOURCE_PROACTIVE_SELF_ACTIVATION,unread:true,preparedAt:prepared.at};
    store.change(s=>{
      s.messages.push(message);
      const t=s.threads.find(t=>t.id===destination);if(t)t.updated=now();
      recordMessage(s.initiative,now(),prepared.text,prepared.subject);
      s.initiative.nextAttemptAt=now()+nextGap(s.settings,s.initiative);
      s.initiative.lastOutcome='message';
      s.initiative.prepared=null;
      // The delivered sentence is about the evidence it was prepared for: it spends it here.
      s.initiative.signals=[];s.initiative.pending=undefined;
      s.initiative.evidence={state:'delivered',via:'prepared',reason:prepared.reason||null,at:now()};
      s.initiative.memoryKey=memoryKey;s.initiative.memoryMarker=marker;
    });
    lastMemoryKey=memoryKey;lastMemoryMarker=marker;
    await notify({...message,text:bubbleText(message),rich_text:message.text});
    return{delivered:true,id:message.id,threadId:destination};
  }
  function probeInitiative(){
    const s=store.read(),env=environment();const gate=initiativeGate(s.settings,s.initiative,now(),{...env,busy:env.busy||s.tasks.some(t=>['pending','running'].includes(t.status))},engagedAt,bootReadyAt);
    if(!gate.allowed)return{ok:true,...gate};
    if(s.tasks.length>=2000)return{ok:true,allowed:false,reason:'capacity'};
    const memoryKey=nativeMemory().key,marker=memoryMarker();const changed=memoryKey!==lastMemoryKey||marker!==lastMemoryMarker;
    const signals=(s.initiative.signals||[]).filter(signal=>now()-signal.at<DAY);const reason=signals.length?'file-change':changed?'memory-change':'check-in';
    const localDue=reason==='check-in'&&(!s.initiative.lastMessageAt?now()-s.initiative.enabledAt>=DAY:now()-s.initiative.lastMessageAt>=3*DAY);
    const greetings=['我在这儿。今天有没有想慢慢聊一聊的事？','想歇一会儿时，可以来和我聊聊；也可以一起把一件事理清。','如果最近有件事卡住了，可以说给我听，我们一点点来。'];
    const localText=localDue?greetings[(s.initiative.localChecks||0)%greetings.length]:'';
    const prompt=`主动陪伴稀疏检查，触发=${reason}。用户未主动发起也可在合适时简短自然地关心，但没有必要内容时 notify=false。不是强制问候；不要重复追问“在吗”、催促回复、重复上一条话题或假装知道用户正在做什么。最多两句话、240 字符；仅使用有效 MemoryLab 背景，过期记忆不可当当前事实。返回 notify、text；这条消息讲的是具体某件事时给 topic（同一件事用同一个短的稳定主题，如「周报进度」），只是问候或没有具体事时不要给 topic——同一 topic 24 小时内不会重复，凑一个空话 topic 只会让你下一件真事发不出去。禁止唤起外部对话或执行工作；只可为用户明确委托创建确定时间的待办，不得为寒暄或无依据推测创建待办。未回应次数=${s.initiative.unanswered||0}。文件信号仅为浅层元数据，不是文件内容/完成证据：${JSON.stringify(signals)}。`;
    const task=enqueue(prompt);
    /**
     * EVIDENCE IS NOT SPENT BY SCHEDULING - see settleInitiativeEvidence() for where it is spent.
     *
     * The task carries exactly what this check-in is about (the reason, the memory fingerprints, how
     * many signals it was shown) so the settlement can decide, after the run, whether a contact was
     * actually delivered. Attempts are counted here and only reset by a delivery.
     */
    store.change(s=>{const t=s.tasks.find(t=>t.id===task.id);t.kind='self_activation';t.reason=reason;t.source=SOURCE_PROACTIVE_SELF_ACTIVATION;t.evidence={reason,memoryKey,marker,signals:signals.length,at:now(),digestAt:Number(s.watch?.digestAt)||0};if(localText){t.localText=localText;s.initiative.localChecks=(s.initiative.localChecks||0)+1;}touchDay(s.initiative,now());if(!localText)s.initiative.attempts++;s.initiative.lastAttemptAt=now();s.initiative.nextAttemptAt=now()+nextGap(s.settings,s.initiative);s.initiative.pending={reason,at:now(),attempts:(s.initiative.pending?.attempts||0)+1};s.initiative.lastReason=localText?'gentle-presence':reason;});return{ok:true,allowed:true,id:task.id,reason};
  }
  /**
   * Independent periodic forced proactive conversation (低=24h / 中=12h / 高=4h).
   *
   * Strictly decoupled from threshold evidence: never reads or mutates `watch.acc`,
   * `initiative.nextAttemptAt`, `initiative.unanswered`, `initiative.signals`, or `lastMessageAt`.
   * Respects companion/initiative switches, quiet hours and snooze.
   */
  function probeForcedInitiative(){
    const s=store.read(),env=environment();
    const gate=forcedInitiativeGate(s.settings,s.initiative,now(),{busy:env.busy||running||s.tasks.some(t=>['pending','running'].includes(t.status))},bootReadyAt);
    if(!gate.allowed)return{ok:true,...gate};
    if(s.tasks.length>=2000)return{ok:true,allowed:false,reason:'capacity'};
    const hours=Math.round(gate.intervalMs/HOUR);
    const prompt=`定时主动对话（按频率设置每 ${hours} 小时强制触发一次；不受阈值驱动，也不消耗阈值余量）。请结合可信工作区变动、近期 DSH 对话与三层记忆判断是否值得联系。有可用的新信息时返回 notify:true、1–2 句 text 和可选 topic；否则按输出协议静默完成。`;
    const task=enqueue(prompt);
    store.change(st=>{
      const t=st.tasks.find(x=>x.id===task.id);
      if(t){t.kind='forced_proactive';t.reason='forced-periodic';t.source=SOURCE_PROACTIVE_SELF_ACTIVATION;}
      st.initiative.lastForcedAt=now();
    });
    return{ok:true,allowed:true,id:task.id,reason:'forced-periodic',intervalMs:gate.intervalMs};
  }
  // Interrupted runs are retained and await explicit retry: no automatic duplicate model spend.
  if (store.read().tasks.some(t => t.status === 'running')) store.change(s => { for (const t of s.tasks) if (t.status === 'running') { t.status = 'interrupted'; t.error = '宿主在任务完成前退出，可显式重试'; } });
  if (store.read().scheduledSelfActivation && ['queued', 'running'].includes(store.read().scheduledSelfActivation.status)) {
    store.change(s => {
      const sa = s.scheduledSelfActivation;
      if (!sa || !['queued', 'running'].includes(sa.status)) return;
      const linked = sa.taskId ? s.tasks.find(t => t.id === sa.taskId) : null;
      if (!linked || !['pending', 'running'].includes(linked.status)) {
        s.scheduledSelfActivation = { ...sa, status: 'interrupted', interruptedAt: now(), interruptedBy: { source: 'host_restart' } };
      }
    });
  }
  if(store.read().todos.some(t=>t.status==='activated'))store.change(s=>{for(const t of s.todos.filter(t=>t.status==='activated')){const message=s.messages.find(m=>m.id===t.taskId),task=s.tasks.find(task=>task.id===t.taskId);if(message){Object.assign(t,{status:'completed',completedAt:message.at,messageId:message.id});if(task)Object.assign(task,{status:'completed',finished:message.at});}else if(!task||['failed','interrupted','cancelled'].includes(task.status))Object.assign(t,{status:'failed',error:task?.error||'激活任务已中断，未自动重试'});}});
  /**
   * THE OPTION QUESTION: one at a time, blocking the run, answered from the page.
   *
   * Newmark's ask design is a tool-shaped question: the run stops at the call, the page renders an
   * option block, and the answer is the tool result, so the SAME run continues with the user's
   * choice. The heavy conversation kernel is deliberately not part of this: only the page
   * presentation and this one waiting seam are reused. A question is never durable - a restart
   * interrupts the run, so the page and the answer live in memory only.
   */
  let pendingAsk = null;
  function settleAsk(result) {
    const current = pendingAsk;
    if (!current) return null;
    pendingAsk = null;
    current.removeAbort?.();
    current.resolve(result);
    if (running && !activeAutomatic) setPetExpression('thinking', { durationMs: 600000 });
    return current;
  }
  async function ask(args, execution) {
    if (pendingAsk) return { ok: false, code: 'question_already_pending', error: 'another question is already waiting for the user' };
    const question = typeof args?.question === 'string' ? args.question.trim() : '';
    const raw = Array.isArray(args?.options) ? args.options : [];
    const options = raw.map((option) => ({ label: String(option?.label ?? '').trim(), ...(typeof option?.description === 'string' && option.description.trim() ? { description: option.description.trim() } : {}) }));
    const problem = !question ? 'question is empty'
      : question.length > ASK_QUESTION_MAX_CHARS ? 'question is too long'
        : raw.length < ASK_MIN_OPTIONS ? 'at least ' + ASK_MIN_OPTIONS + ' options are required'
          : raw.length > ASK_MAX_OPTIONS ? 'at most ' + ASK_MAX_OPTIONS + ' options are allowed'
            : options.some((option) => !option.label || option.label.length > ASK_LABEL_MAX_CHARS) ? 'each option needs a non-empty label within the limit'
              : new Set(options.map((option) => option.label)).size !== options.length ? 'option labels must be unique' : '';
    if (problem) return { ok: false, code: 'invalid_question', error: problem };
    if (execution?.signal?.aborted) return { ok: false, code: 'question_aborted', error: 'the run was cancelled before the question was shown', questionId: null };
    const id = randomUUID();
    setPetExpression('confused', { durationMs: 0 });
    return new Promise((resolve) => {
      const onAbort = () => settleAsk({ ok: false, code: 'question_aborted', error: 'the run was cancelled before the user answered', questionId: id });
      execution?.signal?.addEventListener?.('abort', onAbort, { once: true });
      pendingAsk = { id, question, options, approval: execution?.approval === true, createdAt: now(), resolve,
        removeAbort: () => execution?.signal?.removeEventListener?.('abort', onAbort) };
    });
  }
  function answerQuestion(input) {
    if (!pendingAsk || pendingAsk.id !== String(input?.id ?? '')) return { ok: false, error: '没有等待回答的问题，或问题已过期' };
    const label = typeof input?.label === 'string' ? input.label : '';
    const text = typeof input?.text === 'string' ? input.text.trim() : '';
    let answer = null;
    if (label && pendingAsk.options.some((option) => option.label === label)) answer = { label };
    else if (text && !pendingAsk.approval) answer = { text };
    else return { ok: false, error: pendingAsk.approval ? '请选择宿主提供的授权选项' : '请选择一个选项或输入回答' };
    const current = settleAsk({ ok: true, questionId: pendingAsk.id, answer });
    return { ok: true, questionId: current.id, answer };
  }
  function pendingQuestion() {
    return pendingAsk ? { id: pendingAsk.id, question: pendingAsk.question, options: pendingAsk.options,
      allowsManual: !pendingAsk.approval, approval: pendingAsk.approval, createdAt: pendingAsk.createdAt } : null;
  }

  /** The monitor's knobs, read from NewMate's own settings so the settings page and the file agree. */
  function watchSettings(settings) {
    return {
      enabled: settings?.watchEnabled !== false,
      intervalMinutes: Number.isInteger(settings?.watchIntervalMinutes) ? Math.min(Math.max(settings.watchIntervalMinutes, 5), 1440) : MONITOR_DEFAULTS.intervalMinutes,
      // The threshold is not its own setting any more: it follows the initiative level, so "how
      // active am I" is one choice instead of two that can contradict each other.
      threshold: paceThreshold(settings?.pace),
      depth: Number.isInteger(settings?.watchDepth) ? Math.min(Math.max(settings.watchDepth, 0), 8) : MONITOR_DEFAULTS.depth,
      // How much a change made during a DSH turn still counts. 0 = ignore it entirely, 1 = no
      // distinction; the default 0.1 is the user's "大幅降低".
      dshWeight: typeof settings?.watchDshWeight === 'number' && Number.isFinite(settings.watchDshWeight) ? Math.min(Math.max(settings.watchDshWeight, 0), 1) : MONITOR_DEFAULTS.dshWeight,
    };
  }

  /**
   * Read-only inspection of trusted workspaces for the startup mandatory check tool-result family.
   * Never mutates `watch.acc` or triggers `probeInitiative()`; seeds initial baseline snapshots
   * only when no snapshot exists yet.
   */
  function inspectWorkspaces(roots = []) {
    const state = store.peek(), watch = watchSettings(state.settings);
    const monitored = (Array.isArray(roots) ? roots : []).filter((root) => typeof root === 'string' && path.isAbsolute(root)).slice(0, MONITOR_DEFAULTS.maxWorkspaces);
    if (!monitored.length) return { ok: true, skipped: 'no_workspace', roots: [], digest: null };
    const previous = readWatchSnapshots(), at = now();
    const windows = Array.isArray(state.watch?.dshWindows) ? state.watch.dshWindows : [];
    const evaluated = evaluateWorkspaces({ roots: monitored, previous, settings: watch, at, windows });
    const digest = surveyChanges(evaluated.perWorkspace, { at });
    if (Object.keys(previous).length === 0) {
      writeWatchSnapshots(evaluated.snapshots);
      store.change((s) => {
        s.watch = {
          ...(s.watch || {}),
          roots: Object.keys(evaluated.snapshots),
          digest: s.watch?.digest || digest,
          digestAt: s.watch?.digestAt || at,
        };
        delete s.watch.snapshots;
      });
    }
    return { ok: true, roots: monitored, digest, description: evaluated.description || '' };
  }

  /**
   * ONE comparison pass: scan the workspaces, diff against the last snapshot, score, accumulate.
   *
   * Called once at start-up (the user's requirement 1) and on the interval (requirement 2). When the
   * accumulated score crosses the threshold it pushes ONE signal and asks the initiative gate for a
   * check-in - the same gate that governs every other unsolicited message, so quiet hours, pacing
   * and the daily budget still decide whether anything is said. The accumulator resets only on a
   * fire, so small changes add up (requirement 4).
   */
  function sweepWorkspaces(roots = []) {
    const state = store.read(), settings = state.settings, watch = watchSettings(settings);
    if (!watch.enabled) return { ok: true, skipped: 'disabled', intervalMinutes: watch.intervalMinutes };
    if (!settings.companion) return { ok: true, skipped: 'companion_off', intervalMinutes: watch.intervalMinutes };
    const monitored = (Array.isArray(roots) ? roots : []).filter((root) => typeof root === 'string' && path.isAbsolute(root)).slice(0, MONITOR_DEFAULTS.maxWorkspaces);
    if (!monitored.length) return { ok: true, skipped: 'no_workspace', intervalMinutes: watch.intervalMinutes };
    const previous = readWatchSnapshots(), acc = Number(state.watch?.acc) || 0, at = now();
    const windows = Array.isArray(state.watch?.dshWindows) ? state.watch.dshWindows : [];
    const evaluated = evaluateWorkspaces({ roots: monitored, previous, settings: watch, at, windows });
    /**
     * TIME IS PART OF THE EVIDENCE, per the user's instruction to fuse "很久没有交流" with "文件变了".
     * The file score answers "did work happen"; the time score answers "has it been quiet for long
     * enough that a word is warranted". Each level decides how much an hour of quiet is worth
     * (timeWeight) and how much total evidence is needed (threshold), and there is no daily quota.
     */
    const pace = PACES[settings.pace] || PACES.balanced;
    const lastContact = Math.max(Number(state.initiative?.lastUserAt) || 0, Number(state.initiative?.lastMessageAt) || 0, Number(state.initiative?.lastReadAt) || 0, Number(state.initiative?.enabledAt) || 0);
    // Saturated at one day: "quiet since 1970" on a fresh install is not evidence of anything.
    const idleMs = Math.max(0, Math.min(DAY, at - lastContact));
    const timeScore = Math.min(1, idleMs / pace.gap) * paceTimeWeight(settings.pace);
    const score = Math.min(1, evaluated.score + timeScore);
    const settled = settle(acc, score, { threshold: watch.threshold });
    const fire = settled.fire && score > 0;
    const notable = evaluated.perWorkspace.filter((entry) => entry.changedNames > 0 || entry.countDelta > 0 || entry.timeDelta > 0);
    /**
     * THE OVERVIEW THE CHECK-IN IS WRITTEN FROM (user requirement: 先通读概览可信工作区的文件变动).
     *
     * The score is computed from counts, but a sentence cannot be. This survey keeps the change set
     * itself - names, kinds, modification times, sizes, a directory roll-up - so the check-in prompt
     * can be composed from what actually moved rather than from one aggregate number. It is stored
     * with the monitor state so a check-in that happens hours later still reads the same survey, and
     * its AGE travels with it (a stale survey must not be spoken about as "just now").
     *
     * A pass with nothing to survey keeps the PREVIOUS digest: erasing it would mean the next
     * time-driven check-in had no overview at all even though the last real changes were minutes ago.
     */
    const digest = surveyChanges(evaluated.perWorkspace, { at });
    const surveyed = digest.workspaces.some((entry) => entry.files.length > 0);
    /**
     * A REBASE REPLACES THE PREVIOUS OVERVIEW; IT DOES NOT KEEP IT.
     *
     * The rule "a pass with nothing to survey keeps the previous digest" is right for a quiet pass and
     * wrong for a rebase: the previous overview was measured through a different window, so keeping it
     * would present exactly the numbers the rebase just declared meaningless (measured 2026-11-23: after
     * the 0.3.88 install the digest still said "Code：新增 2998、删除 950" for half an hour, because the
     * first baseline pass had nothing to survey and the old survey was retained).
     */
    const rebaselined = evaluated.perWorkspace.some((entry) => entry.rebased === true);
    writeWatchSnapshots(evaluated.snapshots);
    store.change((s) => {
      s.watch = {
        roots: Object.keys(evaluated.snapshots),
        acc: settled.accumulated,
        dshWindows: Array.isArray(s.watch?.dshWindows) ? s.watch.dshWindows : [],
        runs: (s.watch?.runs || 0) + 1,
        lastRunAt: at,
        lastScore: score,
        lastFileScore: evaluated.score,
        lastTimeScore: timeScore,
        lastIdleMs: idleMs,
        lastDescription: evaluated.description || '',
        lastEvent: fire ? { at, reached: settled.at, description: evaluated.description, workspaces: notable.map((entry) => ({ root: entry.root, added: entry.added, removed: entry.removed, changed: entry.changed, countDelta: entry.countDelta, timeDelta: entry.timeDelta })) } : (s.watch?.lastEvent || null),
        digest: (surveyed || rebaselined) ? digest : (s.watch?.digest || null),
        digestAt: (surveyed || rebaselined) ? at : (s.watch?.digestAt || 0),
      };
      if (fire) {
        const signals = (s.initiative.signals || []).filter((signal) => signal?.kind !== 'workspace-diff');
        // The signal says the survey exists and when it was taken, so the check-in can point at it
        // instead of re-describing it in the state file.
        signals.push({ kind: 'workspace-diff', at, score: Number(settled.at.toFixed(3)), fileScore: Number(evaluated.score.toFixed(3)), timeScore: Number(timeScore.toFixed(3)), idleMs, description: evaluated.description, digestAt: surveyed ? at : (s.watch?.digestAt || 0), digested: surveyed });
        s.initiative.signals = signals.slice(-8);
      }
    });
    if (fire) probeInitiative();
    return {
      ok: true, fired: fire, score: Number(score.toFixed(4)), fileScore: Number(evaluated.score.toFixed(4)), timeScore: Number(timeScore.toFixed(4)), idleMs,
      accumulated: Number(settled.accumulated.toFixed(4)),
      threshold: watch.threshold, at, description: evaluated.description,
      workspaces: evaluated.perWorkspace.map((entry) => ({ root: entry.root, first: entry.first, skipped: entry.skipped, added: entry.added, removed: entry.removed, changed: entry.changed, user: entry.user, dsh: entry.dsh, dshWeight: entry.dshWeight, countDelta: entry.countDelta, timeDelta: entry.timeDelta, coverage: entry.coverage })),
      // The brief is reported as MEASUREMENTS (when, how many, how many characters) rather than as
      // prose: the caller already has the description, and a second copy of the wording would be a
      // second thing to keep true.
      brief: { at: digest.at, surveyed, workspaces: digest.workspaces.length, files: digest.totals.files, chars: summariseChanges(digest, { now: at }).length, truncated: digest.truncated, partial: digest.workspaces.some((entry) => entry.coverage && (entry.coverage.omittedDirectories || entry.coverage.omittedFiles)) },
    };
  }

  /**
   * Record that a DSH turn is running in these workspace roots right now.
   *
   * The monitor cannot see WHO wrote a file, but it can see WHEN: a file whose mtime falls inside a
   * window when a turn was running is attributed to DSH and weighted down (default 0.1). Windows are
   * extended while turns keep running and pruned after a day, so the table cannot grow without bound.
   */
  function noteDshActivity(roots = [], at = now()) {
    const active = (Array.isArray(roots) ? roots : []).filter((root) => typeof root === 'string' && path.isAbsolute(root));
    if (!active.length) return { ok: true, windows: 0 };
    store.change((s) => {
      const windows = Array.isArray(s.watch?.dshWindows) ? s.watch.dshWindows.filter((window) => at - (Number(window.to) || 0) < DAY) : [];
      for (const root of active) {
        const open = windows.find((window) => window.root === root && at - (Number(window.to) || 0) <= 10000);
        if (open) open.to = Math.max(Number(open.to) || 0, at);
        else windows.push({ root, from: at, to: at });
      }
      s.watch = { ...(s.watch || {}), dshWindows: windows.slice(-64), dshActiveAt: at };
    });
    return { ok: true, windows: active.length };
  }


  /**
   * THE INFORMATION BUNDLE ONE CHECK-IN IS COMPOSED FROM.
   *
   * The user's requirement is a sequence, and this block is what makes the sequence real: the runtime
   * has already surveyed the trusted workspaces (see sweepWorkspaces) and summarised them
   * deterministically, so the model does not have to spend a tool call reading what changed - and,
   * with `max_steps: 3` on an automatic run, it could not afford one. What it gets here is:
   *
   *   the survey   what moved, where, of what kind, how long ago - measured, never file content;
   *   the facts    how long it has been quiet, how many messages went unanswered, the initiative
   *                level and its threshold, memory counts, open reminders, the session size.
   *
   * The order is stated in the block itself (通读概览 → 整理判断 → 写提醒) because that is the
   * instruction it implements; the model's own summary of step two travels back in `brief`, which is
   * stored with the message so "what did it think it saw" can be checked afterwards.
   *
   * Runs that a person asked for (chat, a scheduled todo) keep the old one-line workspace fact: their
   * prompt is about the user's request, and a full change brief would compete with it.
   */
  /** The runs a conversation digest may be read for: unsolicited threshold or forced check-ins. */
  function tasksBriefable(task){return task?.kind==='self_activation'||task?.kind==='forced_proactive';}
  function briefBlock(task,dsh){
    const state=store.peek(),watch=state.watch||{},settings=state.settings||{},initiative=state.initiative||{},at=now();
    if(!tasksBriefable(task))return '工作区最近变动（稀疏监控的浅层事实，只含文件数量/名称/最新修改时间，不是文件内容）：'+(watch.lastDescription||'（本机尚无对比结果）')+'\n';
    const memory=nativeMemory();
    const expired=memory.shortMemory.filter(row=>row.expired).length;
    const todos=state.todos.filter(todo=>todo.status==='pending');
    const dueNow=todos.filter(todo=>Number(todo.activateAt)>0&&Number(todo.activateAt)<=at);
    const dueSoon=todos.filter(todo=>Number(todo.activateAt)>0&&Number(todo.activateAt)<=at+DAY);
    const lastContact=Math.max(Number(initiative.lastUserAt)||0,Number(initiative.lastMessageAt)||0,Number(initiative.lastReadAt)||0,Number(initiative.enabledAt)||0);
    const quiet=quietSince(Math.max(0,at-lastContact));
    const digest=digestBlock(watch.digest,{now:at});
    const budget=contextHistorySize(state);
    const lines=['可较快获取的信息（运行时在发问前整理；这些是背景，不是已经对用户说过的话）：',
      '- 现在：'+localStamp(at)+'；距最近一次用户互动或主动联系：'+quiet+'；未回应次数 '+(Number(initiative.unanswered)||0)+'；主动性级别 '+(settings.pace||'balanced')+'（阈值 '+(PACES[settings.pace]||PACES.balanced).threshold+'；定时强制周期 '+Math.round(paceForcedInterval(settings.pace)/HOUR)+'h）。'];
    if(digest){
      lines.push('- '+digest.text);
      if(digest.stale)lines.push('  注意：这份概览扫描于 '+localStamp(digest.at)+'，距现在约 '+Math.max(1,Math.round(digest.ageMs/60000))+' 分钟，只能当作「最近」的背景，不能写成「刚刚」「现在」。');
      // A partial walk must not be read as "nothing else happened": that is the sentence the user was
      // handed about their own repository on 2026-11-23.
      if(digest.partial)lines.push('  注意：至少一个工作区这次只做了部分遍历（目录或文件达到上限），没有列出的区域不代表没有变化；不要因此断言「别的都没动」。');
    }else lines.push('- 工作区最近变动：'+(watch.lastDescription||'（本机尚无对比结果）'));
    lines.push('- 记忆：长期记忆 RAG '+(memory.longTermMemory.available?'可用':'不可用')+'；短期记忆 '+memory.shortMemory.length+' 条（其中已过期 '+expired+' 条，过期内容不可当作当前事实）。');
    lines.push('- 待办：未投递 '+todos.length+' 条，其中 '+dueNow.length+' 条已到点、'+dueSoon.length+' 条 24 小时内到期。');
    lines.push('- 当前连续上下文窗口（epoch #'+(state.contextEpoch?.id||1)+'）：'+budget.messages+' 条消息 / '+budget.chars+' 字符。');
    /**
     * THE LAST TEN DSH CONVERSATIONS, AND WHAT TO DO WITH THEM (2026-11-24).
     *
     * Added because a check-in that only knows what changed on disk cannot notice work that stopped
     * halfway: a question left unanswered, a task where the last thing said was "let me check", a
     * conclusion that never landed. The material is bounded (titles, workspace, age, two quoted
     * messages); the SUGGESTION is the model's, and the prompt says exactly what makes one worth
     * saying.
     */
    if(dsh)lines.push('- '+dsh.text);
    lines.push('处理顺序（这就是这次主动联系的机制）：①先通读上面的工作区变动概览，弄清哪些项目、哪些目录、哪一类文件真的动了；②再看最近 DSH 对话，找一件「停在中途、问题没答案、结论没落地」的具体事（不要复述对话内容，也不要评价别人怎么工作）；③把这两部分整理成一句自己的判断，并在 brief 末尾给出**一条可以立刻执行的建议**（做什么、为什么值得现在做）；④再根据这句判断和上面所有可较快获取的信息写 text，只写用户能直接用的具体事实（哪件事、在哪个项目或目录）和至多一个不催促的可选邀请，不复述扫描过程、不罗列文件清单。没有值得此刻说的具体内容就 notify=false。');
    return lines.join('\n')+'\n';
  }

  /**
   * THE OTHER HALF OF "WHAT IS GOING ON": the recent DSH conversations (2026-11-24).
   *
   * The user asked the check-in to read the last ten host conversations and turn them into a
   * suggestion. They are read through the conversation bridge's own seams (bounded list + bounded
   * read), so this cannot open, resume or write a session; a host that does not carry the bridge
   * degrades to a statement instead of a crash, and the digest is only built for a check-in run.
   */
  async function dshBrief(){
    let seams=null;
    try{seams=typeof dshConversations==='function'?dshConversations():null;}catch{seams=null;}
    if(!seams||typeof seams.list!=='function')return{ok:false,code:'dsh_digest_unavailable',text:summariseConversations({ok:false,code:'dsh_digest_unavailable'},{now:now()})};
    const digest=await buildDshDigest(seams,{now:now()});
    return{...digest,text:summariseConversations(digest,{now:now()})};
  }

  /** How long since the last contact, in words a person would use. */
  const quietSince=(ms)=>{
    const minutes=Math.floor(Math.max(0,ms)/60000);
    if(minutes<1)return '刚刚';
    if(minutes<60)return minutes+' 分钟';
    const hours=Math.floor(minutes/60);
    return hours+' 小时 '+(minutes%60)+' 分钟';
  };

  /** The monitor as data, for the state route and the settings page. */
  function watchStatus(state = store.peek()) {
    const watch = watchSettings(state.settings), monitored = state.watch || {};
    const workspaces = Array.isArray(monitored.roots) && monitored.roots.length
      ? monitored.roots
      : (monitored.snapshots ? Object.keys(monitored.snapshots) : Object.keys(readWatchSnapshots()));
    return {
      enabled: watch.enabled, intervalMinutes: watch.intervalMinutes, threshold: watch.threshold, thresholdFromPace: true, pace: state.settings.pace || 'balanced', depth: watch.depth, dshWeight: watch.dshWeight,
      companion: state.settings.companion === true, acc: Number(monitored.acc) || 0, runs: Number(monitored.runs) || 0,
      lastRunAt: monitored.lastRunAt || 0, lastScore: monitored.lastScore || 0, lastDescription: monitored.lastDescription || '',
      lastEvent: monitored.lastEvent || null, workspaces,
      // The brief as data: when it was surveyed, how big it is and whether the age makes it background.
      // `stale` is computed here so the panel and the prompt answer the same question the same way.
      brief: monitored.digest ? { at: monitored.digestAt || monitored.digest.at || 0, ageMs: Math.max(0, now() - (monitored.digestAt || monitored.digest.at || 0)), stale: Math.max(0, now() - (monitored.digestAt || monitored.digest.at || 0)) > DIGEST_DEFAULTS.maxAgeMs, workspaces: monitored.digest.workspaces?.length || 0, files: monitored.digest.totals?.files || 0, chars: summariseChanges(monitored.digest, { now: now() }).length, partial: (monitored.digest.workspaces || []).some((entry) => entry.coverage && (entry.coverage.omittedDirectories || entry.coverage.omittedFiles)) } : null,
      // Per-workspace coverage: which registered workspaces were walked, how far, and what the caps
      // left out. Without this the panel can only say "watching 3 workspaces", which is the claim that
      // was true and misleading on 2026-11-23.
      coverage: (monitored.digest?.workspaces || []).map((entry) => ({ name: entry.name, root: entry.root, coverage: entry.coverage || null })),
    };
  }

  return {
    sweepWorkspaces, inspectWorkspaces, watchStatus, noteDshActivity,
    refreshContext, refreshStatus, contextBudgetStatus, companionHints,
    messageSources: {
      register: (descriptor) => messageSources.register(descriptor),
      resolve: (input, options) => messageSources.resolve(input, options),
      normalize: (input, options) => messageSources.normalize(input, options),
      resolveMessage: (message) => messageSources.resolveMessage(message),
      resolveTask: (task) => messageSources.resolveTask(task),
      list: () => messageSources.list(),
      catalog: () => messageSources.catalog(),
    },
    startupChecks: {
      version: STARTUP_CHECK_FAMILY_VERSION,
      register: (entry) => startupChecks.register(entry),
      list: () => checkFamily(readPretokenPlan(root)).list(),
      collect: () => collectStartupChecks(),
      snapshot: () => normalizeStartupChecksSnapshot(store.read().startupChecks),
    },
    todoAdd(input,execution,source='agent'){const value=todoInput(input,now(),getLocale()),id=randomUUID(),origin=computerUseCaller(execution);store.change(s=>{if(s.todos.length>=2000||s.todos.filter(t=>['pending','delivering'].includes(t.status)).length>=100)throw Error(tr('待办列表已达到容量上限', 'To-do list capacity reached'));s.todos.push({id,...value,created:now(),status:'pending',source,...(origin?{origin}:{})});});return{ok:true,todo:store.read().todos.find(t=>t.id===id)};},
    todoList(){return{ok:true,todos:store.read().todos};},
    todoCancel(id){store.change(s=>{const t=s.todos.find(t=>t.id===id);if(!t||!['pending','failed'].includes(t.status))throw Error(tr('该待办不存在、已投递或正在投递', 'This to-do does not exist, was already delivered, or is currently delivering'));t.status='cancelled';t.cancelledAt=now();delete t.deferred;});return{ok:true,id};},
    state: store.read, snapshot: store.peek, deliveryBlocker, deliveryReady, newmateIdle, loopStatus: () => live.snapshot(), selfActivationStatus: (s = store.peek()) => s.scheduledSelfActivation || null, ask, answerQuestion, pendingQuestion, enqueue, tick,
    initiativeStatus(s = store.peek()){
      const env=environment();const quiet=quietWindow(s.settings);
      const isBusy=env.busy||running||s.tasks.some(t=>['pending','running'].includes(t.status));
      const forced=forcedInitiativeGate(s.settings,s.initiative,now(),{busy:isBusy},bootReadyAt);
      return{
        ...initiativeGate(s.settings,s.initiative,now(),{...env,busy:isBusy},engagedAt,bootReadyAt),
        nextAttemptAt:s.initiative.nextAttemptAt,
        lastReason:s.initiative.lastReason,
        lastOutcome:s.initiative.lastOutcome,
        quiet:{...quiet,startLabel:quietClock(quiet.start),endLabel:quietClock(quiet.end)},
        evidence:s.initiative.evidence||null,
        pendingEvidence:s.initiative.pending||null,
        signals:(s.initiative.signals||[]).length,
        prepared:s.initiative.prepared?{at:s.initiative.prepared.at,expiresAt:s.initiative.prepared.expiresAt,subject:s.initiative.prepared.subject||null,chars:(s.initiative.prepared.text||'').length,reason:s.initiative.prepared.reason||null}:null,
        forced:{...forced,lastForcedAt:s.initiative.lastForcedAt||0,sent:s.initiative.forcedSent||0,lastOutcome:s.initiative.lastForcedOutcome||null},
      };
    },
    stop() { stopped = true; startupLifetime.abort(); settleAsk({ ok: false, code: 'question_aborted', error: 'the companion stopped before the user answered', questionId: null }); active?.abort(); },
    async configure(settings) {
      if(!settings||Object.keys(settings).some(k=>!['companion','notifications','watchEnabled','watchIntervalMinutes','watchDepth','watchDshWeight',...Object.keys(INITIATIVE_DEFAULTS)].includes(k)))throw Error(tr('陪伴设置无效', 'Invalid companion settings'));
      for(const [key,value]of Object.entries(settings)){if(['companion','notifications','initiative','quietEnabled'].includes(key)&&typeof value!=='boolean')throw Error(tr('开关无效', 'Invalid toggle value'));if(key==='pace'&&(typeof value!=='string'||!Object.hasOwn(PACES,value)))throw Error(tr('陪伴频率无效', 'Invalid companion pace'));if(['quietStart','quietEnd'].includes(key)&&(!Number.isInteger(value)||value<0||value>QUIET_LAST_MINUTES||value%QUIET_STEP_MINUTES!==0))throw Error(tr('静默时间须为 00:00–23:30 之间的半小时', 'Quiet hours must be in 30-minute steps between 00:00 and 23:30'));if(key==='watchEnabled'&&typeof value!=='boolean')throw Error(tr('监控开关无效', 'Invalid monitor toggle'));if(key==='watchIntervalMinutes'&&(!Number.isInteger(value)||value<5||value>1440))throw Error(tr('监控间隔须为 5–1440 分钟', 'Monitor interval must be 5–1440 minutes'));if(key==='watchThreshold')throw Error(tr('监控阈值已并入主动性选择，请改 pace', 'Monitor threshold is controlled by pace; change pace instead'));if(key==='watchDepth'&&(!Number.isInteger(value)||value<0||value>8))throw Error(tr('监控深度须为 0–8', 'Monitor depth must be 0–8'));if(key==='watchDshWeight'&&(!Number.isFinite(value)||value<0||value>1))throw Error(tr('DSH 变动权重须在 0–1 之间', 'DSH change weight must be between 0 and 1'));if(key==='snoozeUntil'&&(!Number.isFinite(value)||value<0||value>now()+7*DAY))throw Error(tr('暂停期限无效', 'Invalid snooze deadline'));}
      const before=store.read().settings;store.change(s=>{Object.assign(s.settings,settings,{notifications:false});if(settings.companion===false||settings.initiative===false)for(const task of s.tasks)if(['measurement','self_activation','forced_proactive'].includes(task.kind)&&task.status==='pending')task.status='paused';});
      if((settings.companion===true&&!before.companion)||(settings.initiative===true&&!before.initiative))store.change(s=>{s.initiative.enabledAt=now();s.initiative.nextAttemptAt=Math.max(s.initiative.nextAttemptAt||0,now()+20*MINUTE);s.initiative.lastForcedAt=now();});
      if((settings.companion===false||settings.initiative===false)&&activeAutomatic)active?.abort();
      try{if(settings.companion!==undefined)await onCompanion(settings.companion);}catch(error){store.change(s=>{s.settings=before;});throw error;}
      return{ok:true,settings:store.read().settings};
    },
    presence(focused,client,sequence,editing=false) {presence(focused,client,sequence);return{ok:true};},
    attention(id,editing,client='legacy',sequence=0){if(typeof editing!=='boolean'||typeof client!=='string'||!client||client.length>100||!Number.isFinite(sequence))throw Error(tr('草稿状态无效', 'Invalid draft state'));const targetId=thread().id;const old=store.peek().attention?.[targetId]?.draftClients?.[client];if(old&&sequence<=old.sequence)return{ok:true};store.change(s=>{s.attention ||= {};const a=s.attention[targetId] ||= {};a.draftClients ||= {};for(const [key,value]of Object.entries(a.draftClients))if(value.until<=now()&&key!==client)delete a.draftClients[key];if(Object.keys(a.draftClients).length>=64&&!a.draftClients[client])throw Error(tr('草稿窗口过多', 'Too many draft clients'));a.draftClients[client]={until:editing?now()+DAY:0,sequence};a.draftUntil=Math.max(0,...Object.values(a.draftClients).map(v=>v.until));});return{ok:true};},
    interrupt(id) {
      const match = running && activeTask && (!id || id === activeTask.id);
      const sweep = refreshAbort && (!id || id === refreshOwner);
      if (sweep) refreshAbort.abort();
      if (match) {
        userPreempted = true;
        manualRestart = false;
        if (guide) guide.pending.length = 0;
        active.abort();
        settleAsk({ok:false,code:'question_aborted',error:'Interrupted',questionId:null});
      }
      return {ok:true, interrupted:Boolean(match || sweep)};
    },
    interaction(){return{running,taskId:activeTask?.id||null,steering:guide?.pending.length||0};},
    markRead(id,focused=false,client,sequence) {if(focused&&presence(true,client,sequence)===false)return{ok:true};if(store.read().messages.some(m=>m.unread))store.change(s=>{if(focused&&s.messages.some(m=>m.unread&&m.proactive&&!m.forced)){s.initiative.unanswered=0;s.initiative.lastReadAt=now();s.initiative.nextAttemptAt=now()+(PACES[s.settings.pace]||PACES.balanced).gap;}for(const m of s.messages)m.unread=false;});return{ok:true};},
    async message(text,options={}) {
      if(!store.read().settings.companion)throw Error(tr('陪伴开关未开启，主动消息已暂停', 'Companion is off; proactive messages are paused'));
      if(typeof text!=='string'||!text.trim()||text.length>16000)throw Error(tr('消息须为 1–16000 字符', 'Message must be 1–16000 characters'));
      if(options.id!==undefined&&(typeof options.id!=='string'||!options.id||options.id.length>100))throw Error(tr('主动消息标识须为 1–100 字符', 'Proactive message id must be 1–100 characters'));
      if(options.summary!==undefined&&(typeof options.summary!=='string'||options.summary.length>100))throw Error(tr('气泡摘要须为100字符以内', 'Bubble summary must be within 100 characters'));
      if(options.topic!==undefined&&(typeof options.topic!=='string'||options.topic.length>80))throw Error(tr('话题须为80字符以内', 'Topic must be within 80 characters'));
      const contentGate=proactiveMessageGate(text,false);
      if(contentGate)return{ok:true,suppressed:contentGate,interrupted:false};
      const id=options.id||randomUUID();thread();
      if(store.read().messages.some(m=>m.id===id))return{ok:true,id,duplicate:true};
      const destination=UNIFIED_THREAD_ID;
      const message={id,threadId:destination,role:'assistant',text:text.trim(),summary:options.summary,at:now(),proactive:true,unread:true};
      store.change(s=>{s.messages.push(message);const t=s.threads.find(t=>t.id===destination);if(t)t.updated=now();});const delivery=await notify(message);return{ok:true,id,...delivery};
    },
    /**
     * The initialization payload, for readers outside a run (the tool, the MCP endpoint, the page).
     * The core memory is reported as SHAPE - budget, cost, per-section characters - and never as text:
     * this method answers any conversation that calls it, and the core memory's text belongs to
     * NewMate's own prefix. `newmate_core_memory` is the one reader that returns the bodies, and it
     * refuses outside a NewMate run.
     */
    memoryContext() {
      const catalog = inspectionCatalog();
      const value = nativeMemory(catalog);
      const { schemas, general } = catalog;
      const generalTools = schemas.filter(({ name }) => general.includes(name))
        .map(({ name, parameters }) => ({ name, parameters: parameters ?? { type: 'object' } }));
      const communication = catalog.communication ? {
        family: COMMUNICATION_FAMILY,
        tools: Object.keys(catalog.communication.definitions),
        error: catalog.communication.error,
      } : null;
      return structuredClone({key:value.key,longTermMemory:value.longTermMemory,tagDirectory:value.tagDirectory,shortMemory:value.shortMemory,shortMemoryTotal:value.shortMemoryTotal,shortMemoryOmitted:value.shortMemoryOmitted,coreMemory:value.coreMemory,tools:value.tools,generalTools,communication,toolsMissing:value.toolsMissing,cacheHits:value.cacheHits()});
    },
    /**
     * ONE INTERIM SENTENCE, PUBLISHED WHILE THE TURN KEEPS RUNNING.
     *
     * The model asks for this through `newmate_progress`; the rules live here because only the
     * component knows what kind of turn is in flight (see lib/interim.js for why each rule exists).
     * The message is stored with the conversation and WITHOUT a notification: a person already
     * waiting on this turn reads the page, and a bubble would be a second interruption for the same
     * sentence.
     */
    async interim({ text: body, plain } = {}) {
      const task = activeTask;
      if (!task || !running) return { ok: false, code: 'interim_not_running', error: '没有正在进行的回合，这条中间回复没有发送' };
      if (task.kind !== 'chat') return { ok: false, code: 'interim_not_conversational', error: '只有用户发起的对话可以发中间回复；主动检查、会话维护与定时激活不发' };
      const value = typeof body === 'string' ? body.trim() : '';
      if (!value) return { ok: false, code: 'interim_empty', error: '中间回复不能为空' };
      if (value.length > INTERIM_MAX_CHARS) return { ok: false, code: 'interim_too_long', error: '中间回复最多 ' + INTERIM_MAX_CHARS + ' 字（本次 ' + value.length + '），请写进展与下一步' };
      const state = store.read();
      const sentSoFar = state.messages.filter((message) => message.interim === true && message.taskId === task.id);
      if (sentSoFar.length >= INTERIM_MAX_PER_RUN) return { ok: false, code: 'interim_limit', error: '这一轮已经发过 ' + sentSoFar.length + ' 条中间回复，请直接完成并给出最终回复' };
      const previous = sentSoFar[sentSoFar.length - 1];
      if (previous && previous.text === value) return { ok: false, code: 'interim_repeated', error: '同一句话刚刚已经发过，不要重复' };
      if (previous && now() - Number(previous.at || 0) < INTERIM_MIN_GAP_MS) return { ok: false, code: 'interim_too_soon', error: '两条中间回复至少间隔 ' + Math.round(INTERIM_MIN_GAP_MS / 1000) + ' 秒' };
      /**
       * ONE REPLY, TWO RENDERINGS - the same rule the final answer already follows.
       *
       * The page renders `text`; the desktop bubble and the WeChat channel get `plain`. The model is
       * asked for it (optional, <=120 chars); when it ignores the field, toPlain() derives it, exactly
       * as normalizeReply() does for the final answer, so a bubble can never show raw Markdown.
       */
      const plainText = typeof plain === 'string' && plain.trim() ? plain.trim().slice(0, INTERIM_PLAIN_MAX_CHARS) : toPlain(value);
      const id = task.id + ':interim:' + (sentSoFar.length + 1);
      const message = { id, threadId: task.threadId, role: 'assistant', text: value, plain: plainText, at: now(), interim: true, taskId: task.id, unread: true };
      store.change((s) => {
        s.messages.push(message);
        const thread = s.threads.find((entry) => entry.id === task.threadId);
        if (thread) thread.updated = now();
      });
      /**
       * THE BUBBLE IS PART OF THE INTERIM REPLY (2026-11-24): 「同步生成纯文字版本且推送气泡」. It goes
       * through the same notify() as every other message, so quiet hours, snooze and the reader window
       * mute it by the same rule - an interim sentence is not an exception to being polite. A failure to
       * pop a bubble is recorded, not thrown: the sentence is already in the conversation.
       */
      try { await notify({ ...message, text: bubbleText(message), rich_text: message.text }); }
      catch (error) { failures.record({ where: 'newmate/interim-notify', code: 'interim_notify_failed', message: String(error?.message || error) }); }
      return { ok: true, id, chars: value.length, plain: plainText, plainChars: plainText.length, remaining: Math.max(0, INTERIM_MAX_PER_RUN - sentSoFar.length - 1) };
    },
    /** The core memory store, for the tool NewMate alone gets (see lib/core-memory.js). */
    coreMemory:{snapshot:()=>core.snapshot(),save:args=>core.save(args),render:()=>core.render(),file:core.file,budget:core.budget},
    failure(where,error) { failures.record({where,code:error.code || 'newmate_failed',message:String(error.message)}); },
    /**
     * One user turn, from any entrance: the page, MCP newmate_chat, or the WeChat channel.
     *
     * The fourth argument is the only addition: a list of attachments the user handed over (see
     * lib/upload-store.js). It is optional, so every existing caller is unaffected, and an empty
     * message is legal only when at least one file came with it - a photo from the phone carries no
     * words, and refusing it would make the channel unable to accept the very thing this argument
     * exists for.
     *
     * The durable user message keeps the user's own words (text) and the files (attachments);
     * the TASK prompt keeps the words plus the block that describes them, built once here so a
     * steer, a queued merge and a fresh task all carry the same facts.
     */
    chat(text, execution, _threadId, attachments, options = {}) {
      const files=normalizeAttachments(attachments),words=typeof text==='string'?text:'';
      if(!files.length&&!words.trim())throw Error(tr('消息须为 1–16000 字符', 'Message must be 1–16000 characters'));
      if(words.length>16000)throw Error(tr('消息须为 1–16000 字符', 'Message must be 1–16000 characters'));
      const prompt=withAttachments(words,files);
      const caller=computerUseCaller(execution),origin=caller?.startsWith('dsh-session:')?caller.slice('dsh-session:'.length):undefined;
      const explicitRaw=typeof options==='string'?options:(options?.source??options?.channel);
      const explicitObj=typeof options==='object'&&options?options:{};
      // A turn carrying the host-verified DSH conversation identity is an inter-conversation
      // handoff, not a click in NewMate's own page. Explicit internal channel overrides (page
      // pet, WeChat) still win; external MCP calls without that trusted identity keep the old
      // default. The model cannot choose this: execution comes from the host tool boundary.
      const resolvedSource=explicitRaw
        ? messageSources.resolve(explicitRaw,{label:explicitObj.sourceLabel??explicitObj.label,meta:explicitObj.sourceMeta??explicitObj.meta,fallback:SOURCE_CHAT_INPUT})
        : files.some(f=>f.source==='wechat')
          ? messageSources.resolve(SOURCE_WECHAT_CLAWBOT)
          : origin
            ? messageSources.resolve(SOURCE_DSH_CONVERSATION,{meta:{via:'newmate_chat',sessionId:origin}})
            : messageSources.resolve(SOURCE_CHAT_INPUT);
      const sourceFields=messageSources.normalize(resolvedSource);
      backgroundSweep?.abort();
      const inputId=randomUUID(),sentAt=now();
      let task,mode='start',abortActive=false,preemptSelfActivation=false,userMessage=null;
      const steerText=routingHint(resolvedSource)+`[消息来源：${resolvedSource.label}（${resolvedSource.id}）]\n${prompt}`;
      if(running&&activeTask?.destination==='newmate'){
        if(activeTask.kind==='model_self_activation'){
          preemptSelfActivation=true;userPreempted=true;abortActive=true;
        }else{
          if(guide.pending.length>=32||guide.pending.reduce((n,m)=>n+m.content[0].text.length,0)+steerText.length>32000)throw Error(tr('当前引导过长，请等待当前回复处理', 'Current guidance is too long; please wait for the current reply'));
          task={ok:true,id:activeTask.id};mode='steer';
          if(activeAutomatic){manualRestart=true;abortActive=true;}
          else guide.pending.push({role:'user',content:[{type:'text',text:steerText}],timestamp:sentAt});
        }
      }
      store.change(s=>{
        let selected=(Array.isArray(s.threads)?s.threads:[]).find(t=>t&&t.id===UNIFIED_THREAD_ID);
        if(!selected){selected={id:UNIFIED_THREAD_ID,title:'NewMate',created:sentAt,updated:sentAt,archived:false};s.threads=[selected];s.activeThreadId=UNIFIED_THREAD_ID;}
        if(preemptSelfActivation){
          const runningSa=s.tasks.find(t=>t.id===activeTask.id);
          if(runningSa)runningSa.interruptedBy=sourceFields.source;
          const pendingTask=s.tasks.find(t=>t.kind==='chat'&&t.status==='pending');
          if(pendingTask){
            task={ok:true,id:pendingTask.id};mode='steer';
            const mergedPart=pendingTask.source&&pendingTask.source!==sourceFields.source?`[消息来源：${resolvedSource.label}（${resolvedSource.id}）] ${prompt}`:prompt;
            pendingTask.prompt=[pendingTask.prompt,mergedPart].filter(Boolean).join('\n');
            if(!pendingTask.source)Object.assign(pendingTask,sourceFields);
            else if(pendingTask.source!==sourceFields.source){
              pendingTask.sources=[...new Set([pendingTask.source,...(pendingTask.sources||[]),sourceFields.source])];
            }
            if(files.length)pendingTask.attachments=[...(pendingTask.attachments||[]),...files];
          }else{
            if(s.tasks.filter(t=>['pending','running'].includes(t.status)).length>=100||s.tasks.length>=2000)throw Error(tr('持久任务队列已达到容量上限', 'Persistent task queue capacity reached'));
            const id=randomUUID();task={ok:true,id};
            s.tasks.push({id,prompt,destination:'newmate',threadId:selected.id,status:'pending',created:sentAt,kind:'chat',...sourceFields,...(origin?{origin}:{}),...(files.length?{attachments:files}:{})});
          }
        }else if(mode==='steer'){
          const t=s.tasks.find(t=>t.id===task.id);
          if(abortActive){if(t){t.kind='chat';t.prompt=prompt;t.source=sourceFields.source;if(sourceFields.sourceLabel)t.sourceLabel=sourceFields.sourceLabel;else delete t.sourceLabel;if(sourceFields.sourceMeta)t.sourceMeta=sourceFields.sourceMeta;else delete t.sourceMeta;if(origin)t.origin=origin;if(files.length)t.attachments=files;}}
          else if(t?.source&&t.source!==sourceFields.source)t.sources=[...new Set([t.source,...(Array.isArray(t.sources)?t.sources:[]),sourceFields.source])];
        }else{
          const pendingTask=s.tasks.find(t=>t.kind==='chat'&&t.status==='pending');
          if(pendingTask){
            task={ok:true,id:pendingTask.id};mode='steer';
            const mergedPart=pendingTask.source&&pendingTask.source!==sourceFields.source?`[消息来源：${resolvedSource.label}（${resolvedSource.id}）] ${prompt}`:prompt;
            pendingTask.prompt=[pendingTask.prompt,mergedPart].filter(Boolean).join('\n');
            if(!pendingTask.source)Object.assign(pendingTask,sourceFields);
            else if(pendingTask.source!==sourceFields.source){
              pendingTask.sources=[...new Set([pendingTask.source,...(pendingTask.sources||[]),sourceFields.source])];
            }
            if(files.length)pendingTask.attachments=[...(pendingTask.attachments||[]),...files];
          }
          else{
            if(s.tasks.filter(t=>['pending','running'].includes(t.status)).length>=100||s.tasks.length>=2000)throw Error(tr('持久任务队列已达到容量上限', 'Persistent task queue capacity reached'));
            const id=randomUUID();task={ok:true,id};
            s.tasks.push({id,prompt,destination:'newmate',threadId:selected.id,status:'pending',created:sentAt,kind:'chat',...sourceFields,...(origin?{origin}:{}),...(files.length?{attachments:files}:{})});
          }
        }
        interruptScheduledSelfActivation(s,{source:sourceFields.source,inputId,taskId:task.id,at:sentAt});
        userMessage={role:'user',text:words,threadId:selected.id,at:sentAt,id:inputId,steerTaskId:task.id,...sourceFields,...(files.length?{attachments:files}:{})};
        s.messages.push(userMessage);
        const p=s.initiative;p.lastUserAt=sentAt;p.unanswered=0;p.nextAttemptAt=Math.max(p.nextAttemptAt||0,sentAt+45*MINUTE);
        s.attention ||= {};s.attention[selected.id]={...(s.attention[selected.id]||{}),lastFocusedAt:sentAt,draftUntil:0};
        selected.updated=sentAt;
      });
      if(abortActive)active.abort();
      if(!running)queueMicrotask(()=>tick().catch(e=>logger?.warn?.(e.message)));
      return{...task,mode,inputId,message:userMessage,source:sourceFields.source,...(files.length?{attachments:files.length}:{})};
    },
    /**
     * Store one file the user handed over, for either entrance (the page route and the WeChat
     * channel call this same method, so a byte bound cannot be enforced in one path only).
     */
    saveAttachment({ bytes, name, source = 'page' } = {}) {
      return saveUpload({ root, name, bytes, source, at: now() });
    },
    /**
     * Read one stored attachment. The containment rule lives in the store, not here: this method
     * exists so the model-facing tool and the page have exactly one reader to reason about.
     */
    readAttachment({ path: target, offset, limit } = {}) {
      return readUploadContent({ root, path: target, offset, limit });
    },
    retry(id) { store.change(s => { const t = s.tasks.find(t => t.id === id); if (!t || (t.todoId&&s.todos.find(todo=>todo.id===t.todoId)?.status==='cancelled') || ['measurement','self_activation','forced_proactive','model_self_activation'].includes(t.kind)|| !['failed','interrupted'].includes(t.status)) throw Error(tr('自动任务只读或任务不可重试', 'Automatic tasks are read-only or this task cannot be retried')); t.status = 'pending'; delete t.error;if(t.todoId){const todo=s.todos.find(todo=>todo.id===t.todoId);if(todo){todo.status='activated';delete todo.error;}} }); return { ok: true }; },
    wake(prompt, execution) {
      const origin=currentConversation(execution);
      return enqueue(prompt, origin, undefined, undefined, { origin, source: SOURCE_DSH_CONVERSATION, sourceMeta: { via: 'newmate_task', sessionId: origin } });
    },
    measure(directory, filename) {
      if(!store.read().settings.companion)return;
      if (!filename || path.basename(filename) !== filename) return;
      const target = path.join(directory, filename);
      let marker; try { const st = fs.lstatSync(target); if (!st.isFile()) return; marker = `${st.size}:${st.mtimeMs}`; } catch (e) { if (e.code !== 'ENOENT') return; marker = 'missing'; }
      const old = store.read().measurements[target]; if (old === marker) return;
      if (old === undefined && Object.keys(store.read().measurements).length >= 512) return;
      // Local metadata only. File contents are never copied into prompts implicitly.
      store.change(s => { s.measurements[target] = marker; });
      store.change(s=>{const signals=(s.initiative.signals||[]).filter(v=>v.path!==target);signals.push({path:target,marker,at:now()});s.initiative.signals=signals.slice(-8);});
      return { path: target, marker };
    },
  };
}
