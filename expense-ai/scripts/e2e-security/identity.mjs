import fs from "node:fs";
import { RUN, addMembers, call, check, createGroup, makeUser } from "./lib.mjs";

const SERVER_LOG = process.env.E2E_SERVER_LOG
  ?? "C:/Users/HP/AppData/Local/Temp/claude/d--SplitKaro-AI-expense-ai/458131fc-72fe-4aa5-8d01-e462831ca27f/tasks/bn2vj2xyy.output";
const LEAK = /Invalid `prisma|PrismaClient|Unexpected token|SyntaxError|is not a function|Cannot read properties|src\/|\.ts:|\n\s+at /;

const show = (r) => `${r.status} ${r.text.slice(0, 160)}`;
const cleanError = (r) =>
  typeof r.json?.message === "string" && r.json.error === undefined && !LEAK.test(r.text);
const is400 = (r, message) => r.status === 400 && cleanError(r) && (!message || r.json.message === message);
const logSize = () => { try { return fs.statSync(SERVER_LOG).size; } catch { return -1; } };
const logSince = (offset) => {
  if (offset < 0) return null;
  const fd = fs.openSync(SERVER_LOG, "r");
  try {
    const len = fs.fstatSync(fd).size - offset;
    const buf = Buffer.alloc(Math.max(0, len));
    fs.readSync(fd, buf, 0, buf.length, offset);
    // Next's own request-access lines echo the query string; only app-written lines count.
    return buf.toString("utf8").split("\n").filter((l) => !/^\s*(GET|POST|PUT|PATCH|DELETE) \/\S* \d{3} in /.test(l)).join("\n");
  } finally { fs.closeSync(fd); }
};

const putMe = (user, body, raw) =>
  call("/api/me", { method: "PUT", bearer: user?.token, ...(raw ? { rawBody: body } : { body }) });
const find = (user, email) =>
  call(`/api/users/find?email=${encodeURIComponent(email)}`, { bearer: user?.token });

async function profileFanOut() {
  const oldName = `Owner Old ${RUN}`;
  const owner = await makeUser("id-owner", { name: oldName, upiId: `ownold${RUN}@oldbank` });
  const mate = await makeUser("id-mate", { name: `Mate ${RUN}` });
  const gid = await createGroup(owner, `sec-identity-${RUN}`);
  const added = await addMembers(owner, gid, [mate]);
  check("owner adds mate to group (regression)", added.status === 200 || added.status === 201, show(added));

  const exp = await call("/api/expenses", {
    method: "POST", bearer: owner.token,
    body: {
      amount: 100, description: `dinner ${RUN}`, groupId: gid, paidById: owner.id,
      splits: [{ userId: owner.id, amount: 50 }, { userId: mate.id, amount: 50 }],
    },
  });
  check("group expense paid by owner split with mate -> 201 (regression)", exp.status === 201, show(exp));

  const ownerIn = (detail) => detail.json?.members?.find((m) => m.userId === owner.id)?.user;
  const debtName = (list) => list?.find((d) => d.userId === owner.id)?.name;
  const listDebtName = (groups) => debtName(groups.json?.find?.((g) => g.id === gid)?.debts);
  const friendName = (friends) => friends.json?.find?.((f) => f.id === owner.id)?.name;

  const primed = await call(`/api/groups/${gid}`, { bearer: mate.token });
  check("mate loads group detail -> 200 with old owner name/UPI (regression)",
    primed.status === 200 && ownerIn(primed)?.name === oldName && ownerIn(primed)?.upiId === `ownold${RUN}@oldbank`
      && debtName(primed.json?.debts) === oldName,
    `${primed.status} ${JSON.stringify(ownerIn(primed))} debt=${debtName(primed.json?.debts)}`);
  const primedList = await call("/api/groups", { bearer: mate.token });
  check("mate loads group list -> 200 with old owner debt name (regression)",
    primedList.status === 200 && listDebtName(primedList) === oldName, `${primedList.status} ${listDebtName(primedList)}`);
  const primedFriends = await call("/api/friends", { bearer: mate.token });
  check("mate loads friends -> 200 with old owner name (regression)",
    primedFriends.status === 200 && friendName(primedFriends) === oldName, `${primedFriends.status} ${friendName(primedFriends)}`);

  const newName = `Owner New ${RUN}`;
  const newUpi = `ownnew${RUN}@newbank`;
  const offset = logSize();
  const upd = await putMe(owner, { name: newName, upiId: newUpi });
  check("PUT /api/me name+upiId -> 200 with new values (regression)",
    upd.status === 200 && upd.json?.name === newName && upd.json?.upiId === newUpi, show(upd));

  const after = await call(`/api/groups/${gid}`, { bearer: mate.token });
  check("ID-5 mate's next group detail shows owner's NEW name", ownerIn(after)?.name === newName,
    `${after.status} name=${ownerIn(after)?.name}`);
  check("ID-5 mate's next group detail shows owner's NEW upiId", ownerIn(after)?.upiId === newUpi,
    `${after.status} upiId=${ownerIn(after)?.upiId}`);
  check("ID-5 mate's next group detail debts[] uses owner's NEW name", debtName(after.json?.debts) === newName,
    `debt=${debtName(after.json?.debts)}`);
  const afterList = await call("/api/groups", { bearer: mate.token });
  check("ID-5 mate's next group list debts[] uses owner's NEW name", listDebtName(afterList) === newName,
    `${afterList.status} ${listDebtName(afterList)}`);
  const afterFriends = await call("/api/friends", { bearer: mate.token });
  check("ID-5 mate's next friends list shows owner's NEW name", friendName(afterFriends) === newName,
    `${afterFriends.status} ${friendName(afterFriends)}`);

  await call(`/api/groups/${gid}`, { bearer: mate.token });
  const upiOnly = `ownupi${RUN}@thirdbank`;
  const upd2 = await putMe(owner, { upiId: upiOnly });
  check("PUT /api/me upiId only -> 200 (regression)", upd2.status === 200 && upd2.json?.upiId === upiOnly, show(upd2));
  const after2 = await call(`/api/groups/${gid}`, { bearer: mate.token });
  check("ID-5 upiId-only change reaches mate's next group detail", ownerIn(after2)?.upiId === upiOnly,
    `upiId=${ownerIn(after2)?.upiId}`);

  const me = await call("/api/me", { bearer: owner.token });
  check("owner's own GET /api/me shows new values (regression)",
    me.status === 200 && me.json?.name === newName && me.json?.upiId === upiOnly, show(me));

  const log = logSince(offset);
  if (log !== null) {
    check("server log does not contain the PUT /api/me UPI IDs", !log.includes(newUpi) && !log.includes(upiOnly));
  }
}

async function profileValidation() {
  const u = await makeUser("id-valid", { name: `Valid ${RUN}` });

  for (const [label, raw] of [["malformed", "not json"],["null", "null"], ["array", "[]"], ["string", '"x"'], ["number", "5"]]) {
    const r = await putMe(u, raw, true);
    check(`ID-6 PUT /api/me ${label} JSON body -> 400 Invalid request body`, is400(r, "Invalid request body"), show(r));
  }
  const unauth = await putMe(null, "not json", true);
  check("PUT /api/me unauthenticated malformed JSON -> 401", unauth.status === 401 && cleanError(unauth), show(unauth));

  for (const [label, name] of [["number", 123], ["null", null], ["object", { a: 1 }], ["array", ["x"]], ["boolean", true]]) {
    const r = await putMe(u, { name });
    check(`ID-6 PUT /api/me name ${label} -> 400`, is400(r), show(r));
  }
  for (const [label, upiId] of [["number", 123], ["object", { a: 1 }], ["array", ["a@b"]], ["boolean", false]]) {
    const r = await putMe(u, { upiId });
    check(`ID-6 PUT /api/me upiId ${label} -> 400`, is400(r), show(r));
  }

  const longName = await putMe(u, { name: "n".repeat(101) });
  check("ID-6 PUT /api/me name 101 chars -> 400", is400(longName), show(longName));
  const hugeName = await putMe(u, { name: "h".repeat(100000) });
  check("ID-6 PUT /api/me name 100000 chars -> 400", is400(hugeName), `${hugeName.status}`);
  const stillName = await call("/api/me", { bearer: u.token });
  check("ID-6 rejected long names are not stored", stillName.json?.name === `Valid ${RUN}`,
    `name length=${stillName.json?.name?.length}`);
  const capName = await putMe(u, { name: "c".repeat(100) });
  check("PUT /api/me name exactly 100 chars -> 200 (boundary regression)", capName.status === 200, show(capName));

  const longUpi = await putMe(u, { upiId: "u".repeat(95) + "@bank" + "x" });
  check("ID-6 PUT /api/me upiId 101 chars -> 400", is400(longUpi), show(longUpi));
  const capUpi = await putMe(u, { upiId: "u".repeat(95) + "@bank" });
  check("PUT /api/me upiId exactly 100 chars -> 200 (boundary regression)", capUpi.status === 200, show(capUpi));

  const ws = await putMe(u, { upiId: "   " });
  check("ID-6 PUT /api/me whitespace-only upiId clears it -> 200 upiId null",
    ws.status === 200 && ws.json?.upiId === null, show(ws));
  await putMe(u, { upiId: `v${RUN}@bank` });
  const nul = await putMe(u, { upiId: null });
  check("ID-6 PUT /api/me upiId null clears it -> 200 upiId null", nul.status === 200 && nul.json?.upiId === null, show(nul));

  await putMe(u, { upiId: `v${RUN}@bank` });
  const empty = await putMe(u, { upiId: "" });
  check("PUT /api/me upiId '' clears it -> 200 (regression)", empty.status === 200 && empty.json?.upiId === null, show(empty));
  const trimmed = await putMe(u, { name: `  Trim ${RUN}  `, upiId: `  t${RUN}@bank  ` });
  check("PUT /api/me trims name and upiId -> 200 (regression)",
    trimmed.status === 200 && trimmed.json?.name === `Trim ${RUN}` && trimmed.json?.upiId === `t${RUN}@bank`, show(trimmed));
  const nothing = await putMe(u, {});
  check("PUT /api/me {} -> 400 Nothing to update (regression)", is400(nothing, "Nothing to update"), show(nothing));
  const blank = await putMe(u, { name: "   " });
  check("PUT /api/me blank name -> 400 (regression)", is400(blank), show(blank));
  const badUpi = await putMe(u, { upiId: "not-a-upi" });
  check("PUT /api/me bad UPI format -> 400 without echoing it (regression)",
    is400(badUpi) && !badUpi.text.includes("not-a-upi"), show(badUpi));
}

async function userFind() {
  const caller = await makeUser("id-finder");
  const target = await makeUser("id-target", { name: `Target ${RUN}` });
  const offset = logSize();

  const hit = await find(caller, target.email);
  check("users/find known email -> 200 with id and name (regression)",
    hit.status === 200 && hit.json?.id === target.id && hit.json?.name === `Target ${RUN}`, show(hit));
  check("ID-8 users/find response omits the email field", hit.status === 200 && !("email" in (hit.json ?? {})),
    `keys=${Object.keys(hit.json ?? {}).join(",")}`);
  const mixed = await find(caller, `  ${target.email.toUpperCase()}  `);
  check("users/find mixed-case padded email -> 200 same id (regression)",
    mixed.status === 200 && mixed.json?.id === target.id, show(mixed));

  const self = await find(caller, caller.email);
  check("ID-8 users/find self -> 400", is400(self), show(self));
  const noAt = await find(caller, `noat-${RUN}.splitkaro.test`);
  check("ID-8 users/find email without @ -> 400", is400(noAt), show(noAt));
  const overlong = await find(caller, `${"a".repeat(250)}-${RUN}@splitkaro.test`);
  check("ID-8 users/find email over 254 chars -> 400", is400(overlong), show(overlong));
  const missing = await call("/api/users/find", { bearer: caller.token });
  check("users/find without email -> 400 (regression)", is400(missing), show(missing));
  const unknownEmail = `nobody-canary-${RUN}@splitkaro.test`;
  const unknown = await find(caller, unknownEmail);
  check("users/find unknown email -> 404 (regression)", unknown.status === 404 && cleanError(unknown), show(unknown));
  const unauth = await find(null, target.email);
  check("users/find unauthenticated -> 401 (regression)", unauth.status === 401, show(unauth));

  const limited = await makeUser("id-limited");
  const statuses = [];
  for (let i = 0; i < 20; i++) statuses.push((await find(limited, `probe-${i}-${RUN}@splitkaro.test`)).status);
  check("users/find first 20 lookups in a minute are not throttled (regression)",
    statuses.every((s) => s === 404), statuses.join(","));
  const over = await find(limited, `probe-20-${RUN}@splitkaro.test`);
  check("ID-8 users/find 21st lookup in a minute -> 429", over.status === 429 && cleanError(over), show(over));
  const other = await find(caller, target.email);
  check("users/find limit is per user: another user still gets 200 (regression)", other.status === 200, show(other));

  const log = logSince(offset);
  if (log !== null) {
    check("server log does not contain looked-up emails", !log.includes(`nobody-canary-${RUN}`) && !log.includes(`probe-20-${RUN}`));
  }
}

export default async function run() {
  await profileFanOut();
  await profileValidation();
  await userFind();
}
