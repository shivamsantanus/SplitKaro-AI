// Phase 4 "bots" area: Telegram + WhatsApp webhooks. Atomic draft claim (double tap,
// redelivery), all-or-nothing personal saves, group saves through the group expense service
// (exact equal splits, cache invalidation, realtime publish), the shared AI parse quota and
// the per-chat flood limit. Drafts are seeded straight into Redis, so no test reaches Gemini.
import crypto from "node:crypto";
import fs from "node:fs";
import { RUN, addMembers, call, check, createGroup, makeUser, q, redis, sql } from "../e2e-security/lib.mjs";

const TG_SECRET = crypto.createHash("sha256").update(process.env.TELEGRAM_BOT_TOKEN ?? "").digest("hex").slice(0, 32);
const WA_SECRET = process.env.WHATSAPP_APP_SECRET ?? "e2e-wa-app-secret";
const RACE = 6;
const WEBHOOK_MAX_MS = 15000;
const EVENT_SETTLE_MS = 500;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);
// The bots' "today" is the IST calendar date (between 00:00 and 05:30 IST it differs from UTC).
const istToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

const SERVER_LOG = process.env.E2E_SERVER_LOG;
const logSize = () => { try { return fs.statSync(SERVER_LOG).size; } catch { return -1; } };
const logSince = (offset) => {
  if (offset < 0) return null;
  const fd = fs.openSync(SERVER_LOG, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - offset));
    fs.readSync(fd, buf, 0, buf.length, offset);
    return buf.toString("utf8");
  } finally { fs.closeSync(fd); }
};

const timings = [];
async function timed(via, work) {
  const started = Date.now();
  const res = await work();
  timings.push({ via, ms: Date.now() - started, status: res.status });
  return res;
}

// Telegram chat ids far outside the real id ranges, so outbound sends can never reach a person.
const newChatId = () => -7_000_000_000_000_000 - Math.floor(Math.random() * 1e12);
const newPhone = () => `999${String(Math.floor(Math.random() * 1e10)).padStart(10, "0")}`;
let updateSeq = Math.floor(Math.random() * 1e9);
const nextUpdateId = () => ++updateSeq;

const tgPost = (update, secret = TG_SECRET) =>
  timed("tg", () => call("/api/telegram/webhook", { method: "POST", body: update, headers: { "x-telegram-bot-api-secret-token": secret } }));
const tgCallback = (chatId, data, updateId = nextUpdateId()) => ({
  update_id: updateId,
  callback_query: { id: `cbq-${RUN}-${updateId}`, from: { id: chatId, first_name: "E2E" }, data, message: { message_id: 1, chat: { id: chatId } } },
});
const tgText = (chatId, text, updateId = nextUpdateId()) => ({
  update_id: updateId,
  message: { message_id: updateId % 1e6, from: { id: chatId, first_name: "E2E" }, chat: { id: chatId }, text },
});

const waSign = (raw, secret = WA_SECRET) => `sha256=${crypto.createHmac("sha256", secret).update(raw, "utf8").digest("hex")}`;
function waPost(phone, messages, { signature } = {}) {
  const raw = JSON.stringify({
    object: "whatsapp_business_account",
    entry: [{ id: `e2e-${RUN}`, changes: [{ field: "messages", value: { messaging_product: "whatsapp", contacts: [{ wa_id: phone, profile: { name: "E2E" } }], messages } }] }],
  });
  return timed("wa", () => call("/api/whatsapp/webhook", { method: "POST", rawBody: raw, headers: { "X-Hub-Signature-256": signature ?? waSign(raw) } }));
}
let waSeq = 0;
const waMsgId = () => `wamid.e2e-${RUN}-${++waSeq}`;
const waButton = (phone, id, msgId = waMsgId()) => ({
  from: phone, id: msgId, timestamp: String(Math.floor(Date.now() / 1000)), type: "interactive",
  interactive: { type: "button_reply", button_reply: { id, title: id } },
});
const waText = (phone, body, msgId = waMsgId()) => ({
  from: phone, id: msgId, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body },
});

const linkedUsers = [];
async function linkedTg(tag) {
  const user = await makeUser(`bot-${tag}`);
  const chatId = newChatId();
  sql(`update "User" set "telegramChatId" = ${q(String(chatId))} where id = ${q(user.id)}`);
  linkedUsers.push(user.id);
  return { user, chatId };
}
async function linkedWa(tag) {
  const user = await makeUser(`bot-${tag}`);
  const phone = newPhone();
  sql(`update "User" set "whatsappPhone" = ${q(phone)} where id = ${q(user.id)}`);
  linkedUsers.push(user.id);
  return { user, phone };
}

const entry = (description, amount, extra = {}) => ({ description, amount, category: "FOOD", type: "EXPENSE", transactionDate: today, ...extra });
const personalRows = (userId, description) =>
  Number(sql(`select count(*) from "PersonalTransaction" where "ownerId" = ${q(userId)} and description = ${q(description)}`));
const personalTotal = (userId) => Number(sql(`select count(*) from "PersonalTransaction" where "ownerId" = ${q(userId)}`));
const personalAmounts = (userId, description) =>
  sql(`select amount from "PersonalTransaction" where "ownerId" = ${q(userId)} and description = ${q(description)}`).split("\n").filter(Boolean).map(Number);
const personalDescLengths = (userId) =>
  sql(`select char_length(description) from "PersonalTransaction" where "ownerId" = ${q(userId)}`).split("\n").filter(Boolean).map(Number);
const personalDates = (userId, description) =>
  sql(`select to_char("transactionDate", 'YYYY-MM-DD') from "PersonalTransaction" where "ownerId" = ${q(userId)} and description = ${q(description)}`).split("\n").filter(Boolean);
const groupExpenseDates = (groupId, description) =>
  sql(`select to_char("transactionDate", 'YYYY-MM-DD') from "Expense" where "groupId" = ${q(groupId)} and description = ${q(description)}`).split("\n").filter(Boolean);
const groupExpenses = (groupId, description) =>
  sql(`select id || '|' || amount from "Expense" where "groupId" = ${q(groupId)} and description = ${q(description)}`)
    .split("\n").filter(Boolean).map((row) => { const [id, amount] = row.split("|"); return { id, amount: Number(amount) }; });
const splitAmounts = (expenseId) =>
  sql(`select amount from "ExpenseSplit" where "expenseId" = ${q(expenseId)} order by amount desc`).split("\n").filter(Boolean).map(Number);
const splitOf = (expenseId, userId) => Number(sql(`select amount from "ExpenseSplit" where "expenseId" = ${q(expenseId)} and "userId" = ${q(userId)}`));
const activityCount = (groupId) => Number(sql(`select count(*) from "Activity" where "groupId" = ${q(groupId)} and type = 'EXPENSE_ADDED'`));
const isPaise = (x) => Math.abs(x * 100 - Math.round(x * 100)) < 1e-6;
const near = (a, b) => Math.abs(a - b) < 1e-6;
const counter = async (r, key) => Number((await r.get(key)) ?? 0);

function exactEqualSplits(amounts, total, n) {
  if (amounts.length !== n || !amounts.every(isPaise)) return false;
  const sum = amounts.reduce((s, a) => s + a, 0);
  return near(sum, total) && Math.max(...amounts) - Math.min(...amounts) <= 0.01 + 1e-9;
}

