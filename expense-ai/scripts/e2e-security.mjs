// Phase 3 security & privacy checks (docs/native-app/PHASES.md). Writes data, so it must
// only ever run against a throwaway local Postgres, never the live Supabase DB.
// Usage (from expense-ai/, server on http://localhost:3100 from the "Local test database" recipe):
//   node scripts/e2e-security.mjs              # every area
//   node scripts/e2e-security.mjs cache parse  # only these areas
import { assertLocalTestServer, closeRedis, setSection, summary } from "./e2e-security/lib.mjs";

const AREAS = ["cache", "parse", "permissions", "identity", "errors", "privacy", "linking", "account"];

const wanted = process.argv.slice(2);
const unknown = wanted.filter((a) => !AREAS.includes(a));
if (unknown.length) {
  console.error(`Unknown area(s): ${unknown.join(", ")}. Known: ${AREAS.join(", ")}`);
  process.exit(1);
}

try {
  await assertLocalTestServer();
} catch (error) {
  console.error(`ABORT: ${error.message}`);
  process.exit(1);
}

for (const area of wanted.length ? wanted : AREAS) {
  setSection(area);
  const { default: run } = await import(`./e2e-security/${area}.mjs`);
  try {
    await run();
  } catch (error) {
    console.log(`FAIL  ${area} crashed  -- ${error.stack ?? error}`);
    process.exitCode = 1;
  }
}

await closeRedis();
const { pass, fail, failures } = summary();
console.log(`\n${pass} passed, ${fail} failed`);
if (failures.length) console.log(failures.map((f) => `  - ${f}`).join("\n"));
if (fail) process.exitCode = 1;
