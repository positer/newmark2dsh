import { readNewMateSettings, writeNewMateSettings } from './lib/newmate-settings.js';
import { createHostLocale } from './lib/locale.js';
/**
 * Newmark Core — the **core component**.
 *
 * The bundle carries three components, and the Loader carries three rows:
 *
 * | Component | Loaded as | Responsibility |
 * |---|---|---|
 * | `newmark-core` | Loader row `newmark-core` → `newmark2dsh` | this file: the shared Newmark root and its config |
 * | `newmark-memorylab` | a child of this row's fiber (`ctx.plugin`) | the MemoryLab store, the nine `memory_lab_*` tools |
 * | `newmark-computeruse` | a child of this row's fiber (`ctx.plugin`) | the automation backends, the two ComputerUse tools |
 * | Dev / rDev presets | Loader rows `preset-dev`, `preset-rdev` → `@deepseek-ai/dsh-agent-preset` | the two agent-preset declarations; the registry selects the default from `agent-preset-registry`'s `selectedDefault`, which this bundle declares in its patch and never writes |
 *
 * ## Why the components do not call each other
 *
 * Cordis resolves a service by walking *up* the consumer fiber's ancestry, so a
 * service provided by one row is visible to that row's descendants and **not to
 * its siblings**. Sibling rows therefore cannot share a service: a row that
 * injected a sibling's service sat at `waiting for service` indefinitely, and
 * providing from the root scope did not satisfy the Loader's dependency graph
 * either. Both were tried against the running profile; neither activated.
 *
 * So the components are coupled by nothing at runtime. Each publishes its own page
 * global, and the Client half reads all three:
 *
 * - `window.__NEWMARK_CORE__` — this row: the shared root and the platform.
 * - `window.__NEWMARK_MEMORYLAB__` — the store snapshot, from the MemoryLab component.
 * - `window.__NEWMARK_COMPUTERUSE__` — the lease mirror, from the ComputerUse component.
 *
 * **Presence is the switch.** A global that is not on the page means that component
 * is off, so switching one off retires it completely — its tools are never
 * registered, it publishes nothing, and the Client half registers none of its
 * seats — with no coordination, and no way for one component to break another.
 *
 * The presets are the one pair of rows this row does not mount and the panel does not
 * switch. Which preset a new task starts in is a value in the patch layers
 * (`agent-preset-registry`'s `selectedDefault`), and the way to change it is to edit them —
 * not to ask a plugin's config page to rewrite the user's profile.
 *
 * ## No server, no port
 *
 * The data does not come from an endpoint this bundle opens. Each component
 * contributes its own `webServer.tapIndex` transform, so the HTML the shell already
 * serves at page load carries the snapshot as page globals. The one route this
 * bundle does register is its own control surface — the two composed switches and
 * the model selection.
 */
import { schema } from './lib/schema.js';
import { defaultRoot, resolveRoot } from './lib/root.js';
import { embedJson } from './lib/embed.js';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_PACKAGE, coreVersion, latestCore } from './lib/core-update.js';
import { RELEASE_AGE_KEY, SELF_PACKAGE, ensureSelfExemption, locateProfileDir } from './lib/release-age.js';
import { durableState } from './lib/durable-state.js';
import { AUTO_UPDATE_DELAY_MS, readAutoUpdateState, runAutoUpdate } from './lib/auto-update.js';
import { causeChain, createErrorLog, describeError } from './lib/errors.js';
import { createWorkspaceRagToolDefinitions } from './lib/workspace-rag-tools.js';
import { installOfficialCuOverlay } from './components/computeruse/lib/official-cu-overlay.js';
import {
  MODEL_ID_FIELD,
  enumerateModelCatalog,
  normaliseSelection,
  resolveSelection,
  selectionIsListed, modelEfforts,
} from './lib/model-selection.js';

/** The page global this row publishes. */
export const SNAPSHOT_GLOBAL = '__NEWMARK_CORE__';

export { defaultRoot, resolveRoot, embedJson };

/**
 * The name of the service this row provides to its own composed components.
 *
 * There is exactly ONE service, and it is how a component child of this row's fiber learns
 * two things it cannot work out for itself: the shared root, and the model the user
 * authorised for the bundle. `agent-api` names it `DEFAULT_CORE_SERVICE` on its side and
 * overrides it through its own `coreService` config; the two strings are one string.
 *
 * Only a descendant can see it — Cordis resolves a service by walking UP the consumer's fiber
 * ancestry, so this is reachable by the components this row mounts and by nothing else. That
 * is the whole reason the components are composed here rather than declared as sibling rows.
 */
export const CORE_SERVICE = 'newmarkComponents';

/**
 * The accessor on that service which answers the authorised model.
 *
 * `components/agent-api/lib/core-model.js` reads exactly this name — its `CORE_MODEL_ACCESSOR`.
 * It is a method rather than a value so a read always sees the current selection: the panel
 * writes the field, the Loader re-applies this row, and the next call answers the new model.
 */
export const CORE_MODEL_ACCESSOR = 'model';

/** The wire key the panel sends to set the model, and the key this route answers under. */
export const MODEL_COMPONENT_KEY = 'model';

/**
 * The wire key the 版本管理 card sends to write the auto-update switch.
 *
 * A component key of its own rather than a flag on an existing one, because it is the only write
 * on this route that changes a BEHAVIOUR of the row itself rather than which components are
 * mounted — and a caller that sent `{component: 'update'}` by mistake should be answered, not
 * silently read as a switch.
 */
export const UPDATE_COMPONENT_KEY = 'update';

/**
 * The shared root and the authorised model, for the Client half and for diagnostics.
 *
 * `model` is the one field on this row that is not a switch: it is **准用 — authorised**. The
 * bundle runs nothing on a model nobody chose, so an empty value is a real state and not a
 * missing one, and `agent-api` refuses with `model_not_selected` while it holds. A silent
 * default would be a model the user did not authorise, which is the failure this field exists
 * to make impossible.
 *
 * The pair is stored as two flat strings rather than a nested `{ provider, model }` object
 * because the profile patch is read by people and two sibling keys are what a person can edit
 * by hand without guessing at indentation.
 */
