/**
 * Newmark Core — the **agent loop**, ported from Newmark's own agent kernel.
 *
 * ## Where this came from
 *
 * `DESKTOP/src/core/agentKernel/agent-loop.ts` (314 lines) — the lightest of Newmark's three
 * kernel files, and the only one small enough to be worth porting. `agentKernelRunner.ts`
 * (127 KB) and `conversationKernel.ts` (140 KB) were not read and are not represented here:
 * they are the desktop application's conversation machinery, and this component needs a
 * judgement, not a conversation.
 *
 * What was ported is the **structure and the contract**, not the file: the two entries, the
 * cycle, and the two seams. What was dropped is everything that exists only because Newmark
 * is an interactive desktop application. Everything dropped is named below, with the reason,
 * because a silent omission from a ported loop is how a loop quietly stops looping.
 *
 * ## Kept — the shape, which is the point
 *
 *   `runAgentLoop(prompts, config, signal)`      the fresh-run entry
 *   `runAgentLoopContinue(config, signal)`       the continue entry
 *   `runLoop(context, newMessages, config, …)`   the cycle: an outer follow-up loop and an
 *                                                inner tool-call loop
 *   `streamAssistantResponse(context, …)`        THE MODEL SEAM
 *   `executeToolCalls(toolCalls, context, …)`    THE TOOL SEAM
 *   `MutableContext = { systemPrompt?, messages, tools? }`
 *   `emit(config, event)`                        the event sink
 *   `throwIfAborted` / `AbortError`              cancellation that a caller can recognise
 *   `toolResult(call, content, isError, …)`      the tool-result normaliser
 *   `hasMoreToolCalls = terminatedByTool ? false : toolResults.length > 0`
 *   the concurrency-safe batching in `executeToolCalls`
 *
 * The two seams are the whole reason to port anything: `streamFn` and `tool.execute` are
 * injectable, so the loop can be driven end to end by a test with no model and no tokens.
 * That is what the gate does.
 *
 * ## Dropped — and why
 *
 * 1. **Steering and follow-up queues** (`getSteeringMessages`, `closeSteeringMessages`,
 *    `closeFollowUpMessages`, `reopenMessageQueues`, `shouldStopAfterTurn`). This is the
 *    interactive half of the reference: a person typing into a running turn. A judgement run
 *    has no user attached and no second turn to steer, so the reference's outer loop and its
 *    `pendingMessages` plumbing reduce to nothing. **Consequence to be aware of: this loop
 *    runs exactly one user prompt and then tool turns until the model stops calling tools.**
 * 2. **`config.resolveTools` per-turn re-resolution.** The reference re-reads the tool list
 *    every turn because Newmark's tool set changes while a conversation runs. Here the set is
 *    resolved once from the caller's restriction and cannot change mid-run — which is also
 *    what makes the restriction trustworthy.
 * 3. **`config.transformContext` / `replacementMessages`** — context compression. It exists
 *    to keep a long conversation inside a window; a judgement run is bounded by `maxSteps`
 *    instead, which is simpler and fails rather than silently rewriting its own history.
 * 4. **Newmark's message algebra** (`AgentMessage`, `AssistantMessage`, `ImageContent`,
 *    token `cost` accounting, `api`/`provider`/`model` stamping). DSH owns its own message
 *    types and its adapter stamps its own metadata; re-declaring them here would be a second
 *    vocabulary for the same thing.
 * 5. **`NEWMARK_PROVIDER_DIAGNOSTICS`.** A desktop debugging aid, wired to `console.error`.
 * 6. **`config.toolExecution === 'serial'` fallback path is kept**, and the parallel path is
 *    kept too — but the *default* here is serial, because a judging run makes few tool calls
 *    and a deterministic order is worth more than the overlap.
 *
 * ## Added — one thing the reference does not have, and needs
 *
 * `config.maxSteps`. The reference's inner loop is bounded only by the model eventually
 * stopping. A component that runs without a user watching must not be, so the loop counts
 * model turns and stops at the cap with `stopReason: 'max-steps'` — reported as a failure,
 * never as a judgement.
 */

/** The error a cancelled run throws, named so a caller's `AbortError` check works. */
function abortError() {
  const error = new Error('Agent run aborted');
  error.name = 'AbortError';
  return error;
}

/** The reference's `throwIfAborted`, kept whole — including its preference for the signal's own reason. */
export function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted();
  throw abortError();
}

