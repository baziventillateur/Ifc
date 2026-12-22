-- Cadence des dépôts : une personne invitée (ni créatrice du projet, ni administratrice) dépose
-- au plus 3 maquettes par heure et 8 par 24 h dans un même projet. Évite la saturation.
create or replace function prive.limite_depots()
returns trigger language plpgsql security definer set search_path = '' as $$
declare moi uuid := (select auth.uid());
begin
  if moi is null or new.supprime_le is not null then
    return new;
  end if;
  if prive.est_proprietaire(new.projet_id) or (select prive.est_admin()) then
    return new;
  end if;
  if (select count(*) from public.maquettes
       where projet_id = new.projet_id and depose_par = moi and cree_le > now() - interval '1 hour') >= 3 then
    raise exception 'LIMITE_DEPOTS_HEURE' using errcode = 'P0001';
  end if;
  if (select count(*) from public.maquettes
       where projet_id = new.projet_id and depose_par = moi and cree_le > now() - interval '24 hours') >= 8 then
    raise exception 'LIMITE_DEPOTS_JOUR' using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function prive.limite_depots() from public, anon, authenticated;

drop trigger if exists limite_depots on public.maquettes;
create trigger limite_depots before insert on public.maquettes
  for each row execute function prive.limite_depots();
