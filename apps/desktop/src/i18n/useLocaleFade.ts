import { useEffect, useRef } from 'react';
import { useI18n } from './I18nProvider';

/**
 * Re-triggers the `.i18n-fade` CSS animation on the returned element whenever
 * `locale` changes, by toggling the class + forcing a reflow instead of
 * unmounting/remounting the node (a `key={locale}` remount was observed to
 * duplicate content in the Tauri webview, even though it behaved correctly
 * in a plain browser — this avoids the remount path entirely).
 */
export function useLocaleFade<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const { locale } = useI18n();

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.classList.remove('i18n-fade');
    void el.offsetWidth;
    el.classList.add('i18n-fade');
  }, [locale]);

  return ref;
}
