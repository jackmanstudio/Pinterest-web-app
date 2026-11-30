-- Bulk keyword batches (up to 50 keywords x 1-5 pins), generated in the
-- background by a database-backed queue, plus in-app notifications.
--
-- Browsers can only READ their own batches, items and notifications (RLS).
-- Every write goes through server routes (service role) after an ownership
-- check, so status and counters can't be faked from the browser.
-- Safe to run more than once.

create table if not exists public.keyword_batches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null default '' check (char_length(name) <= 120),
  -- draft: still being edited; queued/running: the worker is on it;
  -- completed/partial/failed: finished; cancelled: stopped by the user.
  status text not null default 'draft' check (status in ('draft', 'queued', 'running', 'completed', 'partial', 'failed', 'cancelled')),
  pins_per_keyword integer not null default 3 check (pins_per_keyword between 1 and 5),
  link text check (link is null or char_length(link) <= 2048),
  total_items integer not null default 0,
  done_items integer not null default 0,
  failed_items integer not null default 0,
  pins_made integer not null default 0,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists keyword_batches_ws_created_idx on public.keyword_batches (workspace_id, created_at desc);
create index if not exists keyword_batches_active_idx on public.keyword_batches (created_at) where status in ('queued', 'running');

create table if not exists public.keyword_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.keyword_batches (id) on delete cascade,
  workspace_id uuid not null references public.workspaces (id) on delete cascade,
  position integer not null check (position between 0 and 49),
  keyword text not null check (char_length(btrim(keyword)) between 2 and 100),
  status text not null default 'pending' check (status in ('pending', 'running', 'done', 'failed', 'cancelled')),
  attempts integer not null default 0,
  max_attempts integer not null default 3 check (max_attempts between 1 and 5),
  last_error text check (last_error is null or char_length(last_error) <= 500),
  locked_at timestamptz,
  next_attempt_at timestamptz not null default now(),
  draft_ids uuid[] not null default '{}',
  pins_made integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One copy of a keyword per batch (case-insensitive): duplicates are refused by the database too.
create unique index if not exists keyword_batch_items_unique_kw on public.keyword_batch_items (batch_id, lower(btrim(keyword)));
create unique index if not exists keyword_batch_items_unique_pos on public.keyword_batch_items (batch_id, position);
create index if not exists keyword_batch_items_todo_idx on public.keyword_batch_items (next_attempt_at) where status in ('pending', 'running');

alter table public.keyword_batches enable row level security;
alter table public.keyword_batch_items enable row level security;
drop policy if exists keyword_batches_select on public.keyword_batches;
create policy keyword_batches_select on public.keyword_batches for select using (public.owns_workspace(workspace_id));
drop policy if exists keyword_batch_items_select on public.keyword_batch_items;
create policy keyword_batch_items_select on public.keyword_batch_items for select using (public.owns_workspace(workspace_id));

drop trigger if exists keyword_batches_touch on public.keyword_batches;
create trigger keyword_batches_touch before update on public.keyword_batches for each row execute function public.touch_updated_at();
drop trigger if exists keyword_batch_items_touch on public.keyword_batch_items;
create trigger keyword_batch_items_touch before update on public.keyword_batch_items for each row execute function public.touch_updated_at();

-- Claims the next keyword to generate. Row lock + SKIP LOCKED: two workers
-- never get the same keyword. At most 2 keywords of one account run at once.
-- A keyword left "running" for 10 minutes (the worker died) is taken again;
-- one out of attempts is failed instead.
create or replace function public.claim_batch_item(p_batch uuid default null)
returns setof public.keyword_batch_items
language plpgsql security definer set search_path = public as $$
declare
  picked uuid;
