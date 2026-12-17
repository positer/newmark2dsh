/**
 * Durable continuity for NewMate's OWN agent loops.
 *
 * A NewMate turn is driven by agent-api's temporary conversation. That conversation is released
 * when the turn ends, and state.messages only holds what the person can see: their inputs, interim
 * progress lines and final answers. Tool calls, tool results, failures and interrupted attempts
 * used to live only in the in-memory live snapshot and vanished with it — so the next turn could
 * see "user: 继续" but not what its own previous loop had tried.
 *
 * This module turns the SAME bounded event views the live recorder receives into small, durable
 * per-run traces, and merges those traces into:
 *   - the next turn's "近期对话" history as role:"assistant", kind:"agent-loop" records;
 *   - the memory-sweep transcript, so a context refresh can carry the actions into its summary.
 *
 * Bounds are explicit. One trace keeps at most LOOP_TRACE_MAX_EVENTS events and
 * LOOP_TRACE_MAX_CHARS characters (oldest whole events are dropped first and counted); the state
 * keeps the newest LOOP_TRACE_MAX_RUNS traces. A successful turn with no tool calls is not stored:
 * its final answer already is the public record. Failed/interrupted turns are stored even without
 * a final answer because the trace is then the only record of what was attempted.
 */

export const LOOP_TRACE_MAX_EVENTS = 64;
export const LOOP_TRACE_MAX_CHARS = 8000;
export const LOOP_TRACE_MAX_RUNS = 48;
export const LOOP_TRACE_THINKING_CHARS = 1200;
export const LOOP_TRACE_TEXT_CHARS = 480;

/** Truncate a string to its tail while stating how much was omitted. */
export function clipTraceTail(value, limit = LOOP_TRACE_THINKING_CHARS) {
  const text = typeof value === 'string' ? value : '';
  if (limit <= 0 || text.length <= limit) return text;
  return '…(+' + (text.length - limit) + ' chars)\n' + text.slice(-limit);
}

/** New mutable collector for one run. Only the owning component loop touches it. */
export function createLoopTrace(task, at = Date.now()) {
  return {
    taskId: String(task?.id ?? ''),
    kind: String(task?.kind ?? 'chat'),
    prompt: String(task?.prompt ?? '').slice(0, 200),
    at: Number(at) || 0,
    events: [],
  };
}

function stringField(value, limit = LOOP_TRACE_TEXT_CHARS) {
  if (value === undefined || value === null) return null;
  const raw = typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return String(value); } })();
  if (!raw) return null;
  return raw.length > limit ? raw.slice(0, limit) + '…(+' + (raw.length - limit) + ')' : raw;
}

/**
 * Consume one already-bounded agent-api eventView. Thinking republications coalesce into the
 * preceding thinking entry exactly as the live timeline does, so streaming a long thought does
 * not create dozens of records.
 */
export function recordLoopEvent(trace, view, at = Date.now()) {
  if (!trace || !view || typeof view !== 'object') return;
  const type = String(view.type ?? '');
  if (type === 'thinking') {
    const raw = typeof view.text === 'string' ? view.text : '';
    if (!raw) return;
    const text = clipTraceTail(raw, LOOP_TRACE_THINKING_CHARS);
    const previous = trace.events[trace.events.length - 1];
    if (previous && previous.type === 'thinking') {
      previous.text = text;
      previous.at = at;
      return;
    }
    trace.events.push({ type: 'thinking', at, text });
    return;
  }
  if (type === 'tool_execution_start') {
    const callId = typeof view.call_id === 'string' && view.call_id ? view.call_id : null;
    const name = typeof view.tool === 'string' && view.tool ? view.tool : 'tool';
    trace.events.push({
      type: 'tool', at, name, callId,
      args: stringField(view.arguments),
      pending: true,
    });
    return;
  }
  if (type === 'tool_execution_end') {
    const callId = typeof view.call_id === 'string' && view.call_id ? view.call_id : null;
    const name = typeof view.tool === 'string' && view.tool ? view.tool : 'tool';
    let entry = null;
    for (let i = trace.events.length - 1; i >= 0; i -= 1) {
      const candidate = trace.events[i];
      if (candidate.type !== 'tool' || candidate.pending !== true) continue;
      if (callId && candidate.callId ? candidate.callId === callId : candidate.name === name) { entry = candidate; break; }
    }
    if (!entry) {
      entry = { type: 'tool', at, name, callId, args: null, pending: true };
      trace.events.push(entry);
    }
    delete entry.pending;
    entry.ok = view.is_error !== true;
    if (entry.ok) {
      const result = stringField(view.result);
      if (result !== null) entry.result = result;
    } else {
      const error = stringField(view.error ?? view.code ?? 'failed');
      if (error !== null) entry.error = error;
      const code = stringField(view.code ?? null);
      if (code !== null) entry.code = code;
    }
    return;
  }
  if (type === 'context_refreshed') {
    const reason = stringField(view.reason ?? view.trigger ?? 'loop_context_near_limit', 80);
    trace.events.push({ type: 'context_refresh', at, ...(reason ? { reason } : {}) });
  }
}

