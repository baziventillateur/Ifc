-- Maquettes que chaque personne a choisi de charger dans un projet (gestionnaire de
-- maquettes) : { "<série>": "<identifiant de la version chargée>" }. Mémorisé sur le compte.
create table public.choix_maquettes (
  projet_id uuid not null references public.projets(id) on delete cascade,
  utilisateur_id uuid not null default auth.uid() references public.profils(id) on delete cascade,
  choix jsonb not null default '{}'::jsonb check (jsonb_typeof(choix) = 'object' and pg_column_size(choix) < 20000),
  maj_le timestamptz not null default now(),
  primary key (projet_id, utilisateur_id)
);
alter table public.choix_maquettes enable row level security;
create policy choix_lecture on public.choix_maquettes for select to authenticated
  using (utilisateur_id = (select auth.uid()));
create policy choix_ajout on public.choix_maquettes for insert to authenticated
  with check (utilisateur_id = (select auth.uid()) and prive.acces_projet(projet_id));
create policy choix_maj on public.choix_maquettes for update to authenticated
  using (utilisateur_id = (select auth.uid())) with check (utilisateur_id = (select auth.uid()) and prive.acces_projet(projet_id));
create policy choix_retrait on public.choix_maquettes for delete to authenticated
  using (utilisateur_id = (select auth.uid()));
revoke all on public.choix_maquettes from anon, authenticated;
grant select, delete on public.choix_maquettes to authenticated;
grant insert (projet_id, choix, maj_le) on public.choix_maquettes to authenticated;
grant update (choix, maj_le) on public.choix_maquettes to authenticated;