/** The reference's `assistantMessage`, cut down to what this loop and its seam actually read. */
export function assistantMessage(model) {
  return { role: 'assistant', content: [], stopReason: 'stop', model, timestamp: Date.now() };
}

/**
 * Normalise one tool result — the reference's `toolResult`, with Newmark's image handling
 * dropped because nothing this loop can offer returns an image.
 */
export function toolResult(call, content, isError, details, terminate) {
  const mergedDetails = terminate
    ? { ...(details && typeof details === 'object' ? details : {}), terminate }
    : details;
  const normalized = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
  return {
    role: 'toolResult',
    toolCallId: call.id,
    toolName: call.name,
    content: normalized,
    details: mergedDetails,
    isError,
    timestamp: Date.now(),
  };
}

/** The reference's `emit`, kept as a function so a caller can pass a straight no-op. */
async function emit(config, event) {
  if (typeof config.emit !== 'function') return;
  await config.emit(event);
}

/** The classification a thrown tool error carries, in a shape that survives a JSON round trip. */
function failureDetails(error) {
  return {
    code: typeof error?.code === 'string' ? error.code : '',
    exit: Number.isFinite(error?.exit) ? error.exit : null,
  };
}

/**
 * How many times ONE call (same tool, same canonical arguments) may fail the SAME way before the
 * loop stops executing it. See `runLoop` for what reaching it does; the number is the point at
 * which "the model is trying again" has stopped being a plausible description.
 */
export const DEFAULT_REPEAT_LIMIT = 2;

/** The text of a tool result, for the failure signature. Bounded: it is compared, not shown. */
function resultText(result) {
  const blocks = Array.isArray(result?.content) ? result.content : [];
  const text = blocks
    .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .filter(Boolean)
    .join('\n');
  return text.length > 400 ? text.slice(0, 400) : text;
}

/** A call's identity for the repeat bound: its name and its arguments, canonically spelled. */
function defaultCallKey(call) {
  const name = String(call?.name ?? '');
  const raw = call?.arguments;
  if (typeof raw === 'string') return `${name}\u0000${raw.trim()}`;
  try {
    return `${name}\u0000${JSON.stringify(raw ?? null)}`;
  } catch {
    return `${name}\u0000<unreadable>`;
  }
}

/** `2` -> `2nd`. One line, and it is read by a model. */
function ordinal(count) {
  const suffix = count % 100 >= 11 && count % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][count % 10] || 'th';
  return `${count}${suffix}`;
}

