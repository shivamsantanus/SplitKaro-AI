import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { RUN, addMembers, call, check, createGroup, makeUser, q, redis, sql } from "../e2e-security/lib.mjs";

const PG_PORT = process.env.E2E_PG_PORT ?? "55432";
const TX = "/api/personal/transactions";
const BATCH = "/api/personal/transactions/batch";
const MARKER = `seeded-insight-${RUN}`;

const idemKey = () => `e2e-${RUN}-${randomUUID()}`;
const genKey = (user) => `personal:gen:${user.id}`;
const rows = (user, where = "true") =>
  Number(sql(`select count(*) from "PersonalTransaction" where "ownerId" = ${q(user.id)} and ${where}`));
const replayed = (res) => res.headers.get("idempotent-replayed") === "true";
const isMsg = (res) => typeof res.json?.message === "string";
const sortedKeys = async (r, pattern) => (await r.keys(pattern)).sort();

async function monthly(user, qs = "") {
  const res = await call(`/api/personal/summary${qs}`, { bearer: user.token });
  return res.json?.totals?.expense?.monthlyAmount;
}

// psql over stdin: plpgsql bodies need $$, which the shared sql() helper's shell quoting would mangle.
function psqlScript(text) {
  execSync(`psql -h localhost -p ${PG_PORT} -U postgres -d splitkaro_test -v ON_ERROR_STOP=1 -q`, { input: text });
}

async function seedInsight(r, user, year, month) {
  const value = JSON.stringify({ summary: MARKER, insights: [{ text: MARKER, tone: "neutral" }], empty: false });
  const gen = await r.get(genKey(user));
  await r.set(`personal:insights:${user.id}:${year}:${month}`, value, { EX: 600 });
  if (gen !== null) await r.set(`personal:insights:${user.id}:${gen}:${year}:${month}`, value, { EX: 600 });
  if (gen === null) await r.set(`personal:insights:${user.id}:0:${year}:${month}`, value, { EX: 600 });
}

async function deleteCacheChecks() {
  const u = await makeUser("p-del");
  const other = await makeUser("p-del-other");
  const created = await call(TX, { method: "POST", bearer: u.token, body: { amount: 500, description: `groceries ${RUN}`, category: "GROCERIES" } });
  check("personal POST 500 GROCERIES -> 201", created.status === 201, `got ${created.status}`);
  const s0 = await call("/api/personal/summary", { bearer: u.token });
  const { month: M, year: Y } = s0.json?.totals ?? {};
  const variants = ["?includeGroup=false", "", `?month=${M}&year=${Y}`, `?month=${M}`];
  for (const v of variants) {
    const amt = await monthly(u, v);
    check(`summary${v || " (no params)"} shows 500 before delete (cache primed)`, amt === 500, `got ${amt}`);
  }

  const foreign = await call(`${TX}/${created.json?.id}`, { method: "DELETE", bearer: other.token });
  check("personal DELETE of another user's transaction -> 404, row kept", foreign.status === 404 && rows(u) === 1, `got ${foreign.status}`);
  const unauth = await call(`${TX}/${created.json?.id}`, { method: "DELETE" });
  check("personal DELETE unauthenticated -> 401", unauth.status === 401, `got ${unauth.status}`);

  const del = await call(`${TX}/${created.json?.id}`, { method: "DELETE", bearer: u.token });
  check("personal DELETE without ?transactionDate -> 200, row gone", del.status === 200 && rows(u) === 0, `got ${del.status}`);
  for (const v of variants) {
    const amt = await monthly(u, v);
    check(`summary${v || " (no params)"} reflects DELETE without ?transactionDate (500 -> 0)`, amt === 0, `got ${amt}`);
  }

  const again = await call(`${TX}/${created.json?.id}`, { method: "DELETE", bearer: u.token });
  check("personal DELETE of an already deleted id -> 404", again.status === 404 && isMsg(again), `got ${again.status}`);
  const derived = await call(`${TX}/group-split:${randomUUID()}`, { method: "DELETE", bearer: u.token });
  check("personal DELETE of a group-split: id -> 404", derived.status === 404, `got ${derived.status}`);

  const t2 = await call(TX, { method: "POST", bearer: u.token, body: { amount: 70, description: `garbage date ${RUN}` } });
  await monthly(u, "");
  const d2 = await call(`${TX}/${t2.json?.id}?transactionDate=garbage`, { method: "DELETE", bearer: u.token });
  const after2 = await monthly(u, "");
  check("personal DELETE with garbage ?transactionDate -> 200 and summary still cleared", d2.status === 200 && after2 === 0, `got ${d2.status} amount ${after2}`);

  const t3 = await call(TX, { method: "POST", bearer: u.token, body: { amount: 40, description: `wrong month param ${RUN}` } });
  await monthly(u, "");
  const d3 = await call(`${TX}/${t3.json?.id}?transactionDate=2024-01-15`, { method: "DELETE", bearer: u.token });
  const after3 = await monthly(u, "");
  check("personal DELETE with ?transactionDate of another month -> 200 and current summary cleared", d3.status === 200 && after3 === 0, `got ${d3.status} amount ${after3}`);

  const t4 = await call(TX, { method: "POST", bearer: u.token, body: { amount: 15, description: `race delete ${RUN}` } });
  const racers = await Promise.all(Array.from({ length: 7 }, () => call(`${TX}/${t4.json?.id}`, { method: "DELETE", bearer: u.token })));
  const st = racers.map((x) => x.status);
  check("7 concurrent DELETEs of one transaction -> exactly one 200, rest 404, never 500",
    st.filter((s) => s === 200).length === 1 && st.filter((s) => s === 404).length === 6, st.join(","));
}

