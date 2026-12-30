-- Rôles des personnes d'un projet, choisis par son créateur :
--   collaborateur  : consulte, télécharge les IFC, dépose dans tous les dossiers (règle d'avant,
--                    gardée pour toutes les personnes déjà invitées) ;
--   sous_traitant  : consulte ; télécharge les IFC et dépose seulement si le créateur l'autorise,
--                    et seulement dans les dossiers qu'il a choisis (sous-dossiers compris).
-- Tout est vérifié ici : masquer un bouton dans l'appli ne suffit pas.
alter table public.membres
  add column if not exists role text not null default 'collaborateur' check (role in ('collaborateur', 'sous_traitant')),
  add column if not exists societe text not null default '' check (char_length(societe) <= 80),
  add column if not exists peut_telecharger boolean not null default true,
  add column if not exists peut_deposer boolean not null default true,
  add column if not exists dossiers uuid[] not null default '{}' check (cardinality(dossiers) <= 60);
alter table public.invitations
  add column if not exists role text not null default 'collaborateur' check (role in ('collaborateur', 'sous_traitant')),
  add column if not exists societe text not null default '' check (char_length(societe) <= 80),
  add column if not exists peut_telecharger boolean not null default true,
  add column if not exists peut_deposer boolean not null default true,
  add column if not exists dossiers uuid[] not null default '{}' check (cardinality(dossiers) <= 60);

-- À l'inscription (prive.nouvel_utilisateur), les droits prévus dans l'invitation sont repris.
create or replace function prive.reprendre_acces()
returns trigger language plpgsql security definer set search_path = '' as $$
declare i public.invitations;
begin
  select v.* into i from public.invitations v join public.profils p on p.email = v.email
   where v.projet_id = new.projet_id and p.id = new.utilisateur_id limit 1;
  if i.projet_id is not null then
    new.role := i.role;
    new.societe := i.societe;
    new.peut_telecharger := i.peut_telecharger;
    new.peut_deposer := i.peut_deposer;
    new.dossiers := i.dossiers;
  end if;
  return new;
end $$;
revoke all on function prive.reprendre_acces() from public, anon, authenticated;
create or replace trigger reprendre_acces before insert on public.membres
  for each row execute function prive.reprendre_acces();

/* Dépôt autorisé dans ce dossier (null : « Non classée ») ? */
create or replace function prive.peut_deposer(p uuid, dossier uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.projets where id = p and proprietaire = (select auth.uid()))
      or exists (
        select 1 from public.membres m
         where m.projet_id = p and m.utilisateur_id = (select auth.uid())
           and (m.role = 'collaborateur'
                or (m.peut_deposer and dossier is not null
                    and (dossier = any (m.dossiers)
                         or exists (select 1 from public.dossiers d where d.id = dossier and d.parent_id = any (m.dossiers))))));
$$;
/* Dépôt autorisé quelque part dans le projet (envoi du fichier, avant son enregistrement) ? */
create or replace function prive.peut_envoyer(p uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.projets where id = p and proprietaire = (select auth.uid()))
      or exists (select 1 from public.membres m where m.projet_id = p and m.utilisateur_id = (select auth.uid())
                    and (m.role = 'collaborateur' or (m.peut_deposer and cardinality(m.dossiers) > 0)));
$$;
/* Lecture d'un fichier : la version d'affichage (.frag) pour tous ; l'IFC selon le droit de
   télécharger, sauf si c'est le seul fichier disponible pour afficher la maquette. */
create or replace function prive.peut_lire_fichier(fichier text)
returns boolean language sql stable security definer set search_path = '' as $$
  select prive.acces_projet(prive.projet_du_chemin(fichier))
     and (fichier like '%.frag'
          or not exists (select 1 from public.membres m
                          where m.projet_id = prive.projet_du_chemin(fichier) and m.utilisateur_id = (select auth.uid())
                            and m.role = 'sous_traitant' and not m.peut_telecharger)
          or exists (select 1 from public.maquettes q where q.chemin = fichier
                        and (q.chemin_frag is null or q.depose_par = (select auth.uid()))));
$$;
revoke all on function prive.peut_deposer(uuid, uuid), prive.peut_envoyer(uuid), prive.peut_lire_fichier(text) from public, anon;
grant execute on function prive.peut_deposer(uuid, uuid), prive.peut_envoyer(uuid), prive.peut_lire_fichier(text) to authenticated, service_role;

