/**
 * Newmark Core — the **ComputerUse** component.
 *
 * Owns the platform automation backends and the two model-facing tools, and
 * keeps a synchronous mirror of the exclusive descent lease so the injected page
 * snapshot can carry it without an async call during an index render.
 *
 * Everything here is plugin-owned: `lib/win32.js` is the Windows backend and
 * `lib/linux.js` is the Linux backend, both loaded lazily so a platform without
 * one — or a backend that fails to load — degrades to a structured error instead
 * of taking the plugin down. No harness package is imported.
 *
 * The retired on-device perception line has no representation here: this
 * component carries no learned model, no artifact loader, no ABI validator, no
 * inference runtime and no accelerator path. The release gate asserts that the
 * package's source never names that line at all, so the prohibition is checked
 * mechanically instead of being promised in prose.
 */

import { causeChain, createErrorLog, describeError } from '../../lib/errors.js';
import { clicksParameter, afterParameter, executeWithObservation, virtualActions } from './lib/desktop-actions.js';
import { computerUseOwner } from '../../lib/cu-caller.js';
import { CU_SHORTCUTS, shortcutTable } from './lib/shortcuts.js';

/** Newmark's action surface, exactly. */
export const COMPUTER_USE_ACTIONS = [
  'observe', 'app_list', 'app_observe', 'wait_for', 'sequence',
  'takeover_start', 'takeover_stop', 'move', 'click', 'drag', 'sweep', 'scroll',
  'type', 'key', 'wait', 'app_activate', 'app_click', 'app_drag',
  'app_scroll', 'app_type', 'app_key', 'mode_report', 'shortcuts',
  'process_push', 'process_pull',
];

/**
 * The takeover lease has no time limit, so there is no TTL constant.
 *
 * A lease ends when `takeover_stop` releases it, or when the owning process dies. The
 * mirror below reports `expiresAt`, `ttlMs` and `remainingMs` as `null` rather than as a
 * number, because any number there would be read as a real deadline by a caller that
 * trusts it.
 */
export const LEASE_EXPIRY = 'none';

/**
 * The value a tool returns.
 *
 * The backends answer with a JSON string for the same reason a CLI does — it is the
 * transport Newmark's own modules exchange — while a tool's declared output is an
 * object. Parsing here keeps the two honest, and a non-JSON answer becomes a
 * reported result instead of a validation failure.
 */
function asToolResult(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      /* not JSON: fall through and report it as text */
    }
    return { ok: true, text: value };
  }
  return { ok: false, code: 'backend_no_result', error: 'the ComputerUse backend returned no result' };
}

function toolText(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }];
}

/**
 * The declared parameter surface is snake_case; the backends read camelCase.
 *
 * The two families do not meet on their own. `execute` used to spread the tool's arguments
 * straight into `runComputerUse`, so every parameter a backend reads only in its camelCase
 * spelling was silently discarded - `dry_run` most seriously, because a caller that asked
 * for a dry run got a real one and no field saying otherwise.
 *
 * A few names were carried across all along, each by accident rather than by a rule: the
 * backends happen to accept both spellings of `scroll_x`/`scroll_y`, `sparse_wait_ms` and
 * `duration_ms` (`lib/win32.js:3562`, `:3318`, `:3279`), and of `app_target` and
 * `window_handle` (`:2326`, `:1802`). Those work today and are mapped here too, so they no
 * longer depend on a fallback surviving.
 *
 * This table is the whole translation, and it is deliberately explicit rather than
 * generated from a case rule: a generated one would also rewrite `action`, `x`, `y`, `text`,
 * `key`, `button` and `steps`, which are spelled the same in both families, and it would
 * silently "fix" any future parameter whether or not a backend read exists for it. A name
 * belongs here only when a read of that camelCase name exists in a backend.
 *
 * Windows also reads the original include_ui_tree spelling for visual-only capture.
 */
const SNAKE_TO_CAMEL = Object.freeze({
  owner_id: 'ownerId',
  mouse_mode: 'mouseMode',
  background_app: 'backgroundApp',
  app_target: 'appTarget',
  window_handle: 'windowHandle',
  process_id: 'processId',
  transfer_id: 'transferId',
  target_id: 'targetId',
  input_channel: 'inputChannel',
  observation_channel: 'observationChannel',
  activate_for_observation: 'activateForObservation',
  cross_check: 'crossCheck',
  scroll_x: 'scrollX',
  scroll_y: 'scrollY',
  duration_ms: 'durationMs',
  timeout_ms: 'timeoutMs',
  sparse_wait_ms: 'sparseWaitMs',
  capture_max_width: 'captureMaxWidth',
  capture_max_height: 'captureMaxHeight',
  max_chars: 'maxChars',
  dry_run: 'dryRun',
  start_x: 'startX',
  start_y: 'startY',
  end_x: 'endX',
  end_y: 'endY',
  inject_steps: 'injectSteps',
  restore_cursor: 'restoreCursor',
});

