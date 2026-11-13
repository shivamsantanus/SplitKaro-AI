// Phase 4 correctness & validation checks (docs/native-app/PHASES.md). Writes data, so it must
// only ever run against a throwaway local Postgres, never the live Supabase DB.
// Usage (from expense-ai/, server on http://localhost:3100 from the "Local test database" recipe):
//   node scripts/e2e-correctness.mjs                 # every area except resilience
//   node scripts/e2e-correctness.mjs solo personal   # only these areas
//   node scripts/e2e-correctness.mjs resilience      # needs dev-redis started with --chaos; disrupts Redis
import { assertLocalTestServer, closeRedis, setSection, summary } from "./e2e-security/lib.mjs";

const AREAS = ["validation", "lifecycle", "solo", "personal", "concurrency", "realtime", "bots", "feed", "ownership", "push", "account", "resilience"];
const DEFAULT_AREAS = AREAS.filter((a) => a !== "resilience");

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

for (const area of wanted.length ? wanted : DEFAULT_AREAS) {
  setSection(area);
  const { default: run } = await import(`./e2e-correctness/${area}.mjs`);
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
process.exit();