async function makeGroup(owner, members, tag) {
  const groupId = await createGroup(owner, `bot-${tag}-${RUN}`);
  if (members.length) {
    const res = await addMembers(owner, groupId, members);
    if (res.status >= 300) throw new Error(`add members failed: ${res.status} ${res.text.slice(0, 200)}`);
  }
  return groupId;
}
const gpend = (groupId, description, amount, extra = {}) => JSON.stringify({
  expense: entry(description, amount), groupId, groupName: `bot-${RUN}`, memberCount: 3, ...extra,
});

export default async function run() {
  const r = await redis();
  const sub = r.duplicate();
  sub.on("error", () => {});
  await sub.connect();
  const events = [];
  // dev-redis has no PSUBSCRIBE, so each group channel is subscribed before its save.
  const watchGroup = (groupId) => sub.subscribe(`group:${groupId}`, (msg, ch) => {
    let type = null;
    try { type = JSON.parse(msg).type; } catch {}
    events.push({ ch, type });
  });
  const groupEvents = (groupId, type) => events.filter((e) => e.ch === `group:${groupId}` && e.type === type).length;
  groupEvents.watch = watchGroup;

  try {
    await webhookBasics();
    await tgPersonalDoubleSave(r);
    await tgPersonalAtomic(r);
    await tgGroupSave(r, groupEvents);
    await waSaves(r, groupEvents);
    await dateFallback(r);
    await nfcTruncation(r);
    await staleSplitSelection(r);
    await promptCleanup(r);
    await draftKeyCleanup(r);
    await recentDates();
    await telegramSendLog(r);
    await aiQuota(r);
    await chatFlood(r);

    const bad = timings.filter((t) => t.status !== 200 && t.status !== 401);
    const slow = timings.filter((t) => t.ms > WEBHOOK_MAX_MS);
    check(`every signed webhook call answers 200 (never 500) [${timings.length} calls]`, bad.length === 0,
      bad.length ? `statuses ${[...new Set(bad.map((t) => t.status))].join(",")}` : "");
    check(`every webhook call answers within ${WEBHOOK_MAX_MS / 1000} s`, slow.length === 0,
      `max ${Math.max(0, ...timings.map((t) => t.ms))} ms`);
  } finally {
    await sub.quit().catch(() => {});
    if (linkedUsers.length) {
      sql(`update "User" set "telegramChatId" = null, "whatsappPhone" = null where id in (${linkedUsers.map(q).join(",")})`);
    }
  }
}

async function webhookBasics() {
  const noSecret = await call("/api/telegram/webhook", { method: "POST", body: { update_id: nextUpdateId() } });
  check("tg webhook without secret header -> 401", noSecret.status === 401, `got ${noSecret.status}`);
  const wrong = await call("/api/telegram/webhook", { method: "POST", body: { update_id: nextUpdateId() }, headers: { "x-telegram-bot-api-secret-token": "x".repeat(32) } });
  check("tg webhook with wrong secret -> 401", wrong.status === 401, `got ${wrong.status}`);
  const empty = await tgPost({ update_id: nextUpdateId() });
  check("tg webhook signed update with no message -> 200 (regression)", empty.status === 200, `got ${empty.status}`);

  const phone = newPhone();
  const badSig = await waPost(phone, [], { signature: "sha256=" + "0".repeat(64) });
  check("wa webhook with bad signature -> 401", badSig.status === 401, `got ${badSig.status}`);
  const okSig = await waPost(phone, []);
  check("wa webhook signed payload with no messages -> 200 (regression)", okSig.status === 200, `got ${okSig.status}`);
}

async function tgPersonalDoubleSave(r) {
  const rounds = 3;
  const counts = [];
  const statuses = [];
  const leftover = [];
  for (let i = 0; i < rounds; i++) {
    const { user, chatId } = await linkedTg(`tgdbl${i}`);
    const desc = `tgdbl-${RUN}-${i}`;
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(desc, 123)]));
    const rs = await Promise.all(Array.from({ length: RACE }, () => tgPost(tgCallback(chatId, "save"))));
    statuses.push(...rs.map((x) => x.status));
    counts.push(personalRows(user.id, desc));
    leftover.push(await r.exists(`tg:pending:${chatId}`));
  }
  check(`tg double-tap Save x${RACE} concurrent (different update_ids, ${rounds} rounds) -> all 200`, statuses.every((s) => s === 200), `statuses ${statuses.join(",")}`);
  check(`tg double-tap Save x${RACE} concurrent -> exactly 1 PersonalTransaction per draft`, counts.every((c) => c === 1), `rows per round ${counts.join(",")}`);
  check("tg double-tap Save -> draft consumed (tg:pending gone)", leftover.every((x) => x === 0), `exists ${leftover.join(",")}`);

  const { user, chatId } = await linkedTg("tgredeliver");
  const desc = `tgredeliver-${RUN}`;
  await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(desc, 77), entry(`${desc}-b`, 23)]));
  const update = tgCallback(chatId, "save");
  const rs = await Promise.all(Array.from({ length: RACE }, () => tgPost(update)));
  check(`tg redelivery of the same Save update_id x${RACE} concurrent -> all 200`, rs.every((x) => x.status === 200), `statuses ${rs.map((x) => x.status).join(",")}`);
  check(`tg redelivery of the same Save update_id x${RACE} concurrent -> each entry saved exactly once`,
    personalRows(user.id, desc) === 1 && personalRows(user.id, `${desc}-b`) === 1,
    `rows ${personalRows(user.id, desc)}/${personalRows(user.id, `${desc}-b`)}`);
  const before = personalTotal(user.id);
  const again = await tgPost(update);
  check("tg sequential redelivery after the save -> 200, no new rows",
    again.status === 200 && personalTotal(user.id) === before, `status ${again.status}, rows ${before} -> ${personalTotal(user.id)}`);
}

