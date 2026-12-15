import { clicksParameter, afterParameter, executeWithObservation, refused, virtualActions } from './desktop-actions.js';

const transfers = ['process_push', 'process_pull'];

export function mateDesktopTools(definitions, shared, platform = process.platform) {
  return definitions.filter(t => platform !== 'darwin' || t.name !== 'screen_capture')
    .map(t => mateDesktopTool(t, platform, shared));
}

export function mateDesktopTool(tool, platform, shared) {
  const capture = tool.name === 'screen_capture';
  const mac = platform === 'darwin';
  const desktopName = mac ? 'space' : 'hidden';
  const properties = { ...tool.parameters.properties,
    mouse_mode: { type: 'string', enum: capture ? ['real'] : ['real', 'virtual'] } };
  const virtual = [...virtualActions, 'wait', 'shortcuts', ...(mac ? [] : transfers),
    ...(platform === 'linux' ? ['app_drag', 'wait_for'] : [])];
  delete properties.owner_id;
  if (!capture) {
    properties.desktop = {type:'string', enum:[desktopName], description:'Only for virtual takeover_start.'};
    properties.observe_after = afterParameter;
    if (mac) {
      for (const key of ['launch','process_id','transfer_id','steps','start_x','start_y','end_x','end_y']) delete properties[key];
    } else {
      for (const key of ['input_channel','observation_channel','cross_check','activate_for_observation']) delete properties[key];
    }
    if (platform === 'win32') {
      properties.clicks = clicksParameter;
      properties.observation_channel = {type:'string',enum:['visual','both'],description:'Real window reads: visual skips UI Automation. both reads pixels and controls concurrently.'};
    }
    if (platform !== 'win32') {
      for (const key of ['direction','speed','inject_steps','restore_cursor']) delete properties[key];
    }
    const excluded = mac ? [...transfers,'sweep','drag','app_drag','wait_for','sequence'] : platform === 'linux' ? ['sweep'] : [];
    properties.action = {type:'string',enum:properties.action.enum.filter(a => !excluded.includes(a))};
  }
  return {
    ...tool,
    description: capture
      ? 'Read the real desktop or a real application with mouse_mode="real". Hidden windows use computer_use app_observe.'
      : 'NewMate private CU. Pass mouse_mode each time. Use takeover_start and takeover_stop in the same mode. '
        + 'real controls the visible desktop, omit desktop and launch. virtual uses desktop="' + desktopName + '" on start. '
        + (mac ? 'Bind a fresh mac:window:pid window_handle. Space shares physical input. Release before switching modes. Use observe for screen pixels and front-window AX. '
          : 'Optional launch on virtual start. process_push exports a window, process_pull imports one. Use the presentation handle. ')
        + (platform === 'linux' ? 'X11 only. Use client pixels for app input. ' : '')
        + (platform === 'win32' ? 'For a known click sequence in one stable window send ONE app_click with clicks:[{x,y,button},...] (up to 12), omitting top-level x/y/button; do not spend one model turn per click. ' : '')
        + 'Each delivered input automatically returns independent full-screen BEFORE and AFTER captures together with that same tool result, captions and dispatch timestamps; use them as visual feedback. observe_after:true is optional and adds a separate requested window image. '
        + 'Do NOT spend a turn on a baseline app_observe before a known click sequence: the first BEFORE capture is the baseline. When the lease state and target are already known (for example a fresh real takeover with a stable window_handle), you may emit takeover_start, the ONE batched app_click, and takeover_stop together in the SAME assistant turn; they execute serially in order and all captures return together in the next tool result. For a virtual launch, start + app_list first, then the batched click and stop.'
        + 'Virtual actions: ' + virtual.join(', ') + '. Use app_list then app_observe as needed. Independent read calls may share a turn. Windows image_client_rect maps bitmap pixels to normalized client coordinates. '
        + 'When takeover_stop returns ok, do not call mode_report or other tools merely to reconfirm: reply with the result. Verify observed state before further input and never replay a delivered operation. Never switch desktop on failure.',
    parameters: { ...tool.parameters, properties, required: [...(tool.parameters.required || []), 'mouse_mode'] },
    async execute(args, execution) {
      const { action, mouse_mode: mode, desktop, launch } = args;
      const metadata = !capture && mode == null && ['mode_report', 'shortcuts'].includes(action);
      const start = !capture && mode === 'virtual' && action === 'takeover_start';
      const invalid = !metadata && (capture ? mode !== 'real'
        : !properties.action.enum.includes(action) || !properties.mouse_mode.enum.includes(mode)
          || (mode === 'virtual' && !virtual.includes(action))
          || (mode === 'real' && transfers.includes(action)));
      if (args.clicks !== undefined && platform !== 'win32') return refused('unsupported_clicks','Click lists require Windows.');
      if (invalid || (start ? desktop !== desktopName || (mac && launch != null) : desktop != null || launch != null)) {
        return refused('newmate_desktop_mode_invalid', 'Choose real or virtual explicitly. Start virtual with desktop=' + desktopName + '.');
      }
      if (!capture && shared && mode === 'virtual' && virtualActions.includes(action) && action !== 'mode_report') {
        return shared.execute(args, execution);
      }
      if (capture) return tool.execute(args, execution);
      // Only pass the platform's declared arguments to the private executor.
      args = Object.fromEntries(Object.entries(args).filter(([key]) => Object.hasOwn(properties, key)));
      return executeWithObservation(tool, args, execution);
    },
  };
}
