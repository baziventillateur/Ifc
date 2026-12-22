-- Cloche : notifications gardées dans l'appli, par personne.
--   vue_le : la personne a ouvert la cloche (la pastille du compteur s'éteint) ;
--   lue_le : elle a touché la notification (la ligne n'est plus en gras).
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  utilisateur_id uuid not null references auth.users (id) on delete cascade,
  projet_id uuid references public.projets (id) on delete cascade,
  genre text not null check (genre in ('maquette', 'version', 'ajout')),
  donnees jsonb not null default '{}'::jsonb,
  cree_le timestamptz not null default now(),
  vue_le timestamptz,
  lue_le timestamptz
);
create index if not exists notifications_personne on public.notifications (utilisateur_id, cree_le desc);
create index if not exists notifications_projet on public.notifications (projet_id);

alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
grant update (vue_le, lue_le) on public.notifications to authenticated;

drop policy if exists notifications_lecture on public.notifications;
create policy notifications_lecture on public.notifications for select to authenticated
  using (utilisateur_id = (select auth.uid()));
drop policy if exists notifications_marquage on public.notifications;
create policy notifications_marquage on public.notifications for update to authenticated
  using (utilisateur_id = (select auth.uid())) with check (utilisateur_id = (select auth.uid()));

-- Arrivée en direct dans l'appli ouverte.
do $$ begin
  alter publication supabase_realtime add table public.notifications;
exception when duplicate_object then null; end $$;

-- Dépôt d'une maquette ou d'une version : une notification pour le créateur et chaque membre,
-- sauf la personne qui dépose. Ne bloque jamais le dépôt.
create or replace function prive.cloche_maquette()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  rang int;
  projet public.projets;
  auteur text;
  dossier text;
begin
  if new.supprime_le is not null then return new; end if;
  select * into projet from public.projets where id = new.projet_id;
  if projet.id is null then return new; end if;
  select count(*) into rang from public.maquettes where serie = new.serie and supprime_le is null;
  select coalesce(nullif(trim(prenom), ''), split_part(email, '@', 1)) into auteur from public.profils where id = new.depose_par;
  select case when p.nom is null then d.nom else p.nom || ' › ' || d.nom end into dossier
    from public.dossiers d left join public.dossiers p on p.id = d.parent_id where d.id = new.dossier_id;
  insert into public.notifications (utilisateur_id, projet_id, genre, donnees)
  select cible, new.projet_id, case when rang > 1 then 'version' else 'maquette' end,
         jsonb_build_object('maquette', new.id, 'serie', new.serie, 'nom', regexp_replace(new.nom, '\.ifc$', '', 'i'),
                            'version', greatest(rang, 1), 'par', coalesce(auteur, 'Quelqu''un'),
                            'dossier', dossier, 'projet', projet.nom)
    from (select projet.proprietaire as cible
          union select utilisateur_id from public.membres where projet_id = new.projet_id) c
   where cible is distinct from new.depose_par;
  -- Ménage : on ne garde pas plus de 90 jours.
  delete from public.notifications where projet_id = new.projet_id and cree_le < now() - interval '90 days';
  return new;
exception when others then
  return new;
end $$;
revoke all on function prive.cloche_maquette() from public, anon, authenticated;
drop trigger if exists cloche_maquette on public.maquettes;
create trigger cloche_maquette after insert on public.maquettes
  for each row execute function prive.cloche_maquette();

-- Personne ajoutée à un projet : elle le voit dans sa cloche.
create or replace function prive.cloche_membre()
returns trigger language plpgsql security definer set search_path = '' as $$
declare projet public.projets; auteur text;
begin
  select * into projet from public.projets where id = new.projet_id;
  if projet.id is null or projet.proprietaire = new.utilisateur_id then return new; end if;
  select coalesce(nullif(trim(prenom), ''), split_part(email, '@', 1)) into auteur from public.profils where id = projet.proprietaire;
  insert into public.notifications (utilisateur_id, projet_id, genre, donnees)
  values (new.utilisateur_id, new.projet_id, 'ajout', jsonb_build_object('par', coalesce(auteur, 'Quelqu''un'), 'projet', projet.nom));
  return new;
exception when others then
  return new;
end $$;
revoke all on function prive.cloche_membre() from public, anon, authenticated;
drop trigger if exists cloche_membre on public.membres;
create trigger cloche_membre after insert on public.membres
  for each row execute function prive.cloche_membre();

-- Personne retirée d'un projet : ses notifications de ce projet disparaissent avec son accès.
create or replace function prive.cloche_membre_retire()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.notifications where projet_id = old.projet_id and utilisateur_id = old.utilisateur_id;
  return old;
exception when others then
  return old;
end $$;
revoke all on function prive.cloche_membre_retire() from public, anon, authenticated;
drop trigger if exists cloche_membre_retire on public.membres;
create trigger cloche_membre_retire after delete on public.membres
  for each row execute function prive.cloche_membre_retire();
