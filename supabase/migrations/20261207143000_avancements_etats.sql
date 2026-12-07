-- Suivi de l'avancement : deux états (en cours, réalisé). La date et l'auteur sont ceux du
-- dernier changement d'état.
alter table public.avancements
  add column etat text not null default 'realise' check (etat in ('en_cours', 'realise'));
grant insert (etat) on public.avancements to authenticated;
grant update (etat, realise_le, realise_par) on public.avancements to authenticated;
create policy avancements_changer on public.avancements for update to authenticated
  using (prive.acces_projet(projet_id))
  with check (prive.acces_projet(projet_id) and realise_par = (select auth.uid()));
