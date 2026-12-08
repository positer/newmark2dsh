/**
 * The one adapter between this package's call sites and the host tool registry.
 *
 * DSH 0.2.2 changed `tools.execute` from ONE call
 * (`{ callId, name, arguments, signal }`, returning a `ToolExecutionResult`)
 * to a raw BATCH
 * (`{ calls: [{ type: 'tool-call', id, name, arguments }], signal }`, returning
 * `{ results: [{ callId, result }], additionalContexts, concluded }`).
 *
 * Every host-side dispatch in this package used the old single-call shape, so on
 * 0.2.2 the registry rejected the input and the whole batch failed with
 * `Tool batch execution failed` before the tool ever ran — which is exactly how
 * NewMate's `agent_api_send` died at 87 ms with `turns: 0`.
 *
 * The result is unwrapped back to the single `ToolExecutionResult` the callers
 * already classify, so only the transport shape changes here.
 *
 * @param tools the registry (`ctx.tools`, or a captured `view.tools`)
 * @param call one call: `{ callId, name, arguments, signal, agent? }`
 * @returns the call's `ToolExecutionResult` (`{ isError, value, content, error }`)
 */
export function executeOneWithContexts(tools, call) {
  const { callId, name, signal, agent } = call;
  const args = call.arguments ?? {};
  const effectiveSignal = signal ?? new AbortController().signal;
  const block = { type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) };
  const input = { calls: [block], signal: effectiveSignal, ...(agent === undefined ? {} : { agent }) };
  return Promise.resolve(tools.execute(input)).then(
    (batch) => {
      const first = batch && Array.isArray(batch.results) ? batch.results[0] : undefined;
      if (!first) throw new Error(`tool batch returned no result for "${name}"`);
      return {
        result: first.result,
        additionalContexts: Array.isArray(batch?.additionalContexts) ? batch.additionalContexts : [],
      };
    },
    (error) => {
      if (error?.message === 'Tool batch execution failed' && error?.cause?.message) {
        const detailed = new Error(`${error.message} (${error.cause.message})`, { cause: error.cause });
        throw detailed;
      }
      throw error;
    },
  );
}

export function executeOne(tools, call) {
  return executeOneWithContexts(tools, call).then(({ result }) => result);
}

export function isRegistryUnavailable(error) {
  return error?.code === 'TOOL_REGISTRY_UNAVAILABLE' || error?.name === 'ToolRegistryUnavailableError';
}

/**
 * Safely look up one tool definition on `ctx.tools`.
 *
 * DSH 0.2.3 throws `ToolRegistryUnavailableError` (`TOOL_REGISTRY_UNAVAILABLE`) when a scope's
 * selected root registry is absent or unloaded; callers probing presence must treat that as
 * `undefined` rather than crashing.
 */
export function safeGetTool(tools, name, scope) {
  if (typeof tools?.get !== 'function') return undefined;
  try {
    return tools.get(name, scope);
  } catch (error) {
    if (isRegistryUnavailable(error)) return undefined;
    throw error;
  }
}

/**
 * Project the model-facing schema fields (`projectToolSchema` allowlist) from a `ToolDefinition`
 * or pass through an already-projected `ToolSchema`.
 */
function projectSchemaEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const { name, description, parameters, deferLoading } = entry;
  if (!name) return null;
  return {
    name,
    description,
    parameters,
    ...(deferLoading === true ? { deferLoading } : {}),
  };
}

/**
 * Probe whether the host tool registry has a readable catalog for `scope`.
 *
 * DSH 0.2.3 replaced `tools.schemas()` with `tools.getAll(scope)` and throws
 * `ToolRegistryUnavailableError` when no root tool registry is selected/loaded in `scope`.
 */
export function probeToolCatalog(tools, scope) {
  if (tools === undefined || tools === null) {
    return {
      ok: false,
      unavailableRoot: false,
      code: 'tools_unavailable',
      reason: 'the tools service is not reachable from this scope',
      schemas: [],
    };
  }
  if (typeof tools.getAll === 'function') {
    try {
      const definitions = tools.getAll(scope);
      const schemas = Array.isArray(definitions)
        ? definitions.map(projectSchemaEntry).filter(Boolean)
        : [];
      return { ok: true, unavailableRoot: false, code: '', reason: '', schemas };
    } catch (error) {
      if (isRegistryUnavailable(error)) {
        return {
          ok: false,
          unavailableRoot: true,
          code: 'tools_unavailable',
          reason: error?.message || 'the selected root tool registry is unavailable',
          schemas: [],
        };
      }
      throw error;
    }
  }
  if (typeof tools.schemas === 'function') {
    try {
      const raw = tools.schemas(scope);
      const schemas = Array.isArray(raw) ? raw.map(projectSchemaEntry).filter(Boolean) : [];
      return { ok: true, unavailableRoot: false, code: '', reason: '', schemas };
    } catch (error) {
      if (isRegistryUnavailable(error)) {
        return {
          ok: false,
          unavailableRoot: true,
          code: 'tools_unavailable',
          reason: error?.message || 'the selected root tool registry is unavailable',
          schemas: [],
        };
      }
      throw error;
    }
  }
  return {
    ok: false,
    unavailableRoot: false,
    code: 'catalog_unavailable',
    reason: 'the injected tools service has no getAll() or schemas() method',
    schemas: [],
  };
}

export function hasToolCatalog(tools, scope) {
  return probeToolCatalog(tools, scope).ok;
}

/** Read the same scoped definitions that the installed host can dispatch. */
export function readToolSchemas(tools, scope) {
  return probeToolCatalog(tools, scope).schemas;
}

/**
 * Determine whether an agent scope presents its tools as PTC (`run_code` only) or native.
 *
 * DSH 0.2.3 removed `tools.modeFor(agent)` when executors became root tool registries: a PTC
 * root (`PtcToolRegistry`) exposes only the single `run_code` entry from `getAll(agent)`.
 */
export function detectPresentation(tools, scope) {
  if (scope === undefined || scope === null) return 'global';
  if (typeof tools?.modeFor === 'function') {
    try {
      return tools.modeFor(scope) === 'ptc' ? 'ptc' : 'native';
    } catch {
      return 'native';
    }
  }
  const entries = readToolSchemas(tools, scope);
  if (entries.length === 1 && entries[0]?.name === 'run_code') return 'ptc';
  return 'native';
}
