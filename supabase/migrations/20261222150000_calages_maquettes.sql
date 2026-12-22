-- Calage d'une maquette mal géoréférencée : rotation autour de la verticale puis déplacement,
-- appliqués à l'affichage (le fichier IFC n'est pas modifié). Un calage par série : il vaut
-- pour toutes les versions de la maquette et pour toutes les personnes du projet.
create table if not exists public.calages (
  projet_id uuid not null references public.projets(id) on delete cascade,
  serie uuid not null,
  angle double precision not null default 0,
  tx double precision not null default 0,
  ty double precision not null default 0,
  tz double precision not null default 0,
  par uuid default auth.uid(),
  le timestamptz not null default now(),
  primary key (projet_id, serie)
);

alter table public.calages enable row level security;

create policy calages_lecture on public.calages
  for select to authenticated
  using (prive.acces_projet(projet_id) or (select prive.est_admin()));

create policy calages_ajout on public.calages
  for insert to authenticated
  with check (prive.est_proprietaire(projet_id));

create policy calages_changement on public.calages
  for update to authenticated
  using (prive.est_proprietaire(projet_id))
  with check (prive.est_proprietaire(projet_id));

create policy calages_suppression on public.calages
  for delete to authenticated
  using (prive.est_proprietaire(projet_id));

revoke all on public.calages from anon, public;
grant select, insert, update, delete on public.calages to authenticated;
