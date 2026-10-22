import { createContext, use, useState, type ReactNode } from 'react';

import { translate, type Language, type Translate } from '@/i18n/translations';
import { savePreference } from '@/preferences/preferences';

type LanguageContextValue = {
  language: Language;
  setLanguage: (language: Language) => void;
  t: Translate;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

// Same API as the web's LanguageContext. The stored choice is read before this mounts
// (the splash stays up), so the first frame is already in the right language.
export function LanguageProvider({ initialLanguage, children }: { initialLanguage: Language; children: ReactNode }) {
  const [language, setLanguageState] = useState(initialLanguage);

  const setLanguage = (next: Language) => {
    setLanguageState(next);
    savePreference('language', next);
  };
  const t: Translate = (key, vars) => translate(language, key, vars);

  return <LanguageContext value={{ language, setLanguage, t }}>{children}</LanguageContext>;
}

export function useLanguage() {
  const value = use(LanguageContext);
  if (!value) throw new Error('useLanguage must be used inside LanguageProvider');
  return value;
}
