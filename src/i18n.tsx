import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import zhCN from './locales/zh-CN';
import enUS from './locales/en-US';

export type { Locale } from './locale';
import { getInitialLocale, translateUi, LOCALE_KEY, type Locale } from './locale';

type Translations = typeof zhCN;

const locales: Record<Locale, Translations> = { 'zh-CN': zhCN, 'en-US': enUS };

const I18nContext = createContext<{
  t: Translations;
  locale: Locale;
  tr: (source: string) => string;
  setLocale: (locale: Locale) => void;
}>({ t: zhCN, locale: 'zh-CN', tr: (source) => source, setLocale: () => {} });

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, updateLocale] = useState<Locale>(getInitialLocale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const setLocale = (next: Locale) => {
    updateLocale(next);
    try { localStorage.setItem(LOCALE_KEY, next); } catch { /* Storage unavailable. */ }
  };
  return (
    <I18nContext.Provider value={{ t: locales[locale], locale, tr: (source) => translateUi(locale, source), setLocale }}>
      {children}
    </I18nContext.Provider>
  );
}

export const useI18n = () => useContext(I18nContext);