async function batchChecks() {
  const u = await makeUser("p-batch");
  const reset = () => sql(`delete from "PersonalTransaction" where "ownerId" = ${q(u.id)}`);

  reset();
  const lateBad = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 10, description: "late bad 1" }, { amount: 20, description: "late bad 2" }, { amount: -5, description: "late bad 3" },
  ] } });
  check("batch whose 3rd item has amount -5 -> 400, 0 rows stored", lateBad.status === 400 && isMsg(lateBad) && rows(u) === 0, `got ${lateBad.status} rows ${rows(u)}`);

  reset();
  const blank = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 10, description: "blank desc 1" }, { amount: 20, description: "   " },
  ] } });
  check("batch whose 2nd item has a blank description -> 400 'Description is required', 0 rows",
    blank.status === 400 && blank.json?.message === "Description is required" && rows(u) === 0, `got ${blank.status} ${blank.text.slice(0, 80)}`);

  reset();
  const badType = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 10, description: "bad type 1" }, { amount: 20, description: "bad type 2", type: "SAVINGS" },
  ] } });
  check("batch with an invalid type on a later item -> 400, 0 rows", badType.status === 400 && rows(u) === 0, `got ${badType.status} rows ${rows(u)}`);

  for (const [label, date] of [["-200000-01-01T00:00:00Z", "-200000-01-01T00:00:00Z"], ["+275760-09-13", "+275760-09-13"]]) {
    reset();
    const res = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
      { amount: 1, description: "ok 1" }, { amount: 2, description: "ok 2" }, { amount: 3, description: "bad date", transactionDate: date },
    ] } });
    check(`batch whose 3rd item has transactionDate ${label} -> 400 (not 500), 0 rows stored`,
      res.status === 400 && isMsg(res) && rows(u) === 0, `got ${res.status} rows ${rows(u)}`);
  }
  reset();
  const old = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 1, description: "ok" }, { amount: 2, description: "too old", transactionDate: "1999-12-31" },
  ] } });
  check("batch item dated 1999-12-31 -> 400 'Transaction date must be between 2000-01-01 and one year from today', 0 rows",
    old.status === 400 && old.json?.message === "Transaction date must be between 2000-01-01 and one year from today" && rows(u) === 0,
    `got ${old.status} ${old.text.slice(0, 100)}`);
  reset();
  const feb30 = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 1, description: "ok" }, { amount: 2, description: "feb 30", transactionDate: "2026-02-30" },
  ] } });
  check("batch item dated 2026-02-30 -> 400 'Transaction date is invalid', 0 rows",
    feb30.status === 400 && feb30.json?.message === "Transaction date is invalid" && rows(u) === 0, `got ${feb30.status} ${feb30.text.slice(0, 100)}`);

  reset();
  const empty = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [] } });
  check("batch with an empty array -> 400", empty.status === 400 && isMsg(empty), `got ${empty.status}`);
  reset();
  const notArray = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: { amount: 1, description: "x" } } });
  check("batch with a non-array expenses -> 400", notArray.status === 400, `got ${notArray.status}`);
  reset();
  const nullItem = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [{ amount: 1, description: "x" }, null] } });
  check("batch with a null item -> 400, 0 rows", nullItem.status === 400 && rows(u) === 0, `got ${nullItem.status}`);
  reset();
  const unauth = await call(BATCH, { method: "POST", body: { expenses: [{ amount: 1, description: "x" }] } });
  check("batch unauthenticated -> 401", unauth.status === 401, `got ${unauth.status}`);

  reset();
  const over = await call(BATCH, { method: "POST", bearer: u.token, body: {
    expenses: Array.from({ length: 101 }, (_, i) => ({ amount: 1, description: `over ${i}` })),
  } });
  check("batch of 101 items (over BATCH_MAX 100) -> 400, 0 rows", over.status === 400 && isMsg(over) && rows(u) === 0, `got ${over.status} rows ${rows(u)}`);

  reset();
  const atCap = await call(BATCH, { method: "POST", bearer: u.token, body: {
    expenses: Array.from({ length: 100 }, (_, i) => ({ amount: i + 1, description: `cap ${i}` })),
  } });
  const list = atCap.json?.transactions ?? [];
  check("batch of exactly 100 items -> 201, 100 rows stored", atCap.status === 201 && list.length === 100 && rows(u) === 100, `got ${atCap.status} rows ${rows(u)}`);
  check("batch response keeps input order", list.length === 100 && list.every((t, i) => t.description === `cap ${i}` && t.amount === i + 1));

  reset();
  const valid = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: "250.50", description: "  lunch   with team ", category: "FOOD", transactionDate: "2026-09-12" },
    { amount: 19.999, description: "salary bit", type: "INCOME", category: "SALARY" },
    { amount: 33.333333, description: "unknown cat", category: "NOT_A_CATEGORY" },
  ] } });
  const stored = sql(`select amount, description, category, type, to_char("transactionDate", 'YYYY-MM-DD') from "PersonalTransaction" where "ownerId" = ${q(u.id)} order by amount`)
    .split(/\r?\n/).map((l) => l.split("|"));
  check("valid mixed batch -> 201 with 3 rows", valid.status === 201 && stored.length === 3, `got ${valid.status} ${valid.text.slice(0, 120)}`);
  const byDesc = Object.fromEntries(stored.map((r) => [r[1].replace(/\s+/g, " ").trim(), r]));
  const lunch = byDesc["lunch with team"];
  check("valid batch stores '250.50' as 250.5 FOOD EXPENSE on 2026-09-12",
    lunch?.[0] === "250.5" && lunch?.[2] === "FOOD" && lunch?.[3] === "EXPENSE" && lunch?.[4] === "2026-09-12", JSON.stringify(stored));
  check("valid batch stores the description cleaned ('  lunch   with team ' -> 'lunch with team')", lunch?.[1] === "lunch with team", JSON.stringify(lunch?.[1]));
  check("valid batch rounds 19.999 to 20 INCOME SALARY", byDesc["salary bit"]?.[0] === "20" && byDesc["salary bit"]?.[3] === "INCOME" && byDesc["salary bit"]?.[2] === "SALARY", JSON.stringify(byDesc["salary bit"]));
  check("valid batch rounds 33.333333 to 33.33 and normalises an unknown category to OTHER",
    byDesc["unknown cat"]?.[0] === "33.33" && byDesc["unknown cat"]?.[2] === "OTHER", JSON.stringify(byDesc["unknown cat"]));

  reset();
  const fn = `e2e_fail_${RUN.replace(/[^a-z0-9]/gi, "")}`;
  const failDesc = `e2e-dbfail-${RUN}`;
  let triggerReady = false;
  try {
    psqlScript(`CREATE OR REPLACE FUNCTION ${fn}() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.description = '${failDesc}' THEN RAISE EXCEPTION 'e2e forced insert failure'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ${fn} BEFORE INSERT ON "PersonalTransaction" FOR EACH ROW EXECUTE FUNCTION ${fn}();
`);
    triggerReady = true;
  } catch (error) {
    check("forced DB-failure trigger installed (test setup)", false, String(error.message ?? error).slice(0, 200));
  }
  if (triggerReady) {
    try {
      reset();
      const res = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
        { amount: 1, description: "dbfail ok 1" }, { amount: 2, description: failDesc }, { amount: 3, description: "dbfail ok 3" },
      ] } });
      const n = rows(u);
      check("batch whose 2nd item fails inside Postgres (forced trigger) -> error status, 0 rows stored (atomic)",
        res.status >= 400 && isMsg(res) && n === 0, `got ${res.status} rows ${n}`);
    } finally {
      psqlScript(`DROP TRIGGER IF EXISTS ${fn} ON "PersonalTransaction"; DROP FUNCTION IF EXISTS ${fn}();`);
    }
  }

  reset();
  const parallel = await Promise.all(Array.from({ length: 6 }, (_, i) => call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 1, description: `par ${i} a` }, { amount: 2, description: `par ${i} b` }, { amount: 3, description: `par ${i} c` },
  ] } })));
  check("6 concurrent batches without a key -> all 201, 18 rows, never 500",
    parallel.every((x) => x.status === 201) && rows(u) === 18, `${parallel.map((x) => x.status).join(",")} rows ${rows(u)}`);
}