export const Config = schema
  ? schema.object({
      root: schema
        .string()
        .description("The shared Newmark user root. Empty means Newmark's own path, ~/.Newmark.")
        .default(''),
      compose: schema
        .boolean()
        .description(
          'Load the MemoryLab and ComputerUse components from inside this row instead of ' +
            'declaring them as separate Loader rows. On by default: this is how the bundle ships.',
        )
        .default(true),
      model: schema
        .string()
        .description(
          'The model id this bundle is authorised to run, chosen on the plugin config page from the ' +
            'models currently available in DSH. Empty means nothing is authorised, and agent-api ' +
            'refuses rather than substituting a default.',
        )
        .default(''),
      reasoningEffort: schema.string().description('DSH reasoning effort ID for this approved model. Empty uses provider defaults.').default(''),
      modelProvider: schema
        .string()
        .description('The provider route the authorised model belongs to, e.g. deepseek-official.')
        .default(''),
      newMateWatchRoot: schema.string().description('Opt-in directory for NewMate shallow file-change measurement; empty disables background observation.').default(''),
      /*
       * The startup auto-update switch. Off by default: installing software without being asked is
       * a decision the user makes once, here, and never a default this bundle assumes for them.
       * On, it means exactly what `lib/auto-update.js` documents — one silent check per process,
       * a staged install, and no restart.
       */
      autoUpdate: schema
        .boolean()
        .description(
          'On every start, silently check npm for a newer newmark2dsh and install it without ' +
            'restarting: no dialog, no message, and the update takes effect the next time the user ' +
            'restarts DSH. Off by default.',
        )
        .default(false),
    })
  : undefined;

export const name = 'newmark-core';

// ## What this row injects, and why exactly this
//
// `webServer` is the one route this bundle owns — the two composed switches and the model
// selection. Nothing here reads or writes the profile patch any more: the preset switch that
// did is gone, and with it the need for `profileContext`. (That service was injected for
// exactly one purpose — naming `<profile>/cordis.patch.yml` so the switch could write
// `agent-preset-registry`'s `selectedDefault` without guessing a path — and an unused
// injection is a dependency that can only stall the row.)
//
// `configEditor` was injected here once, and was used WRONG: it toggled the Dev preset by
// writing `disabled` inside the row's *config*, where no plugin Config has such a field — so
// the write was accepted, persisted, and did nothing at all. That dead switch is deleted
// rather than repaired; the incident is kept in the record because it is the difference
// between a write that lands and one that looks like it did.
//
// It is injected again now, for the purpose it actually has: it writes a row's **config**, and
// choosing the bundle's model changes exactly that. Even so it is read through `ctx.get(...)`
// rather than as `ctx.<service>`: this row must stay mountable in a profile whose config editor
// is absent (the base patch disables that row when there is no `profileContext`), and a hard
// read of a service that is not there is a throw, not a `undefined`.
//
// `loader` is deliberately NOT injected either. `configEditor.edit(entry, change)` needs the
// row's own Loader entry, which `ctx.fiber.entry` carries — the Loader itself puts it there
// (`cordis-plugin-loader/lib/index.js:52` reads `ctx.fiber.entry`, and
// `dsh-agent-default-model/lib/index.js:54` takes the same route to the same editor).
//
// Kept as a note because the failure Cordis causes here is worth recognising: Cordis
// THROWS on reading a service property that was not declared in `inject`, so there is
// no such thing as defensive access — the property read itself is the throw. A guard
// around the *call* did not help, because the throw happened one line earlier, at the
// read, escaped the route handler, and ended the Host process with exit code 1.
export const inject = ['tools', 'workingDirectory', 'webServer'];

/**
 * The components this row loads itself. Paths, so nothing has to resolve packages.
 *
 * Each entry carries the config its component's own row used to receive from the patch,
 * so composing changes how a component is loaded and not what it is configured with.
 */
const COMPONENTS = {
  memoryLab: {
    load: () => import('./components/memorylab/index.js'),
    // `judgementTimeoutMs` is the bound on the judgement half of 重建索引 — the run of the agent
    // core the button now drives — and it is stated here for the same reason agent-api's
    // `timeoutMs` is: the app's real numbers belong where the component is composed. The
    // deterministic half beside it takes milliseconds; this is the part that takes turns.
    config: (root, source = {}) => ({ root, language: 'auto', reindexOnRender: true, judgementTimeoutMs: 300000, locale: source?.locale }),
  },
  computerUse: {
    load: () => import('./components/computeruse/index.js'),
    // `root` reaches this component for ONE reason: its failures are written to the same
    // `<root>/errors.jsonl` the store sits beside. It owns no store, so before this it had no
    // root at all — and a backend failure would have gone wherever the convention pointed
    // rather than wherever the user pointed the bundle.
    config: (root) => ({ root, leaseTtlMs: 120000 }),
  },
  agentApi: {
    load: () => import('./components/agent-api/index.js'),
    config: (root) => ({ root, workspace: '', timeoutMs: 120000, maxSteps: 8 }),
  },
  newMate: {
    load: () => import('./components/newmate/index.js'),
    config: (root, source = {}) => ({ root, watchRoot: source.newMateWatchRoot || '' }),
  },
  heartBeat: {
    load: () => import('./components/heartbeat/index.js'),
    config: (root) => ({ root }),
  },
};

/**
 * The composed components, by name.
 *
 * The value is whatever ctx.plugin returns - a fiber in Cordis - and disposing it is
 * what unloads the component. Keeping it is the difference between a switch that works
 * and a switch that only looks like one.
 */
const composed = new Map();

/** The page global each component publishes, which is how its state is observed. */
const COMPONENT_GLOBALS = {
  memoryLab: '__NEWMARK_MEMORYLAB__',
  computerUse: '__NEWMARK_COMPUTERUSE__',
  agentApi: '__NEWMARK_AGENTAPI__',
  newMate: '__NEWMARK_NEWMATE__',
  heartBeat: '__NEWMARK_HEARTBEAT__',
};

