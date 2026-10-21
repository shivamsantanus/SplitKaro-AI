-- Phase 4 read-only audit for live data (docs/native-app/PHASES.md, Phase 4).
-- Paste into the Supabase SQL editor and run as a whole. The transaction is READ ONLY,
-- so Postgres refuses any write, and it rolls back at the end. Output holds ids and counts,
-- never email addresses, names, UPI IDs or descriptions. Each section returns one row per
-- finding: how many rows it affects and up to 50 sample ids. If the editor shows only the
-- last result, select one numbered section and run just that selection.

begin transaction read only;

-- 1. Split rows the new split rules reject: negative, NaN or infinite amounts, and the same
--    user appearing twice in one expense ("A participant can only appear once").
select 'split_negative_nan_or_infinite' as finding, count(*) as affected,
       (array_agg(id order by id))[1:50] as sample_ids
from "ExpenseSplit"
where amount < 0 or amount in ('NaN', 'Infinity', '-Infinity')
union all
select 'duplicate_split_user_in_expense', count(*),
       (array_agg("expenseId" || ':' || "userId" order by "expenseId", "userId"))[1:50]
from (
  select "expenseId", "userId"
  from "ExpenseSplit"
  group by 1, 2
  having count(*) > 1
) d;

-- 2. Splits not on whole paise (new writes round every split to paise), and expenses whose
--    splits do not add up to the amount within 0.01. An expense with no splits counts as 0.
with off_paise as (
  select s.id, s."expenseId", e."groupId"
  from "ExpenseSplit" s
  join "Expense" e on e.id = s."expenseId"
  where s.amount not in ('NaN', 'Infinity', '-Infinity')
    and abs(s.amount * 100 - round(s.amount * 100)) > 1e-6
), split_sums as (
  select e.id, coalesce(sum(s.amount), 0) as split_sum, e.amount
  from "Expense" e
  left join "ExpenseSplit" s on s."expenseId" = e.id
  group by e.id, e.amount
)
select 'splits_off_paise' as finding, count(*) as affected,
       (array_agg(id order by id))[1:50] as sample_ids
from off_paise
union all
select 'expenses_with_off_paise_splits', count(distinct "expenseId"),
       (array_agg(distinct "expenseId"))[1:50]
from off_paise
union all
select 'groups_with_off_paise_splits', count(distinct "groupId"),
       (array_agg(distinct "groupId") filter (where "groupId" is not null))[1:50]
from off_paise
union all
select 'expenses_split_sum_differs_by_over_0.01', count(*),
       (array_agg(id order by id))[1:50]
from split_sums
where not (abs(split_sum - amount) <= 0.01);

-- 3. Top-level amounts outside the new money rules: not finite, <= 0, over 100000000
--    (10 crore), or not on whole paise. Every table/rule pair is listed, zero or not.
with amounts as (
  select 'Expense' as tbl, id, amount from "Expense"
  union all
  select 'PersonalTransaction', id, amount from "PersonalTransaction"
  union all
  select 'Settlement', id, amount from "Settlement"
), flagged as (
  select a.tbl, a.id, r.rule
  from amounts a
  cross join lateral (values
    ('not_finite', a.amount in ('NaN', 'Infinity', '-Infinity')),
    ('not_positive', a.amount not in ('NaN', 'Infinity', '-Infinity') and a.amount <= 0),
    ('over_100000000', a.amount not in ('NaN', 'Infinity', '-Infinity') and a.amount > 100000000),
    ('off_paise', a.amount not in ('NaN', 'Infinity', '-Infinity')
                  and abs(a.amount * 100 - round(a.amount * 100)) > 1e-6)
  ) r(rule, hit)
  where r.hit
)
select t.tbl || ': ' || r.rule as finding, count(f.id) as affected,
       (array_agg(f.id order by f.id) filter (where f.id is not null))[1:50] as sample_ids
from (values (1, 'Expense'), (2, 'PersonalTransaction'), (3, 'Settlement')) t(n, tbl)
cross join (values (1, 'not_finite'), (2, 'not_positive'), (3, 'over_100000000'), (4, 'off_paise')) r(m, rule)
left join flagged f on f.tbl = t.tbl and f.rule = r.rule
group by t.n, t.tbl, r.m, r.rule
order by t.n, r.m;

-- 4. Text the new limits reject on edit: descriptions over 200 characters or blank, group
--    names over 100 or blank, guest names over 100. Blank means nothing left once whitespace,
--    control and invisible formatting characters are removed (the cleanText rule).
select 'expense_description_over_200' as finding, count(*) as affected,
       (array_agg(id order by id))[1:50] as sample_ids
from "Expense" where char_length(description) > 200
union all
select 'expense_description_blank', count(*), (array_agg(id order by id))[1:50]
from "Expense"
where description !~ '[^[:space:][:cntrl:]\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'
union all
select 'personal_description_over_200', count(*), (array_agg(id order by id))[1:50]
from "PersonalTransaction" where char_length(description) > 200
union all
select 'personal_description_blank', count(*), (array_agg(id order by id))[1:50]
from "PersonalTransaction"
where description !~ '[^[:space:][:cntrl:]\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'
union all
select 'group_name_over_100', count(*), (array_agg(id order by id))[1:50]
from "Group" where char_length(name) > 100
union all
select 'group_name_blank', count(*), (array_agg(id order by id))[1:50]
from "Group"
where name !~ '[^[:space:][:cntrl:]\u200B\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]'
union all
select 'guest_name_over_100', count(*), (array_agg(id order by id))[1:50]
from "User" where "isPlaceholder" and char_length(name) > 100;

