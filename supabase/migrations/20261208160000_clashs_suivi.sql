-- Suivi des clashs d'un projet : statut et remarque, partagés entre le créateur et les
-- personnes invitées. Un clash est repéré par les identifiants IFC (GlobalId) de ses deux
-- éléments, triés et joints par « | » : il est retrouvé à chaque nouvelle détection.
create table if not exists public.clashs_suivi (
  projet_id uuid not null references public.projets(id) on delete cascade,
  cle text not null check (length(cle) between 3 and 140),
  statut text not null default 'a-traiter' check (statut in ('a-traiter', 'accepte', 'resolu')),
  remarque text not null default '' check (length(remarque) <= 2000),
  modifie_par uuid default auth.uid(),
  modifie_le timestamptz not null default now(),
  primary key (projet_id, cle)
);

alter table public.clashs_suivi enable row level security;

create policy clashs_suivi_lecture on public.clashs_suivi
  for select to authenticated
  using (prive.acces_projet(projet_id) or (select prive.est_admin()));

create policy clashs_suivi_ajout on public.clashs_suivi
  for insert to authenticated
  with check (prive.acces_projet(projet_id) and modifie_par = (select auth.uid()));

create policy clashs_suivi_changement on public.clashs_suivi
  for update to authenticated
  using (prive.acces_projet(projet_id))
  with check (prive.acces_projet(projet_id) and modifie_par = (select auth.uid()));

revoke all on public.clashs_suivi from anon, public;
-- Droits sur toute la ligne : l'enregistrement (insertion ou mise à jour en une requête)
-- réécrit aussi la clé.
grant select, insert, update on public.clashs_suivi to authenticated;
