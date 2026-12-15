/** Common virtual actions have one implementation for ordinary conversations and NewMate. */
const inputs = ['app_click', 'app_type', 'app_key', 'app_scroll', 'app_activate', 'app_drag'];
// An app_activate or an observation is not input delivery. Only actions that put an
// operation onto the desktop get the automatic before/after screen record.
// Windows app_* delivery only: these resolve and validate a target window before acting, so an
// invalid probe (for example a stale target_id) is refused without taking ANY screen capture.
// Low-level physical click/type/drag primitives stay on their existing path and are not part of
// this automatic context contract.
const deliveredInputs = new Set(['app_click', 'app_drag', 'app_scroll', 'app_type', 'app_key']);
export const virtualActions = Object.freeze(['takeover_start', 'takeover_stop', 'mode_report',
  'app_list', 'app_observe', 'app_activate', 'app_click', 'app_type', 'app_scroll', 'app_key']);
export const afterParameter = {
  type: 'boolean',
  description: 'Optional: after an app_* input with window_handle, also return one requested observation of that window in this call. Never repeat input to retry an observation. Independent full-screen BEFORE/AFTER captures of delivered input are automatic and need not be requested.',
};

export function refused(code, error) {
  return { ok: false, code, error, action_applied: false, fallback_to_real_delivery: false };
}

export const clicksParameter = {
  type: 'array', minItems: 1, maxItems: 12,
  description: 'Windows app_click only. For a known sequence in one stable window, send ALL clicks together in ONE call instead of one call per click. Use client fractions [0,1). No branching or target changes. One independent full-screen BEFORE/AFTER pair is captured for each click and returned together with every dispatch timestamp.',
  items: {type:'object', additionalProperties:false, required:['x','y'], properties:{
    x:{type:'number',minimum:0,exclusiveMaximum:1}, y:{type:'number',minimum:0,exclusiveMaximum:1},
    button:{type:'string',enum:['left','right']},
  }},
};

const isIso = ms => new Date(ms).toISOString();
const captureLabel = (action, args, ordinal, total) => {
  if (action === 'app_click' || action === 'click') {
    const button = args.button === 'right' ? 'right' : args.button === 'left' ? 'left' : args.button || 'pointer';
    const where = Number.isFinite(args.x) && Number.isFinite(args.y) ? ' at (' + args.x + ', ' + args.y + ')' : '';
    return button + ' click' + (ordinal ? ' #' + ordinal + (total > 1 ? ' of ' + total : '') : '') + where;
  }
  return String(action);
};

/**
 * Take one standalone full-screen capture. This never reuses an observe_after window
 * screenshot: the pre/post record is independent of what the model asked to see. A failed
 * capture is reported beside a delivered input rather than replayed or turned into a lost
 * input receipt.
 */
async function fullScreenContext(capture, request, execution, phase) {
  const at = Date.now();
  try {
    const shot = await capture({ action: 'capture_screen', phase, request }, execution);
    const completedAt = Date.now();
    if (!shot?.ok || !shot.image_path) {
      return { ok: false, phase, at_ms: at, at_iso: isIso(at), completed_at_ms: completedAt,
        error_code: String(shot?.error_code || shot?.code || 'screen_capture_failed'),
        error: String(shot?.error || 'full-screen capture returned no image') };
    }
    return { ok: true, phase, at_ms: at, at_iso: isIso(at), completed_at_ms: completedAt,
      image_path: String(shot.image_path), image_mime: String(shot.image_mime || 'image/png'),
      width: Number(shot.width) || 0, height: Number(shot.height) || 0,
      image_width: Number(shot.image_width || shot.width) || 0, image_height: Number(shot.image_height || shot.height) || 0,
      image_bytes: Number(shot.image_bytes) || 0,
      capture_scope: String(shot.capture_scope || 'virtual-screen'), target_scope: String(shot.target_scope || 'screen'),
      capture_method: String(shot.capture_method || shot.capture?.capture_method || ''),
      ...(shot.desktop_name ? { desktop_name: String(shot.desktop_name) } : {}),
    };
  } catch (error) {
    const completedAt = Date.now();
    return { ok: false, phase, at_ms: at, at_iso: isIso(at), completed_at_ms: completedAt,
      error_code: String(error?.code || error?.name || 'screen_capture_threw'), error: String(error?.message || error) };
  }
}

