// Phase 6 "feed" area: GET /api/groups/:id/summary and /feed (Q20). Both read the same cached
// detail as GET /api/groups/:id, so the checks compare them against the detail and against the
// web page's own Insights arithmetic (src/app/(dashboard)/groups/[groupId]/page.tsx).
import { RUN, addMembers, call, check, createGroup, makeUser } from "../e2e-security/lib.mjs";

const post = (u, path, body) => call(path, { method: "POST", bearer: u.token, body });
const get = (u, path) => call(path, { bearer: u.token });
const NOT_MEMBER = "You are not a member of this group";
const CATEGORIES = ["FOOD", "TRAVEL", "SHOPPING", "OTHER", "BILLS"];

// Exactly what the web page computes from the full detail.
function webInsights(detail, viewerId) {
  const expenses = detail.expenses || [];
  const settlements = detail.settlements || [];
  const totals = expenses.reduce((acc, e) => {
    const category = e.category || "OTHER";
    acc[category] ??= { total: 0, count: 0 };
    acc[category].total += e.amount;
    acc[category].count += 1;
    return acc;
  }, {});
  return {
    expenseCount: expenses.length,
    settlementCount: settlements.length,
    total: expenses.reduce((sum, e) => sum + e.amount, 0),
    myShare: expenses.reduce((sum, e) => sum + (e.splits.find((s) => s.userId === viewerId)?.amount ?? 0), 0),
    iPaid: expenses.filter((e) => e.paidById === viewerId).reduce((sum, e) => sum + e.amount, 0),
    settledOut: settlements.filter((s) => s.payerId === viewerId).reduce((sum, s) => sum + s.amount, 0),
    categories: Object.entries(totals).map(([category, v]) => ({ category, ...v })).sort((l, r) => r.total - l.total),
  };
}

const sortTime = (item) => new Date(item.kind === "expense" ? item.transactionDate || item.createdAt : item.createdAt).getTime();

