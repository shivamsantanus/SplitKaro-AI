-- Phase 3 read-only audit for live data (docs/native-app/PHASES.md, Phase 3).
-- Paste into the Supabase SQL editor and run as a whole. The transaction is READ ONLY,
-- so Postgres refuses any write, and it rolls back at the end. Output holds ids and counts,
-- never email addresses.

begin transaction read only;

-- 1. Exposure: real users whose email contains `_` or `%`, the wildcards the old lookup
--    honoured (fixed in 6ea9735). Only these addresses could have matched another user.
select count(*) as wildcard_email_users
from "User"
where not "isPlaceholder" and email ~ '[_%]';

-- 2. Takeover, victim signed up again: a wildcard address that, used as an ILIKE pattern
--    the way the old lookup did, matches a different real user. Each row is a pair to check.
select a.id as wildcard_user_id, b.id as matched_user_id,
       a."createdAt" as wildcard_user_created, b."createdAt" as matched_user_created
from "User" a
join "User" b on b.id <> a.id
where not a."isPlaceholder" and not b."isPlaceholder"
  and a.email ~ '[_%]'
  and b.email ilike a.email;

-- 3. Takeover, row overwritten: a sign-in through the old lookup rewrote the matched row's
--    email to the signer's. Member-added activities still record the address a row had
--    when it joined a group. A user whose current wildcard address differs from such a
--    recorded address, but matches it as a pattern, had their email replaced.
select u.id as user_id, count(*) as mismatched_join_records
from "User" u
join "GroupMember" gm on gm."userId" = u.id
join "Activity" act on act."groupId" = gm."groupId" and act.type = 'MEMBER_ADDED'
cross join lateral (
  select jsonb_array_elements_text(
           case when jsonb_typeof(act.metadata -> 'addedUserEmails') = 'array'
                then act.metadata -> 'addedUserEmails' else '[]'::jsonb end) as email
  union all
  select act.metadata ->> 'addedUserEmail'
) recorded
where not u."isPlaceholder"
  and u.email ~ '[_%]'
  and recorded.email is not null
  and lower(recorded.email) <> lower(u.email)
  and lower(recorded.email) ilike u.email
group by u.id;

-- 4. Duplicate addresses that differ only by case (the Phase 2 sign-in fix in users.ts).
--    Before that fix, sign-in could pick the mixed-case row and fail with a 500 every time.
select count(*) as duplicated_addresses, coalesce(sum(n), 0) as rows_involved
from (
  select lower(email), count(*) as n
  from "User"
  where not "isPlaceholder"
  group by 1
  having count(*) > 1
) d;

-- 5. Guests that were made admins before Phase 3 blocked it, and groups left with no real
--    admin at all. Admin guards now ignore guests, so those groups need a data fix by hand.
select
  (select count(*) from "GroupMember" gm join "User" u on u.id = gm."userId"
    where gm.role = 'ADMIN' and u."isPlaceholder") as guest_admins,
  (select count(*) from "Group" g
    where not exists (
      select 1 from "GroupMember" gm join "User" u on u.id = gm."userId"
      where gm."groupId" = g.id and gm.role = 'ADMIN' and not u."isPlaceholder")) as groups_without_real_admin;

rollback;
