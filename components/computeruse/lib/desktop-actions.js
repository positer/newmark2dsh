/** Common virtual actions have one implementation for ordinary conversations and NewMate. */
const inputs = ['app_click', 'app_type', 'app_key', 'app_scroll', 'app_activate', 'app_drag'];
export const virtualActions = Object.freeze(['takeover_start', 'takeover_stop', 'mode_report',
  'app_list', 'app_observe', 'app_activate', 'app_click', 'app_type', 'app_scroll', 'app_key']);
export const afterParameter = {
  type: 'boolean',
  description: 'For app_* input with window_handle, return a fresh observation in this call. Never repeat input to retry an observation.',
};

export function refused(code, error) {
  return { ok: false, code, error, action_applied: false, fallback_to_real_delivery: false };
}

/** One input, at most one read, no replay. Keep the receipt even if the window closed. */
export async function executeWithObservation(tool, args, execution) {
  const { observe_after: after, ...request } = args;
  if (after === undefined || after === false) return tool.execute(request, execution);
  if (after !== true || !inputs.includes(request.action) || !String(request.window_handle || '').trim() || request.dry_run) {
    return refused('observe_after_requires_window', 'Use observe_after only with app input and a window_handle.');
  }
  execution?.signal?.throwIfAborted();
  const result = await tool.execute(request, execution);
  if (!result?.ok || result.action_applied === false || result.queued === false) return result;
  const observation = { action: 'app_observe', mouse_mode: request.mouse_mode, window_handle: request.window_handle, format: 'png' };
  for (const key of ['capture_max_width','capture_max_height','observation_channel']) {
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
