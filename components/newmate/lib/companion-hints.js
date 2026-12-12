import { normalizeLocale } from '../../../lib/locale.js';

export const COMPANION_HINT_PERIODS = Object.freeze({
  morning: Object.freeze(['早上好！', '早上好！今天想先处理什么？']),
  noon: Object.freeze(['中午好！', '中午好！午休有益身心']),
  afternoon: Object.freeze(['下午好！', '下午好！进度如何？']),
  evening: Object.freeze(['晚上好！', '晚上好！今天过得好吗？']),
});

export const COMPANION_HINT_PERIODS_EN = Object.freeze({
  morning: Object.freeze(['Good morning!', 'Good morning! What would you like to tackle first?']),
  noon: Object.freeze(['Good noon!', 'Good noon! A midday break does wonders.']),
  afternoon: Object.freeze(['Good afternoon!', 'Good afternoon! How is progress going?']),
  evening: Object.freeze(['Good evening!', 'Good evening! How was your day?']),
});

export const COMPANION_HINTS = Object.freeze([
  ...COMPANION_HINT_PERIODS.morning,
  ...COMPANION_HINT_PERIODS.noon,
  ...COMPANION_HINT_PERIODS.afternoon,
  ...COMPANION_HINT_PERIODS.evening,
]);

export const COMPANION_HINTS_EN = Object.freeze([
  ...COMPANION_HINT_PERIODS_EN.morning,
  ...COMPANION_HINT_PERIODS_EN.noon,
  ...COMPANION_HINT_PERIODS_EN.afternoon,
  ...COMPANION_HINT_PERIODS_EN.evening,
]);

export function companionHintsForTime(at = Date.now(), locale = 'zh') {
  const date = at instanceof Date ? at : new Date(at ?? Date.now());
  const resolved = Number.isNaN(date.getTime()) ? new Date() : date;
  const hour = resolved.getHours();
  const periods = normalizeLocale(locale) === 'en' ? COMPANION_HINT_PERIODS_EN : COMPANION_HINT_PERIODS;
  if (hour >= 5 && hour < 11) return [...periods.morning];
  if (hour >= 11 && hour < 14) return [...periods.noon];
  if (hour >= 14 && hour < 18) return [...periods.afternoon];
  return [...periods.evening];
}

export const fallbackHints = companionHintsForTime;
