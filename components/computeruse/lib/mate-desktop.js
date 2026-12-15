import { afterParameter, executeWithObservation, refused, virtualActions } from './desktop-actions.js';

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
        + 'Virtual actions: ' + virtual.join(', ') + '. Use app_list then app_observe. Independent read calls may share a turn. Prefer observe_after:true on app input with window_handle. Windows image_client_rect maps bitmap pixels to normalized client coordinates. Verify the result before continuing. Never switch desktop on failure.',
    parameters: { ...tool.parameters, properties, required: [...(tool.parameters.required || []), 'mouse_mode'] },
    async execute(args, execution) {
      const { action, mouse_mode: mode, desktop, launch } = args;
      const metadata = !capture && mode == null && ['mode_report', 'shortcuts'].includes(action);
      const start = !capture && mode === 'virtual' && action === 'takeover_start';
      const invalid = !metadata && (capture ? mode !== 'real'
        : !properties.action.enum.includes(action) || !properties.mouse_mode.enum.includes(mode)
          || (mode === 'virtual' && !virtual.includes(action))
          || (mode === 'real' && transfers.includes(action)));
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
