-- 0019: Visual Quality Score and creative brief for each pin image.
-- Safe to run more than once. The app keeps working without it (scores are
-- then shown only right after an image is made, and duplicate checks are off).

alter table public.pin_drafts
  add column if not exists image_quality jsonb;

comment on column public.pin_drafts.image_quality is
  'Visual Quality Score (0-100), measured categories, problems, fixes, photo hash (duplicate check) and the creative brief used for the image.';

-- Lets the API see the new column right away.
notify pgrst, 'reload schema';
