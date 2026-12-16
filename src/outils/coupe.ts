// Plans de coupe. L'outil s'ouvre sur les ciseaux : le curseur devient des ciseaux et
// un clic sur une face pose tout de suite la coupe, alignée sur elle ; la poignée ✂ la
// déplace perpendiculairement à la face. Les coupes horizontale (par niveau) et
// verticale (selon X ou Y) sont rangées dans « Autres coupes ».
import { completerTir } from "../deplacements";
import { jouerBruitage } from "../sons";
import * as THREE from "three";
import { alerte, bouton, cree, demanderConfirmation, el, lanceur, monde, nombre, rafraichir, versIfc } from "../noyau";
import { definirModeClic } from "../fiche";
import { changement, visibles } from "../registre";
import { solsDesNiveaux } from "../niveaux";
import { enregistrerOutil, marquerOutil } from "./panneau";
import { enregistrerEtat } from "../etat-vue";
import { annuler, noter } from "../historique";
import { curseur, interrupteur, note, puces, titreSection } from "./ui";

const planH = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);
const planV = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
const etat = {
  h: { actif: false, y: 0 },
  v: { actif: false, axe: "x" as "x" | "y", pos: 0, inverse: false },
};

function bornes() {
  const b = new THREE.Box3();
  for (const m of visibles()) b.union(m.modele.box);
  return b;
}

// --- Coupe sur une face -----------------------------------------------------------------

// Icône ciseaux (barre d'outils) et curseur ciseaux (clic au centre, à la croisée).
const TRAITS_CISEAUX =
  '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.12 15.88M14.47 14.48 20 20M8.12 8.12 12 12"/>';
export const ICONE_CISEAUX = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${TRAITS_CISEAUX}</svg>`;
const CURSEUR_CISEAUX = `url("data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30" viewBox="-1 -1 26 26" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#111" stroke-width="4.2">${TRAITS_CISEAUX}</g><g stroke="#fff" stroke-width="2">${TRAITS_CISEAUX}</g><circle cx="12" cy="12" r="1.6" fill="#ff8c1a" stroke="none"/></svg>`,
)}") 15 15, crosshair`;

// Coupes posées sur des faces : autant qu'on veut, elles s'additionnent (chacune retire sa
// part de la maquette). Chaque coupe a sa poignée ✂ dans la vue.
type CoupeFace = {
  /** Point de la face touchée et normale tournée vers la partie gardée. */
  origine: THREE.Vector3;
  normale: THREE.Vector3;
  decalage: number;
  plan: THREE.Plane;
  poignee: HTMLButtonElement;
  valeur: HTMLSpanElement;
  trait: SVGLineElement;
  /** Numéro donné à la pose : il ne change pas quand une autre coupe est supprimée. */
  numero: number;
  /** Sa ligne dans le panneau (pour la désigner au survol de la poignée). */
  ligne?: HTMLElement;
};
const tactile = () => window.matchMedia("(pointer: coarse)").matches;
const toucher = () => (tactile() ? "Touchez" : "Cliquez sur");

/** Note une action sur les coupes dans l'historique : Ctrl+Z la défait, Ctrl+Y la refait. */
async function avecAnnulation(libelle: string, action: () => unknown, avant = etatCoupes()) {
  await action();
  const apres = etatCoupes();
  if (JSON.stringify(avant) === JSON.stringify(apres)) return;
  noter({ libelle, annuler: () => appliquerEtatCoupes(avant), refaire: () => appliquerEtatCoupes(apres) });
}
const faces: CoupeFace[] = [];
/** Au-delà, la vue devient illisible et le rendu ralentit. */
const MAX_COUPES = 12;
let majFace: () => void = () => {};

const calque = el("etiquettes");
const SVG = "http://www.w3.org/2000/svg";
const axePoignee = document.createElementNS(SVG, "svg");
axePoignee.classList.add("dessin-cotes");
calque.append(axePoignee);

const ancre = (c: CoupeFace) => c.origine.clone().addScaledVector(c.normale, c.decalage);

function ecran(p: THREE.Vector3) {
  const v = p.clone().project(monde.camera.three);
  if (v.z > 1 || v.z < -1) return null;
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}

/** Direction de la normale à l'écran (vecteur unitaire) et pixels par mètre. */
function directionEcran(c: CoupeFace) {
  const a = ancre(c);
  const p0 = ecran(a);
  const p1 = ecran(a.clone().add(c.normale));
  if (!p0 || !p1) return null;
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const ppm = Math.hypot(dx, dy);
  if (ppm < 1e-3) return null;
  return { p0, ux: dx / ppm, uy: dy / ppm, ppm };
}

