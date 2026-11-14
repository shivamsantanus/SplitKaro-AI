// Account deletion (Phase 11): it can only ever affect the caller, and its answers carry nothing
// about other people beyond the caller's own group names.
import fs from "node:fs";
import { addMembers, call, check, createGroup, makeUser, q, redis, RUN, sql, webCookie } from "./lib.mjs";

const SERVER_LOG = process.env.E2E_SERVER_LOG;
const show = (r) => `${r.status} ${r.text.slice(0, 160).replace(/\s+/g, " ")}`;
const row = (id) => sql(`select name, email, coalesce("upiId",'') from "User" where id=${q(id)}`);

function logSize() {
  try { return fs.statSync(SERVER_LOG).size; } catch { return null; }
}

function logSince(offset) {
  try {
    const fd = fs.openSync(SERVER_LOG, "r");
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(Math.max(0, size - offset));
    fs.readSync(fd, buf, 0, buf.length, offset);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch {
    return null;
  }
}

export default async function run() {
  const logOffset = SERVER_LOG ? logSize() : null;
  const victimUpi = `victim${RUN}@okbank`;
  const A = await makeUser("acct-a", { upiId: `acct${RUN}@okbank` });
  const B = await makeUser("acct-victim", { name: `Victim ${RUN}`, upiId: victimUpi });
  const bBefore = row(B.id);

  const g = await createGroup(B, `sec-acct-${RUN}`);
  await addMembers(B, g, [A]);
  await call("/api/expenses", { method: "POST", bearer: B.token, body: { groupId: g, amount: 30, description: `sec-acct-${RUN}`, paidById: B.id, splits: [{ userId: A.id, amount: 30 }] } });

  const refused = await call("/api/me", { method: "DELETE", bearer: A.token, body: { confirm: true, userId: B.id } });
  const keys = Object.keys(refused.json ?? {}).sort().join(",");
  const groupKeys = (refused.json?.groups ?? []).map((group) => Object.keys(group).sort().join(",")).join(";");
  check("409 body has only message, code, groups, hasIndividualBalances", refused.status === 409 && keys === "code,groups,hasIndividualBalances,message", `${keys} ${show(refused)}`);
  check("...each group only id, isMember, name", groupKeys === "id,isMember,name", groupKeys);
  check("...and nothing about the other member (name, email, UPI ID)", ![B.email, victimUpi, `Victim ${RUN}`, B.id].some((s) => refused.text.includes(s)));

  // GET /api/me/deletion has no id parameter: query strings never pick the account, only the session does.
  const C = await makeUser("acct-bystander");
  const probe = await call(`/api/me/deletion?userId=${B.id}&id=${B.id}&email=${encodeURIComponent(B.email)}`, { bearer: C.token });
  check("deletion check with another user's id/email in the query answers for the caller only", probe.status === 200 &&
    JSON.stringify(probe.json) === JSON.stringify({ allowed: true, groups: [], hasIndividualBalances: false }), show(probe));
  const own = await call("/api/me/deletion", { bearer: A.token });
  check("...the caller's own answer has only allowed, groups, hasIndividualBalances; groups only id, isMember, name",
    own.status === 200 && own.json?.allowed === false && Object.keys(own.json).sort().join(",") === "allowed,groups,hasIndividualBalances" &&
    own.json.groups.map((group) => Object.keys(group).sort().join(",")).join(";") === "id,isMember,name", show(own));
  check("...and nothing about the other member (name, email, UPI ID, id)", ![B.email, victimUpi, `Victim ${RUN}`, B.id].some((s) => own.text.includes(s)));
  const writes = await Promise.all(["POST", "PUT", "PATCH", "DELETE"].map((method) => call("/api/me/deletion", { method, bearer: A.token, body: { confirm: true } })));
  check("...other methods on it -> 405, and the account is untouched", writes.every((w) => w.status === 405) &&
    row(A.id).startsWith(`${A.email.split("@")[0]}|${A.email}|`), writes.map((w) => w.status).join(","));

  await call("/api/settlements", { method: "POST", bearer: A.token, body: { groupId: g, amount: 30, payerId: A.id, receiverId: B.id } });
  // Ids or emails in the body never pick the account: only the session does.
  const res = await call("/api/me", { method: "DELETE", bearer: A.token, body: { confirm: true, userId: B.id, id: B.id, email: B.email } });
  check("delete with another user's id/email in the body deletes only the caller", res.status === 200 &&
    row(A.id).startsWith(`Deleted user|deleted-${A.id}@deleted.invalid|`) && row(B.id) === bBefore, `${show(res)} ${row(B.id)}`);
  check("...200 body is only { message }", JSON.stringify(res.json) === JSON.stringify({ message: "Account deleted" }), res.text);
  check("...the other user is still signed in and a member", (await call("/api/me", { bearer: B.token })).status === 200 &&
    (await call(`/api/groups/${g}`, { bearer: B.token })).status === 200);
  check("...and the other user's sessions are untouched", Number(sql(`select count(*) from "MobileSession" where "userId"=${q(B.id)}`)) >= 1);

  check("deleted account's old bearer can't read its old group -> 401", (await call(`/api/groups/${g}`, { bearer: A.token })).status === 401);
  const cookie = await webCookie({ ...A, name: "acct" });
  const r = await redis();
  const token = `sec-acct-${RUN}`;
  const phone = `919${String(Date.now()).slice(-9)}`;
  await r.set(`wa:link:${token}`, JSON.stringify({ phone }), { EX: 600 });
  const link = await call("/api/whatsapp/link", { method: "POST", cookie, body: { token } });
  check("deleted account's old cookie can't link WhatsApp -> 401", link.status === 401 &&
    sql(`select coalesce("whatsappPhone",'') from "User" where id=${q(A.id)}`) === "", show(link));
  check("deleted account's old cookie can't create a group (404, nothing written)",
    (await call("/api/groups", { method: "POST", cookie, body: { name: `sec-acct-ghost-${RUN}` } })).status === 404 &&
    Number(sql(`select count(*) from "Group" where name=${q(`sec-acct-ghost-${RUN}`)}`)) === 0);

  if (logOffset === null) {
    check("server log readable (set E2E_SERVER_LOG)", false, String(SERVER_LOG));
  } else {
    const log = logSince(logOffset) ?? "";
    check("server log has no email or UPI ID from the deletions", ![A.email, B.email, victimUpi, `acct${RUN}@okbank`].some((s) => log.includes(s)));
  }
}