async function tgPersonalAtomic(r) {
  {
    const { user, chatId } = await linkedTg("tgatomic");
    const desc = `tgatomic-${RUN}`;
    // An invalid type, not a date: bad dates now fall back to today (see dateFallback).
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`${desc}-a`, 10), entry(`${desc}-b`, 20), entry(`${desc}-c`, 30, { type: "BOGUS" })]));
    const res = await tgPost(tgCallback(chatId, "save"));
    check("tg Save of a 3-entry draft with one invalid type -> 200", res.status === 200, `got ${res.status}`);
    check("tg Save of a 3-entry draft with one invalid entry -> 0 rows stored (atomic)", personalTotal(user.id) === 0, `rows ${personalTotal(user.id)}`);
    const ttl = await r.ttl(`tg:pending:${chatId}`);
    check("tg failed Save keeps/restores the draft with a TTL (1..300 s) for a retry", ttl > 0 && ttl <= 300, `ttl ${ttl}`);

    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`${desc}-x`, 15), entry(`${desc}-y`, 1500, { type: "INCOME", category: "SALARY" })]));
    await r.setEx(`analytics:overview:${user.id}`, 300, "{}");
    const genBefore = await counter(r, `personal:gen:${user.id}`);
    const ok = await tgPost(tgCallback(chatId, "save"));
    check("tg retry with a valid 2-entry draft -> 200, both rows stored once (regression)",
      ok.status === 200 && personalRows(user.id, `${desc}-x`) === 1 && personalRows(user.id, `${desc}-y`) === 1,
      `status ${ok.status}, rows ${personalRows(user.id, `${desc}-x`)}/${personalRows(user.id, `${desc}-y`)}`);
    const typeY = sql(`select type from "PersonalTransaction" where "ownerId" = ${q(user.id)} and description = ${q(`${desc}-y`)}`);
    check("tg saved INCOME entry keeps type INCOME and amount 1500 (regression)", typeY === "INCOME" && near(personalAmounts(user.id, `${desc}-y`)[0], 1500), `type ${typeY}`);
    check("tg successful Save consumes the draft", (await r.exists(`tg:pending:${chatId}`)) === 0);
    check("tg successful Save deletes analytics:overview:<user> (regression)", (await r.exists(`analytics:overview:${user.id}`)) === 0);
    check("tg successful Save bumps personal:gen:<user> (personal cache generation)", (await counter(r, `personal:gen:${user.id}`)) > genBefore,
      `gen ${genBefore} -> ${await counter(r, `personal:gen:${user.id}`)}`);
  }
  {
    const { user, chatId } = await linkedTg("tgrange");
    const desc = `tgrange-${RUN}`;
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`${desc}-a`, 10), entry(`${desc}-b`, 20, { transactionDate: "1999-12-31" })]));
    const res = await tgPost(tgCallback(chatId, "save"));
    const oldDates = personalDates(user.id, `${desc}-b`);
    check("tg Save with an AI date before 2000-01-01 -> 200, both rows stored, that entry dated today (IST), not a dead end",
      res.status === 200 && personalTotal(user.id) === 2 && oldDates.length === 1 && oldDates[0] === istToday(),
      `status ${res.status}, rows ${personalTotal(user.id)}, dates ${oldDates.join(",")}`);

    const far = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`${desc}-c`, 10), entry(`${desc}-d`, 20, { transactionDate: far })]));
    const res2 = await tgPost(tgCallback(chatId, "save"));
    const farRows = personalRows(user.id, `${desc}-c`) + personalRows(user.id, `${desc}-d`);
    const farDates = personalDates(user.id, `${desc}-d`);
    check("tg Save with an AI date > 1 year ahead -> 200, both rows stored, that entry dated today (IST)",
      res2.status === 200 && farRows === 2 && farDates[0] === istToday(), `status ${res2.status}, rows ${farRows}, dates ${farDates.join(",")}`);

    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`${desc}-neg`, 10), entry(`${desc}-neg2`, -5)]));
    const res3 = await tgPost(tgCallback(chatId, "save"));
    const negRows = personalRows(user.id, `${desc}-neg`) + personalRows(user.id, `${desc}-neg2`);
    check("tg Save with one negative amount -> 200, 0 rows stored (atomic)", res3.status === 200 && negRows === 0, `status ${res3.status}, rows ${negRows}`);
    const base = personalTotal(user.id);

    await r.setEx(`tg:pending:${chatId}`, 300, "[]");
    const res4 = await tgPost(tgCallback(chatId, "save"));
    check("tg Save of an empty draft [] -> 200, no new rows", res4.status === 200 && personalTotal(user.id) === base, `status ${res4.status}`);

    await r.setEx(`tg:pending:${chatId}`, 300, "not-json{");
    const res5 = await tgPost(tgCallback(chatId, "save"));
    check("tg Save of a corrupt draft -> 200, no new rows", res5.status === 200 && personalTotal(user.id) === base, `status ${res5.status}`);
    await r.del(`tg:pending:${chatId}`);

    const noDraft = await tgPost(tgCallback(chatId, "save"));
    check("tg Save with no draft -> 200, no new rows", noDraft.status === 200 && personalTotal(user.id) === base, `status ${noDraft.status}`);
  }
  {
    const { user, chatId } = await linkedTg("tground");
    const desc = `tground-${RUN}`;
    const longDesc = `${desc}-` + "x".repeat(250);
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(desc, 33.333)]));
    const res = await tgPost(tgCallback(chatId, "save"));
    const amounts = personalAmounts(user.id, desc);
    check("tg Save of an unrounded AI amount 33.333 -> stored once as 33.33 (rounded to paise)",
      res.status === 200 && amounts.length === 1 && near(amounts[0], 33.33), `status ${res.status}, stored ${amounts.join(",")}`);

    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(longDesc, 40)]));
    const res2 = await tgPost(tgCallback(chatId, "save"));
    const lengths = personalDescLengths(user.id);
    check("tg Save of a 250+ char AI description -> 200, never stores a description over 200 chars",
      res2.status === 200 && lengths.every((n) => n <= 200), `lengths ${lengths.join(",")}`);
  }
}