function placerPoignees() {
  faces.forEach((c) => {
    const d = directionEcran(c);
    c.poignee.hidden = !d;
    c.valeur.hidden = !d;
    c.trait.style.display = d ? "" : "none";
    if (!d) return;
    c.poignee.style.transform = `translate(${d.p0.x}px, ${d.p0.y}px) translate(-50%, -50%)`;
    c.poignee.dataset.rang = faces.length > 1 || c.numero > 1 ? String(c.numero) : "";
    // Sur la face même, l'étiquette n'apprend rien : elle n'apparaît qu'une fois la coupe décalée.
    c.valeur.hidden = !c.decalage;
    c.valeur.style.transform = `translate(${d.p0.x + 20}px, ${d.p0.y - 26}px)`;
    c.valeur.textContent = `${c.decalage >= 0 ? "+" : ""}${nombre(c.decalage)} m`;
    const l = 70;
    c.trait.setAttribute("x1", String(d.p0.x - d.ux * l));
    c.trait.setAttribute("y1", String(d.p0.y - d.uy * l));
    c.trait.setAttribute("x2", String(d.p0.x + d.ux * l));
    c.trait.setAttribute("y2", String(d.p0.y + d.uy * l));
  });
}
monde.renderer!.onAfterUpdate.add(placerPoignees);

/** Crée une coupe (plan, poignée ✂, étiquette) ; elle n'agit qu'après « appliquer ». */
function creerCoupe(origine: THREE.Vector3, normale: THREE.Vector3, decalage = 0, numero = 0): CoupeFace {
  const poignee = cree("button", "poignee-coupe", "✂");
  poignee.type = "button";
  poignee.title = "Glisser pour déplacer la coupe · clic droit (ou toucher) : inverser le côté, supprimer, ajouter une coupe…";
  poignee.hidden = true;
  const valeur = cree("span", "valeur-poignee", "");
  valeur.hidden = true;
  const trait = document.createElementNS(SVG, "line");
  trait.setAttribute("class", "axe-coupe");
  axePoignee.append(trait);
  calque.append(poignee, valeur);
  const pris = new Set(faces.map((f) => f.numero));
  let libre = 1;
  while (pris.has(libre)) libre++;
  const c: CoupeFace = {
    origine: origine.clone(),
    normale: normale.clone().normalize(),
    decalage,
    plan: new THREE.Plane(),
    poignee,
    valeur,
    trait,
    numero: numero && !pris.has(numero) ? numero : faces.length ? Math.max(...pris) + 1 : libre,
  };
  // Poignée et ligne du panneau se désignent l'une l'autre au survol.
  poignee.addEventListener("pointerenter", () => c.ligne?.classList.add("designee"));
  poignee.addEventListener("pointerleave", () => c.ligne?.classList.remove("designee"));

  // Glisser la poignée : le plan avance le long de sa normale (perpendiculairement à la face).
  // Un simple toucher (sans glisser) ou un clic droit ouvre le menu de la coupe.
  let glisse: { x: number; y: number; depart: number; ux: number; uy: number; ppm: number; bouge: boolean; avant: EtatCoupes } | null = null;
  poignee.addEventListener("pointerdown", (e) => {
    if (e.button === 2) return;
    const d = directionEcran(c);
    if (!d) return;
    e.preventDefault();
    e.stopPropagation();
    fermerMenuCoupe();
    poignee.setPointerCapture(e.pointerId);
    glisse = { x: e.clientX, y: e.clientY, depart: c.decalage, ux: d.ux, uy: d.uy, ppm: d.ppm, bouge: false, avant: etatCoupes() };
    poignee.classList.add("prise");
  });
  poignee.addEventListener("pointermove", (e) => {
    if (!glisse) return;
    if (!glisse.bouge && Math.hypot(e.clientX - glisse.x, e.clientY - glisse.y) < 5) return;
    glisse.bouge = true;
    const t = ((e.clientX - glisse.x) * glisse.ux + (e.clientY - glisse.y) * glisse.uy) / glisse.ppm;
    c.decalage = Math.round((glisse.depart + t) * 100) / 100;
    void appliquer();
  });
  const lacher = (e: PointerEvent) => {
    const simple = glisse && !glisse.bouge && e.type === "pointerup";
    if (glisse?.bouge) void avecAnnulation(`déplacement de la coupe ${c.numero}`, () => undefined, glisse.avant);
    glisse = null;
    poignee.classList.remove("prise");
    majFace();
    if (simple) ouvrirMenuCoupe(c);
  };
  poignee.addEventListener("pointerup", lacher);
  poignee.addEventListener("pointercancel", lacher);
  poignee.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    ouvrirMenuCoupe(c);
  });
  return c;
}

