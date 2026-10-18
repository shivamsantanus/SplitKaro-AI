import { BASE, RUN, addMembers, call, check, createGroup, makeUser, redis } from "./lib.mjs";

const NOT_MEMBER = "You are not a member of this group";
const ids = (list) => (Array.isArray(list) ? list : list?.groups ?? []).map((x) => x.id);
const memberIds = (detail) => (detail?.members ?? []).map((m) => m.userId ?? m.user?.id);
const leaks = (text, ...needles) => needles.filter((n) => text.includes(n));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function openStream(user) {
  const ctrl = new AbortController();
  const res = await fetch(BASE + "/api/events", {
    headers: { Authorization: `Bearer ${user.token}`, "X-Forwarded-For": `e2e-sec-${RUN}` },
    signal: ctrl.signal,
  });
  const frames = [];
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const pump = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += decoder.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const raw = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(raw)?.[1];
          let data = null;
          try { data = JSON.parse(/^data: (.*)$/m.exec(raw)?.[1] ?? "null"); } catch {}
          frames.push({ event, data });
        }
      }
    } catch {}
  })();
  const waitFor = async (pred, ms) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (frames.some(pred)) return true;
      await pause(50);
    }
    return frames.some(pred);
  };
  const close = async () => {
    ctrl.abort();
    await reader.cancel().catch(() => {});
    await pump;
  };
  return { status: res.status, frames, waitFor, close };
}

const expenseIn = (gid) => (f) => f.event === "update" && f.data?.groupId === gid && f.data?.type === "EXPENSE_ADDED";

