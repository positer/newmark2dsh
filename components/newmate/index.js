import fs from 'node:fs';
import path from 'node:path';
import {referencedFile,revealReferencedFile,readReferencedFile} from './lib/file-navigation.js';
import { createNewMate } from './component.js';
import { resolveRoot } from '../../lib/root.js';
import { embedJson } from '../../lib/embed.js';
import { schema } from '../../lib/schema.js';
import { createNewMateMcp, MCP_ROUTE, NEWMATE_WAKE_TASK_DESCRIPTION } from './lib/mcp.js';
import { createConversationBridge } from './lib/conversations.js';
import { createAskTool, NEWMATE_ASK_TOOL } from './lib/ask.js';
import { createOfficialCuaBridge } from './lib/official-cua-bridge.js';
import { readFencedReply } from './lib/reply-format.js';
import { coreMemoryDefinition } from './lib/core-memory.js';
import { interimDefinition } from './lib/interim.js';
import { shellDefinition } from './lib/shell.js';
import { createWechatChannel } from './lib/wechat-channel.js';
import { CLAWBOT_FILE, createCommunicationFamily, syncCommunicationConfig } from './lib/communication-tools.js';
import { syncPretokenConfig } from './lib/startup-checks.js';
import { MONITOR_DEFAULTS, uniqueRoots } from './lib/workspace-diff.js';
import { UPLOAD_MAX_BYTES } from './lib/upload-store.js';
import { readCoreSelection } from '../agent-api/lib/core-model.js';
import { startDesktopPet, stopDesktopPet, companionPetEvents, notifyDesktopPet, updateDesktopPetFocus, claimDesktopPetNotice, updateDesktopPetTheme, updateDesktopPetExpression, currentDesktopPetExpression, updateDesktopPetLocale, writeDesktopPetVoiceResult, updateDesktopPetVoice, updateDesktopPetDraft } from '../computeruse/lib/desktop-pet.js';
import { createSttBridge, STT_MAX_AUDIO_BYTES } from './lib/stt-bridge.js';
import { probeDesktop } from '../../lib/core-restart.js';
import { officialCuActive } from '../computeruse/lib/official-cu-provider.js';
import { pickLocaleText } from '../../lib/locale.js';
export const name = 'newmark-newmate';
export const inject = ['tools', 'webServer'];
export const SNAPSHOT_GLOBAL = '__NEWMARK_NEWMATE__';
export const Config = schema ? schema.object({
  root: schema.string().default(''),
  watchRoot: schema.string().description('Extra directory to monitor in addition to the DSH workspaces. The registered workspaces are always monitored, so this is only for a folder that is not registered.').default(''),
  watchEnabled: schema.boolean().description('Compare the workspaces at start-up and on the interval, and let a large enough change start one proactive check-in.').default(true),
  watchIntervalMinutes: schema.number().description('Minutes between two comparisons (requirement: 30 by default). The NewMate settings page can change it at runtime.').default(MONITOR_DEFAULTS.intervalMinutes),
  watchThreshold: schema.number().description('Accumulated weighted score (0.05-1) that triggers one proactive response.').default(MONITOR_DEFAULTS.threshold),
  watchDepth: schema.number().description('How deep inside each workspace to walk: 0 = the folder itself only, default 3.').default(MONITOR_DEFAULTS.depth),
}) : undefined;
export function apply(ctx, config) {
  /** One-shot diagnostic: what the host compaction service exposes in this row scope. */
  const compactionProbe = () => { const service = ctx.get?.("compaction"); if (!service) return { present: false }; const keys = Object.keys(service); return { present: true, type: typeof service, keys, methods: keys.filter((key) => typeof service[key] === "function").map((key) => key + "/" + String(service[key]).slice(0, 160)) }; };
  const core = ctx.get?.('newmarkComponents');
  const getLocale = () => core?.locale?.() || 'zh';
  const tr = (zh, en) => pickLocaleText(getLocale(), zh, en);
  const privateTools = Object.create(null);
  const root = resolveRoot(config);
  const sttBridge = createSttBridge({ ctx, logger: ctx.logger });
  syncPretokenConfig(root, ctx.logger);
  syncCommunicationConfig(root, ctx.logger);
  const communicationFamily = createCommunicationFamily({ root, tools: ctx.tools, getChannel: () => wechat, logger: ctx.logger });
  let disposed=false,lastPetCommand='';
  const processedPetInputs=new Set();
  const processedVoiceInputs=new Set();
  let lastPetVoiceStateId = '';
  let lastPetDraftId = '';
  const globalInput = {
    draft: '',
    draftRev: 0,
    draftSource: '',
    voiceActive: false,
    voicePhase: 'idle',
    voiceSource: '',
    voiceRev: 0,
    voiceSessionId: '',
    voiceStartedAt: 0,
    voiceError: '',
    voiceOverlay: { sessionId: '', lastSeq: -1, start: 0, len: 0, lastText: '' },
  };
  const snapshotSharedDraft = () => ({
    text: globalInput.draft,
    rev: globalInput.draftRev,
    source: globalInput.draftSource,
  });
  const snapshotGlobalVoice = () => ({
    active: globalInput.voiceActive,
    phase: globalInput.voicePhase,
    source: globalInput.voiceSource,
    rev: globalInput.voiceRev,
    sessionId: globalInput.voiceSessionId,
    startedAt: globalInput.voiceStartedAt,
    error: globalInput.voiceError,
  });
  const syncPetVoiceExpression = (active) => {
    try {
      if (active) {
        updateDesktopPetExpression('listening');
      } else if (currentDesktopPetExpression()?.name === 'listening') {
        updateDesktopPetExpression('neutral');
      }
    } catch {}
  };
  const syncPetSharedState = () => {
    try {
      updateDesktopPetVoice({
        active: globalInput.voiceActive,
        phase: globalInput.voicePhase,
        rev: globalInput.voiceRev,
        sessionId: globalInput.voiceSessionId,
        source: globalInput.voiceSource,
      });
      updateDesktopPetDraft({
        text: globalInput.draft,
        rev: globalInput.draftRev,
        source: globalInput.draftSource,
      });
    } catch {}
  };
  // Voice drafting (rolling partial settlement + overlay correction) owns the input box only
  // while a voice session is actually recording or finishing its final transcription. Once
  // voice is idle/error, late STT results or stray draft reports must never rewrite the IME.
  const voiceDraftWindowOpen = () => globalInput.voiceActive === true || globalInput.voicePhase === 'transcribing';
  const setGlobalDraft = (nextText, source = 'page') => {
    if (source === 'voice' && !voiceDraftWindowOpen()) return snapshotSharedDraft();
    const normalized = String(nextText ?? '').replace(/\r\n/g, '\n').slice(0, 16000);
    if (normalized !== globalInput.draft || source === 'clear') {
      globalInput.draft = normalized;
      globalInput.draftRev += 1;
      globalInput.draftSource = source;
      if (source === 'clear') {
        globalInput.voiceOverlay = { ...globalInput.voiceOverlay, start: 0, len: 0, lastText: '' };
      } else {
        globalInput.voiceOverlay.start = Math.min(globalInput.voiceOverlay.start, normalized.length);
      }
      syncPetSharedState();
    }
    return snapshotSharedDraft();
  };
  const applyServerVoiceOverlay = (spoken, { sessionId = '', seq = -1, commit = true } = {}) => {
    if (!voiceDraftWindowOpen()) return snapshotSharedDraft();
    const textSpoken = String(spoken || '').trim();
    if (sessionId) {
      if (globalInput.voiceOverlay.sessionId !== sessionId) {
        globalInput.voiceOverlay = { sessionId, lastSeq: -1, start: globalInput.draft.length, len: 0, lastText: '' };
      }
      if (Number.isFinite(seq) && seq >= 0) {
        if (seq < globalInput.voiceOverlay.lastSeq) return snapshotSharedDraft();
        globalInput.voiceOverlay.lastSeq = seq;
      }
    }
    const prev = globalInput.draft;
    if (!textSpoken) {
      if (commit) {
        globalInput.voiceOverlay.start = prev.length;
        globalInput.voiceOverlay.len = 0;
        globalInput.voiceOverlay.lastText = '';
      }
      return snapshotSharedDraft();
    }
    const ov = globalInput.voiceOverlay;
    const matchesSpan = ov.len > 0 && ov.start >= 0 && ov.start + ov.len <= prev.length && prev.slice(ov.start, ov.start + ov.len) === ov.lastText;
    let anchor;
    let next;
    if (matchesSpan) {
      anchor = ov.start;
      next = prev.slice(0, ov.start) + textSpoken + prev.slice(ov.start + ov.len);
    } else {
      const sep = prev && !/\s$/.test(prev) ? ' ' : '';
      anchor = prev.length + sep.length;
      next = prev + sep + textSpoken;
    }
    next = next.slice(0, 16000);
    if (commit) {
      ov.start = Math.min(next.length, anchor + textSpoken.length);
      ov.len = 0;
      ov.lastText = '';
    } else {
      ov.start = Math.min(next.length, anchor);
      ov.len = Math.min(textSpoken.length, Math.max(0, next.length - ov.start));
      ov.lastText = next.slice(ov.start, ov.start + ov.len);
    }
    if (next !== globalInput.draft) {
      globalInput.draft = next;
      globalInput.draftRev += 1;
      globalInput.draftSource = 'voice';
      syncPetSharedState();
    }
    return snapshotSharedDraft();
  };
  const setGlobalVoice = ({ active, source = '', sessionId = '', phase = '', error = '', fromPet = false } = {}) => {
    if (active === true) {
      const st = sttBridge.status();
      if (!st?.available) {
        globalInput.voiceActive = false;
        globalInput.voicePhase = 'error';
        globalInput.voiceError = tr('DSH 原生语音识别未启用或未就绪', 'DSH native speech-to-text is unavailable');
        globalInput.voiceStartedAt = 0;
        globalInput.voiceRev += 1;
        syncPetVoiceExpression(false);
        syncPetSharedState();
        return { ok: false, error: globalInput.voiceError, globalVoice: snapshotGlobalVoice(), sharedDraft: snapshotSharedDraft() };
      }
      if (!st.ready && st.canPrepare) {
        Promise.resolve(sttBridge.prepare({})).catch(() => {});
      }
      let nextSource = fromPet ? 'pet-native' : (source === 'page' ? 'page' : (source === 'pet-native' ? 'pet-native' : ''));
      if (!nextSource) {
        nextSource = companionPetEvents().running ? 'pet-native' : 'page';
      }
      globalInput.voiceActive = true;
      globalInput.voicePhase = 'recording';
      globalInput.voiceSource = nextSource;
      globalInput.voiceError = '';
      globalInput.voiceStartedAt = Date.now();
      globalInput.voiceRev += 1;
      globalInput.voiceSessionId = typeof sessionId === 'string' && sessionId ? sessionId : ('vs-' + Date.now().toString(36) + '-' + globalInput.voiceRev);
      globalInput.voiceOverlay = { sessionId: globalInput.voiceSessionId, lastSeq: -1, start: globalInput.draft.length, len: 0, lastText: '' };
      syncPetVoiceExpression(true);
      syncPetSharedState();
      return { ok: true, globalVoice: snapshotGlobalVoice(), sharedDraft: snapshotSharedDraft() };
    }
    if (active === false) {
      const wasRecordingNative = globalInput.voiceActive === true && globalInput.voiceSource === 'pet-native';
      globalInput.voiceActive = false;
      // A page-initiated stop of the pet-native recorder still has a final tail to settle.
      // Keep the finishing window explicitly "transcribing" until the native pet acks idle
      // (or the page fallback sends its explicit phase:"idle" after its final commit).
      globalInput.voicePhase = phase === 'error' ? 'error' : (phase === 'transcribing' ? 'transcribing' : (wasRecordingNative && !phase ? 'transcribing' : 'idle'));
      globalInput.voiceError = error ? String(error) : '';
      globalInput.voiceStartedAt = 0;
      globalInput.voiceRev += 1;
      syncPetVoiceExpression(false);
      syncPetSharedState();
      return { ok: true, globalVoice: snapshotGlobalVoice(), sharedDraft: snapshotSharedDraft() };
    }
    if (phase === 'transcribing' || phase === 'idle' || phase === 'error') {
      if (globalInput.voicePhase !== phase || (error && error !== globalInput.voiceError)) {
        globalInput.voicePhase = phase;
        if (phase === 'error' && error) globalInput.voiceError = String(error);
        else if (phase === 'idle') globalInput.voiceError = '';
        globalInput.voiceRev += 1;
        if (phase === 'idle' || phase === 'error') syncPetVoiceExpression(false);
        syncPetSharedState();
      }
    }
    return { ok: true, globalVoice: snapshotGlobalVoice(), sharedDraft: snapshotSharedDraft() };
  };
  let companionChange=Promise.resolve();
  const companion=enabled=>companionChange=companionChange.catch(()=>{}).then(async()=>{
    if(!enabled)return stopDesktopPet('companion_disabled','companion');
    const owner=process.platform==='darwin'?{path:process.execPath}:await probeDesktop(getLocale());if(disposed)return;
    const answer=await startDesktopPet({usage:'companion',userRoot:resolveRoot(config),dshExe:owner.path});
    if(disposed){await stopDesktopPet('companion_disposed','companion');return;}
    if(!answer.ok)throw Error(answer.error||tr('陪伴桌宠未能启动', 'Companion desktop pet failed to start'));
    try{updateDesktopPetLocale(getLocale());}catch{}
    return answer;
  });
  const environment=()=>{const pet=companionPetEvents();let busy=false;try{const agents=(ctx.get?.('agents')?.list?.()||[]).filter((a)=>!a?.id?.startsWith?.('newmate-cua-')),jobs=ctx.get?.('jobs');busy=agents.some(a=>a.status==='running'||a.inbox?.nextTurn?.length>0||a.inbox?.nextStep?.length>0)||Boolean(jobs&&[undefined,...agents].some(a=>jobs.list(a?.id).some(j=>['running','stopping'].includes(j.status))));}catch{busy=true;}return{ready:pet.running&&pet.statusAgeMs<2000&&pet.window?.user_desktop_active===true,readerFocused:pet.window?.reader_focused===true,busy:busy||pet.window?.cu===true,idleMs:pet.window?.input_idle_ms??0};};
  /**
   * The check-in reads the last ten DSH conversations through the conversation bridge's own bounded,
   * read-only seams (created below, evaluated lazily). A host without those services answers
   * "unavailable" in the digest instead of failing the run.
   */
  const dshConversations = () => (conversations ? { list: (args) => conversations.list(args), read: (args) => conversations.read(args) } : null);
  let mate = null;
  const officialCua = createOfficialCuaBridge({
    ctx,
    root: resolveRoot(config),
    getModel: () => {
      const selection = readCoreSelection({ core });
      return selection?.ok ? { provider: selection.provider, model: selection.model } : null;
    },
    getMate: () => mate,
    logger: ctx.logger,
  });
  /**
   * NewMate's own runs borrow this native scope for the host's general tools (shell, files) whenever
   * the conversation they answer for presents PTC or there is no conversation at all — the two cases
   * where the run would otherwise be offered nothing it can execute by name. It is the same side
   * Agent the official Computer Use and native web bridges use, created lazily and hidden from every
   * conversation list (`newmate-cua-` prefix).
   */
  mate = createNewMate({ root: resolveRoot(config), tools: ctx.tools, agents: () => ctx.get?.('agents'), goals: () => ctx.get?.('goals'), locale: getLocale, logger:ctx.logger,onCompanion:companion,onNotify:notifyDesktopPet,onPresence:updateDesktopPetFocus,onPetExpression:(name,opts)=>{try{if(globalInput.voiceActive && name!=='listening')return;updateDesktopPetExpression(name,opts);}catch{}},officialCua,hostScope: () => officialCua?.hostScope?.() ?? null,hostScopeNow: () => officialCua?.currentAgent?.() ?? null,environment, dshConversations, hasOfficialCu: () => officialCuActive(ctx), getDesktopTools: () => core?.newMateDesktopTools, trustedWorkspaceRoots: () => monitorRoots(), privateTools, communicationFamily });
  /**
   * Warm that scope before the first chat: the initialization payload (`newmate_memory_context`)
   * reads it synchronously, so an unwarmed scope would describe NewMate as having no host tools
   * while its first run would already have them. A host that cannot create one stays on the
   * previous behaviour and logs why; nothing here retries or blocks.
   */
  Promise.resolve()
    .then(() => officialCua?.hostScope?.())
    .catch((error) => ctx.logger?.warn?.('newmate/host-scope: ' + (error?.message ?? error)));
  /**
   * The WeChat ClawBot channel. Driven from the settings page (one button, two states) and
   * independent of the companion switches: it forwards the final reply of a run the WeChat message
   * itself started, and it forwards a SCHEDULED item the user set a time for (a plain reminder's
   * saved text, and since 0.3.67 a conversation activation's answer). A proactive check-in nobody
   * asked for is still never sent.
   */
  const wechat = createWechatChannel({ root: resolveRoot(config), mate, log: (line) => ctx.logger?.info?.(line) });
  ctx.effect(()=>{if(mate.state().settings.companion)companion(true).catch(e=>mate.failure('newmate/pet',e));return()=>{disposed=true;stopDesktopPet('companion_disposed','companion').catch(e=>ctx.logger?.warn?.(e.message));};},'newmate-companion-pet');
  /**
   * NewMate's conversation tools: they act on real DSH conversations, so they are private tools of
   * this companion rather than registrations every agent can see. Each service is read lazily, so a
   * host that does not carry one (persistence absent, no preset service) refuses by name instead of
   * failing to mount.
   */
  const conversations=createConversationBridge({services:{agents:()=>ctx.get?.('agents'),presets:()=>ctx.get?.('agentPresets'),workspaces:()=>ctx.get?.('workspaceRegistry'),persistence:()=>ctx.get?.('sessionPersistence'),sessionQuery:()=>ctx.get?.('sessionQuery'),goals:()=>ctx.get?.('goals'),model:()=>{const selection=readCoreSelection({core});return selection?.ok?{provider:selection.provider,model:selection.model,...selection.reasoningEffort?{reasoningEffort:selection.reasoningEffort}:{}}:undefined;}},log:(where,error)=>ctx.logger?.warn?.(where+': '+error?.message)});
  for(const definition of conversations.definitions)privateTools[definition.name]=definition;
  /**
   * User clarification pause tool: private to NewMate runs, routed directly to the NewMate instance.
   */
  privateTools[NEWMATE_ASK_TOOL] = createAskTool(mate);
  /**
   * CORE MEMORY, as a private tool of the companion.
   *
   * It is private for the same reason the conversation and session tools are: the core memory is
   * NewMate's own view of the person, and the user's rule is that it lives in NewMate and nowhere else.
   * The store is also outside `Memory Lab/`, so no MemoryLab tool can return it and no DSH
   * conversation receives it in a prompt. The definition itself refuses outside a NewMate run
   * (`core_memory_outside_newmate`), which is what makes "private" hold even when a caller reaches the
   * private map through agent_api_send.
   */
  const coreMemory=coreMemoryDefinition({services:{core:()=>mate?.coreMemory}});
  privateTools[coreMemory.name]=coreMemory;
  /**
   * INTERIM REPLIES, as a private tool of the companion.
   *
   * Private for the same reason as the others: the sentence must be in NewMate's voice about NewMate's
   * own turn, and it is only meaningful while that turn is running (the component refuses otherwise).
   * A DSH agent that reached the private map through agent_api_send still gets the refusal, because the
   * tool requires the NewMate run context.
   */
  const interim=interimDefinition({services:{mate:()=>mate}});
  privateTools[interim.name]=interim;
  /**
   * THE FALLBACK SHELL, as a private tool of the companion.
   *
   * It exists for one case: a run whose reach carries no shell tool of the host's own (the PTC root
   * exposes only `run_code`, and a host that cannot build NewMate's native side Agent leaves the run
   * on the host composition, which has no `pwsh`/`read`/`write` at all). `newMateRunTools` withholds
   * this name whenever the host DOES offer one, and the definition refuses again at call time, so it
   * cannot become the ordinary path. It runs in NewMate's own workspace, straight from this process:
   * no host sandbox, no approval — which is the price of a fallback and the reason for both fences.
   */
  const shell=shellDefinition({base:()=>path.join(resolveRoot(config),'Work')});
  privateTools[shell.name]=shell;
  const mcp=createNewMateMcp({root:resolveRoot(config),mate});
  for(const definition of mcp.definitions)ctx.effect(()=>ctx.tools.register(definition),`newmate-call-${definition.name}`);
  ctx.effect(()=>ctx.tools.register({name:'newmate_mcp_info',description:'Enable the NewMate MCP credential and return its endpoint path and local token file. The token is not returned in chat.',parameters:{type:'object',properties:{},additionalProperties:false},output:{schema:{type:'object'},render:(_,v)=>[{type:'text',text:JSON.stringify(v)}]},execute:mcp.info}),'newmate-mcp-info');
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:MCP_ROUTE,handler:mcp.handler}),'newmate-mcp');
  if (core) core.newMate = mate;
  ctx.effect(() => () => { mate.stop(); officialCua.dispose().catch(e=>ctx.logger?.warn?.(e.message)); wechat.stop().catch(e=>ctx.logger?.warn?.(e.message)); conversations.stop().catch(e=>ctx.logger?.warn?.(e.message)); if (core?.newMate === mate) delete core.newMate; }, 'newmate-bridge');
  /**
   * A stored WeChat session resumes by itself after a boot or a plugin update: no QR, no user
   * action. Without this the channel looks connected (the state file says so) while receiving
   * nothing, which is exactly the silent failure a restart used to produce.
   */
  ctx.effect(() => { const timer = setTimeout(() => { try { wechat.resume(); } catch (e) { ctx.logger?.warn?.('newmate/wechat-resume: ' + e.message); } }, 4000); timer.unref?.(); return () => clearTimeout(timer); }, 'newmate-wechat-resume');
  ctx.effect(() => { let cancelled = false; const timer = setTimeout(() => { if (!cancelled && !disposed) mate.startupChecks.collect().catch(e => ctx.logger?.warn?.('newmate/startup-checks-boot: ' + e.message)); }, 1500); timer.unref?.(); return () => { cancelled = true; clearTimeout(timer); }; }, 'newmate-startup-checks-boot');
  ctx.effect(() => { const timer = setInterval(async()=>{try{const command=companionPetEvents().command;if(command?.id&&command.id!==lastPetCommand&&command.action==='stop-companion'){lastPetCommand=command.id;await mate.configure({companion:false});}await mate.tick();}catch(e){ctx.logger?.warn?.(e.message);}},1500); timer.unref?.(); return () => clearInterval(timer); }, 'newmate-worker');
  ctx.effect(() => {
    let busy=false;
    const poll = async () => {
      if (disposed || busy) return;
      busy = true;
      try {
        const events = companionPetEvents();
        const petDraft = events.petDraft;
        if (petDraft && typeof petDraft.id === 'string' && petDraft.id !== lastPetDraftId) {
          lastPetDraftId = petDraft.id;
          setGlobalDraft(petDraft.text, 'pet');
        }
        const voiceState = events.voiceState;
        if (voiceState && typeof voiceState.eventId === 'string' && voiceState.eventId !== lastPetVoiceStateId) {
          lastPetVoiceStateId = voiceState.eventId;
          const staleAck = voiceState.origin !== 'pet' && Number.isFinite(voiceState.cmdRev) && voiceState.cmdRev < globalInput.voiceRev;
          if (!staleAck) {
            if (voiceState.origin === 'pet') {
              if (voiceState.active === true) {
                setGlobalVoice({ active: true, fromPet: true, sessionId: typeof voiceState.sessionId === 'string' ? voiceState.sessionId : '' });
              } else {
                setGlobalVoice({ active: false, fromPet: true, phase: typeof voiceState.phase === 'string' ? voiceState.phase : 'idle', error: typeof voiceState.error === 'string' ? voiceState.error : '' });
              }
            } else if (voiceState.phase === 'error') {
              setGlobalVoice({ active: false, fromPet: true, phase: 'error', error: typeof voiceState.error === 'string' && voiceState.error ? voiceState.error : tr('无法打开麦克风', 'Failed to open microphone') });
            } else if (voiceState.phase === 'idle' && !globalInput.voiceActive && globalInput.voicePhase === 'transcribing') {
              setGlobalVoice({ phase: 'idle' });
            }
          }
        }
        const inputs = events.inputs;
        let submitted = false;
        if (Array.isArray(inputs)) {
          for (const item of inputs) {
            const id = item && typeof item.id === 'string' ? item.id : '';
            const text = item && typeof item.text === 'string' ? item.text : '';
            if (!id || processedPetInputs.has(id) || !text.trim()) continue;
            processedPetInputs.add(id);
            while (processedPetInputs.size > 200) processedPetInputs.delete(processedPetInputs.values().next().value);
            mate.chat(text, undefined, undefined, undefined, { source: 'chat_input', sourceMeta: { via: 'desktop_pet', petInputId: id } });
            setGlobalDraft('', 'clear');
            submitted = true;
          }
        }
        const voiceReq = events.voiceRequest;
        const wavNameRaw = voiceReq && typeof voiceReq.wavName === 'string'
          ? voiceReq.wavName
          : (voiceReq && typeof voiceReq.wavPath === 'string' ? path.basename(voiceReq.wavPath) : '');
        if (voiceReq && typeof voiceReq.id === 'string' && !processedVoiceInputs.has(voiceReq.id) &&
            /^pet-voice-[\w-]+\.wav$/i.test(wavNameRaw) &&
            events.sessionDir) {
          processedVoiceInputs.add(voiceReq.id);
          while (processedVoiceInputs.size > 200) processedVoiceInputs.delete(processedVoiceInputs.values().next().value);
          const wavPath = path.join(events.sessionDir, path.basename(wavNameRaw));
          let audio;
          try { audio = fs.readFileSync(wavPath); } catch {}
          try { fs.unlinkSync(wavPath); } catch {}
          const meta = {
            id: voiceReq.id,
            ...(typeof voiceReq.sessionId === 'string' && voiceReq.sessionId ? { sessionId: voiceReq.sessionId } : {}),
            ...(Number.isFinite(voiceReq.seq) ? { seq: Number(voiceReq.seq) } : {}),
            final: voiceReq.final === true,
            commit: voiceReq.commit === true,
          };
          if (audio) {
            const sttResult = await sttBridge.transcribe({ audio, ...(voiceReq.language ? { language: voiceReq.language } : {}) });
            if (sttResult.ok) {
              applyServerVoiceOverlay(sttResult.text || '', {
                sessionId: meta.sessionId || globalInput.voiceSessionId,
                seq: Number.isFinite(meta.seq) ? meta.seq : -1,
                commit: meta.commit || meta.final,
              });
            }
            writeDesktopPetVoiceResult({ ...meta, ...sttResult, draft: globalInput.draft, draftRev: globalInput.draftRev });
          } else {
            writeDesktopPetVoiceResult({ ...meta, ok: false, code: 'audio_missing', error: tr('未找到录音文件', 'Recorded audio file not found') });
          }
        }
        if (submitted) await mate.tick();
      } catch (e) { ctx.logger?.warn?.('newmate/pet-input: ' + e.message); }
      finally { busy = false; }
    };
    const timer = setInterval(poll, 100);
    timer.unref?.();
    return () => clearInterval(timer);
  }, 'newmate-pet-input');
  /**
   * Sparse measurement of the DSH workspaces themselves.
   *
   * The user's requirement is that the companion watch the workspaces it is actually working in,
   * not a directory that had to be typed into a config field first. So the roots are read from the
   * host's workspace registry on every refresh (a workspace added in the GUI is picked up without a
   * restart); ~watchRoot~ stays as an EXTRA root for a folder that is not registered.
   *
   * The watcher is metadata-only and bounded (depth, directory cap, debounce, ignore list); the
   * decision to speak is not made here - it is made by the initiative gate, whose default answer is
   * silence. Measurement itself is a no-op while the companion switch is off, so watching costs
   * two syscalls per event and never becomes background reasoning.
   */
  const monitorRoots = async () => {
    const roots = [];
    if (typeof config?.watchRoot === 'string' && config.watchRoot.trim()) roots.push(config.watchRoot);
    try {
      const registry = ctx.get?.('workspaceRegistry');
      const list = await registry?.list?.();
      for (const entry of Array.isArray(list) ? list : []) if (typeof entry?.path === 'string') roots.push(entry.path);
    } catch (e) { ctx.logger?.warn?.('newmate/watch-roots: ' + e.message); }
    // Registered workspaces can nest, and each one is monitored AS ITSELF: the parent skips the
    // subtrees that are workspaces of their own (planWorkspaces), so a nested project is not starved by
    // its parent's budget. Measured 2026-11-23: the collapse this replaces left the main repository
    // (64 sessions) with zero visible files and a brief that said "新增 0".
    return uniqueRoots(roots);
  };
  // The four knobs may also arrive from the plugin config; they are applied ONCE as the initial
  // value and from then on the NewMate settings page (persisted in state.json) is the authority.
  // A config field that silently overrode a runtime choice on every mount would make the settings
  // page a suggestion.
  ctx.effect(() => {
    const seed = {};
    if (typeof config?.watchEnabled === 'boolean') seed.watchEnabled = config.watchEnabled;
    if (Number.isInteger(config?.watchIntervalMinutes) && config.watchIntervalMinutes >= 5) seed.watchIntervalMinutes = config.watchIntervalMinutes;
    if (typeof config?.watchThreshold === 'number' && config.watchThreshold >= 0.05 && config.watchThreshold <= 1) seed.watchThreshold = config.watchThreshold;
    if (Number.isInteger(config?.watchDepth) && config.watchDepth >= 0) seed.watchDepth = config.watchDepth;
    if (Object.keys(seed).length) mate.configure(seed).catch(e => ctx.logger?.warn?.('newmate/watch-config: ' + e.message));
  }, 'newmate-watch-config');
  /**
   * The comparison schedule: once at start-up, then every interval.
   *
   * Start-up gets a short delay rather than running inside mount: a scan competes with everything
   * else the host is doing while it boots, and the first snapshot is only useful once the state file
   * has been read. The interval is re-read after every pass, so changing it in the settings page
   * takes effect without a restart.
   */
  /**
   * Which workspaces have a DSH turn running right now.
   *
   * This is the evidence the monitor uses to discount agent-caused changes: a file written while a
   * turn was running in that folder is almost certainly the agent's own write. The sampler runs on
   * its own short interval (a turn can be short) and caches the workspace list for a minute so it is
   * not re-reading the registry every five seconds.
   */
  ctx.effect(() => {
    let disposed = false, roots = [], rootsAt = 0;
    const sample = async () => {
      if (disposed) return;
      try {
        const nowMs = Date.now();
        if (!roots.length || nowMs - rootsAt > 60000) { roots = await monitorRoots(); rootsAt = nowMs; }
        if (disposed || !roots.length) return;
        const agents = ctx.get?.('agents');
        const running = (agents?.list?.() || []).filter((agent) => agent?.status === 'running');
        const active = new Set();
        for (const agent of running) {
          const cwd = agent?.session?.header?.cwd;
          if (typeof cwd !== 'string') continue;
          // The MOST SPECIFIC root, not every ancestor: a turn inside …/Code/Newmark Agent must not
          // mark …/Code as agent-active, or the user's own edits in the parent get discounted.
          const match = roots.filter((root) => cwd === root || cwd.startsWith(root + path.sep)).sort((a, b) => b.length - a.length)[0];
          if (match) active.add(match);
        }
        if (active.size) mate.noteDshActivity([...active], nowMs);
      } catch (e) { ctx.logger?.warn?.('newmate/dsh-activity: ' + e.message); }
    };
    const timer = setInterval(sample, 5000); timer.unref?.();
    sample();
    return () => { disposed = true; clearInterval(timer); };
  }, 'newmate-dsh-activity');
  ctx.effect(() => {
    let disposed = false, timer;
    const run = async () => {
      if (disposed) return;
      try {
        const roots = await monitorRoots();
        if (disposed) return;
        const result = mate.sweepWorkspaces(roots);
        if (result?.skipped === 'no_workspace') ctx.logger?.warn?.('newmate/monitor: no workspace root was resolved; nothing is being compared');
      } catch (e) { ctx.logger?.warn?.('newmate/monitor: ' + e.message); }
    };
    const boot = setTimeout(run, 15000); boot.unref?.();
    const schedule = () => {
      const status = mate.watchStatus();
      timer = setTimeout(async () => { await run(); if (!disposed) schedule(); }, Math.max(5, status.intervalMinutes) * 60000);
      timer.unref?.();
    };
    schedule();
    return () => { disposed = true; clearTimeout(boot); clearTimeout(timer); };
  }, 'newmate-workspace-monitor');
  for (const [toolName, action] of [['newmate_task', (a, e) => mate.wake(a.prompt, e)], ['newmate_state', () => { const s = mate.snapshot ? mate.snapshot() : mate.state(); const { watch: _w, ...rest } = s; return { ...rest, agentLoop: mate.loopStatus(), question: mate.pendingQuestion(), watch: mate.watchStatus(s), contextRefresh: mate.refreshStatus(), contextBudget: mate.contextBudgetStatus(s), startupChecks: mate.startupChecks.list() }; }]]) {
    ctx.effect(() => ctx.tools.register({ name: toolName, ...(toolName === 'newmate_state' ? { host: 'independent' } : {}), description: toolName === 'newmate_task' ? NEWMATE_WAKE_TASK_DESCRIPTION : 'Read-only diagnostics for NewMate persistent tasks, companion state and the live agent-loop status of the current or last run. This does not send a message to NewMate.',
      parameters: { type: 'object', properties: toolName === 'newmate_task' ? { prompt: { type: 'string', maxLength: 16000, description: 'Full follow-up or work item to deliver back to the originating DSH conversation. Write it as a self-contained user-role message; the target conversation is chosen by host identity, never by this argument.' } } : {}, required: toolName === 'newmate_task' ? ['prompt'] : [], additionalProperties: false },
      output: { schema: { type: 'object' }, render: (_, v) => [{ type: 'text', text: JSON.stringify(v) }] }, execute: action,
    }), `newmate-tool-${toolName}`);
  }
  /**
   * Sending a file to the user's phone, registered in the SHARED tool registry.
   *
   * Why here and not in a preset: a preset declares which of the registered tools ONE conversation may
   * use; the registry is what every conversation reads. ctx.tools.register is the same call that
   * carries newmate_todo_add / newmate_chat (both visible in any conversation's tool list), so the
   * only thing that decides whether this tool can be called from a conversation is that registration
   * and the preset's own admission - not a private list of the companion.
   *
   * The NewMate run reaches it a second way: component.js admits the name in NEWMATE_RUN_TOOLS, so the
   * companion can call it on a turn the user asked for.
   */
  ctx.effect(() => ctx.tools.register({
    name: 'newmate_wechat_send_file',
    description: "Send one existing file from this machine to the user's WeChat through the NewMate ClawBot channel, optionally preceded by a one-sentence caption (sent as its own message, because one request carries one item). The file must be a regular, non-empty file of at most 20 MiB - a SELF-IMPOSED bound, not a server-declared limit, chosen from the smallest documented WeChat-side attachment cap - and must not be an executable or installer type (.exe .msi .bat .cmd .ps1 .vbs .hta .lnk .reg .jar .apk ...) or live in a credential directory (~/.ssh, ~/.dsh, ~/.Newmark, browser profiles, .env, *.pem, *.key). Requires a connected WeChat session (NewMate settings page -> 发起连接). The answer carries fileName, bytes, the server messageId and whether that id was present at all: an accepted request without an id cannot be confirmed later, so delivery is never claimed. Refusals are distinct codes: file_not_found / not_a_regular_file / file_empty / file_too_large / file_type_rejected / path_forbidden / file_unreadable / wechat_not_connected / wechat_session_paused / receiver_unavailable / upload_url_* / cdn_upload_* / send_* . A relative path resolves against the calling conversation\\'s working directory; the answer always echoes the absolute path actually used, and receiver defaults to the bound WeChat peer.",
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1024, description: 'Absolute path, or a path relative to the calling conversation\'s working directory.' },
        caption: { type: 'string', maxLength: 500, description: 'Optional one-sentence note, sent as a separate text message before the file.' },
        receiver: { type: 'string', maxLength: 200, description: 'Optional WeChat recipient id; defaults to the peer bound to this channel (newest inbound, else the user who scanned the QR).' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute(args, execution) {
      const sender = communicationFamily.snapshot({ cwd: execution?.agent?.session?.header?.cwd }).definitions[CLAWBOT_FILE];
      return sender ? sender.execute(args, { signal: execution?.signal }) : { ok: false, code: 'communication_disabled', error: '通信工具族已停用此发送工具。' };
    },
  }), 'newmate-wechat-send-file');
  ctx.effect(() => ctx.tools.register({
    name: 'newmate_attachment_read',
    description: "Read a file the USER handed to NewMate - one uploaded on the NewMate page or received over the WeChat ClawBot channel - by the absolute path that the turn prompt quotes. Its authority is deliberately narrow: only files inside NewMate's own upload store can be read, so a path anywhere else on this machine is refused with file_not_in_upload_store even when it exists. Text only: a binary, an image, a PDF or an Office file answers file_not_text with its kind and size, because this bundle does not parse documents and will not pretend to. Bounds: at most 2000 lines per call (500 by default) and 2 MiB of bytes, and the answer reports more/truncatedBy so a short answer is known to be short. Refusals: path_required / file_not_found / file_unreadable / file_not_in_upload_store / not_a_regular_file / file_not_text.",
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', minLength: 1, maxLength: 1024, description: 'Absolute path of an attachment, exactly as the turn prompt quoted it.' },
        offset: { type: 'integer', minimum: 1, description: 'First line to return, 1-based. Default 1.' },
        limit: { type: 'integer', minimum: 1, maximum: 2000, description: 'How many lines to return. Default 500, at most 2000.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (_, value) => [{ type: 'text', text: JSON.stringify(value) }] },
    execute: (args) => mate.readAttachment({ path: args.path, offset: args.offset, limit: args.limit }),
  }), 'newmate-attachment-read');
  ctx.effect(() => ctx.webServer.tapIndex(html => html.replace('</head>', `<script>window.${SNAPSHOT_GLOBAL}=${embedJson({ ok: true })};</script></head>`)), 'newmate-presence');
  /**
   * The one route that carries BYTES.
   *
   * It is separate from POST /newmark-newmate because that is a JSON control channel with a
   * 64000-byte cap: base64 in JSON would inflate a 20 MiB file by a third and push it through a
   * parser it does not belong in. Here the body IS the file, the name travels in a header, and the
   * bound is enforced WHILE STREAMING, so an oversized upload is refused instead of buffered.
   *
   * The page then announces the returned attachment to the ordinary 'chat' action, which keeps
   * exactly one inbound kernel: a file never enters NewMate by a second path, and the same
   * announcement works for a file the WeChat channel saved for itself.
   */
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/newmark-newmate/upload', handler: async (req, res) => {
    const finish = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method !== 'POST') return finish(405, { ok: false, error: 'method_not_allowed' });
      if (req.headers['x-newmark-newmate'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') throw Error(tr('请求来源无效', 'Invalid request origin'));
      const header = req.headers['x-newmate-filename'];
      const rawName = Array.isArray(header) ? header[0] : header;
      let name = '';
      try { name = decodeURIComponent(String(rawName || '')); } catch { name = String(rawName || ''); }
      const chunks = [];
      let bytes = 0;
      let over = false;
      for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buffer.length;
        if (bytes > UPLOAD_MAX_BYTES) { over = true; break; }
        chunks.push(buffer);
      }
      if (over) {
        // Stop pulling: the rest of an oversized body is not worth reading, and the caller is told
        // why in a code it can act on.
        try { req.destroy(); } catch { /* the connection is already the caller's problem */ }
        return finish(413, { ok: false, code: 'file_too_large', error: tr('文件超过 ' + UPLOAD_MAX_BYTES + ' 字节（本机自设上限，不是微信协议声明的上限）', 'File exceeds ' + UPLOAD_MAX_BYTES + ' bytes (local self-imposed limit)'), limitBytes: UPLOAD_MAX_BYTES });
      }
      if (!bytes) return finish(400, { ok: false, code: 'file_empty', error: tr('请求体为空：没有可保存的字节。', 'Empty request body: no bytes to save.') });
      const saved = mate.saveAttachment({ bytes: Buffer.concat(chunks), name, source: 'page' });
      if (!saved.ok) return finish(400, saved);
      finish(200, { ok: true, attachment: saved.entry });
    } catch (error) { finish(400, { ok: false, error: error.message }); }
  } }), 'newmate-upload');
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/newmark-newmate/events',handler:async(req,res)=>{res.writeHead(req.method==='GET'?200:405,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(req.method==='GET'?{ok:true,...companionPetEvents(),sharedDraft:snapshotSharedDraft(),globalVoice:snapshotGlobalVoice()}:{ok:false,error:'read_only'}));}}),'newmate-pet-events');
  ctx.effect(()=>ctx.webServer.register({kind:'exact',path:'/newmark-newmate/avatar.png',handler:async(req,res)=>{if(req.method!=='GET'){res.writeHead(405);res.end();return;}res.writeHead(200,{'content-type':'image/png','cache-control':'public, max-age=3600'});res.end(fs.readFileSync(new URL('../computeruse/assets/desktop-pet.png',import.meta.url)));}}),'newmate-avatar');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/newmark-newmate/loop', handler: async (req, res) => { if (req.method !== 'GET') { res.writeHead(405); res.end(); return; } res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify({ ok: true, agentLoop: mate.loopStatus(), question: mate.pendingQuestion() })); } }), 'newmate-loop-route');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/newmark-newmate/stt/status', handler: async (req, res) => {
    const finish = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'GET') return finish(405, { ok: false, error: 'method_not_allowed' });
    finish(200, sttBridge.status());
  } }), 'newmate-stt-status');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/newmark-newmate/stt/prepare', handler: async (req, res) => {
    const finish = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    try {
      if (req.method !== 'POST') return finish(405, { ok: false, error: 'method_not_allowed' });
      if (req.headers['x-newmark-newmate'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') throw Error(tr('请求来源无效', 'Invalid request origin'));
      const chunks = []; let bytes = 0;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buf.length;
        if (bytes > 8192) throw Error(tr('请求过大', 'Request payload too large'));
        chunks.push(buf);
      }
      const input = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const result = sttBridge.prepare(input);
      finish(result.ok ? 200 : 400, result);
    } catch (error) { finish(400, { ok: false, error: error.message }); }
  } }), 'newmate-stt-prepare');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/newmark-newmate/stt/transcribe', handler: async (req, res) => {
    const finish = (status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    const ac = new AbortController();
    req.once('close', () => { if (!req.complete) ac.abort(); });
    try {
      if (req.method !== 'POST') return finish(405, { ok: false, error: 'method_not_allowed' });
      if (req.headers['x-newmark-newmate'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') throw Error(tr('请求来源无效', 'Invalid request origin'));
      const contentType = String(req.headers['content-type'] || '').toLowerCase();
      const maxWireBytes = contentType.includes('application/json') ? Math.ceil(STT_MAX_AUDIO_BYTES / 3) * 4 + 4096 : STT_MAX_AUDIO_BYTES;
      const chunks = []; let bytes = 0; let over = false;
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytes += buf.length;
        if (bytes > maxWireBytes) { over = true; break; }
        chunks.push(buf);
      }
      if (over) {
        try { req.destroy(); } catch {}
        return finish(413, { ok: false, code: 'audio_too_large', error: tr('录音超过大小限制', 'Recording exceeds size limit') });
      }
      if (!bytes) return finish(400, { ok: false, code: 'invalid_audio', error: tr('录音为空', 'Empty audio recording') });
      const raw = Buffer.concat(chunks);
      let result;
      if (contentType.includes('application/json')) {
        const parsed = JSON.parse(raw.toString('utf8'));
        result = await sttBridge.transcribe(parsed, ac.signal);
      } else {
        const providerId = typeof req.headers['x-newmate-stt-provider'] === 'string' ? req.headers['x-newmate-stt-provider'] : undefined;
        const language = typeof req.headers['x-newmate-stt-language'] === 'string' ? req.headers['x-newmate-stt-language'] : undefined;
        result = await sttBridge.transcribe({ audio: raw, providerId, language }, ac.signal);
      }
      finish(result.ok ? 200 : 400, result);
    } catch (error) {
      if (ac.signal.aborted) return;
      finish(400, { ok: false, code: error?.code || 'transcription_failed', error: String(error?.message || error) });
    }
  } }), 'newmate-stt-transcribe');
  ctx.effect(() => ctx.webServer.register({ kind: 'exact', path: '/newmark-newmate', handler: async (req, res) => {
    let status = 200, body;
    try {
      if (req.method === 'GET') {
        const s = mate.snapshot ? mate.snapshot() : mate.state();
        const { watch: _w, messages, ...rest } = s;
        const renderedMessages = messages.map(message => {
          const reply = message.role === 'assistant' ? readFencedReply(message.text) : null;
          return typeof reply?.text === 'string' ? { ...message, text: reply.text } : message;
        });
        const activeLocale = getLocale();
        body = { ok: true, locale: activeLocale, ...rest, messages: renderedMessages, pet: companionPetEvents(), sharedDraft: snapshotSharedDraft(), globalVoice: snapshotGlobalVoice(), initiativeStatus: mate.initiativeStatus(s), interaction: mate.interaction(), agentLoop: mate.loopStatus(), question: mate.pendingQuestion(), compactionProbe: compactionProbe(), watch: mate.watchStatus(s), wechat: wechat.status(), contextRefresh: mate.refreshStatus(), contextBudget: mate.contextBudgetStatus(s), startupChecks: mate.startupChecks.list(), companionHints: mate.companionHints(activeLocale), messageSources: mate.messageSources.catalog(), selfActivation: mate.selfActivationStatus(s) };
      }
      else if (req.method === 'POST') {
        if (req.headers['x-newmark-newmate'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') throw Error(tr('请求来源无效', 'Invalid request origin'));
        const chunks=[];let bytes=0;for await(const chunk of req){const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);bytes+=buffer.length;if(bytes>64000)throw Error(tr('请求过大', 'Request payload too large'));chunks.push(buffer);}const raw=Buffer.concat(chunks).toString('utf8');
        const input = JSON.parse(raw);
        switch(input.action){
          case 'todo-add':body=mate.todoAdd({activateAt:input.activateAt,content:input.content,mode:input.mode,repeat:input.repeat},undefined,'user');break;
          case 'todo-list':body=mate.todoList();break;
          case 'todo-cancel':body=mate.todoCancel(input.id);break;
          case 'theme':body=updateDesktopPetTheme(input.dark);break;
          case 'locale':{const next=core?.setLocale?.(input.locale)||getLocale();try{updateDesktopPetLocale(next);}catch{}body={ok:true,locale:next};break;}
          case 'file-target':body={ok:true,path:referencedFile(mate.state().messages,input.id,input.path)};break;
          case 'file-content':body=readReferencedFile(mate.state().messages,input.id,input.path);break;
          case 'reveal-file':body=await revealReferencedFile({messages:mate.state().messages,id:input.id,target:input.path,controller:ctx.get?.('sessionController'),signal:new AbortController().signal});break;
          case 'claim-notification':body=claimDesktopPetNotice(input.id);break;
          case 'retry':body=mate.retry(input.id);break;
          case 'interrupt':body=mate.interrupt(input.id);break;
          case 'chat':body=mate.chat(input.text,undefined,input.threadId,input.attachments);setGlobalDraft('', 'clear');break;
          case 'draft':body={ok:true,sharedDraft:setGlobalDraft(input.text, typeof input.source==='string'&&input.source?input.source:'page')};break;
          case 'voice':{
            const wantsActive = input.toggle === true ? !globalInput.voiceActive : (typeof input.active === 'boolean' ? input.active : undefined);
            body = setGlobalVoice({
              active: wantsActive,
              source: typeof input.source === 'string' ? input.source : '',
              sessionId: typeof input.sessionId === 'string' ? input.sessionId : '',
              phase: typeof input.phase === 'string' ? input.phase : '',
              error: typeof input.error === 'string' ? input.error : '',
            });
            if (!body.ok) status = 400;
            break;
          }
          case 'wechat-connect':body=await wechat.connect();break;
          case 'wechat-logout':wechat.logout();body=wechat.status();break;
          case 'answer-question':body=mate.answerQuestion(input);break;
          case 'settings':body=await mate.configure(input.settings);break;
          case 'refresh-context':body=await mate.refreshContext({reason:'manual_refresh',source:'user'});break;
          case 'read':body=mate.markRead(input.id,input.focused===true,input.client,input.sequence);break;
          case 'attention':body=mate.attention(input.id,input.editing,input.client,input.sequence);break;
          case 'presence':body=mate.presence(input.focused===true,input.client,input.sequence);break;
          default:throw Error(tr('未知操作', 'Unknown action'));
        }
      } else { status = 405; body = { ok: false, error: 'method_not_allowed' }; }
    } catch (e) { mate.failure('newmate/chat',e); status = 400; body = { ok: false, error: e.message }; }
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body));
  } }), 'newmate-chat');
}
