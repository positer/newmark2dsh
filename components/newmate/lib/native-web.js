/**
 * Some preset registries omit the desktop host's web tools. Instantiate their
 * official definitions in a private registry, retaining the host's provider
 * selection. The bundled anonymous HTTP provider supplies fetch on hosts
 * where the Web service is outside the NewMate plugin scope.
 */
export async function createNativeWebFallback({ ctx, loadHostModule, logger }) {
  const native = await loadHostModule('dsh-tool-web').catch(() => null);
  if (typeof native?.apply !== 'function' || typeof native.Config !== 'function') return null;
  let standaloneHttp;
  return async (agent, route, direct) => {
    const web = ctx?.get?.('web') ?? ctx?.web;
    let service = web;
    if (!service) {
      standaloneHttp ??= loadHostModule('dsh-web-fetch-http').then((plugin) => {
        if (typeof plugin?.apply !== 'function' || typeof plugin.Config !== 'function') return null;
        let provider;
        plugin.apply({ web: { registerFetchProvider(value) { provider = value; } } }, plugin.Config({}));
        return provider && { fetch: provider.fetch.bind(provider), fetchReady: async () => provider.available() };
      }).catch(() => null);
      service = await standaloneHttp;
    }
    if (!service) return {};

    const registries = [];
    const readyChecks = [];
    const dispose = [];
    const view = {
      web: service,
      logger: logger ?? console,
      tools: { include(registry) { registries.push(registry); } },
      agents: { list: () => [] },
      systemPrompt: { getSectionOrder: () => 0, section() {} },
      on(event, handler) { if (event === 'agent/created') readyChecks.push(handler); },
      effect(fn) {
        const cleanup = fn();
        if (typeof cleanup === 'function') dispose.push(cleanup);
      },
    };
    try {
      const search = !direct.newmate_search && typeof service.search === 'function' && typeof service.searchReady === 'function';
      const fetch = !direct.newmate_fetch && typeof service.fetch === 'function' && typeof service.fetchReady === 'function';
      if (!search && !fetch) return {};
      native.apply(view, native.Config({ search, fetch, searchTimeoutMs: 60000 }));
      await Promise.all(readyChecks.map(check => check({ agent })));
      const output = {};
      for (const [alias, name] of [['newmate_search', 'web_search'], ['newmate_fetch', 'web_fetch']]) {
        const def = registries.map(registry => registry.get(name, agent)).find(Boolean);
        if (!def) continue;
        output[alias] = {
          name: alias,
          description: def.description,
          parameters: def.parameters,
          async execute(args, { signal } = {}) {
            const request = agent.session?.requestContext?.();
            if (route?.provider && route?.model && (request?.provider !== route.provider || request?.model !== route.model)) {
              agent.session?.append?.('request/context', { provider: route.provider, model: route.model });
            }
            const deadline = AbortSignal.timeout(def.timeoutMs);
            const callSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
            const value = await def.execute(args, { agent, signal: callSignal });
            return {
              __newmarkToolResult: true,
              outcome: { isError: false, value, content: def.output.render(args, value) },
              additionalContexts: [],
            };
          },
        };
      }
      return output;
    } finally {
      for (const cleanup of dispose.reverse()) cleanup();
    }
  };
}