function detruire(c: CoupeFace) {
  monde.renderer!.setPlane(false, c.plan);
  c.poignee.remove();
  c.valeur.remove();
  c.trait.remove();
}

// --- Menu d'une coupe (sur ses ciseaux) ---------------------------------------------------
let menuCoupe: HTMLElement | null = null;
function fermerMenuCoupe() {
  menuCoupe?.remove();
  menuCoupe = null;
}
function ouvrirMenuCoupe(c: CoupeFace) {
  fermerMenuCoupe();
  if (!faces.includes(c)) return;
  const menu = cree("div", "menu-compte menu-coupe");
  const item = (texte: string, action: () => void, classe = "") =>
    bouton("menu-compte-item" + (classe ? ` ${classe}` : ""), texte, () => {
      fermerMenuCoupe();
      action();
    });
  menu.append(
    item("⇄ Inverser le côté", () => inverserCoupe(c)),
    ...(c.decalage ? [item("↺ Remettre sur la face", () => remettreSurFace(c))] : []),
    item("＋ Ajouter une coupe", ajouterCoupe),
    item(faces.length > 1 ? `✕ Supprimer la coupe ${c.numero}` : "✕ Supprimer la coupe", () => supprimerCoupe(c), "danger"),
  );
  document.body.append(menu);
  // À côté des ciseaux, sans sortir de l'écran.
  const r = c.poignee.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const x = Math.min(Math.max(6, r.right + 6), window.innerWidth - m.width - 6);
  const y = Math.min(Math.max(6, r.top), window.innerHeight - m.height - 6);
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menuCoupe = menu;
}
document.addEventListener(
  "pointerdown",
  (e) => {
    if (menuCoupe && !menuCoupe.contains(e.target as Node) && !(e.target as HTMLElement).classList?.contains("poignee-coupe")) fermerMenuCoupe();
  },
  true,
);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && menuCoupe) fermerMenuCoupe();
  else if (e.key === "Escape" && ajout) {
    ajout = false;
    armerCiseaux();
    majFace();
  }
});

/** Voir de l'autre côté : on garde l'autre moitié, au même endroit. */
function inverserCoupe(c: CoupeFace) {
  void avecAnnulation(`inversion de la coupe ${c.numero}`, () => {
    c.origine.copy(ancre(c));
    c.decalage = 0;
    c.normale.negate();
    jouerBruitage("coupe");
    return appliquer();
  });
}
function remettreSurFace(c: CoupeFace) {
  void avecAnnulation(`coupe ${c.numero} remise sur la face`, () => {
    c.decalage = 0;
    return appliquer();
  });
}
function supprimerCoupe(c: CoupeFace) {
  const i = faces.indexOf(c);
  if (i < 0) return;
  const avant = etatCoupes();
  void avecAnnulation(
    `suppression de la coupe ${c.numero}`,
    () => {
      faces.splice(i, 1);
      detruire(c);
      armerCiseaux();
      return appliquer();
    },
    avant,
  );
  // « Annuler » du message = Ctrl+Z : l'historique reste juste.
  alerte(`Coupe ${c.numero} supprimée.`, 6000, { libelle: "Annuler", faire: () => void annuler(true) });
}
/** Les ciseaux se réarment pour un clic : la coupe suivante s'ajoute aux coupes déjà posées. */
function ajouterCoupe() {
  if (faces.length >= MAX_COUPES) return alerte(`Maximum ${MAX_COUPES} coupes. Supprimez-en une pour en ajouter.`, 3500);
  ajout = true;
  armerCiseaux();
  majFace();
  const suivant = Math.max(0, ...faces.map((f) => f.numero)) + 1;
  alerte(`${toucher()} une face pour poser la coupe ${suivant}. Les autres restent en place.`, 3500);
}

