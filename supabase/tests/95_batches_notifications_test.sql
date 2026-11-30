-- Bulk keyword batches + notifications (0018).
\set ON_ERROR_STOP on

create or replace function pg_temp.act_as(uid uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', uid::text, false);
  perform set_config('request.jwt.claim.role', 'authenticated', false);
  execute 'set role authenticated';
end $$;
create or replace function pg_temp.as_admin() returns void language plpgsql as $$
begin
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', false);
  perform set_config('request.jwt.claim.role', 'service_role', false);
end $$;
create or replace function pg_temp.check(ok boolean, what text) returns void language plpgsql as $$
begin
  if not coalesce(ok, false) then raise exception 'FAILED: %', what; end if;
  raise notice 'ok - %', what;
end $$;
create or replace function pg_temp.fails(stmt text) returns boolean language plpgsql as $$
begin
  execute stmt;
  return false;
exception when others then
  return true;
end $$;


select pg_temp.as_admin();
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000b1', 'bulk1@test'), ('00000000-0000-0000-0000-0000000000b2', 'bulk2@test');
create temp table b_ws as select id from workspaces where owner_id = '00000000-0000-0000-0000-0000000000b1' and kind = 'fashion';
grant select on b_ws to authenticated;
insert into keyword_batches (id, workspace_id, owner_id, name, status, pins_per_keyword, total_items) values
  ('00000000-0000-0000-0000-0000000ba001', (select id from b_ws), '00000000-0000-0000-0000-0000000000b1', 'Test', 'queued', 3, 3);
insert into keyword_batch_items (batch_id, workspace_id, position, keyword) values
  ('00000000-0000-0000-0000-0000000ba001', (select id from b_ws), 0, 'chicken curry'),
  ('00000000-0000-0000-0000-0000000ba001', (select id from b_ws), 1, 'meal prep'),
  ('00000000-0000-0000-0000-0000000ba001', (select id from b_ws), 2, 'breakfast bowls');

select pg_temp.check(pg_temp.fails($$insert into keyword_batch_items (batch_id, workspace_id, position, keyword) values ('00000000-0000-0000-0000-0000000ba001', (select id from b_ws), 3, ' Chicken Curry ')$$), 'duplicate keyword (any case) is refused');
select pg_temp.check(pg_temp.fails($$insert into keyword_batch_items (batch_id, workspace_id, position, keyword) values ('00000000-0000-0000-0000-0000000ba001', (select id from b_ws), 4, 'x')$$), 'one-letter keyword is refused');
select pg_temp.check(pg_temp.fails($$update keyword_batches set pins_per_keyword = 6 where id = '00000000-0000-0000-0000-0000000ba001'$$), 'more than 5 pins per keyword is refused');

-- claim: one at a time, at most 2 running per account
create temp table c1 as select * from claim_batch_item();
create temp table c2 as select * from claim_batch_item();
create temp table c3 as select * from claim_batch_item();
select pg_temp.check((select count(*) from c1) = 1 and (select count(*) from c2) = 1, 'two keywords claimed');
select pg_temp.check((select id from c1) <> (select id from c2), 'never the same keyword twice');
select pg_temp.check((select count(*) from c3) = 0, 'a third is not started while two run for this account');
select pg_temp.check((select status from keyword_batches where id = '00000000-0000-0000-0000-0000000ba001') = 'running', 'batch moves to running');
select pg_temp.check((select attempts from keyword_batch_items where id = (select id from c1)) = 1, 'attempt counted');

-- finish: one done, one failed, last pending -> stays running
update keyword_batch_items set status = 'done', pins_made = 3 where id = (select id from c1);
update keyword_batch_items set status = 'failed' where id = (select id from c2);
select pg_temp.check(refresh_keyword_batch('00000000-0000-0000-0000-0000000ba001') = 'running', 'still running while a keyword is left');
create temp table c4 as select * from claim_batch_item();
update keyword_batch_items set status = 'done', pins_made = 2 where id = (select id from c4);
select pg_temp.check(refresh_keyword_batch('00000000-0000-0000-0000-0000000ba001') = 'partial', 'done with one failure = partial');
select pg_temp.check((select pins_made = 5 and done_items = 2 and failed_items = 1 and finished_at is not null from keyword_batches where id = '00000000-0000-0000-0000-0000000ba001'), 'counters and finish time saved');

-- a dead worker: running for 15 minutes is claimed again; out of attempts it fails
insert into keyword_batches (id, workspace_id, owner_id, status, total_items) values ('00000000-0000-0000-0000-0000000ba002', (select id from b_ws), '00000000-0000-0000-0000-0000000000b1', 'running', 2);
insert into keyword_batch_items (id, batch_id, workspace_id, position, keyword, status, attempts, locked_at) values
  ('00000000-0000-0000-0000-0000000bb001', '00000000-0000-0000-0000-0000000ba002', (select id from b_ws), 0, 'stale one', 'running', 1, now() - interval '15 minutes'),
  ('00000000-0000-0000-0000-0000000bb002', '00000000-0000-0000-0000-0000000ba002', (select id from b_ws), 1, 'stale dead', 'running', 3, now() - interval '15 minutes');
create temp table c5 as select * from claim_batch_item('00000000-0000-0000-0000-0000000ba002');
select pg_temp.check((select id from c5) = '00000000-0000-0000-0000-0000000bb001' and (select attempts from c5) = 2, 'stale keyword taken again');
select pg_temp.check((select status from keyword_batch_items where id = '00000000-0000-0000-0000-0000000bb002') = 'failed', 'stale keyword out of attempts fails');

-- cancelled batches are never claimed
insert into keyword_batches (id, workspace_id, owner_id, status) values ('00000000-0000-0000-0000-0000000ba003', (select id from b_ws), '00000000-0000-0000-0000-0000000000b1', 'cancelled');
insert into keyword_batch_items (batch_id, workspace_id, position, keyword) values ('00000000-0000-0000-0000-0000000ba003', (select id from b_ws), 0, 'never run');
select pg_temp.check((select count(*) from claim_batch_item('00000000-0000-0000-0000-0000000ba003')) = 0, 'cancelled batch is not processed');

insert into notifications (owner_id, workspace_id, kind, title, dedupe_key) values ('00000000-0000-0000-0000-0000000000b1', (select id from b_ws), 'reauth_required', 'Reconnect', 'reauth:x');
select pg_temp.check(pg_temp.fails($$insert into notifications (owner_id, kind, title, dedupe_key) values ('00000000-0000-0000-0000-0000000000b1', 'reauth_required', 'Again', 'reauth:x')$$), 'same unread notification is not repeated');

-- browsers: read own rows only, no writes
select pg_temp.act_as('00000000-0000-0000-0000-0000000000b2');
select pg_temp.check((select count(*) from keyword_batches) = 0, 'other user sees no batches');
select pg_temp.check((select count(*) from keyword_batch_items) = 0, 'other user sees no keywords');
select pg_temp.check((select count(*) from notifications) = 0, 'other user sees no notifications');
select pg_temp.check(pg_temp.fails($$select * from claim_batch_item()$$), 'browsers cannot run the worker');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000b1');
select pg_temp.check((select count(*) from keyword_batches) = 3, 'owner sees own batches');
select pg_temp.check(pg_temp.fails($$insert into keyword_batches (workspace_id, owner_id) values ((select id from b_ws), '00000000-0000-0000-0000-0000000000b1')$$), 'browser cannot create batches directly');
update keyword_batches set status = 'completed';
select pg_temp.check((select count(*) from keyword_batches where status = 'completed') = 0, 'browser cannot change batch status');
update notifications set read_at = now();
select pg_temp.check((select count(*) from notifications where read_at is not null) = 1, 'owner can mark a notification read');
select pg_temp.check(pg_temp.fails($$update notifications set title = 'hacked'$$), 'owner cannot rewrite a notification');
select pg_temp.as_admin();

select 'BATCH + NOTIFICATION TESTS PASSED';

-- account preferences: owner only, values checked
select pg_temp.act_as('00000000-0000-0000-0000-0000000000b1');
insert into account_preferences (workspace_id, timezone, title_style) values ((select id from b_ws), 'Asia/Karachi', 'how_to');
select pg_temp.check(pg_temp.fails($$update account_preferences set title_style = 'clickbait'$$), 'unknown title style refused');
select pg_temp.check(pg_temp.fails($$update account_preferences set image_ratio = '16:9'$$), 'unsupported image ratio refused');
select pg_temp.act_as('00000000-0000-0000-0000-0000000000b2');
select pg_temp.check((select count(*) from account_preferences) = 0, 'other user cannot see preferences');
select pg_temp.check(pg_temp.fails($$insert into account_preferences (workspace_id) values ((select id from b_ws))$$), 'other user cannot write preferences');
select pg_temp.as_admin();
select 'ACCOUNT PREFERENCES TESTS PASSED';