async function invalidationChecks(r) {
  const u = await makeUser("p-inval");
  const s0 = await call("/api/personal/summary", { bearer: u.token });
  const { month: M, year: Y } = s0.json?.totals ?? {};
  const variants = ["?includeGroup=false", "", `?month=${M}&year=${Y}`, `?month=${M}`];

  for (const v of variants) await monthly(u, v);
  await r.set(`analytics:overview:${u.id}`, JSON.stringify({ seeded: true }), { EX: 600 });
  const created = await call(TX, { method: "POST", bearer: u.token, body: { amount: 120, description: `inval ${RUN}`, category: "FOOD" } });
  check("personal POST -> 201", created.status === 201, `got ${created.status}`);
  for (const v of variants) {
    const amt = await monthly(u, v);
    check(`summary${v || " (no params)"} reflects personal POST (0 -> 120)`, amt === 120, `got ${amt}`);
  }
  check("personal POST deletes analytics:overview:<uid>", (await r.exists(`analytics:overview:${u.id}`)) === 0);

  const keysBefore = new Set(await r.keys(`personal:summary:${u.id}:*`));
  await call("/api/personal/summary", { bearer: u.token });
  await call(`/api/personal/summary?month=${M}&year=${Y}`, { bearer: u.token });
  await call(`/api/personal/summary?month=${M}`, { bearer: u.token });
  const fresh = (await r.keys(`personal:summary:${u.id}:*`)).filter((k) => !keysBefore.has(k));
  const allKeys = await sortedKeys(r, `personal:summary:${u.id}:*`);
  check("summary no-params, ?month&year and ?month=current all share ONE resolved cache key",
    fresh.length <= 1 && allKeys.every((k) => !k.includes(":all:")), JSON.stringify(fresh.length ? fresh : allKeys));

  const sep = await call(TX, { method: "POST", bearer: u.token, body: { amount: 80, description: `move me ${RUN}`, transactionDate: `${Y}-${String(M === 1 ? 12 : M - 1).padStart(2, "0")}-15` } });
  const prevQs = M === 1 ? `?month=12&year=${Y - 1}` : `?month=${M - 1}&year=${Y}`;
  const prevBefore = await monthly(u, prevQs);
  const curBefore = await monthly(u, "");
  const moved = await call(`${TX}/${sep.json?.id}`, { method: "PUT", bearer: u.token, body: { amount: 80, description: `move me ${RUN}`, transactionDate: `${Y}-${String(M).padStart(2, "0")}-05` } });
  const prevAfter = await monthly(u, prevQs);
  const curAfter = await monthly(u, "");
  check("personal PUT moving a row to the current month -> 200, both months' summaries updated",
    moved.status === 200 && prevBefore === 80 && prevAfter === 0 && curAfter === curBefore + 80, `got ${moved.status} prev ${prevBefore}->${prevAfter} cur ${curBefore}->${curAfter}`);

  const g0 = await r.get(genKey(u));
  const batch = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [
    { amount: 1, description: "m1", transactionDate: "2026-07-10" },
    { amount: 2, description: "m2", transactionDate: "2026-08-10" },
    { amount: 3, description: "m3", transactionDate: "2026-09-10" },
  ] } });
  const g1 = await r.get(genKey(u));
  check("batch spanning 3 months -> 201 and bumps personal:gen exactly once (one invalidation per request)",
    batch.status === 201 && g1 !== null && Number(g1) - Number(g0 ?? 0) === 1, `got ${batch.status} gen ${g0} -> ${g1}`);

  const gDel0 = await r.get(genKey(u));
  await call(`${TX}/${created.json?.id}`, { method: "DELETE", bearer: u.token });
  const gDel1 = await r.get(genKey(u));
  check("personal DELETE without ?transactionDate bumps personal:gen", gDel1 !== null && gDel1 !== gDel0, `gen ${gDel0} -> ${gDel1}`);
}

