-- Suite de roles_acces : contrôles ajoutés après relecture.
-- 1. Chacun peut relire le fichier qu'il vient d'envoyer (nécessaire pour l'effacer si le dépôt échoue).
alter policy maquettes_fichiers_lecture on storage.objects
  using (bucket_id = 'maquettes'
         and (prive.peut_lire_fichier(name)
              or (owner_id = (select auth.uid())::text and prive.acces_projet(prive.projet_du_chemin(name)))
              or (select prive.est_admin())));

-- 2. Un sous-traitant autorisé à déposer doit avoir au moins un dossier du projet.
create or replace function prive.verifier_acces()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role = 'sous_traitant' and new.peut_deposer and cardinality(new.dossiers) = 0 then
    raise exception 'DOSSIERS_REQUIS' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function prive.verifier_acces() from public, anon, authenticated;
create or replace trigger verifier_acces before update of role, peut_deposer, dossiers on public.membres
  for each row execute function prive.verifier_acces();
create or replace trigger verifier_acces before update of role, peut_deposer, dossiers on public.invitations
  for each row execute function prive.verifier_acces();
