import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';
import en from './locales/en.json';

// Only English is bundled up front; every other catalog is its own chunk, fetched when selected.
const localeLoaders = import.meta.glob<{ default: Record<string, unknown> }>([
  './locales/*.json',
  '!./locales/en.json',
]);

export const supportedLanguages = [
  'en',
  'de',
  'es',
  'he',
  'zh-CN',
  'zh-HK',
  'ar',
  'te',
  'fr',
  'it',
  'pt-BR',
  'ko',
  'gu',
  'hi',
] as const;
export type SupportedLanguage = (typeof supportedLanguages)[number];

export const rtlLanguages: SupportedLanguage[] = ['he', 'ar'];

export const languageOptions: Array<{ value: SupportedLanguage; label: string; compactLabel: string }> = [
  { value: 'en', label: 'English', compactLabel: 'EN' },
  { value: 'de', label: 'Deutsch', compactLabel: 'DE' },
  { value: 'es', label: 'Español', compactLabel: 'ES' },
  { value: 'he', label: 'עברית', compactLabel: 'עברית' },
  { value: 'zh-CN', label: '简体中文', compactLabel: '简中' },
  { value: 'zh-HK', label: '繁體中文', compactLabel: '繁中' },
  { value: 'ar', label: 'العربية', compactLabel: 'AR' },
  { value: 'te', label: 'తెలుగు', compactLabel: 'TE' },
  { value: 'fr', label: 'Français', compactLabel: 'FR' },
  { value: 'it', label: 'Italiano', compactLabel: 'IT' },
  { value: 'pt-BR', label: 'Português (Brasil)', compactLabel: 'PT' },
  { value: 'ko', label: '한국어', compactLabel: 'KO' },
  { value: 'gu', label: 'ગુજરાતી', compactLabel: 'GU' },
  { value: 'hi', label: 'हिन्दी', compactLabel: 'HI' },
];

export function resolveSupportedLanguage(lang?: string): SupportedLanguage {
  const value = lang || 'en';
  const exact = supportedLanguages.find(supported => supported.toLowerCase() === value.toLowerCase());
  if (exact) return exact;

  const parts = value.toLowerCase().split('-');
  const base = parts[0];
  if (base === 'zh') {
    const subtags = new Set(parts.slice(1));
    if (subtags.has('hant') || subtags.has('hk') || subtags.has('mo') || subtags.has('tw')) return 'zh-HK';
    return 'zh-CN';
  }

  return supportedLanguages.find(supported => supported === base) ?? 'en';
}

void i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: { en: { translation: en } },
    partialBundledLanguages: true,
    fallbackLng: 'en',
    supportedLngs: supportedLanguages as unknown as string[],
    nonExplicitSupportedLngs: false,
    interpolation: { escapeValue: false },
    detection: {
      order: ['localStorage', 'navigator'],
      lookupLocalStorage: 'artha_language',
      caches: ['localStorage'],
      convertDetectedLanguage: (lang: string) => resolveSupportedLanguage(lang),
    },
    // 'added' re-renders components when a lazily fetched catalog arrives.
    react: { useSuspense: false, bindI18nStore: 'added' },
  });

function applyDirection(lang: string) {
  const resolved = resolveSupportedLanguage(lang);
  const dir = rtlLanguages.includes(resolved) ? 'rtl' : 'ltr';
  if (typeof document !== 'undefined') {
    document.documentElement.lang = resolved;
    document.documentElement.dir = dir;
  }
}

const RTL_FONTS: Partial<Record<SupportedLanguage, string>> = {
  he: 'Heebo:wght@400;500;600;700',
  ar: 'Noto+Sans+Arabic:wght@400;500;600;700',
};

function loadRtlFont(lang: SupportedLanguage) {
  const family = RTL_FONTS[lang];
  if (!family || typeof document === 'undefined' || document.getElementById(`font-${lang}`)) return;
  const link = document.createElement('link');
  link.id = `font-${lang}`;
  link.rel = 'stylesheet';
  link.href = `https://fonts.googleapis.com/css2?family=${family}&display=swap`;
  document.head.appendChild(link);
}

async function ensureLocale(lang: string) {
  const resolved = resolveSupportedLanguage(lang);
  loadRtlFont(resolved);
  if (resolved === 'en' || i18n.hasResourceBundle(resolved, 'translation')) return;
  const load = localeLoaders[`./locales/${resolved}.json`];
  if (!load) return;
  const mod = await load();
  i18n.addResourceBundle(resolved, 'translation', mod.default, true, true);
  // resolvedLanguage stayed 'en' while the catalog was missing; re-apply so it (and pickers) update.
  if (resolveSupportedLanguage(i18n.language) === resolved) void i18n.changeLanguage(resolved);
}

function onLanguage(lang: string) {
  applyDirection(lang);
  void ensureLocale(lang);
}

onLanguage(i18n.language);
i18n.on('languageChanged', onLanguage);

export default i18n;