begin
  -- Dead workers: out of attempts -> failed for good.
  update keyword_batch_items
     set status = 'failed', locked_at = null,
         last_error = coalesce(last_error, 'The generator stopped before finishing this keyword.')
   where status = 'running' and locked_at < now() - interval '10 minutes' and attempts >= max_attempts;

  select it.id into picked
    from keyword_batch_items it
    join keyword_batches b on b.id = it.batch_id
   where b.status in ('queued', 'running')
     and (p_batch is null or it.batch_id = p_batch)
     and it.attempts < it.max_attempts
     and ((it.status = 'pending' and it.next_attempt_at <= now())
          or (it.status = 'running' and it.locked_at < now() - interval '10 minutes'))
     and (select count(*) from keyword_batch_items r
           where r.workspace_id = it.workspace_id and r.status = 'running'
             and r.locked_at >= now() - interval '10 minutes') < 2
   order by b.created_at, it.position
   limit 1
   for update of it skip locked;

  if picked is null then return; end if;

  update keyword_batches set status = 'running', started_at = coalesce(started_at, now())
   where id = (select batch_id from keyword_batch_items where id = picked) and status = 'queued';

  return query
    update keyword_batch_items
       set status = 'running', attempts = attempts + 1, locked_at = now()
     where id = picked
    returning *;
end $$;
revoke all on function public.claim_batch_item(uuid) from public, anon, authenticated;
grant execute on function public.claim_batch_item(uuid) to service_role;

-- Recounts a batch and closes it when nothing is left to do. Returns the new status.
create or replace function public.refresh_keyword_batch(p_batch uuid)
returns text
language plpgsql security definer set search_path = public as $$
declare
  n_total integer; n_done integer; n_failed integer; n_open integer; n_pins integer;
  cur text; nxt text;
begin
  select status into cur from keyword_batches where id = p_batch for update;
  if cur is null then return null; end if;
  select count(*), count(*) filter (where status = 'done'), count(*) filter (where status = 'failed'),
         count(*) filter (where status in ('pending', 'running')), coalesce(sum(pins_made), 0)
    into n_total, n_done, n_failed, n_open, n_pins
    from keyword_batch_items where batch_id = p_batch;
  nxt := cur;
  if cur in ('queued', 'running') and n_open = 0 then
    nxt := case when n_failed = 0 then 'completed' when n_done > 0 then 'partial' else 'failed' end;
  end if;
  update keyword_batches
     set total_items = n_total, done_items = n_done, failed_items = n_failed, pins_made = n_pins, status = nxt,
         finished_at = case when nxt in ('completed', 'partial', 'failed') and cur <> nxt then now() else finished_at end
   where id = p_batch;
  return nxt;
end $$;
revoke all on function public.refresh_keyword_batch(uuid) from public, anon, authenticated;
grant execute on function public.refresh_keyword_batch(uuid) to service_role;

-- In-app notifications -----------------------------------------------------
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  workspace_id uuid references public.workspaces (id) on delete cascade,
  kind text not null check (kind in ('pin_published', 'pin_failed', 'pinterest_disconnected', 'token_expired', 'reauth_required', 'batch_completed', 'batch_failed', 'queue_paused')),
  title text not null check (char_length(title) <= 200),
  body text not null default '' check (char_length(body) <= 1000),
  link text check (link is null or char_length(link) <= 500),
  -- Same unread problem (e.g. "reconnect Pinterest") is shown once, not every 5 minutes.
  dedupe_key text check (dedupe_key is null or char_length(dedupe_key) <= 200),
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_owner_created_idx on public.notifications (owner_id, created_at desc);
create unique index if not exists notifications_unread_dedupe on public.notifications (owner_id, dedupe_key) where read_at is null and dedupe_key is not null;
alter table public.notifications enable row level security;
drop policy if exists notifications_select on public.notifications;
create policy notifications_select on public.notifications for select using (owner_id = auth.uid());
drop policy if exists notifications_mark_read on public.notifications;
create policy notifications_mark_read on public.notifications for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications for delete using (owner_id = auth.uid());

-- Browsers may only flip read_at; everything else is written by the server.
create or replace function public.guard_notification_update() returns trigger
language plpgsql as $$
begin
  if auth.role() = 'authenticated' and (new.owner_id, new.workspace_id, new.kind, new.title, new.body, new.link, new.dedupe_key, new.created_at)
     is distinct from (old.owner_id, old.workspace_id, old.kind, old.title, old.body, old.link, old.dedupe_key, old.created_at) then
    raise exception 'only read_at can be changed';
  end if;
  return new;
