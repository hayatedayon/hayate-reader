import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { I18nContext } from "./context";
import {
  MESSAGES,
  loadLanguagePreference,
  resolveLanguage,
  saveLanguagePreference,
  systemLanguages,
  type LanguagePreference,
} from "./core";

export function I18nProvider({ children }: { children: ReactNode }) {
  const [preference, setPreferenceState] = useState<LanguagePreference>(loadLanguagePreference);
  const language = resolveLanguage(preference, systemLanguages());

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  const setPreference = useCallback((next: LanguagePreference) => {
    saveLanguagePreference(next);
    setPreferenceState(next);
  }, []);

  const value = useMemo(
    () => ({ m: MESSAGES[language], language, preference, setPreference }),
    [language, preference, setPreference]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}
