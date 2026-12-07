-- Dossiers de maquettes (2 niveaux : dossier principal, puis lots) et versions.
-- - Le créateur du projet gère les dossiers ; toute personne du projet peut déposer une
--   maquette dans un dossier ou une nouvelle version d'une maquette.
-- - Une nouvelle version remplace la précédente, qui reste consultable (date, auteur).

create table public.dossiers (
  id uuid primary key default gen_random_uuid(),
  projet_id uuid not null references public.projets(id) on delete cascade,
  parent_id uuid references public.dossiers(id) on delete cascade,
  nom text not null check (char_length(btrim(nom)) between 1 and 60),
  ordre integer not null default 0,
  cree_le timestamptz not null default now()
);
create index dossiers_projet on public.dossiers (projet_id);
create index dossiers_parent on public.dossiers (parent_id);
alter table public.dossiers enable row level security;

create policy dossiers_lecture on public.dossiers for select to authenticated
  using (prive.acces_projet(projet_id) or (select prive.est_admin()));
create policy dossiers_creation on public.dossiers for insert to authenticated
  with check (prive.est_proprietaire(projet_id));
create policy dossiers_maj on public.dossiers for update to authenticated
  using (prive.est_proprietaire(projet_id)) with check (prive.est_proprietaire(projet_id));
create policy dossiers_suppression on public.dossiers for delete to authenticated
  using (prive.est_proprietaire(projet_id));

revoke all on public.dossiers from anon, authenticated;
grant select, delete on public.dossiers to authenticated;
grant insert (projet_id, parent_id, nom, ordre) on public.dossiers to authenticated;
grant update (nom, ordre) on public.dossiers to authenticated;

create function prive.verifier_dossier() returns trigger
language plpgsql security definer set search_path to '' as $$
declare parent public.dossiers;
begin
  if new.parent_id is not null then
    select * into parent from public.dossiers where id = new.parent_id;
    if parent.id is null or parent.projet_id <> new.projet_id or parent.parent_id is not null then
      raise exception 'DOSSIER_PARENT' using errcode = 'P0001';
    end if;
  end if;
  if (select count(*) from public.dossiers where projet_id = new.projet_id) >= 80 then
    raise exception 'LIMITE_DOSSIERS' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger verifier_dossier before insert on public.dossiers
  for each row execute function prive.verifier_dossier();