async function choisirFace(e: PointerEvent) {
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  const position = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  const hit: any = completerTir(await lanceur.castRay({ position, items: [] } as any), position);
  if (!hit?.point) {
    alerte(`${toucher()} une surface de la maquette.`, 2500);
    majFace();
    return;
  }
  const point = hit.point.clone() as THREE.Vector3;
  let n: THREE.Vector3 | null = hit.normal ? (hit.normal.clone() as THREE.Vector3).normalize() : null;
  if (!n || n.lengthSq() < 0.5) n = monde.camera.three.getWorldDirection(new THREE.Vector3()).negate();
  // La normale de la face regarde la caméra : on garde ce qui est derrière la face.
  const versCamera = monde.camera.three.position.clone().sub(point);
  if (n.dot(versCamera) < 0) n.negate();
  const normale = n.negate();
  await avecAnnulation("pose d'une coupe", () => {
    faces.push(creerCoupe(point, normale));
    ajout = false;
    // Coupe posée : les clics suivants servent de nouveau à la maquette (sélection, etc.).
    armerCiseaux();
    jouerBruitage("coupe");
    return appliquer();
  });
}

async function appliquer() {
  planH.constant = etat.h.y;
  if (etat.v.axe === "x") {
    planV.normal.set(etat.v.inverse ? 1 : -1, 0, 0);
    planV.constant = etat.v.inverse ? -etat.v.pos : etat.v.pos;
  } else {
    // L'axe Y de l'IFC correspond à -Z dans la scène.
    planV.normal.set(0, 0, etat.v.inverse ? -1 : 1);
    planV.constant = etat.v.inverse ? etat.v.pos : -etat.v.pos;
  }
  monde.renderer!.setPlane(etat.h.actif, planH);
  monde.renderer!.setPlane(etat.v.actif, planV);
  for (const c of faces) {
    c.plan.setFromNormalAndCoplanarPoint(c.normale, ancre(c));
    monde.renderer!.setPlane(true, c.plan);
  }
  const n = nombreCoupes();
  marquerOutil("coupe", n > 1 ? String(n) : n === 1);
  placerPoignees();
  majFace();
  await rafraichir();
}

const ifcY = (y: number) => versIfc(new THREE.Vector3(0, y, 0))[2];
function texteVerticale() {
  const p = etat.v.axe === "x" ? versIfc(new THREE.Vector3(etat.v.pos, 0, 0))[0] : versIfc(new THREE.Vector3(0, 0, etat.v.pos))[1];
  return `${etat.v.axe.toUpperCase()} ${nombre(p)} m`;
}
const nombreCoupes = () => faces.length + (etat.h.actif ? 1 : 0) + (etat.v.actif ? 1 : 0);

let outilOuvert = false;
/** « Ajouter une coupe » demandé : le prochain clic sur une face pose une coupe de plus. */
let ajout = false;
/** Outil Coupe ouvert et aucune coupe sur face (ou ajout demandé) : un clic sur une face pose
 * la coupe. Une fois posée, les clics ne recoupent plus. */
function armerCiseaux() {
  definirModeClic(outilOuvert && (!faces.length || ajout) ? choisirFace : null, CURSEUR_CISEAUX);
}

// --- État des coupes (enregistré avec une capture ou une vue) --------------------------------

type EtatFace = { actif: boolean; o: number[]; n: number[]; d: number; num?: number };
export type EtatCoupes = {
  h: { actif: boolean; y: number };
  v: { actif: boolean; axe: "x" | "y"; pos: number; inverse: boolean };
  /** Première coupe sur face (seule lue par les versions d'avant les coupes multiples). */
  f: EtatFace;
  /** Toutes les coupes sur face. */
  fs?: EtatFace[];
};

const etatFace = (c: CoupeFace): EtatFace => ({ actif: true, o: c.origine.toArray(), n: c.normale.toArray(), d: c.decalage, num: c.numero });

export function etatCoupes(): EtatCoupes {
  return {
    h: { ...etat.h },
    v: { ...etat.v },
    f: faces[0] ? etatFace(faces[0]) : { actif: false, o: [0, 0, 0], n: [0, 0, 1], d: 0 },
    fs: faces.map(etatFace),
  };
}

/** Panneau Coupe : remet ses interrupteurs d'accord avec l'état (s'il est construit). */
let majPanneauCoupe: () => void = () => {};

function viderFaces() {
  for (const c of faces.splice(0)) detruire(c);
}

