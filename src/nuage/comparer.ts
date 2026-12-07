// Comparaison de deux versions d'une maquette, élément par élément (identifiant IFC) :
// ajoutés (vert), supprimés (rouge, montrés depuis l'ancienne version), modifiés (bleu :
// même identifiant, mais place ou encombrement différents). Le reste passe en fantôme.
import { bouton, cadrer, cree } from "../noyau";
import { maquettes } from "../registre";
import { boiteDe, definirCouche, definirMasquesCompares, retirerCouche, STYLES, type Ids } from "../apparence";
import { afficherMaquettes } from "../maquettes";

type Releve = { ids: number[]; parGuid: Map<string, { id: number; cle: string }> };

/** Identifiant IFC et encombrement (au centimètre) de chaque élément dessiné d'une maquette. */
async function relever(idMaquette: string): Promise<Releve> {
  const m = maquettes.get(idMaquette);
  if (!m) throw new Error(`Maquette absente : ${idMaquette}`);
  const ids = await m.modele.getItemsIdsWithGeometry();
  const [guids, boites] = await Promise.all([m.modele.getGuidsByLocalIds(ids), m.modele.getBoxes(ids)]);
  const parGuid = new Map<string, { id: number; cle: string }>();
  const r = (v: number) => Math.round(v * 100);
  ids.forEach((id, i) => {
    const g = guids[i];
    const b = boites[i];
    if (!g) return;
    const cle = b && !b.isEmpty() ? [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map(r).join(",") : "";
    parGuid.set(g, { id, cle });
  });
  return { ids, parGuid };
}

const barre = cree("div", "comparaison");
barre.hidden = true;
document.body.append(barre);
let terminer: (() => Promise<void>) | null = null;

export const comparaisonEnCours = () => terminer !== null;
export async function terminerComparaison() {
  await terminer?.();
}

/**
 * Compare l'ancienne version (déjà ouverte sous « ancienne ») à l'actuelle. « fin » est
 * appelé quand on termine (pour refermer l'ancienne version).
 */
export async function comparer(ancienne: string, actuelle: string, libelle: string, fin: () => Promise<void>) {
  await terminerComparaison();
  const [avant, apres] = await Promise.all([relever(ancienne), relever(actuelle)]);
  const ajoutes = new Set<number>();
  const modifies = new Set<number>();
  const supprimes = new Set<number>();
  for (const [g, e] of apres.parGuid) {
    const a = avant.parGuid.get(g);
    if (!a) ajoutes.add(e.id);
    else if (a.cle !== e.cle) modifies.add(e.id);
  }
  for (const [g, e] of avant.parGuid) if (!apres.parGuid.has(g)) supprimes.add(e.id);

  // De l'ancienne version, on ne montre que ce qui a disparu.
  await afficherMaquettes([ancienne, actuelle], true);
  await definirMasquesCompares(new Map([[ancienne, new Set(avant.ids.filter((id) => !supprimes.has(id)))]]));
  const groupes: { nom: string; texte: string; style: (typeof STYLES)[keyof typeof STYLES]; ids: Ids; n: number }[] = [
    { nom: "cmp-ajoute", texte: "ajouté", style: STYLES.ajoute, ids: new Map([[actuelle, ajoutes]]), n: ajoutes.size },
    { nom: "cmp-modifie", texte: "modifié", style: STYLES.modifie, ids: new Map([[actuelle, modifies]]), n: modifies.size },
    { nom: "cmp-supprime", texte: "supprimé", style: STYLES.supprime, ids: new Map([[ancienne, supprimes]]), n: supprimes.size },
  ];
  for (const g of groupes) await definirCouche(g.nom, g.style, g.n ? g.ids : null, true);

  terminer = async () => {
    terminer = null;
    barre.hidden = true;
    for (const g of groupes) await retirerCouche(g.nom);
    await definirMasquesCompares(null);
    await fin();
  };

  barre.replaceChildren(cree("strong", "", libelle));
  const total = ajoutes.size + modifies.size + supprimes.size;
  if (!total) barre.append(cree("span", "", "Aucune différence de géométrie."));
  for (const g of groupes) {
    if (!g.n) continue;
    const b = bouton("comparaison-puce " + g.nom, `${g.n} ${g.texte}${g.n > 1 ? "s" : ""}`, async () => cadrer(await boiteDe(g.ids)), "Cadrer la vue sur ces éléments");
    barre.append(b);
  }
  barre.append(bouton("btn", "Terminer", () => void terminerComparaison(), "Quitter la comparaison"));
  barre.hidden = false;
  const tout: Ids = new Map([
    [actuelle, new Set([...ajoutes, ...modifies])],
    [ancienne, supprimes],
  ]);
  if (total) await cadrer(await boiteDe(tout));
  return { ajoutes: ajoutes.size, modifies: modifies.size, supprimes: supprimes.size };
}
