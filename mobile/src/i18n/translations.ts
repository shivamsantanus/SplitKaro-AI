import enApp from '@/locales/app/en.json';
import hiApp from '@/locales/app/hi.json';
import orApp from '@/locales/app/or.json';
import enWeb from '@/locales/web/en.json';
import hiWeb from '@/locales/web/hi.json';
import orWeb from '@/locales/web/or.json';

// locales/web is a generated copy of expense-ai/src/locales (npm run sync-locales); app-only
// text lives under the `mobile` namespace in locales/app.
export type Language = 'en' | 'hi' | 'or';

export const LANGUAGES: Language[] = ['en', 'hi', 'or'];

export const LANGUAGE_NAMES: Record<Language, string> = {
  en: 'English',
  hi: 'हिंदी',
  or: 'ଓଡ଼ିଆ',
};

export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && (LANGUAGES as string[]).includes(value);
}

type Leaves<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : T[K] extends object
      ? Leaves<T[K], `${Prefix}${K}.`>
      : never;
}[keyof T & string];

export type TranslationKey = Leaves<typeof enWeb> | Leaves<typeof enApp>;
export type TranslationVars = Record<string, string | number>;
export type Translate = (key: TranslationKey, vars?: TranslationVars) => string;

type Tree = { readonly [key: string]: unknown };

const SOURCES: Record<Language, Tree[]> = {
  en: [enApp, enWeb],
  hi: [hiApp, hiWeb],
  or: [orApp, orWeb],
};

function resolve(tree: Tree, key: string): string | undefined {
  let node: unknown = tree;
  for (const part of key.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Tree)[part];
  }
  return typeof node === 'string' ? node : undefined;
}

function lookup(language: Language, key: string) {
  for (const tree of SOURCES[language]) {
    const value = resolve(tree, key);
    if (value !== undefined) return value;
  }
  return undefined;
}

// Same rules as the web's LanguageContext: current language, then English, then the key;
// `{var}` placeholders, and a missing variable stays as the literal `{var}`.
export function translate(language: Language, key: TranslationKey, vars?: TranslationVars): string {
  const text = lookup(language, key) ?? lookup('en', key) ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => (name in vars ? String(vars[name]) : match));
}
