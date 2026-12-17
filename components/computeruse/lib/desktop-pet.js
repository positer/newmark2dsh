/** Virtual-mode UI. The lease owns this process; native capture is read-only. */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRoot } from '../../../lib/root.js';
import { pickLocaleText, resolveLocale } from '../../../lib/locale.js';
import { bubbleSummary } from '../../newmate/lib/presentation.js';
import { menuThemePath } from './desktop-menu-theme.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(os.tmpdir(), 'newmark2dsh-computer-use', 'pet');
let record = null;
let generation = 0;
let starting = null;
let lastError = '';
let lastModeSyncError = '';
const users = new Map();
let shellExe = '';
let readerUntil = 0;
let bubbleDark = true;
let petLocale = 'zh';
let cuMode='virtual',spacePreview={};
export const DESKTOP_PET_EXPRESSIONS = Object.freeze(['neutral', 'thinking', 'idea', 'happy', 'confused', 'working', 'listening']);
let expressionSeq = 0;
let petExpression = { name: 'neutral', id: '', setAt: 0, expiresAt: 0 };
let petVoice = { active: false, phase: 'idle', rev: 0, sessionId: '', source: '' };
let petDraft = { text: '', rev: 0, source: '' };
export function currentDesktopPetExpression() { return { ...petExpression }; }
export function updateDesktopPetVoice(next = {}) {
  const rev = Number.isFinite(next.rev) ? Number(next.rev) : petVoice.rev;
  const active = next.active === true;
  const phase = typeof next.phase === 'string' && next.phase ? next.phase : (active ? 'recording' : 'idle');
  const sessionId = typeof next.sessionId === 'string' ? next.sessionId : '';
  const source = typeof next.source === 'string' ? next.source : '';
  if (petVoice.active === active && petVoice.phase === phase && petVoice.rev === rev && petVoice.sessionId === sessionId && petVoice.source === source) {
    return { ok: true, voice: { ...petVoice } };
  }
  petVoice = { active, phase, rev, sessionId, source };
  syncMode();
  return { ok: true, voice: { ...petVoice } };
}
export function updateDesktopPetDraft(next = {}) {
  const rev = Number.isFinite(next.rev) ? Number(next.rev) : petDraft.rev;
  const text = typeof next.text === 'string' ? next.text.slice(0, 16000) : '';
  const source = typeof next.source === 'string' ? next.source : '';
  if (petDraft.text === text && petDraft.rev === rev && petDraft.source === source) {
    return { ok: true, draft: { ...petDraft } };
  }
  petDraft = { text, rev, source };
  syncMode();
  return { ok: true, draft: { ...petDraft } };
}
export function updateDesktopPetExpression(name = 'neutral', { durationMs = 0, id } = {}) {
  const next = String(name || 'neutral');
  if (!DESKTOP_PET_EXPRESSIONS.includes(next)) throw Error(pickLocaleText(petLocale, '无效桌宠表情: ' + next, 'Invalid desktop pet expression: ' + next));
  const nowMs = Date.now();
  const ttl = Number.isFinite(durationMs) && durationMs > 0 ? Math.floor(durationMs) : 0;
  petExpression = {
    name: next,
    id: typeof id === 'string' && id ? id : `${next}-${nowMs.toString(36)}-${++expressionSeq}`,
    setAt: nowMs,
    expiresAt: ttl > 0 ? nowMs + ttl : 0,
  };
  syncMode();
  return { ok: true, expression: { ...petExpression } };
}
export function updateDesktopPetCU({mouseMode='virtual',preview}={}){cuMode=mouseMode;if(preview)spacePreview=preview;syncMode();return{ok:true};}
export function updateDesktopPetTheme(dark){if(typeof dark!=='boolean')throw Error(pickLocaleText(petLocale, '主题无效', 'Invalid theme'));if(bubbleDark!==dark){bubbleDark=dark;syncMode();}return{ok:true,dark};}
export function updateDesktopPetLocale(locale){const next=resolveLocale(locale);if(petLocale!==next){petLocale=next;syncMode();}return{ok:true,locale:petLocale};}
let openChat = {id:''};
const notices = [];
export const petPresentation = ({companion=false,cu=false}={}) => ({visible:companion||cu,companion,cu,outline:cu});
function mode() {return {...petPresentation({companion:users.has('companion'),cu:users.has('cu')}),dshExe:shellExe,readerUntil,bubbleDark,locale:petLocale,cuMode,spacePreview,expression:petExpression,voice:petVoice,draft:petDraft};}
/**
 * Publish mode.json without losing an input receipt to a transient Windows sharing violation.
 * The pet reads this file while Node writes it; replacing through a private temp file keeps
 * readers from seeing a partial JSON document, and a short bounded retry rides out an active
 * read (EBUSY/EACCES/EPERM). This is telemetry for the indicator only, never input delivery:
 * a persistent failure is retained for diagnostics and must not throw out of a CU action.
 */
