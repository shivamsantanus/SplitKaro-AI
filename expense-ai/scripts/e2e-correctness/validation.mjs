// Phase 4 input validation (docs/native-app/PHASES.md, LIMITS in src/lib/validation.ts): money,
// splits, descriptions, names, dates, categories, types, flags, batch cap and the body-size guard
// on every write route. Each check names the post-fix behaviour it expects.
import { addMembers, call, check, createGroup, makeUser, q, RUN, sql } from "../e2e-security/lib.mjs";

const GT0 = "Amount must be greater than 0";
const TOO_LARGE = "Amount is too large";
const DESC_REQUIRED = "Description is required";
const DESC_LONG = "Description must be 200 characters or fewer";
const DUPLICATE = "A participant can only appear once";
const DATE_RANGE = "Transaction date must be between 2000-01-01 and one year from today";
const DATE_INVALID = "Transaction date is invalid";
const INVALID_BODY = "Invalid request body";
const DAY = 86_400_000;
const INCOME_CATEGORIES = new Set(["SALARY", "FREELANCE", "BUSINESS", "CASHBACK", "REWARDS", "INTEREST", "REFUND", "GIFT", "OTHER_INCOME"]);

const show = (r) => `${r.status} ${r.text.slice(0, 180).replace(/\s+/g, " ")}`;
const ok2xx = (r) => r.status === 200 || r.status === 201;
const is400 = (r, msg) => r.status === 400 && (msg ? r.json?.message === msg : typeof r.json?.message === "string");
const hex = (s) => Buffer.from(s, "utf8").toString("hex");
const num = (s) => Number(s);
const count = (from) => num(sql(`select count(*) from ${from}`));
const dayStr = (offsetDays) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
const textHex = (table, col, id) => sql(`select encode(convert_to("${col}", 'UTF8'), 'hex') from "${table}" where id = ${q(id)}`);
const storedAmount = (table, id) => num(sql(`select amount from "${table}" where id = ${q(id)}`));
const storedMs = (table, id) => num(sql(`select (extract(epoch from "transactionDate") * 1000)::bigint from "${table}" where id = ${q(id)}`));
const storedCol = (table, col, id) => sql(`select "${col}"::text from "${table}" where id = ${q(id)}`);

let descSeq = 0;
const nextDesc = () => `v-${RUN}-${++descSeq}`;

// rows, distinct users, paise sum, rows not on a whole paisa, smallest split.
function splitStats(expenseId) {
  const out = sql(
    `select count(*)::text || ',' || count(distinct "userId")::text || ',' ||
      coalesce(sum(round(amount::numeric * 100)), 0)::bigint::text || ',' ||
      coalesce(sum(case when round(amount::numeric * 100) = amount::numeric * 100 then 0 else 1 end), 0)::text || ',' ||
      coalesce(min(amount), 0)::text
     from "ExpenseSplit" where "expenseId" = ${q(expenseId)}`.replace(/\s+/g, " ")
  );
  const [rows, users, paise, unrounded, min] = out.split(",").map(Number);
  return { rows, users, paise, unrounded, min };
}
const splitsExact = (expenseId, amount, rows) => {
  const s = splitStats(expenseId);
  return s.rows > 0 && s.rows === s.users && s.paise === Math.round(amount * 100) && s.unrounded === 0 && s.min >= 0
    && (rows === undefined || s.rows === rows);
};
const splitAmounts = (expenseId) =>
  sql(`select string_agg(amount::text, ',' order by amount) from "ExpenseSplit" where "expenseId" = ${q(expenseId)}`);
const splitOf = (expenseId, userId) =>
  num(sql(`select coalesce(sum(amount), -1) from "ExpenseSplit" where "expenseId" = ${q(expenseId)} and "userId" = ${q(userId)}`));
const expenseSnap = (id) =>
  sql(`select md5(e.amount::text || ',' || e.description || ',' || e.category || ',' || e."transactionDate"::text || ',' ||
      coalesce((select string_agg(s."userId" || ':' || s.amount::text, ',' order by s."userId", s.amount)
        from "ExpenseSplit" s where s."expenseId" = e.id), '')) from "Expense" e where e.id = ${q(id)}`.replace(/\s+/g, " "));
const personalSnap = (id) =>
  sql(`select md5(amount::text || ',' || description || ',' || category || ',' || type::text || ',' || "transactionDate"::text)
      from "PersonalTransaction" where id = ${q(id)}`.replace(/\s+/g, " "));