export function apply(ctx, config) {
  if (process.platform === 'win32') installOfficialCuOverlay(ctx);
  const hostLocale = createHostLocale(ctx);
  const root = resolveRoot(config);
  const restart = () => {
    if (!service.heartBeat) throw Error(hostLocale.pick('heartBeat 组件未启用，无法交托更新后重启任务', 'heartBeat component is disabled; cannot schedule post-update restart'));
    return service.heartBeat;
  };

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: '/newmark-core/update',
    handler: async (req, res) => {
      let status = 200, body;
      try {
        if (req.method === 'GET') body = await latestCore(globalThis.fetch, hostLocale.current());
        else if (req.method === 'POST') {
          if (req.headers['x-newmark-restart'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') throw Error(hostLocale.pick('重启请求来源无效', 'Invalid restart request origin'));
          let raw = '';
          for await (const chunk of req) {
            raw += chunk;
            if (raw.length > 2048) throw Error(hostLocale.pick('重启请求过大', 'Restart request payload too large'));
          }
          const input = JSON.parse(raw);
          if (input.action === 'prepare') body = await restart().prepare(input.version);
          else if (input.action === 'restart') {
            // The helper announces readiness before this response can be written, so a client that
            // times out while we wait leaves a launched-but-unacknowledged restart behind: the
            // close handler used to be registered only AFTER the await, so it never ran and the
            // controller stayed in `starting` forever (measured 2026-10-26: the next prepare
            // answered 502 "DSH 正在重启" until the process was restarted by hand).
            let cancelled = false;
            const onClose = () => { if (!res.writableFinished) cancelled = true; };
            res.once('close', onClose);
            const helper = await restart().restart(input.ticket, true);
            res.removeListener('close', onClose);
            if (cancelled) { helper.cancel(); throw Error(hostLocale.pick('重启响应未送达，DSH 保持运行', 'Restart response was not delivered; DSH remains running')); }
            res.once('finish', helper.commit);
            res.once('close', () => { if (!res.writableFinished) helper.cancel(); });
            body = { ok: true, restarting: true };
          } else throw Error(hostLocale.pick('未知重启操作', 'Unknown restart action'));
        } else { status = 405; body = { ok: false, error: 'method_not_allowed' }; }
      } catch (error) { status = 502; body = { ok: false, error: String(error?.message || error) }; }
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    },
  }), 'newmark-core-update-discovery');

  /**
   * The bundle's failure log, from the SAME resolved root as the store.
   *
   * The user's instruction is 所有失败行为都要在.Newmark保存报错打印 — every failure saved into
   * `.Newmark` AND printed — and the core row owns two of the failures that must reach it: the
   * model write and the preset switch. Both are failures of THIS row, in a file this row owns,
   * so neither is MemoryLab's to record. `lib/errors.js` says how the line is shaped and why the
   * path is derived rather than written down; what matters here is that `record()` never throws,
   * so no branch below has to guard its call.
   */
  const failures = createErrorLog({ root, logger: ctx.logger });

  /**
   * The effective config, read at the moment of the read.
   *
   * `ctx.fiber.entry.options.config` is the same object the Loader handed this `apply()`, and
   * it is the object `configEditor.edit` mutates in place through `resolveConfig` before it
   * writes the file (`dsh-config-editor/lib/index.js:83`). Reading it lazily is what makes the
   * model accessor answer the NEW selection the instant the panel writes one, rather than the
   * selection this `apply()` was called with; the `config` argument is the fallback for a
   * context with no Loader entry above it (a harness, a hand-mounted row).
   */
  const liveConfig = () => ({ ...(ctx.fiber?.entry?.options?.config ?? config ?? {}), locale: () => hostLocale.current() });

  /**
   * Read an optional service, without requiring it.
   *
   * Guards BOTH cases with one expression: a service nobody provided (for which Cordis's own
   * `ctx.get` is documented to answer `undefined` — `@deepseek-ai/cordis/lib/index.js:755-765`),
   * and a context with no `get` at all — a harness, or a row mounted by hand. `ctx.get('llm')`
   * on such a context throws `ctx.get is not a function`, and inside a route handler that throw
   * ends the Host process rather than the request.
   */
  const maybe = (name) => (typeof ctx.get === 'function' ? ctx.get(name) : undefined);

  /**
   * The shared service this row provides to its composed components.
   *
   * **Provided BEFORE the compose loop**, so that a component mounted by this row can read it
   * while its own `apply()` runs: Cordis resolves a service by walking up the consumer's fiber
   * ancestry, and a child mounted first would look for a service that does not exist yet and
   * stay at `waiting for service` for ever.
   *
   * It carries two things and deliberately no more:
   *
   *   `root()`   the shared Newmark user root, so a component cannot place its own store or
   *              its own run workspace somewhere the user did not choose.
   *   `model()`  **the model the user authorised for this bundle** — `{ provider, model,
   *              reasoningEffort? }`, or `{}` when nothing is authorised. A method, not a
   *              value, so a read after the panel writes answers the new model. A component
   *              that needs a model reads this one selection; there is no second place to
   *              choose one, which is why `agent-api` has no `model` config field.
   *
   * Reading `{}` is a real answer and not a missing one: it means nothing has been authorised
   * yet, and the consumer is expected to refuse rather than invent a default.
   */
  const service = {
    root: () => root,
    locale: () => hostLocale.current(),
    setLocale: (value) => hostLocale.setClientLocale(value),
    [CORE_MODEL_ACCESSOR]: () => {
      const selection = normaliseSelection({
        provider: liveConfig().modelProvider,
        model: liveConfig().model,
        reasoningEffort: liveConfig().reasoningEffort,
      });
      if (!selection.ok) return {};
      return {
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
      };
    },
  };
  if (typeof ctx.provide === 'function') ctx.provide(CORE_SERVICE, service);

  /** Dispose a composed component, which unregisters its tools. */
  const unmount = (name) => {
    const fiber = composed.get(name);
    composed.delete(name);
    try {
      fiber?.dispose?.();
    } catch (error) {
      ctx.logger?.warn?.(
        'newmark-core: ' + name + ' did not unmount cleanly: ' + (error?.message ?? error),
      );
      // A component that will not unmount is a failure of this row's composition, not a
      // refusal by a caller: its tools may still be registered while the panel says it is off.
      failures.record({
        where: 'core/compose',
        code: 'unmount_failed',
        message: `the ${name} component did not unmount cleanly: ${describeError(error)}`,
        detail: causeChain(error),
        fields: { component: name },
      });
    }
    return fiber !== undefined;
  };

  /** Compose a component that is not currently mounted. */
  const mount = (name) => {
    if (composed.has(name) || config?.compose !== true) return false;
    const component = COMPONENTS[name];
    if (!component) return false;
    component
      .load()
      .then((module) => {
        if (!composed.has(name)) composed.set(name, ctx.plugin(module, component.config(root, liveConfig())));
      })
      .catch((error) => {
        ctx.logger?.error?.(
          'newmark-core: ' + name + ' failed to compose: ' + (error?.message ?? error),
        );
        // The component named in the panel never loads, so every tool it owns is missing. The
        // row says so in the log as well as in the host log: a switch that silently did nothing
        // is the failure this record exists for.
        failures.record({
          where: 'core/compose',
          code: 'compose_failed',
          message: `the ${name} component failed to compose: ${describeError(error)}`,
          detail: causeChain(error),
          fields: { component: name },
        });
      });
    return true;
  };

  /**
   * A same-origin control surface for this bundle own config page.
   *
   * Reading is a plain GET. Switching is a POST carrying component and enabled, which is
   * the only write this bundle accepts: it changes which of its own components are
   * loaded, or the enablement of its own preset row, and nothing else. It never touches
   * the shared user store.
   */
  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'exact',
        path: '/newmark-core/components',
        handler: async (req, res) => {
          // A route handler runs with no caller above it to catch anything, so an
          // exception thrown here does not become a failed request — it takes the whole
          // Host process down. That is exactly what happened: reading the shell's config
          // editor threw, the throw escaped this handler, and DSH Desktop reported
          // "运行会话的后台服务已停止，退出码 1". Every path below is guarded so the worst
          // case is a 500 the panel can display.
          //
          // `await` is safe on a plain value, so one guard serves both the synchronous reads
          // and the asynchronous one (the model catalogue is awaited). A rejected promise is
          // caught here too, which a bare `try` around a synchronous call would not do.
          //
          // ONE ANSWER PER REQUEST, enforced rather than assumed. `send` is called from the
          // GET body AND from every branch of the POST body, and those branches used to sit
          // inside one synchronous listener where a second call was impossible. The listener is
          // `async` now, so it is possible: writing a second response to a finished one is at
          // best silently dropped and at worst throws ERR_STREAM_WRITE_AFTER_END *inside a
          // route handler*, which is the failure mode that ends the Host process. So the first
          // answer wins and any later one is refused and logged — the caller still gets the
          // answer it was owed, and the attempt is visible instead of fatal.
          let answered = false;
          const send = (status, body) => {
            if (answered) {
              ctx.logger?.warn?.(
                'newmark-core: refused a second response on the control route; the first answer already went out',
              );
              return false;
            }
            answered = true;
            res.writeHead(status, {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            });
            res.end(JSON.stringify(body));
            return true;
          };

          /**
           * Run one read, and turn a throw into the 500 the panel can display.
           *
           * `await` is safe on a plain value, so this one guard serves both the synchronous
           * reads and the asynchronous catalogue. A rejected promise is caught too, which a
           * bare `try` around a synchronous call would not do.
           */
          const safe = async (body) => {
            try {
              return await body();
            } catch (error) {
              ctx.logger?.warn?.('newmark-core: control route failed: ' + (error?.message ?? error));
              send(500, { ok: false, error: 'handler_failed', detail: String(error?.message ?? error) });
              return undefined;
            }
          };

          /**
           * The available models and the authorised one, read HOST-side (see `lib/model-selection.js`).
           *
           * One read, one answer, no second channel: the panel renders its `<select>` from
           * this and from nothing else, so the list it shows and the selection it shows are
           * read at the same instant and cannot disagree.
           *
           * `selectedListed` is a THREE-state answer and the panel renders all three:
           * `true` it is in the list, `false` it was enumerated and is gone (the provider
           * dropped it, the credentials lapsed, the route was retired), `null` its provider
           * could not be enumerated at all. The third state is not decoration: reporting
           * "gone" because a listing endpoint was down would be this half inventing a fact,
           * and reporting a stale selection as fine is the failure the panel exists to show.
           */
          const modelState = async () => {
            const selection = service[CORE_MODEL_ACCESSOR]();
            try {
              // `agentDefaultModel` is read as a reference point and never as the bundle's
              // model; it is optional because a profile may not have the service.
              const defaults = maybe('agentDefaultModel');
              const defaultSelection =
                typeof defaults?.currentSelection === 'function' ? defaults.currentSelection() : undefined;
              const catalog = await enumerateModelCatalog(maybe('llm'), { defaultSelection });
              const resolved = resolveSelection(selection, catalog);
              return {
                ok: catalog.ok,
                ...(catalog.ok ? {} : { error: 'catalog_unavailable', detail: catalog.reason }),
                // What the agent-api component will read this instant, because it reads the
                // same accessor — so the panel and the run cannot be looking at two models.
                selected: resolved.selected,
                reasoningEffort: selection.reasoningEffort || '',
                reasoning: resolved.selectedListed ? await modelEfforts(maybe('llm'), selection.provider, selection.model) : null,
                selectedListed: resolved.selectedListed,
                defaultSelection: catalog.defaultSelection.ok ? catalog.defaultSelection : null,
                models: catalog.models,
                groups: catalog.groups,
                failures: catalog.failures,
                routableProviders: catalog.routableProviders,
                editable: typeof maybe('configEditor')?.edit === 'function' && ctx.fiber?.entry !== undefined,
                component: MODEL_COMPONENT_KEY,
              };
            } catch (error) {
              return {
                ok: false,
                error: 'catalog_failed',
                detail: String(error?.message ?? error),
                selected: normaliseSelection({ provider: selection?.provider, model: selection?.model }).ok
                  ? { provider: selection.provider, model: selection.model }
                  : null,
                selectedListed: null,
                models: [],
                groups: [],
                failures: [],
                routableProviders: [],
                component: MODEL_COMPONENT_KEY,
              };
            }
          };

          /**
           * The startup auto-update's own state, as the 版本管理 card renders it.
           *
           * Three facts and no fourth: whether the switch is ON (the row's live config, so the page
           * cannot show a default as if it were the persisted value), whether it CAN be written
           * (an editor and a Loader entry, the same precondition the model write states), and the
           * receipt of the last startup check. The receipt is what makes a silent feature
           * verifiable at all: without it "it updated quietly" and "it never ran" look identical.
           */
          const updateState = () => ({
            autoUpdate: liveConfig().autoUpdate === true,
            editable:
              typeof maybe('configEditor')?.edit === 'function' && ctx.fiber?.entry !== undefined,
            state: readAutoUpdateState(root),
            // The last time the profile's pnpm release-age entry had to be narrowed to this
            // package. Rendered only when a repair actually happened, because that is the only
            // case in which the user has something to check.
            releaseAge: (() => {
              try { return releaseAgeState.read().last ?? null; } catch { return null; }
            })(),
          });

          if (req.method === 'GET') {
            if (new URL(req.url || '/', 'http://localhost').searchParams.get('view') === 'newMate') { send(200, {ok:true,locale:hostLocale.current(),newMate:readNewMateSettings(root)}); return; }
            // The preset is not a composed component, so its state is read from the
            // profile patch rather than from `composed`. Its key is the constant the POST
            // branch below compares against and the client row sends, spelled once.
            //
            // The answer is built in ONE guarded body and the model catalogue is awaited
            // inside it, so the switches and the model are read together. `modelState()`
            // reports its own failure rather than throwing: a page that cannot list models
            // must still be able to switch a component off.
            send(
              200,
              (await safe(async () => ({
                ok: true,
                locale: hostLocale.current(),
                newMate: readNewMateSettings(root),
                compose: config?.compose === true,
                components: [
                  ...Object.keys(COMPONENTS).map((name) => ({
                    name,
                    mounted: composed.has(name),
                    global: COMPONENT_GLOBALS[name],
                  })),
                ],
                [MODEL_COMPONENT_KEY]: await modelState(),
                update: updateState(),
              }))) ?? { ok: false, error: 'handler_failed' },
            );
            return;
          }

          if (req.method !== 'POST') {
            send(405, { ok: false, error: 'method_not_allowed' });
            return;
          }

          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 4096) req.destroy();
          });
          req.on('end', async () => {
            let parsed;
            try {
              parsed = JSON.parse(body || '{}');
            } catch {
              send(400, { ok: false, error: 'invalid_json' });
              return;
            }
            const name = String(parsed.component || '');
            const wanted = parsed.enabled === true;
            if (name === 'newMate' && Object.hasOwn(parsed, 'sizeMultiplier')) {
              try { send(200, {ok:true,newMate:writeNewMateSettings(root,parsed.sizeMultiplier)}); }
              catch(error) { send(400,{ok:false,error:error.message}); }
              return;
            }

            // There is no preset branch here, and its absence is the design. The plugin
            // config page switches the components this bundle COMPOSES; which preset a new
            // task starts in is a value in the patch layers
            // (`agent-preset-registry`'s `selectedDefault`), and a plugin's config page does
            // not rewrite the user's profile.
            //
            // The branch that used to sit here wrote exactly that field, through
            // `lib/preset-row.js`. Three mechanisms died on it and are recorded in
            // `verify-preset-patch.mjs`'s history: a `disabled` written inside a row's
            // *config* (accepted, persisted, inert), an id-targeted `disabled: true` on the
            // declaring row, and a client that sent `presetDev` to a route comparing
            // `preset-dev` — a silent no-op that wrote nothing and logged nothing. The row is
            // gone, the route no longer answers that key, and the value is whatever the patch
            // layers say.
            //
            // ---------------------------------------------------------------- the model ---
            //
            // Choosing the bundle's model changes the CORE ROW'S CONFIG, and
            // `configEditor.edit(row, change)` is the mechanism whose actual purpose that is:
            // it writes a row's `config`, and this changes exactly that. (It was the WRONG
            // mechanism for the preset switch, where the target was the row's *enabled state*
            // — a `disabled` key landed inside the config object, where no plugin Config has
            // such a field, and was accepted and did nothing. Same call; the target is what
            // differed, and that history must not make this one look wrong.)
            //
            // Tested before COMPONENTS, like the model's own key requires, because `model` is
            // not a component key. It is compared against MODEL_COMPONENT_KEY, the key the GET
            // publishes and the client row sends.
            if (name === MODEL_COMPONENT_KEY) {
              const provider = typeof parsed.provider === 'string' ? parsed.provider.trim() : '';
              const model = typeof parsed.model === 'string' ? parsed.model.trim() : '';
              const effort = parsed.reasoningEffort ?? '';
              if (typeof effort !== 'string' || (effort && !(await modelEfforts(maybe('llm'), provider, model))?.efforts.some(e => e.id === effort))) {
                send(400, { ok: false, component: MODEL_COMPONENT_KEY, error: 'unsupported_reasoning_effort' });
                return;
              }
              const entry = ctx.fiber?.entry;
              const configEditor = maybe('configEditor');

              if (!provider || !model) {
                send(400, {
                  ok: false,
                  component: MODEL_COMPONENT_KEY,
                  error: 'model_required',
                  detail: 'a model is chosen as a provider route and a model id, and neither may be empty',
                });
                return;
              }
              if (entry === undefined || typeof configEditor?.edit !== 'function') {
                // 501, not a guess: with no row entry or no editor there is nothing to write
                // through, and a second write path to the profile patch would be a second
                // place where the same value can be wrong.
                send(501, {
                  ok: false,
                  component: MODEL_COMPONENT_KEY,
                  error: 'config_editor_unavailable',
                  detail:
                    'this row has no Loader entry, or the configEditor service is not reachable from this ' +
                    'scope, so the model cannot be persisted; nothing was written and no path is guessed',
                });
                return;
              }

              const outcome = await safe(async () => {
                // The catalogue is consulted BEFORE the write, for the reason the design
                // says: a selection that is not currently available fails at run time, and
                // the whole point of choosing here is that it cannot. A catalogue that could
                // not be READ is not evidence, so it does not block the write — refusing to
                // persist a model because a listing endpoint was down would be this half
                // inventing a fact.
                const catalog = await enumerateModelCatalog(maybe('llm'), {});
                if (catalog.ok && !selectionIsListed(catalog, provider, model)) {
                  return {
                    status: 400,
                    body: {
                      ok: false,
                      component: MODEL_COMPONENT_KEY,
                      error: 'model_not_listed',
                      detail: `DSH does not currently list ${provider}/${model}, so it cannot be authorised`,
                      routableProviders: catalog.routableProviders,
                      failures: catalog.failures,
                    },
                  };
                }

                // The value is written to the file by the editor, and the receipt must carry
                // what was PERSISTED rather than what was requested — so the row's config is
                // read back. It has to be read back AFTER the edit, and that ordering is the
                // whole bug this replaced.
                //
                // The object captured BEFORE the edit is not the object the editor updates.
                // `configEditor.edit` resolves the config through the row's fiber, so
                // `entry.options.config` is REPLACED rather than mutated in place; a reference
                // taken before the call keeps pointing at the pre-edit object, `live.model`
                // stays undefined, and the receipt says "the write did not take: the row's
                // config still holds /" — printing two empty strings around a slash — for a
                // write that had in fact taken. The patch file carried
                // `model: deepseek-flash, modelProvider: deepseek-official` the whole time.
                //
                // That is the same class of defect as the `memory_lab_reindex` output-boundary
                // bug fixed in 0.2.2: an operation that SUCCEEDED, reported to the caller as a
                // failure. A caller's natural response to a failed write is to write again.
                //
                // The two ways this write can genuinely fail are recorded as they happen, and
                // neither is inferred from the receipt afterwards: an edit that THREW is a
                // `write_failed`, and an edit that returned but did not take is a
                // `write_not_verified`. The refusal that comes before either — a model DSH does
                // not list, no editor, no row entry — is a NO, reported to the panel, and
                // deliberately not a failure of the write, because nothing was written and
                // nothing was attempted.
                try {
                  await configEditor.edit(entry, (current) => ({
                    ...current,
                    model,
                    modelProvider: provider,
                    ...(effort || current.reasoningEffort ? { reasoningEffort: effort } : {}),
                  }));
                } catch (error) {
                  failures.record({
                    where: 'core/model-write',
                    code: 'write_failed',
                    message: `configEditor.edit threw while writing ${provider}/${model}: ${describeError(error)}`,
                    detail: causeChain(error),
                    fields: { component: MODEL_COMPONENT_KEY, provider, model },
                  });
                  // Re-thrown so the route's own guard still answers the 500 it always did: the
                  // record is an addition to the report, never a replacement for it.
                  throw error;
                }
                const live = entry.options.config ?? {};
                const persisted = normaliseSelection({
                  provider: live.modelProvider,
                  model: live.model,
                });
                const ok = persisted.ok && persisted.provider === provider && persisted.model === model && (live.reasoningEffort || '') === effort;
                const result = {
                  ok,
                  component: MODEL_COMPONENT_KEY,
                  // The receipt carries the state READ BACK, not the request.
                  provider: persisted.provider,
                  model: persisted.model,
                  detail: ok
                    ? `${persisted.provider}/${persisted.model} is persisted in this row's config`
                    : `the write did not take: the row's config still holds ` +
                      `${String(live.modelProvider ?? '')}/${String(live.model ?? '')}`,
                };
                if (!ok) {
                  // The write returned without complaint and the file does not agree. This is
                  // the failure path 0.2.4's stale read made it impossible to reach honestly, so
                  // it is recorded from the read-back rather than from the intent.
                  failures.record({
                    where: 'core/model-write',
                    code: 'write_not_verified',
                    message: `the model write did not take: the row's config reads ${String(live.modelProvider ?? '')}/${String(live.model ?? '')}`,
                    detail: result.detail,
                    fields: {
                      component: MODEL_COMPONENT_KEY,
                      provider,
                      model,
                      readBack: `${String(live.modelProvider ?? '')}/${String(live.model ?? '')}`,
                    },
                  });
                }
                return { status: ok ? 200 : 400, body: result };
              });
              if (outcome === undefined) return;
              ctx.logger?.info?.(
                `newmark-core: ${MODEL_COMPONENT_KEY} ${outcome.body.ok === true ? 'set to ' + outcome.body.provider + '/' + outcome.body.model : 'FAILED ' + String(outcome.body.error ?? outcome.body.detail)}`,
              );
              // The answer carries the state read back through the same reader the GET uses,
              // so one reader serves both halves and the panel cannot disagree with itself.
              send(outcome.status, { ...outcome.body, [MODEL_COMPONENT_KEY]: await modelState() });
              return;
            }

            // ------------------------------------------------------- the auto-update ---
            //
            // One boolean, written through the same `configEditor.edit` the model write uses and
            // read back the same way. Three refusals come before any write and each is named: a
            // request that is not a boolean is a caller error (400), and no editor or no Loader
            // entry means there is nowhere to persist it (501) — never a second write path to the
            // profile patch, which is how one value ends up with two authors.
            if (name === UPDATE_COMPONENT_KEY) {
              if (typeof parsed.autoUpdate !== 'boolean') {
                send(400, {
                  ok: false,
                  component: UPDATE_COMPONENT_KEY,
                  error: 'auto_update_required',
                  detail: 'the auto-update switch is a boolean, and nothing else is accepted',
                });
                return;
              }
              const wanted = parsed.autoUpdate;
              const entry = ctx.fiber?.entry;
              const configEditor = maybe('configEditor');
              if (entry === undefined || typeof configEditor?.edit !== 'function') {
                send(501, {
                  ok: false,
                  component: UPDATE_COMPONENT_KEY,
                  error: 'config_editor_unavailable',
                  detail:
                    'this row has no Loader entry, or the configEditor service is not reachable from ' +
                    'this scope, so the switch cannot be persisted; nothing was written',
                });
                return;
              }
              const outcome = await safe(async () => {
                try {
                  await configEditor.edit(entry, (current) => ({ ...current, autoUpdate: wanted }));
                } catch (error) {
                  failures.record({
                    where: 'core/auto-update-write',
                    code: 'write_failed',
                    message: `configEditor.edit threw while writing autoUpdate=${wanted}: ${describeError(error)}`,
                    detail: causeChain(error),
                    fields: { component: UPDATE_COMPONENT_KEY, autoUpdate: wanted },
                  });
                  throw error;
                }
                // Read back, never echo: the editor resolves the config through the row's fiber and
                // REPLACES the object, so the only honest answer is what the row holds now.
                const live = entry.options.config ?? {};
                const persisted = live.autoUpdate === true;
                const ok = persisted === wanted;
                if (!ok) {
                  failures.record({
                    where: 'core/auto-update-write',
                    code: 'write_not_verified',
                    message: `the auto-update write did not take: the row's config reads autoUpdate=${String(live.autoUpdate)}`,
                    detail: `requested ${wanted}, read back ${String(live.autoUpdate)}`,
                    fields: { component: UPDATE_COMPONENT_KEY, autoUpdate: wanted },
                  });
                }
                return {
                  status: ok ? 200 : 400,
                  body: {
                    ok,
                    component: UPDATE_COMPONENT_KEY,
                    autoUpdate: persisted,
                    detail: ok
                      ? `autoUpdate=${persisted} is persisted in this row's config`
                      : `the write did not take: the row's config still holds autoUpdate=${String(live.autoUpdate)}`,
                  },
                };
              });
              if (outcome === undefined) return;
              send(outcome.status, { ...outcome.body, update: updateState() });
              return;
            }

            if (!COMPONENTS[name]) {
              send(400, { ok: false, error: 'unknown_component', component: name });
              return;
            }
            const changed = wanted ? mount(name) : unmount(name);
            ctx.logger?.info?.(
              'newmark-core: ' + name + (wanted ? ' composed' : ' unmounted') + (changed ? ' (changed)' : ' (no change)'),
            );
            send(200, {
              ok: true,
              component: name,
              enabled: wanted,
              mounted: composed.has(name) || wanted,
              changed,
            });
          });
        },
      }),
    'newmark-core-component-controls',
  );

  ctx.logger?.info?.(`newmark-core: core component active, root=${root}, platform=${process.platform}`);

  // Composed rather than declared: one Loader row means the plugin card shows one row,
  // so nothing in the UI has to render a module path. The components are ordinary ESM
  // imports of files that ship inside this package, so no package manager has to
  // resolve anything and the profile needs no state of its own.
  if (config?.compose === true) {
    // Workspace RAG active tools are global to every preset/session: only the passive
    // push and mandatory closing hook are preset-scoped (components/workspace-rag).
    for (const definition of createWorkspaceRagToolDefinitions({
      workingDirectory: ctx.workingDirectory,
      logger: ctx.logger,
    })) {
      ctx.effect(
        () => ctx.tools.register(definition),
        'newmark-workspace-rag-tool-' + definition.name,
      );
    }
    for (const [name, component] of Object.entries(COMPONENTS)) {
      ctx.effect(
        () => {
          let cancelled = false;
          component
            .load()
            .then((module) => {
              if (cancelled) return;
              composed.set(name, ctx.plugin(module, component.config(root, liveConfig())));
            })
            .catch((error) => {
              ctx.logger?.error?.(
                'newmark-core: ' + name + ' failed to compose: ' + (error?.message ?? error),
              );
              // The same failure `mount()` records, reached by the other path: the row's
              // opening composition rather than a switch. One `where`, one `code`, because it
              // is one thing that went wrong.
              failures.record({
                where: 'core/compose',
                code: 'compose_failed',
                message: `the ${name} component failed to compose: ${describeError(error)}`,
                detail: causeChain(error),
                fields: { component: name },
              });
            });
          return () => {
            cancelled = true;
            unmount(name);
          };
        },
        'newmark-compose-' + name,
      );
    }
  }

  /**
   * The startup auto-update, wired to the switch the 版本管理 card writes.
   *
   * What this effect deliberately does NOT do is as important as what it does:
   *
   *   - **It never restarts.** `lib/core-restart.js` is not imported here. The install is staged
   *     and the running process keeps the version it booted with, which is what 等待用户重启 means.
   *   - **It never tells anyone.** No page event, no message, no proactive turn. The receipt in
   *     `<root>/core/auto-update.json` is the only artefact, and the config page reads it only
   *     when the user opens that page.
   *   - **It never runs twice in one process.** The loader re-applies this row every time its
   *     config is written — including the write the switch itself performs — so "once per start"
   *     has to be a fact about the process. `runAutoUpdate` enforces it from the receipt's `pid`.
   *   - **It never blocks the boot.** The check is scheduled and not awaited, so a registry that
   *     takes 20 s to answer delays nothing the user is waiting for.
   *
   * The delay is not politeness: this row is composed of five components mounted by dynamic
   * import, and replacing the package directory while those imports are still landing is the
   * window that produced an empty bundle directory in 0.3.71. Three seconds is enough for the
   * mount to finish on this machine and invisible to a user.
   */
  /**
   * The profile's pnpm release-age entry, ensured from this package's own location.
   *
   * pnpm 11 checks EVERY lockfile entry against `minimumReleaseAge` — including on the frozen
   * installs the host runs — so a release of this bundle that is younger than the waiting period
   * makes every other install in the same profile fail, DSH's own update included. MEASURED
   * 2026-11-19 on this machine: a copy of the live profile failed with
   * `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` naming `newmark2dsh@0.3.84` and `dsh-pighub@1.0.11`;
   * with this bundle's entry reduced to the bare package name, the same run named only the other
   * package. That is the whole point of `lib/release-age.js`: the exemption this bundle writes is
   * its own name, never another package's, and never the policy's waiting period.
   *
   * Run at mount (so a profile broken by an earlier release is repaired without the user running
   * pnpm by hand) and again immediately before this bundle installs itself (because that install
   * is what introduces the young entry).
   */
  const releaseAgeState = durableState(path.join(root, 'core', 'release-age.json'), { version: 1 });
  const ensureReleaseAge = async () => {
    const located = locateProfileDir(fileURLToPath(new URL('./', import.meta.url)));
    const answer = located.ok
      ? await ensureSelfExemption({ profileDir: located.dir })
      : { ok: false, reason: located.reason };
    const receipt = {
      ...answer,
      profileDir: located.ok ? located.dir : null,
      pid: process.pid,
      checkedAt: new Date().toISOString(),
    };
    /**
     * The receipt is written on EVERY pass, including one that changed nothing.
     *
     * MEASURED 2026-11-19, after the 0.3.85 restart: the file did not exist, because the pass found
     * the entry already correct and wrote nothing. That made "the mount-time check ran and found
     * the profile correct" and "the check never ran" the same observation — the exact blind spot a
     * receipt exists to remove. A write that fails is still only a receipt problem: a repair that
     * worked must not fail because its evidence could not be stored.
     */
    try { releaseAgeState.change((current) => { current.last = receipt; }); } catch { /* receipt only */ }
    if (answer.changed) {
      ctx.logger?.info?.(
        `newmark-core: profile ${RELEASE_AGE_KEY} now names ${SELF_PACKAGE} alone (removed ${(answer.removed ?? []).length} version-pinned entries); other packages' entries untouched`,
      );
    } else if (!answer.ok) {
      ctx.logger?.warn?.(`newmark-core: could not ensure the profile's ${RELEASE_AGE_KEY} entry: ${answer.reason}`);
    }
    return receipt;
  };

  ctx.effect(() => {
    void ensureReleaseAge().catch(() => {});
    return () => {};
  }, 'newmark-core-release-age');

  const installedCoreVersion = async (manager) => {
    if (typeof manager?.listBundles !== 'function') {
      return { version: '', reason: 'plugin_manager_unavailable' };
    }
    try {
      const list = await manager.listBundles();
      const entry = (Array.isArray(list) ? list : []).find((bundle) => bundle?.name === CORE_PACKAGE);
      return entry?.version
        ? { version: entry.version, availability: entry.availability }
        : { version: '', reason: 'bundle_not_listed' };
    } catch (error) {
      return { version: '', reason: String(error?.message ?? error) };
    }
  };

  ctx.effect(() => {
    // With the switch off nothing at all is scheduled: no timer, no network, no callback. A
    // feature that starts a timer on every mount and then decides to do nothing is silent only
    // in the sense that nobody was watching the process.
    if (liveConfig().autoUpdate !== true) return () => {};
    let cancelled = false;
    const timer = setTimeout(() => {
      void (async () => {
        // Read the switch at the moment of the check, not at apply time: the row's config is the
        // live object the editor replaces, so a switch turned off before the timer fires wins.
        if (liveConfig().autoUpdate !== true) return;
        const manager = maybe('pluginManager');
        const installed = await installedCoreVersion(manager);
        const receipt = await runAutoUpdate({
          root,
          enabled: true,
          installedVersion: installed.version,
          runningVersion: coreVersion(),
          // Whether it landed is answered by the disk, not by the manager's `application` word:
          // a pass running inside the plugin it replaces gets `failed` back from the manager's
          // apply step even when pnpm installed the new version correctly (measured 2026-11-10).
          installedAfter: async () => (await installedCoreVersion(maybe('pluginManager'))).version,
          install: async (latest) => {
            if (typeof manager?.installBundle !== 'function') {
              throw Error('pluginManager.installBundle 不可用，未执行静默更新');
            }
            // The exact published tarball names the release, but it does NOT exempt it from
            // pnpm's release-age policy: MEASURED 2026-11-19, a frozen install of exactly that
            // tarball failed with ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION. The exemption this
            // bundle is allowed to write is its own package name, and it is written here first.
            await ensureReleaseAge();
            return manager.installBundle(latest.tarball, {
              enabled: true,
              registry: latest.registry,
              requestId: randomUUID(),
            });
          },
          record: (failure) =>
            failures.record({
              where: 'core/auto-update',
              code: failure.code,
              message: failure.message,
              fields: failure.fields,
            }),
        });
        if (cancelled) return;
        // One line, only when something actually landed: a no-op start leaves its receipt and
        // nothing else, which is what silence has to mean if it is to mean anything.
        if (receipt.acted && receipt.ok) {
          ctx.logger?.info?.(
            `newmark-core: startup auto-update installed ${receipt.state?.to} (was ${receipt.state?.from}); waiting for a restart`,
          );
        }
      })().catch((error) => {
        ctx.logger?.warn?.('newmark-core: startup auto-update failed: ' + (error?.message ?? error));
      });
    }, AUTO_UPDATE_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, 'newmark-core-auto-update');

  ctx.effect(
    () =>
      ctx.webServer.tapIndex((html) => {
        const payload = {
          ok: true,
          role: 'core',
          root,
          locale: hostLocale.current(),
          platform: process.platform,
          generatedAt: new Date().toISOString(),
        };
        const script = `<script>window.${SNAPSHOT_GLOBAL}=${embedJson(payload)};</script>`;
        const at = html.indexOf('</head>');
        return at === -1 ? script + html : html.slice(0, at) + script + html.slice(at);
      }),
    'newmark-core-index-injection',
  );
}