function shorten(text, limit = 240) {
  const flat = String(text ?? '').replace(/\s+/g, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit)}…(+${flat.length - limit} chars)` : flat;
}

/**
 * What the model is told when a call it has already repeated is refused, and what it is told on
 * the turn where the loop stops.
 *
 * These sentences are the whole settling mechanism's visible half: a model that is told a tool
 * failed should change approach or report the failure, and a model that is told *nothing it can
 * act on* has nothing to change. Both name the tool, the count and the last failure, so the
 * answer the run finally gives can be an honest one.
 */
function repeatNotice(call, count) {
  return (
    `\n\n[agent-api] This is the ${ordinal(count)} time this exact call (${call.name}, same arguments) has failed the same way. ` +
    `It will not succeed as written. Change the arguments or the approach, or answer with what you have and say plainly that ${call.name} failed. ` +
    `A ${ordinal(count + 1)} identical attempt will not be executed.`
  );
}

function refusedNotice(call, count, lastError) {
  return (
    `[agent-api] This call was NOT executed. ${call.name} with these arguments has already failed the same way ${count} times ` +
    `(last failure: ${shorten(lastError)}), so this ${ordinal(count + 1)} identical attempt was refused rather than repeated. ` +
    `Answer now with what you have, and state plainly that ${call.name} failed.`
  );
}

const STOPPED_NOTICE =
  '[agent-api] Not executed: this exact call had already been refused for repeating an identical failure, and it was issued again. ' +
  'The run is stopping here, and its answer is reported as not having settled.';

/**
 * THE MODEL SEAM, driven per turn. The reference's `streamAssistantResponse`.
 *
 * `config.streamFn(model, { systemPrompt, messages, tools }, { signal })` answers with an
 * async iterable of events, exactly as the reference's does:
 *   `{ type: 'done', message }`   the finished assistant message
 *   `{ type: 'error', error }`    a failure, shaped as an assistant message
 *   `{ partial }`                 a partial assistant message
 *
 * The seam is a function on the config and not an import, which is what makes the loop
 * testable with no model, no credentials and no tokens.
 */
export async function streamAssistantResponse(context, config, signal) {
  throwIfAborted(signal);
  const stream = await config.streamFn(
    config.state.model,
    { systemPrompt: context.systemPrompt, messages: context.messages, tools: context.tools },
    { signal },
  );
  let final = null;
  let current = assistantMessage(config.state.model);
  for await (const event of stream) {
    throwIfAborted(signal);
    if (event.type === 'done') {
      final = event.message;
      current = final;
    } else if (event.type === 'error') {
      final = event.error;
      current = final;
    } else if (event.type === 'thinking') {
      /**
       * THE MODEL'S OWN REASONING, streamed while the turn is still running.
       *
       * The seam publishes the accumulating reasoning text as it arrives; the loop forwards it
       * as an event so a caller that watches a run can show what the model is thinking. It is
       * deliberately NOT part of the assistant message: the provider's reasoning blocks stay in
       * the message the seam assembles, and this channel exists for the live view only.
       * The turn is filled by the receiver, which knows it; this layer does not.
       */
      await emit(config, { type: 'thinking', turn: null, text: String(event.text ?? '') });
    } else if ('partial' in event) {
      current = event.partial;
    }
  }
  return final || current;
}

// Only adjacent, independent NewMate CU reads can share two slots. The next
// available slot takes the next read. Writes, activation and lease changes drain both.
function cuReadKey(call, tools) {
  if (call.name !== 'computer_use') return null;
  try {
    const tool = tools.find(t => t.name === call.name);
    if (!tool?.privateDesktop) return null;
    const args = tool.prepareArguments ? tool.prepareArguments(call.arguments) : call.arguments;
    if (!args || args.activate_for_observation || args.observe_after || args.launch || args.steps) return null;
    if (!['real', 'virtual'].includes(args.mouse_mode)) return null;
    if (['app_list','mode_report'].includes(args.action)) return args.mouse_mode + ':' + args.action;
    if (args.action !== 'app_observe' || !args.window_handle) return null;
    return args.mouse_mode + ':' + String(args.window_handle).toLowerCase();
  } catch { return null; } // regular argument validation reports the error
}

async function runCuCalls(calls, tools, executeOne, signal) {
  const results = new Array(calls.length);
  let index = 0;
  while (index < calls.length) {
    throwIfAborted(signal);
    const keys = new Set();
    let end = index;
    while (end < calls.length) {
      const key = cuReadKey(calls[end], tools);
      if (!key || keys.has(key)) break;
      keys.add(key);
      end++;
    }
    if (end === index) {
      results[index] = await executeOne(calls[index]);
      index++;
      continue;
    }
    const read = async () => {
      while (index < end) {
        throwIfAborted(signal);
        const slot = index++;
        results[slot] = await executeOne(calls[slot]);
      }
    };
    const settled = await Promise.allSettled([read(), read()]);
    const failure = settled.find(r => r.status === 'rejected');
    if (failure) throw failure.reason;
  }
  return results;
}

/**
 * THE TOOL SEAM. The reference's `executeToolCalls`, including its concurrency grading: a
 * tool is only overlapped with its siblings when it declares `concurrencySafe === true`, and
 * everything else forms a serial barrier. The reference's comment states the reason better
 * than a paraphrase would: a blind `Promise.all` over side-effecting tools is a race.
 *
 * An unknown tool is a result, not a throw, so one bad name cannot end a run.
 *
 * ## WHAT AN EVENT CARRIES, and why it carries it
 *
 * `tool_execution_start` and `tool_execution_end` used to be emitted with a `toolCallId` and a
 * `toolName` that the component's event log then threw away, keeping `{ type, turn }` and
 * nothing else. A receipt could therefore show that a run had looped and could not show WHY —
 * which is the only thing a reader of that receipt needs. Both events now carry the payload:
 * the start carries the arguments as the model emitted them, and the end carries `isError`
 * plus either the tool's own content or the failure's message and code. The BOUND is applied by
 * the component, which owns the envelope (`EVENT_*` there); these are the raw facts.
 *
 * The `turn` on a tool event is the turn whose assistant message requested the call — previously
 * absent, so a tool event could not be placed in the run at all.
 *
 * ## AND WHAT A FAILED CALL DOES TO THE LOOP
 *
 * Nothing here decides that. A failed call is a result with `isError: true`; the loop's own
 * repeat bound (`DEFAULT_REPEAT_LIMIT`, applied in `runLoop`) is what stops a model from
 * spending the whole budget repeating it.
 */
export async function executeToolCalls(toolCalls, context, config, signal, turn = null) {
  const tools = context.tools || [];
  const executeOne = async (call) => {
    throwIfAborted(signal);
    await emit(config, {
      type: 'tool_execution_start',
      turn,
      toolCallId: call.id,
      toolName: call.name,
      // As the model emitted it: JSON text on the wire, an object when a caller prepared one.
      // The registry's own object is derived from this by `prepareArguments`, and a mismatch
      // between the two is exactly what a reader of a looping run needs to be able to see.
      arguments: call.arguments,
    });
    try {
      const tool = tools.find((candidate) => candidate.name === call.name);
      if (!tool) {
        const text = `Tool "${call.name}" not found`;
        await emit(config, {
          type: 'tool_execution_end',
          turn,
          toolCallId: call.id,
          toolName: call.name,
          isError: true,
          error: { message: text, code: 'unknown_tool', exit: null },
        });
        return toolResult(call, text, true, { code: 'unknown_tool' });
      }
      // INSIDE the try, deliberately. `prepareArguments` is where a call whose arguments are not
      // the JSON text the wire carries becomes a legible failure (`toolCallArgumentsChecked`);
      // called outside, that throw would escape `executeToolCalls` and end the RUN — the opposite
      // of what a malformed argument set should do, because it is the model that has to be told.
      if (config.hasSteer?.()) {
        await emit(config, {type:'tool_execution_end',turn,toolCallId:call.id,toolName:call.name,
          isError:true,error:{code:'superseded_by_steer',message:'用户已更新当前引导'}});
        return toolResult(call,'用户已更新当前引导；该旧调用未执行。',true,{code:'superseded_by_steer'});
      }
      const args = tool.prepareArguments ? tool.prepareArguments(call.arguments) : call.arguments;
      const result = await tool.execute(call.id, args, signal, { workspace: config.workspace });
      throwIfAborted(signal);
      const message = toolResult(call, result.content, false, result.details, result.terminate);
      await emit(config, {
        type: 'tool_execution_end',
        turn,
        toolCallId: call.id,
        toolName: call.name,
        isError: false,
        result: { content: result.content, details: result.details, terminate: result.terminate },
      });
      return message;
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      const details = failureDetails(error);
      const message = toolResult(call, text, true, details);
      await emit(config, {
        type: 'tool_execution_end',
        turn,
        toolCallId: call.id,
        toolName: call.name,
        isError: true,
        error: { message: text, ...details },
      });
      return message;
    }
  };

  if (config.toolExecution === 'cu') return runCuCalls(toolCalls, tools, executeOne, signal);
  if (config.toolExecution === 'parallel') {
    const results = [];
    let index = 0;
    while (index < toolCalls.length) {
      const tool = tools.find((candidate) => candidate.name === toolCalls[index].name);
      if (tool && tool.concurrencySafe === true) {
        const batch = [];
        while (index < toolCalls.length) {
          const candidate = toolCalls[index];
          const candidateTool = tools.find((t) => t.name === candidate.name);
          if (!candidateTool || candidateTool.concurrencySafe !== true) break;
          batch.push(candidate);
          index += 1;
        }
        results.push(...(await Promise.all(batch.map((call) => executeOne(call)))));
      } else {
        results.push(await executeOne(toolCalls[index]));
        index += 1;
      }
    }
    return results;
  }

  const results = [];
  for (const call of toolCalls) results.push(await executeOne(call));
  return results;
}

/**
 * The cycle. The reference's `runLoop`, with optional scoped steering at safe boundaries, a step cap added,
 * and — the part that is not in the reference because the reference has a user attached — a
 * bound on REPEATING A FAILED CALL.
 *
 * ## Why a step cap is not enough, measured
 *
 * On the running 0.2.11 bundle a run whose model called `memory_lab_read` for a component that
 * does not exist called that same tool on EVERY turn of its budget and ended at `max_steps`
 * (6 turns in the user's round, 3 of 3 in this component's own re-measurement). The failure DID
 * reach the model — as a `tool` message with `isError: true` — and its whole text was
 * `[object Object]`, because the MemoryLab tools report `{ ok: false, error: { … } }` and the
 * classifier stringified the object. The model was handed a tool failure that told it nothing,
 * so it had nothing to adapt to, and the budget was what ended the run.
 *
 * Both halves of that are fixed where they belong (`describeFailure` in `lib/contract.js`, and
 * the argument echo in `lib/llm-seam.js`). This is the third half, and it holds even when a
 * model is simply determined: **a run that calls the same tool with the same arguments and gets
 * the same failure repeatedly is not making progress, and burning the budget on it is worse
 * than stopping and saying so.**
 *
 * ## What the bound does, in order
 *
 *   1. the FIRST identical failure is an ordinary tool result;
 *   2. when the SAME call fails the SAME way a `repeatLimit`-th time, its result carries an
 *      explicit directive: it will not succeed as written, change approach or answer;
 *   3. the next identical call is **not executed at all**. It gets a result that says it was
 *      refused, why, and what the last failure was, and the model is asked to answer;
 *   4. a turn that answers with prose ends the run normally — `stop`, a real answer about the
 *      failure, which is a PASS;
 *   5. a turn that calls only already-refused calls ends the run with
 *      `stopReason: 'repeated-tool-failure'` — a distinct, honest report, NOT `max-steps`.
 *
 * A genuinely different call is never refused, so "change approach" stays available, and the
 * tally is keyed on the tool, the canonical arguments AND the failure text: a failure that
 * CHANGES is progress and resets the count.
 */
/**
 * The autonomous-compression tool's effect. It is applied by the loop, not by the tool: the
 * model calls compact_context with its own summary, the loop keeps the most recent turns plus
 * that summary, and the next model turn sees the shorter history. Returns null when the summary
 * is missing (the caller turns that into an invalid_compaction result) and never mutates on null.
 */
export function applyCompaction(context, rawArguments, defaultKeep = 8) {
  let args = rawArguments;
  if (typeof args === 'string') { try { args = JSON.parse(args); } catch { return null; } }
  const summary = typeof args?.summary === 'string' ? args.summary.trim() : '';
  if (!summary) return null;
  const keep = Math.max(2, Math.min(40, Math.floor(Number(args?.keepRecent) || defaultKeep)));
  const before = context.messages.length;
  const kept = context.messages.slice(-keep);
  while (kept.length > 0 && kept[0] && kept[0].role === 'tool') kept.shift();
  const note = { role: 'user', content: [{ type: 'text', text: '[上下文压缩] 之前工作的摘要：\n' + summary }] };
  context.messages.length = 0;
  context.messages.push(note, ...kept);
  return { before, after: 1 + kept.length, kept: kept.length, summaryChars: summary.length };
}

function estimateTextTokens(text = '') {
  let tokens = 0;
  for (const char of text) tokens += char.codePointAt(0) < 128 ? 1 / 3.5 : 1;
  return Math.ceil(tokens);
}

function createContextMeter(tools) {
  const cache = new WeakMap();
  const toolsTokens = estimateTextTokens(JSON.stringify((tools || []).map(({ name, description, parameters }) => ({ name, description, parameters }))));
  let system, systemTokens = 0, observation = null;
  function measure(context) {
    if (system !== context.systemPrompt) {
      system = context.systemPrompt;
      systemTokens = estimateTextTokens(system);
    }
    let chars = system?.length || 0;
    let tokens = systemTokens + toolsTokens;
    for (const message of context.messages) {
      if (!cache.has(message)) {
        const content = (message.content || []).map(block => block.type === 'image' ? { type: 'image' } : block);
        const json = JSON.stringify({ role: message.role, content });
        cache.set(message, { chars: json.length, tokens: estimateTextTokens(json) + 4 + content.filter(block => block.type === 'image').length * 1024 });
      }
      const entry = cache.get(message);
      chars += entry.chars;
      tokens += entry.tokens;
    }
    return { chars, estimate: tokens, tokens: observation ? Math.max(0, observation.tokens + tokens - observation.estimate) : tokens };
  }
  return {
    measure,
    observe(context, usage) {
      const total = usage?.totalTokens ?? (Number.isFinite(usage?.inputTokens) && Number.isFinite(usage?.outputTokens) ? usage.inputTokens + usage.outputTokens : null);
      if (Number.isFinite(total) && total > 0) observation = { tokens: total, estimate: measure(context).estimate };
    },
    reset() { observation = null; },
  };
}

const MAX_LOOP_REFRESHES_PER_RUN = 3;

async function runLoop(context, newMessages, config, signal) {
  let turns = 0;
  // Infinity is the documented "no turn cap" (agent_api_send max_steps: 0). A missing or
  // malformed cap still falls back to the default 8 rather than becoming unbounded.
  const maxSteps = config.maxSteps === Infinity ? Infinity : Number.isFinite(config.maxSteps) && config.maxSteps > 0 ? Math.floor(config.maxSteps) : 8;
  const repeatLimit =
    Number.isFinite(config.repeatLimit) && config.repeatLimit > 0 ? Math.floor(config.repeatLimit) : DEFAULT_REPEAT_LIMIT;
  const callKey = typeof config.callKey === 'function' ? config.callKey : defaultCallKey;
  const nearLimitChars = Number.isFinite(config.contextNearLimitChars) && config.contextNearLimitChars > 0
    ? Math.floor(config.contextNearLimitChars)
    : 160000;
  const windowTokens = Number.isFinite(config.contextWindowTokens) && config.contextWindowTokens > 0
    ? config.contextWindowTokens : 0;
  const limitTokens = Math.floor(windowTokens * 0.8);
  const meter = typeof config.onContextNearLimit === 'function' || config.onContextBudget ? createContextMeter(context.tools) : null;
  const failures = new Map();
  let refusedLastTurn = false;
  let refreshesThisRun = 0;
  let lastAttemptSize = 0, pendingRefresh = false;
  let retryAfterOutputLimit = false;
  let retriedOutputLimit = false;
  const steer=()=>{const messages=config.pollSteer?.()||[];for(const message of messages){context.messages.push(message);newMessages.push(message);}return messages.length;};
  while (true) {
    throwIfAborted(signal);
    let hasMoreToolCalls = true;
    while (hasMoreToolCalls) {
      throwIfAborted(signal);
      if (turns >= maxSteps) {
        // The added bound. A judging run that will not stop is a run that will not return,
        // and there is no user here to interrupt it.
        newMessages.push({ role: 'assistant', content: [], stopReason: 'max-steps', timestamp: Date.now() });
        await emit(config, { type: 'agent_end', messages: newMessages, stopReason: 'max-steps' });
        return { stopReason: 'max-steps', messages: newMessages };
      }
      // Append only between complete exchanges, before metering the next request.
      const delta = config.pollMemory?.();
      if (delta) context.messages.push(delta);
      steer();
      if (
        (windowTokens > 0 || turns > 0)
        && typeof config.onContextNearLimit === 'function'
        && refreshesThisRun < MAX_LOOP_REFRESHES_PER_RUN
      ) {
        const measured = meter.measure(context);
        const size = windowTokens ? measured.tokens : measured.chars;
        const limit = windowTokens ? limitTokens : nearLimitChars;
        const minGrowth = windowTokens ? Math.ceil(windowTokens * 0.05) : 8000;
        const hard = windowTokens && size >= windowTokens * 0.94;
        if (retryAfterOutputLimit || (pendingRefresh ? hard : size >= limit && (!refreshesThisRun || size >= lastAttemptSize + minGrowth))) {
          const outputLimit = retryAfterOutputLimit;
          retryAfterOutputLimit = false;
          refreshesThisRun += 1;
          lastAttemptSize = size;
          const refreshed = await config.onContextNearLimit({
            context: { systemPrompt: context.systemPrompt, messages: context.messages.slice() },
            turns,
            chars: measured.chars,
            tokens: measured.tokens,
            windowTokens,
            trigger: outputLimit ? 'model_output_limit' : 'loop_context_near_limit',
            signal,
          });
          throwIfAborted(signal);
          pendingRefresh = Boolean(refreshed?.pending);
          if ((outputLimit || (hard && size >= windowTokens)) && !refreshed?.ok) {
            await emit(config, { type: 'agent_end', messages: newMessages, stopReason: 'max-tokens' });
            return { stopReason: 'max-tokens', messages: newMessages };
          }
          if (refreshed?.ok) {
            if (typeof refreshed.systemPrompt === 'string') context.systemPrompt = refreshed.systemPrompt;
            if (Array.isArray(refreshed.messages) && refreshed.messages.length > 0) {
              context.messages = refreshed.messages.slice();
            }
            meter.reset();
            const after = meter.measure(context);
            lastAttemptSize = windowTokens ? after.tokens : after.chars;
            await emit(config, {
              type: 'context_refreshed',
              turn: turns,
              reason: String(refreshed.reason || 'loop_context_near_limit'),
              before_chars: measured.chars,
              after_chars: after.chars,
              before_tokens: measured.tokens,
              after_tokens: after.tokens,
              window_tokens: windowTokens,
            });
          }
        }
      }
      steer();
      turns += 1;
      await emit(config, { type: 'turn_start', turn: turns });

      const assistant = await streamAssistantResponse(context, config, signal);
      context.messages.push(assistant);
      if (meter && windowTokens) {
        meter.observe(context, assistant.usage);
        const { tokens } = meter.measure(context);
        config.onContextBudget?.({ tokens, windowTokens, thresholdTokens: limitTokens });
      }
      newMessages.push(assistant);

      if (assistant.stopReason === 'max-tokens' && typeof config.onContextNearLimit === 'function') {
        // Output caps can cut reasoning or a tool argument in half. Never dispatch
        // those calls. Give NewMate one memory-backed retry within its existing limits.
        await emit(config, { type: 'turn_end', message: assistant, toolResults: [] });
        if (!retriedOutputLimit && turns < maxSteps && refreshesThisRun < MAX_LOOP_REFRESHES_PER_RUN) {
          retriedOutputLimit = true;
          retryAfterOutputLimit = true;
          continue;
        }
        await emit(config, { type: 'agent_end', messages: newMessages, stopReason: 'max-tokens' });
        return { stopReason: 'max-tokens', messages: newMessages };
      }

      if (assistant.stopReason === 'error' || assistant.stopReason === 'aborted') {
        await emit(config, { type: 'turn_end', message: assistant, toolResults: [] });
        await emit(config, { type: 'agent_end', messages: newMessages, stopReason: assistant.stopReason });
        return { stopReason: assistant.stopReason, messages: newMessages };
      }

      const toolCalls = (assistant.content || []).filter((block) => block.type === 'tool-call');
      const keyed = toolCalls.map((call) => ({ call, key: String(callKey(call)) }));
      const guidance=config.pollSteer?.()||[];
      if(guidance.length){
        // Pair stale tool calls before steering; none of those calls may execute.
        for(const call of toolCalls){const result=toolResult(call,'用户已更新当前引导；该旧调用未执行，请按最新输入继续。',true,{code:'superseded_by_steer'});context.messages.push(result);newMessages.push(result);}
        for(const message of guidance){context.messages.push(message);newMessages.push(message);}
        await emit(config,{type:'turn_end',message:assistant,toolResults:[],steered:true});continue;
      }

      /* 5 — the point of no return. After a refusal the model was asked to answer; a turn that
       * calls nothing but already-refused calls is not an answer, and one more turn would only
       * buy another identical attempt. The calls still get results, because a `tool-call` block
       * without a matching `toolResult` is a history the provider refuses. */
      if (refusedLastTurn && keyed.length > 0 && keyed.every((entry) => (failures.get(entry.key)?.count ?? 0) >= repeatLimit)) {
        const results = keyed.map((entry) => toolResult(entry.call, STOPPED_NOTICE, true, { repeated: true, refused: true }));
        for (const result of results) {
          context.messages.push(result);
          newMessages.push(result);
        }
        await emit(config, { type: 'turn_end', message: assistant, toolResults: results });
        await emit(config, { type: 'agent_end', messages: newMessages, stopReason: 'repeated-tool-failure' });
        return { stopReason: 'repeated-tool-failure', messages: newMessages };
      }

      let results = [];
      let refusedThisTurn = 0;
      if (keyed.length > 0) {
        // The autonomous-compression tool is handled HERE: it changes the loop's own history,
        // so it never reaches a registry that could not do that. Its call/result are still
        // published as normal tool events, so a receipt shows the decision like any other call.
        const compacted = new Map();
        for (const entry of keyed) {
          if (entry.refused || entry.call.name !== 'compact_context' || !context.tools.some(tool => tool.name === entry.call.name)) continue;
          await emit(config, { type: 'tool_execution_start', turn: turns, toolCallId: entry.call.id, toolName: entry.call.name, arguments: entry.call.arguments });
          const applied = applyCompaction(context, entry.call.arguments);
          const content = JSON.stringify(applied ? { ok: true, compacted: true, ...applied } : { ok: false, error: 'summary is required' });
          const result = toolResult(entry.call, content, !applied, applied ? { compacted: true, ...applied } : { code: 'invalid_compaction' });
          compacted.set(entry.call.id, result);
          await emit(config, { type: 'tool_execution_end', turn: turns, toolCallId: entry.call.id, toolName: entry.call.name, isError: !applied, result: content });
          if (applied) await emit(config, { type: 'context_compacted', turn: turns, ...applied });
        }
        const runnable = [];
        for (const entry of keyed) {
          if (compacted.has(entry.call.id)) continue;
          const tally = failures.get(entry.key);
          if (tally && tally.count >= repeatLimit) entry.refused = tally;
          else runnable.push(entry.call);
        }
        const executed = runnable.length > 0 ? await executeToolCalls(runnable, context, config, signal, turns) : [];
        const byId = new Map(executed.map((result) => [result.toolCallId, result]));
        const merged = [];
        for (const entry of keyed) {
          if (!entry.refused) {
            // `?? …` rather than a bare lookup: two calls sharing one id would collapse in the map,
            // and an `undefined` pushed into the history is a message the provider rejects — a
            // history that cannot be sent is worse than a result that says the result is missing.
            merged.push(compacted.get(entry.call.id) ?? byId.get(entry.call.id) ?? toolResult(entry.call, 'the tool returned no result for this call', true, { code: 'no_result' }));
            continue;
          }
          /* 3 — refused, not executed, and told why. `tool_execution_end` is emitted here too, so
           * a receipt shows the refusal in the run rather than as a call that vanished. */
          refusedThisTurn += 1;
          const text = refusedNotice(entry.call, entry.refused.count, entry.refused.error);
          await emit(config, {
            type: 'tool_execution_end',
            turn: turns,
            toolCallId: entry.call.id,
            toolName: entry.call.name,
            isError: true,
            refused: true,
            error: { message: text, code: 'repeated_tool_failure', exit: null },
          });
          merged.push(toolResult(entry.call, text, true, { repeated: true, refused: true, count: entry.refused.count }));
        }

        /* The tally, and 2 — the directive on the failure that reaches the limit. A failure whose
         * TEXT changed is a different failure: the model did something, so the count starts over.
         * `repeatLimit` is where the notice appears, and about that the code is exact: the number
         * of times the call may still be EXECUTED is `repeatLimit - 1` after the notice. */
        results = merged.map((result, index) => {
          const entry = keyed[index];
          if (!result || result.isError !== true || entry.refused) return result;
          const error = resultText(result);
          const previous = failures.get(entry.key);
          const count = previous && previous.error === error ? previous.count + 1 : 1;
          failures.set(entry.key, { error, count });
          if (count < repeatLimit) return result;
          return toolResult(entry.call, `${error}${repeatNotice(entry.call, count)}`, true, { ...(result.details ?? {}), repeated: count });
        });
      }

      const terminatedByTool = results.some(
        (result) => result?.role === 'toolResult' && result.details && typeof result.details === 'object' && result.details.terminate === true,
      );
      hasMoreToolCalls = terminatedByTool ? false : results.length > 0;
      for (const result of results) {
        context.messages.push(result);
        newMessages.push(result);
      }
      refusedLastTurn = refusedThisTurn > 0;
      await emit(config, { type: 'turn_end', message: assistant, toolResults: results });
      if (!hasMoreToolCalls && steer()) {hasMoreToolCalls=true;continue;}
      if (!hasMoreToolCalls) {
        await emit(config, { type: 'agent_end', messages: newMessages, stopReason: assistant.stopReason });
        return { stopReason: assistant.stopReason, messages: newMessages };
      }
    }
    break;
  }
  await emit(config, { type: 'agent_end', messages: newMessages });
  return { stopReason: 'stop', messages: newMessages };
}

/** The fresh-run entry. The reference's `runAgentLoop`. */
export async function runAgentLoop(prompts, config, signal) {
  throwIfAborted(signal);
  const newMessages = [];
  const context = {
    systemPrompt: config.state.systemPrompt,
    messages: (config.state.messages || []).slice(),
    tools: (config.state.tools || []).slice(),
  };
  await emit(config, { type: 'agent_start' });
  for (const prompt of prompts) {
    throwIfAborted(signal);
    context.messages.push(prompt);
    newMessages.push(prompt);
  }
  return runLoop(context, newMessages, config, signal);
}

/** The continue entry. The reference's `runAgentLoopContinue`, with its two guards kept. */
export async function runAgentLoopContinue(config, signal) {
  const newMessages = [];
  const context = {
    systemPrompt: config.state.systemPrompt,
    messages: (config.state.messages || []).slice(),
    tools: (config.state.tools || []).slice(),
  };
  if (context.messages.length === 0) throw new Error('Cannot continue: no messages in context');
  if (context.messages[context.messages.length - 1].role === 'assistant') {
    throw new Error('Cannot continue from message role: assistant');
  }
  await emit(config, { type: 'agent_start' });
  return runLoop(context, newMessages, config, signal);
}
