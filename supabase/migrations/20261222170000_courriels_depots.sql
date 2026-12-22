-- E-mails de dépôt (fonction « notifications ») :
-- 1. l'événement « maquette » transmet l'identifiant de la maquette → e-mail au créateur du projet ;
-- 2. chaque lundi matin, récapitulatif des dépôts de la semaine aux membres de chaque projet.
create or replace function prive.notifier_maquette()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform prive.notifier('maquette', jsonb_build_object(
    'projet', new.projet_id, 'nom', new.nom, 'par', new.depose_par, 'id', new.id));
  return new;
end;
$$;

create or replace function prive.recap_depots()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform prive.notifier('recap', '{}'::jsonb);
end;
$$;
revoke all on function prive.recap_depots() from public, anon, authenticated;

-- Lundi 7 h 23 UTC (8 h 23 à Paris en hiver, 9 h 23 en été).
select cron.unschedule('nexbim-recap-depots') where exists (select 1 from cron.job where jobname = 'nexbim-recap-depots');
select cron.schedule('nexbim-recap-depots', '23 7 * * 1', 'select prive.recap_depots()');