function withCaptions(before, after, label, beforeAt, afterAt) {
  const decorate = (shot, caption, explanation) => shot && ({ ...shot, caption, explanation });
  return {
    before: decorate(before, '[automatic full-screen BEFORE] ' + label + '. Full-screen desktop capture taken immediately before delivery at ' + isIso(beforeAt) + ' (' + beforeAt + ' ms UTC). Independent of the task instructions and of any requested observation.',
      'Use this as the pre-action visual baseline.'),
    after: decorate(after, '[automatic full-screen AFTER] ' + label + '. Full-screen desktop capture taken after the delivery call returned at ' + isIso(afterAt) + ' (' + afterAt + ' ms UTC). Independent of the task instructions and of any requested observation.',
      'Compare with the BEFORE image, then verify the result before any further input.'),
  };
}

function pairContext(pairs) {
  return { policy: 'before_after_full_screen', independent_of_instruction: true, delivery: 'together_in_this_tool_result', pairs };
}

/** Requested after-observation, unchanged: at most one read, never a replay. */
async function requestedObservation(tool, request, result, execution) {
  const observation = { action: 'app_observe', mouse_mode: request.mouse_mode, window_handle: request.window_handle, format: 'png' };
  for (const key of ['capture_max_width', 'capture_max_height', 'observation_channel']) {
    if (request[key] !== undefined) observation[key] = request[key];
  }
  let shot;
  try {
    execution?.signal?.throwIfAborted();
    shot = await tool.execute(observation, execution);
  } catch (error) {
    shot = { ok: false, error_code: error.code || error.name, error: error.message };
  }
  if (!shot?.ok) return { ...result, observation_ok: false, observation_error: shot?.error_code || shot?.code || 'observation_failed',
    recovery: 'Input already dispatched. Recheck the window with app_observe only.' };
  // Keep pixels at the top level for the host vision adapter. Never replace delivery flags
  // with the read action's flags. The application may still be updating.
  const output = { ...result, observation_ok: true, observed_window: request.window_handle };
  for (const key of ['image_path','image_mime','width','height','image_width','image_height','image_client_rect','frame_id','image_bytes','capture_scope','controls',
    'control_count','accessibility','sparse','must_reacquire_full_observation','capture_available']) {
    if (shot[key] !== undefined) output[key] = shot[key];
  }
  return output;
}

// Preflight the entire list before the first dispatch. Use the existing per-click
// ownership, focus and coordinate checks. Never replay an uncertain write.
async function clickSeries(tool, args, execution, options = {}) {
  const { clicks: rawClicks, ...common } = args;
  // Some tool-calling decoders emit a harmless leading/trailing space in an object key
  // (for example " x"). Normalise ONLY those whitespace edges before validation; do not
  // guess missing coordinates or accept unknown fields. Preflight still rejects before any input.
  const clicks = Array.isArray(rawClicks) ? rawClicks.map(point => {
    if (!point || typeof point !== 'object' || Array.isArray(point)) return point;
    const clean = {};
    for (const [rawKey, value] of Object.entries(point)) {
      const key = rawKey.trim();
      if (!key || Object.hasOwn(clean, key)) return null;
      clean[key] = value;
    }
    return clean;
  }) : rawClicks;
  if (common.action !== 'app_click' || !String(common.window_handle || '').trim() || common.dry_run ||
      ['x','y','button','steps','app_target'].some(k=>common[k] != null) ||
      !Array.isArray(clicks) || clicks.length < 1 || clicks.length > 12 ||
      !clicks.every(p=>p && typeof p==='object' && !Array.isArray(p) && Object.keys(p).every(k=>['x','y','button'].includes(k)) &&
        [p.x,p.y].every(n=>Number.isFinite(n) && n>=0 && n<1) &&
        (p.button===undefined || ['left','right'].includes(p.button)))) {
    return refused('invalid_clicks','Use app_click, one window_handle and 1–12 clicks with x and y in [0,1). Omit top-level coordinates, button and steps.');
  }
  const start = performance.now(), receipts=[], pairs=[];
  let last;
  const mergePairs = (value) => pairs.length ? { ...value, auto_screen_context: pairContext(pairs) } : value;
  for (const point of clicks) {
    execution?.signal?.throwIfAborted();
    try {
      last = await executeWithObservation(tool, {...common,...point,button:point.button ?? 'left',
        observe_after:receipts.length===clicks.length-1 && common.observe_after===true}, execution,
        {...options, ordinal: receipts.length + 1, total: clicks.length});
    } catch (error) {
      execution?.signal?.throwIfAborted();
      last = {ok:false,code:'click_outcome_unknown',error:String(error?.message || error)};
    }
    const pair = last?.auto_screen_context?.pairs?.[0];
    if (pair) pairs.push(pair);
    if (!last?.ok || last.queued === false || last.action_applied === false || last.foreground_verified === false) {
      const stopped = {...last,ok:false,dispatched:receipts.length,stopped_at:receipts.length+1,receipts,
        recovery:'Stopped. Observe this window before any further input. Do not replay the list.'};
      delete stopped.auto_screen_context;
      return mergePairs(stopped);
    }
    receipts.push({button:last.button ?? point.button ?? 'left',x:last.x,y:last.y,elapsed_ms:Math.round(performance.now()-start),
      ...(pair ? { at_ms: pair.at_ms, at_iso: pair.at_iso, delivered_at_ms: pair.delivery_returned_at_ms, delivered_at_iso: pair.delivery_returned_at_iso } : {})});
  }
  // Each recursive result describes only its own click. Together they are one answer.
  const merged = {...last,dispatched:receipts.length,receipts};
  delete merged.auto_screen_context;
  return mergePairs(merged);
}

