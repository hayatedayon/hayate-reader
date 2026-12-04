import { createContext } from "react";
import type { Language, LanguagePreference, Messages } from "./core";

export interface I18nValue {
  /** 今表示している言語の文言 */
  m: Messages;
  language: Language;
  preference: LanguagePreference;
  setPreference: (preference: LanguagePreference) => void;
}

export const I18nContext = createContext<I18nValue | null>(null);