async function insightsAndGroupChecks(r) {
  const p = await makeUser("p-ins-p");
  const qUser = await makeUser("p-ins-q");
  const own = await call(TX, { method: "POST", bearer: p.token, body: { amount: 100, description: `insights base ${RUN}`, category: "FOOD" } });
  check("personal POST for insights user -> 201", own.status === 201, `got ${own.status}`);
  const s0 = await call("/api/personal/summary", { bearer: p.token });
  const { month: M, year: Y } = s0.json?.totals ?? {};

  await seedInsight(r, p, Y, M);
  const explicit = await call(`/api/personal/insights?month=${M}&year=${Y}`, { bearer: p.token });
  check("seeded insight is served for explicit current month (test precondition: seed hits the live key)",
    explicit.status === 200 && explicit.json?.summary === MARKER, `got ${explicit.status} ${explicit.text.slice(0, 80)}`);
  const implicit = await call("/api/personal/insights", { bearer: p.token });
  check("insights with no month/year resolve to the same cache key as explicit current month",
    implicit.status === 200 && implicit.json?.summary === MARKER, `got ${implicit.status} ${implicit.text.slice(0, 80)}`);

  const sumBefore = await monthly(p, "");
  const ownOnlyBefore = await monthly(p, "?includeGroup=false");
  const gid = await createGroup(p, `p-ins-${RUN}`);
  await addMembers(p, gid, [qUser]);
  const genBefore = await r.get(genKey(p));
  const ge = await call("/api/expenses", { method: "POST", bearer: qUser.token, body: { amount: 300, description: `group dinner ${RUN}`, groupId: gid } });
  check("group expense 300 by Q split with P -> 201", ge.status === 201, `got ${ge.status} ${ge.text.slice(0, 100)}`);
  const genAfter = await r.get(genKey(p));
  check("group expense involving P bumps P's personal:gen counter", genAfter !== null && genAfter !== genBefore, `gen ${genBefore} -> ${genAfter}`);
  const sumAfter = await monthly(p, "");
  check("P's summary reflects the group expense share (+150) right after the group mutation", sumAfter === sumBefore + 150, `${sumBefore} -> ${sumAfter}`);
  const ownOnlyAfter = await monthly(p, "?includeGroup=false");
  check("P's summary with includeGroup=false still excludes the group share (separate cache entry)",
    ownOnlyBefore === 100 && ownOnlyAfter === 100, `${ownOnlyBefore} -> ${ownOnlyAfter}`);
  const insAfter = await call(`/api/personal/insights?month=${M}&year=${Y}`, { bearer: p.token });
  check("cached insight is not served after a group expense involving P", insAfter.json?.summary !== MARKER, `got ${insAfter.status} ${insAfter.text.slice(0, 80)}`);

  await seedInsight(r, p, Y, M);
  const genPut0 = await r.get(genKey(p));
  const put = await call(`/api/expenses/${ge.json?.id}`, { method: "PUT", bearer: qUser.token, body: { amount: 400, description: `group dinner ${RUN}` } });
  const genPut1 = await r.get(genKey(p));
  check("group expense PUT -> 200 and bumps P's personal:gen", put.status === 200 && genPut1 !== null && genPut1 !== genPut0, `got ${put.status} gen ${genPut0} -> ${genPut1}`);
  const sumPut = await monthly(p, "");
  check("P's summary reflects the edited group share (+200)", sumPut === sumBefore + 200, `${sumBefore} -> ${sumPut}`);
  const insPut = await call(`/api/personal/insights?month=${M}&year=${Y}`, { bearer: p.token });
  check("cached insight is not served after a group expense PUT", insPut.json?.summary !== MARKER, `got ${insPut.text.slice(0, 80)}`);

  await seedInsight(r, p, Y, M);
  const genDel0 = await r.get(genKey(p));
  const del = await call(`/api/expenses/${ge.json?.id}`, { method: "DELETE", bearer: qUser.token });
  const genDel1 = await r.get(genKey(p));
  check("group expense DELETE -> 200 and bumps P's personal:gen", del.status === 200 && genDel1 !== null && genDel1 !== genDel0, `got ${del.status} gen ${genDel0} -> ${genDel1}`);
  const sumDel = await monthly(p, "");
  check("P's summary drops the deleted group share", sumDel === sumBefore, `${sumBefore} -> ${sumDel}`);
  const insDel = await call(`/api/personal/insights?month=${M}&year=${Y}`, { bearer: p.token });
  check("cached insight is not served after a group expense DELETE", insDel.json?.summary !== MARKER, `got ${insDel.text.slice(0, 80)}`);

  await seedInsight(r, p, Y, M);
  await call(TX, { method: "POST", bearer: p.token, body: { amount: 5, description: `insights clear ${RUN}` } });
  const insOwn = await call(`/api/personal/insights?month=${M}&year=${Y}`, { bearer: p.token });
  check("cached insight is not served after a personal POST", insOwn.json?.summary !== MARKER, `got ${insOwn.text.slice(0, 80)}`);
}

