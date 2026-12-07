-- Captures : format de la vignette (jpg, puis webp plus légère) et version de l'image
-- (augmentée à chaque annotation), pour que les appareils gardent les images en cache.
alter table public.captures
  add column vignette text not null default 'jpg' check (vignette in ('jpg', 'webp')),
  add column image_v integer not null default 0;
grant insert (vignette) on public.captures to authenticated;
grant update (vignette, image_v) on public.captures to authenticated;
