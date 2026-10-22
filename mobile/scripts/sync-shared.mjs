// Copies files the app shares with the rest of the repo into mobile/:
//   expense-ai/src/locales/{en,hi,or}.json -> src/locales/web/   (the web's translations)
//   docs/native-app/api-types.ts           -> src/api/types.ts    (the verified API types)
// The sources are the truth: never edit the copies. `--check` only compares and fails on drift.
// The copies are committed because EAS uploads only mobile/, so a cloud build can't read the sources.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const LANGUAGES = ['en', 'hi', 'or'];
const mobileRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(mobileRoot, '..');
const check = process.argv.includes('--check');

const COPIES = [
  ...LANGUAGES.map((language) => ({
    source: path.join(repoRoot, `expense-ai/src/locales/${language}.json`),
    target: path.join(mobileRoot, `src/locales/web/${language}.json`),
    validate: (text) => JSON.parse(text),
  })),
  {
    source: path.join(repoRoot, 'docs/native-app/api-types.ts'),
    target: path.join(mobileRoot, 'src/api/types.ts'),
    banner: '// Generated from docs/native-app/api-types.ts by `npm run sync-shared`. Edit that file, not this one.\n',
  },
];

// core.autocrlf can rewrite either side's line endings, which isn't drift.
const normalize = (text) => text.replace(/\r\n/g, '\n');
const relative = (file) => path.relative(repoRoot, file).replaceAll('\\', '/');

const drifted = [];
for (const { source, target, validate, banner = '' } of COPIES) {
  if (!fs.existsSync(source)) {
    // A checkout without the sources (e.g. an EAS build) uses the committed copies as they are.
    console.log(`sync-shared: ${relative(source)} not found, keeping the committed copy.`);
    continue;
  }
  const text = banner + normalize(fs.readFileSync(source, 'utf8'));
  validate?.(text);
  const current = fs.existsSync(target) ? normalize(fs.readFileSync(target, 'utf8')) : null;
  if (current === text) continue;
  drifted.push(relative(target));
  if (!check) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
  }
}

// The app-only overlay must be complete in every language; dev-only text (mobile.dev) is English only.
const leaves = (node, prefix = '') =>
  Object.entries(node).flatMap(([key, value]) =>
    typeof value === 'object' && value !== null ? leaves(value, `${prefix}${key}.`) : [`${prefix}${key}`],
  );
const overlay = (language) =>
  new Set(leaves(JSON.parse(fs.readFileSync(path.join(mobileRoot, `src/locales/app/${language}.json`), 'utf8'))));
const englishOverlay = [...overlay('en')].filter((key) => !key.startsWith('mobile.dev.'));
const overlayProblems = LANGUAGES.slice(1).flatMap((language) => {
  const keys = overlay(language);
  return [
    ...englishOverlay.filter((key) => !keys.has(key)).map((key) => `${language} is missing ${key}`),
    ...[...keys].filter((key) => !englishOverlay.includes(key)).map((key) => `${language} has unexpected ${key}`),
  ];
});
if (overlayProblems.length > 0) {
  console.error(`sync-shared: src/locales/app overlay problems:\n  ${overlayProblems.join('\n  ')}`);
  process.exit(1);
}

if (check && drifted.length > 0) {
  console.error(
    `sync-shared: these copies differ from their sources:\n  ${drifted.join('\n  ')}\n` +
      'Run `npm run sync-shared` in mobile/ (never edit the copies by hand).',
  );
  process.exit(1);
}
console.log(
  drifted.length === 0 ? 'sync-shared: up to date.' : `sync-shared: ${check ? 'drifted' : 'updated'} ${drifted.join(', ')}.`,
);