async function idempotencyChecks(r) {
  const u = await makeUser("p-idem");
  const other = await makeUser("p-idem-other");

  const key = idemKey();
  const body = { amount: 42, description: `idem ${RUN}`, category: "FOOD" };
  const first = await call(TX, { method: "POST", bearer: u.token, body, headers: { "Idempotency-Key": key } });
  const genAfterFirst = await r.get(genKey(u));
  const second = await call(TX, { method: "POST", bearer: u.token, body: { category: "FOOD", description: `idem ${RUN}`, amount: 42 }, headers: { "Idempotency-Key": key } });
  check("POST transactions with a key -> 201, not marked replayed", first.status === 201 && !replayed(first), `got ${first.status}`);
  check("same key + same body (keys reordered) -> 201 replay with Idempotent-Replayed: true and the same body",
    second.status === 201 && replayed(second) && second.json?.id === first.json?.id && second.text === first.text, `got ${second.status} replayed=${replayed(second)}`);
  check("same key + same body stores exactly one row", rows(u, `description = ${q(`idem ${RUN}`)}`) === 1, `rows ${rows(u, `description = ${q(`idem ${RUN}`)}`)}`);
  check("an idempotent replay does not bump personal:gen", (await r.get(genKey(u))) === genAfterFirst);

  const reused = await call(TX, { method: "POST", bearer: u.token, body: { ...body, amount: 43 }, headers: { "Idempotency-Key": key } });
  check("same key + different body -> 422 IDEMPOTENCY_KEY_REUSED, still one row",
    reused.status === 422 && reused.json?.code === "IDEMPOTENCY_KEY_REUSED"
      && reused.json?.message === "Idempotency-Key was already used for a different request"
      && rows(u, `description = ${q(`idem ${RUN}`)}`) === 1, `got ${reused.status} ${reused.text.slice(0, 120)}`);

  for (const bad of ["short", "has spaces in it", "x".repeat(129), "bad$chars!here"]) {
    const res = await call(TX, { method: "POST", bearer: u.token, body: { amount: 1, description: `badkey ${RUN}` }, headers: { "Idempotency-Key": bad } });
    check(`invalid Idempotency-Key ${JSON.stringify(bad.length > 20 ? `${bad.slice(0, 8)}...(${bad.length})` : bad)} -> 400 'Invalid Idempotency-Key', nothing stored`,
      res.status === 400 && res.json?.message === "Invalid Idempotency-Key" && rows(u, `description = ${q(`badkey ${RUN}`)}`) === 0, `got ${res.status}`);
  }
  const edge = await call(TX, { method: "POST", bearer: u.token, body: { amount: 1, description: `edgekey ${RUN}` }, headers: { "Idempotency-Key": `A_b.c:d-${"9".repeat(120)}` } });
  check("128-char key using every allowed character class -> 201", edge.status === 201, `got ${edge.status}`);

  const noKey = await Promise.all([1, 2].map(() => call(TX, { method: "POST", bearer: u.token, body: { amount: 2, description: `nokey ${RUN}` } })));
  check("two POSTs without a key -> both 201, two rows (no dedup)", noKey.every((x) => x.status === 201) && rows(u, `description = ${q(`nokey ${RUN}`)}`) === 2);

  const shared = idemKey();
  const sharedBody = { amount: 3, description: `shared key ${RUN}` };
  const a = await call(TX, { method: "POST", bearer: u.token, body: sharedBody, headers: { "Idempotency-Key": shared } });
  const b = await call(TX, { method: "POST", bearer: other.token, body: sharedBody, headers: { "Idempotency-Key": shared } });
  check("same key used by two different users -> both 201, neither replayed, one row each",
    a.status === 201 && b.status === 201 && !replayed(b) && b.json?.id !== a.json?.id
      && rows(other, `description = ${q(`shared key ${RUN}`)}`) === 1, `got ${a.status},${b.status} replayed=${replayed(b)}`);
  const crossPath = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [sharedBody] }, headers: { "Idempotency-Key": shared } });
  check("a key used on /transactions is independent on /batch -> 201 (not 422)", crossPath.status === 201 && !replayed(crossPath), `got ${crossPath.status}`);

  const relKey = idemKey();
  const failed = await call(TX, { method: "POST", bearer: u.token, body: { amount: -1, description: `release ${RUN}` }, headers: { "Idempotency-Key": relKey } });
  const failedAgain = await call(TX, { method: "POST", bearer: u.token, body: { amount: -1, description: `release ${RUN}` }, headers: { "Idempotency-Key": relKey } });
  const fixed = await call(TX, { method: "POST", bearer: u.token, body: { amount: 1, description: `release ${RUN}` }, headers: { "Idempotency-Key": relKey } });
  check("a 400 with a key is not stored: retry -> 400 again (not replayed), corrected body with the same key -> 201",
    failed.status === 400 && failedAgain.status === 400 && !replayed(failedAgain) && fixed.status === 201 && !replayed(fixed),
    `got ${failed.status},${failedAgain.status},${fixed.status}`);
  const unKey = idemKey();
  const unauth = await call(TX, { method: "POST", body: sharedBody, headers: { "Idempotency-Key": unKey } });
  const authed = await call(TX, { method: "POST", bearer: u.token, body: sharedBody, headers: { "Idempotency-Key": unKey } });
  check("a 401 with a key is not stored: the same key then works for the signed-in user (201, not replayed)",
    unauth.status === 401 && authed.status === 201 && !replayed(authed), `got ${unauth.status},${authed.status}`);

  const raceKey = idemKey();
  const raceDesc = `idem race ${RUN}`;
  const race = await Promise.all(Array.from({ length: 8 }, () => call(TX, { method: "POST", bearer: u.token, body: { amount: 7, description: raceDesc }, headers: { "Idempotency-Key": raceKey } })));
  const created = race.filter((x) => x.status === 201);
  const inProgress = race.filter((x) => x.status === 409);
  check("8 concurrent POSTs with one key -> exactly one row stored", rows(u, `description = ${q(raceDesc)}`) === 1, `rows ${rows(u, `description = ${q(raceDesc)}`)}`);
  check("8 concurrent POSTs with one key -> only 201/409, never 500, all 201s carry the same id",
    created.length >= 1 && created.length + inProgress.length === 8 && new Set(created.map((x) => x.json?.id)).size === 1,
    race.map((x) => x.status).join(","));
  check("concurrent duplicates get 409 IDEMPOTENCY_IN_PROGRESS with Retry-After",
    inProgress.every((x) => x.json?.code === "IDEMPOTENCY_IN_PROGRESS" && x.json?.message === "This request is already being processed" && x.headers.get("retry-after") === "1"),
    inProgress.map((x) => `${x.json?.code}/${x.headers.get("retry-after")}`).join(","));

  const bKey = idemKey();
  const bBody = { expenses: [{ amount: 1, description: `ib ${RUN} 1` }, { amount: 2, description: `ib ${RUN} 2` }] };
  const b1 = await call(BATCH, { method: "POST", bearer: u.token, body: bBody, headers: { "Idempotency-Key": bKey } });
  const b2 = await call(BATCH, { method: "POST", bearer: u.token, body: bBody, headers: { "Idempotency-Key": bKey } });
  check("batch same key + same body -> 201 replay with Idempotent-Replayed: true and identical body",
    b1.status === 201 && b2.status === 201 && replayed(b2) && b2.text === b1.text, `got ${b1.status},${b2.status} replayed=${replayed(b2)}`);
  check("batch replay stores the set once (2 rows)", rows(u, `description like ${q(`ib ${RUN} %`)}`) === 2, `rows ${rows(u, `description like ${q(`ib ${RUN} %`)}`)}`);
  const b3 = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [{ amount: 9, description: `ib ${RUN} 3` }] }, headers: { "Idempotency-Key": bKey } });
  check("batch same key + different body -> 422 IDEMPOTENCY_KEY_REUSED, nothing new stored",
    b3.status === 422 && b3.json?.code === "IDEMPOTENCY_KEY_REUSED" && rows(u, `description like ${q(`ib ${RUN} %`)}`) === 2, `got ${b3.status}`);
  const b4 = await call(BATCH, { method: "POST", bearer: u.token, body: { expenses: [{ amount: 1, description: `ibad ${RUN}` }] }, headers: { "Idempotency-Key": "nope" } });
  check("batch invalid Idempotency-Key -> 400 'Invalid Idempotency-Key', nothing stored",
    b4.status === 400 && b4.json?.message === "Invalid Idempotency-Key" && rows(u, `description = ${q(`ibad ${RUN}`)}`) === 0, `got ${b4.status}`);

  const brKey = idemKey();
  const brBody = { expenses: [1, 2, 3].map((i) => ({ amount: i, description: `ibr ${RUN} ${i}` })) };
  const br = await Promise.all(Array.from({ length: 6 }, () => call(BATCH, { method: "POST", bearer: u.token, body: brBody, headers: { "Idempotency-Key": brKey } })));
  check("6 concurrent batches with one key -> one set of 3 rows, only 201/409, never 500",
    rows(u, `description like ${q(`ibr ${RUN} %`)}`) === 3 && br.every((x) => x.status === 201 || x.status === 409) && br.some((x) => x.status === 201),
    `${br.map((x) => x.status).join(",")} rows ${rows(u, `description like ${q(`ibr ${RUN} %`)}`)}`);
}

