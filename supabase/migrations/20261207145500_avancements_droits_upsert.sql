-- Marquer un élément (insertion ou changement d'état en une requête) réécrit aussi la clé :
-- le droit de mise à jour doit couvrir projet_id et guid. Les règles d'accès restent celles
-- de la politique « avancements_changer » (personnes du projet seulement).
grant update (projet_id, guid) on public.avancements to authenticated;