/** One input, at most one requested read, no replay. Keep the receipt even if the window closed. */
export async function executeWithObservation(tool,args,execution,options = {}) {
  if (args.clicks !== undefined) return clickSeries(tool,args,execution,options);
  const { observe_after: after, ...request } = args;
  if (after !== undefined && after !== false && (after !== true || !inputs.includes(request.action) || !String(request.window_handle || '').trim() || request.dry_run)) {
    return refused('observe_after_requires_window', 'Use observe_after only with app input and a window_handle.');
  }
  const capture = typeof options.captureFullScreen === 'function' ? options.captureFullScreen
    : typeof tool.captureFullScreen === 'function' ? tool.captureFullScreen.bind(tool) : null;
  if (!capture || !deliveredInputs.has(request.action) || request.dry_run) {
    if (after !== true) return tool.execute(request, execution);
    execution?.signal?.throwIfAborted();
    const result = await tool.execute(request, execution);
    if (!result?.ok || result.action_applied === false || result.queued === false) return result;
    return requestedObservation(tool, request, result, execution);
  }

  execution?.signal?.throwIfAborted();
  const before = await fullScreenContext(capture, request, execution, 'before');
  const startedAt = Date.now();
  const result = await tool.execute(request, execution);
  const returnedAt = Date.now();
  const captureAfter = await fullScreenContext(capture, request, execution, 'after');
  const ordinal = Number.isInteger(options.ordinal) ? options.ordinal : null;
  const total = Number.isInteger(options.total) ? options.total : 1;
  const label = captureLabel(request.action, request, ordinal, total);
  const delivered = result?.ok === true && result.action_applied !== false && result.queued !== false;
  const pair = {
    index: ordinal ?? 1, action: String(request.action), ...(request.button !== undefined || /click$/.test(request.action) ? { button: request.button || 'left' } : {}),
    ...(Number.isFinite(request.x) ? { x: request.x } : {}), ...(Number.isFinite(request.y) ? { y: request.y } : {}),
    ...(request.window_handle ? { window_handle: String(request.window_handle) } : {}),
    at_ms: startedAt, at_iso: isIso(startedAt), delivery_returned_at_ms: returnedAt, delivery_returned_at_iso: isIso(returnedAt),
    delivered, ...withCaptions(before, captureAfter, label, before.at_ms, captureAfter.at_ms),
  };
  let output = { ...result, auto_screen_context: pairContext([pair]) };
  // The requested after-observation remains an extra, instruction-dependent read. It never
  // replaces or gets reused as either automatic capture above.
  if (after === true && delivered) output = await requestedObservation(tool, request, output, execution);
  return output;
}
