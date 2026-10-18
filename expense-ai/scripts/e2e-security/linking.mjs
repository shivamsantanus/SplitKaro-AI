import fs from "node:fs";
import { RUN, call, check, makeUser, q, redis, sql, webCookie } from "./lib.mjs";

const SERVER_LOG = process.env.E2E_SERVER_LOG
  ?? "C:/Users/HP/AppData/Local/Temp/claude/d--SplitKaro-AI-expense-ai/458131fc-72fe-4aa5-8d01-e462831ca27f/tasks/bn2vj2xyy.output";
const LEAK = /Invalid `prisma|PrismaClient|Unexpected token|SyntaxError|is not a function|Cannot read properties|src\/|\.ts:|\n\s+at /;

const show = (r) => `${r.status} ${r.text.slice(0, 160)}`;
const cleanError = (r) =>
  typeof r.json?.message === "string" && r.json.error === undefined && !LEAK.test(r.text);
const isErr = (r, statuses, message) =>
  statuses.includes(r.status) && cleanError(r) && (!message || r.json.message === message);
const logSize = () => { try { return fs.statSync(SERVER_LOG).size; } catch { return -1; } };
const logSince = (offset) => {
  if (offset < 0) return null;
  const fd = fs.openSync(SERVER_LOG, "r");
  try {
    const buf = Buffer.alloc(Math.max(0, fs.fstatSync(fd).size - offset));
    fs.readSync(fd, buf, 0, buf.length, offset);
    return buf.toString("utf8").split("\n").filter((l) => !/^\s*(GET|POST|PUT|PATCH|DELETE) \/\S* \d{3} in /.test(l)).join("\n");
  } finally { fs.closeSync(fd); }
};

// Chat ids / phones are non-numeric so the bot's outbound sendMessage can never reach a real chat.
const BOTS = [
  { name: "telegram", page: "/link-telegram", api: "/api/telegram/link", prefix: "tg:link:", column: "telegramChatId",
    value: (id) => ({ chatId: id }), ident: (s) => `sec-tg-${s}-${RUN}` },
  { name: "whatsapp", page: "/link-whatsapp", api: "/api/whatsapp/link", prefix: "wa:link:", column: "whatsappPhone",
    value: (id) => ({ phone: id }), ident: (s) => `sec-wa-${s}-${RUN}` },
];

async function linkingFor(bot) {
  const r = await redis();
  const mint = async (ident) => {
    const token = `sec${RUN}${Math.random().toString(16).slice(2, 14)}`;
    await r.setEx(bot.prefix + token, 900, JSON.stringify(bot.value(ident)));
    return token;
  };
  const linked = (u) => sql(`select coalesce("${bot.column}", '') from "User" where id = ${q(u.id)}`);
  const tokenLive = async (t) => (await r.exists(bot.prefix + t)) === 1;
  const post = (body, auth = {}, raw = false) =>
    call(bot.api, { method: "POST", ...auth, ...(raw ? { rawBody: body } : { body }) });
  const T = (s) => `${bot.name}: ${s}`;

  const [victim, a, b, c, d, holder] = await Promise.all(
    ["victim", "a", "b", "c", "d", "holder"].map((t) => makeUser(`link-${bot.name}-${t}`, { name: `Link ${t} ${RUN}` }))
  );

  const attackerChat = bot.ident("attacker");
  const offset = logSize();
  const csrfToken = await mint(attackerChat);
  const page = await call(`${bot.page}?token=${csrfToken}`, { cookie: await webCookie(victim) });
  check(T("GET link page with session + valid token -> 200 (regression)"), page.status === 200, `${page.status}`);
  check(T(`SWEEP-1 GET link page does not set User.${bot.column}`), linked(victim) === "", `${bot.column}=${linked(victim)}`);
  const csrfLive = await tokenLive(csrfToken);
  check(T("SWEEP-1 GET link page leaves the token usable"), csrfLive, csrfLive ? "" : "token deleted");
  check(T("SWEEP-1 GET link page does not claim the account is linked"),
    !/Account Linked!|WhatsApp Linked!|is now linked/.test(page.text), "page shows linked result");

  const anonPage = await call(`${bot.page}?token=${csrfToken}`);
  const loc = anonPage.headers.get("location") ?? "";
  check(T("GET link page without session -> redirect to /login keeping the token (regression)"),
    [302, 303, 307, 308].includes(anonPage.status) && loc.includes("/login") && decodeURIComponent(loc).includes(csrfToken),
    `${anonPage.status} ${loc.slice(0, 120)}`);
  const noTok = await call(bot.page, { cookie: await webCookie(victim) });
  check(T("GET link page without token -> 200 error page (regression)"), noTok.status === 200, `${noTok.status}`);
  const badTok = await call(`${bot.page}?token=nope${RUN}`, { cookie: await webCookie(victim) });
  check(T("GET link page with unknown token -> 200 error page (regression)"), badTok.status === 200, `${badTok.status}`);

  const anonTok = await mint(bot.ident("anon"));
  const unauth = await post({ token: anonTok });
  check(T("POST link without session -> 401 { message }"), isErr(unauth, [401]), show(unauth));
  const unauthBad = await post("not json", {}, true);
  check(T("POST link without session, malformed JSON -> 401"), isErr(unauthBad, [401]), show(unauthBad));
  const badBearer = await post({ token: anonTok }, { bearer: "garbage" });
  check(T("POST link with invalid bearer -> 401"), isErr(badBearer, [401]), show(badBearer));
  const anonLive = await tokenLive(anonTok);
  check(T("rejected unauthenticated POSTs leave the token usable"), anonLive, anonLive ? "" : "token deleted");

  const aCookie = { cookie: await webCookie(a) };
  for (const [label, raw] of [["malformed", "not json"], ["null", "null"], ["array", "[]"], ["string", '"x"'], ["number", "5"]]) {
    const res = await post(raw, aCookie, true);
    check(T(`POST link ${label} JSON body -> 400 Invalid request body`), isErr(res, [400], "Invalid request body"), show(res));
  }
  for (const [label, body] of [["missing token", {}], ["numeric token", { token: 123 }], ["empty token", { token: "" }],
    ["array token", { token: [anonTok] }]]) {
    const res = await post(body, aCookie);
    check(T(`POST link ${label} -> 400 { message }`), isErr(res, [400]), show(res));
  }
  const unknown = await post({ token: `unknown${RUN}` }, aCookie);
  check(T("POST link unknown/expired token -> 400/410 { message }"), isErr(unknown, [400, 410]), show(unknown));
  check(T("rejected POSTs do not link the user"), linked(a) === "", `${bot.column}=${linked(a)}`);

  const aChat = bot.ident("a");
  const aTok = await mint(aChat);
  const ok = await post({ token: aTok }, aCookie);
  check(T("POST link valid token with cookie -> 200 { linked: true }"), ok.status === 200 && ok.json?.linked === true, show(ok));
  check(T(`POST link sets User.${bot.column}`), linked(a) === aChat, `${bot.column}=${linked(a)}`);
  const aLive = await tokenLive(aTok);
  check(T("POST link consumes the token"), !aLive, aLive ? "token still in Redis" : "");
  const replay = await post({ token: aTok }, aCookie);
  check(T("POST link replaying a consumed token -> 400/410 { message }"), isErr(replay, [400, 410]), show(replay));

  const bChat = bot.ident("b");
  const bTok = await mint(bChat);
  const okBearer = await post({ token: bTok }, { bearer: b.token });
  check(T("POST link valid token with bearer -> 200 { linked: true }"),
    okBearer.status === 200 && okBearer.json?.linked === true, show(okBearer));
  check(T(`bearer POST link sets User.${bot.column}`), linked(b) === bChat, `${bot.column}=${linked(b)}`);

  const heldChat = bot.ident("held");
  sql(`update "User" set "${bot.column}" = ${q(heldChat)} where id = ${q(holder.id)}`);
  const dupTok = await mint(heldChat);
  const dup = await post({ token: dupTok }, { cookie: await webCookie(c) });
  check(T("POST link for a chat already linked to another account -> 409/400 { message }"),
    isErr(dup, [400, 409]), show(dup));
  check(T("duplicate attempt leaves both accounts unchanged"), linked(c) === "" && linked(holder) === heldChat,
    `c=${linked(c)} holder=${linked(holder)}`);

  const sameTok = await mint(heldChat);
  const same = await post({ token: sameTok }, { bearer: holder.token });
  check(T("POST link re-linking the user's own chat -> 200 (own chat stays allowed)"),
    same.status === 200 && linked(holder) === heldChat, show(same));

  const raceChat = bot.ident("race");
  const raceTok = await mint(raceChat);
  const [rc, rd] = await Promise.all([
    post({ token: raceTok }, { cookie: await webCookie(c) }),
    post({ token: raceTok }, { bearer: d.token }),
  ]);
  const wins = [rc, rd].filter((x) => x.status === 200).length;
  const owners = sql(`select count(*) from "User" where "${bot.column}" = ${q(raceChat)}`);
  check(T("concurrent POSTs with one token: exactly one 200, the other 400/410 { message }"),
    wins === 1 && [rc, rd].every((x) => x.status === 200 || isErr(x, [400, 410])), `${show(rc)} | ${show(rd)}`);
  check(T("concurrent POSTs link the chat to exactly one account"), owners === "1", `owners=${owners}`);

  const log = logSince(offset);
  if (log !== null) {
    check(T("server log does not contain the linked chat ids / phones"),
      ![attackerChat, aChat, bChat, heldChat, raceChat].some((x) => log.includes(x)));
  }
}

export default async function run() {
  for (const bot of BOTS) await linkingFor(bot);
}
