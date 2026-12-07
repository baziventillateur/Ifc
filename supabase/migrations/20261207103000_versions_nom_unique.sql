-- Le nom reste unique parmi les maquettes en cours ; une nouvelle version peut garder le nom
-- de celle qu'elle remplace : la précédente est donc marquée remplacée AVANT l'ajout.
drop index public.maquettes_nom_actif;
create unique index maquettes_nom_actif on public.maquettes (projet_id, nom)
  where supprime_le is null and remplacee_le is null;

drop trigger remplacer_version on public.maquettes;
drop function prive.remplacer_version();

create or replace function prive.preparer_maquette() returns trigger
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
    if precedente.id is null or precedente.projet_id <> new.projet_id
       or not prive.acces_projet(new.projet_id) then
      raise exception 'MAQUETTE_INCONNUE' using errcode = 'P0001';
    end if;
    new.dossier_id := precedente.dossier_id;
    update public.maquettes set remplacee_le = now() where serie = new.serie and remplacee_le is null;
  end if;
  return new;
end $$;