/** Strip collector-only fields and keep the newest whole events inside both bounds. */
export function finalizeLoopTrace(trace, { status = 'completed', error = null, stopReason = null, turns = 0, toolCalls = 0, finishedAt = Date.now(), elapsedMs = null } = {}) {
  if (!trace || !trace.taskId) return null;
  const raw = Array.isArray(trace.events) ? trace.events : [];
  const events = raw.map((entry) => {
    if (entry.type === 'thinking') return { type: 'thinking', text: entry.text };
    if (entry.type === 'tool') {
      const out = { type: 'tool', name: entry.name };
      if (entry.args !== null && entry.args !== undefined) out.args = entry.args;
      if (entry.pending === true) out.pending = true;
      else out.ok = entry.ok === true;
      if (entry.result !== undefined) out.result = entry.result;
      if (entry.error !== undefined) out.error = entry.error;
      if (entry.code !== undefined) out.code = entry.code;
      return out;
    }
    if (entry.type === 'context_refresh') return { type: 'context_refresh', ...(entry.reason ? { reason: entry.reason } : {}) };
    return null;
  }).filter(Boolean);
  let omitted = 0;
  while (events.length > LOOP_TRACE_MAX_EVENTS) { events.shift(); omitted += 1; }
  const sizeOf = () => JSON.stringify(events).length;
  while (events.length > 1 && sizeOf() > LOOP_TRACE_MAX_CHARS) { events.shift(); omitted += 1; }
  const hadTools = events.some((entry) => entry.type === 'tool');
  const failed = String(status) !== 'completed';
  if (!hadTools && !failed) return null;
  return {
    taskId: String(trace.taskId),
    kind: String(trace.kind || 'chat'),
    at: Number(trace.at) || Number(finishedAt) || 0,
    finishedAt: Number(finishedAt) || Number(trace.at) || 0,
    status: String(status),
    stopReason: stopReason === null || stopReason === undefined ? null : String(stopReason),
    ...(error ? { error: stringField(error, 240) } : {}),
    turns: Number.isFinite(Number(turns)) ? Math.max(0, Number(turns)) : 0,
    toolCalls: Number.isFinite(Number(toolCalls)) ? Math.max(0, Number(toolCalls)) : 0,
    ...(Number.isFinite(Number(elapsedMs)) && Number(elapsedMs) > 0 ? { elapsedMs: Math.round(Number(elapsedMs)) } : {}),
    ...(omitted > 0 ? { eventsOmitted: omitted } : {}),
    events,
  };
}

/** Append/replace one trace in durable state and keep the newest bounded ring. */
export function rememberLoopTrace(state, trace) {
  if (!state || !trace || !trace.taskId) return;
  const kept = (Array.isArray(state.loopTraces) ? state.loopTraces : []).filter((entry) => entry && entry.taskId !== trace.taskId);
  kept.push(trace);
  kept.sort((a, b) => (Number(a.finishedAt) || 0) - (Number(b.finishedAt) || 0));
  state.loopTraces = kept.slice(-LOOP_TRACE_MAX_RUNS);
}

/** Traces belonging to the active epoch (finished at or after the last committed sweep). */
export function activeLoopTraces(state) {
  const traces = Array.isArray(state?.loopTraces) ? state.loopTraces : [];
  const epochAt = Number(state?.contextEpoch?.at) || 0;
  return traces.filter((trace) => trace && typeof trace.taskId === 'string'
    && Number(trace.finishedAt || trace.at || 0) >= epochAt).sort((a, b) => (Number(a.finishedAt) || 0) - (Number(b.finishedAt) || 0));
}

/** Which durable task a public timeline message belongs to. */
export function messageTaskId(message) {
  if (!message || typeof message !== 'object') return null;
  if (typeof message.taskId === 'string' && message.taskId) return message.taskId;
  if (message.role === 'user') return typeof message.steerTaskId === 'string' && message.steerTaskId ? message.steerTaskId : null;
  return typeof message.id === 'string' && message.id ? message.id : null;
}