async function tgGroupSave(r, groupEvents) {
  const { user: owner, chatId } = await linkedTg("tgg-owner");
  const m2 = await makeUser("bot-tgg-m2");
  const m3 = await makeUser("bot-tgg-m3");
  const ids = [owner.id, m2.id, m3.id];

  {
    const groupId = await makeGroup(owner, [m2, m3], "tgg-equal");
    await groupEvents.watch(groupId);
    const desc = `tgg-equal-${RUN}`;
    for (const id of ids) {
      await r.setEx(`group:${groupId}:${id}`, 300, "{}");
      await r.setEx(`groups:${id}:active`, 300, "[]");
    }
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc, 100));
    const res = await tgPost(tgCallback(chatId, "gsave"));
    await pause(EVENT_SETTLE_MS);
    const rows = groupExpenses(groupId, desc);
    check("tg gsave (all members) -> 200, 1 group expense of 100", res.status === 200 && rows.length === 1 && near(rows[0]?.amount, 100), `status ${res.status}, rows ${JSON.stringify(rows)}`);
    const splits = rows[0] ? splitAmounts(rows[0].id) : [];
    check("tg gsave 100 among 3 -> exact equal splits 33.34/33.33/33.33 summing to 100.00", exactEqualSplits(splits, 100, 3), `splits ${splits.join(",")}`);
    const cleared = [];
    for (const id of ids) cleared.push(await r.exists(`group:${groupId}:${id}`), await r.exists(`groups:${id}:active`));
    check("tg gsave clears group detail + groups list caches for every member", cleared.every((x) => x === 0), `exists ${cleared.join(",")}`);
    check("tg gsave publishes EXPENSE_ADDED on group:<groupId>", groupEvents(groupId, "EXPENSE_ADDED") >= 1, `events ${groupEvents(groupId, "EXPENSE_ADDED")}`);
    check("tg gsave writes exactly 1 EXPENSE_ADDED activity", activityCount(groupId) === 1, `activities ${activityCount(groupId)}`);
    const tgCreator = rows[0] ? sql(`select coalesce("createdById", 'NULL') from "Expense" where id = ${q(rows[0].id)}`) : "";
    check("tg gsave stores createdById = the linked user", tgCreator === owner.id, tgCreator);
    check("tg gsave consumes the group draft", (await r.exists(`tg:gpend:${chatId}`)) === 0);
  }
  {
    const groupId = await makeGroup(owner, [m2, m3], "tgg-subset");
    const desc = `tgg-subset-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc, 250.456, { selectedMemberIds: ids }));
    const res = await tgPost(tgCallback(chatId, "gsave"));
    const rows = groupExpenses(groupId, desc);
    check("tg gsave of an unrounded AI amount 250.456 -> 1 expense stored as 250.46", res.status === 200 && rows.length === 1 && near(rows[0]?.amount, 250.46), `status ${res.status}, rows ${JSON.stringify(rows)}`);
    const splits = rows[0] ? splitAmounts(rows[0].id) : [];
    check("tg gsave 250.456 with 3 selected -> paise splits summing exactly to the stored amount", exactEqualSplits(splits, rows[0]?.amount ?? NaN, 3), `splits ${splits.join(",")}`);

    const desc2 = `tgg-two-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc2, 100.01, { selectedMemberIds: [owner.id, m2.id] }));
    await tgPost(tgCallback(chatId, "gsave"));
    const rows2 = groupExpenses(groupId, desc2);
    const splits2 = rows2[0] ? splitAmounts(rows2[0].id) : [];
    check("tg gsave 100.01 split between 2 selected -> 50.01/50.00, m3 has no split (regression)",
      rows2.length === 1 && exactEqualSplits(splits2, 100.01, 2), `rows ${rows2.length}, splits ${splits2.join(",")}`);

    const desc3 = `tgg-payerfirst-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc3, 100.01, { selectedMemberIds: [m2.id, owner.id] }));
    await tgPost(tgCallback(chatId, "gsave"));
    const rows3 = groupExpenses(groupId, desc3);
    check("tg gsave 100.01 between [m2, payer] -> the payer holds the extra paisa (50.01), m2 50.00",
      rows3.length === 1 && near(splitOf(rows3[0].id, owner.id), 50.01) && near(splitOf(rows3[0].id, m2.id), 50),
      `rows ${rows3.length}${rows3[0] ? ` payer ${splitOf(rows3[0].id, owner.id)} m2 ${splitOf(rows3[0].id, m2.id)}` : ""}`);
  }
  {
    const groupId = await makeGroup(owner, [m2, m3], "tgg-race");
    const desc = `tgg-race-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc, 90));
    const rs = await Promise.all(Array.from({ length: RACE }, () => tgPost(tgCallback(chatId, "gsave"))));
    const rows = groupExpenses(groupId, desc);
    check(`tg double-tap gsave x${RACE} concurrent -> all 200`, rs.every((x) => x.status === 200), `statuses ${rs.map((x) => x.status).join(",")}`);
    check(`tg double-tap gsave x${RACE} concurrent -> exactly 1 group expense`, rows.length === 1, `rows ${rows.length}`);
    check(`tg double-tap gsave x${RACE} concurrent -> exactly 1 EXPENSE_ADDED activity`, activityCount(groupId) === 1, `activities ${activityCount(groupId)}`);
  }
  {
    const outsider = await makeUser("bot-tgg-outsider");
    const foreign = await makeGroup(outsider, [], "tgg-foreign");
    const desc = `tgg-foreign-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(foreign, desc, 50));
    const res = await tgPost(tgCallback(chatId, "gsave"));
    check("tg gsave into a group the user is not in -> 200, 0 expenses", res.status === 200 && groupExpenses(foreign, desc).length === 0, `status ${res.status}`);
    const ttl = await r.ttl(`tg:gpend:${chatId}`);
    check("tg gsave rejected by the service keeps/restores the group draft with a TTL", ttl > 0 && ttl <= 300, `ttl ${ttl}`);
    await r.del(`tg:gpend:${chatId}`);

    const groupId = await makeGroup(owner, [m2], "tgg-badsel");
    const desc2 = `tgg-badsel-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc2, 60, { selectedMemberIds: [owner.id, outsider.id] }));
    const res2 = await tgPost(tgCallback(chatId, "gsave"));
    check("tg gsave splitting with a non-member -> 200, 0 expenses", res2.status === 200 && groupExpenses(groupId, desc2).length === 0, `status ${res2.status}`);
  }
}

async function waSaves(r, groupEvents) {
  {
    const { user, phone } = await linkedWa("wadbl");
    const desc = `wadbl-${RUN}`;
    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry(desc, 55)]));
    const rs = await Promise.all(Array.from({ length: RACE }, () => waPost(phone, [waButton(phone, "save")])));
    check(`wa double-tap Save x${RACE} concurrent (different message ids) -> all 200`, rs.every((x) => x.status === 200), `statuses ${rs.map((x) => x.status).join(",")}`);
    check(`wa double-tap Save x${RACE} concurrent -> exactly 1 PersonalTransaction`, personalRows(user.id, desc) === 1, `rows ${personalRows(user.id, desc)}`);

    const desc2 = `waredeliver-${RUN}`;
    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry(desc2, 66)]));
    const msgId = waMsgId();
    const rs2 = await Promise.all(Array.from({ length: RACE }, () => waPost(phone, [waButton(phone, "save", msgId)])));
    check(`wa redelivery of the same Save message id x${RACE} concurrent -> exactly 1 row`, rs2.every((x) => x.status === 200) && personalRows(user.id, desc2) === 1, `rows ${personalRows(user.id, desc2)}`);
  }
  {
    const { user, phone } = await linkedWa("waatomic");
    const desc = `waatomic-${RUN}`;
    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry(`${desc}-a`, 10), entry(`${desc}-b`, 20), entry(`${desc}-c`, 30, { type: "BOGUS" })]));
    const res = await waPost(phone, [waButton(phone, "save")]);
    check("wa Save of a 3-entry draft with one invalid type -> 200, 0 rows stored (atomic)", res.status === 200 && personalTotal(user.id) === 0, `status ${res.status}, rows ${personalTotal(user.id)}`);
    const ttl = await r.ttl(`wa:pending:${phone}`);
    check("wa failed Save keeps/restores the draft with a TTL for a retry", ttl > 0 && ttl <= 300, `ttl ${ttl}`);

    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry(`${desc}-r`, 33.333), entry(`${desc}-s`, 12)]));
    const ok = await waPost(phone, [waButton(phone, "save")]);
    const amounts = personalAmounts(user.id, `${desc}-r`);
    check("wa valid 2-entry Save -> 200, both stored once, 33.333 stored as 33.33",
      ok.status === 200 && amounts.length === 1 && near(amounts[0], 33.33) && personalRows(user.id, `${desc}-s`) === 1,
      `status ${ok.status}, amounts ${amounts.join(",")}, s rows ${personalRows(user.id, `${desc}-s`)}`);
  }
  {
    const { user: owner, phone } = await linkedWa("wag-owner");
    const m2 = await makeUser("bot-wag-m2");
    const m3 = await makeUser("bot-wag-m3");
    const groupId = await makeGroup(owner, [m2, m3], "wag");
    await groupEvents.watch(groupId);
    const desc = `wag-equal-${RUN}`;
    await r.setEx(`group:${groupId}:${owner.id}`, 300, "{}");
    await r.setEx(`wa:gpend:${phone}`, 300, gpend(groupId, desc, 100));
    const res = await waPost(phone, [waButton(phone, "gsave")]);
    await pause(EVENT_SETTLE_MS);
    const rows = groupExpenses(groupId, desc);
    const splits = rows[0] ? splitAmounts(rows[0].id) : [];
    check("wa gsave (all members) -> 200, 1 group expense of 100", res.status === 200 && rows.length === 1 && near(rows[0]?.amount, 100), `rows ${JSON.stringify(rows)}`);
    check("wa gsave 100 among 3 -> exact equal splits 33.34/33.33/33.33", exactEqualSplits(splits, 100, 3), `splits ${splits.join(",")}`);
    check("wa gsave clears the group detail cache", (await r.exists(`group:${groupId}:${owner.id}`)) === 0);
    check("wa gsave publishes EXPENSE_ADDED on group:<groupId>", groupEvents(groupId, "EXPENSE_ADDED") >= 1, `events ${groupEvents(groupId, "EXPENSE_ADDED")}`);
    const waCreator = rows[0] ? sql(`select coalesce("createdById", 'NULL') from "Expense" where id = ${q(rows[0].id)}`) : "";
    check("wa gsave stores createdById = the linked user", waCreator === owner.id, waCreator);

    const desc2 = `wag-race-${RUN}`;
    await r.setEx(`wa:gpend:${phone}`, 300, gpend(groupId, desc2, 45));
    const rs = await Promise.all(Array.from({ length: RACE }, () => waPost(phone, [waButton(phone, "gsave")])));
    check(`wa double-tap gsave x${RACE} concurrent -> all 200, exactly 1 group expense, 2 activities total`,
      rs.every((x) => x.status === 200) && groupExpenses(groupId, desc2).length === 1 && activityCount(groupId) === 2,
      `rows ${groupExpenses(groupId, desc2).length}, activities ${activityCount(groupId)}`);

    const desc3 = `wag-payerfirst-${RUN}`;
    await r.setEx(`wa:gpend:${phone}`, 300, gpend(groupId, desc3, 100.01, { selectedMemberIds: [m3.id, owner.id] }));
    await waPost(phone, [waButton(phone, "gsave")]);
    const rows3 = groupExpenses(groupId, desc3);
    check("wa gsave 100.01 between [m3, payer] -> the payer holds the extra paisa (50.01), m3 50.00",
      rows3.length === 1 && near(splitOf(rows3[0].id, owner.id), 50.01) && near(splitOf(rows3[0].id, m3.id), 50),
      `rows ${rows3.length}${rows3[0] ? ` payer ${splitOf(rows3[0].id, owner.id)} m3 ${splitOf(rows3[0].id, m3.id)}` : ""}`);
  }
}

