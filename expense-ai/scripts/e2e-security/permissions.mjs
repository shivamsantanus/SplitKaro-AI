import { RUN, addMembers, call, check, createGroup, makeUser, q, sql } from "./lib.mjs";

const role = (gid, uid) => sql(`select role from "GroupMember" where "groupId" = ${q(gid)} and "userId" = ${q(uid)}`);
const setRole = (gid, uid, r) =>
  sql(`update "GroupMember" set role = ${q(r)} where "groupId" = ${q(gid)} and "userId" = ${q(uid)}`);
const show = (res) => `${res.status} ${res.text.slice(0, 120)}`;
const patchRole = (actor, gid, uid, r) =>
  call(`/api/groups/${gid}/members/${uid}`, { method: "PATCH", bearer: actor.token, body: { role: r } });
const leave = (actor, gid) => call(`/api/groups/${gid}/leave`, { method: "POST", bearer: actor.token });
const archive = (actor, gid, isArchived) =>
  call(`/api/groups/${gid}`, { method: "PUT", bearer: actor.token, body: { isArchived } });

async function addGuest(admin, gid, name = "Guest") {
  const res = await call(`/api/groups/${gid}/members/placeholder`, { method: "POST", bearer: admin.token, body: { name } });
  return { res, id: res.json?.members?.[0]?.userId };
}