function placeTraces(entries, messages, traces, epochAt, makeEntries) {
  const usable = (Array.isArray(traces) ? traces : []).filter((trace) => trace && typeof trace.taskId === 'string'
    && (Number(trace.finishedAt || trace.at || 0) >= (Number(epochAt) || 0)));
  const output = Array.isArray(entries) ? [...entries] : [];
  if (!usable.length) return output;
  const wanted = new Set(usable.map((trace) => trace.taskId));
  const lastIndex = new Map();
  // Anchors come from the raw public messages (they still carry id/taskId/steerTaskId);
  // the emitted rows may already be stripped or reshaped for the prompt.
  (Array.isArray(messages) ? messages : []).forEach((message, index) => {
    const id = messageTaskId(message);
    if (id && wanted.has(id) && index < output.length) lastIndex.set(id, index);
  });
  const after = new Map();
  const leftovers = [];
  const sorted = [...usable].sort((a, b) => (Number(a.finishedAt) || 0) - (Number(b.finishedAt) || 0));
  for (const trace of sorted) {
    const entries = makeEntries(trace);
    if (!entries.length) continue;
    const index = lastIndex.get(trace.taskId);
    if (index === undefined) { leftovers.push(...entries); continue; }
    const bucket = after.get(index) || [];
    bucket.push(...entries);
    after.set(index, bucket);
  }
  const merged = [];
  output.forEach((message, index) => {
    merged.push(message);
    if (after.has(index)) merged.push(...after.get(index));
  });
  return [...merged, ...leftovers];
}

/** The compact history record the next turn reads as one of its OWN previous loops. */
export function traceHistoryEntry(trace) {
  const events = (Array.isArray(trace.events) ? trace.events : []).map((entry) => {
    if (entry.type === 'thinking') return { type: 'thinking', text: String(entry.text || '') };
    if (entry.type === 'tool') {
      const out = { type: 'tool', name: String(entry.name || 'tool') };
      if (entry.args !== undefined) out.args = entry.args;
      if (entry.pending === true) out.pending = true;
      else out.ok = entry.ok === true;
      if (entry.result !== undefined) out.result = String(entry.result);
      if (entry.error !== undefined) out.error = String(entry.error);
      if (entry.code !== undefined) out.code = String(entry.code);
      return out;
    }
    if (entry.type === 'context_refresh') return { type: 'context_refresh', ...(entry.reason ? { reason: String(entry.reason) } : {}) };
    return null;
  }).filter(Boolean);
  return {
    role: 'assistant',
    kind: 'agent-loop',
    taskId: String(trace.taskId),
    at: Number(trace.finishedAt) || Number(trace.at) || 0,
    status: String(trace.status || 'unknown'),
    ...(trace.stopReason ? { stopReason: String(trace.stopReason) } : {}),
    ...(trace.error ? { error: String(trace.error) } : {}),
    turns: Number(trace.turns) || 0,
    toolCalls: Number(trace.toolCalls) || 0,
    ...(trace.eventsOmitted ? { eventsOmitted: Number(trace.eventsOmitted) } : {}),
    events,
  };
}

/** Merge own-loop records into the public message history, anchored after each task's last message. */
export function withLoopTraceHistory(history, messages, traces, epochAt = 0) {
  return placeTraces(history, messages, traces, epochAt, (trace) => [traceHistoryEntry(trace)]);
}

/** Sweep-friendly text rows for the same traces; a refresh summarises actions as well as answers. */
export function loopTraceSweepRows(trace) {
  const status = String(trace.status || 'unknown');
  const header = '[我上一轮 agent-loop｜' + status + (trace.toolCalls ? '｜工具 ' + trace.toolCalls + ' 次' : '') + ']';
  const rows = [];
  let buffer = [header];
  const flushAssistant = () => {
    if (buffer.length) { rows.push({ role: 'assistant', text: buffer.join('\n') }); buffer = []; }
  };
  for (const entry of Array.isArray(trace.events) ? trace.events : []) {
    if (entry.type === 'thinking') {
      if (entry.text) buffer.push('（当时的思考节选）' + entry.text);
      continue;
    }
    if (entry.type === 'tool') {
      flushAssistant();
      rows.push({ role: 'assistant', text: '[我上一轮的工具调用 ' + String(entry.name || 'tool') + '] ' + String(entry.args ?? '{}') });
      if (entry.pending === true) rows.push({ role: 'tool', text: '[' + String(entry.name || 'tool') + ' 未返回结果]' });
      else if (entry.ok === true) rows.push({ role: 'tool', text: '[' + String(entry.name || 'tool') + ' OK] ' + String(entry.result ?? '') });
      else rows.push({ role: 'tool', text: '[' + String(entry.name || 'tool') + ' ERR' + (entry.code ? ' ' + entry.code : '') + '] ' + String(entry.error ?? '') });
      continue;
    }
    if (entry.type === 'context_refresh') buffer.push('[上一轮期间发生上下文刷新：' + String(entry.reason || 'loop_context_near_limit') + ']');
  }
  flushAssistant();
  return rows;
}

/** Merge sweep rows, anchored in the same chronological positions as the public epoch messages. */
export function withLoopTraceSweepRows(messages, traces, epochAt = 0) {
  return placeTraces(messages, messages, traces, epochAt, loopTraceSweepRows);
}
