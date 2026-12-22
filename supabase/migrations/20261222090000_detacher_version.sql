-- Une maquette déposée par erreur comme « nouvelle version » d'une autre : le créateur du projet
-- la détache. Elle devient une maquette à part entière, rangée dans le dossier choisi.
create or replace function public.detacher_version(m uuid, dossier uuid default null)
returns void
language plpgsql
security definer
set search_path to ''
as $$
declare
  cible public.maquettes;
  suivante uuid;
  serie_restante uuid;
  actuelle uuid;
  nouveau_nom text;
begin
  select * into cible from public.maquettes where id = m and supprime_le is null;
  if cible.id is null or not prive.est_proprietaire(cible.projet_id) then
    raise exception 'INTERDIT' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.maquettes where serie = cible.serie and id <> m and supprime_le is null) then
    raise exception 'SEULE' using errcode = 'P0001';
  end if;
  if dossier is not null and not exists (select 1 from public.dossiers where id = dossier and projet_id = cible.projet_id) then
    raise exception 'DOSSIER' using errcode = 'P0001';
  end if;
  -- Elle était la version actuelle : la plus récente des autres reprend ce rôle.
  if cible.remplacee_le is null then
    select id into suivante from public.maquettes
      where serie = cible.serie and id <> m and supprime_le is null order by cree_le desc limit 1;
    update public.maquettes set remplacee_le = now() where id = m;
    update public.maquettes set remplacee_le = null where id = suivante;
  end if;
  -- Deux maquettes actives ne peuvent pas porter le même nom dans un projet.
  nouveau_nom := cible.nom;
  if exists (select 1 from public.maquettes where projet_id = cible.projet_id and nom = nouveau_nom and id <> m and supprime_le is null and remplacee_le is null) then
    nouveau_nom := regexp_replace(cible.nom, '(\.ifc)?$', ' (détachée)\1', 'i');
  end if;
  -- La série d'origine change d'identifiant si la maquette détachée le portait.
  serie_restante := cible.serie;
  if cible.serie = m then
    select id into serie_restante from public.maquettes where serie = cible.serie and id <> m order by cree_le limit 1;
    update public.maquettes set serie = serie_restante where serie = cible.serie and id <> m;
  end if;
  update public.maquettes set serie = m, dossier_id = dossier, remplacee_le = null, nom = nouveau_nom where id = m;
  -- Choix de chacun (série → version chargée) : ils suivent la série restante ; qui avait choisi
  -- la maquette détachée retrouve la version actuelle de cette série.
  select id into actuelle from public.maquettes where serie = serie_restante and supprime_le is null and remplacee_le is null limit 1;
  update public.choix_maquettes c
    set choix = (c.choix - cible.serie::text)
      || jsonb_build_object(serie_restante::text, case when c.choix ->> cible.serie::text = m::text then actuelle::text else c.choix ->> cible.serie::text end)
    where c.projet_id = cible.projet_id and c.choix ? cible.serie::text;
end $$;

revoke all on function public.detacher_version(uuid, uuid) from public, anon;
grant execute on function public.detacher_version(uuid, uuid) to authenticated;
