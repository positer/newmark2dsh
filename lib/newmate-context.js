import { AsyncLocalStorage } from 'node:async_hooks';
const native=new AsyncLocalStorage();
export const withNewMateContext=(context,run)=>native.run(context,run);
const claimed = new WeakSet();
export function claimNewMateRun() {
  const context = newMateContext();
  if (!context || claimed.has(context)) return undefined;
  claimed.add(context);
  return context;
}
export const newMateContext=()=>native.getStore();