/**
 * The declared tool arguments under the backends' own option names.
 *
 * A camelCase key from the caller has no snake_case sibling to collide with, so it is left
 * as it stands: a direct `runComputerUse` dispatch and a tool call then land on the same
 * option. When a caller sends both spellings of one parameter the declared spelling wins,
 * because that is the contract the schema publishes.
 */
function backendOptions(args) {
  const source = args && typeof args === 'object' ? args : {};
  const translated = { ...source };
  for (const [snake, camel] of Object.entries(SNAKE_TO_CAMEL)) {
    if (source[snake] === undefined) continue;
    translated[camel] = source[snake];
    delete translated[snake];
  }
  return translated;
}

export function createComputerUse({ captionDir, root, logger, leaseTtlMs, virtualDesktopOnly: defaultVirtualOnly = false,
  isOfficialActive = () => false } = {}) {
  /**
   * The bundle's failure log, from the shared root rule.
   *
   * A backend that will not load, a lane that will not start, a tool that answers an error:
   * each is a failure behaviour and each is written to `<root>/errors.jsonl` AND printed.
   * `root` is the one the core row resolves (`lib/root.js`), so a redirected
   * `NEWMARK_USER_ROOT` moves this log with the store rather than leaving it behind.
   */
  const failures = createErrorLog({ root, logger });

  /**
   * The frozen Loader row (`index.js`) still declares a `leaseTtlMs` setting and passes it
   * here. There is no TTL any more, so it is deliberately inert - but it is reported as
   * `ignored_lease_ttl_ms` rather than swallowed, so a caller that sets it can see it had
   * no effect instead of believing it shortened or lengthened the lease.
   */
  const ignoredLeaseTtlMs = Number.isFinite(leaseTtlMs) && leaseTtlMs > 0 ? Math.floor(leaseTtlMs) : null;
  // Real and virtual can be held concurrently. Keep the legacy single-slot view for clients.
  const slots = new Map();

  /**
   * Read the mirror without mutating it.
   *
   * A held lease stays held: the mirror has no clock, matching the backend, which no longer
   * expires a lease on a timer. The three duration fields are `null` - "no expiry" - and
   * `expiry` says so in words.
   */
  function leaseView() {
    const lease = slots.get('real') || slots.get('virtual');
    const held = Boolean(lease?.ownerId);
    return {
      held,
      slots: Object.fromEntries([...slots].map(([mode, slot]) => [mode, { ...slot }])),
      ownerId: held ? lease.ownerId : '',
      mouseMode: held ? lease.mouseMode : 'real',
      acquiredAt: held ? lease.acquiredAt : 0,
      expiry: LEASE_EXPIRY,
      expiresAt: null,
      ttlMs: null,
      remainingMs: null,
      releasedBy: 'takeover_stop',
      ignored_lease_ttl_ms: ignoredLeaseTtlMs,
    };
  }

  /**
   * Load the platform backend lazily and cache the outcome. A missing backend is
   * a reported capability gap, never a crash.
   */
  let backendPromise = null;

  /**
   * Why no backend is available, as a code and a message.
   *
   * Two different failures used to share one answer: a platform this plugin has no
   * backend for, and a backend that exists but could not be loaded. The second is a
   * defect with a cause worth carrying, so it is reported as its own code and the
   * underlying message is never swallowed.
   */
  let backendFailure = null;

  function loadBackend() {
    backendPromise ??= (async () => {
      const wanted = process.platform === 'win32' ? './lib/win32.js' : process.platform === 'linux' ? './lib/linux.js' : process.platform === 'darwin' ? './lib/darwin.js' : '';
      if (!wanted) {
        backendFailure = {
          code: 'unsupported_platform',
          error: `Computer Use has no backend for ${process.platform}. Windows, Linux and the macOS native prototype are supported.`,
        };
        failures.record({
          where: 'computeruse/backend',
          code: backendFailure.code,
          message: backendFailure.error,
          fields: { platform: process.platform },
        });
        return null;
      }
      try {
        return await import(wanted);
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        backendFailure = {
          code: 'backend_unavailable',
          error: `Computer Use could not load its ${process.platform} backend (${wanted}): ${detail}`,
        };
        logger?.warn?.(`newmark-core/computeruse: ${backendFailure.error}`);
        /* THE CAUSE, RECORDED ONCE. Every tool call after this answers the cached
         * `UNAVAILABLE(action)`, and that per-call answer is deliberately NOT recorded again:
         * one backend that will not load is one failure, and a line per call would turn a
         * broken install into a file nobody can read to the end of. The `detail` is what makes
         * this line worth having — the module path and the loader's own message. */
        failures.record({
          where: 'computeruse/backend',
          code: backendFailure.code,
          message: backendFailure.error,
          detail: causeChain(error),
          fields: { platform: process.platform, module: wanted },
        });
        return null;
      }
    })();
    return backendPromise;
  }

  /**
   * A result the backend answered with, recorded when it is a failure.
   *
   * The spec names three ComputerUse failures — the lane failing to start, a backend error, and
   * the tool returning an error — and this is the third. `ok:false` is the whole test: the
   * backend's own code is recorded verbatim (`error_code` in the shipped backends, `code` in the
   * tool layer's own `backend_no_result`), and so is its own sentence. A refusal the backend
   * chose to phrase as a failure is still an action that did not happen, and recording it with
   * the code that names it is the opposite of disguising it.
   *
   * `detail` is deliberately empty here: there is no cause chain, and inventing one would be
   * this module summarising a failure the backend already names.
   */
  function reportOutcome(action, value) {
    if (!value || typeof value !== 'object' || value.ok !== false) return;
    failures.record({
      where: 'computeruse/backend',
      code: String(value.code || value.error_code || 'backend_error'),
      message: String(value.error || value.output || `the ${action} action reported a failure`),
      fields: { action: String(action) },
    });
  }

  /**
   * Run one backend call: record what it threw, and record what it answered.
   *
   * The shipped backends catch their own failures and answer a structured result, so the throw
   * path is for a backend that misbehaves — which is exactly when a silent failure would be
   * hardest to find. The error is re-thrown so the registry's `isError` result is unchanged.
   */
  async function runBackend(backend, options) {
    let raw;
    try {
      raw = await backend.runComputerUse({ ...options, userRoot: root });
    } catch (error) {
      failures.record({
        where: 'computeruse/backend',
        code: 'backend_threw',
        message: `the Computer Use backend threw on ${String(options?.action || 'observe')}: ${describeError(error)}`,
        detail: causeChain(error),
        fields: { action: String(options?.action || 'observe'), platform: process.platform },
      });
      throw error;
    }
    const value = asToolResult(raw);
    reportOutcome(String(options?.action || 'observe'), value);
    return value;
  }

  /** Keep the lease mirror in step with what the backend actually did. */
  function observeLeaseArgs(args, result) {
    const action = String(args?.action || '');
    const parsed = typeof result === 'string' ? (()=>{try{return JSON.parse(result);}catch{return null;}})() : result;
    if (parsed?.ok !== true) return;
    if (action === 'takeover_start' && parsed.lease) {
      const mode = parsed.lease.mouse_mode;
      slots.set(mode, { ownerId: String(parsed.lease.owner_id || ''), mouseMode: mode, acquiredAt: parsed.lease.acquired_at });
    } else if (action === 'takeover_stop') {
      const mode = parsed.released_mode || args.mouseMode
        || [...slots.values()].find(slot => slot.ownerId === parsed.released_owner)?.mouseMode;
      if (slots.get(mode)?.ownerId === parsed.released_owner) slots.delete(mode);
    }
  }

  const UNAVAILABLE = (action) => ({
    ok: false,
    action,
    code: (backendFailure && backendFailure.code) || 'backend_unavailable',
    error: (backendFailure && backendFailure.error) || `Computer Use has no backend for ${process.platform}.`,
  });

  return {
    name: 'computeruse',
    leaseView,

    /** The two model-facing tools, bundled with this component. */
    tools(virtualDesktopOnly = defaultVirtualOnly) {
      const definitions = [
        {
          name: 'computer_use',
          /**
           * The operating guide, and why it is in the description rather than only in a document.
           *
           * Every rule below was measured on this machine during a real ComputerUse session, and
           * each one cost time to discover. Several are counter-intuitive enough that a caller
           * gets them wrong without being told: the Windows key answers `ok: true` while doing
           * nothing at all, `app_activate` reads like "start" but never launches a process,
           * `observe` is a window capture rather than the screen, and a lease released without
           * its owner id is refused. A parameter list cannot carry any of that, and a model
           * chooses its next action from this text.
           *
           * The full record - each rule, the receipt field that carries it, the source line that
           * implements it and the assertion that holds it - is
           * `docs/03-computer-use-playbook.md` in the Newmark2DSH workspace. This text is kept
           * short on purpose, and `scripts/verify-computeruse-win32.mjs` asserts it against the
           * behaviour measured in the same run, so it cannot quietly drift from the code.
           */
          description: [
            'macOS SPACE + VISUAL + AX: place the target window in the intended Mission Control Space, then takeover_start with desktop:"space", mouse_mode:"virtual" and its fresh window_handle. The lease binds this window; there is no VM or independent input. All agent input waits for physical mouse/keyboard inactivity for at least 100ms, including held keys/buttons; a 5s busy wait returns without delivery. Each input snapshots and restores the original cursor and exact foreground window, on success and failure. New user input takes priority over restoration; inspect context_restore and never automatically replay action_applied:true. app_observe returns available pixels and a bounded AX tree together; AX remains available without Screen Recording. Choose input_channel auto, visual or accessibility. Visual app_click uses window-relative x/y without requiring AX targets. Explicit accessibility uses semantic actions without coordinate fallback. cross_check is optional geometry verification with x/y and a fresh target_id; neither channel requires it. Visual Space input and app_key/app_scroll may briefly activate the exact bound window/Space before restoring context. Input Monitoring and Accessibility are required; no automatic TCC request. Cloud SDK/native pipeline evidence and remaining hardware/Space acceptance are tracked separately.',
            'WINDOW TRANSFER (Windows): process_push presents a selected hidden-desktop window on the real desktop; process_pull presents a selected real-desktop window inside your hidden takeover. Supply window_handle, an unambiguous process_id, or transfer_id from mode_report.desktop_transfers. These preserve the original PID, process state and HWND by interactive presentation mapping; they do not move the native window thread. Both desktop modes are reserved during a transfer; another real takeover blocks it. NewMate animates fly-out/fly-in. Posted-message-compatible Win32 windows are supported; minimized windows must be restored first, and additional dialogs/top-level windows need their own explicit selection. Closing a presentation requests closing its original window. Stopping a virtual takeover restores imported real windows and retains explicitly exported applications until they close. Use the returned presentation window_handle for subsequent actions; never the concealed original handle.',
            'LINUX X11: virtual takeover starts an authenticated private Xvfb with a black, empty desktop. launch explicitly starts an argv-style command (no shell expansion). Input stays on that display. process_push/process_pull preserve PID/start identity/XID through XComposite presentation mapping; supported applications must accept XSendEvent. WSLg real mode refers to Linux X11 application surfaces, not the complete Windows desktop. Native Wayland is not supported by this backend. Real and virtual kernel leases are exclusive per Linux UID across hosts, and DSH session identity is authoritative. Read mode_report for the active display and mapping IDs. Linux UI is a Qt implementation; Windows-specific launch, Job Object, menu-renderer and animation details below do not describe Linux.',
            'Drive this desktop through Newmark ComputerUse. Accepts the full action surface (observe, app_list, app_observe, wait_for, sequence, takeover_start, takeover_stop, move, click, drag, sweep, scroll, type, key, wait, app_activate and the app_* variants). Each mode has one exclusive takeover slot across all DSH hosts for this Windows user. Real and virtual slots may coexist; specify mouse_mode when holding both. Ownership uses the calling DSH session identity.',
            '',
            'OPENING AN APPLICATION. The Windows key does not work on this machine and it fails silently: `key: "win"` and `key: "win+r"` both answer `ok: true` with `focus_changed: true` and nothing happens, because the shell ignores synthetic Windows keys. The receipt says `windows_key_effect: "not-observed"` rather than claiming the key worked. Use the ordinary chord instead: `key: "ctrl+esc"` opens the Start menu, `type: "<the application name>"` lands in the Start menu search box, then `key: "enter"` launches it. `app_activate` NEVER launches a process: it binds a window that already exists and answers `app_target_not_found` when nothing matches, so it cannot start an application - to open one, use `ctrl+esc`.',
            '',
            'SHORTCUT WHITELIST. The user asked for this set to be available to the desktop (and Ctrl+Space for switching input methods). \`action: "shortcuts"\` returns it as JSON; these are the spellings the chord parser accepts:',
            shortcutTable(),
            'Ctrl+Space and Ctrl+Shift switch input methods. A chord outside this list is still delivered when it resolves; the list is the curated set, not a sandbox.',
            '',
            'OPERATING HABITS. Each was measured in a real session; the record and its evidence are in `docs/03-computer-use-playbook.md` (Newmark2DSH).',
            '- Call `takeover_start` before your first input, and `takeover_stop` in a `finally`. Each mode is exclusive to one DSH session; real mode leaves a topmost click-through overlay and virtual mode shows NewMate. Stop from the same session; another session receives `takeover_lease_owned_by_another_owner`. Direct API callers must keep the same `owner_id`.',
            '- `ok: true` does not mean it happened. Read the receipt fields themselves - `focus_changed`, `windows_key_effect`, `capture_scope`, `target_scope` - and where they are inconclusive verify from outside (`app_list`, or a foreground-window read) instead of trusting the return value of the action.',
            '- Captures come back as a file plus `image_mime`. Pass `format: "png"` when the image is meant for your own eyes: on the Windows hidden desktop the agent writes BMP (it has no encoder), and the plugin converts it once so you do not have to. `image_format` reports requested vs served; a failed conversion keeps the BMP and names the reason.',
            '- `observe` captures ONE WINDOW - the foreground window unless you name one - not the desktop: `capture_scope: "window"`, `capture_method: "PrintWindow(hwnd,hdc,2)"`. For the screen itself use `screen_capture` with `target: "desktop"` and check that the payload says `capture_scope: "virtual-screen"` and `target_scope: "screen"` (`capture_method: "BitBlt(screen-dc,virtual-screen)"`).',
            '- Prefer `window_handle` over `app_target`: `app_target` has failed to match a window that exists and that `app_list` had just listed with that title. `window_handle` is exact.',
            '- `foreground_window_unavailable` usually means the Start menu is open: the shell windows are not enumerated, so `app_list` can answer `applications: []` while the desktop is not empty. Confirm from outside rather than concluding there is nothing on screen.',
            '- `scroll` requires `x` and `y`: there is no "scroll whatever has focus", and `scroll` with only `scroll_y` answers `point_required`.',
            '- `type` is delivered as unicode key events (`text_delivery: "unicode-key-events"`), so Chinese and other non-ASCII text works.',
            '- A lone Windows key is refused by the shell, and a Windows chord is refused in virtual mode (`windows_key_requires_real_delivery`: a posted `WM_KEYDOWN` cannot open the Start menu). Use `ctrl+esc`.',
            '- `drag` cannot steer anything that turns on relative mouse motion: it positions the pointer with the absolute cursor call, which produces no raw-input packets, and it stops at the screen edge. For a held, continuous gesture use `sweep` with `direction` (a name such as "up", or screen degrees where 0 = right and 90 = down), `speed` in pixels per second, `duration_ms`, and optionally `button: "left"|"right"` held for the whole gesture. The receipt reports `direction_deg`, `speed_px_per_s`, `dx`, `dy`, `injected_steps` and `cursor_restored`; it does not claim that a particular game consumed the motion, because that is not measurable from this side.',
            '',
            'WORKING ON A HIDDEN DESKTOP. `takeover_start` with `mouse_mode: "virtual"` AND `desktop: "hidden"` arms a resident agent on a desktop of its own; every later `app_list`, `app_observe`, `app_activate`, `app_click`, `app_type`, `app_scroll` and `app_key` from that owner is then relayed to that agent, and nothing on this desktop is touched. DSH supplies the stable session owner automatically, so changing or omitting a model-provided `owner_id` cannot redirect another session. Direct backend callers must reuse their owner id. Other sessions never inherit this route. `launch: "<command line>"` on the same call starts a program on it; read `hidden_desktop.launched[0].held` and `hidden_desktop.unowned_launches` to see whether that program is one the job can end, because a packaged application (Notepad is one on this build) hands off to a process outside the job and is then REPORTED, not silently held. `takeover_stop` ends the agent and reports what the teardown measured: `hidden_desktop.pids_checked` is one record per pid with its own `running` answer, and `all_processes_gone`, `desktop_gone`, `desktop_still_held` and `unaccounted_holder` are what it found - a `true` beside a still-openable desktop means a process it does not know about holds it. `sweep` is REFUSED there by name (`sweep_unsupported_on_hidden_desktop`): relative motion is state of the desktop input queue, and a hidden desktop is never the input desktop, so the system has no pointer to move there and emits no raw-motion stream - measured on this station, a live raw-input probe on that desktop received 0 packets from a 300 px, 16-step injection whose every call reported success. `app_drag` is refused for the same family of reasons. Use the real mouse mode for any pointer gesture. Virtual mode WITHOUT `desktop` is unchanged: posted window messages to a window on this desktop, and `sweep` is refused there by name (`sweep_requires_physical_delivery`) because a posted message carries no relative motion.',
            'CHOOSING WHAT TO LAUNCH. Prefer a traditional Win32 application (a browser, an editor, most developer tools) and avoid a packaged one (MSIX / Microsoft Store) when you have a choice - this is advice, not a refusal, and a packaged target is still started and still drivable. The reason is reclamation, not permission: a packaged application cannot be placed in the agent job, so if the agent exits unexpectedly nothing kills it, the process keeps the desktop alive, and the desktop is then occupied invisibly - the one outcome the job exists to prevent. A packaged target is not silent about this: `hidden_desktop.launched[0]` carries `held: false` and `ownership: "unowned"` with the `assign_error` that refused it, `unowned_launches` / `unheld_desktop_pids` name the process, and the teardown answers `all_processes_gone: false` with that pid in `still_running`. If you do launch one, read those fields and terminate the named pid yourself; `check-cu-hidden-leftovers.mjs` lists what is left on each desktop. Absolute path, not a bare name: `msedge.exe` alone is refused because it is not on PATH, while `C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe` starts and is `held: true`. And a refused launch does not clean up after itself - the desktop and the agent are already up and no lease was taken, so the pids have to be terminated by hand.',
          ].join('\n'),
          parameters: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: COMPUTER_USE_ACTIONS },
              mouse_mode: { type: 'string', enum: ['real', 'virtual'], description: 'Select the real or virtual slot. Required when this session holds both. process_push/process_pull use the virtual slot and reserve both modes during the crossing.' },
              desktop: { type: 'string', enum: ['hidden','space'], description: 'Windows/Linux: hidden with mouse_mode virtual. macOS: space binds an existing window in the user-selected Mission Control desktop; supply window_handle. Shared input is gated by 100ms user idle and user context is restored after each input.' },
              launch: { type: 'string', description: 'Accepted on takeover_start with desktop "hidden" only: a command line to start on that hidden desktop, tracked by the pid and start time its own launch returned. Give an absolute path - a bare name is refused unless it is on PATH. Prefer a traditional Win32 application and avoid a packaged (MSIX / Store) one where you have the choice: a packaged target still starts and is still drivable, but it cannot be placed in the agent job, so an unexpected exit would leave it holding the desktop with nothing to reclaim it. Read `hidden_desktop.launched[0].held` (`true`, with `ownership: "inherited"`, for a target the job holds) and, if it is false, terminate the pid named in `unowned_launches` / `unheld_desktop_pids` yourself.' },
              owner_id: { type: 'string', description: 'Direct API owner label. Inside DSH, the trusted host session identity takes precedence.' },
              x: { type: 'number' },
              y: { type: 'number' },
              start_x: { type: 'number' },
              start_y: { type: 'number' },
              end_x: { type: 'number' },
              end_y: { type: 'number' },
              target_id: { type: 'string', description: 'Fresh observed target. On macOS use accessibility.elements[].target_id with scoped app_click/app_type; valid for 30 seconds and only for the same caller/window. Explicit AX targets never fall back to coordinate input.' },
              input_channel: { type: 'string', enum: ['auto','visual','accessibility'], description: 'macOS: auto retains AX preference without retrying failed AX actions; visual explicitly uses scoped coordinates/CoreGraphics; accessibility uses AX semantic actions only. Pixel and AX observation remain available together. Space visual operations briefly focus the bound window and restore user context.' },
              observation_channel: { type: 'string', enum: ['both','visual','accessibility'], description: 'macOS observation: both (default) collects independently available pixels and AX tree; visual collects pixels only; accessibility collects AX only and works with text-only model contexts. Does not globally disable either capability.' },
              cross_check: { type: 'boolean', description: 'Optional macOS app_click geometry check: provide fresh target_id and window-relative x/y; verifies the point belongs to that AX control before one action. Defaults false; visual and AX channels work independently without cross-validation.' },
              activate_for_observation: { type: 'boolean', description: 'Optional macOS bound Space app_observe: if off-Space pixels are unavailable, explicitly allow a brief public activation, capture and exact context restoration after 100ms user idle. Defaults false; pet preview never activates a Space. Not a channel cross-check.' },
              app_target: { type: 'string' },
              window_handle: { type: 'string' },
              process_id: { type: 'integer', description: 'Process with exactly one source top-level window for process_push/process_pull; otherwise specify window_handle.' },
              transfer_id: { type: 'string', description: 'Live mapping ID from mode_report.desktop_transfers or a transfer receipt.' },
              button: { type: 'string', enum: ['left', 'right', 'none'], description: 'sweep holds this button for the whole gesture (none = motion without a button). move/click/drag use left or right.' },
              direction: { type: ['string', 'number'], description: 'sweep only. Where the pointer travels: a name (right, down-right, down, down-left, left, up-left, up, up-right; the compass aliases east/southeast/south/southwest/west/northwest/north/northeast resolve the same way) or SCREEN degrees clockwise from +x with y growing downward (0 = right, 90 = down, 270 = up).' },
              speed: { type: 'number', description: 'sweep only. Speed in pixels per second along direction, 1..8000. The travel is round(speed * duration_ms / 1000) pixels.' },
              inject_steps: { type: 'integer', description: 'sweep only. How many relative move records the gesture is split into, 1..240 (default about one per 16 ms of duration_ms). The records sum exactly to the travel.' },
              restore_cursor: { type: 'boolean', description: 'sweep only. Put the pointer back where the gesture started (default true). The restore uses the absolute cursor call, which produces no raw motion, so a repeated gesture does not add a phantom turn of its own cleanup.' },
              text: { type: 'string' },
              key: { type: 'string' },
              scroll_x: { type: 'number' },
              scroll_y: { type: 'number' },
              duration_ms: { type: 'number' },
              timeout_ms: { type: 'number' },
              sparse_wait_ms: { type: 'number' },
              include_ui_tree: { type: 'boolean' },
              capture_max_width: { type: 'number' },
              capture_max_height: { type: 'number' },
              format: { type: 'string', enum: ['bmp', 'png'], description: 'Image format for a capture: bmp keeps the untouched capture (the current behaviour on the Windows hidden desktop, where the agent has no image encoder), png converts it once locally so a vision model can read it without a separate conversion. Lanes that already produce PNG (real desktop, window capture, macOS, Linux) serve PNG; image_format reports requested vs served so a caller is never told it got something it did not.' },
              max_chars: { type: 'number' },
              dry_run: { type: 'boolean' },
              steps: { type: 'array', items: { type: 'object' } },
            },
            required: ['action'],
          },
          output: { schema: { type: 'object' }, render: (args, value) => toolText(value) },
          async execute(args, execution) {
            const action = String(args?.action || 'observe');
            // Read-only, platform-independent, and answered before any backend loads: the
            // whitelist must be available even when no desktop backend can start.
            if (action === 'shortcuts') return {
              ok: true, action: 'shortcuts', platform: process.platform,
              note: 'White-listed chords for key/app_key. Ctrl+Space and Ctrl+Shift switch input methods; a chord outside this list is still delivered if it resolves.',
              shortcuts: CU_SHORTCUTS.map((entry) => ({ ...entry })),
            };
            if(args?.desktop==='space'&&process.platform!=='darwin')return{ok:false,code:'unsupported_space_platform',error_code:'unsupported_space_platform',action_applied:false,error:'Mission Control Space requires macOS; no other desktop route is used'};
            const caller = computerUseOwner(execution);
            if (virtualDesktopOnly && !caller && action !== 'mode_report') {
              return { ok: false, action, code: 'virtual_desktop_owner_required', action_applied: false,
                error: 'A DSH session is required to own a virtual desktop.' };
            }
            const backend = await loadBackend();
            if (!backend) return UNAVAILABLE(action);
            if (!virtualDesktopOnly && isOfficialActive()
              && !(caller && action === 'takeover_stop' && args?.mouse_mode === 'real')) {
              return { ok: false, code: 'official_cu_active', action_applied: false,
                error: 'Official DSH Computer Use is active. Retry with the current virtual-desktop tools.' };
            }
            /**
             * The declared arguments are translated before they are handed over. Nothing
             * above this line and nothing below it changes: the schema keeps publishing
             * snake_case, and the backend keeps reading camelCase.
             */
            const translated = backendOptions(args);
            // Host-provided agent identity is authoritative, not a model-chosen owner label.
            const result = await runBackend(backend, {
              ...translated,
              imageDir: captionDir,
              ownerId: caller || String(translated.ownerId || 'dsh'),
              mouseMode: translated.mouseMode,
              // A private virtual call must stay on its platform’s bound desktop. The explicit
              // non-occupying real-desktop app route uses posted messages on a visible window and
              // is not a hidden-desktop takeover, so it does not require a bound hidden desktop.
              virtualDesktopOnly: virtualDesktopOnly || (caller === 'newmate' && translated.mouseMode === 'virtual' && translated.backgroundApp !== true),
            });
            observeLeaseArgs(translated, result);
            return result;
          },
          // Internal eye for the automatic input context in desktop-actions. It is not an
          // action the model can request and bypasses no lease: it only reads the visible screen.
          async captureFullScreen() {
            const backend = await loadBackend();
            if (!backend) return UNAVAILABLE('capture_screen');
            if (isOfficialActive()) return { ok: false, action: 'capture_screen', code: 'official_cu_active', action_applied: false,
              error: 'Automatic real-desktop context capture is unavailable while official DSH Computer Use is active.' };
            return runBackend(backend, { action: 'capture_screen', imageDir: captionDir, ownerId: 'auto-screen-context', skipLease: true });
          },
        },
        {
          name: 'screen_capture',
          description:
            'Read-only desktop or application capture. Never acquires or mutates the Computer Use lease, so it is safe to call while another owner holds it.',
          parameters: {
            type: 'object',
            properties: {
              target: { type: 'string', enum: ['desktop', 'application'] },
              app_target: { type: 'string' },
              window_handle: { type: 'string' },
              capture_max_width: { type: 'number' },
              capture_max_height: { type: 'number' },
              format: { type: 'string', enum: ['bmp', 'png'], description: 'Image format for a capture: bmp keeps the untouched capture (the current behaviour on the Windows hidden desktop, where the agent has no image encoder), png converts it once locally so a vision model can read it without a separate conversion. Lanes that already produce PNG (real desktop, window capture, macOS, Linux) serve PNG; image_format reports requested vs served so a caller is never told it got something it did not.' },
            },
            required: [],
          },
          output: { schema: { type: 'object' }, render: (args, value) => toolText(value) },
          async execute(args) {
            const backend = await loadBackend();
            if (!backend) return UNAVAILABLE('observe');
            if (isOfficialActive()) return { ok: false, code: 'official_cu_active', action_applied: false,
              error: 'Use official DSH Computer Use for physical desktop capture.' };
            const application = String(args?.target || 'desktop') === 'application';
            /**
             * `target: "desktop"` means the screen, and it now reaches the screen.
             *
             * It used to be dispatched as `observe`, which resolves a window - so a request
             * for the desktop silently answered with the foreground window: the payload
             * carried a window handle as `target_scope` and a `PrintWindow` capture, and a
             * caller could not tell it had not been given the screen. The action below
             * resolves no window at all and answers with the virtual screen's own bounds.
             */
            return runBackend(backend, {
              action: application ? 'app_observe' : 'capture_screen',
              appTarget: args?.app_target,
              windowHandle: args?.window_handle,
              captureMaxWidth: args?.capture_max_width,
              captureMaxHeight: args?.capture_max_height,
              format: args?.format,
              imageDir: captionDir,
              // `screen_capture` deliberately never touches the lease.
              ownerId: 'screen-capture',
              skipLease: true,
            });
          },
        },
      ];
      if (!virtualDesktopOnly) return definitions;

      const [desktopTool] = definitions;
      const virtualDesktop = process.platform === 'darwin' ? 'space' : 'hidden';
      const actions = virtualActions;
      const virtualParameters = ['window_handle', 'app_target', 'x', 'y', 'button', 'text', 'key',
        'scroll_x', 'scroll_y', 'format', 'capture_max_width', 'capture_max_height'];
      virtualParameters.push(...(virtualDesktop === 'hidden' ? ['launch']
        : ['target_id', 'input_channel', 'observation_channel', 'cross_check', 'activate_for_observation']));
      return [{
        ...desktopTool,
        description: 'Newmark virtual-desktop Computer Use. Use official DSH Computer Use for the physical desktop. '
          + `Start with takeover_start, mouse_mode:"virtual" and desktop:"${virtualDesktop}". `
          + (virtualDesktop === 'space' ? 'Bind a fresh window_handle from the intended Mission Control Space. Input is shared. '
            : 'Optional launch starts a program on your private desktop; give an absolute executable or DLL path. ')
          + (process.platform === 'linux' ? 'Use X11 client pixels. ' : '')
          + (process.platform === 'win32' ? 'For a known click sequence in one stable window use ONE app_click with clicks:[{x,y,button},...] and omit top-level x/y/button. ' : '')
          + 'Every delivered input automatically returns independent full-screen BEFORE and AFTER captures together in that same result, with per-delivery timestamps and captions; use them as feedback. observe_after:true is optional and adds a separate requested window image. Never replay input. Do not add a baseline app_observe before a known click sequence: the first BEFORE capture is the baseline. When the lease state and target are already known (for example a fresh real takeover with a stable window_handle), you may emit takeover_start, the ONE batched app_click, and takeover_stop together in the SAME assistant turn; they execute serially and all captures return together next.'
          + 'Use app_list, app_observe, app_activate, app_click, app_type, app_scroll or app_key on the same session. '
          + 'Release the virtual lease with takeover_stop; when it returns ok, do not call mode_report or another verification tool—reply with the result. Use app_observe with format:"png" only when a separate requested window read is needed.',
        parameters: {
          ...desktopTool.parameters,
          properties: {
            ...Object.fromEntries(virtualParameters.map((name) => [name, desktopTool.parameters.properties[name]])),
            action: { type: 'string', enum: actions },
            observe_after: afterParameter,
            ...(process.platform === 'win32' ? { clicks: clicksParameter } : {}),
            button: { type: 'string', enum: ['left', 'right'] },
            desktop: { type: 'string', enum: [virtualDesktop], description: 'Required on takeover_start.' },
            mouse_mode: { type: 'string', enum: ['virtual'] },
          },
          required: ['action'],
        },
        execute(args, execution) {
          const action = args?.action;
          if (args?.clicks !== undefined && process.platform !== 'win32') return {ok:false,code:'unsupported_clicks',action_applied:false};
          if (!actions.includes(action) || args.dry_run || args.dryRun
            || (args.button != null && !['left','right'].includes(args.button))
            || (args.launch != null && (virtualDesktop !== 'hidden' || action !== 'takeover_start'))
            || (args.mouse_mode && args.mouse_mode !== 'virtual')
            || (args.desktop && args.desktop !== virtualDesktop)
            || (action === 'takeover_start' && (args.desktop !== virtualDesktop || args.mouse_mode !== 'virtual'))) {
            return { ok: false, action, code: 'virtual_desktop_required', action_applied: false,
              error: `Start a ${virtualDesktop} virtual desktop explicitly. Use official DSH CU for the physical desktop.` };
          }
          // Do not return the native host-wide inventory, other sessions or transfers.
          if (action === 'mode_report') {
            const owner = computerUseOwner(execution);
            return { ok: true, action, platform: process.platform, mouse_mode: 'virtual', desktop: virtualDesktop,
              actions: [...actions], observe_after: true, held: Boolean(owner && slots.get('virtual')?.ownerId === owner),
              shared_input: virtualDesktop === 'space' };
          }
          const params = Object.fromEntries(virtualParameters.filter((key) => Object.hasOwn(args, key)).map((key) => [key, args[key]]));
          const captureFullScreen = process.platform === 'win32' ? async (request, exec) => {
            const backend = await loadBackend();
            if (!backend) return UNAVAILABLE('capture_screen');
            if (typeof backend.captureHiddenFullScreen !== 'function') return { ok: false, code: 'hidden_screen_capture_unavailable', error: 'This backend has no hidden whole-screen capture.' };
            const ownerId = computerUseOwner(exec) || String(request?.request?.owner_id || 'dsh');
            const shot = await backend.captureHiddenFullScreen({ ownerId, mouseMode: 'virtual', imageDir: captionDir });
            reportOutcome('capture_screen', shot);
            return shot;
          } : undefined;
          return executeWithObservation(desktopTool, { ...params, action, desktop: args.desktop,
            mouse_mode: 'virtual', clicks: args.clicks, observe_after: args.observe_after }, execution, { captureFullScreen });
        },
      }];
    },
  };
}
