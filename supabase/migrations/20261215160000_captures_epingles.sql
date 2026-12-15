-- Captures épinglées : les détails de référence (coupes d'exécution, de synthèse…) qu'on
-- veut retrouver à tout moment. Une épingle peut être placée sur la maquette (epingle_p :
-- point x, y, z dans le repère de la scène).
alter table public.captures
  add column if not exists epingle boolean not null default false,
  add column if not exists epingle_p double precision[] check (epingle_p is null or array_length(epingle_p, 1) = 3);

grant update (epingle, epingle_p) on public.captures to authenticated;
