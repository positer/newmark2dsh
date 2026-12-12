import { startOverlay, stopOverlay } from './overlay-win32.js';
import { OFFICIAL_CU_PROVIDER, officialCuActive } from './official-cu-provider.js';

const OFFICIAL_TOOLS = new Set(['cua', 'cua_run_code']);
const RELEASE_DELAY_MS = 450;

/** Observe the official provider's tool lifecycle without changing its arguments or result. */
export function installOfficialCuOverlay(ctx, { start = startOverlay, stop = stopOverlay } = {}) {
  let active = 0;
  let generation = 0;
  let timer;
  let disposed = false;
  let started = Promise.resolve();
  const warn = (error) => ctx.logger?.warn?.(`newmark-computeruse: official CU overlay: ${error?.message || error}`);
  const hide = () => started.then(() => stop({ reason: 'official_cu_finished', ownerId: OFFICIAL_CU_PROVIDER })).catch(warn);

  ctx.on('tools/execute', async (execution, next) => {
    if (disposed || execution.host != null || execution.environment != null || !OFFICIAL_TOOLS.has(execution.name)
      || !officialCuActive(ctx) || execution.signal?.aborted) return next();

    generation += 1;
    clearTimeout(timer);
    if (active++ === 0) {
      started = started.then(() => disposed ? undefined : start({ ownerId: OFFICIAL_CU_PROVIDER, ownerPid: process.pid }))
        .then((result) => { if (result?.ok === false) warn(result.error || result.code); }, warn);
    }
    try {
      // A short discovery call can finish before a cold WinForms launch. Let
      // the indicator settle first so it accompanies the actual CU operation.
      await started;
      execution.signal?.throwIfAborted();
      return await next();
    } finally {
      if (--active === 0 && !disposed) {
        const finishedGeneration = generation;
        void started.then(() => {
          if (disposed || active || generation !== finishedGeneration) return;
          timer = setTimeout(() => { started = hide(); }, RELEASE_DELAY_MS);
          timer.unref?.();
        });
      }
    }
  }, { global: true });
  ctx.effect(() => () => {
    disposed = true;
    clearTimeout(timer);
    return hide();
  }, 'newmark-official-cu-overlay');
}
