/**
 * Workspace RAG — autonomous thinking-time recall policy (pure helpers).
 *
 * The preset's passive recall answers the user's request before the first model call.
 * This module supports the second, in-loop path: between tool steps the plugin reads
 * the agent's own committed assistant reasoning/visible text, asks the same local store
 * a query built from the latest reflection window, and injects only confident, new
 * passages. Everything here is deterministic and side-effect free so the gate can pin
 * the policy without a model or a live host.
 */
import { queryTerms } from './rag.js';

/** Defaults are deliberately conservative: a wrong push costs context and attention. */
export const AUTONOMOUS_RECALL = Object.freeze({
  queryChars: 2000,
  maxPassages: 2,
  maxChars: 1200,
  minSpecificMatches: 2,
  strongTermLength: 6,
  minScore: 1.5,
  relativeScoreFloor: 0.4,
});

/** Stable identity of one passage revision for per-turn deduplication. */
export function passageKey(match) {
  return `${match?.id}:${match?.revision}:${match?.source?.start}:${match?.source?.end}`;
}

/**
 * Extract the newest reflection text from committed messages that were not seen before.
 * Only assistant reasoning and visible text blocks are used. Tool-call arguments, tool
 * results, user messages and workspace-rag notices never become a query. If the assistant
 * already invoked a workspace_rag_* tool on its own, automatic recall stands down for
 * that step so the explicit call is not duplicated.
 */
export function extractReflectionText(newMessages, { maxChars = AUTONOMOUS_RECALL.queryChars } = {}) {
  const parts = [];
  let usedActiveRecall = false;
  if (Array.isArray(newMessages)) {
    for (const message of newMessages) {
      if (message === null || typeof message !== 'object' || message.role !== 'assistant') continue;
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content) {
        if (block === null || typeof block !== 'object') continue;
        if (block.type === 'tool-call' && typeof block.name === 'string' && block.name.startsWith('workspace_rag_')) {
          usedActiveRecall = true;
          continue;
        }
        if ((block.type === 'reasoning' || block.type === 'text') && typeof block.text === 'string') {
          const text = block.text.trim();
          if (text.length > 0) parts.push(text);
        }
      }
    }
  }
  if (usedActiveRecall) return { text: '', reason: 'active-recall-already-requested' };
  const joined = parts.join('\n').trim();
  if (joined.length === 0) return { text: '', reason: 'no-reflection' };
  const bounded = Math.max(100, Math.floor(Number(maxChars) || AUTONOMOUS_RECALL.queryChars));
  return { text: joined.length > bounded ? joined.slice(-bounded) : joined, reason: 'reflection' };
}

/**
 * Pick confident, still-new passages for autonomous injection.
 *
 * Gates:
 *  - only specific (non-stop) query terms count;
 *  - a query with 1-2 specific terms needs one matched specific term; a longer query
 *    needs minSpecificMatches, unless one strong identifier (>= strongTermLength) matched;
 *  - absolute score >= minScore and relative to the best hit >= relativeScoreFloor;
 *  - passages already injected this turn and duplicate entry ids are skipped;
 *  - at most maxPassages are returned.
 */
export function selectAutonomousMatches(result, queryText, options = {}) {
  const settings = { ...AUTONOMOUS_RECALL, ...options };
  const maxPassages = Math.max(0, Math.floor(Number(settings.maxPassages) || 0));
  const already = settings.alreadyInjected instanceof Set ? settings.alreadyInjected : new Set();
  const specific = new Set(
    queryTerms(queryText)
      .filter((item) => !item.stop && item.weight > 0)
      .map((item) => item.term),
  );
  const matches = Array.isArray(result?.matches) ? result.matches : [];
  if (specific.size === 0 || matches.length === 0 || maxPassages === 0) return [];
  const best = Math.max(...matches.map((match) => Number(match.score) || 0));
  // Short topical thoughts (one or two specific terms) may legitimately match one concept;
  // longer reflections need two independent specific matches unless a strong identifier hit.
  const required = specific.size <= 2 ? 1 : Math.min(settings.minSpecificMatches, specific.size);
  const selected = [];
  const usedEntries = new Set();
  for (const match of matches) {
    if (selected.length >= maxPassages) break;
    if (match === null || typeof match !== 'object') continue;
    if (already.has(passageKey(match))) continue;
    if (usedEntries.has(match.id)) continue;
    const score = Number(match.score) || 0;
    if (score < settings.minScore) continue;
    if (best > 0 && score < best * settings.relativeScoreFloor) continue;
    const matchedSpecific = Array.isArray(match.matched)
      ? match.matched.filter((term) => specific.has(term))
      : [];
    const strong = matchedSpecific.some((term) => String(term).length >= settings.strongTermLength);
    if (matchedSpecific.length < required && !(strong && matchedSpecific.length >= 1)) continue;
    usedEntries.add(match.id);
    selected.push(match);
  }
  return selected;
}
