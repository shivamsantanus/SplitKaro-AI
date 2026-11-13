// Publishes an OTA update to the preview or production channel with that build profile's public values
// from eas.json, never the ones in .env.local (which point at the local test server).
// Usage, from mobile/:  node scripts/eas-update.mjs <preview|production> "<message>" [--dry-run]
// `eas update` bundles on this PC and Expo loads .env.local by default, so a plain `eas update` here would
// ship an update that talks to http://localhost:3100. EXPO_NO_DOTENV turns that loading off.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [profile, message, ...flags] = process.argv.slice(2);
const dryRun = flags.includes('--dry-run');

if (profile !== 'preview' && profile !== 'production') {
  console.error('Usage: node scripts/eas-update.mjs <preview|production> "<message>" [--dry-run]');
  process.exit(1);
}
if (!message?.trim()) {
  console.error('Give the update a message: what changed, for the EAS dashboard.');
  process.exit(1);
}

const build = JSON.parse(readFileSync(path.join(MOBILE, 'eas.json'), 'utf8')).build?.[profile];
const env = build?.env ?? {};
const apiUrl = env.EXPO_PUBLIC_API_URL ?? '';
// The same values the profile's builds were made with; an https API is the minimum for a store build.
if (!apiUrl.startsWith('https://') || !env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID || build?.channel !== profile) {
  console.error(`eas.json build.${profile} needs channel "${profile}" and env EXPO_PUBLIC_API_URL (https) and EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID.`);
  process.exit(1);
}
if (process.env.ALLOW_CLEARTEXT_HTTP) {
  console.error('Unset ALLOW_CLEARTEXT_HTTP first: it changes the runtime version, so the update would match no store build.');
  process.exit(1);
}

// Inherited EXPO_PUBLIC_* values from this shell are dropped; only the profile's are used.
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('EXPO_PUBLIC_')));
Object.assign(childEnv, env, { EXPO_NO_DOTENV: '1' });

const args = ['eas-cli@latest', 'update', '--channel', profile, '--environment', profile, '--message', message];
console.log(`eas update → channel ${profile}, API ${apiUrl}${dryRun ? ' (dry run, nothing published)' : ''}`);
if (dryRun) {
  console.log(`npx ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
  console.log(`public env: ${Object.keys(env).join(', ')}; EXPO_NO_DOTENV=1`);
  process.exit(0);
}
// npx is a .cmd on Windows, and running it through cmd.exe splits the message at spaces and executes & or |.
// npm's own npx-cli.js run by this node avoids the shell everywhere.
const npxCli = [
  path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npx-cli.js'),
  path.join(path.dirname(process.execPath), '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
].find((candidate) => existsSync(candidate));
if (!npxCli) {
  console.error("Could not find npm's npx-cli.js next to this node; run `npx eas-cli update` by hand with the env above.");
  process.exit(1);
}
const result = spawnSync(process.execPath, [npxCli, ...args], { cwd: MOBILE, env: childEnv, stdio: 'inherit' });
process.exit(result.status ?? 1);
