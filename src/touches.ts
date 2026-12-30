// Aide « Touches », comme l'écran des commandes d'un jeu vidéo : tous les raccourcis du
// clavier et de la souris, dessinés en touches. Bouton ⌨ en haut à droite, ou touche « ? ».
import { alerte, bouton, cree } from "./noyau";

type Ligne = [touches: (string | string[])[], action: string];

const t = (texte: string, classe = "") => cree("kbd", "touche " + classe, texte);

/** Pavé de quatre touches en T inversé (ZQSD, flèches). */
function pave(haut: string, gauche: string, bas: string, droite: string) {
  const p = cree("span", "touches-pave");
  const h = cree("span", "touches-pave-haut");
  h.append(t(haut));
  const b = cree("span", "touches-pave-bas");
  b.append(t(gauche), t(bas), t(droite));
  p.append(h, b);
  return p;
}

function lignes(liste: Ligne[]) {
  const corps = cree("div", "touches-lignes");
  for (const [touches, action] of liste) {
    const l = cree("div", "touches-ligne");
    const k = cree("span", "touches-combi");
    touches.forEach((x, i) => {
      if (i) k.append(cree("span", "touches-ou", "ou"));
      const combi = Array.isArray(x) ? x : [x];
      combi.forEach((c, j) => {
        if (j) k.append(cree("span", "touches-plus", "+"));
        k.append(c.startsWith("🖱") ? cree("span", "touches-souris", c.slice(2).trim()) : t(c, c.length > 3 ? "large" : ""));
      });
    });
    l.append(k, cree("span", "touches-action", action));
    corps.append(l);
  }
  return corps;
}

function bloc(titre: string, ...contenu: HTMLElement[]) {
  const b = cree("section", "touches-bloc");
  b.append(cree("h3", "", titre), ...contenu);
  return b;
}

let ouverte: HTMLElement | null = null;

export function basculerTouches() {
  if (ouverte) return fermer();
  const fond = cree("div", "touches-fond");
  const boite = cree("div", "touches-boite");
  boite.setAttribute("role", "dialog");
  boite.setAttribute("aria-label", "Touches et raccourcis");
  const entete = cree("div", "touches-entete");
  entete.append(cree("strong", "", "Touches et raccourcis"), bouton("fermer", "✕", fermer, "Fermer (Échap)"));

  const paves = cree("div", "touches-paves");
  const colonne = (el: HTMLElement, texte: string) => {
    const c = cree("div", "touches-colonne");
    c.append(el, cree("span", "", texte));
    return c;
  };
  paves.append(colonne(pave("Z", "Q", "S", "D"), "Avancer, reculer, pas de côté"), colonne(pave("↑", "←", "↓", "→"), "Tourner la tête"));

  const grille = cree("div", "touches-grille");
  grille.append(
    bloc(
      "Se déplacer",
      paves,
      lignes([
        [["Espace"], "Monter"],
        [["C"], "Descendre"],
        [["Maj"], "Aller plus vite (à maintenir)"],
        [["O"], "Perspective ou vue orthogonale"],
        [["1", "2", "3"], "Vue en perspective, dessus, dessous"],
        [["4", "5", "6", "7"], "Façades : avant, arrière, gauche, droite"],
      ]),
    ),
    bloc(
      "Mesure",
      lignes([
        [["↑", "↓"], "Après le 1er point : cote verticale"],
        [["←", "→"], "Après le 1er point : cote horizontale"],
        [["Échap"], "Annuler le point, puis revenir à Sélection"],
      ]),
    ),
    bloc(
      "Souris",
      lignes([
        [["🖱 Clic gauche + glisser"], "Tourner autour de la maquette"],
        [["🖱 Clic droit + glisser"], "Regarder autour de soi, sur place"],
        [["🖱 Molette"], "Avancer ou reculer (zoom)"],
        [["🖱 Bouton de la molette + glisser"], "Déplacer la vue"],
        [["🖱 Clic"], "Sélectionner un élément"],
      ]),
    ),
    bloc(
      "Sélection",
      lignes([
        [[["Ctrl", "🖱 clic"]], "Ajouter à la sélection"],
        [[["Maj", "🖱 glisser"]], "Sélectionner dans un cadre"],
        [["H", "Suppr"], "Masquer la sélection"],
        [["I"], "Isoler la sélection"],
        [[["Maj", "H"]], "Tout réafficher"],
        [["Échap"], "Désélectionner, ou quitter l'outil en cours"],
        [[["Ctrl", "Z"]], "Annuler"],
        [[["Ctrl", "Y"]], "Rétablir"],
      ]),
    ),
    bloc(
      "🎮 Mode jeu (visite)",
      cree("p", "touches-note", "Mêmes touches pour marcher et regarder, avec en plus le sol, les sauts d'étage et les sons."),
      lignes([
        [["Maj", "Z Z"], "Courir"],
        [["Espace", "E"], "Sauter à l'étage au-dessus"],
        [["C", "A"], "Descendre à l'étage en dessous"],
        [["G"], "Anti-gravité : voler librement"],
        [["M"], "Ouvrir ou fermer le plan"],
        [["Échap"], "Quitter la visite"],
      ]),
    ),
  );
  const pied = cree("div", "touches-pied", "Touche « ? » pour rouvrir cette aide à tout moment.");
  boite.append(entete, grille, pied);
  fond.append(boite);
  fond.addEventListener("pointerdown", (e) => {
    if (e.target === fond) fermer();
  });
  document.body.append(fond);
  ouverte = fond;
}

function fermer() {
  ouverte?.remove();
  ouverte = null;
}

window.addEventListener(
  "keydown",
  (e) => {
    if (ouverte && e.key === "Escape") {
      e.stopImmediatePropagation();
      return fermer();
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== "?" && e.key !== "F1") return;
    const cible = e.target as HTMLElement | null;
    if (cible?.closest("input, textarea, select, [contenteditable]")) return;
    e.preventDefault();
    basculerTouches();
  },
  true,
);

const btn = bouton("btn-touches", "", basculerTouches, "Touches et raccourcis ( ? )");
btn.setAttribute("aria-label", "Touches et raccourcis");
btn.innerHTML =
  '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2.5"/><path d="M6.5 10h.01M10 10h.01M13.5 10h.01M17 10h.01M7 14h10"/></svg>';
document.getElementById("btn-visite")?.before(btn);

// Première fois sur ordinateur : on signale l'aide, une seule fois.
const CLE = "nexbim-touches-vues";
try {
  if (matchMedia("(hover: hover) and (min-width: 820px)").matches && !localStorage.getItem(CLE)) {
    localStorage.setItem(CLE, "1");
    setTimeout(() => alerte("Au clavier : ZQSD pour se déplacer, flèches pour regarder, Espace et C pour monter et descendre. Touche « ? » : tous les raccourcis.", 9000), 6000);
  }
} catch {
  // Sans stockage : pas de rappel.
}
