import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import type { Mt } from './plainMt';

/**
 * Gujarati and Hindi for the Marketing pages, in marketing/<language>/<page>.json. The key is the English text
 * itself, so a language without a catalog, and a text without a translation, shows plain English.
 */
const loaders = import.meta.glob<{ default: Record<string, string> }>('./marketing/*/*.json');
const NS = 'marketing';
const loading = new Set<string>();

function load(i18n: ReturnType<typeof useTranslation>['i18n']) {
  // Not resolvedLanguage: the i18n of useTranslation() keeps its old value when a lazily fetched catalog arrives.
  const lang = i18n.language;
  if (!lang || loading.has(lang)) return;
  loading.add(lang);
  for (const [path, read] of Object.entries(loaders)) {
    if (path.startsWith(`./marketing/${lang}/`))
      read()
        .then(m => i18n.addResourceBundle(lang, NS, m.default, false, true))
        .catch(() => loading.delete(lang)); // the next render tries again
  }
}

/** `mt('Posts ({{count}} picked)', { count })`: the text in the chosen language. */
export function useMt(): Mt {
  const { t, i18n } = useTranslation();
  load(i18n);
  return useCallback(
    (text, vars) => t(text, { ...vars, ns: NS, keySeparator: false, nsSeparator: false, defaultValue: text }) as string,
    [t],
  );
}