-- Maquettes : dossier, série (toutes les versions d'une même maquette) et remplacement.
alter table public.maquettes
  add column dossier_id uuid references public.dossiers(id) on delete set null,
  add column serie uuid,
  add column remplacee_le timestamptz;
update public.maquettes set serie = id;
alter table public.maquettes alter column serie set not null;
create index maquettes_serie on public.maquettes (serie);
create index maquettes_dossier on public.maquettes (dossier_id);

grant insert (dossier_id, serie) on public.maquettes to authenticated;
grant update (dossier_id) on public.maquettes to authenticated;

-- Le projet appartient-il à l'administrateur ? (ses invités y déposent de gros fichiers)
create function prive.projet_admin(p uuid) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (
    select 1 from public.projets pj join auth.users u on u.id = pj.proprietaire
    where pj.id = p and lower(u.email) = 'baziventillateur@gmail.com' and u.email_confirmed_at is not null
  );
$$;

create or replace function prive.limite_taille() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  -- 50 Mo par fichier ; 500 Mo pour l'administrateur et dans ses projets.
  if new.taille > 52428800 and not prive.est_admin() and not prive.projet_admin(new.projet_id) then
    raise exception 'TAILLE_MAX' using errcode = 'P0001';
  end if;
  return new;
end $$;

/** Taille maximale d'un fichier déposé dans ce projet par la personne connectée. */
create function public.plafond_depot(p uuid) returns bigint
language sql stable security definer set search_path to '' as $$
  select case when not prive.acces_projet(p) and not prive.est_admin() then 0
              when prive.est_admin() or prive.projet_admin(p) then 524288000 else 52428800 end;
$$;
revoke all on function public.plafond_depot(uuid) from public, anon;
grant execute on function public.plafond_depot(uuid) to authenticated;

-- Limite : 30 maquettes en cours par projet (les anciennes versions ne comptent pas, une
-- nouvelle version non plus).
create or replace function prive.limite_maquettes() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  if tg_op = 'UPDATE' and not (old.supprime_le is not null and new.supprime_le is null) then
    return new;
  end if;
  if tg_op = 'INSERT' and new.supprime_le is not null then
    return new;
  end if;
  perform 1 from public.projets where id = new.projet_id for update;
  if (select count(*) from public.maquettes
       where projet_id = new.projet_id and supprime_le is null and remplacee_le is null
         and id <> new.id and (new.serie is null or serie <> new.serie)) >= 30 then
    raise exception 'LIMITE_MAQUETTES' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Avant l'ajout : série et dossier cohérents. Une nouvelle version suit la maquette qu'elle
-- remplace (même projet, même dossier).
create function prive.preparer_maquette() returns trigger
language plpgsql security definer set search_path to '' as $$
declare precedente public.maquettes;
begin
  new.remplacee_le := null;
  if new.serie is null or new.serie = new.id then
    new.serie := new.id;
    if new.dossier_id is not null and not exists (
      select 1 from public.dossiers where id = new.dossier_id and projet_id = new.projet_id) then
      raise exception 'DOSSIER_INCONNU' using errcode = 'P0001';
    end if;
  else
    select * into precedente from public.maquettes
     where serie = new.serie and supprime_le is null order by cree_le desc limit 1;
    if precedente.id is null or precedente.projet_id <> new.projet_id then
      raise exception 'MAQUETTE_INCONNUE' using errcode = 'P0001';
    end if;
    new.dossier_id := precedente.dossier_id;
  end if;
  return new;
end $$;
create trigger preparer_maquette before insert on public.maquettes
  for each row execute function prive.preparer_maquette();

-- Après l'ajout : les versions précédentes de la série sont marquées remplacées.
create function prive.remplacer_version() returns trigger
language plpgsql security definer set search_path to '' as $$
begin
  update public.maquettes set remplacee_le = now()
   where serie = new.serie and id <> new.id and remplacee_le is null;
  return new;
end $$;
create trigger remplacer_version after insert on public.maquettes
  for each row execute function prive.remplacer_version();

-- Le créateur remet une ancienne version en version actuelle.
create function public.restaurer_version(m uuid) returns void
language plpgsql security definer set search_path to '' as $$
declare cible public.maquettes;
begin
  select * into cible from public.maquettes where id = m and supprime_le is null;
  if cible.id is null or not prive.est_proprietaire(cible.projet_id) then
    raise exception 'INTERDIT' using errcode = 'P0001';
  end if;
  update public.maquettes set remplacee_le = now() where serie = cible.serie and id <> m and remplacee_le is null;
  update public.maquettes set remplacee_le = null where id = m;
end $$;
revoke all on function public.restaurer_version(uuid) from public, anon;
grant execute on function public.restaurer_version(uuid) to authenticated;

-- Dépôt ouvert à toutes les personnes du projet (avant : le créateur seul).
drop policy maquettes_depot on public.maquettes;
create policy maquettes_depot on public.maquettes for insert to authenticated
  with check (depose_par = (select auth.uid()) and prive.acces_projet(projet_id)
              and prive.projet_du_chemin(chemin) = projet_id);

drop policy maquettes_fichiers_depot on storage.objects;
create policy maquettes_fichiers_depot on storage.objects for insert to authenticated
  with check (bucket_id = 'maquettes' and prive.acces_projet(prive.projet_du_chemin(name)));

-- Un invité peut retirer un fichier qu'il vient d'envoyer et qui n'a pas été enregistré
-- (envoi interrompu) ; jamais un fichier d'une maquette du projet.
create function prive.fichier_enregistre(chemin_fichier text) returns boolean
language sql stable security definer set search_path to '' as $$
  select exists (select 1 from public.maquettes where chemin = chemin_fichier or chemin_frag = chemin_fichier);
$$;
create policy maquettes_fichiers_retrait_envoi on storage.objects for delete to authenticated
  using (bucket_id = 'maquettes' and owner_id = (select auth.uid())::text
         and not prive.fichier_enregistre(name));