export function writeDesktopPetMode(file, value) {
  const data = JSON.stringify(value);
  const temporary = file + '.tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex');
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      fs.writeFileSync(temporary, data);
      fs.renameSync(temporary, file);
      lastModeSyncError = '';
      return true;
    } catch (error) {
      try { fs.unlinkSync(temporary); } catch {}
      if (!['EBUSY', 'EPERM', 'EACCES', 'ENOENT'].includes(error?.code)) {
        lastModeSyncError = String(error?.code || error?.message || error);
        return false;
      }
    }
    Atomics.wait(pause, 0, 0, 10);
  }
  // Bounded compatibility fallback for a reader that never releases the target.
  try { fs.writeFileSync(file, data); lastModeSyncError = ''; return true; }
  catch (error) { lastModeSyncError = String(error?.code || error?.message || error); return false; }
}
function syncMode() { if (record) writeDesktopPetMode(path.join(record.directory, 'mode.json'), mode()); }
export function updateDesktopPetFocus(until) {readerUntil=Number.isFinite(until)?until:0;syncMode();}
export function writeDesktopPetVoiceResult(value) {
  if (!record) return false;
  return writeDesktopPetMode(path.join(record.directory, 'pet-voice-res.json'), value);
}
export function companionPetEvents() {
  if(record)try {const value=JSON.parse(fs.readFileSync(path.join(record.directory,'open-chat.json'),'utf8'));if(value.id)openChat=value;}catch{}
  let command=null;if(record)try{command=JSON.parse(fs.readFileSync(path.join(record.directory,'companion-command.json'),'utf8'));}catch{}
  let inputs=[];if(record)try{const parsed=JSON.parse(fs.readFileSync(path.join(record.directory,'pet-inputs.json'),'utf8'));if(Array.isArray(parsed))inputs=parsed;}catch{}
  let voiceRequest=null;if(record)try{const parsed=JSON.parse(fs.readFileSync(path.join(record.directory,'pet-voice-req.json'),'utf8'));if(parsed&&typeof parsed.id==='string')voiceRequest=parsed;}catch{}
  let voiceState=null;if(record)try{const parsed=JSON.parse(fs.readFileSync(path.join(record.directory,'pet-voice-state.json'),'utf8'));if(parsed&&typeof parsed.eventId==='string')voiceState=parsed;}catch{}
  let petDraftEvent=null;if(record)try{const parsed=JSON.parse(fs.readFileSync(path.join(record.directory,'pet-draft.json'),'utf8'));if(parsed&&typeof parsed.id==='string')petDraftEvent=parsed;}catch{}
  return{openChat,command,inputs,voiceRequest,voiceState,petDraft:petDraftEvent,sessionDir:record?record.directory:'',notifications:[],...desktopPetState(),users:[...users.keys()]};
}
// Kept for old clients; NewMate has no OS notification outbox.
export function claimDesktopPetNotice(){return{ok:true,notice:null};}
export function notifyDesktopPet(message) {
  if(!record||!users.has('companion'))throw Error(pickLocaleText(petLocale, '陪伴桌宠未运行', 'Companion desktop pet is not running'));
  if(notices.some(n=>n.id===message.id))return{ok:true,duplicate:true};
  notices.push({id:message.id,threadId:message.threadId,title:'NewMate',text:bubbleSummary(message.text,message.summary),bubble:bubbleSummary(message.text,message.summary),system:false,silent:message.autonomous===true});while(notices.length>50)notices.shift();
  fs.writeFileSync(path.join(record.directory,'notifications.json'),JSON.stringify(notices));
  return{ok:true,queued:true};
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function run(file, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Desktop pet compilation timed out')); }, 30000);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('exit', (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(output || `Compiler exited ${code}`)); });
  });
}

