/**
 * Native-first bridge to DSH's optional `sessionAutoResume` service.
 *
 * DSH 0.4 exposes the Host service as `ctx.get('sessionAutoResume')`: `watch(signal)`
 * yields each full recovery view and `decide({ resume, dismiss })` applies a manual
 * decision to `awaiting-decision` candidates. The browser recovery card uses exactly
 * these two methods; this adapter uses no private fields of the Host service.
 *
 * Priority is native first. A view frame is authoritative ownership evidence for this
 * boot: sessions it lists are never delivered a second continuation by heartBeat. A
 * heartbeat registration only asks native to resume its awaiting candidate through
 * `decide`; unrelated awaiting candidates stay for the user's manual choice. Dismissed
 * candidates stay yielded (the tombstone in `history` is remembered for this boot).
 * With no native service every caller observes the legacy state and keeps its fallback.
 */
export const NATIVE_AUTO_RESUME_SERVICE = 'sessionAutoResume';
export const NATIVE_AUTO_RESUME_OWNER = 'session-auto-resume';
export const NATIVE_AUTO_RESUME_PRIORITY = 'native-first';
/** Matches the default passed by the Cordis entry: let an optional native service finish mounting before legacy fallback. */
export const NATIVE_DISCOVERY_GRACE_MS = 30_000;
export const NATIVE_AUTO_RESUME_STATUSES = Object.freeze(['awaiting-decision', 'queued', 'resuming', 'resumed', 'failed']);

const cleanText = value => typeof value === 'string' && value.length > 0 ? value : null;
const cleanItem = raw => ({
  sessionId: raw.sessionId,
  ...(typeof raw.title === 'string' ? { title: raw.title } : {}),
  status: raw.status,
  ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
  ...(typeof raw.errorCode === 'string' ? { errorCode: raw.errorCode } : {}),
});

/**
 * Follow the native view and expose a read-only snapshot plus the audited decision call.
 * @param {object} options
 * @param {() => ({ watch?: Function, decide?: Function } | null)} [options.getService] Live service getter (never cached across calls).
 * @param {() => number} [options.now] Clock.
 * @param {(snapshot: object) => void} [options.onUpdate] Persistence hook for the current boot's observation.
 * @param {(failure: {code:string,message:string}) => void} [options.onError] Diagnostics hook.
 */
