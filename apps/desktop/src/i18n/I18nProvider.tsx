import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { APP_DIR_NAME } from '@moide/protocol';
import { translations, type Locale } from './translations';

const LOCALE_STORAGE_KEY = `${APP_DIR_NAME}.locale`;

function isLocale(value: string | null): value is Locale {
  return value === 'en' || value === 'pt-BR';
}

function detectLocale(): Locale {
  const stored = localStorage.getItem(LOCALE_STORAGE_KEY);
  if (isLocale(stored)) return stored;
  return navigator.language.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en';
}

interface I18nContextValue {
  locale: Locale;
  setLocale(locale: Locale): void;
  t(key: string, vars?: Record<string, string | number>): string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState<Locale>(detectLocale);

  useEffect(() => {
    localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  }, [locale]);

  const value = useMemo<I18nContextValue>(() => {
    const dict = translations[locale];
    return {
      locale,
      setLocale,
      t: (key, vars) => {
        const template = dict[key] ?? key;
        if (!vars) return template;
        return Object.entries(vars).reduce(
          (acc, [k, v]) => acc.replaceAll(`{{${k}}}`, String(v)),
          template,
        );
      },
    };
  }, [locale]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within I18nProvider');
  return ctx;
}