export default async function run() {
  const [admin, member, other, outsider, extra] = await Promise.all(
    ["perm-admin", "perm-member", "perm-other", "perm-outsider", "perm-extra"].map((t) => makeUser(t))
  );

  // Q9-1: guests cannot be promoted
  const g1 = await createGroup(admin, `sec-perm-promote-${RUN}`);
  await addMembers(admin, g1, [member]);
  const guest1 = await addGuest(admin, g1, "Zed");
  check("placeholder add returns 201 with members[0].userId and isPlaceholder",
    guest1.res.status === 201 && !!guest1.id && guest1.res.json.members[0].user?.isPlaceholder === true, show(guest1.res));

  const promoteGuest = await patchRole(admin, g1, guest1.id, "ADMIN");
  check("admin promoting a guest to ADMIN -> 400 { message }",
    promoteGuest.status === 400 && typeof promoteGuest.json?.message === "string" && !("error" in (promoteGuest.json ?? {})),
    show(promoteGuest));
  check("guest role stays MEMBER after promote attempt", role(g1, guest1.id) === "MEMBER", `role=${role(g1, guest1.id)}`);
  setRole(g1, guest1.id, "MEMBER");

  const memberPatch = await patchRole(member, g1, guest1.id, "ADMIN");
  check("non-admin changing a role -> 403", memberPatch.status === 403, show(memberPatch));

  const promoteReal = await patchRole(admin, g1, member.id, "ADMIN");
  check("admin can still promote a real member -> 200 ADMIN",
    promoteReal.status === 200 && role(g1, member.id) === "ADMIN", show(promoteReal));
  const demoteReal = await patchRole(admin, g1, member.id, "MEMBER");
  check("admin can still demote a real admin when another real admin exists -> 200 MEMBER",
    demoteReal.status === 200 && role(g1, member.id) === "MEMBER", show(demoteReal));
  const selfDemoteNoGuest = await patchRole(admin, g1, admin.id, "MEMBER");
  check("sole admin (no guest admins) cannot demote themselves -> 400",
    selfDemoteNoGuest.status === 400 && role(g1, admin.id) === "ADMIN", show(selfDemoteNoGuest));

  // Q9-1: a guest that is already ADMIN (legacy data) must not count as an admin
  const g2 = await createGroup(admin, `sec-perm-legacy-${RUN}`);
  await addMembers(admin, g2, [member]);
  const guest2 = await addGuest(admin, g2, "Legacy");
  setRole(g2, guest2.id, "ADMIN");

  const reAdmin = await patchRole(admin, g2, guest2.id, "ADMIN");
  check("re-promoting a legacy guest admin -> 400 (not the 200 no-op)", reAdmin.status === 400, show(reAdmin));

  const selfDemote = await patchRole(admin, g2, admin.id, "MEMBER");
  check("only real admin cannot demote themselves when a guest is ADMIN -> 400",
    selfDemote.status === 400 && typeof selfDemote.json?.message === "string", show(selfDemote));
  check("only real admin is still ADMIN after self-demote attempt", role(g2, admin.id) === "ADMIN", `role=${role(g2, admin.id)}`);
  setRole(g2, admin.id, "ADMIN");

  const leaveG2 = await leave(admin, g2);
  check("only real admin cannot leave when a guest is ADMIN -> 400 'Promote another member...'",
    leaveG2.status === 400 && leaveG2.json?.message === "Promote another member to admin before leaving the group.",
    show(leaveG2));
  if (!role(g2, admin.id)) sql(`insert into "GroupMember" (id, "groupId", "userId", role) values (gen_random_uuid()::text, ${q(g2)}, ${q(admin.id)}, 'ADMIN')`);

  const demoteGuest = await patchRole(admin, g2, guest2.id, "MEMBER");
  check("sole real admin can demote a legacy guest admin -> 200 MEMBER",
    demoteGuest.status === 200 && role(g2, guest2.id) === "MEMBER", show(demoteGuest));
  setRole(g2, guest2.id, "ADMIN");
  const removeGuest = await call(`/api/groups/${g2}/members/${guest2.id}`, { method: "DELETE", bearer: admin.token });
  check("sole real admin can remove a legacy guest admin -> 200",
    removeGuest.status === 200 && !role(g2, guest2.id), show(removeGuest));

  // Q9-1: guests do not count as members for the last-member rule
  const g3 = await createGroup(admin, `sec-perm-guests-only-${RUN}`);
  const guest3 = await addGuest(admin, g3, "Solo");
  setRole(g3, guest3.id, "ADMIN");
  const leaveG3 = await leave(admin, g3);
  check("sole real member among guests (guest ADMIN) cannot leave -> 400 'You are the last member...'",
    leaveG3.status === 400 && leaveG3.json?.message === "You are the last member. Delete the group instead of leaving it.",
    show(leaveG3));
  check("sole real member is still in the group", role(g3, admin.id) === "ADMIN", `role=${role(g3, admin.id)}`);

  const g4 = await createGroup(admin, `sec-perm-guests-member-${RUN}`);
  await addGuest(admin, g4, "Other");
  const leaveG4 = await leave(admin, g4);
  check("sole real admin among MEMBER guests gets 'You are the last member...' -> 400",
    leaveG4.status === 400 && leaveG4.json?.message === "You are the last member. Delete the group instead of leaving it.",
    show(leaveG4));

  const g5 = await createGroup(admin, `sec-perm-leave-ok-${RUN}`);
  await addMembers(admin, g5, [member, other]);
  const memberLeave = await leave(other, g5);
  check("a real MEMBER can still leave -> 200", memberLeave.status === 200 && !role(g5, other.id), show(memberLeave));
  const soleAdminLeave = await leave(admin, g5);
  check("sole real admin with a real member cannot leave -> 400 'Promote another member...'",
    soleAdminLeave.status === 400 && soleAdminLeave.json?.message === "Promote another member to admin before leaving the group.",
    show(soleAdminLeave));
  await patchRole(admin, g5, member.id, "ADMIN");
  const adminLeave = await leave(admin, g5);
  check("an admin can leave once another real member is admin -> 200", adminLeave.status === 200 && !role(g5, admin.id), show(adminLeave));

  // Q9-2: no adds to an archived group
  const g6 = await createGroup(admin, `sec-perm-archived-${RUN}`);
  await addMembers(admin, g6, [member]);
  const arch = await archive(admin, g6, true);
  check("admin can archive a group -> 200", arch.status === 200 && arch.json?.isArchived === true, show(arch));

  const memberAdd = await addMembers(member, g6, [other]);
  check("member adding by email to an archived group -> 400 'Cannot add members to an archived group'",
    memberAdd.status === 400 && memberAdd.json?.message === "Cannot add members to an archived group", show(memberAdd));
  check("user is not added to the archived group", !role(g6, other.id), `role=${role(g6, other.id)}`);

  const adminAdd = await call(`/api/groups/${g6}/members`, { method: "POST", bearer: admin.token, body: { email: extra.email } });
  check("admin adding by email to an archived group -> 400 'Cannot add members to an archived group'",
    adminAdd.status === 400 && adminAdd.json?.message === "Cannot add members to an archived group", show(adminAdd));
  check("user is not added to the archived group by the admin", !role(g6, extra.id), `role=${role(g6, extra.id)}`);

  const unknownAdd = await call(`/api/groups/${g6}/members`, {
    method: "POST", bearer: member.token, body: { email: `nobody-${RUN}@splitkaro.test` },
  });
  check("archived check precedes email resolution (unregistered email -> 400 archived, not 404)",
    unknownAdd.status === 400 && unknownAdd.json?.message === "Cannot add members to an archived group", show(unknownAdd));

  const guestArchived = await addGuest(admin, g6, "Late");
  check("guest add to an archived group -> 400 'Cannot add members to an archived group'",
    guestArchived.res.status === 400 && guestArchived.res.json?.message === "Cannot add members to an archived group",
    show(guestArchived.res));

  const outsiderAdd = await addMembers(outsider, g6, [outsider]);
  check("non-member adding to an archived group -> 404 'Group not found' (same as a missing group)",
    outsiderAdd.status === 404 && outsiderAdd.json?.message === "Group not found", show(outsiderAdd));
  const soloAdd = await addMembers(member, "solo-transactions", [outsider]);
  check("add to solo-transactions -> 403", soloAdd.status === 403, show(soloAdd));
  const noAuth = await call(`/api/groups/${g6}/members`, { method: "POST", rawBody: "{not json" });
  check("unauthenticated add with a malformed body -> 401", noAuth.status === 401, show(noAuth));

  const unarch = await archive(admin, g6, false);
  check("admin can unarchive -> 200", unarch.status === 200 && unarch.json?.isArchived === false, show(unarch));
  const freshUser = await makeUser("perm-fresh");
  const memberAddOpen = await addMembers(member, g6, [freshUser]);
  check("any member can add by email to an unarchived group -> 201",
    memberAddOpen.status === 201 && role(g6, freshUser.id) === "MEMBER", show(memberAddOpen));
  const adminAddOpen = await addMembers(admin, g6, [outsider]);
  check("admin can add by email to an unarchived group -> 201",
    adminAddOpen.status === 201 && role(g6, outsider.id) === "MEMBER", show(adminAddOpen));

  // Solo payments: only whoever added one may edit it (Q33); here that is the payer.
  const [sa, sb, sc] = await Promise.all(["perm-solo-a", "perm-solo-b", "perm-solo-c"].map((t) => makeUser(t)));
  const soloBody = (description, splits) => ({ groupId: null, amount: 900, description, paidById: sa.id, splits });
  const trio = [sa, sb, sc].map((u) => ({ userId: u.id, amount: 300 }));
  const soloExp = await call("/api/expenses", { method: "POST", bearer: sa.token, body: soloBody(`sec perm solo ${RUN}`, trio) });
  check("payer creates a 900 solo payment split three ways -> 201", soloExp.status === 201 && !!soloExp.json?.id, show(soloExp));
  const soloId = soloExp.json?.id;
  const soloSplits = () =>
    sql(`select string_agg("userId" || ':' || amount, ',' order by "userId") from "ExpenseSplit" where "expenseId" = ${q(soloId)}`);
  const soloRow = () => sql(`select amount || '|' || description from "Expense" where id = ${q(soloId)}`);
  const splitsBefore = soloSplits();
  const rowBefore = soloRow();
  const putSolo = (actor, body) => call(`/api/expenses/${soloId}`, { method: "PUT", bearer: actor.token, body });
  const notYours = (r) =>
    r.status === 403 && r.json?.code === "EXPENSE_NOT_YOURS" && r.json?.message === "Only the person who added this expense can change it";

  const bShrink = await putSolo(sb, { amount: 300, description: "mine only", paidById: sa.id, splits: [{ userId: sb.id, amount: 300 }] });
  check("non-payer PUT with only their own split -> 403 EXPENSE_NOT_YOURS", notYours(bShrink), show(bShrink));
  const bTakeAll = await putSolo(sb, soloBody("all mine", [{ userId: sb.id, amount: 900 }]));
  check("non-payer PUT taking the whole amount -> 403 EXPENSE_NOT_YOURS", notYours(bTakeAll), show(bTakeAll));
  const bRename = await putSolo(sb, soloBody("renamed by b", trio));
  check("non-payer description-only PUT -> 403 EXPENSE_NOT_YOURS", notYours(bRename), show(bRename));
  const bMalformed = await call(`/api/expenses/${soloId}`, { method: "PUT", bearer: sb.token, rawBody: "{" });
  check("non-payer PUT is refused before body validation -> 403 EXPENSE_NOT_YOURS", notYours(bMalformed), show(bMalformed));
  check("payer's three splits are unchanged after non-payer edits", soloSplits() === splitsBefore && splitsBefore.split(",").length === 3,
    `${soloSplits()} vs ${splitsBefore}`);
  check("solo payment amount and description unchanged after non-payer edits", soloRow() === rowBefore, `${soloRow()} vs ${rowBefore}`);

  const aRename = await putSolo(sa, soloBody(`sec perm solo edited ${RUN}`, trio));
  check("payer can still edit the solo payment -> 200", aRename.status === 200, show(aRename));
  check("payer's edit keeps all three splits", soloSplits() === splitsBefore, soloSplits());

  const inLedger = async (u) => (await call("/api/groups/solo-transactions", { bearer: u.token })).json?.expenses?.some((e) => e.id === soloId);
  check("third participant sees the payment before being removed", (await inLedger(sc)) === true);
  const aDropC = await putSolo(sa, soloBody(`sec perm solo edited ${RUN}`, [sa, sb].map((u) => ({ userId: u.id, amount: 450 }))));
  check("payer can drop a participant -> 200", aDropC.status === 200, show(aDropC));
  check("removed participant's cached ledger no longer shows the payment", (await inLedger(sc)) === false);

  // A guest cannot sign in; here the guest's owner adds what the guest paid, so the owner edits it.
  const [go, gr] = await Promise.all(["perm-guest-owner", "perm-guest-real"].map((t) => makeUser(t)));
  const guestRes = await call("/api/solo/guests", { method: "POST", bearer: go.token, body: { name: `Perm guest ${RUN}` } });
  const guestId = guestRes.json?.guest?.id;
  check("owner creates a solo guest -> 201", guestRes.status === 201 && !!guestId, show(guestRes));
  const guestBody = (description, splits) => ({ groupId: null, amount: splits.reduce((t, x) => t + x.amount, 0), description, paidById: guestId, splits });
  const duoSplits = [{ userId: go.id, amount: 300 }, { userId: guestId, amount: 300 }];
  const trioSplits = [...duoSplits, { userId: gr.id, amount: 300 }];
  const duo = await call("/api/expenses", { method: "POST", bearer: go.token, body: guestBody(`guest duo ${RUN}`, duoSplits) });
  const guestTrio = await call("/api/expenses", { method: "POST", bearer: go.token, body: guestBody(`guest trio ${RUN}`, trioSplits) });
  check("owner records guest-paid payments -> 201", duo.status === 201 && guestTrio.status === 201, `${show(duo)} / ${show(guestTrio)}`);
  const splitsOf = (id) =>
    sql(`select string_agg("userId" || ':' || amount, ',' order by "userId") from "ExpenseSplit" where "expenseId" = ${q(id)}`);
  const putGuest = (actor, id, body) => call(`/api/expenses/${id}`, { method: "PUT", bearer: actor.token, body });

  const ownerDuo = await putGuest(go, duo.json?.id, guestBody(`guest duo edited ${RUN}`, [{ userId: go.id, amount: 200 }, { userId: guestId, amount: 400 }]));
  check("guest's owner can edit a payment the guest paid -> 200", ownerDuo.status === 200 && ownerDuo.json?.paidById === guestId, show(ownerDuo));
  const trioBefore = splitsOf(guestTrio.json?.id);
  const realPut = await putGuest(gr, guestTrio.json?.id, guestBody(`guest trio by real ${RUN}`, trioSplits));
  check("a real participant cannot edit a guest-paid payment the owner added -> 403 EXPENSE_NOT_YOURS", notYours(realPut), show(realPut));
  check("guest-paid payment's splits unchanged after the real participant's attempt", splitsOf(guestTrio.json?.id) === trioBefore, splitsOf(guestTrio.json?.id));
  const ownerTrio = await putGuest(go, guestTrio.json?.id, guestBody(`guest trio edited ${RUN}`, trioSplits));
  check("guest's owner edit keeps all three splits -> 200", ownerTrio.status === 200 && splitsOf(guestTrio.json?.id) === trioBefore, `${show(ownerTrio)} ${splitsOf(guestTrio.json?.id)}`);
  const strangerPut = await putGuest(outsider, guestTrio.json?.id, guestBody(`guest trio by outsider ${RUN}`, trioSplits));
  check("a non-participant cannot edit a guest-paid payment -> 403 Forbidden", strangerPut.status === 403 && strangerPut.json?.message === "Forbidden", show(strangerPut));
}