// Rows saved before the Phase 4 caps: resending the stored description/date unchanged must not block an amount edit.
async function legacyValueChecks() {
  const u = await makeUser("p-legacy");
  const created = await call(TX, { method: "POST", bearer: u.token, body: { amount: 40, description: `legacy txn ${RUN}`, category: "FOOD" } });
  check("legacy setup: personal POST -> 201", created.status === 201, `got ${created.status}`);
  const id = created.json?.id;
  const longDesc = `Legacy ${RUN} ${"x".repeat(230)}`;
  sql(`update "PersonalTransaction" set description = ${q(longDesc)}, "transactionDate" = '1999-05-01 12:00:00' where id = ${q(id)}`);
  const stored = () => sql(`select amount || '|' || description || '|' || to_char("transactionDate", 'YYYY-MM-DD HH24:MI:SS') from "PersonalTransaction" where id = ${q(id)}`);
  const put = (body) => call(`${TX}/${id}`, { method: "PUT", bearer: u.token, body });

  let res = await put({ amount: 45, description: longDesc, transactionDate: "1999-05-01" });
  check("legacy personal PUT resending the stored 250-char description and pre-2000 date -> 200, both kept",
    res.status === 200 && stored() === `45|${longDesc}|1999-05-01 12:00:00`, `${res.status} ${res.json?.message ?? ""} ${stored()}`);
  res = await put({ amount: 46, description: ` ${longDesc} `, transactionDate: "1999-05-01T12:00:00.000Z" });
  check("legacy personal PUT with the stored values padded / as a full timestamp -> 200, both kept",
    res.status === 200 && stored() === `46|${longDesc}|1999-05-01 12:00:00`, `${res.status} ${res.json?.message ?? ""} ${stored()}`);
  res = await put({ amount: 47, description: `${longDesc}y` });
  check("legacy personal PUT with a changed over-long description -> 400 cap message",
    res.status === 400 && res.json?.message === "Description must be 200 characters or fewer" && stored().startsWith("46|"), `${res.status} ${res.json?.message}`);
  res = await put({ amount: 47, description: longDesc, transactionDate: "1998-01-01" });
  check("legacy personal PUT with a new pre-2000 date -> 400 range message",
    res.status === 400 && /^Transaction date must be between/.test(res.json?.message ?? "") && stored().startsWith("46|"), `${res.status} ${res.json?.message}`);
  res = await put({ amount: 48, description: "fresh text", transactionDate: "2024-03-10" });
  check("legacy personal PUT with new valid values -> 200 and both replaced",
    res.status === 200 && stored() === "48|fresh text|2024-03-10 00:00:00", `${res.status} ${stored()}`);
}