export default async function run() {
  const a = await makeUser("val-a");
  const b = await makeUser("val-b");
  const c = await makeUser("val-c");
  const outsider = await makeUser("val-out");
  const pa = await makeUser("val-pa");
  const pb = await makeUser("val-pb");
  const pr = await makeUser("val-pr");
  const gn = await makeUser("val-gn");

  const G = await createGroup(a, `val-main-${RUN}`);
  const GS1 = await createGroup(a, `val-settle-${RUN}`);
  const GS2 = await createGroup(a, `val-settle-legacy-${RUN}`);
  const GF = await createGroup(a, `val-flags-${RUN}`);
  const GP = await createGroup(a, `val-guests-${RUN}`);
  const G61 = await createGroup(a, `val-61-${RUN}`);
  const GR = await createGroup(a, `val-race-${RUN}`);
  for (const [gid, users] of [[G, [b, c]], [GS1, [b]], [GS2, [b]], [GF, [b]], [GP, [b]], [GR, [b, c]]]) {
    const added = await addMembers(a, gid, users);
    if (!ok2xx(added)) throw new Error(`setup addMembers failed: ${show(added)}`);
  }

  const post = (path, body, who = a) => call(path, { method: "POST", bearer: who.token, body });
  const put = (path, body, who = a) => call(path, { method: "PUT", bearer: who.token, body });

  const seedGroup = await post("/api/expenses", { amount: 100, description: `v put group ${RUN}`, groupId: G });
  const seedSolo = await post("/api/expenses", { amount: 10, description: `v put solo ${RUN}`, splits: [{ userId: b.id, amount: 10 }] });
  const seedPersonal = await post("/api/personal/transactions", { amount: 5, description: `v put personal ${RUN}` }, pa);
  check("regression: valid group expense POST -> 201", seedGroup.status === 201, show(seedGroup));
  check("regression: valid solo expense POST -> 201", seedSolo.status === 201, show(seedSolo));
  check("regression: valid personal POST -> 201", seedPersonal.status === 201, show(seedPersonal));
  const E = seedGroup.json?.id;
  const S = seedSolo.json?.id;
  const P = seedPersonal.json?.id;
  if (!E || !S || !P) throw new Error("setup: seed rows were not created");

  // Route adapters: send(fields) builds a valid body for that route, overridden by fields;
  // state() changes iff the request wrote something.
  const groupExpenseCount = () => count(`"Expense" where "groupId" = ${q(G)}`);
  const soloCount = () => count(`"Expense" where "groupId" is null and "paidById" = ${q(a.id)}`);
  const personalCount = (u) => () => count(`"PersonalTransaction" where "ownerId" = ${q(u.id)}`);

  const expenseBody = (f, { groupId, solo, put: isPut }) => {
    const body = { amount: "amount" in f ? f.amount : solo ? 10 : 100, description: f.description ?? (isPut ? `v put ${RUN}` : nextDesc()) };
    if (groupId) body.groupId = groupId;
    if (solo) body.splits = f.splits ?? [{ userId: b.id, amount: "splitAmount" in f ? f.splitAmount : body.amount }];
    else if (f.splits !== undefined) body.splits = f.splits;
    for (const k of ["transactionDate", "category", "paidById"]) if (k in f) body[k] = f[k];
    return { ...body, ...(f.extra ?? {}) };
  };
  const personalBody = (f) => {
    const body = { amount: "amount" in f ? f.amount : 5, description: f.description ?? nextDesc() };
    for (const k of ["transactionDate", "category", "type"]) if (k in f) body[k] = f[k];
    return { ...body, ...(f.extra ?? {}) };
  };

  const R = {
    groupPost: {
      label: "group POST", table: "Expense", splits: true,
      send: (f = {}) => post("/api/expenses", expenseBody(f, { groupId: G })),
      rowId: (r) => r.json?.id, state: groupExpenseCount,
    },
    legacyPost: {
      label: "legacy group POST", table: "Expense", splits: true,
      send: (f = {}) => post(`/api/groups/${G}/expenses`, expenseBody(f, {})),
      rowId: (r) => r.json?.id, state: groupExpenseCount,
    },
    groupPut: {
      label: "group PUT", table: "Expense", splits: true, put: true,
      send: (f = {}) => put(`/api/expenses/${E}`, expenseBody(f, { put: true })),
      rowId: () => E, state: () => expenseSnap(E),
    },
    soloPost: {
      label: "solo POST", table: "Expense", solo: true,
      send: (f = {}) => post("/api/expenses", expenseBody(f, { solo: true })),
      rowId: (r) => r.json?.id, state: soloCount,
    },
    soloPut: {
      label: "solo PUT", table: "Expense", solo: true, put: true,
      send: (f = {}) => put(`/api/expenses/${S}`, expenseBody(f, { solo: true, put: true })),
      rowId: () => S, state: () => expenseSnap(S),
    },
    personalPost: {
      label: "personal POST", table: "PersonalTransaction",
      send: (f = {}) => post("/api/personal/transactions", personalBody(f), pa),
      rowId: (r) => r.json?.id, state: personalCount(pa),
    },
    personalPut: {
      label: "personal PUT", table: "PersonalTransaction", put: true,
      send: (f = {}) => put(`/api/personal/transactions/${P}`, personalBody({ description: `v put personal ${RUN}`, ...f }), pa),
      rowId: () => P, state: () => personalSnap(P),
    },
    personalBatch: {
      label: "personal batch", table: "PersonalTransaction", loose: true,
      send: (f = {}) => post("/api/personal/transactions/batch", {
        expenses: [{ amount: 3, description: nextDesc() }, personalBody(f)], ...(f.top ?? {}),
      }, pa),
      rowId: (r) => r.json?.transactions?.[1]?.id, state: personalCount(pa),
    },
    settleGroup: {
      label: "group settlement POST", table: "Settlement",
      send: (f = {}) => post("/api/settlements", { amount: "amount" in f ? f.amount : 5, groupId: GS1, payerId: b.id, receiverId: a.id, ...(f.extra ?? {}) }),
      rowId: (r) => r.json?.id, state: () => count(`"Settlement" where "groupId" = ${q(GS1)}`),
    },
    settleLegacy: {
      label: "legacy group settlement POST", table: "Settlement",
      send: (f = {}) => post(`/api/groups/${GS2}/settlements`, { amount: "amount" in f ? f.amount : 5, payerId: b.id, receiverId: a.id, ...(f.extra ?? {}) }),
      rowId: (r) => r.json?.id, state: () => count(`"Settlement" where "groupId" = ${q(GS2)}`),
    },
    settleSolo: {
      label: "solo settlement POST", table: "Settlement",
      send: (f = {}) => post("/api/settlements", { amount: "amount" in f ? f.amount : 5, payerId: c.id, receiverId: a.id, ...(f.extra ?? {}) }),
      rowId: (r) => r.json?.id,
      state: () => count(`"Settlement" where "groupId" is null and "payerId" = ${q(c.id)} and "receiverId" = ${q(a.id)}`),
    },
  };

  // A rejected request leaves the state as it was, so the "after" of one rejection is the
  // "before" of the next; any other send on the route drops the cached value.
  const lastState = new Map();
  for (const rt of Object.values(R)) {
    const send = rt.send;
    rt.send = (f) => { lastState.delete(rt); return send(f); };
  }
  async function expectRejected(rt, f, name, msg) {
    const before = lastState.has(rt) ? lastState.get(rt) : rt.state();
    const r = await rt.send(f);
    const after = rt.state();
    lastState.set(rt, after);
    return check(`${rt.label} ${name} -> 400${msg && !rt.loose ? ` "${msg}"` : ""}, nothing stored`,
      is400(r, rt.loose ? undefined : msg) && after === before, `${show(r)}${after !== before ? " (state changed)" : ""}`);
  }

  // ---------- money-parsing-coercion-and-bounds / amount-coercion ----------
  const BAD_AMOUNTS = [
    ["0", 0, 0, GT0], ["-1", -1, -1, GT0], ["'100abc'", "100abc", 100], ["true", true, 1], ["[100]", [100], 100],
    ["'0x64'", "0x64", 100], ["'1e3'", "1e3", 1000], ["'-5'", "-5", 5], ["null", null, 0], ["1e300", 1e300, 1e300, TOO_LARGE],
    ["100000001", 100000001, 100000001, TOO_LARGE], ["0.004 (rounds to 0)", 0.004, 0.004, GT0],
  ];
  const MONEY_ROUTES = ["groupPost", "legacyPost", "groupPut", "soloPost", "soloPut", "settleGroup", "settleLegacy", "settleSolo", "personalPost", "personalPut", "personalBatch"];
  for (const key of MONEY_ROUTES) {
    const rt = R[key];
    for (const [label, value, split, msg] of BAD_AMOUNTS) {
      await expectRejected(rt, { amount: value, splitAmount: split }, `amount ${label}`, msg);
    }
    const r = await rt.send({ amount: 10.555, splitAmount: 10.555 });
    const id = rt.rowId(r);
    const amt = id ? storedAmount(rt.table, id) : NaN;
    check(`${rt.label} amount 10.555 -> 2xx, stored rounded to 10.56`, ok2xx(r) && amt === 10.56, `${show(r)} stored=${amt}`);
    if (rt.table === "Expense" && id) {
      check(`${rt.label} amount 10.555 -> stored splits on whole paise summing to 10.56`, splitsExact(id, 10.56), splitAmounts(id));
    }
  }
  for (const key of ["groupPost", "soloPost", "settleGroup", "personalPost"]) {
    const rt = R[key];
    const r = await rt.send({ amount: 100000000, splitAmount: 100000000 });
    const id = rt.rowId(r);
    check(`${rt.label} amount 100000000 (MONEY_MAX) -> 2xx, stored 100000000`, ok2xx(r) && id && storedAmount(rt.table, id) === 100000000, show(r));
  }
  for (const key of ["groupPost", "soloPost", "settleLegacy", "personalPost"]) {
    const rt = R[key];
    const r = await rt.send({ amount: "  8 ", splitAmount: 8 });
    const id = rt.rowId(r);
    check(`${rt.label} amount '  8 ' (padded decimal string) -> 2xx, stored 8`, ok2xx(r) && id && storedAmount(rt.table, id) === 8, show(r));
  }
  {
    const r = await R.personalPost.send({ amount: 1.005 });
    const id = r.json?.id;
    check("personal POST amount 1.005 -> 2xx, stored 1.01 (EPSILON rounding)", ok2xx(r) && id && storedAmount("PersonalTransaction", id) === 1.01, show(r));
  }

  // ---------- group-splits-unvalidated ----------
  const BAD_SPLITS = [
    ["amount 'abc' (NaN)", 100, [{ userId: a.id, amount: "abc" }, { userId: b.id, amount: 100 }]],
    ["amount 'NaN'", 100, [{ userId: a.id, amount: "NaN" }, { userId: b.id, amount: 100 }]],
    ["amounts 'Infinity'/'-Infinity'", 100, [{ userId: a.id, amount: "Infinity" }, { userId: b.id, amount: "-Infinity" }]],
    ["amount -50", 100, [{ userId: a.id, amount: -50 }, { userId: b.id, amount: 150 }]],
    ["duplicate userId", 100, [{ userId: b.id, amount: 50 }, { userId: b.id, amount: 50 }], DUPLICATE],
    ["non-array object {a:1}", 100, { a: 1 }],
    ["non-array string", 100, "equal"],
    ["501 entries (over SPLITS_MAX)", 100.2, Array.from({ length: 501 }, () => ({ userId: b.id, amount: 0.2 }))],
    ["sum off by 0.2", 100, [{ userId: a.id, amount: 50 }, { userId: b.id, amount: 49.8 }]],
    ["all zero (amount 0.05, split 0)", 0.05, [{ userId: a.id, amount: 0 }]],
    ["all zero (two zero splits)", 0.1, [{ userId: a.id, amount: 0 }, { userId: b.id, amount: 0 }]],
    ["amount true", 1, [{ userId: a.id, amount: true }]],
    ["amount [50]", 100, [{ userId: a.id, amount: [50] }, { userId: b.id, amount: 50 }]],
    ["amount '0x32'", 100, [{ userId: a.id, amount: "0x32" }, { userId: b.id, amount: 50 }]],
    ["amount '5e1'", 100, [{ userId: a.id, amount: "5e1" }, { userId: b.id, amount: 50 }]],
    ["amount 1e300", 100, [{ userId: a.id, amount: 1e300 }, { userId: b.id, amount: 100 }]],
    ["residual would go negative (0.01 vs 0.06+0.05)", 0.01, [{ userId: a.id, amount: 0.06 }, { userId: b.id, amount: 0.05 }]],
    ["empty userId", 100, [{ userId: "", amount: 100 }]],
    ["numeric userId", 100, [{ userId: 5, amount: 100 }]],
    ["null entry", 100, [null]],
    ["non-member userId", 100, [{ userId: outsider.id, amount: 100 }]],
  ];
  for (const key of ["groupPost", "legacyPost", "groupPut"]) {
    const rt = R[key];
    for (const [label, amount, splits, msg] of BAD_SPLITS) {
      await expectRejected(rt, { amount, splits }, `splits ${label}`, msg);
    }
    const third = 100 / 3;
    const cases = [
      ["absent -> equal split 33.34/33.33/33.33", {}, (id) => splitsExact(id, 100, 3) && splitAmounts(id) === "33.33,33.33,33.34"],
      ["[] -> equal split 33.34/33.33/33.33", { splits: [] }, (id) => splitsExact(id, 100, 3) && splitAmounts(id) === "33.33,33.33,33.34"],
      ["web unrounded 100/3 each -> stored rounded, summing to 100", { splits: [a, b, c].map((u) => ({ userId: u.id, amount: third })) },
        (id) => splitsExact(id, 100, 3)],
      ["50 + 49.95 (within 0.1) -> residual to largest, stored 50.05/49.95", { splits: [{ userId: a.id, amount: 50 }, { userId: b.id, amount: 49.95 }] },
        (id) => splitsExact(id, 100, 2) && splitOf(id, a.id) === 50.05 && splitOf(id, b.id) === 49.95],
      ["zero split allowed (0 + 100)", { splits: [{ userId: a.id, amount: 0 }, { userId: b.id, amount: 100 }] },
        (id) => splitsExact(id, 100, 2) && splitOf(id, a.id) === 0 && splitOf(id, b.id) === 100],
      ["payer not in splits", { paidById: a.id, splits: [{ userId: b.id, amount: 100 }] }, (id) => splitsExact(id, 100, 1) && splitOf(id, b.id) === 100],
      ["decimal-string amounts ' 50 ' + '50'", { splits: [{ userId: a.id, amount: " 50 " }, { userId: b.id, amount: "50" }] },
        (id) => splitsExact(id, 100, 2) && splitOf(id, a.id) === 50],
    ];
    for (const [label, f, verify] of cases) {
      const r = await rt.send({ amount: 100, ...f });
      const id = rt.rowId(r);
      check(`${rt.label} splits ${label} -> 2xx`, ok2xx(r) && id && verify(id), `${show(r)} splits=${id ? splitAmounts(id) : "-"}`);
    }
    // review #5: every web equal share is under half a paisa, so each rounds to 0 on its own.
    const tiny = await rt.send({ amount: 0.01, splits: [a, b, c].map((u) => ({ userId: u.id, amount: 0.01 / 3 })) });
    const tinyId = rt.rowId(tiny);
    check(`${rt.label} splits web equal 0.01 among 3 (shares round to 0 paise) -> 2xx, stored as one 0.01 share and two 0`,
      ok2xx(tiny) && tinyId && splitsExact(tinyId, 0.01, 3) && splitAmounts(tinyId) === "0,0,0.01",
      `${show(tiny)} splits=${tinyId ? splitAmounts(tinyId) : "-"}`);
  }

  // Many members: rounding drift must not escape SPLIT_TOLERANCE and the stored sum stays exact.
  for (let i = 0; i < 60; i += 25) {
    const names = Array.from({ length: Math.min(25, 60 - i) }, (_, k) => `g${i + k}`);
    const r = await post(`/api/groups/${G61}/members/placeholder`, { names });
    if (!ok2xx(r)) throw new Error(`setup: adding guests failed: ${show(r)}`);
  }
  const g61Members = sql(`select "userId" from "GroupMember" where "groupId" = ${q(G61)}`).split(/\r?\n/).filter(Boolean);
  check("setup: 61-member group (owner + 60 guests)", g61Members.length === 61, String(g61Members.length));
  {
    const r = await post("/api/expenses", { amount: 100, description: nextDesc(), groupId: G61 });
    const id = r.json?.id;
    const amounts = id ? splitAmounts(id).split(",") : [];
    check("group POST 100 among 61 members, no splits -> 201, 57x1.64 + 4x1.63 summing to exactly 100",
      r.status === 201 && splitsExact(id, 100, 61) && amounts.filter((x) => x === "1.64").length === 57 && amounts.filter((x) => x === "1.63").length === 4,
      `${show(r)} ${amounts.slice(0, 5).join(",")}...`);
    const r2 = await post("/api/expenses", { amount: 100, description: nextDesc(), groupId: G61, splits: g61Members.map((userId) => ({ userId, amount: 100 / 61 })) });
    check("group POST 100 among 61 members, web unrounded 100/61 each -> 201, stored on paise summing to exactly 100",
      r2.status === 201 && splitsExact(r2.json?.id, 100, 61), `${show(r2)} ${r2.json?.id ? JSON.stringify(splitStats(r2.json.id)) : ""}`);
    const r3 = await post("/api/expenses", { amount: 0.03, description: nextDesc(), groupId: G61, splits: g61Members.slice(0, 7).map((userId) => ({ userId, amount: 0.03 / 7 })) });
    const id3 = r3.json?.id;
    check("group POST 0.03 among 7 members, web unrounded 0.03/7 each -> 201, stored as three 0.01 shares and four 0 (review #5)",
      r3.status === 201 && splitsExact(id3, 0.03, 7) && splitAmounts(id3) === "0,0,0,0,0.01,0.01,0.01", `${show(r3)} splits=${id3 ? splitAmounts(id3) : "-"}`);
  }

  // ---------- solo-split-tolerance-and-rounding ----------
  {
    const rt = R.soloPost;
    await expectRejected(rt, { amount: 0.05, splits: [{ userId: b.id, amount: 0 }] }, "amount 0.05 with only a 0 split (all-zero)");
    await expectRejected(rt, { amount: 10, splits: [{ userId: a.id, amount: 10 }] }, "caller-only split, caller pays (no counterparty)");
    await expectRejected(rt, { amount: 10, splits: [{ userId: b.id, amount: 5 }, { userId: b.id, amount: 5 }] }, "duplicate split userId");
    await expectRejected(rt, { amount: 1, splits: [{ userId: b.id, amount: true }] }, "split amount true");
    await expectRejected(rt, { amount: 10, splits: [{ userId: b.id, amount: "0x0a" }] }, "split amount '0x0a'");
    await expectRejected(rt, { amount: 10, splits: [{ userId: b.id, amount: [10] }] }, "split amount [10]");
    await expectRejected(rt, { amount: 10, splits: [{ userId: b.id, amount: -10 }] }, "split amount -10");
    await expectRejected(rt, { amount: 10, splits: [{ userId: b.id, amount: 9.8 }] }, "split sum off by 0.2");
    await expectRejected(rt, { amount: 10, splits: Array.from({ length: 501 }, (_, i) => ({ userId: `${b.id}-${i}`, amount: 0 })) }, "501 splits (over SPLITS_MAX)");
    await expectRejected(rt, { amount: 10, splits: { a: 1 } }, "non-array splits");
    const dup = await rt.send({ amount: 10, splits: [{ userId: b.id, amount: 5 }, { userId: b.id, amount: 5 }] });
    check("solo POST duplicate split userId -> message says a participant can only appear once", /appear once/.test(dup.json?.message ?? ""), show(dup));

    const r1 = await rt.send({ amount: 10, splits: [{ userId: b.id, amount: 9.95 }] });
    check("solo POST amount 10, split 9.95 (within 0.1) -> 201, stored split reconciled to 10", r1.status === 201 && splitsExact(r1.json?.id, 10, 1),
      `${show(r1)} splits=${r1.json?.id ? splitAmounts(r1.json.id) : "-"}`);
    const third = 100 / 3;
    const r2 = await rt.send({ amount: 100, splits: [a, b, c].map((u) => ({ userId: u.id, amount: third })) });
    check("solo POST web unrounded 100/3 x3 -> 201, stored on paise summing to exactly 100", r2.status === 201 && splitsExact(r2.json?.id, 100, 3),
      `${show(r2)} splits=${r2.json?.id ? splitAmounts(r2.json.id) : "-"}`);
    const r3 = await rt.send({ amount: 10, splits: [{ userId: a.id, amount: 0 }, { userId: b.id, amount: 10 }] });
    check("solo POST caller 0 + other 10 -> 201 (zero split allowed)", r3.status === 201 && splitsExact(r3.json?.id, 10, 2), show(r3));

    await expectRejected(R.soloPut, { amount: 0.05, splits: [{ userId: b.id, amount: 0 }] }, "amount 0.05 with only a 0 split (all-zero)");
    await expectRejected(R.soloPut, { amount: 10, splits: [{ userId: a.id, amount: 10 }] }, "caller-only split (no counterparty)");
    await expectRejected(R.soloPut, { amount: 10, splits: [{ userId: b.id, amount: "0x0a" }] }, "split amount '0x0a'");
    const r4 = await R.soloPut.send({ amount: 10, splits: [{ userId: b.id, amount: 10.05 }] });
    check("solo PUT amount 10, split 10.05 (within 0.1) -> 200, stored split reconciled to 10", r4.status === 200 && splitsExact(S, 10, 1), `${show(r4)} splits=${splitAmounts(S)}`);
  }

  // ---------- description-validation / whitespace-and-invisible-strings / no-length-caps ----------
  const BAD_DESCRIPTIONS = [
    ["whitespace-only", "   \t  ", DESC_REQUIRED],
    ["zero-width-only", "​​", DESC_REQUIRED],
    ["invisible-only (U+200B U+2060 U+FEFF U+202E)", "​ ⁠﻿‮", DESC_REQUIRED],
    ["201 chars", "x".repeat(201), DESC_LONG],
    ["non-string object", { x: 1 }],
  ];
  for (const key of ["groupPost", "legacyPost", "groupPut", "soloPost", "soloPut", "personalPost", "personalPut", "personalBatch"]) {
    const rt = R[key];
    for (const [label, value, msg] of BAD_DESCRIPTIONS) {
      await expectRejected(rt, { description: value }, `description ${label}`, msg);
    }
    for (const [label, value, expected] of [
      ["200 chars", "d".repeat(200), "d".repeat(200)],
      ["padded with internal whitespace runs and a zero-width space", "  Dinner \t at    Goa  ​ ", "Dinner at Goa"],
    ]) {
      const r = await rt.send({ description: value });
      const id = rt.rowId(r);
      const stored = id ? textHex(rt.table, "description", id) : "";
      check(`${rt.label} description ${label} -> 2xx, stored ${JSON.stringify(expected.length > 20 ? `${expected.length} chars` : expected)}`,
        ok2xx(r) && stored === hex(expected), `${show(r)}`);
    }
  }
  for (const [label, value, expected] of [
    ["200 emoji (code points, not UTF-16 units)", "\u{1F600}".repeat(200), "\u{1F600}".repeat(200)],
    ["ZWJ emoji sequence kept", "\u{1F468}‍\u{1F469}‍\u{1F467} trip", "\u{1F468}‍\u{1F469}‍\u{1F467} trip"],
    ["NUL and BEL control chars stripped", "lunch\u0000\u0007", "lunch"],
    ["bidi override stripped", "‮evil", "evil"],
    ["newline collapsed to a space", "line1\nline2", "line1 line2"],
    ["decomposed e+U+0301 normalised to NFC", "Café", "Café"],
  ]) {
    for (const key of ["groupPost", "personalPost"]) {
      const rt = R[key];
      const r = await rt.send({ description: value });
      const id = rt.rowId(r);
      check(`${rt.label} description ${label} -> 2xx, stored cleaned`, ok2xx(r) && id && textHex(rt.table, "description", id) === hex(expected), show(r));
    }
  }
  await expectRejected(R.groupPost, { description: "\u{1F600}".repeat(201) }, "description 201 emoji", DESC_LONG);
  await expectRejected(R.personalPost, { description: "z".repeat(50_000) }, "description 50k chars", DESC_LONG);

  // ---------- transaction-date-no-range-and-loose-format / transaction-date-unbounded / legacy-expense-route-drops-date ----------
  const BAD_DATES = [
    ["'1999-12-31'", "1999-12-31", DATE_RANGE],
    ["'1999-12-31T23:59:59Z'", "1999-12-31T23:59:59Z", DATE_RANGE],
    ["'2026-02-30' (no calendar round-trip)", "2026-02-30", DATE_INVALID],
    ["'2026-13-01'", "2026-13-01", DATE_INVALID],
    ["now+400d", dayStr(400), DATE_RANGE],
    ["'9999-12-31'", "9999-12-31", DATE_RANGE],
    ["'0'", "0", DATE_INVALID],
    ["'abc'", "abc", DATE_INVALID],
    ["'31/12/2025'", "31/12/2025", DATE_INVALID],
    ["'+275760-09-13'", "+275760-09-13", DATE_INVALID],
    ["true", true, DATE_INVALID],
    ["epoch -1", -1, DATE_RANGE],
    ["epoch 8.64e15", 8.64e15, DATE_RANGE],
  ];
  const t300 = dayStr(300);
  const epochMs = Date.now() - 5 * DAY;
  const GOOD_DATES = [
    ["'2000-01-01' (lower bound)", "2000-01-01", Date.UTC(2000, 0, 1)],
    ["now+300d", t300, Date.parse(`${t300}T00:00:00Z`)],
    ["epoch ms in range", epochMs, epochMs],
    ["ISO datetime Z", "2026-05-01T10:30:00Z", Date.parse("2026-05-01T10:30:00Z")],
    ["ISO datetime +05:30 with ms", "2026-05-01T10:30:00.123+05:30", Date.parse("2026-05-01T10:30:00.123+05:30")],
  ];
  for (const key of ["groupPost", "legacyPost", "groupPut", "soloPost", "soloPut", "personalPost", "personalPut", "personalBatch"]) {
    const rt = R[key];
    for (const [label, value, msg] of BAD_DATES) {
      await expectRejected(rt, { transactionDate: value }, `transactionDate ${label}`, msg);
    }
    for (const [label, value, ms] of GOOD_DATES) {
      const r = await rt.send({ transactionDate: value });
      const id = rt.rowId(r);
      const stored = id ? storedMs(rt.table, id) : NaN;
      check(`${rt.label} transactionDate ${label} -> 2xx, stored ${new Date(ms).toISOString()}`, ok2xx(r) && stored === ms,
        `${show(r)} stored=${Number.isFinite(stored) ? new Date(stored).toISOString() : stored}`);
    }
    if (rt.put) {
      const before = storedMs(rt.table, rt.rowId());
      const r1 = await rt.send({ transactionDate: "" });
      const r2 = await rt.send({});
      check(`${rt.label} transactionDate '' or absent -> 200, stored date kept`, r1.status === 200 && r2.status === 200 && storedMs(rt.table, rt.rowId()) === before,
        `${show(r1)} / ${show(r2)}`);
    } else {
      for (const [label, extra] of [["absent", {}], ["null", { transactionDate: null }], ["''", { transactionDate: "" }]]) {
        const r = await rt.send(extra);
        const id = rt.rowId(r);
        const stored = id ? storedMs(rt.table, id) : NaN;
        check(`${rt.label} transactionDate ${label} -> 2xx, stored as now`, ok2xx(r) && Math.abs(stored - Date.now()) < 10 * 60_000, show(r));
      }
    }
  }
  {
    const r = await post(`/api/groups/${G}/expenses`, { amount: 100, description: nextDesc(), transactionDate: "2020-01-01" });
    check("legacy group POST transactionDate '2020-01-01' -> 201, stored 2020-01-01 (not now)",
      r.status === 201 && storedMs("Expense", r.json?.id) === Date.UTC(2020, 0, 1), show(r));
  }

  // ---------- put-reinfers-category (group, solo, personal) ----------
  {
    const g = await post("/api/expenses", { amount: 100, description: "lunch", category: "TRAVEL", groupId: G });
    const gp = await put(`/api/expenses/${g.json?.id}`, { amount: 100, description: "lunch" });
    check("group PUT without category -> 200, stored category stays TRAVEL", gp.status === 200 && storedCol("Expense", "category", g.json?.id) === "TRAVEL",
      `${show(gp)} stored=${storedCol("Expense", "category", g.json?.id)}`);
    const gp2 = await put(`/api/expenses/${g.json?.id}`, { amount: 100, description: "lunch", category: "FOOD" });
    check("group PUT with category FOOD -> 200, stored FOOD", gp2.status === 200 && storedCol("Expense", "category", g.json?.id) === "FOOD", show(gp2));

    const s = await post("/api/expenses", { amount: 10, description: "dinner", category: "TRAVEL", splits: [{ userId: b.id, amount: 10 }] });
    const sp = await put(`/api/expenses/${s.json?.id}`, { amount: 10, description: "dinner", splits: [{ userId: b.id, amount: 10 }] });
    check("solo PUT without category -> 200, stored category stays TRAVEL", sp.status === 200 && storedCol("Expense", "category", s.json?.id) === "TRAVEL",
      `${show(sp)} stored=${storedCol("Expense", "category", s.json?.id)}`);

    const p = await post("/api/personal/transactions", { amount: 5, description: "uber to office", category: "SHOPPING" }, pa);
    const pp = await put(`/api/personal/transactions/${p.json?.id}`, { amount: 5, description: "uber to office" }, pa);
    check("personal PUT without category -> 200, stored category stays SHOPPING", pp.status === 200 && storedCol("PersonalTransaction", "category", p.json?.id) === "SHOPPING",
      `${show(pp)} stored=${storedCol("PersonalTransaction", "category", p.json?.id)}`);
    const pi = await put(`/api/personal/transactions/${p.json?.id}`, { amount: 5, description: "uber to office", type: "INCOME" }, pa);
    const incomeCat = storedCol("PersonalTransaction", "category", p.json?.id);
    check("personal PUT type EXPENSE->INCOME without category -> 200, an income category is inferred",
      pi.status === 200 && INCOME_CATEGORIES.has(incomeCat) && storedCol("PersonalTransaction", "type", p.json?.id) === "INCOME", `${show(pi)} stored=${incomeCat}`);

    for (const [rtKey, extra] of [["groupPost", {}], ["soloPost", {}], ["personalPost", {}]]) {
      const rt = R[rtKey];
      const r = await rt.send({ category: "NOTACAT", ...extra });
      const id = rt.rowId(r);
      check(`${rt.label} unknown category 'NOTACAT' -> 2xx, stored OTHER`, ok2xx(r) && id && storedCol(rt.table, "category", id) === "OTHER", show(r));
    }
    const lower = await R.groupPost.send({ category: "travel" });
    check("group POST lowercase category 'travel' -> 201, stored TRAVEL", lower.status === 201 && storedCol("Expense", "category", lower.json?.id) === "TRAVEL", show(lower));
    const inc = await R.personalPost.send({ type: "INCOME", category: "NOTACAT" });
    check("personal POST INCOME with unknown category -> 201, stored OTHER_INCOME", inc.status === 201 && storedCol("PersonalTransaction", "category", inc.json?.id) === "OTHER_INCOME", show(inc));
    for (const key of ["groupPost", "groupPut", "soloPost", "soloPut", "personalPost", "personalPut"]) {
      await expectRejected(R[key], { category: 5 }, "non-string category 5");
      await expectRejected(R[key], { category: ["FOOD"] }, "non-string category ['FOOD']");
    }
  }

  // ---------- silent-type-and-flag-coercion ----------
  {
    for (const [label, value] of [["'bogus'", "bogus"], ["5", 5], ["true", true]]) {
      await expectRejected(R.personalPost, { type: value }, `type ${label}`);
      await expectRejected(R.personalPut, { type: value }, `type ${label}`);
      await expectRejected(R.personalBatch, { type: value }, `item type ${label}`);
    }
    const r = await R.personalPost.send({ type: "INCOME", description: "salary" });
    check("personal POST type INCOME -> 201, stored INCOME", r.status === 201 && storedCol("PersonalTransaction", "type", r.json?.id) === "INCOME", show(r));
    const r2 = await R.personalPost.send({});
    check("personal POST without type -> 201, stored EXPENSE", r2.status === 201 && storedCol("PersonalTransaction", "type", r2.json?.id) === "EXPENSE", show(r2));

    const flags = () => sql(`select "isArchived"::text || ',' || "simplifyDebts"::text || ',' || name from "Group" where id = ${q(GF)}`);
    for (const [label, body] of [
      ["isArchived 'true'", { isArchived: "true" }], ["isArchived 1", { isArchived: 1 }],
      ["simplifyDebts 'false'", { simplifyDebts: "false" }], ["simplifyDebts 1", { simplifyDebts: 1 }],
      ["simplifyDebts {}", { simplifyDebts: {} }],
    ]) {
      const before = flags();
      const res = await put(`/api/groups/${GF}`, body);
      check(`group PUT ${label} -> 400, group unchanged`, is400(res) && flags() === before, show(res));
    }
    const empty = await put(`/api/groups/${GF}`, {});
    check("group PUT {} -> 200 no-op", empty.status === 200, show(empty));
    const on = await put(`/api/groups/${GF}`, { simplifyDebts: true });
    const onAgain = await put(`/api/groups/${GF}`, { simplifyDebts: true });
    check("group PUT simplifyDebts true (twice) -> 200 both, stored true", on.status === 200 && onAgain.status === 200 && flags().split(",")[1] === "true", `${show(on)} / ${show(onAgain)}`);
    const unarch = await put(`/api/groups/${GF}`, { isArchived: false });
    check("group PUT isArchived false on an active group (same value) -> 200", unarch.status === 200 && flags().startsWith("false,"), show(unarch));
  }

  // ---------- group names (no-length-caps / whitespace-and-invisible-strings) ----------
  {
    const groupsBy = () => count(`"Group" where "createdById" = ${q(gn.id)}`);
    for (const [label, value, longMsg] of [
      ["101 chars", "n".repeat(101), true], ["whitespace-only", "   "], ["zero-width-only", "​​"], ["bidi-only", "‮⁦"], ["number 5", 5],
    ]) {
      const before = groupsBy();
      const r = await post("/api/groups", { name: value }, gn);
      check(`group create name ${label} -> 400, no group created`,
        is400(r) && groupsBy() === before && (!longMsg || /100 characters or fewer/.test(r.json?.message ?? "")), show(r));
    }
    for (const [label, value, expected] of [
      ["100 chars", "n".repeat(100), "n".repeat(100)],
      ["100 emoji (code points)", "\u{1F3D6}".repeat(100), "\u{1F3D6}".repeat(100)],
      ["padded with runs, zero-width and bidi chars", "  Goa ​  Trip‮  ", "Goa Trip"],
    ]) {
      const r = await post("/api/groups", { name: value }, gn);
      const id = r.json?.id ?? r.json?.group?.id;
      check(`group create name ${label} -> 201, stored cleaned`, ok2xx(r) && id && textHex("Group", "name", id) === hex(expected), show(r));
    }

    const GN = await createGroup(gn, `val-rename-${RUN}`);
    const nameHex = () => textHex("Group", "name", GN);
    for (const [label, value] of [["101 chars", "r".repeat(101)], ["number 5", 5]]) {
      const before = nameHex();
      const r = await put(`/api/groups/${GN}`, { name: value }, gn);
      check(`group rename ${label} -> 400, name unchanged`, is400(r) && nameHex() === before, show(r));
    }
    for (const [label, value] of [["whitespace-only", "   "], ["zero-width-only", "​​"]]) {
      const before = nameHex();
      const r = await put(`/api/groups/${GN}`, { name: value }, gn);
      check(`group rename ${label} -> 200 ignored (Phase 3 rule), name unchanged`, r.status === 200 && nameHex() === before, show(r));
    }
    const r100 = await put(`/api/groups/${GN}`, { name: "m".repeat(100) }, gn);
    check("group rename 100 chars -> 200, stored", r100.status === 200 && nameHex() === hex("m".repeat(100)), show(r100));
    const rc = await put(`/api/groups/${GN}`, { name: "  New \t  Name​ " }, gn);
    check("group rename '  New \\t  Name<ZWSP> ' -> 200, stored 'New Name'", rc.status === 200 && nameHex() === hex("New Name"), show(rc));
  }

  // ---------- guest names: placeholder (group) and solo ----------
  {
    const guestsIn = () => count(`"GroupMember" where "groupId" = ${q(GP)}`);
    const lastGuestHex = () => sql(`select encode(convert_to(u.name, 'UTF8'), 'hex') from "GroupMember" m join "User" u on u.id = m."userId"
      where m."groupId" = ${q(GP)} and u."isPlaceholder" order by m."createdAt" desc limit 1`.replace(/\s+/g, " "));
    for (const [label, body, longMsg] of [
      ["name 101 chars", { name: "x".repeat(101) }, true], ["name whitespace-only", { name: "   " }], ["name zero-width-only", { name: "​" }],
      ["names [123, 'Bob', '  '] (non-string and blank entries)", { names: [123, "Bob", "  "] }], ["names with a 101-char entry", { names: ["Ok", "y".repeat(101)] }],
    ]) {
      const before = guestsIn();
      const r = await post(`/api/groups/${GP}/members/placeholder`, body);
      check(`placeholder guest ${label} -> 400, no guest added`,
        is400(r) && guestsIn() === before && (!longMsg || /100 characters or fewer/.test(r.json?.message ?? "")), show(r));
    }
    for (const [label, value, expected] of [
      ["name 100 chars", "x".repeat(100), "x".repeat(100)],
      ["name padded with runs and zero-width/bidi chars", "  Ravi ​  Kumar‮ ", "Ravi Kumar"],
    ]) {
      const r = await post(`/api/groups/${GP}/members/placeholder`, { name: value });
      check(`placeholder guest ${label} -> 201, stored cleaned`, r.status === 201 && lastGuestHex() === hex(expected), show(r));
    }

    const soloGuests = () => count(`"User" where "placeholderOwnerId" = ${q(a.id)}`);
    for (const [label, value, longMsg] of [["101 chars", "x".repeat(101), true], ["whitespace-only", "   "], ["zero-width-only", "​"], ["bidi-only", "‮"], ["number 5", 5]]) {
      const before = soloGuests();
      const r = await post("/api/solo/guests", { name: value });
      check(`solo guest name ${label} -> 400, no guest created`,
        is400(r) && soloGuests() === before && (!longMsg || /100 characters or fewer/.test(r.json?.message ?? "")), show(r));
    }
    for (const [label, value, expected] of [
      ["100 chars", "s".repeat(100), "s".repeat(100)],
      ["padded with runs and zero-width chars", " ﻿ Asha ⁠  Rao ", "Asha Rao"],
    ]) {
      const r = await post("/api/solo/guests", { name: value });
      const id = r.json?.guest?.id;
      check(`solo guest name ${label} -> 201, stored cleaned`, r.status === 201 && id && textHex("User", "name", id) === hex(expected), show(r));
    }
  }

  // ---------- personal-batch-no-cap (cap only; atomicity is the personal area) ----------
  {
    const rows = personalCount(pb);
    const items = (n, tag) => Array.from({ length: n }, (_, i) => ({ amount: 1, description: `${tag}-${i}` }));
    let before = rows();
    const over = await post("/api/personal/transactions/batch", { expenses: items(101, "over") }, pb);
    check("personal batch of 101 items -> 400, nothing stored", is400(over) && rows() === before, show(over));
    const far = await post("/api/personal/transactions/batch", { expenses: items(3000, "far") }, pb);
    check("personal batch of 3000 items -> 400, nothing stored", is400(far) && rows() === before, show(far));
    before = rows();
    const exact = await post("/api/personal/transactions/batch", { expenses: items(100, "cap") }, pb);
    check("personal batch of exactly 100 items -> 201, 100 rows stored", exact.status === 201 && rows() === before + 100, show(exact));
    for (const [label, expenses] of [["[]", []], ["non-array 'x'", "x"], ["[null]", [null]]]) {
      before = rows();
      const r = await post("/api/personal/transactions/batch", { expenses }, pb);
      check(`personal batch expenses ${label} -> 400, nothing stored`, is400(r) && rows() === before, show(r));
    }
  }

  // ---------- body-size guard (BODY_MAX_BYTES = 256000) ----------
  {
    const big = "x".repeat(260_000);
    const okPad = "x".repeat(200_000);
    const bodyRoutes = [
      R.groupPost, R.legacyPost, R.groupPut, R.soloPost, R.soloPut, R.settleGroup, R.settleLegacy, R.settleSolo, R.personalPost, R.personalPut,
      {
        label: "personal batch", send: (f) => post("/api/personal/transactions/batch", { expenses: [{ amount: 1, description: nextDesc() }], ...(f.extra ?? {}) }, pa),
        state: personalCount(pa),
      },
      {
        label: "group create", send: (f) => post("/api/groups", { name: `val-body-${RUN}`, ...(f.extra ?? {}) }, gn),
        state: () => count(`"Group" where "createdById" = ${q(gn.id)}`),
      },
      {
        label: "group PUT (rename)", send: (f) => put(`/api/groups/${GF}`, { name: `val-body-${++descSeq}`, ...(f.extra ?? {}) }),
        state: () => textHex("Group", "name", GF),
      },
      {
        label: "solo guest create", send: (f) => post("/api/solo/guests", { name: `bodyguest${++descSeq}`, ...(f.extra ?? {}) }),
        state: () => count(`"User" where "placeholderOwnerId" = ${q(a.id)}`),
      },
      {
        label: "placeholder guest create", send: (f) => post(`/api/groups/${GP}/members/placeholder`, { name: `bodyguest${++descSeq}`, ...(f.extra ?? {}) }),
        state: () => count(`"GroupMember" where "groupId" = ${q(GP)}`),
      },
    ];
    for (const rt of bodyRoutes) {
      const before = rt.state();
      const r = await rt.send({ extra: { pad: big } });
      check(`${rt.label} body of 260000 bytes -> 400 "${INVALID_BODY}", nothing stored`, is400(r, INVALID_BODY) && rt.state() === before, show(r));
      const r2 = await rt.send({ extra: { pad: okPad } });
      check(`${rt.label} body of ~200000 bytes -> 2xx (guard leaves room)`, ok2xx(r2), show(r2));
    }
    const before = R.personalPost.state();
    const mb = await R.personalPost.send({ extra: { pad: "é".repeat(130_000) } });
    check(`personal POST body of 130000 two-byte chars (260000 bytes) -> 400 "${INVALID_BODY}", nothing stored`,
      is400(mb, INVALID_BODY) && R.personalPost.state() === before, show(mb));
  }

  // ---------- races ----------
  {
    const third = 100 / 3;
    const descs = Array.from({ length: 8 }, () => nextDesc());
    const results = await Promise.all(descs.map((description) => post("/api/expenses", {
      amount: 100, description, groupId: GR, splits: [a, b, c].map((u) => ({ userId: u.id, amount: third })),
    })));
    const ids = results.map((r) => r.json?.id).filter(Boolean);
    check("race: 8 concurrent group POSTs with unrounded thirds -> never 500, all 201",
      results.every((r) => r.status === 201), results.map((r) => r.status).join(","));
    check("race: 8 concurrent group POSTs -> exactly 8 rows, each with 3 splits on paise summing to exactly 100",
      count(`"Expense" where "groupId" = ${q(GR)} and description in (${descs.map(q).join(",")})`) === 8 && ids.length === 8 && ids.every((id) => splitsExact(id, 100, 3)),
      ids.map((id) => JSON.stringify(splitStats(id))).join(" "));

    const seed = await post("/api/expenses", { amount: 90, description: nextDesc(), groupId: GR });
    const ER = seed.json?.id;
    const amounts = [10.555, 20.004, 33.335, 47.1, 59.999, 61, 77.77, 99.991];
    const puts = await Promise.all(amounts.map((amount) => put(`/api/expenses/${ER}`, {
      amount, description: `race put ${RUN}`, splits: [a, b, c].map((u) => ({ userId: u.id, amount: amount / 3 })),
    })));
    const finalAmount = ER ? storedAmount("Expense", ER) : NaN;
    check("race: 8 concurrent group PUTs (unrounded splits) on one expense -> never 500, all 200",
      puts.every((r) => r.status === 200), puts.map((r) => r.status).join(","));
    check("race: after concurrent PUTs, stored amount is on whole paise and splits are 3 unique rows summing to it exactly",
      Number.isFinite(finalAmount) && Math.round(finalAmount * 100) / 100 === finalAmount && splitsExact(ER, finalAmount, 3),
      `amount=${finalAmount} ${ER ? JSON.stringify(splitStats(ER)) : ""}`);

    const rows = personalCount(pr);
    const before = rows();
    const batches = await Promise.all(Array.from({ length: 6 }, (_, k) => post("/api/personal/transactions/batch", {
      expenses: Array.from({ length: 101 }, (_, i) => ({ amount: 1, description: `race-${k}-${i}` })),
    }, pr)));
    check("race: 6 concurrent over-cap batches (101 items) -> all 400, nothing stored",
      batches.every((r) => is400(r)) && rows() === before, `${batches.map((r) => r.status).join(",")} rows+${rows() - before}`);
  }

}