alter policy maquettes_fichiers_lecture on storage.objects
  using (bucket_id = 'maquettes' and (prive.peut_lire_fichier(name) or (select prive.est_admin())));
alter policy maquettes_fichiers_depot on storage.objects
  with check (bucket_id = 'maquettes' and prive.peut_envoyer(prive.projet_du_chemin(name)));

-- Après preparer_maquette (ordre alphabétique) : pour une nouvelle version, le dossier est déjà
-- celui de la maquette remplacée.
create or replace function prive.verifier_depot()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null and not prive.peut_deposer(new.projet_id, new.dossier_id) then
    raise exception 'DEPOT_INTERDIT' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function prive.verifier_depot() from public, anon, authenticated;
create or replace trigger verifier_depot before insert on public.maquettes
  for each row execute function prive.verifier_depot();

/* Le créateur du projet règle les droits d'une personne (membre, ou invitation par e-mail). */
create or replace function public.definir_acces(
  p uuid, personne uuid, adresse text, nouveau_role text, nom_societe text, telecharger boolean, deposer boolean, dossiers_permis uuid[])
returns void language plpgsql security definer set search_path = '' as $$
declare permis uuid[]; n int;
begin
  if not prive.est_proprietaire(p) then raise exception 'INTERDIT' using errcode = '42501'; end if;
  if nouveau_role is null or nouveau_role not in ('collaborateur', 'sous_traitant') then
    raise exception 'ROLE_INCONNU' using errcode = 'P0001';
  end if;
  select coalesce(array_agg(d.id), '{}') into permis from public.dossiers d
   where d.projet_id = p and nouveau_role = 'sous_traitant' and deposer and d.id = any (coalesce(dossiers_permis, '{}'));
  if personne is not null then
    update public.membres set role = nouveau_role, societe = left(trim(coalesce(nom_societe, '')), 80),
           peut_telecharger = nouveau_role = 'collaborateur' or coalesce(telecharger, false),
           peut_deposer = nouveau_role = 'collaborateur' or coalesce(deposer, false), dossiers = permis
     where projet_id = p and utilisateur_id = personne;
  else
    update public.invitations set role = nouveau_role, societe = left(trim(coalesce(nom_societe, '')), 80),
           peut_telecharger = nouveau_role = 'collaborateur' or coalesce(telecharger, false),
           peut_deposer = nouveau_role = 'collaborateur' or coalesce(deposer, false), dossiers = permis
     where projet_id = p and email = lower(trim(adresse));
  end if;
  get diagnostics n = row_count;
  if n = 0 then raise exception 'PERSONNE_INCONNUE' using errcode = 'P0001'; end if;
end $$;
revoke all on function public.definir_acces(uuid, uuid, text, text, text, boolean, boolean, uuid[]) from public, anon;
grant execute on function public.definir_acces(uuid, uuid, text, text, text, boolean, boolean, uuid[]) to authenticated;

/* Personnes du projet avec leurs droits. Rôle et société : visibles de tous ; le détail des
   droits : du créateur, et de la personne elle-même. */
create or replace function public.personnes_et_acces(p uuid)
returns table (utilisateur_id uuid, email text, prenom text, role text, acces text, societe text,
               peut_telecharger boolean, peut_deposer boolean, dossiers uuid[])
language sql stable security definer set search_path = '' as $$
  select pr.id, pr.email, pr.prenom, 'createur', null, '', true, true, null::uuid[]
    from public.projets pj join public.profils pr on pr.id = pj.proprietaire
   where pj.id = p and (prive.acces_projet(p) or prive.est_admin())
  union all
  select pr.id, pr.email, pr.prenom, 'invite', m.role, m.societe,
         case when v.oui then m.peut_telecharger end, case when v.oui then m.peut_deposer end, case when v.oui then m.dossiers end
    from public.membres m join public.profils pr on pr.id = m.utilisateur_id
    cross join lateral (select prive.est_proprietaire(p) or prive.est_admin() or m.utilisateur_id = (select auth.uid()) as oui) v
   where m.projet_id = p and (prive.acces_projet(p) or prive.est_admin())
  union all
  select null, i.email, '', 'en_attente', i.role, i.societe, i.peut_telecharger, i.peut_deposer, i.dossiers
    from public.invitations i
   where i.projet_id = p and (prive.est_proprietaire(p) or prive.est_admin());
$$;
revoke all on function public.personnes_et_acces(uuid) from public, anon;
grant execute on function public.personnes_et_acces(uuid) to authenticated;