export async function appliquerEtatCoupes(e: EtatCoupes) {
  Object.assign(etat.h, e.h);
  Object.assign(etat.v, e.v);
  viderFaces();
  const liste = e.fs ?? (e.f?.actif ? [e.f] : []);
  for (const f of liste.slice(0, MAX_COUPES)) {
    if (f?.o?.length !== 3 || f?.n?.length !== 3) continue;
    faces.push(creerCoupe(new THREE.Vector3().fromArray(f.o), new THREE.Vector3().fromArray(f.n), Number(f.d) || 0, Number(f.num) || 0));
  }
  ajout = false;
  fermerMenuCoupe();
  armerCiseaux();
  majPanneauCoupe();
  await appliquer();
}

enregistrerEtat("coupes", etatCoupes, appliquerEtatCoupes, 2);

export function retirerCoupes() {
  void avecAnnulation("retrait de toutes les coupes", () => {
    etat.h.actif = false;
    etat.v.actif = false;
    viderFaces();
    ajout = false;
    fermerMenuCoupe();
    armerCiseaux();
    majPanneauCoupe();
    return appliquer();
  });
}

enregistrerOutil("coupe", "Coupe", "Plans de coupe", (section) => {
  // --- Horizontale
  const h = interrupteur("Coupe horizontale", false, (v) => {
    etat.h.actif = v;
    void appliquer();
  });
  const hauteur = curseur(0, 1, 0.05, 0, (v) => {
    etat.h.y = v;
    etat.h.actif = true;
    h.input.checked = true;
    hauteur.sortie.textContent = `cote ${nombre(ifcY(v))} m`;
    void appliquer();
  });
  const niveaux = cree("div", "puces");
  const niveauxNote = note("");

  // --- Verticale
  const v = interrupteur("Coupe verticale", false, (x) => {
    etat.v.actif = x;
    void appliquer();
  });
  const position = curseur(0, 1, 0.05, 0, (x) => {
    etat.v.pos = x;
    etat.v.actif = true;
    v.input.checked = true;
    afficherPosition();
    void appliquer();
  });
  const afficherPosition = () => {
    position.sortie.textContent = texteVerticale();
  };
  const axes = puces(
    [
      { valeur: "x", libelle: "Selon X" },
      { valeur: "y", libelle: "Selon Y" },
    ],
    "x",
    (axe) => {
      etat.v.axe = axe as "x" | "y";
      regler();
      etat.v.actif = true;
      v.input.checked = true;
      void appliquer();
    },
  );
  const inverser = bouton("puce", "Inverser le côté", () => {
    etat.v.inverse = !etat.v.inverse;
    void appliquer();
  });
  axes.racine.append(inverser);

  // --- Sur une face (les ciseaux)
  const zoneFace = cree("div", "coupe-face");
  majFace = () => {
    zoneFace.replaceChildren();
    const total = nombreCoupes();
    if (!total) {
      zoneFace.append(note(`✂ ${toucher()} un mur, une dalle ou une face inclinée : la coupe se pose dessus.`));
      return;
    }
    const ligneDe = (pastille: string, nom: string, detail: string, actions: HTMLElement[]) => {
      const ligne = cree("div", "coupe-ligne");
      const titre = cree("span", "coupe-nom");
      titre.append(cree("span", "coupe-pastille", pastille), cree("strong", "", nom), cree("span", "petit", detail));
      const zone = cree("span", "coupe-actions");
      zone.append(...actions);
      ligne.append(titre, zone);
      zoneFace.append(ligne);
      return ligne;
    };
    for (const c of faces) {
      const ligne = ligneDe(String(c.numero), `Coupe ${c.numero}`, c.decalage ? ` · décalée de ${nombre(c.decalage)} m` : " · sur la face", [
        bouton("lien", "Inverser le côté", () => inverserCoupe(c), "Voir de l'autre côté de cette coupe"),
        ...(c.decalage ? [bouton("lien", "Remettre sur la face", () => remettreSurFace(c), "Annuler le décalage de cette coupe")] : []),
        bouton("lien danger", "Supprimer", () => supprimerCoupe(c), "Supprimer cette coupe ; les autres restent"),
      ]);
      c.ligne = ligne;
      ligne.addEventListener("pointerenter", () => (c.poignee.classList.add("designee"), c.trait.classList.add("designee")));
      ligne.addEventListener("pointerleave", () => (c.poignee.classList.remove("designee"), c.trait.classList.remove("designee")));
    }
    // Les coupes horizontale et verticale comptent aussi : elles figurent dans la même liste.
    if (etat.h.actif)
      ligneDe("↕", "Horizontale", ` · cote ${nombre(ifcY(etat.h.y))} m`, [
        bouton("lien danger", "Supprimer", () => {
          etat.h.actif = false;
          majPanneauCoupe();
          void appliquer();
        }, "Retirer la coupe horizontale"),
      ]);
    if (etat.v.actif)
      ligneDe("↔", "Verticale", ` · ${texteVerticale()}`, [
        bouton("lien", "Inverser le côté", () => {
          etat.v.inverse = !etat.v.inverse;
          void appliquer();
        }),
        bouton("lien danger", "Supprimer", () => {
          etat.v.actif = false;
          majPanneauCoupe();
          void appliquer();
        }, "Retirer la coupe verticale"),
      ]);
    const pied = cree("div", "coupe-pied");
    pied.append(
      bouton("btn coupe-ajouter" + (ajout ? " actif" : ""), ajout ? (tactile() ? "Touchez une face… · Annuler" : "Cliquez sur une face… (Échap pour annuler)") : "＋ Ajouter une coupe", () => {
        if (ajout) {
          ajout = false;
          armerCiseaux();
          majFace();
        } else ajouterCoupe();
      }, "Poser une coupe de plus ; celles déjà posées restent appliquées"),
    );
    if (total > 1) pied.append(bouton("lien coupe-tout", `Tout retirer (${total})`, () => void toutRetirer(), "Retirer toutes les coupes de la vue"));
    zoneFace.append(pied, note("Glissez ✂ pour déplacer une coupe. Chaque coupe retire sa part de la maquette."));
  };

  const toutRetirer = async () => {
    const actives = nombreCoupes();
    if (actives > 1 && !(await demanderConfirmation("Retirer toutes les coupes ?", `Les ${actives} coupes seront retirées de la vue. Ctrl+Z pour les remettre.`, "Tout retirer", true))) return;
    retirerCoupes();
  };

  // --- Autres coupes, repliées
  const autres = cree("details", "reglages");
  autres.append(
    cree("summary", "", "Coupe horizontale ou verticale (par niveau, selon X/Y)"),
    h.racine,
    hauteur.racine,
    titreSection("Couper au niveau"),
    niveaux,
    niveauxNote,
    v.racine,
    axes.racine,
    position.racine,
  );

  section.append(zoneFace, autres);

  function regler() {
    const b = bornes();
    if (b.isEmpty()) return;
    if (!etat.h.actif) etat.h.y = b.max.y + 0.01;
    hauteur.regler(b.min.y, b.max.y + 0.01, etat.h.y);
    hauteur.sortie.textContent = `cote ${nombre(ifcY(etat.h.y))} m`;
    const [mi, ma] = etat.v.axe === "x" ? [b.min.x, b.max.x] : [b.min.z, b.max.z];
    if (!etat.v.actif || etat.v.pos < mi || etat.v.pos > ma) etat.v.pos = (mi + ma) / 2;
    position.regler(mi, ma, etat.v.pos);
    afficherPosition();
  }

  let calcul = 0;
  async function chargerNiveaux() {
    const n = ++calcul;
    niveaux.replaceChildren();
    niveauxNote.textContent = "Analyse des niveaux…";
    const tries = await solsDesNiveaux(visibles());
    if (n !== calcul) return;
    niveauxNote.textContent = tries.length
      ? "Coupe à 1,20 m au-dessus du sol du niveau."
      : "Aucun niveau trouvé dans les maquettes.";
    for (const { nom, y } of tries) {
      niveaux.append(
        bouton("puce", nom, () => {
          etat.h.y = y + 1.2;
          etat.h.actif = true;
          h.input.checked = true;
          regler();
          void appliquer();
        }),
      );
    }
  }

  majPanneauCoupe = () => {
    h.input.checked = etat.h.actif;
    v.input.checked = etat.v.actif;
    axes.choisir(etat.v.axe);
    if (!section.hidden) regler();
  };

  changement.on(() => {
    if (!section.hidden) {
      regler();
      void chargerNiveaux();
    }
  });

  return {
    ouvrir: () => {
      outilOuvert = true;
      armerCiseaux();
      regler();
      void chargerNiveaux();
      majFace();
    },
    fermer: () => {
      outilOuvert = false;
      definirModeClic(null);
    },
  };
}, ICONE_CISEAUX);