export default async function run() {
  const r = await redis();
  const admin = await makeUser("c-admin", { upiId: `admin-${RUN}@okcanary` });
  const removed = await makeUser("c-removed", { upiId: `removed-${RUN}@okcanary` });
  const keeper = await makeUser("c-keeper", { upiId: `keeper-${RUN}@okcanary` });
  const leaver = await makeUser("c-leaver", { upiId: `leaver-${RUN}@okcanary` });
  const stayer = await makeUser("c-stayer", { upiId: `stayer-${RUN}@okcanary` });
  const exMember = await makeUser("c-exmember");
  const stranger = await makeUser("c-stranger");

  const gRemove = await createGroup(admin, `sec-cache-remove-${RUN}`);
  const gLeave = await createGroup(admin, `sec-cache-leave-${RUN}`);
  const gDelete = await createGroup(admin, `sec-cache-delete-${RUN}`);
  check("setup: add members to remove-group", (await addMembers(admin, gRemove, [removed, keeper])).status === 201);
  check("setup: add members to leave-group", (await addMembers(admin, gLeave, [leaver, stayer])).status === 201);
  check("setup: add member to delete-group", (await addMembers(admin, gDelete, [exMember])).status === 201);

  const streams = {};
  try {
    for (const [k, u] of Object.entries({ removed, keeper, leaver, stayer })) {
      streams[k] = await openStream(u);
      await streams[k].waitFor((f) => f.event === "connected", 5000);
    }
    check("events stream opens for a member", streams.removed.status === 200 && streams.removed.frames.some((f) => f.event === "connected"),
      `status ${streams.removed.status}`);

    // Removal: prime every cache the removed member and a remaining member read.
    let res = await call(`/api/groups/${gRemove}`, { bearer: removed.token });
    check("member reads group detail (200, lists keeper)", res.status === 200 && memberIds(res.json).includes(keeper.id), `status ${res.status}`);
    res = await call("/api/groups", { bearer: removed.token });
    check("member's group list includes the group", res.status === 200 && ids(res.json).includes(gRemove), `status ${res.status}`);
    res = await call("/api/friends", { bearer: removed.token });
    check("member's friends include co-members", res.status === 200 && ids(res.json).includes(keeper.id), `status ${res.status}`);
    res = await call(`/api/groups/${gRemove}`, { bearer: keeper.token });
    check("remaining member sees the soon-removed member", res.status === 200 && memberIds(res.json).includes(removed.id), `status ${res.status}`);

    res = await call(`/api/groups/${gRemove}/members/${removed.id}`, { method: "DELETE", bearer: admin.token });
    check("admin removes a settled member (200)", res.status === 200, `status ${res.status} ${res.text.slice(0, 120)}`);

    const removedKey = await r.exists(`group:${gRemove}:${removed.id}`);
    check("removal clears the removed member's group detail cache key", removedKey === 0, `exists=${removedKey}`);
    res = await call(`/api/groups/${gRemove}`, { bearer: removed.token });
    check("removed member's next detail GET is 403 despite primed cache",
      res.status === 403 && res.json?.message === NOT_MEMBER,
      `status ${res.status}${res.json?.members ? `, leaked ${res.json.members.length} members` : ""}`);
    check("removed member's detail response carries no member PII",
      !leaks(res.text, `keeper-${RUN}@okcanary`, keeper.email).length, leaks(res.text, `keeper-${RUN}@okcanary`, keeper.email).join(", "));
    res = await call("/api/groups", { bearer: removed.token });
    check("removed member's group list no longer has the group", res.status === 200 && !ids(res.json).includes(gRemove), `status ${res.status}`);
    res = await call("/api/friends", { bearer: removed.token });
    check("removed member's friends drop people only shared via that group",
      res.status === 200 && !ids(res.json).includes(keeper.id) && !ids(res.json).includes(admin.id), `status ${res.status}`);
    res = await call(`/api/groups/${gRemove}`, { bearer: keeper.token });
    check("remaining member still reads the group after a removal (200)", res.status === 200, `status ${res.status}`);
    check("remaining member no longer sees the removed member", !memberIds(res.json).includes(removed.id), memberIds(res.json).includes(removed.id) ? "removed member still listed" : "");

    // Leave: same priming, then the member leaves on their own.
    res = await call(`/api/groups/${gLeave}`, { bearer: leaver.token });
    check("leaver reads group detail (200)", res.status === 200, `status ${res.status}`);
    await call("/api/groups", { bearer: leaver.token });
    await call("/api/friends", { bearer: leaver.token });
    res = await call(`/api/groups/${gLeave}`, { bearer: stayer.token });
    check("remaining member sees the soon-leaving member", res.status === 200 && memberIds(res.json).includes(leaver.id), `status ${res.status}`);

    res = await call(`/api/groups/${gLeave}/leave`, { method: "POST", bearer: leaver.token });
    check("settled member can leave (200)", res.status === 200, `status ${res.status} ${res.text.slice(0, 120)}`);

    const leaverKey = await r.exists(`group:${gLeave}:${leaver.id}`);
    check("leave clears the leaver's group detail cache key", leaverKey === 0, `exists=${leaverKey}`);
    res = await call(`/api/groups/${gLeave}`, { bearer: leaver.token });
    check("leaver's next detail GET is 403 despite primed cache",
      res.status === 403 && res.json?.message === NOT_MEMBER,
      `status ${res.status}${res.json?.members ? `, leaked ${res.json.members.length} members` : ""}`);
    check("leaver's detail response carries no member PII",
      !leaks(res.text, `stayer-${RUN}@okcanary`, stayer.email).length, leaks(res.text, `stayer-${RUN}@okcanary`, stayer.email).join(", "));
    res = await call("/api/groups", { bearer: leaver.token });
    check("leaver's group list no longer has the group", res.status === 200 && !ids(res.json).includes(gLeave), `status ${res.status}`);
    res = await call("/api/friends", { bearer: leaver.token });
    check("leaver's friends drop people only shared via that group",
      res.status === 200 && !ids(res.json).includes(stayer.id) && !ids(res.json).includes(admin.id),
      `status ${res.status}, ${ids(res.json).length} friends`);
    res = await call(`/api/groups/${gLeave}`, { bearer: stayer.token });
    check("remaining member still reads the group after a leave (200)", res.status === 200, `status ${res.status}`);
    check("remaining member no longer sees the leaver", !memberIds(res.json).includes(leaver.id), memberIds(res.json).includes(leaver.id) ? "leaver still listed" : "");

    // Realtime: the departed streams must stop getting group events; current members still get them.
    await pause(300);
    res = await call("/api/expenses", { method: "POST", bearer: admin.token, body: { amount: 90, description: `sec cache ${RUN}`, groupId: gRemove } });
    check("admin adds an expense to the remove-group (201)", res.status === 201, `status ${res.status} ${res.text.slice(0, 120)}`);
    res = await call("/api/expenses", { method: "POST", bearer: admin.token, body: { amount: 90, description: `sec cache ${RUN}`, groupId: gLeave } });
    check("admin adds an expense to the leave-group (201)", res.status === 201, `status ${res.status} ${res.text.slice(0, 120)}`);
    check("current member's stream gets the group event (remove-group)", await streams.keeper.waitFor(expenseIn(gRemove), 3000));
    check("current member's stream gets the group event (leave-group)", await streams.stayer.waitFor(expenseIn(gLeave), 3000));
    await pause(1000);
    check("removed member's open stream gets no further group events", !streams.removed.frames.some(expenseIn(gRemove)),
      streams.removed.frames.some(expenseIn(gRemove)) ? "EXPENSE_ADDED delivered" : "");
    check("leaver's open stream gets no further group events", !streams.leaver.frames.some(expenseIn(gLeave)),
      streams.leaver.frames.some(expenseIn(gLeave)) ? "EXPENSE_ADDED delivered" : "");
  } finally {
    await Promise.all(Object.values(streams).map((s) => s.close()));
  }

  // Re-adding must not be blocked by anything the departure left behind.
  let res = await addMembers(admin, gRemove, [removed]);
  check("admin re-adds the removed member (201)", res.status === 201, `status ${res.status}`);
  res = await call(`/api/groups/${gRemove}`, { bearer: removed.token });
  check("re-added member reads the group again (200, listed)", res.status === 200 && memberIds(res.json).includes(removed.id), `status ${res.status}`);

  res = await call(`/api/groups/${gLeave}`, { bearer: stranger.token });
  check("never-member detail GET is 403", res.status === 403 && res.json?.message === NOT_MEMBER, `status ${res.status}`);
  check("a 403 detail GET writes no cache key", (await r.exists(`group:${gLeave}:${stranger.id}`)) === 0);

  // Delete: a former member with a primed cache.
  res = await call(`/api/groups/${gDelete}`, { bearer: exMember.token });
  check("member reads the soon-deleted group (200)", res.status === 200, `status ${res.status}`);
  res = await call("/api/groups", { bearer: exMember.token });
  check("member's group list includes the soon-deleted group", ids(res.json).includes(gDelete), `status ${res.status}`);
  res = await call(`/api/groups/${gDelete}`, { method: "DELETE", bearer: admin.token });
  check("admin deletes the group (200)", res.status === 200, `status ${res.status} ${res.text.slice(0, 120)}`);
  res = await call(`/api/groups/${gDelete}`, { bearer: exMember.token });
  check("former member's next GET of a deleted group is 403", res.status === 403 && res.json?.message === NOT_MEMBER, `status ${res.status}`);
  res = await call("/api/groups", { bearer: exMember.token });
  check("former member's group list drops the deleted group", res.status === 200 && !ids(res.json).includes(gDelete), `status ${res.status}`);
  res = await call(`/api/groups/${gDelete}`, { bearer: admin.token });
  check("deleting admin's next GET of the deleted group is 403", res.status === 403 && res.json?.message === NOT_MEMBER, `status ${res.status}`);
}
