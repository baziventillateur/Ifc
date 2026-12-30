// Point d'entrée : commandes de la barre du haut, outils, démarrage.
import { el, fragments, lanceur, monde } from "./noyau";
import { maquettes } from "./registre";
import "./theme";
import { recadrer } from "./maquettes";
import { attendreSession } from "./nuage/compte";
import { demanderDepot, demarrerNuage, deposer, suisCreateur } from "./nuage/projets";
import "./fiche";
import "./pivot";
import "./navigation";
import "./visite";
import "./captures";
import "./mise-a-jour";
import "./boutons-historique";

// Outils, dans l'ordre de la barre.
import "./selection";
import "./menu-selection";
import "./outils/coupe";
import "./outils/vues";
import "./nuage/cloche";
import "./outils/mesure";
import "./outils/filtres";
import "./outils/recherche";
import "./outils/quantites";
import "./outils/clashs";
import "./outils/modifier";
import "./ajouts";
import "./reglages-app";
import "./outils/remarques";
import "./outils/assistant";
import "./outils/styles";
import "./touches";
import "./zoom-ortho";
import "./points-de-vue";

const champFichier = el<HTMLInputElement>("fichier");
const depot = el("depot");
const aide = el("aide");

el("btn-ajouter").addEventListener("click", () => {
  if (!demanderDepot()) return;
  // Plusieurs fichiers d'un coup : réservé au créateur du projet.
  champFichier.multiple = suisCreateur();
  champFichier.click();
});
el("btn-recadrer").addEventListener("click", () => void recadrer());

champFichier.addEventListener("change", () => {
  const fichiers = [...(champFichier.files ?? [])];
  champFichier.value = "";
  if (fichiers.length > 0) void deposer(fichiers);
});

window.addEventListener("dragover", (e) => {
  e.preventDefault();
  depot.classList.add("actif");
});
window.addEventListener("dragleave", (e) => {
  if (e.relatedTarget === null) depot.classList.remove("actif");
});
window.addEventListener("drop", (e) => {
  e.preventDefault();
  depot.classList.remove("actif");
  const fichiers = [...(e.dataTransfer?.files ?? [])];
  if (fichiers.length > 0) void deposer(fichiers);
});

window.setTimeout(() => aide.classList.add("cache"), 9000);

async function demarrer() {
  await demarrerNuage(await attendreSession());
}
void demarrer();

if (import.meta.env.DEV) {
  (window as any).__visio = { fragments, monde, maquettes, lanceur };
  import("./apparence").then((a) => ((window as any).__visio.apparence = a));
  import("./niveaux").then((n) => ((window as any).__visio.niveaux = n));
  import("./effets").then((e) => ((window as any).__visio.effets = e));
}