// The order the feed promises: the web's merge order, ties broken by id descending.
function expectedOrder(detail) {
  return [
    ...detail.expenses.map((e) => ({ ...e, kind: "expense" })),
    ...detail.settlements.map((s) => ({ ...s, kind: "settlement" })),
  ]
    .sort((a, b) => sortTime(b) - sortTime(a) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    .map((item) => item.id);
}

async function walkFeed(user, groupId, limit) {
  const items = [];
  const pageSizes = [];
  let cursor = null;
  for (let guard = 0; guard < 500; guard++) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (cursor) qs.set("cursor", cursor);
    const res = await get(user, `/api/groups/${groupId}/feed?${qs}`);
    if (res.status !== 200) return { status: res.status, items, pageSizes, text: res.text };
    items.push(...res.json.items);
    pageSizes.push(res.json.items.length);
    cursor = res.json.nextCursor;
    if (!cursor) return { status: 200, items, pageSizes };
  }
  return { status: 0, items, pageSizes, text: "too many pages" };
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const omit = (obj, ...keys) => Object.fromEntries(Object.entries(obj ?? {}).filter(([key]) => !keys.includes(key)));
const stripLists = (detail) => omit(detail, "expenses", "settlements");

export default async function run() {
  const A = await makeUser("feed-a", { name: "Feed Alice" });
  const B = await makeUser("feed-b", { name: "Feed Bob" });
  const C = await makeUser("feed-c", { name: "Feed Cara" });
  const outsider = await makeUser("feed-x", { name: "Feed Outsider" });
  const g = await createGroup(A, `feed-group-${RUN}`);
  await addMembers(A, g, [B, C]);

  // 61 expenses over 9 dates, so many rows share a transactionDate (tie-break on id), plus settlements.
  const dates = ["2026-01-05", "2026-02-11", "2026-03-01", "2026-03-01", "2026-04-20", "2026-05-15", "2026-06-30", "2026-07-07", "2026-08-08"];
  const payers = [A, B, C];
  for (let i = 0; i < 61; i++) {
    const payer = payers[i % 3];
    const body = {
      groupId: g,
      amount: 100 + i * 7.33,
      description: `feed-${RUN}-${i}`,
      category: CATEGORIES[i % CATEGORIES.length],
      transactionDate: dates[i % dates.length],
    };
    // Every fourth one is a custom split that leaves C out.
    if (i % 4 === 0) body.splits = [{ userId: A.id, amount: 50 }, { userId: B.id, amount: Math.round((body.amount - 50) * 100) / 100 }];
    const res = await post(payer, "/api/expenses", body);
    if (res.status !== 201) throw new Error(`expense ${i} failed: ${res.status} ${res.text.slice(0, 200)}`);
  }
  for (const [payer, receiver, amount] of [[B, A, 40], [C, A, 15.5], [A, C, 3.25], [B, C, 12]]) {
    const res = await post(payer, "/api/settlements", { groupId: g, payerId: payer.id, receiverId: receiver.id, amount });
    if (res.status !== 201) throw new Error(`settlement failed: ${res.status} ${res.text.slice(0, 200)}`);
  }

  // Summary: same fields as the detail minus the lists, and the web's Insights numbers exactly.
  for (const viewer of [A, B, C]) {
    const detail = await get(viewer, `/api/groups/${g}`);
    const summary = await get(viewer, `/api/groups/${g}/summary`);
    check(`summary 200 for ${viewer.tag}`, summary.status === 200, summary.text.slice(0, 120));
    check(`summary has no expense or settlement list (${viewer.tag})`, summary.json && !("expenses" in summary.json) && !("settlements" in summary.json));
    check(`summary fields equal the detail's (${viewer.tag})`, sameJson(stripLists(detail.json), omit(summary.json, "stats")));
    const expected = webInsights(detail.json, viewer.id);
    check(`summary stats equal the web's Insights (${viewer.tag})`, sameJson(summary.json.stats, expected),
      `got ${JSON.stringify(summary.json?.stats).slice(0, 200)} want ${JSON.stringify(expected).slice(0, 200)}`);
  }

  // Feed: every page size walks the same full order with no gaps or repeats.
  const detail = (await get(A, `/api/groups/${g}`)).json;
  const order = expectedOrder(detail);
  check("fixture has 65 feed rows", order.length === 65, String(order.length));
  for (const limit of [1, 7, 30, 64, 65, 100]) {
    const walk = await walkFeed(A, g, limit);
    const ids = walk.items.map((item) => item.id);
    check(`limit ${limit}: walk is 200`, walk.status === 200, walk.text);
    check(`limit ${limit}: same rows in the same order as the detail`, sameJson(ids, order));
    check(`limit ${limit}: pages are full except the last`, walk.pageSizes.slice(0, -1).every((n) => n === limit) && walk.pageSizes.at(-1) <= limit && walk.pageSizes.at(-1) > 0,
      walk.pageSizes.join(","));
  }
  const first = await get(A, `/api/groups/${g}/feed`);
  check("default limit is 30", first.json?.items?.length === 30 && typeof first.json.nextCursor === "string");
  const byId = new Map([...detail.expenses, ...detail.settlements].map((row) => [row.id, row]));
  check("feed rows carry the detail's fields plus kind", first.json.items.every((item) =>
    sameJson(omit(item, "kind"), byId.get(item.id)) && (item.kind === "expense" ? "splits" in item : "receiver" in item)));
  check("feed is newest first", first.json.items.every((item, i, all) => i === 0 || sortTime(all[i - 1]) >= sortTime(item)));
  check("feed rows name no email", !/@splitkaro\.test/.test(first.text));

  // Bad paging input is a clean 400; auth comes first.
  for (const bad of ["0", "101", "-1", "1.5", "abc", "", "1e2", "1000", "030"]) {
    const res = await get(A, `/api/groups/${g}/feed?limit=${encodeURIComponent(bad)}`);
    const ok = bad === "030" ? res.status === 200 && res.json.items.length === 30 : res.status === 400 && res.json?.message === "Invalid limit";
    check(`limit=${JSON.stringify(bad)} → ${bad === "030" ? "200 (30)" : "400 Invalid limit"}`, ok, `${res.status} ${res.text.slice(0, 80)}`);
  }
  const garbage = ["!!", "a".repeat(201), Buffer.from("not json").toString("base64url"), Buffer.from(JSON.stringify({ t: "x", id: "y" })).toString("base64url"),
    Buffer.from(JSON.stringify({ t: 1.5, id: "y" })).toString("base64url"), Buffer.from(JSON.stringify({ t: 1, id: "" })).toString("base64url"),
    Buffer.from(JSON.stringify([1, 2])).toString("base64url"), Buffer.from("null").toString("base64url")];
  for (const cursor of garbage) {
    const res = await get(A, `/api/groups/${g}/feed?cursor=${encodeURIComponent(cursor)}`);
    check(`cursor ${cursor.slice(0, 16)}… → 400 Invalid cursor`, res.status === 400 && res.json?.message === "Invalid cursor", `${res.status} ${res.text.slice(0, 80)}`);
  }
  const pastEnd = Buffer.from(JSON.stringify({ t: 0, id: "0" })).toString("base64url");
  const tail = await get(A, `/api/groups/${g}/feed?cursor=${pastEnd}`);
  check("a cursor past the oldest row gives an empty last page", tail.status === 200 && tail.json.items.length === 0 && tail.json.nextCursor === null);

  for (const path of [`/api/groups/${g}/summary`, `/api/groups/${g}/feed`]) {
    const noAuth = await call(path);
    check(`${path.split("/").pop()}: no token → 401`, noAuth.status === 401);
    const badAuthBadQuery = await call(`${path}?limit=0`);
    check(`${path.split("/").pop()}: no token + bad query → 401 first`, badAuthBadQuery.status === 401);
    const stranger = await get(outsider, path);
    check(`${path.split("/").pop()}: non-member → 403`, stranger.status === 403 && stranger.json?.message === NOT_MEMBER, `${stranger.status}`);
    const missing = await get(A, path.replace(g, "00000000-0000-4000-8000-000000000000"));
    check(`${path.split("/").pop()}: unknown group → 403 like the detail`, missing.status === 403 && missing.json?.message === NOT_MEMBER, `${missing.status}`);
  }

  // A row added between pages: the next page neither repeats nor skips older rows.
  const page1 = await get(B, `/api/groups/${g}/feed?limit=5`);
  const newest = await post(A, "/api/expenses", { groupId: g, amount: 10, description: `feed-${RUN}-late`, transactionDate: "2026-09-01" });
  const rest = [];
  let cursor = page1.json.nextCursor;
  while (cursor) {
    const res = await get(B, `/api/groups/${g}/feed?limit=20&cursor=${cursor}`);
    rest.push(...res.json.items);
    cursor = res.json.nextCursor;
  }
  const seen = [...page1.json.items, ...rest].map((item) => item.id);
  check("insert between pages: no repeats", seen.length === new Set(seen).size);
  check("insert between pages: every older row still arrives", sameJson(seen, order));
  // The four settlements are dated today, so they sit above the new 2026-09-01 expense.
  const refreshed = await get(B, `/api/groups/${g}/feed?limit=5`);
  check("the new row is on a fresh first page (cache cleared by the write)", refreshed.json?.items?.[4]?.id === newest.json?.id);
  const afterAdd = await get(B, `/api/groups/${g}/summary`);
  check("summary counts the new row at once", afterAdd.json?.stats?.expenseCount === 62);
  await call(`/api/expenses/${newest.json.id}`, { method: "DELETE", bearer: A.token });
  const afterDelete = await get(B, `/api/groups/${g}/summary`);
  check("summary drops a deleted row at once", afterDelete.json?.stats?.expenseCount === 61);

  // A member who left loses access at once, like the detail.
  const leaver = await makeUser("feed-l", { name: "Feed Leaver" });
  await addMembers(A, g, [leaver]);
  await get(leaver, `/api/groups/${g}/summary`);
  const left = await post(leaver, `/api/groups/${g}/leave`);
  check("settled member can leave", left.status === 200, left.text.slice(0, 80));
  check("former member: summary → 403", (await get(leaver, `/api/groups/${g}/summary`)).status === 403);
  check("former member: feed → 403", (await get(leaver, `/api/groups/${g}/feed`)).status === 403);

  // An empty group.
  const empty = await createGroup(C, `feed-empty-${RUN}`);
  const emptySummary = await get(C, `/api/groups/${empty}/summary`);
  check("empty group: zero stats", sameJson(emptySummary.json?.stats, { expenseCount: 0, settlementCount: 0, total: 0, myShare: 0, iPaid: 0, settledOut: 0, categories: [] }));
  const emptyFeed = await get(C, `/api/groups/${empty}/feed`);
  check("empty group: empty feed", emptyFeed.status === 200 && emptyFeed.json.items.length === 0 && emptyFeed.json.nextCursor === null);

  // Individual payments: the virtual group pages the same way, and a non-payer sees only their share.
  for (let i = 0; i < 12; i++) {
    const res = await post(A, "/api/expenses", { groupId: null, amount: 30 + i, description: `feed-solo-${RUN}-${i}`, splits: [{ userId: A.id, amount: 10 }, { userId: B.id, amount: 10 + i }, { userId: C.id, amount: 10 }] });
    if (res.status !== 201) throw new Error(`solo expense failed: ${res.status} ${res.text.slice(0, 200)}`);
  }
  await post(B, "/api/settlements", { groupId: null, payerId: B.id, receiverId: A.id, amount: 5 });
  for (const viewer of [A, B]) {
    const soloDetail = (await get(viewer, "/api/groups/solo-transactions")).json;
    const soloSummary = await get(viewer, "/api/groups/solo-transactions/summary");
    check(`solo summary 200 (${viewer.tag})`, soloSummary.status === 200 && soloSummary.json.isSolo === true);
    check(`solo summary fields equal the detail's (${viewer.tag})`, sameJson(stripLists(soloDetail), omit(soloSummary.json, "stats")));
    check(`solo stats equal the web's (${viewer.tag})`, sameJson(soloSummary.json.stats, webInsights(soloDetail, viewer.id)));
    const walk = await walkFeed(viewer, "solo-transactions", 5);
    check(`solo feed walk matches the detail (${viewer.tag})`, walk.status === 200 && sameJson(walk.items.map((i) => i.id), expectedOrder(soloDetail)));
    check(`solo feed rows keep youActAsPayer (${viewer.tag})`, walk.items.filter((i) => i.kind === "expense").every((i) => typeof i.youActAsPayer === "boolean"));
  }
  const bWalk = await walkFeed(B, "solo-transactions", 50);
  check("solo feed: a non-payer sees only their own split", bWalk.items.filter((i) => i.kind === "expense" && !i.youActAsPayer).every((i) => i.splits.length === 1 && i.splits[0].userId === B.id));
  check("solo feed names no email", !/@splitkaro\.test/.test(JSON.stringify(bWalk.items)));
}