-- 5. transactionDate outside [2000-01-01, now + 366 days]. Columns hold UTC wall-clock time
--    (timestamp without time zone), so "now" is taken in UTC whatever the session zone is.
select 'expense_date_before_2000' as finding, count(*) as affected,
       (array_agg(id order by id))[1:50] as sample_ids
from "Expense" where "transactionDate" < timestamp '2000-01-01'
union all
select 'expense_date_over_366_days_ahead', count(*), (array_agg(id order by id))[1:50]
from "Expense" where "transactionDate" > (now() at time zone 'utc') + interval '366 days'
union all
select 'personal_date_before_2000', count(*), (array_agg(id order by id))[1:50]
from "PersonalTransaction" where "transactionDate" < timestamp '2000-01-01'
union all
select 'personal_date_over_366_days_ahead', count(*), (array_agg(id order by id))[1:50]
from "PersonalTransaction" where "transactionDate" > (now() at time zone 'utc') + interval '366 days';

-- 6. Group guests referenced by rows outside their own group. Deleting that group now
--    detaches these guests (placeholderGroupId = null) instead of failing on the RESTRICT keys.
with guests as (
  select id, "placeholderGroupId" as gid
  from "User"
  where "isPlaceholder" and "placeholderGroupId" is not null
), outside_refs as (
  select 'split' as kind, s.id as row_id, g.id as guest_id
  from "ExpenseSplit" s
  join guests g on g.id = s."userId"
  join "Expense" e on e.id = s."expenseId"
  where e."groupId" is distinct from g.gid
  union all
  select 'expense_payer', e.id, g.id
  from "Expense" e
  join guests g on g.id = e."paidById"
  where e."groupId" is distinct from g.gid
  union all
  select 'settlement', st.id, g.id
  from "Settlement" st
  join guests g on g.id in (st."payerId", st."receiverId")
  where st."groupId" is distinct from g.gid
)
select 'guests_referenced_outside_own_group' as finding, count(distinct guest_id) as affected,
       (array_agg(distinct guest_id))[1:50] as sample_ids
from outside_refs
union all
select 'outside_split_rows', count(*), (array_agg(row_id order by row_id))[1:50]
from outside_refs where kind = 'split'
union all
select 'outside_expenses_paid_by_guest', count(*), (array_agg(row_id order by row_id))[1:50]
from outside_refs where kind = 'expense_payer'
union all
select 'outside_settlements', count(*), (array_agg(row_id order by row_id))[1:50]
from outside_refs where kind = 'settlement';

-- 7. Groups with no real (non-guest) member at all, and groups with no real admin.
select 'groups_without_real_member' as finding, count(*) as affected,
       (array_agg(g.id order by g.id))[1:50] as sample_ids
from "Group" g
where not exists (
  select 1 from "GroupMember" gm join "User" u on u.id = gm."userId"
  where gm."groupId" = g.id and not u."isPlaceholder")
union all
select 'groups_without_real_admin', count(*), (array_agg(g.id order by g.id))[1:50]
from "Group" g
where not exists (
  select 1 from "GroupMember" gm join "User" u on u.id = gm."userId"
  where gm."groupId" = g.id and gm.role = 'ADMIN' and not u."isPlaceholder");

-- 8. Former members (guests included) still owed or owing: people in a group's expenses or
--    settlements with no GroupMember row there, net balance in paise computed like debts.ts
--    (each split and settlement rounded to paise, halves away from zero). Non-finite amounts
--    are skipped here; section 1/3 lists them. total_rows is the full count; at most 50 shown.
with entries as (
  select e."groupId", e."paidById" as user_id, s.amount
  from "ExpenseSplit" s
  join "Expense" e on e.id = s."expenseId"
  where e."groupId" is not null
  union all
  select e."groupId", s."userId", -s.amount
  from "ExpenseSplit" s
  join "Expense" e on e.id = s."expenseId"
  where e."groupId" is not null
  union all
  select "groupId", "payerId", amount
  from "Settlement"
  where "groupId" is not null
  union all
  select "groupId", "receiverId", -amount
  from "Settlement"
  where "groupId" is not null
), paise as (
  select "groupId", user_id,
         (sign(amount) * floor(abs(amount) * 100 + 1e-6 + 0.5))::numeric as p
  from entries
  where amount not in ('NaN', 'Infinity', '-Infinity')
), former as (
  select p."groupId", p.user_id, sum(p.p) as net_paise
  from paise p
  where not exists (
    select 1 from "GroupMember" gm
    where gm."groupId" = p."groupId" and gm."userId" = p.user_id)
  group by p."groupId", p.user_id
)
select f."groupId" as group_id, f.user_id, u."isPlaceholder" as is_guest, f.net_paise,
       count(*) over () as total_rows
from former f
join "User" u on u.id = f.user_id
where f.net_paise <> 0
order by abs(f.net_paise) desc, f."groupId", f.user_id
limit 50;

-- 9. Individual (solo) payments paid by a guest that has no owner: nobody passes the
--    payer-only edit/delete rule, so these rows can no longer be changed or removed.
select 'solo_expenses_paid_by_ownerless_guest' as finding, count(*) as affected,
       (array_agg(e.id order by e.id))[1:50] as sample_ids
from "Expense" e
join "User" u on u.id = e."paidById"
where e."groupId" is null and u."isPlaceholder" and u."placeholderOwnerId" is null;

-- 10. Individual-payment edit/delete activities written before participantIds existed. The
--     feed keeps showing these to the actor only.
select t.type as finding, count(a.id) as affected
from (values ('EXPENSE_EDITED'), ('EXPENSE_DELETED')) t(type)
left join "Activity" a
  on a.type = t.type
 and a."groupId" is null
 and not coalesce(jsonb_typeof(a.metadata) = 'object' and a.metadata ? 'participantIds', false)
group by t.type
order by t.type;

rollback;
