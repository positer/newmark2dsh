export const NEWMATE_CU_TOOLS = Object.freeze(['computer_use_fast', 'computer_use', 'screen_capture']);
const OFFICIAL_CU_TOOLS = Object.freeze(['cua_run_code', 'cua']);

export function isDesktopTool(name) {
  return NEWMATE_CU_TOOLS.includes(name) || OFFICIAL_CU_TOOLS.includes(name);
}
