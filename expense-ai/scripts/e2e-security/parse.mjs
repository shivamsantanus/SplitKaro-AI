import fs from "node:fs";
import { RUN, addMembers, call, check, createGroup, makeUser, redis, sql, q } from "./lib.mjs";

const LOG = process.env.E2E_SERVER_LOG
  ?? "C:/Users/HP/AppData/Local/Temp/claude/d--SplitKaro-AI-expense-ai/458131fc-72fe-4aa5-8d01-e462831ca27f/tasks/bn2vj2xyy.output";
const GROUP_CAP = 1000;
const PERSONAL_CAP = 3000;
const PARSE_LIMIT = 20;
const INSIGHTS_LIMIT = 30;
const LEAKY = /Invalid `prisma|PrismaClient|Unexpected token|SyntaxError|is not a function|Cannot read properties|src[\\/]|\.ts:|\n\s+at /;

const show = (r) => `${r.status} ${r.text.slice(0, 160)}`;
const isMessageBody = (r) => typeof r.json?.message === "string" && r.json.error === undefined && !LEAKY.test(r.text);
const logSize = () => { try { return fs.statSync(LOG).size; } catch { return null; } };
const logSince = (offset) => {
  try {
    const fd = fs.openSync(LOG, "r");
    const len = fs.fstatSync(fd).size - offset;
    const buf = Buffer.alloc(Math.max(len, 0));
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch { return null; }
};

export default async function run() {
  const owner = await makeUser("parse-owner");
  const member = await makeUser("parse-member");
  const stranger = await makeUser("parse-stranger");
  const former = await makeUser("parse-former");
  const gid = await createGroup(owner, `sec-parse-${RUN}`);
  const added = await addMembers(owner, gid, [member, former]);
  if (added.status >= 300) throw new Error(`add members failed: ${show(added)}`);
  const guest = await call(`/api/groups/${gid}/members/placeholder`, { method: "POST", bearer: owner.token, body: { name: `Guest ${RUN}` } });
  if (guest.status >= 300) throw new Error(`add guest failed: ${show(guest)}`);
  sql(`delete from "GroupMember" where "groupId" = ${q(gid)} and "userId" = ${q(former.id)}`);
  const memberIds = sql(`select "userId" from "GroupMember" where "groupId" = ${q(gid)}`).split(/\r?\n/).filter(Boolean);
  const parse = (user, body, opts = {}) => call(`/api/groups/${opts.gid ?? gid}/parse`, { method: "POST", bearer: user?.token, body, ...opts });
  const personal = (user, body, opts = {}) => call("/api/personal/parse", { method: "POST", bearer: user?.token, body, ...opts });
  const leaksIds = (r) => [...memberIds, owner.id, member.id, stranger.id, former.id].some((id) => r.text.includes(id));

  // Membership (Q3-1, Q3-7, Q3-8)
  let r = await parse(member, { message: "paid 500 for dinner" });
  check("member parse 'paid 500 for dinner' -> 200 suggestion amount 500", r.status === 200 && r.json?.suggestion?.amount === 500, show(r));
  check("member parse: payer is the caller, split defaults to every member incl. guest",
    r.json?.suggestion?.paidByUserId === member.id
      && memberIds.length === 3
      && memberIds.every((id) => r.json?.suggestion?.activeSplitMembers?.includes(id))
      && r.json.suggestion.activeSplitMembers.length === 3,
    show(r));
  r = await parse(owner, { message: "paid 500 for dinner" });
  check("owner parse -> 200", r.status === 200 && r.json?.suggestion?.amount === 500, show(r));

  r = await parse(stranger, { message: "500 for dinner" });
  check("non-member parse -> 403 'You are not a member of this group'",
    r.status === 403 && r.json?.message === "You are not a member of this group", show(r));
  check("non-member parse: no member or caller ids in body", !leaksIds(r) && !r.json?.suggestion, show(r));

  r = await parse(former, { message: "500 for dinner" });
  check("removed member parse -> 403", r.status === 403 && !leaksIds(r), show(r));

  r = await parse(stranger, { message: "500 for dinner" }, { gid: "solo-transactions" });
  check("solo-transactions parse -> 403/404 with no data", (r.status === 403 || r.status === 404) && !r.json?.suggestion && isMessageBody(r), show(r));
  r = await parse(stranger, { message: "500 for dinner" }, { gid: crypto.randomUUID() });
  check("unknown group parse -> 403/404 with no data", (r.status === 403 || r.status === 404) && !r.json?.suggestion && isMessageBody(r), show(r));

  sql(`update "Group" set "isArchived" = true where id = ${q(gid)}`);
  r = await parse(member, { message: "paid 500 for dinner" });
  check("member parse on archived group still -> 200", r.status === 200 && r.json?.suggestion?.amount === 500, show(r));
  sql(`update "Group" set "isArchived" = false where id = ${q(gid)}`);

  // Body validation and auth order (Q3-4)
  const logStart = logSize();
  // V8's JSON SyntaxError quotes inputs up to ~16 chars in full, so a short UPI-like canary would show up verbatim.
  const canary = `u${RUN}@okaxis`;
  r = await parse(undefined, undefined, { rawBody: canary });
  check("unauth + malformed JSON -> 401", r.status === 401 && isMessageBody(r), show(r));
  r = await parse(undefined, { message: "500 for dinner" });
  check("unauth + valid body -> 401", r.status === 401 && isMessageBody(r), show(r));
  r = await parse(member, undefined, { rawBody: canary });
  check("malformed JSON -> 400 'Invalid request body'", r.status === 400 && r.json?.message === "Invalid request body", show(r));
  r = await parse(member, undefined, { rawBody: "" });
  check("empty body -> 400 'Invalid request body'", r.status === 400 && r.json?.message === "Invalid request body", show(r));
  for (const raw of ["null", "123", "\"500 for dinner\""]) {
    r = await parse(member, undefined, { rawBody: raw });
    check(`non-object JSON ${raw} -> 400 'Invalid request body'`, r.status === 400 && r.json?.message === "Invalid request body", show(r));
  }
  r = await parse(member, undefined, { rawBody: "[]" });
  check("array body -> 400 { message }", r.status === 400 && isMessageBody(r), show(r));
  for (const [label, body] of [["missing", {}], ["blank", { message: "   " }], ["number", { message: 123 }], ["object", { message: { a: 1 } }], ["array", { message: ["500"] }]]) {
    r = await parse(member, body);
    check(`${label} message -> 400 { message }`, r.status === 400 && isMessageBody(r), show(r));
  }

  r = await personal(undefined, undefined, { rawBody: canary });
  check("personal: unauth + malformed JSON -> 401", r.status === 401 && isMessageBody(r), show(r));
  r = await personal(member, undefined, { rawBody: canary });
  check("personal: malformed JSON -> 400 'Invalid request body'", r.status === 400 && r.json?.message === "Invalid request body", show(r));
  r = await personal(member, undefined, { rawBody: "null" });
  check("personal: null body -> 400 'Invalid request body'", r.status === 400 && r.json?.message === "Invalid request body", show(r));
  for (const [label, body] of [["missing", {}], ["blank", { text: "  " }], ["number", { text: 5 }], ["object", { text: { a: 1 } }]]) {
    r = await personal(member, body);
    check(`personal: ${label} text -> 400 { message }`, r.status === 400 && isMessageBody(r), show(r));
  }

  // Length caps (Q3-2, Q3-9)
  const atCap = "paid 500 for " + "a".repeat(GROUP_CAP - 13);
  r = await parse(member, { message: atCap });
  check(`group message of exactly ${GROUP_CAP} chars -> 200`, r.status === 200 && r.json?.suggestion?.amount === 500, show(r));
  r = await parse(member, { message: `   ${atCap}   ` });
  check("cap measures the trimmed message", r.status === 200 && r.json?.suggestion?.amount === 500, show(r));
  r = await parse(member, { message: atCap + "a" });
  check(`group message of ${GROUP_CAP + 1} chars -> 400 { message }`, r.status === 400 && isMessageBody(r) && !r.json?.suggestion, show(r));
  const t0 = Date.now();
  r = await parse(member, { message: "for a ".repeat(2000) + "1" });
  check("quadratic-regex payload (12k chars) -> 400, rejected before parsing", r.status === 400 && isMessageBody(r), `${show(r)} in ${Date.now() - t0}ms`);

  r = await personal(member, { text: "coffee 80 " + "x".repeat(PERSONAL_CAP - 10) });
  check(`personal text of exactly ${PERSONAL_CAP} chars passes validation`, r.status === 200 || (![400, 413, 429].includes(r.status) && isMessageBody(r)), show(r));
  r = await personal(member, { text: "coffee 80 " + "x".repeat(PERSONAL_CAP - 9) });
  check(`personal text of ${PERSONAL_CAP + 1} chars -> 400 { message }`, r.status === 400 && isMessageBody(r), show(r));

  // Regex fallback (Q3-5, Q3-13)
  r = await parse(member, { message: "dinner with friends" });
  check("no amount -> 400 { message } (not { error })", r.status === 400 && isMessageBody(r) && /amount/i.test(r.json?.message ?? ""), show(r));
  r = await parse(member, { message: "0 for dinner" });
  check("amount 0 -> 400 { message }, no suggestion", r.status === 400 && isMessageBody(r) && !r.json?.suggestion, show(r));
  r = await parse(member, { message: "0.5 for chai" });
  check("amount 0.5 -> 200", r.status === 200 && r.json?.suggestion?.amount === 0.5, show(r));

  r = await personal(member, { text: "coffee 80" });
  check("personal: valid text reaches the AI (not 4xx; locally 500 'Something went wrong')",
    r.status === 200 || (r.status === 500 && r.json?.message === "Something went wrong" && !LEAKY.test(r.text)), show(r));

  await new Promise((res) => setTimeout(res, 500));
  const log = logStart === null ? null : logSince(logStart);
  check("server log has no request-body canary", log !== null && !log.includes(canary), log === null ? "log unreadable" : log.includes(canary) ? "canary found in server log" : "");

  // Rate limits (Q3-3, Q3-12), each on fresh users so the other checks keep their budget
  const limited = await makeUser("parse-rl");
  const rlGroup = await createGroup(limited, `sec-parse-rl-${RUN}`);
  const statuses = [];
  for (let i = 0; i <= PARSE_LIMIT; i++) {
    statuses.push((await parse(limited, { message: "paid 500 for dinner" }, { gid: rlGroup })).status);
  }
  const over = await parse(limited, { message: "paid 500 for dinner" }, { gid: rlGroup });
  check(`group parse: first ${PARSE_LIMIT} per minute -> 200`, statuses.slice(0, PARSE_LIMIT).every((s) => s === 200), statuses.join(","));
  check(`group parse: request ${PARSE_LIMIT + 1} -> 429 { message }`, statuses[PARSE_LIMIT] === 429 && over.status === 429 && isMessageBody(over), `${statuses[PARSE_LIMIT]} / ${show(over)}`);
  check("group parse 429 carries Retry-After", over.status === 429 && Number(over.headers.get("retry-after")) > 0, String(over.headers.get("retry-after")));
  r = await personal(limited, { text: "coffee 80" });
  check("personal parse shares the exhausted parse bucket -> 429", r.status === 429 && isMessageBody(r), show(r));
  r = await parse(limited, undefined, { gid: rlGroup, rawBody: "{" });
  check("rate-limited user with malformed body still -> 400, not 429", r.status === 400, show(r));
  const peer = await makeUser("parse-rl-peer");
  await addMembers(limited, rlGroup, [peer]);
  r = await parse(peer, { message: "paid 500 for dinner" }, { gid: rlGroup });
  check("another member of the same group is not affected by the limit", r.status === 200, show(r));

  const limitedP = await makeUser("parse-rl-personal");
  const pStatuses = [];
  for (let i = 0; i <= PARSE_LIMIT; i++) pStatuses.push((await personal(limitedP, { text: "coffee 80" })).status);
  check(`personal parse: first ${PARSE_LIMIT} not 429`, pStatuses.slice(0, PARSE_LIMIT).every((s) => s !== 429), pStatuses.join(","));
  check(`personal parse: request ${PARSE_LIMIT + 1} -> 429`, pStatuses[PARSE_LIMIT] === 429, pStatuses.join(","));

  const insightsUser = await makeUser("parse-insights");
  const today = new Date().toISOString().slice(0, 10);
  const tx = await call("/api/personal/transactions", {
    method: "POST", bearer: insightsUser.token,
    body: { amount: 250, description: "groceries", category: "FOOD", type: "EXPENSE", transactionDate: today },
  });
  if (tx.status !== 201) throw new Error(`personal transaction create failed: ${show(tx)}`);
  const now = new Date();
  const ym = `year=${now.getFullYear()}&month=${now.getMonth() + 1}`;
  r = await call(`/api/personal/insights?${ym}`, { bearer: insightsUser.token });
  check("insights valid month -> 200", r.status === 200 && Array.isArray(r.json?.insights), show(r));
  for (const qs of [`year=${now.getFullYear()}&month=13`, `year=${now.getFullYear()}&month=0`, "year=1999&month=5", `year=${now.getFullYear() + 5}&month=1`, "month=-1"]) {
    r = await call(`/api/personal/insights?${qs}`, { bearer: insightsUser.token });
    check(`insights ${qs} -> 400 { message }`, r.status === 400 && isMessageBody(r), show(r));
  }
  r = await call(`/api/personal/insights`, { bearer: insightsUser.token });
  check("insights without month/year -> 200", r.status === 200, show(r));
  const iStatuses = [];
  for (let i = 0; i <= INSIGHTS_LIMIT; i++) iStatuses.push((await call(`/api/personal/insights?${ym}`, { bearer: insightsUser.token })).status);
  check(`insights: AI-calling cache misses hit 429 within ${INSIGHTS_LIMIT + 3} requests`, iStatuses.includes(429), iStatuses.join(","));
  r = await call(`/api/personal/parse`, { method: "POST", bearer: insightsUser.token, body: { text: "coffee 80" } });
  check("insights limit uses its own bucket (parse still allowed)", r.status !== 429, show(r));
  // Daily parse bucket (review #6, #12): only minute-allowed requests charge it, and its 429 is distinguishable
  check("minute 429 -> code rate_limited, Retry-After 60", over.json?.code === "rate_limited" && over.headers.get("retry-after") === "60", show(over));
  const rds = await redis();
  const dayUser = await makeUser("parse-day");
  const dayGroup = await createGroup(dayUser, `sec-parse-day-${RUN}`);
  const dayKey = `ratelimit:ai-parse-day:${dayUser.id}`;
  await rds.set(dayKey, "299", { EX: 1000 });
  r = await parse(dayUser, { message: "paid 500 for dinner" }, { gid: dayGroup });
  check("daily request 300 -> 200", r.status === 200, show(r));
  r = await parse(dayUser, { message: "paid 500 for dinner" }, { gid: dayGroup });
  const dayRetry = Number(r.headers.get("retry-after"));
  check("daily request 301 -> 429 code daily_limit { message }", r.status === 429 && r.json?.code === "daily_limit" && isMessageBody(r), show(r));
  check("daily 429 Retry-After is the key's remaining TTL (1..1000)", dayRetry >= 1 && dayRetry <= 1000, String(r.headers.get("retry-after")));
  r = await personal(dayUser, { text: "coffee 80" });
  check("personal parse shares the daily bucket -> 429 daily_limit", r.status === 429 && r.json?.code === "daily_limit" && Number(r.headers.get("retry-after")) <= 1000, show(r));

  const minuteUser = await makeUser("parse-day-minute");
  const minuteGroup = await createGroup(minuteUser, `sec-parse-day-minute-${RUN}`);
  const minuteDayKey = `ratelimit:ai-parse-day:${minuteUser.id}`;
  await rds.set(minuteDayKey, "5", { EX: 1000 });
  await rds.set(`ratelimit:ai-parse:${minuteUser.id}`, "20", { EX: 60 });
  r = await parse(minuteUser, { message: "paid 500 for dinner" }, { gid: minuteGroup });
  check("minute-limited group parse -> 429 rate_limited", r.status === 429 && r.json?.code === "rate_limited", show(r));
  r = await personal(minuteUser, { text: "coffee 80" });
  check("minute-limited personal parse -> 429 rate_limited", r.status === 429 && r.json?.code === "rate_limited", show(r));
  let dayCount = await rds.get(minuteDayKey);
  check("minute-limited requests do not charge the daily bucket", dayCount === "5", String(dayCount));
  await rds.del(`ratelimit:ai-parse:${minuteUser.id}`);
  r = await parse(minuteUser, { message: "paid 500 for dinner" }, { gid: minuteGroup });
  dayCount = await rds.get(minuteDayKey);
  check("an allowed request does charge the daily bucket", r.status === 200 && dayCount === "6", `${show(r)} / day=${dayCount}`);
}