export function createNativeAutoResumeBridge({ getService = () => null, now = Date.now, onUpdate = () => {}, onError = () => {} } = {}) {
  let stopped = false, current = null, controller = null, run = null, generation = 0;
  const state = {
    phase: 'idle', available: false, everAvailable: false, ready: false, attached: false,
    previousRun: null, selectionLimit: null, items: [], history: [], requested: [], decisions: [], errors: [], viewUpdatedAt: null, unavailableSince: null,
  };
  let history = new Map();
  const snapshot = () => ({
    schema: 1, priority: NATIVE_AUTO_RESUME_PRIORITY, service: NATIVE_AUTO_RESUME_SERVICE, bootPid: null,
    phase: state.phase, available: state.available, everAvailable: state.everAvailable, ready: state.ready, attached: state.attached,
    previousRun: state.previousRun, selectionLimit: state.selectionLimit,
    items: state.items.map(item => ({ ...item })), history: state.history.map(item => ({ ...item })),
    requested: [...state.requested], decisions: state.decisions.map(item => ({ ...item, resume: [...item.resume] })),
    errors: state.errors.map(item => ({ ...item })), viewUpdatedAt: state.viewUpdatedAt, unavailableSince: state.unavailableSince,
  });
  const publish = () => { try { onUpdate(snapshot()); } catch {} };
  const fail = (code, message) => {
    const failure = { at: now(), code, message: String(message || code) };
    state.errors.push(failure); if (state.errors.length > 20) state.errors.splice(0, state.errors.length - 20);
    try { onError({ code, message: failure.message }); } catch {}
  };
  const ingest = view => {
    if (!view || typeof view !== 'object' || !Array.isArray(view.items)) { fail('invalid_view', 'sessionAutoResume watch frame has no items array'); return; }
    const seen = new Set();
    for (const raw of view.items) {
      if (!raw || typeof raw.sessionId !== 'string' || !NATIVE_AUTO_RESUME_STATUSES.includes(raw.status)) continue;
      seen.add(raw.sessionId);
      const previous = history.get(raw.sessionId);
      const item = cleanItem(raw);
      history.set(raw.sessionId, {
        ...item,
        firstSeenAt: previous?.firstSeenAt ?? now(),
        updatedAt: previous && previous.status === item.status && previous.error === item.error && previous.errorCode === item.errorCode ? previous.updatedAt : now(),
        removedAt: null,
      });
    }
    for (const [sessionId, previous] of history) {
      if (!seen.has(sessionId) && !previous.removedAt) history.set(sessionId, { ...previous, removedAt: now() });
    }
    state.phase = 'ready'; state.ready = true;
    state.previousRun = cleanText(view.previousRun);
    state.selectionLimit = Number.isFinite(view.selectionLimit) ? view.selectionLimit : null;
    state.items = view.items.filter(raw => raw && typeof raw.sessionId === 'string' && NATIVE_AUTO_RESUME_STATUSES.includes(raw.status)).map(cleanItem);
    state.history = [...history.values()]; state.viewUpdatedAt = now();
    publish();
  };
  const detach = () => {
    generation += 1;
    if (controller) { try { controller.abort(); } catch {} }
    controller = null; run = null; state.attached = false; state.ready = false;
  };
  const ensure = () => {
    if (stopped) return snapshot();
    /* Once attached, keep THIS stream. Cordis may hand back a fresh access proxy on every ctx.get(),
     * so object identity across ticks is not a service reload. Reattach only after this stream ended
     * in error, or after stop(). */
    if (current && state.attached && (state.phase === 'attaching' || state.phase === 'ready')) return snapshot();
    let service = null;
    try { service = getService?.() ?? null; } catch (error) { fail('service_get_failed', error?.message || error); }
    if (!service) {
      if (current) { detach(); current = null; }
      const changed = state.phase !== 'unavailable' || state.unavailableSince === null;
      state.available = false; state.ready = false; state.phase = 'unavailable'; state.items = [];
      if (state.unavailableSince === null) state.unavailableSince = now();
      if (changed) publish(); return snapshot();
    }
    const changed = current !== null && current !== service;
    detach(); current = service;
    if (changed) { history = new Map(); state.history = []; state.items = []; state.requested = []; state.decisions = []; state.errors = []; }
    state.available = true; state.everAvailable = true; state.ready = false; state.phase = 'attaching'; state.attached = true; state.unavailableSince = null;
    const gen = generation; const abort = new AbortController(); controller = abort;
    try {
      if (typeof service.watch !== 'function') throw Error('sessionAutoResume.watch is not available');
      const stream = service.watch(abort.signal);
      if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') throw Error('sessionAutoResume.watch did not return an async iterable');
      run = (async () => {
        try {
          for await (const view of stream) { if (stopped || gen !== generation) break; ingest(view); }
          if (!stopped && gen === generation && state.phase === 'ready') { state.phase = 'error'; state.ready = false; fail('watch_ended', 'sessionAutoResume.watch ended before the bridge stopped'); publish(); }
        } catch (error) {
          if (!stopped && gen === generation && !abort.signal.aborted) { state.phase = 'error'; state.ready = false; fail('watch_failed', error?.message || error); publish(); }
        }
      })();
    } catch (error) {
      state.phase = 'error'; state.ready = false; state.attached = false;
      fail('watch_failed', error?.message || error);
    }
    publish(); return snapshot();
  };
  /** One candidate's latest observed state in this boot, including a dismissal tombstone. */
  const entryOf = sessionId => { const entry = history.get(sessionId); return entry ? { ...entry } : null; };
  /**
   * Ask native to resume specific awaiting candidates on behalf of heartbeat-owned tasks.
   * @param {string[]} sessionIds Sessions with a durable heartbeat continuation registration.
   */
  async function requestResume(sessionIds) {
    const candidates = [...new Set((sessionIds || []).filter(id => typeof id === 'string'))]
      .filter(id => state.items.some(item => item.sessionId === id && item.status === 'awaiting-decision'));
    if (!candidates.length) return { ok: true, requested: [], alreadyRequested: [] };
    if (!current || typeof current.decide !== 'function') { fail('decision_api_unavailable', 'sessionAutoResume.decide is not available'); return { ok: false, code: 'decision_api_unavailable', requested: [] }; }
    const alreadyRequested = candidates.filter(id => state.requested.includes(id));
    const fresh = candidates.filter(id => !state.requested.includes(id));
    if (!fresh.length) return { ok: true, requested: [], alreadyRequested };
    try {
      const result = current.decide({ resume: fresh, dismiss: [] });
      if (result && typeof result.then === 'function') await result;
      if (result && typeof result === 'object' && result.ok === false) throw Error(result.error?.message || result.error || 'sessionAutoResume.decide refused');
      state.requested.push(...fresh); state.decisions.push({ at: now(), resume: fresh, by: 'heartbeat-registration' });
      publish(); return { ok: true, requested: fresh, alreadyRequested };
    } catch (error) { fail('decide_failed', error?.message || error); publish(); return { ok: false, code: 'decide_failed', error: String(error?.message || error), requested: [] }; }
  }
  return { ensure, entryOf, requestResume, snapshot, stop() { stopped = true; detach(); state.phase = 'stopped'; }, get stopped() { return stopped; } };
}