// Q15 (Phase 8): the app sends its local month to the overview; only the server's current month is cached.
async function overviewMonthChecks(r) {
  const u = await makeUser("p-overview");
  const key = `analytics:overview:${u.id}`;
  const overview = (qs = "") => call(`/api/analytics/overview${qs}`, { bearer: u.token });
  const now = new Date();
  const past = new Date(now.getFullYear(), now.getMonth() - 2, 15);
  const pastQs = `?month=${past.getMonth() + 1}&year=${past.getFullYear()}`;
  const pastDate = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, "0")}-15`;

  const unauth = await call(`/api/analytics/overview?month=13`);
  check("overview: no session with a bad month -> 401 first", unauth.status === 401, `got ${unauth.status}`);

  for (const qs of ["?month=13&year=2026", "?month=0&year=2026", "?month=abc&year=2026", "?month=5&year=1999", `?month=5&year=${now.getFullYear() + 2}`]) {
    const res = await overview(qs);
    check(`overview ${qs} -> 400 Invalid month or year`, res.status === 400 && res.json?.message === "Invalid month or year", `${res.status} ${res.json?.message}`);
  }

  const created = await call(TX, { method: "POST", bearer: u.token, body: { amount: 123.45, description: `overview past ${RUN}`, transactionDate: pastDate } });
  check("overview setup: past-month personal POST -> 201", created.status === 201, `got ${created.status}`);

  let res = await overview();
  check("overview without params -> 200, current month (past row not counted)", res.status === 200 && res.json?.personal?.thisMonthAmount === 0, `${res.status} ${res.json?.personal?.thisMonthAmount}`);
  check("overview without params is cached under analytics:overview:<uid>", (await r.exists(key)) === 1);

  check("overview cache entry names its month", JSON.parse((await r.get(key)) ?? "{}").period === `${now.getFullYear()}-${now.getMonth() + 1}`);

  // Written just before the server's month turned over: the same key, last month's numbers.
  await r.set(key, JSON.stringify({ period: `${past.getFullYear()}-${past.getMonth() + 1}`, overview: { seeded: "stale" } }), { EX: 600 });
  res = await overview();
  check("overview ignores a cached entry for another month (month turnover) and recomputes",
    res.status === 200 && res.json?.seeded === undefined && res.json?.personal?.thisMonthAmount === 0, JSON.stringify(res.json).slice(0, 80));

  await r.set(key, JSON.stringify({ period: `${now.getFullYear()}-${now.getMonth() + 1}`, overview: { seeded: true } }), { EX: 600 });
  res = await overview(pastQs);
  check("overview for a past month -> computed, not the cached current month",
    res.status === 200 && res.json?.seeded !== true && res.json?.personal?.thisMonthAmount === 123.45,
    `${res.status} ${JSON.stringify(res.json?.personal?.thisMonthAmount ?? res.json)}`);
  check("overview for a past month leaves the current-month cache entry alone", JSON.parse((await r.get(key)) ?? "{}").overview?.seeded === true);

  res = await overview(`?month=${now.getMonth() + 1}&year=${now.getFullYear()}`);
  check("overview with the server's current month explicitly -> the same cache entry", res.status === 200 && res.json?.seeded === true, JSON.stringify(res.json).slice(0, 80));
  res = await overview(`?month=${now.getMonth() + 1}`);
  check("overview with month only -> year defaults, same cache entry", res.status === 200 && res.json?.seeded === true, JSON.stringify(res.json).slice(0, 80));

  await r.del(key);
  res = await overview(pastQs);
  check("overview for a past month writes no cache entry", res.status === 200 && (await r.exists(key)) === 0);
}

export default async function run() {
  const r = await redis();
  await overviewMonthChecks(r);
  await deleteCacheChecks();
  await batchChecks();
  await invalidationChecks(r);
  await insightsAndGroupChecks(r);
  await idempotencyChecks(r);
  await legacyValueChecks();
}
