export const DEFAULT_LOCALE = 'zh';

export function normalizeLocale(value) {
  if (typeof value !== 'string') return null;
  const primary = value.trim().toLowerCase().split('-')[0];
  if (primary === 'en') return 'en';
  if (primary === 'zh') return 'zh';
  return null;
}

export function resolveLocale(value) {
  return normalizeLocale(value) || DEFAULT_LOCALE;
}

export function pickLocaleText(locale, zh, en) {
  return resolveLocale(locale) === 'en' ? en : zh;
}

export function createHostLocale(ctx) {
  let clientLocale = null;

  const readHostPreference = () => {
    try {
      const settings = typeof ctx?.get === 'function' ? ctx.get('settings') : ctx?.settings;
      let section;
      // DSH 0.4 exposes settings as live configuration forms: read the locale namespace from
      // describe(). Older hosts expose settings.get(ns); keep that only as a compatibility fallback.
      if (typeof settings?.describe === 'function') {
        const rows = settings.describe();
        const row = Array.isArray(rows) ? rows.find((entry) => entry?.ns === 'locale') : undefined;
        if (row?.value && typeof row.value === 'object') section = row.value;
      }
      if (section === undefined && typeof settings?.get === 'function') section = settings.get('locale');
      return normalizeLocale(section?.preference);
    } catch {
      return null;
    }
  };

  const current = () => readHostPreference() || clientLocale || DEFAULT_LOCALE;

  return {
    current,
    setClientLocale(value) {
      const next = normalizeLocale(value);
      if (next) clientLocale = next;
      return current();
    },
    isEn: () => current() === 'en',
    pick: (zh, en) => (current() === 'en' ? en : zh),
  };
}