/** Cache by source hash, so updates cannot launch a stale native executable. */
export async function compileDesktopPet() {
  if(process.platform==='darwin'){
    const source=path.join(here,'desktop-pet-darwin.swift'),hash=crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex').slice(0,20),directory=path.join(root,'bin',hash),executable=path.join(directory,'newmark-desktop-pet');fs.mkdirSync(directory,{recursive:true,mode:0o700});
    if(!fs.existsSync(executable)){const candidate=executable+'.'+process.pid+'.tmp';try{await run('/usr/bin/xcrun',['swiftc','-parse-as-library',source,'-o',candidate,'-framework','AppKit','-framework','CoreGraphics','-framework','AVFoundation']);fs.chmodSync(candidate,0o700);fs.renameSync(candidate,executable);}finally{fs.rmSync(candidate,{force:true});}}return executable;
  }
  const source = path.join(here, 'desktop-pet.cs');
  const menuSource = path.join(here, 'desktop-menu.cs');
  const vendor = path.resolve(here, '../vendor/webview2');
  const dlls = ['Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2Loader.dll'];
  const digest = crypto.createHash('sha256').update(fs.readFileSync(source)).update(fs.readFileSync(menuSource));
  for(const name of dlls) digest.update(fs.readFileSync(path.join(vendor,name)));
  const hash = digest.digest('hex').slice(0, 20);
  const directory = path.join(root, 'bin', hash);
  const executable = path.join(directory, 'newmark-desktop-pet.exe');
  fs.mkdirSync(directory, { recursive: true });
  for(const name of dlls) if(!fs.existsSync(path.join(directory,name))) fs.copyFileSync(path.join(vendor,name),path.join(directory,name));
  if (!fs.existsSync(executable)) {
    const compiler = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const candidate = path.join(directory, `pet-${process.pid}-${crypto.randomBytes(4).toString('hex')}.exe`);
    try {
      await run(compiler, ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/r:System.Drawing.dll', '/r:System.Windows.Forms.dll', '/r:System.Web.Extensions.dll', ...dlls.slice(0,2).map(name=>`/r:${path.join(directory,name)}`), `/out:${candidate}`, source, menuSource]);
      try { fs.renameSync(candidate, executable); } catch (error) { if (!fs.existsSync(executable)) throw error; }
    } finally { fs.rmSync(candidate, { force: true }); }
  }
  return executable;
}

export function desktopPetState() {
  let window = null;
  if (record) {
    try { window = JSON.parse(fs.readFileSync(path.join(record.directory, 'status.json'), 'utf8'));record.lastWindow=window; }
    catch { if(record.lastWindow&&Date.now()-Date.parse(record.lastWindow.utc)<1000)window=record.lastWindow; }
  }
  const alive = !!record && record.child.exitCode === null && record.child.signalCode === null;
  return { kind: 'virtual-desktop-pet', running: alive && !!window, starting: !!starting, pid: alive ? record.child.pid : null, window,statusAgeMs:window?Math.max(0,Date.now()-Date.parse(window.utc)):null, error: lastError || null, mode_sync_error: lastModeSyncError || null };
}

export function desktopPetContract() {
  return {
    kind: 'virtual-desktop-pet', name: 'NewMate', platform: 'win32', click_through: 'transparent-pixels-only',
    bounds_source: 'pet-monitor', draggable: true, topmost: true,
    motion: { pet: 'damped-spring-squash-stretch', entrance: true, click: true, exit: true, viewer: 'reversible-smooth-proportional-zoom' },
    expressions: [...DESKTOP_PET_EXPRESSIONS],
    size_menu: { trigger: 'plugin-settings', min:0.3, max:3, continuous:true, default:1, base_size_ratio:0.75, scope: 'shared-user-root', persistent: true, initial_size: 'last-selected-multiplier', renderer:'WebView2', appearance:'DSH Menu DOM and live ordered CSS', plugin_css_overrides:true, fallback:'native menu when DSH theme is unavailable' },
    outline: { source: 'image-alpha-silhouette', colors: ['#000000', '#ffffff', '#000000', '#ffffff'], cycle_ms: 3000, hidden_while_any_viewer_expanded: true },
    viewer: { read_only: true, input_forwarding: false, full_screen: 'monitor-containing-pet', close: ['pet-click', 'Escape'], capture: 'isolated-process/EnumDesktopWindows/PrintWindow', stale_frame_timeout_ms: 3000 },
    implicit_stop_paths: ['owner-process-exit'],
    companion: { shared_with_cu:true, outline:false, open_chat:'double-click', right_click:'capsule-input', quick_input:{ trigger:'right-click', buttons:1, voice:true, global_voice:true, synced_draft:true, submit:'Enter', newline:'Shift+Enter', dismiss:['click-outside','Escape','submit'] }, notifications:'desktop-bubble-only', tray:false },
  };
}

export async function prepareDesktopPetTransfer(direction) {
  // takeover_start returns while the indicator is being created. An immediate
  // pull/push must wait for that same startup, not race its first position file.
  if(starting)await starting.promise;
  if(!record)throw new Error('Virtual takeover must start NewMate before transferring a window');
  const current=record;
  let state=desktopPetState();
  for(let i=0;i<20&&!state.window&&record===current;i++){await sleep(25);state=desktopPetState();}
  if(record!==current)throw new Error('Virtual takeover ended before transfer animation');
  if(!state.window)throw new Error('NewMate has not published its position');
  fs.writeFileSync(path.join(record.directory,'transfer-motion'),direction==='in'?'in':'out');
  const b=state.window.bounds,p=state.window.paint_bounds;
  return {x:b.x+p.x+p.width/2,y:b.y+p.y+p.height/2,petHandle:state.window.hwnd};
}

export async function stopDesktopPet(reason = 'lease_released', usage = 'cu') {
  const previous = record;
  const released=releaseDesktopPet(reason,usage);
  if(released.retained)return released;
  if (previous) for (let i = 0; i < 30 && previous.child.exitCode === null && previous.child.signalCode === null; i++) await sleep(100);
  return { ok: !previous || previous.child.exitCode !== null || previous.child.signalCode !== null };
}

export function releaseDesktopPet(reason = 'lease_released', usage = 'cu') {
  users.delete(usage);
  if(reason==='process_exit'){users.clear();}
  if(users.size&&reason!=='mode_changed'&&reason!=='startup_failed'){syncMode();return{ok:true,retained:true,users:[...users.keys()]};}
  generation++;
  const previous = record;
  record = null;
  if (previous) {
    // Graceful close disposes capture first. The fallback targets the ChildProcess
    // object we created, never a process found by name or a recycled PID.
    try { fs.writeFileSync(path.join(previous.directory, 'stop'), reason); } catch { previous.child.kill(); }
    const timer = setTimeout(() => { if (previous.child.exitCode === null) previous.child.kill(); }, 1500);
    timer.unref();
    previous.child.once('exit', () => clearTimeout(timer));
  }
  return { ok: true, stopping: !!previous, reason };
}

export async function startDesktopPet({ ownerPid = process.pid, desktop, userRoot, usage = 'cu', dshExe = '' } = {}) {
  desktop ??= usage==='companion'&&users.has('cu') ? record?.desktop||starting?.desktop||'Default':'Default';
  if (!['win32','darwin'].includes(process.platform)) return { ok: false, error: 'unsupported_platform' };
  if(dshExe)shellExe=dshExe;
  users.set(usage,true);syncMode();
  if (record && record.desktop === desktop && desktopPetState().running) return { ok: true, already_running: true, ...desktopPetState() };
  if (starting && starting.desktop === desktop) return starting.promise;
  // A single native window belongs jointly to CU and the companion. Replacing
  // its physical mode must not discard either owner's reservation.
  generation++;const previous=record;record=null;
  if(previous){try{fs.writeFileSync(path.join(previous.directory,'stop'),'mode_changed');}catch{previous.child.kill();}}
  const epoch = generation;
  const pending = { desktop, promise: null };
  starting = pending;
  pending.promise = (async () => {
    let current;
    try {
      lastError = '';
      const executable = await compileDesktopPet();
      if (epoch !== generation) return { ok: true, skipped: true };
      const directory = fs.mkdtempSync(path.join(root, 'session-'));
      // Already presented notices belong to the previous physical helper; a
      // mode replacement must not replay them when the next message arrives.
      notices.length=0;

      const configPath = path.join(directory, 'config.json');
      const settingsPath = path.join(resolveRoot({ root: userRoot }), 'computer-use', 'desktop-pet.json');
      fs.writeFileSync(configPath, JSON.stringify({ ownerPid, desktop, directory, settingsPath, dshExe,
        menuThemePath:menuThemePath(resolveRoot({root:userRoot})),menuShellPath:path.join(here,'desktop-menu.html'),menuCachePath:path.join(root,'webview2-cache'),
        asset: path.resolve(here, '../assets/desktop-pet.png') }));
      fs.writeFileSync(path.join(directory,'mode.json'),JSON.stringify(mode()));
      const child = spawn(executable, [configPath], { windowsHide: true, stdio: 'ignore' });
      current = { child, directory, desktop };
      record = current;
      syncMode();
      child.once('error', (error) => { if (epoch === generation) lastError = error.message; });
      child.once('exit', (code) => {
        if (record === current) {
          record = null;
          if (code) { try { lastError = fs.readFileSync(path.join(directory, 'error.json'), 'utf8'); } catch { lastError = `Pet exited ${code}`; } }
        }
        // These are only files created for this exact session, never user files.
        for (const name of ['config.json', 'status.json', 'status.json.tmp', 'mode.json', 'notifications.json', 'notification-ack.json', 'notification-ack.json.tmp', 'open-chat.json', 'open-chat.json.tmp','companion-command.json','companion-command.json.tmp', 'pet-inputs.json', 'pet-inputs.json.tmp', 'pet-voice-req.json', 'pet-voice-req.json.tmp', 'pet-voice-res.json', 'pet-voice-res.json.tmp', 'pet-voice-state.json', 'pet-voice-state.json.tmp', 'pet-draft.json', 'pet-draft.json.tmp', 'menu.html', 'viewer.html', 'frame.png', 'frame.png.tmp', 'capture.json', 'capture.json.tmp', 'capture-error.json', 'capture-error.json.tmp', 'error.json', 'error.json.tmp', 'stop']) {
          try { fs.unlinkSync(path.join(directory, name)); } catch { }
        }
        try {
          for (const entry of fs.readdirSync(directory)) {
            if (/^pet-voice-.*\.wav$/i.test(entry)) try { fs.unlinkSync(path.join(directory, entry)); } catch { }
          }
        } catch { }
        try { fs.rmdirSync(directory); } catch { }
      });
      for (let i = 0; i < 100; i++) {
        if (epoch !== generation) return { ok: true, skipped: true };
        if (record !== current || child.exitCode !== null) throw new Error(lastError || 'Desktop pet exited during startup');
        if (desktopPetState().running) return { ok: true, ...desktopPetState() };
        await sleep(100);
      }
      throw new Error('Desktop pet did not publish a window within 10 seconds');
    } catch (error) {
      if (epoch === generation) { lastError = error.message; users.delete(usage); releaseDesktopPet('startup_failed',usage); }
      return { ok: false, error: error.message };
    } finally { if (starting === pending) starting = null; }
  })();
  return pending.promise;
}

process.once('exit', () => releaseDesktopPet('process_exit'));