// An AI date the service would reject used to leave an unsaveable draft (the bots have no date
// editor). It now saves dated today in IST; a malformed time after a valid day keeps the day.
async function dateFallback(r) {
  const daysAgo = (n) => {
    const [y, m, d] = istToday().split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
  };
  {
    const { user, chatId } = await linkedTg("tgdate");
    const desc = `tgdate-${RUN}`;
    const bad = { "cal": "2026-09-31", "huge": "+275760-09-13", "word": "next tuesday", "num": 12345 };
    const kept = { "space": `${daysAgo(3)} 10:00`, "slash": daysAgo(4).replace(/-/g, "/"), "offset": `${daysAgo(5)}T10:00:00+0530` };
    const items = [
      ...Object.entries(bad).map(([k, v]) => entry(`${desc}-${k}`, 10, { transactionDate: v })),
      ...Object.entries(kept).map(([k, v]) => entry(`${desc}-${k}`, 10, { transactionDate: v })),
      entry(`${desc}-none`, 10, { transactionDate: undefined }),
    ];
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify(items));
    const res = await tgPost(tgCallback(chatId, "save"));
    check(`tg Save of a draft with invalid/out-of-range/odd-format dates -> 200, all ${items.length} rows stored (never a dead end)`,
      res.status === 200 && personalTotal(user.id) === items.length, `status ${res.status}, rows ${personalTotal(user.id)}`);
    const badDates = Object.keys(bad).map((k) => personalDates(user.id, `${desc}-${k}`)[0]);
    check("tg invalid AI dates (2026-09-31, +275760-09-13, words, a number) fall back to today in IST",
      badDates.every((d) => d === istToday()), `dates ${badDates.join(",")}, IST today ${istToday()}`);
    const keptDates = Object.keys(kept).map((k) => personalDates(user.id, `${desc}-${k}`)[0]);
    check("tg AI dates with a malformed time/offset or slashes keep their day",
      keptDates.join(",") === [daysAgo(3), daysAgo(4), daysAgo(5)].join(","), `dates ${keptDates.join(",")}`);
    check("tg AI entry with no date is dated today in IST", personalDates(user.id, `${desc}-none`)[0] === istToday(),
      `date ${personalDates(user.id, `${desc}-none`)[0]}`);
    check("tg date-fallback Save consumes the draft", (await r.exists(`tg:pending:${chatId}`)) === 0);
  }
  {
    const { user, chatId } = await linkedTg("tgdate-g");
    const groupId = await makeGroup(user, [], "tgdate-g");
    const desc = `tgdate-g-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, JSON.stringify({
      expense: entry(desc, 50, { transactionDate: "1999-01-01" }), groupId, groupName: `bot-${RUN}`, memberCount: 1,
    }));
    const res = await tgPost(tgCallback(chatId, "gsave"));
    const dates = groupExpenseDates(groupId, desc);
    check("tg gsave with an AI date before 2000 -> 1 group expense dated today in IST (not a dead end)",
      res.status === 200 && dates.length === 1 && dates[0] === istToday(), `status ${res.status}, dates ${dates.join(",")}`);
  }
  {
    const { user, phone } = await linkedWa("wadate");
    const desc = `wadate-${RUN}`;
    const far = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry(`${desc}-a`, 10), entry(`${desc}-b`, 20, { transactionDate: far })]));
    const res = await waPost(phone, [waButton(phone, "save")]);
    check("wa Save with an AI date > 1 year ahead -> 200, both rows stored, that entry dated today (IST)",
      res.status === 200 && personalTotal(user.id) === 2 && personalDates(user.id, `${desc}-b`)[0] === istToday(),
      `status ${res.status}, rows ${personalTotal(user.id)}, date ${personalDates(user.id, `${desc}-b`)[0]}`);
  }
}

// The service applies NFC before counting, and composition exclusions (U+0958 क़, U+0B5C ଡ଼)
// decompose to two code points, so a cut made before NFC could still be over 200.
async function nfcTruncation(r) {
  {
    const { user, chatId } = await linkedTg("tgnfc");
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry("ଡ଼".repeat(210), 40)]));
    const res = await tgPost(tgCallback(chatId, "save"));
    const lengths = personalDescLengths(user.id);
    check("tg Save of a 210-char description of precomposed U+0B5C -> 200, 1 row stored, <= 200 code points",
      res.status === 200 && lengths.length === 1 && lengths[0] <= 200, `status ${res.status}, lengths ${lengths.join(",")}`);
  }
  {
    const { user, chatId } = await linkedTg("tgnfc-edit");
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`tgnfc-edit-${RUN}`, 25)]));
    await r.setEx(`tg:awaiting:${chatId}`, 120, JSON.stringify({ index: 0, field: "n", messageId: 1 }));
    const edit = await tgPost(tgText(chatId, "क़".repeat(210)));
    let stored = [];
    try { stored = JSON.parse((await r.get(`tg:pending:${chatId}`)) ?? "[]"); } catch {}
    const len = stored[0] ? Array.from(stored[0].description).length : -1;
    check("tg Edit Note with 210 precomposed U+0958 -> draft note is NFC and <= 200 code points",
      edit.status === 200 && len > 0 && len <= 200 && stored[0].description === stored[0].description.normalize("NFC"), `status ${edit.status}, length ${len}`);
    const res = await tgPost(tgCallback(chatId, "save"));
    check("tg Save after that Edit Note -> 1 row stored", res.status === 200 && personalTotal(user.id) === 1, `status ${res.status}, rows ${personalTotal(user.id)}`);
  }
  {
    const { user, phone } = await linkedWa("wanfc");
    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry("क़".repeat(205), 40)]));
    const res = await waPost(phone, [waButton(phone, "save")]);
    check("wa Save of a 205-char description of precomposed U+0958 -> 200, 1 row stored",
      res.status === 200 && personalTotal(user.id) === 1, `status ${res.status}, rows ${personalTotal(user.id)}`);
  }
}

// A selected member who leaves after the draft was made has no button in Change Split, so the
// stored selection must drop them, or every later Save fails the same way.
async function staleSplitSelection(r) {
  {
    const { user: owner, chatId } = await linkedTg("tgstale-owner");
    const m2 = await makeUser("bot-tgstale-m2");
    const m3 = await makeUser("bot-tgstale-m3");
    const groupId = await makeGroup(owner, [m2, m3], "tgstale");
    const desc = `tgstale-${RUN}`;
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, desc, 90, { selectedMemberIds: [owner.id, m2.id, m3.id] }));
    sql(`delete from "GroupMember" where "groupId" = ${q(groupId)} and "userId" = ${q(m3.id)}`);
    await tgPost(tgCallback(chatId, "gsave"));
    check("tg gsave after a selected member left -> 0 expenses, draft restored",
      groupExpenses(groupId, desc).length === 0 && (await r.exists(`tg:gpend:${chatId}`)) === 1);
    await tgPost(tgCallback(chatId, "gchsplit"));
    let sel = null;
    try { sel = JSON.parse((await r.get(`tg:gsel:${chatId}`)) ?? "null"); } catch {}
    const expected = [owner.id, m2.id].sort().join(",");
    check("tg Change Split drops the departed member from the stored selection",
      sel !== null && [...sel.selected].sort().join(",") === expected, `selected ${sel ? sel.selected.length : "none"} ids`);
    await tgPost(tgCallback(chatId, "gmdone"));
    let pend = null;
    try { pend = JSON.parse((await r.get(`tg:gpend:${chatId}`)) ?? "null"); } catch {}
    check("tg Done writes only current members back to the draft",
      pend !== null && [...(pend.selectedMemberIds ?? [])].sort().join(",") === expected);
    const res = await tgPost(tgCallback(chatId, "gsave"));
    const rows = groupExpenses(groupId, desc);
    const splits = rows[0] ? splitAmounts(rows[0].id) : [];
    check("tg gsave after Change Split -> 1 expense split 45/45 between the 2 remaining members",
      res.status === 200 && rows.length === 1 && exactEqualSplits(splits, 90, 2), `rows ${rows.length}, splits ${splits.join(",")}`);
  }
  {
    const { user: owner, chatId } = await linkedTg("tgstale2-owner");
    const m2 = await makeUser("bot-tgstale2-m2");
    const groupId = await makeGroup(owner, [m2], "tgstale2");
    await r.setEx(`tg:gpend:${chatId}`, 300, gpend(groupId, `tgstale2-${RUN}`, 30, { selectedMemberIds: [m2.id] }));
    sql(`delete from "GroupMember" where "groupId" = ${q(groupId)} and "userId" = ${q(m2.id)}`);
    await tgPost(tgCallback(chatId, "gchsplit"));
    let sel = null;
    try { sel = JSON.parse((await r.get(`tg:gsel:${chatId}`)) ?? "null"); } catch {}
    check("tg Change Split when every selected member left -> falls back to all current members",
      sel !== null && sel.selected.join(",") === owner.id, `selected ${sel ? sel.selected.length : "none"} ids`);
    await r.del([`tg:gpend:${chatId}`, `tg:gsel:${chatId}`]);
  }
  {
    const { user: owner, phone } = await linkedWa("wastale-owner");
    const m2 = await makeUser("bot-wastale-m2");
    const m3 = await makeUser("bot-wastale-m3");
    const groupId = await makeGroup(owner, [m2, m3], "wastale");
    await r.setEx(`wa:gpend:${phone}`, 300, gpend(groupId, `wastale-${RUN}`, 90, { selectedMemberIds: [owner.id, m3.id] }));
    sql(`delete from "GroupMember" where "groupId" = ${q(groupId)} and "userId" = ${q(m3.id)}`);
    await waPost(phone, [waButton(phone, "gchsplit")]);
    let sel = null;
    try { sel = JSON.parse((await r.get(`wa:gsel:${phone}`)) ?? "null"); } catch {}
    check("wa Custom Split drops the departed member from the shown selection",
      sel !== null && sel.selected.join(",") === owner.id, `selected ${sel ? sel.selected.length : "none"} ids`);
    await waPost(phone, [waButton(phone, "gcancel")]);
  }
}

// Save tapped on an older card while an edit/split prompt is armed must disarm the prompt,
// or the user's next message is swallowed as the awaited value.
async function promptCleanup(r) {
  {
    const { user, phone } = await linkedWa("waprompt");
    await r.setEx(`wa:pending:${phone}`, 300, JSON.stringify([entry(`waprompt-${RUN}`, 10)]));
    await r.setEx(`wa:awaiting:${phone}`, 120, JSON.stringify({ index: 0, field: "a" }));
    const res = await waPost(phone, [waButton(phone, "save")]);
    check("wa Save while an edit prompt is armed -> saved and wa:awaiting cleared",
      res.status === 200 && personalTotal(user.id) === 1 && (await r.exists(`wa:awaiting:${phone}`)) === 0,
      `rows ${personalTotal(user.id)}, awaiting ${await r.exists(`wa:awaiting:${phone}`)}`);

    await r.setEx(`wa:awaiting:${phone}`, 120, JSON.stringify({ index: 0, field: "n" }));
    await waPost(phone, [waButton(phone, "save")]);
    check("wa Save with no draft still clears a stale wa:awaiting", (await r.exists(`wa:awaiting:${phone}`)) === 0);
  }
  {
    const { user: owner, phone } = await linkedWa("waprompt-g");
    const m2 = await makeUser("bot-waprompt-m2");
    const groupId = await makeGroup(owner, [m2], "waprompt-g");
    const desc = `waprompt-g-${RUN}`;
    await r.setEx(`wa:gpend:${phone}`, 300, gpend(groupId, desc, 20));
    await r.setEx(`wa:gsel:${phone}`, 300, JSON.stringify({ members: [], selected: [] }));
    await r.setEx(`wa:gselawait:${phone}`, 300, "1");
    const res = await waPost(phone, [waButton(phone, "gsave")]);
    check("wa gsave while Custom Split is armed -> saved and wa:gsel + wa:gselawait cleared",
      res.status === 200 && groupExpenses(groupId, desc).length === 1 &&
      (await r.exists(`wa:gsel:${phone}`)) === 0 && (await r.exists(`wa:gselawait:${phone}`)) === 0,
      `rows ${groupExpenses(groupId, desc).length}, gsel ${await r.exists(`wa:gsel:${phone}`)}, gselawait ${await r.exists(`wa:gselawait:${phone}`)}`);
  }
  {
    const { user, chatId } = await linkedTg("tgprompt");
    await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`tgprompt-${RUN}`, 10)]));
    await r.setEx(`tg:awaiting:${chatId}`, 120, JSON.stringify({ index: 0, field: "a", messageId: 1 }));
    const res = await tgPost(tgCallback(chatId, "save"));
    check("tg Save while an edit prompt is armed -> saved and tg:awaiting cleared",
      res.status === 200 && personalTotal(user.id) === 1 && (await r.exists(`tg:awaiting:${chatId}`)) === 0,
      `rows ${personalTotal(user.id)}, awaiting ${await r.exists(`tg:awaiting:${chatId}`)}`);
  }
}

// /cancel and /unlink must drop every draft and prompt key: a surviving tg:gawait hijacks the next
// message into the group flow, and a surviving gpend could be saved under a relinked account.
const TG_DRAFT_KEYS = (chatId) => ["pending", "awaiting", "gexp", "gpend", "gawait", "gsel"].map((k) => `tg:${k}:${chatId}`);
const WA_DRAFT_KEYS = (phone) => ["pending", "awaiting", "gexp", "gpend", "gawait", "gsel", "gselawait"].map((k) => `wa:${k}:${phone}`);
async function seedDraftKeys(r, keys) {
  for (const key of keys) await r.setEx(key, 300, key.includes("await") ? "1" : "{}");
}
async function survivingKeys(r, keys) {
  const left = [];
  for (const key of keys) if (await r.exists(key)) left.push(key.split(":")[1]);
  return left;
}
const linkedChat = (userId) => sql(`select coalesce("telegramChatId", '') from "User" where id = ${q(userId)}`);
const linkedPhone = (userId) => sql(`select coalesce("whatsappPhone", '') from "User" where id = ${q(userId)}`);

async function draftKeyCleanup(r) {
  const minuteKey = (u) => `ratelimit:ai-parse:${u.id}`;
  {
    const { user, chatId } = await linkedTg("tgcancel-all");
    await makeGroup(user, [], "tgcancel-all");
    await tgPost(tgText(chatId, "/group"));
    check("tg bare /group arms tg:gawait (precondition)", (await r.exists(`tg:gawait:${chatId}`)) === 1);
    await seedDraftKeys(r, TG_DRAFT_KEYS(chatId));
    const res = await tgPost(tgText(chatId, "/cancel"));
    const left = await survivingKeys(r, TG_DRAFT_KEYS(chatId));
    check("tg /cancel -> 200 and clears every draft/prompt key (pending, awaiting, gexp, gpend, gawait, gsel)",
      res.status === 200 && left.length === 0, `status ${res.status}, left ${left.join(",") || "none"}`);
  }
  {
    const { user, chatId } = await linkedTg("tgunlink-all");
    await seedDraftKeys(r, TG_DRAFT_KEYS(chatId));
    const res = await tgPost(tgText(chatId, "/unlink"));
    const left = await survivingKeys(r, TG_DRAFT_KEYS(chatId));
    check("tg /unlink -> 200, chat unlinked and every draft/prompt key cleared",
      res.status === 200 && linkedChat(user.id) === "" && left.length === 0, `status ${res.status}, left ${left.join(",") || "none"}`);
  }
  {
    const { user, chatId } = await linkedTg("tggroup-inline");
    await makeGroup(user, [], "tggroup-inline");
    await r.setEx(`tg:gawait:${chatId}`, 120, "1");
    // Budget used up so the inline text never reaches the AI; the stale prompt must still go.
    await r.setEx(minuteKey(user), 60, "20");
    const res = await tgPost(tgText(chatId, "/group taxi 300"));
    check("tg /group <text> clears a tg:gawait armed by an earlier bare /group",
      res.status === 200 && (await r.exists(`tg:gawait:${chatId}`)) === 0, `status ${res.status}, gawait ${await r.exists(`tg:gawait:${chatId}`)}`);
  }
  {
    const { phone } = await linkedWa("wacancel-all");
    await seedDraftKeys(r, WA_DRAFT_KEYS(phone));
    const res = await waPost(phone, [waText(phone, "/cancel")]);
    const left = await survivingKeys(r, WA_DRAFT_KEYS(phone));
    check("wa /cancel -> 200 and clears all 7 draft/prompt keys (regression)",
      res.status === 200 && left.length === 0, `status ${res.status}, left ${left.join(",") || "none"}`);
  }
  {
    const { user, phone } = await linkedWa("waunlink-all");
    await seedDraftKeys(r, WA_DRAFT_KEYS(phone));
    const res = await waPost(phone, [waText(phone, "/unlink")]);
    const left = await survivingKeys(r, WA_DRAFT_KEYS(phone));
    check("wa /unlink -> 200, number unlinked and all 7 draft/prompt keys cleared",
      res.status === 200 && linkedPhone(user.id) === "" && left.length === 0, `status ${res.status}, left ${left.join(",") || "none"}`);
  }
  {
    const { user, phone } = await linkedWa("wagroup-inline");
    await makeGroup(user, [], "wagroup-inline");
    await r.setEx(`wa:gawait:${phone}`, 120, "1");
    await r.setEx(minuteKey(user), 60, "20");
    const res = await waPost(phone, [waText(phone, "/group taxi 300")]);
    check("wa /group <text> clears a wa:gawait armed by an earlier bare /group",
      res.status === 200 && (await r.exists(`wa:gawait:${phone}`)) === 0, `status ${res.status}, gawait ${await r.exists(`wa:gawait:${phone}`)}`);
  }
}

// The reply text can't be observed (dummy bot credentials), so this only guards /recent on a row
// stored as an exact instant (01:30 IST on 19 Oct); the IST label itself comes from botShortDate.
async function recentDates() {
  {
    const { user, chatId } = await linkedTg("tgrecent");
    const cols = `id, "ownerId", description, amount, category, type, "transactionDate", "createdAt", "updatedAt"`;
    sql(`insert into "PersonalTransaction" (${cols}) values (${q(`tgrecent-${RUN}`)}, ${q(user.id)}, ${q(`tgrecent-${RUN}`)}, 10, 'FOOD', 'EXPENSE', '2026-10-18T20:00:00Z', now(), now())`);
    const res = await tgPost(tgText(chatId, "/recent"));
    check("tg /recent with an instant-dated row -> 200", res.status === 200, `status ${res.status}`);
  }
  {
    const { phone } = await linkedWa("warecent");
    const res = await waPost(phone, [waText(phone, "/recent")]);
    check("wa /recent -> 200", res.status === 200, `status ${res.status}`);
  }
}

// The dev bot token is a dummy, so every Bot API call is rejected (404). A rejected send must be
// logged by method and code only, never with the message text (descriptions are user data).
async function telegramSendLog(r) {
  const offset = logSize();
  if (offset < 0) {
    check("tg rejected sends are logged by method/code (skipped: E2E_SERVER_LOG not readable)", true);
    return;
  }
  const { chatId } = await linkedTg("tglog");
  const marker = `pii-${RUN}`;
  await r.setEx(`tg:pending:${chatId}`, 300, JSON.stringify([entry(`${marker} <3 & co`, 10)]));
  await tgPost(tgCallback(chatId, "edit"));
  await tgPost(tgCallback(chatId, "save"));
  await pause(EVENT_SETTLE_MS);
  const log = logSince(offset) ?? "";
  check("tg rejected-send logs never contain the message text", !log.includes(marker));
  const offline = /Telegram API error/.test(log);
  const rejected = (log.match(/\[Telegram API Error\] (sendMessage|editMessageText|answerCallbackQuery) \d{3}/g) ?? []).length;
  check("tg a send rejected by the Bot API is logged by method and status/code",
    offline || rejected > 0,
    offline ? "Bot API unreachable from this machine; only the transport error was logged" : `${rejected} rejection lines`);
}

async function aiQuota(r) {
  const minuteKey = (u) => `ratelimit:ai-parse:${u.id}`;
  const dayKey = (u) => `ratelimit:ai-parse-day:${u.id}`;
  {
    const { user, chatId } = await linkedTg("aiq-under");
    const res = await tgPost(tgText(chatId, "coffee 80"));
    check("tg text under budget -> 200 and consumes 1 from the shared ai-parse minute bucket",
      res.status === 200 && (await counter(r, minuteKey(user))) === 1, `status ${res.status}, minute ${await counter(r, minuteKey(user))}`);
    check("tg text under budget -> consumes 1 from the shared ai-parse-day bucket", (await counter(r, dayKey(user))) === 1, `day ${await counter(r, dayKey(user))}`);

    await r.setEx(minuteKey(user), 60, "20");
    const limited = await tgPost(tgText(chatId, "lunch 200"));
    check("tg text after the shared 20/min budget is used up -> 200, quota consulted (minute bucket > 20), no AI call",
      limited.status === 200 && (await counter(r, minuteKey(user))) > 20, `minute ${await counter(r, minuteKey(user))}`);
    check("tg minute-limited text does not burn the daily budget", (await counter(r, dayKey(user))) === 1, `day ${await counter(r, dayKey(user))}`);
    check("tg minute-limited text creates no draft", (await r.exists(`tg:pending:${chatId}`)) === 0);
  }
  {
    const { user, chatId } = await linkedTg("aiq-day");
    await r.setEx(dayKey(user), 86400, "300");
    const res = await tgPost(tgText(chatId, "metro 30"));
    check("tg text after the 300/day budget is used up -> 200, daily bucket consulted (> 300), no AI call",
      res.status === 200 && (await counter(r, dayKey(user))) > 300, `day ${await counter(r, dayKey(user))}`);
  }
  {
    const { user, chatId } = await linkedTg("aiq-group");
    await makeGroup(user, [], "aiq");
    const bare = await tgPost(tgText(chatId, "/group"));
    check("tg bare /group prompt -> 200, costs no AI quota", bare.status === 200 && (await counter(r, minuteKey(user))) === 0, `minute ${await counter(r, minuteKey(user))}`);
    check("tg bare /group prompt sets the awaiting key (regression)", (await r.exists(`tg:gawait:${chatId}`)) === 1);

    await r.setEx(minuteKey(user), 60, "20");
    const awaiting = await tgPost(tgText(chatId, "dinner 500"));
    check("tg /group awaiting reply with budget used up -> 200, quota consulted (minute bucket > 20)",
      awaiting.status === 200 && (await counter(r, minuteKey(user))) > 20, `minute ${await counter(r, minuteKey(user))}`);
    check("tg /group awaiting reply rejected by the limit keeps tg:gawait for a retry", (await r.exists(`tg:gawait:${chatId}`)) === 1);
    await r.del(`tg:gawait:${chatId}`);

    await r.setEx(minuteKey(user), 60, "20");
    const inline = await tgPost(tgText(chatId, "/group taxi 300"));
    check("tg /group <text> with budget used up -> 200, quota consulted (minute bucket > 20), no group draft",
      inline.status === 200 && (await counter(r, minuteKey(user))) > 20 && (await r.exists(`tg:gexp:${chatId}`)) === 0,
      `minute ${await counter(r, minuteKey(user))}`);
  }
  {
    const { user, chatId } = await linkedTg("aiq-long");
    const res = await tgPost(tgText(chatId, "tea 10 ".repeat(200)));
    check("tg text over 1000 chars -> 200, consumes no AI quota", res.status === 200 && (await counter(r, minuteKey(user))) === 0, `minute ${await counter(r, minuteKey(user))}`);
    const exact = await tgPost(tgText(chatId, "x".repeat(990) + " coffee 80"));
    check("tg text of exactly 1000 chars is still parsed (consumes 1 quota)", exact.status === 200 && (await counter(r, minuteKey(user))) === 1, `minute ${await counter(r, minuteKey(user))}`);
  }
  {
    const { user, phone } = await linkedWa("aiq-wa");
    const res = await waPost(phone, [waText(phone, "coffee 80")]);
    check("wa text under budget -> 200 and consumes 1 from the shared ai-parse minute bucket",
      res.status === 200 && (await counter(r, minuteKey(user))) === 1, `minute ${await counter(r, minuteKey(user))}`);
    await r.setEx(minuteKey(user), 60, "20");
    const limited = await waPost(phone, [waText(phone, "lunch 200")]);
    check("wa text after the shared budget is used up -> 200, quota consulted (minute bucket > 20)",
      limited.status === 200 && (await counter(r, minuteKey(user))) > 20, `minute ${await counter(r, minuteKey(user))}`);
    await makeGroup(user, [], "aiq-wa");
    await r.setEx(`wa:gawait:${phone}`, 120, "1");
    await r.setEx(minuteKey(user), 60, "20");
    await waPost(phone, [waText(phone, "dinner 500")]);
    check("wa /group awaiting reply rejected by the limit keeps wa:gawait for a retry", (await r.exists(`wa:gawait:${phone}`)) === 1);
  }
}

async function linkTokensFor(r, prefix, field, value) {
  const keys = await r.keys(`${prefix}*`);
  let n = 0;
  for (const key of keys) {
    const raw = await r.get(key);
    try { if (JSON.parse(raw)?.[field] === value) n++; } catch {}
  }
  return n;
}

async function chatFlood(r) {
  const FLOOD = 28;
  {
    const chatId = newChatId();
    const statuses = [];
    for (let i = 0; i < FLOOD; i += 7) {
      const batch = await Promise.all(Array.from({ length: Math.min(7, FLOOD - i) }, () => tgPost(tgText(chatId, "/start"))));
      statuses.push(...batch.map((x) => x.status));
    }
    const minted = await linkTokensFor(r, "tg:link:", "chatId", String(chatId));
    check(`tg unlinked /start flood x${FLOOD} -> all 200`, statuses.every((s) => s === 200), `statuses ${[...new Set(statuses)].join(",")}`);
    check(`tg unlinked /start flood x${FLOOD} -> at most 20 link tokens minted (per-chat 20/min)`, minted >= 1 && minted <= 20, `minted ${minted}`);
    check("tg per-chat limiter key ratelimit:bot:tg:<chatId> counts the flood (> 20)", (await counter(r, `ratelimit:bot:tg:${chatId}`)) > 20,
      `count ${await counter(r, `ratelimit:bot:tg:${chatId}`)}`);
  }
  {
    const phone = newPhone();
    const statuses = [];
    for (let i = 0; i < FLOOD; i += 7) {
      const batch = await Promise.all(Array.from({ length: Math.min(7, FLOOD - i) }, () => waPost(phone, [waText(phone, "coffee 80")])));
      statuses.push(...batch.map((x) => x.status));
    }
    const minted = await linkTokensFor(r, "wa:link:", "phone", phone);
    check(`wa unlinked text flood x${FLOOD} -> all 200`, statuses.every((s) => s === 200), `statuses ${[...new Set(statuses)].join(",")}`);
    check(`wa unlinked text flood x${FLOOD} -> at most 20 link tokens minted (per-chat 20/min)`, minted >= 1 && minted <= 20, `minted ${minted}`);
    check("wa per-chat limiter key ratelimit:bot:wa:<sha256(phone)> counts the flood (> 20)", (await counter(r, `ratelimit:bot:wa:${sha256(phone)}`)) > 20,
      `count ${await counter(r, `ratelimit:bot:wa:${sha256(phone)}`)}`);
    const rawKeys = await r.keys(`*${phone}*`);
    const leaking = rawKeys.filter((k) => k.startsWith("ratelimit:"));
    check("wa rate-limit keys never contain the raw phone number", leaking.length === 0, `keys ${leaking.length}`);
  }
}