end $$;
drop trigger if exists notifications_guard on public.notifications;
create trigger notifications_guard before update on public.notifications for each row execute function public.guard_notification_update();

-- Scheduler: add the background generator (every 2 minutes) ---------------
create or replace function public.setup_cron_jobs(p_base_url text)
returns text
language plpgsql security definer set search_path = public as $$
declare
  base text := rtrim(p_base_url, '/');
  cmd text;
begin
  if base !~ '^https://[a-z0-9.-]+$' then
    raise exception 'Give the app address like https://your-app.vercel.app';
  end if;
  if to_regnamespace('cron') is null or to_regnamespace('net') is null or to_regclass('vault.decrypted_secrets') is null then
    raise exception 'This needs the pg_cron, pg_net and Vault extensions (Supabase).';
  end if;
  execute 'select cron.unschedule(jobid) from cron.job where jobname in (''pin-publish-due'', ''pin-autopilot'', ''pin-generate'')';
  cmd := $c$select net.http_post(url := %L, body := '{}'::jsonb, timeout_milliseconds := 55000,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization',
      'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')))$c$;
  execute 'select cron.schedule($1, $2, $3)' using 'pin-publish-due', '*/5 * * * *', format(cmd, base || '/api/cron/publish-due');
  execute 'select cron.schedule($1, $2, $3)' using 'pin-autopilot', '7 * * * *', format(cmd, base || '/api/cron/autopilot');
  execute 'select cron.schedule($1, $2, $3)' using 'pin-generate', '*/2 * * * *', format(cmd, base || '/api/cron/generate');
  return 'Scheduled: publish every 5 minutes, generate every 2 minutes, autopilot every hour, for ' || base;
end $$;
revoke all on function public.setup_cron_jobs(text) from public, anon, authenticated;

-- Already scheduled (0017)? Re-create the jobs for the same address so the
-- generator starts without anyone running setup_cron_jobs again.
do $$
declare
  base text;
begin
  if to_regnamespace('cron') is null then return; end if;
  execute $q$select (regexp_match(command, 'https://[a-z0-9.-]+'))[1] from cron.job where jobname = 'pin-publish-due' limit 1$q$ into base;
  if base is not null then perform public.setup_cron_jobs(base); end if;
end $$;

-- Per-account publishing and writing defaults (Settings) ----------------------
create table if not exists public.account_preferences (
  workspace_id uuid primary key references public.workspaces (id) on delete cascade,
  timezone text check (timezone is null or char_length(timezone) <= 64),
  -- Default posting times (HH:MM, in `timezone`) and spacing for "schedule all".
  publish_times text[] not null default '{09:00,13:00,19:00}' check (cardinality(publish_times) <= 12),
  spacing_minutes integer not null default 60 check (spacing_minutes between 5 and 10080),
  title_style text not null default 'natural' check (title_style in ('natural', 'how_to', 'list', 'question', 'benefit')),
  description_style text not null default 'helpful' check (description_style in ('helpful', 'short', 'story', 'step_by_step')),
  image_ratio text not null default '2:3' check (image_ratio in ('2:3')),
  -- In-app notification kinds this account does NOT want.
  muted_notifications text[] not null default '{}',
  updated_at timestamptz not null default now()
);
alter table public.account_preferences enable row level security;
drop policy if exists account_preferences_all on public.account_preferences;
create policy account_preferences_all on public.account_preferences for all
  using (public.owns_workspace(workspace_id)) with check (public.owns_workspace(workspace_id));
drop trigger if exists account_preferences_touch on public.account_preferences;
create trigger account_preferences_touch before update on public.account_preferences for each row execute function public.touch_updated_at();

-- Board cover image from Pinterest (shown as a thumbnail).
alter table public.pinterest_boards add column if not exists image_cover_url text check (image_cover_url is null or char_length(image_cover_url) <= 2048);
