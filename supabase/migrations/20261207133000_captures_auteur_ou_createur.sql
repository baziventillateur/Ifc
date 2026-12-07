-- Captures : toutes les personnes du projet les voient ; seuls l'auteur et le créateur du
-- projet les modifient (message, statut, annotation) ou les suppriment.
drop policy captures_maj on public.captures;
create policy captures_maj on public.captures for update to authenticated
  using (prive.acces_projet(projet_id) and (auteur = (select auth.uid()) or prive.est_proprietaire(projet_id)))
  with check (prive.acces_projet(projet_id) and (auteur = (select auth.uid()) or prive.est_proprietaire(projet_id)));

create function prive.capture_modifiable(chemin_fichier text) returns boolean
language plpgsql stable security definer set search_path to '' as $$
declare p uuid := prive.projet_du_chemin(chemin_fichier); c uuid; a uuid;
begin
  if p is null or not prive.acces_projet(p) then return false; end if;
  if prive.est_proprietaire(p) then return true; end if;
  begin
    c := split_part(split_part(split_part(chemin_fichier, '/', 2), '.', 1), '_', 1)::uuid;
  exception when others then return false;
  end;
  select auteur into a from public.captures where id = c;
  return not found or a = (select auth.uid());
end $$;

drop policy captures_fichiers_maj on storage.objects;
create policy captures_fichiers_maj on storage.objects for update to authenticated
  using (bucket_id = 'captures' and prive.capture_modifiable(name))
  with check (bucket_id = 'captures' and prive.capture_modifiable(name));
drop policy captures_fichiers_suppression on storage.objects;
create policy captures_fichiers_suppression on storage.objects for delete to authenticated
  using (bucket_id = 'captures' and prive.capture_modifiable(name));
