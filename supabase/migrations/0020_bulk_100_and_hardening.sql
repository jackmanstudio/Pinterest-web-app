-- 0020: bulk batches up to 100 keywords + security hardening from the
-- 2026-11-30 audit. Safe to run more than once. Changes no existing data.

-- 1) Bulk batches: allow keyword positions 0-99 (was 0-49).
alter table public.keyword_batch_items drop constraint if exists keyword_batch_items_position_check;
alter table public.keyword_batch_items
  add constraint keyword_batch_items_position_check check (position between 0 and 99);

-- 2) Pin image storage: only real image types, at most 15 MB each.
--    The app always saves JPEG (or PNG); this stops anyone from putting
--    HTML, SVG or program files in the bucket through the storage API.
--    (Skipped on a plain Postgres without Supabase Storage, e.g. CI.)
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types')
     and exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit') then
    execute $q$update storage.buckets
                 set file_size_limit = 15728640,
                     allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
               where id = 'pin-images'$q$;
  end if;
end $$;

-- 3) Fixed search_path on trigger/helper functions (Supabase security advisor).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname in ('touch_updated_at', 'guard_draft_status', 'autopilot_stamp', 'guard_draft_autopilot',
                         'default_category_names', 'guard_draft_archive', 'guard_notification_update')
  loop
    execute format('alter function %s set search_path = public, pg_temp', f.sig);
  end loop;
end $$;

-- 4) Trigger-only functions should not be callable through the REST API.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('create_profile', 'snapshot_draft_version')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- 5) Signed-out visitors never need these; signed-in users keep them (RLS uses them).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('create_workspace', 'delete_workspace', 'record_ai_usage')
  loop
    execute format('revoke execute on function %s from public, anon', f.sig);
  end loop;
end $$;
