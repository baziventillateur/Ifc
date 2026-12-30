// Points de vue prédéfinis, comme la barre « Vues » de SketchUp : perspective plongeante, dessus,
// dessous et les quatre façades. Même règle que SketchUp : la vue 3/4 est en perspective, les
// autres en projection parallèle (vue orthogonale), pour lire de vraies élévations.
// Les façades suivent la direction des murs : un bâtiment en biais sur le terrain est vu de face.
import * as THREE from "three";
import { ajusterDecalage, alerte, bouton, cree, definirProjection, el, estOrtho, monde, projectionModifiee, rafraichir, recentrerPivot } from "./noyau";
import { exempleAffiche } from "./maquettes";
import { modeVisite } from "./navigation";
import { oublierAncre } from "./zoom-ortho";
import { changement, maquettes, type Maquette } from "./registre";

type Cle = "iso" | "dessus" | "dessous" | "avant" | "arriere" | "gauche" | "droite";
interface Vue {
  cle: Cle;
  nom: string;
  titre: string;
  /** Tour autour du bâtiment depuis la façade avant, et inclinaison depuis le zénith (degrés). */
  tour: number;
  incl: number;
  dessin: string;
}

// Petite maison vue sous chaque angle ; la partie teintée est la face qu'on regarde.
const P = 'class="plein"';
const VUES: Vue[] = [
  {
    cle: "iso", nom: "Perspective", titre: "Vue en perspective, de trois quarts et en plongée", tour: 40, incl: 58,
    dessin: `<path ${P} d="M9.5 5 3 9.2l6.8 3.6L16.6 8z"/><path d="M3 9.2v6.6l6.8 4.4 11.2-5V9l-4.4-4.8L9.5 5 3 9.2l6.8 3.6v7.4M9.8 12.8 16.6 4.2M12.8 18.8v-4l3-1.3v4"/>`,
  },
  {
    cle: "dessus", nom: "Dessus", titre: "Vue de dessus (plan), sans perspective", tour: 0, incl: 0,
    dessin: `<path ${P} d="M5 3h14v18H5z"/><path d="M5 3h14v18H5zM5 3l7 6 7-6M5 21l7-6 7 6M12 9v6"/>`,
  },
  {
    cle: "dessous", nom: "Dessous", titre: "Vue de dessous, sans perspective", tour: 0, incl: 180,
    dessin: `<path d="M5 3h14v18H5z"/><path d="M12 16.5v-9M8.5 11 12 7.5l3.5 3.5"/>`,
  },
  {
    cle: "avant", nom: "Avant", titre: "Façade avant (bas du plan), sans perspective", tour: 0, incl: 90,
    dessin: `<path ${P} d="M5 10.5 12 4l7 6.5V20H5z"/><path d="M3 12.3 12 4l9 8.3M5 10.6V20h14v-9.4M10 20v-5.5h4V20"/>`,
  },
  {
    cle: "arriere", nom: "Arrière", titre: "Façade arrière, sans perspective", tour: 180, incl: 90,
    dessin: `<path d="M3 12.3 12 4l9 8.3M5 10.6V20h14v-9.4M9.7 12h4.6v3.6H9.7zM12 12v3.6"/>`,
  },
  {
    cle: "gauche", nom: "Gauche", titre: "Façade gauche, sans perspective", tour: -90, incl: 90,
    dessin: `<path ${P} d="M7.5 5.5h9L21 11.5H3z"/><path d="M7.5 5.5h9L21 11.5H3zM5 11.5V20h14v-8.5M9 5.5V3h2.4v2.5M7.8 14.3H11v2.9H7.8z"/>`,
  },
  {
    cle: "droite", nom: "Droite", titre: "Façade droite, sans perspective", tour: 90, incl: 90,
    dessin: `<path ${P} d="M7.5 5.5h9L21 11.5H3z"/><path d="M7.5 5.5h9L21 11.5H3zM5 11.5V20h14v-8.5M15 5.5V3h-2.4v2.5M13 14.3h3.2v2.9H13z"/>`,
  },
];
const dessiner = (d: string, taille: number) =>
  `<svg viewBox="0 0 24 24" width="${taille}" height="${taille}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

const controles = monde.camera.controls;
const TOUR = Math.PI * 2;
const DEG = Math.PI / 180;

function affichees(): Maquette[] {
  const liste = [...maquettes.values()].filter((m) => m.modele.object.visible);
  // Sur l'exemple, on cadre le bâtiment plutôt que le terrain autour (comme « Recadrer »).
  const batiment = exempleAffiche() ? liste.find((m) => m.id === "Structure") : undefined;
  return batiment ? [batiment] : liste;
}

// --- Direction du bâtiment ---------------------------------------------------------------

/** Direction des murs, et place occupée mesurée dans ce repère (bâtiment en biais seulement). */
interface Orientation {
  angle: number;
  /** Bornes le long de la façade avant (u) et dans la profondeur (w). */
  bornes?: { u0: number; u1: number; w0: number; w1: number };
}
const directions = new Map<string, Promise<Orientation>>();
changement.on(() => directions.clear());

/**
 * Angle des murs d'une maquette par rapport au repère du projet, entre −45° et 45° (radians) :
 * moyenne des faces verticales, pondérée par leur surface. 0 si rien de net ne ressort.
 */
async function directionDe(liste: Maquette[]): Promise<Orientation> {
  let c = 0;
  let s = 0;
  let total = 0;
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const d = new THREE.Vector3();
  for (const m of liste) {
    const murs = Object.values(await m.modele.getItemsOfCategories([/^IFCWALL/, /^IFCCURTAINWALL$/])).flat() as number[];
    if (!murs.length) continue;
    // Un échantillon régulier suffit, même sur une très grosse maquette.
    const pas = Math.max(1, Math.floor(murs.length / 80));
    const objet = m.modele.object;
    objet.updateMatrixWorld();
    for (const geos of (await m.modele.getItemsGeometry(murs.filter((_, i) => i % pas === 0).slice(0, 80))) as any[]) {
      for (const g of geos) {
        if (!g?.positions || !g.indices) continue;
        const mat = objet.matrixWorld.clone().multiply(g.transform);
        const pt = (i: number, v: THREE.Vector3) => v.fromArray(g.positions, g.indices[i] * 3).applyMatrix4(mat);
        for (let i = 0; i + 2 < g.indices.length; i += 3) {
          pt(i, a);
          pt(i + 1, b).sub(a);
          pt(i + 2, d).sub(a);
          b.cross(d);
          const aire = b.length();
          if (!(aire > 0) || Math.abs(b.y) > aire * 0.05) continue;
          const t = Math.atan2(b.x, b.z) * 4;
          c += Math.cos(t) * aire;
          s += Math.sin(t) * aire;
          total += aire;
        }
      }
    }
  }
  if (!total || Math.hypot(c, s) / total < 0.35) return { angle: 0 };
  const angle = Math.atan2(s, c) / 4;
  if (Math.abs(angle) < 0.3 * DEG) return { angle: 0 };
  return { angle, bornes: await bornesDe(liste, angle).catch(() => undefined) };
}

/**
 * Bornes d'un bâtiment en biais dans son propre repère : la boîte de la bibliothèque suit les
 * axes du projet et serait bien trop large. On ne lit que les éléments les plus au bord.
 */
async function bornesDe(liste: Maquette[], angle: number) {
  const u = new THREE.Vector3(Math.cos(angle), 0, -Math.sin(angle));
  const w = new THREE.Vector3(Math.sin(angle), 0, Math.cos(angle));
  const r = { u0: Infinity, u1: -Infinity, w0: Infinity, w1: -Infinity };
  const centre = new THREE.Vector3();
  const demi = new THREE.Vector3();
  const p = new THREE.Vector3();
  for (const m of liste) {
    const ids = Object.values(await m.modele.getItemsOfCategories([/^IFC(WALL|CURTAINWALL|SLAB|ROOF|COLUMN|FOOTING)/])).flat() as number[];
    if (!ids.length) continue;
    const boites = await m.modele.getBoxes(ids);
    const bord = new Set<number>();
    for (const axe of [u, w, u.clone().negate(), w.clone().negate()]) {
      boites
        .map((b, i) => {
          b.getCenter(centre);
          b.getSize(demi).multiplyScalar(0.5);
          return { i, d: centre.dot(axe) + Math.abs(axe.x) * demi.x + Math.abs(axe.z) * demi.z };
        })
        .filter((x) => Number.isFinite(x.d))
        .sort((x, y) => y.d - x.d)
        .slice(0, 25)
        .forEach((x) => bord.add(ids[x.i]));
    }
    const objet = m.modele.object;
    objet.updateMatrixWorld();
    for (const geos of (await m.modele.getItemsGeometry([...bord])) as any[])
      for (const g of geos) {
        if (!g?.positions) continue;
        const mat = objet.matrixWorld.clone().multiply(g.transform);
        for (let i = 0; i + 2 < g.positions.length; i += 3) {
          p.fromArray(g.positions, i).applyMatrix4(mat);
          const x = p.dot(u);
          const y = p.dot(w);
          r.u0 = Math.min(r.u0, x);
          r.u1 = Math.max(r.u1, x);
          r.w0 = Math.min(r.w0, y);
          r.w1 = Math.max(r.w1, y);
        }
      }
  }
  return r.u1 > r.u0 && r.w1 > r.w0 ? r : undefined;
}
function direction() {
  const liste = affichees();
  const cle = liste.map((m) => m.id).join("|");
  let p = directions.get(cle);
  if (!p) directions.set(cle, (p = directionDe(liste).catch(() => ({ angle: 0 }))));
  return p;
}

// --- Aller à une vue -----------------------------------------------------------------------

let courante: { cle: Cle; theta: number; phi: number } | null = null;
let demande = 0;
/** Faux pendant le trajet vers la vue demandée. */
let arrivee = true;

/** Moitiés de la largeur et de la hauteur occupées par une boîte, vues sous un angle donné. */
function emprise(boite: THREE.Box3, theta: number, phi: number) {
  const vers = new THREE.Vector3().setFromSphericalCoords(1, phi, theta);
  const droite = new THREE.Vector3(Math.cos(theta), 0, -Math.sin(theta));
  const haut = vers.clone().cross(droite);
  const t = boite.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const demi = (v: THREE.Vector3) => Math.abs(v.x) * t.x + Math.abs(v.y) * t.y + Math.abs(v.z) * t.z;
  return { l: demi(droite), h: demi(haut), vers, droite, haut };
}

/** Haut et bas de la vue 3D cachés par les barres, en pixels. */
function cadreLibre() {
  const H = monde.renderer!.three.domElement.clientHeight || window.innerHeight;
  const outils = document.querySelector(".outils")?.getBoundingClientRect().bottom ?? 0;
  const haut = Math.max(0, barre.hidden ? outils : barre.getBoundingClientRect().bottom);
  // Panneau ouvert en bas sur téléphone : ajusterDecalage s'en charge.
  const outil = document.getElementById("outil");
  const panneau = window.innerWidth < 820 && ((outil && !outil.hidden) || document.getElementById("fiche")?.classList.contains("ouverte"));
  if (panneau) return { H, haut: 0, bas: 0, utile: 0.9 };
  const bas = 60;
  return { H, haut, bas, utile: Math.max(0.35, (H - haut - bas) / H) };
}

export async function allerAuPointDeVue(cle: Cle) {
  if (modeVisite()) return;
  const v = VUES.find((x) => x.cle === cle)!;
  await rafraichir();
  const boite = new THREE.Box3();
  for (const m of affichees()) boite.union(m.modele.box);
  if (boite.isEmpty()) {
    alerte("Affichez d'abord une maquette.", 3000);
    return;
  }
  const mien = ++demande;
  // Sur une très grosse maquette, on n'attend pas la mesure des murs plus d'un instant.
  const sens = await Promise.race([direction(), new Promise<Orientation>((ok) => setTimeout(() => ok({ angle: 0 }), 900))]);
  if (mien !== demande) return;
  courante = null;
  await definirProjection(cle === "iso" ? "Perspective" : "Orthographic");
  if (mien !== demande) return;
  recentrerPivot();
  let theta = sens.angle + v.tour * DEG;
  const phi = THREE.MathUtils.clamp(v.incl * DEG, 1e-4, Math.PI - 1e-4);
  // Par le chemin le plus court : jamais un tour complet.
  const depart = controles.azimuthAngle;
  theta = depart + (((((theta - depart) % TOUR) + TOUR * 1.5) % TOUR) - Math.PI);
  const centre = boite.getCenter(new THREE.Vector3());
  const rayon = Math.max(1.5, boite.getSize(new THREE.Vector3()).length() / 2);
  const doux = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const libre = cadreLibre();
  const e = emprise(boite, theta, phi);
  if (sens.bornes) {
    // Bâtiment en biais : centre et largeur dans son propre repère.
    const { u0, u1, w0, w1 } = sens.bornes;
    const [mu, mw] = [(u0 + u1) / 2, (w0 + w1) / 2];
    const [cs, sn] = [Math.cos(sens.angle), Math.sin(sens.angle)];
    centre.x = mu * cs + mw * sn;
    centre.z = -mu * sn + mw * cs;
    if (cle !== "iso") {
      const [lu, lw] = [((u1 - u0) / 2) * 1.05, ((w1 - w0) / 2) * 1.05];
      e.l = Math.min(e.l, cle === "gauche" || cle === "droite" ? lw : lu);
      if (cle === "dessus" || cle === "dessous") e.h = Math.min(e.h, lw);
    }
  }
  const gestes: Promise<unknown>[] = [];
  let mParPx: number;
  if (estOrtho()) {
    const cam = monde.camera.threeOrtho;
    const zoom = Math.min(
      ((cam.right - cam.left) * 0.85) / (2 * Math.max(e.l, 0.5)),
      ((cam.top - cam.bottom) * libre.utile * 0.92) / (2 * Math.max(e.h, 0.5)),
    );
    mParPx = (cam.top - cam.bottom) / zoom / libre.H;
    oublierAncre();
    gestes.push(controles.dollyTo(rayon * 2 + 10, doux), controles.zoomTo(zoom, doux));
  } else {
    const cam = monde.camera.threePersp;
    // Distance qui fait tenir les huit coins de la boîte dans l'image, avec une marge.
    const t = Math.tan((cam.fov * DEG) / 2);
    const tv = t * libre.utile * 0.92;
    const th = t * cam.aspect * 0.82;
    let distance = 3;
    const coin = new THREE.Vector3();
    for (const x of [boite.min.x, boite.max.x])
      for (const y of [boite.min.y, boite.max.y])
        for (const z of [boite.min.z, boite.max.z]) {
          coin.set(x, y, z).sub(centre);
          distance = Math.max(distance, coin.dot(e.vers) + Math.max(Math.abs(coin.dot(e.droite)) / th, Math.abs(coin.dot(e.haut)) / tv));
        }
    mParPx = (2 * distance * t) / libre.H;
    gestes.push(controles.dollyTo(distance, doux));
  }
  // Au milieu de la zone visible, sous les barres.
  centre.addScaledVector(e.haut, ((libre.haut - libre.bas) / 2) * mParPx);
  gestes.push(controles.rotateTo(theta, phi, doux), controles.moveTo(centre.x, centre.y, centre.z, doux));
  courante = { cle, theta, phi };
  arrivee = false;
  majBoutons();
  await Promise.all(gestes);
  if (mien !== demande) return;
  arrivee = true;
  if (window.innerWidth < 820) ajusterDecalage();
}

// --- Bouton et barre ------------------------------------------------------------------------

const CLE_BARRE = "nexbim-vues-epingle";
const btn = el<HTMLButtonElement>("btn-vues");
btn.innerHTML = dessiner(VUES[0].dessin, 19);
let epinglee = false;
try {
  epinglee = localStorage.getItem(CLE_BARRE) === "1";
} catch {
  // Sans stockage : la barre se referme comme les autres.
}
const barre = cree("div", "vues-barre");
barre.setAttribute("role", "toolbar");
barre.setAttribute("aria-label", "Points de vue");
barre.hidden = true;
const boutons = new Map<Cle, HTMLButtonElement>();
VUES.forEach((v, i) => {
  const b = bouton("vues-bouton", "", () => void allerAuPointDeVue(v.cle), `${v.titre} (touche ${i + 1})`);
  b.innerHTML = `${dessiner(v.dessin, 26)}<span>${v.nom}</span>`;
  b.setAttribute("aria-label", v.titre);
  boutons.set(v.cle, b);
  barre.append(b);
});
const punaise = bouton("vues-punaise", "", () => {
  epinglee = !epinglee;
  try {
    localStorage.setItem(CLE_BARRE, epinglee ? "1" : "0");
  } catch {
    // Gardé pour la session.
  }
  majBoutons();
});
punaise.innerHTML =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>';
barre.append(punaise);
barre.id = "vues-barre";
btn.setAttribute("aria-controls", "vues-barre");
btn.after(barre);

function majBoutons() {
  for (const [cle, b] of boutons) {
    const oui = courante?.cle === cle;
    b.classList.toggle("actif", oui);
    b.setAttribute("aria-pressed", String(oui));
  }
  punaise.classList.toggle("actif", epinglee);
  punaise.setAttribute("aria-pressed", String(epinglee));
  punaise.title = epinglee ? "Épinglée : reste ouverte. Toucher pour qu'elle se referme seule." : "Épingler : garder la barre ouverte";
  punaise.setAttribute("aria-label", epinglee ? "Désépingler la barre" : "Épingler la barre");
}
function ouvrir(oui: boolean) {
  barre.hidden = !oui;
  btn.classList.toggle("actif", oui);
  btn.setAttribute("aria-expanded", String(oui));
  // Calculée d'avance : la première façade s'affiche sans attendre.
  if (oui && maquettes.size) void direction();
}
btn.addEventListener("click", () => {
  const oui = barre.hidden;
  if (!oui && epinglee) punaise.click();
  ouvrir(oui);
});
majBoutons();
if (epinglee) ouvrir(true);

window.addEventListener(
  "pointerdown",
  (e) => {
    const c = e.target as Node;
    if (barre.hidden || epinglee || barre.contains(c) || btn.contains(c)) return;
    ouvrir(false);
  },
  true,
);

// La vue n'est plus « de dessus » dès qu'on a tourné, ouvert une vue enregistrée ou changé de
// projection : le bouton s'éteint.
const memeAngle = (a: number, b: number) => Math.abs(Math.sin((a - b) / 2)) < 0.005;
function verifier() {
  if (!courante) return;
  const vertical = courante.cle === "dessus" || courante.cle === "dessous";
  const pareil = memeAngle(controles.polarAngle, courante.phi) && (vertical || memeAngle(controles.azimuthAngle, courante.theta));
  if (pareil && estOrtho() === (courante.cle !== "iso")) return;
  courante = null;
  majBoutons();
}
controles.addEventListener("control", verifier);
controles.addEventListener("sleep", () => arrivee && verifier());
projectionModifiee.on(verifier);

window.addEventListener("keydown", (e) => {
  if (e.key !== "Escape" || barre.hidden || epinglee || !barre.contains(document.activeElement)) return;
  e.stopPropagation();
  ouvrir(false);
  btn.focus();
}, true);

// Touches 1 à 7 (rangée du haut, sans Maj, ou pavé numérique).
window.addEventListener("keydown", (e) => {
  const n = /^(?:Digit|Numpad)([1-7])$/.exec(e.code);
  if (!n || e.ctrlKey || e.metaKey || e.altKey || e.repeat || modeVisite()) return;
  const cible = e.target as HTMLElement | null;
  if (cible?.closest("input, textarea, select, [contenteditable], [role='dialog'], .dialogue")) return;
  if (document.querySelector(".modale-fond:not([hidden]), .annoter, .touches-fond")) return;
  void allerAuPointDeVue(VUES[Number(n[1]) - 1].cle);
});
