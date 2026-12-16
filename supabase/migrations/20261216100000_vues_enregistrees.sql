-- Vues enregistrées : chacun garde ses propres vues de travail d'un projet (caméra, maquettes
-- affichées, éléments masqués, coupes, cotes), rangées par groupes. Strictement personnelles :
-- seul leur auteur les lit et les modifie.
create table if not exists public.vues (
  id uuid primary key default gen_random_uuid(),
  projet_id uuid not null references public.projets(id) on delete cascade,
  auteur uuid not null default auth.uid() references auth.users(id) on delete cascade,
  nom text not null check (length(nom) between 1 and 80),
  groupe text not null default '' check (length(groupe) <= 60),
  ordre integer not null default 0,
  vue jsonb not null,
  etat jsonb,
  vignette text check (vignette is null or length(vignette) < 80000),
  cree_le timestamptz not null default now(),
  maj_le timestamptz not null default now()
);

create index if not exists vues_projet_auteur on public.vues (projet_id, auteur);

alter table public.vues enable row level security;

create policy vues_lecture on public.vues
  for select to authenticated
  using (auteur = (select auth.uid()) and prive.acces_projet(projet_id));

create policy vues_ajout on public.vues
  for insert to authenticated
  with check (auteur = (select auth.uid()) and prive.acces_projet(projet_id));

create policy vues_changement on public.vues
  for update to authenticated
  using (auteur = (select auth.uid()))
  with check (auteur = (select auth.uid()) and prive.acces_projet(projet_id));

create policy vues_suppression on public.vues
  for delete to authenticated
  using (auteur = (select auth.uid()));

revoke all on public.vues from anon, public;
grant select, insert, update, delete on public.vues to authenticated;
