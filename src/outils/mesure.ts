// Mesures : distances, cotes en chaîne, contours et surfaces, avec accrochage visible aux
// sommets et aux arêtes.
// - Distance orthogonale par défaut : hauteur, ou horizontale selon l'axe de l'arête
//   cliquée (sinon les axes X / Y de la maquette). La cote se place au second point,
//   avec une ligne de rappel vers le premier. Mode libre pour les cotes obliques.
// - Chaîne : une cote par côté, point après point (comme les cotes de Trimble Connect).
// - Contour : un toucher sur une face (dalle, voile…) cote tous les côtés de son contour,
//   d'après le polygone de la face que donne la bibliothèque (That Open Fragments).
// - Surface : polygone de points, aire (m²) et périmètre.
// Unité au choix (m, cm, mm) pour toutes les cotes.
// Tout est dessiné par-dessus l'image (SVG) : visible à travers les murs, net à tout zoom.
import { completerTir, decalageDe } from "../deplacements";
import { maquettes } from "../registre";
import { calageModifie } from "../calage";
import { jouerBruitage } from "../sons";
import * as THREE from "three";
import * as FRAGS from "@thatopen/fragments";
import * as OBC from "@thatopen/components";
import { alerte, bouton, boutonIcone, composants, cree, demanderConfirmation, el, lanceur, monde, nombre } from "../noyau";
import { definirModeClic } from "../fiche";
import { enregistrerOutil, marquerOutil, ouvrirOutil } from "./panneau";
import { enregistrerDessin, enregistrerEtat } from "../etat-vue";
import { interrupteur, note } from "./ui";

type Point = { point: THREE.Vector3; classe: FRAGS.SnappingClass; p1?: THREE.Vector3; p2?: THREE.Vector3 };
type Axe = "libre" | "hauteur" | "h1" | "h2" | "diametre";
type Calcul = {
  a: THREE.Vector3;
  b: THREE.Vector3;
  axe: Axe;
  valeur: number;
  /** Extrémités de la flèche (la cote est placée au second point). */
  f1: THREE.Vector3;
  f2: THREE.Vector3;
};
type Distance = Calcul & { type: "distance"; trace: SVGGElement; etiquette: HTMLElement };
type Surface = {
  type: "surface";
  points: THREE.Vector3[];
  aire: number;
  perimetre: number;
  trace: SVGGElement;
  etiquette: HTMLElement;
};
/** Cotes en chaîne : une cote par côté ; fermée pour un contour. */
type Chaine = {
  type: "chaine";
  points: THREE.Vector3[];
  fermee: boolean;
  /** Contour d'une face (toucher unique) ou chaîne tracée point par point. */
  contour: boolean;
  trace: SVGGElement;
  /** Conteneur des étiquettes de côtés. */
  etiquette: HTMLElement;
};
type Mesure = Distance | Surface | Chaine;
type Mode = "distance" | "chaine" | "contour" | "surface";
type Unite = "m" | "cm" | "mm";

const HAUT = new THREE.Vector3(0, 1, 0);
const CLE = "nexbim-mesure";
const reglages = { mode: "distance" as Mode, ortho: true, unite: "m" as Unite };
try {
  Object.assign(reglages, JSON.parse(localStorage.getItem(CLE) || "{}"));
} catch {
  // Réglages par défaut.
}
const sauver = () => {
  try {
    localStorage.setItem(CLE, JSON.stringify(reglages));
  } catch {
    // Gardé pour la session.
  }
};

const calque = el("etiquettes");
const SVG = "http://www.w3.org/2000/svg";
const dessin = document.createElementNS(SVG, "svg");
dessin.classList.add("dessin-cotes");
calque.append(dessin);
const svg = <K extends keyof SVGElementTagNameMap>(nom: K, classe: string) => {
  const e = document.createElementNS(SVG, nom);
  e.setAttribute("class", classe);
  return e;
};

const mesures: Mesure[] = [];
let actif = false;
let liste: HTMLElement | undefined;
let actions: HTMLElement | null = null;

// --- Projection et dessin -----------------------------------------------------------

type P2 = { x: number; y: number };
function ecran(p: THREE.Vector3): P2 | null {
  const v = p.clone().project(monde.camera.three);
  if (v.z > 1 || v.z < -1) return null;
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}

const attr = (e: Element, valeurs: Record<string, string | number>) => {
  for (const [k, v] of Object.entries(valeurs)) e.setAttribute(k, String(v));
};

function fleche(poly: SVGPolygonElement, p: P2, dx: number, dy: number, long: number) {
  const larg = long * 0.42;
  const bx = p.x - dx * long;
  const by = p.y - dy * long;
  poly.setAttribute("points", `${p.x},${p.y} ${bx - dy * larg},${by + dx * larg} ${bx + dy * larg},${by - dx * larg}`);
}

function nouveauTraceDistance(apercu = false) {
  const g = svg("g", "trace-cote" + (apercu ? " apercu" : ""));
  g.append(
    svg("line", "cote-rappel"),
    svg("line", "cote-halo"),
    svg("line", "cote-trait"),
    svg("polygon", "cote-fleche"),
    svg("polygon", "cote-fleche"),
  );
  dessin.insertBefore(g, repere);
  return g;
}

function nouveauTraceSurface(apercu = false) {
  const g = svg("g", "trace-surface" + (apercu ? " apercu" : ""));
  g.append(svg("polygon", "surface-fond"), svg("polyline", "surface-bord"), svg("g", "surface-sommets"));
  dessin.insertBefore(g, repere);
  return g;
}

// Lisibilité des étiquettes, à la manière des cotes de xeokit (« labelMinAxisLength ») et des
// visionneuses de plans : une cote dont le trait devient court à l'écran rétrécit, puis
// disparaît ; et quand deux étiquettes se chevauchent, celle du trait le plus long reste.
const COTE_PLEINE = 64; // px : au-delà, étiquette à taille normale
const COTE_MIN = 26; // px : en dessous, étiquette cachée
const ECHELLE_MIN = 0.66;
type Pose = { div: HTMLElement; x: number; y: number; l: number; ech: number };
let poses: Pose[] = [];

/** Place une étiquette ; « l » : longueur à l'écran du trait coté (absent : toujours lisible). */
function placerEtiquette(div: HTMLElement, p: P2 | null, l = Infinity) {
  if (!p || l < COTE_MIN) {
    div.style.display = "none";
    return;
  }
  const ech = l >= COTE_PLEINE ? 1 : ECHELLE_MIN + ((l - COTE_MIN) / (COTE_PLEINE - COTE_MIN)) * (1 - ECHELLE_MIN);
  div.style.display = "";
  div.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, -50%)${ech < 1 ? ` scale(${ech.toFixed(2)})` : ""}`;
  poses.push({ div, x: p.x, y: p.y, l, ech });
}

/** Étiquettes qui se chevauchent : on garde celle du trait le plus long, les autres s'effacent. */
function eviterChevauchements() {
  const gardees: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const p of poses.sort((a, b) => b.l - a.l)) {
    // Taille estimée sans interroger la mise en page (appelé à chaque image).
    const w = ((p.div.textContent?.length ?? 6) * 6.7 + 16) * p.ech;
    const h = 19 * p.ech;
    const b = { x1: p.x - w / 2, y1: p.y - h / 2, x2: p.x + w / 2, y2: p.y + h / 2 };
    if (gardees.some((g) => b.x1 < g.x2 - 2 && b.x2 > g.x1 + 2 && b.y1 < g.y2 - 2 && b.y2 > g.y1 + 2)) p.div.style.display = "none";
    else gardees.push(b);
  }
  poses = [];
}

function tracerDistance(trace: SVGGElement, etiquette: HTMLElement, m: Calcul) {
  const pa = ecran(m.a);
  const p1 = ecran(m.f1);
  const p2 = ecran(m.f2);
  trace.style.display = p1 && p2 ? "" : "none";
  if (!p1 || !p2) {
    placerEtiquette(etiquette, null);
    return;
  }
  const [rappel, halo, trait, fl1, fl2] = [...trace.children] as [
    SVGLineElement,
    SVGLineElement,
    SVGLineElement,
    SVGPolygonElement,
    SVGPolygonElement,
  ];
  const longueur = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
  const dx = (p2.x - p1.x) / longueur;
  const dy = (p2.y - p1.y) / longueur;
  const tete = Math.min(13, longueur / 3);
  for (const l of [halo, trait])
    attr(l, {
      x1: p1.x + dx * tete * 0.6,
      y1: p1.y + dy * tete * 0.6,
      x2: p2.x - dx * tete * 0.6,
      y2: p2.y - dy * tete * 0.6,
    });
  fleche(fl1, p1, -dx, -dy, tete);
  fleche(fl2, p2, dx, dy, tete);
  // Ligne de rappel : du premier point cliqué au départ de la flèche (cote orthogonale).
  const rappelUtile = m.axe !== "libre" && pa && Math.hypot(pa.x - p1.x, pa.y - p1.y) > 2;
  rappel.style.display = rappelUtile ? "" : "none";
  if (rappelUtile && pa) attr(rappel, { x1: pa.x, y1: pa.y, x2: p1.x, y2: p1.y });
  placerEtiquette(etiquette, { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, longueur);
}

function tracerSurface(trace: SVGGElement, etiquette: HTMLElement, points: THREE.Vector3[], fermee: boolean) {
  const ecrans = points.map(ecran);
  const visibles = ecrans.filter((p): p is P2 => !!p);
  const ok = visibles.length === ecrans.length && visibles.length > 0;
  trace.style.display = ok ? "" : "none";
  if (!ok) {
    placerEtiquette(etiquette, null);
    return;
  }
  const [fond, bord, sommets] = [...trace.children] as [SVGPolygonElement, SVGPolylineElement, SVGGElement];
  const suite = visibles.map((p) => `${p.x},${p.y}`).join(" ");
  fond.setAttribute("points", visibles.length >= 3 ? suite : "");
  bord.setAttribute("points", fermee && visibles.length >= 3 ? `${suite} ${visibles[0].x},${visibles[0].y}` : suite);
  while (sommets.children.length < visibles.length) sommets.append(svg("circle", "surface-sommet"));
  while (sommets.children.length > visibles.length) sommets.lastChild!.remove();
  visibles.forEach((p, i) => attr(sommets.children[i], { cx: p.x, cy: p.y, r: 3.2 }));
  const c = visibles.reduce((s, p) => ({ x: s.x + p.x / visibles.length, y: s.y + p.y / visibles.length }), {
    x: 0,
    y: 0,
  });
  placerEtiquette(etiquette, visibles.length >= 3 ? c : null);
}

// --- Cotes en chaîne : un trait fléché et une étiquette par côté -------------------------

function nouveauTraceChaine(apercu = false) {
  const g = svg("g", "trace-chaine" + (apercu ? " apercu" : ""));
  dessin.insertBefore(g, repere);
  return g;
}

/** Côtés d'une chaîne : paires de points consécutifs (et retour au premier si fermée). */
function cotes(points: THREE.Vector3[], fermee: boolean) {
  const n = fermee && points.length >= 3 ? points.length : points.length - 1;
  return Array.from({ length: Math.max(0, n) }, (_, i) => [points[i], points[(i + 1) % points.length]] as const);
}

/** Étiquettes des côtés (valeurs dans l'unité choisie). */
function ecrireEtiquettesChaine(conteneur: HTMLElement, points: THREE.Vector3[], fermee: boolean, apercu = false) {
  const c = cotes(points, fermee);
  while (conteneur.children.length < c.length) conteneur.append(cree("div", "cote cote-chaine" + (apercu ? " apercu" : "")));
  while (conteneur.children.length > c.length) conteneur.lastChild!.remove();
  c.forEach(([a, b], i) => {
    const t = longueur(a.distanceTo(b));
    const e = conteneur.children[i] as HTMLElement;
    if (e.textContent !== t) e.textContent = t;
  });
}

/** Décalage des étiquettes vers l'extérieur de la chaîne, en pixels. */
const ECART_ETIQUETTE = 13;

/** Géométrie à l'écran d'une chaîne : pour chaque côté, ses extrémités et son étiquette. */
function geometrieChaine(ecrans: P2[], fermee: boolean, tete: number, ecart = ECART_ETIQUETTE) {
  const n = ecrans.length;
  const centre = ecrans.reduce((s, p) => ({ x: s.x + p.x / n, y: s.y + p.y / n }), { x: 0, y: 0 });
  const nb = fermee && n >= 3 ? n : n - 1;
  // Contour fermé : le sens de parcours dit de quel côté est l'extérieur, même pour une forme
  // en L ou en U (le centre ne suffit pas pour les côtés rentrants).
  let sens = 0;
  if (fermee && n >= 3) for (let i = 0; i < n; i++) sens += ecrans[i].x * ecrans[(i + 1) % n].y - ecrans[(i + 1) % n].x * ecrans[i].y;
  return Array.from({ length: Math.max(0, nb) }, (_, i) => {
    const p1 = ecrans[i];
    const p2 = ecrans[(i + 1) % n];
    const l = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
    const dx = (p2.x - p1.x) / l;
    const dy = (p2.y - p1.y) / l;
    const milieu = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
    // Normale tournée vers l'extérieur : d'après le sens du contour, sinon à l'opposé du centre.
    let nx = dy;
    let ny = -dx;
    if (sens ? sens < 0 : nx * (milieu.x - centre.x) + ny * (milieu.y - centre.y) < 0) {
      nx = -nx;
      ny = -ny;
    }
    return { p1, p2, dx, dy, l, t: Math.min(tete, l / 3), etiquette: { x: milieu.x + nx * ecart, y: milieu.y + ny * ecart } };
  });
}

function tracerChaine(trace: SVGGElement, conteneur: HTMLElement, points: THREE.Vector3[], fermee: boolean) {
  const ecrans = points.map(ecran);
  const ok = ecrans.length >= 2 && ecrans.every((p) => !!p);
  trace.style.display = ok ? "" : "none";
  conteneur.style.display = ok ? "contents" : "none";
  if (!ok) return;
  const segs = geometrieChaine(ecrans as P2[], fermee, 11);
  while (trace.children.length < segs.length) {
    const g = svg("g", "chaine-cote");
    g.append(svg("line", "cote-halo"), svg("line", "cote-trait"), svg("polygon", "cote-fleche"), svg("polygon", "cote-fleche"));
    trace.append(g);
  }
  while (trace.children.length > segs.length) trace.lastChild!.remove();
  segs.forEach((s, i) => {
    const [halo, trait, f1, f2] = [...trace.children[i].children] as [SVGLineElement, SVGLineElement, SVGPolygonElement, SVGPolygonElement];
    for (const l of [halo, trait]) attr(l, { x1: s.p1.x + s.dx * s.t * 0.6, y1: s.p1.y + s.dy * s.t * 0.6, x2: s.p2.x - s.dx * s.t * 0.6, y2: s.p2.y - s.dy * s.t * 0.6 });
    fleche(f1, s.p1, -s.dx, -s.dy, s.t);
    fleche(f2, s.p2, s.dx, s.dy, s.t);
    const e = conteneur.children[i] as HTMLElement | undefined;
    // Côté court à l'écran : étiquette réduite, puis cachée ; flèches cachées quand elles se touchent.
    if (e) placerEtiquette(e, s.etiquette, s.l);
    f1.style.display = f2.style.display = s.l < 12 ? "none" : "";
  });
}

// --- Contour d'une face : polygone extérieur, côtés alignés fusionnés ------------------------

/**
 * Contour extérieur d'une face, d'après ses triangles (points et indices donnés par
 * l'accrochage aux faces) : arêtes de bord, mises bout à bout ; les sommets alignés et les
 * côtés de moins de 5 mm sont fusionnés. Rend la boucle de plus grande aire.
 */
function contourDeFace(points: ArrayLike<number>, indices: ArrayLike<number>): THREE.Vector3[] | null {
  // Sommets confondus (au dixième de millimètre) : un seul identifiant.
  const ids: number[] = [];
  const uniques: THREE.Vector3[] = [];
  const parCle = new Map<string, number>();
  for (let i = 0; i < points.length / 3; i++) {
    const x = points[i * 3];
    const y = points[i * 3 + 1];
    const z = points[i * 3 + 2];
    const cle = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
    let id = parCle.get(cle);
    if (id === undefined) {
      id = uniques.length;
      uniques.push(new THREE.Vector3(x, y, z));
      parCle.set(cle, id);
    }
    ids.push(id);
  }
  // Arêtes de bord : celles qui n'appartiennent qu'à un seul triangle.
  const compte = new Map<string, [number, number, number]>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    for (const [u, v] of [
      [indices[t], indices[t + 1]],
      [indices[t + 1], indices[t + 2]],
      [indices[t + 2], indices[t]],
    ]) {
      const a = ids[u];
      const b = ids[v];
      if (a === undefined || b === undefined || a === b) continue;
      const cle = a < b ? `${a}-${b}` : `${b}-${a}`;
      const e = compte.get(cle);
      if (e) e[2]++;
      else compte.set(cle, [a, b, 1]);
    }
  }
  const voisins = new Map<number, number[]>();
  for (const [a, b, n] of compte.values()) {
    if (n !== 1) continue;
    (voisins.get(a) ?? voisins.set(a, []).get(a)!).push(b);
    (voisins.get(b) ?? voisins.set(b, []).get(b)!).push(a);
  }
  // Boucles : on suit les arêtes de bord de proche en proche.
  const vues = new Set<string>();
  const boucles: THREE.Vector3[][] = [];
  for (const [depart, liste] of voisins) {
    for (const premierVoisin of liste) {
      const cle0 = depart < premierVoisin ? `${depart}-${premierVoisin}` : `${premierVoisin}-${depart}`;
      if (vues.has(cle0)) continue;
      const boucle = [depart];
      let prec = depart;
      let cour = premierVoisin;
      vues.add(cle0);
      for (let garde = 0; cour !== depart && garde < 10000; garde++) {
        boucle.push(cour);
        const suiv = (voisins.get(cour) ?? []).find((x) => {
          const c = cour < x ? `${cour}-${x}` : `${x}-${cour}`;
          return x !== prec && !vues.has(c);
        });
        if (suiv === undefined) break;
        vues.add(cour < suiv ? `${cour}-${suiv}` : `${suiv}-${cour}`);
        prec = cour;
        cour = suiv;
      }
      if (cour === depart && boucle.length >= 3) boucles.push(boucle.map((i) => uniques[i]));
    }
  }
  if (!boucles.length) return null;
  const exterieur = boucles.reduce((m, b) => (aireDe(b) > aireDe(m) ? b : m));
  return simplifier(exterieur);
}

/** Retire les sommets alignés (moins de 0,5°) et les côtés de moins de 5 mm. */
function simplifier(boucle: THREE.Vector3[]) {
  let pts = boucle.slice();
  for (let change = true; change && pts.length > 3; ) {
    change = false;
    for (let i = 0; i < pts.length && pts.length > 3; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const ab = b.clone().sub(a);
      const bc = c.clone().sub(b);
      const court = ab.length() < 0.005;
      const aligne = ab.lengthSq() > 0 && bc.lengthSq() > 0 && ab.angleTo(bc) < THREE.MathUtils.degToRad(0.5);
      if (court || aligne) {
        pts.splice(i, 1);
        change = true;
        i--;
      }
    }
  }
  pts = pts.filter((p, i) => p.distanceTo(pts[(i + 1) % pts.length]) > 1e-6);
  return pts.length >= 3 ? pts : null;
}

// --- Calculs -------------------------------------------------------------------------

/** Axes horizontaux : ceux de l'arête accrochée si elle est horizontale, sinon X / Y. */
function axesDe(p: Point) {
  if (p.p1 && p.p2) {
    const d = p.p2.clone().sub(p.p1);
    const dh = Math.hypot(d.x, d.z);
    if (dh > 1e-3 && Math.abs(d.y) < dh * 0.2) {
      const h1 = new THREE.Vector3(d.x, 0, d.z).normalize();
      return { h1, h2: new THREE.Vector3().crossVectors(HAUT, h1).normalize() };
    }
  }
  return { h1: new THREE.Vector3(1, 0, 0), h2: new THREE.Vector3(0, 0, 1) };
}

/** Axe dominant (hauteur ou l'un des deux horizontaux) et composante du vecteur d. */
function axeDominant(d: THREE.Vector3, p: Point) {
  const { h1, h2 } = axesDe(p);
  const choix: [Axe, THREE.Vector3, number][] = [
    ["hauteur", HAUT, d.dot(HAUT)],
    ["h1", h1, d.dot(h1)],
    ["h2", h2, d.dot(h2)],
  ];
  return choix.reduce((m, x) => (Math.abs(x[2]) > Math.abs(m[2]) ? x : m));
}

/**
 * Contrainte au clavier après le premier point d'une cote : flèche haut ou bas = cote
 * verticale, flèche gauche ou droite = cote horizontale. La même flèche la retire.
 */
let contrainte: "verticale" | "horizontale" | null = null;

function calculer(a: Point, b: THREE.Vector3): Calcul {
  const d = b.clone().sub(a.point);
  if (contrainte === "verticale") {
    const c = d.dot(HAUT);
    return { a: a.point, b, axe: "hauteur", valeur: Math.abs(c), f1: b.clone().addScaledVector(HAUT, -c), f2: b.clone() };
  }
  if (contrainte === "horizontale") {
    if (reglages.ortho) {
      // Le long de l'axe horizontal du bâtiment le plus proche du pointeur.
      const { h1, h2 } = axesDe(a);
      const c1 = d.dot(h1);
      const c2 = d.dot(h2);
      const [axe, dir, c]: [Axe, THREE.Vector3, number] = Math.abs(c1) >= Math.abs(c2) ? ["h1", h1, c1] : ["h2", h2, c2];
      return { a: a.point, b, axe, valeur: Math.abs(c), f1: b.clone().addScaledVector(dir, -c), f2: b.clone() };
    }
    // Mode libre : distance à plat, dans la direction du pointeur.
    const plat = d.clone().setY(0);
    return { a: a.point, b, axe: "h1", valeur: plat.length(), f1: b.clone().sub(plat), f2: b.clone() };
  }
  if (!reglages.ortho) return { a: a.point, b, axe: "libre", valeur: d.length(), f1: a.point.clone(), f2: b.clone() };
  const [axe, dir, c] = axeDominant(d, a);
  // La cote est placée au second point et remonte jusqu'au niveau du premier.
  return { a: a.point, b, axe, valeur: Math.abs(c), f1: b.clone().addScaledVector(dir, -c), f2: b.clone() };
}

/** Sommet suivant d'une surface, aligné sur l'axe dominant depuis le précédent (mode orthogonal). */
function pointSurface(precedent: Point | null, p: THREE.Vector3) {
  if (!reglages.ortho || !precedent) return p.clone();
  const [, dir, c] = axeDominant(p.clone().sub(precedent.point), precedent);
  return precedent.point.clone().addScaledVector(dir, c);
}

function aireDe(points: THREE.Vector3[]) {
  if (points.length < 3) return 0;
  const n = new THREE.Vector3();
  for (let i = 0; i < points.length; i++) n.add(new THREE.Vector3().crossVectors(points[i], points[(i + 1) % points.length]));
  return n.length() / 2;
}

const perimetreDe = (points: THREE.Vector3[]) =>
  points.reduce((s, p, i) => s + p.distanceTo(points[(i + 1) % points.length]), 0);

const NOMS_AXE: Record<Axe, string> = { libre: "Libre", hauteur: "Hauteur", h1: "Horizontale", h2: "Horizontale", diametre: "Diamètre" };
/** Longueur dans l'unité choisie, décimales fixes : « 12,80 m », « 1 279,9 cm », « 12 799 mm ». */
const FORMATS: Record<Unite, [number, Intl.NumberFormat]> = {
  m: [1, new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })],
  cm: [100, new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })],
  mm: [1000, new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 })],
};
const longueur = (v: number) => {
  const [k, f] = FORMATS[reglages.unite] ?? FORMATS.m;
  return `${f.format(v * k)} ${reglages.unite in FORMATS ? reglages.unite : "m"}`;
};
const texteDistance = (m: { axe: Axe; valeur: number }) =>
  `${m.axe === "diametre" ? "⌀ " : m.axe === "hauteur" ? "↕ " : m.axe === "libre" ? "" : "↔ "}${longueur(m.valeur)}`;
const texteSurface = (aire: number) => `${nombre(aire)} m²`;

// --- Accrochage au survol -------------------------------------------------------------

const repere = svg("g", "repere-accroche");
const arete = svg("line", "arete-accrochee");
const marque = svg("rect", "marque-accroche");
repere.append(arete, marque);
repere.style.display = "none";
dessin.append(repere);

let survol: Point | null = null;

// Accrochage : seulement quand le pointeur est tout près d'un sommet ou d'une arête,
// mesuré en pixels à l'écran (la bibliothèque accrochait jusqu'à 1 m, ce qui, de près,
// faisait sauter le repère très loin du pointeur).
const ACCROCHE_PX = { souris: { sommet: 10, arete: 7 }, doigt: { sommet: 22, arete: 16 } };
const resolveur = composants.get(OBC.SnapResolvers).get();

/** Mètres couverts par un pixel de l'écran, à une profondeur donnée. */
function metresParPixel(profondeur: number) {
  const hauteur = monde.renderer!.three.domElement.clientHeight || 1;
  const cam = monde.camera.three as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / hauteur;
  return (2 * Math.max(profondeur, 0.05) * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / hauteur;
}

async function viserMesure(e: { clientX: number; clientY: number; pointerType?: string }): Promise<Point | null> {
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  const position = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  const seuils = e.pointerType && e.pointerType !== "mouse" ? ACCROCHE_PX.doigt : ACCROCHE_PX.souris;
  // Tolérance de la bibliothèque, en mètres, d'après la profondeur du dernier point visé.
  const cam = monde.camera.three;
  const profondeur = survol
    ? survol.point.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3()))
    : monde.camera.controls.distance;
  resolveur.maxDistance = Math.max(0.003, metresParPixel(profondeur) * seuils.sommet * 1.5);
  let hit: any = completerTir(
    await lanceur.castRay({
      position,
      items: [],
      snappingClasses: [FRAGS.SnappingClass.POINT, FRAGS.SnappingClass.LINE, FRAGS.SnappingClass.FACE],
    } as any),
    position,
  );
  if (!hit?.point) return null;
  // Contrôle à l'écran : accroché trop loin du pointeur, on prend le point de la face.
  const classe = hit.snappingClass;
  if (classe === FRAGS.SnappingClass.POINT || classe === FRAGS.SnappingClass.LINE) {
    const s = ecran(hit.point);
    const limite = classe === FRAGS.SnappingClass.POINT ? seuils.sommet : seuils.arete;
    if (!s || Math.hypot(s.x - e.clientX, s.y - e.clientY) > limite) {
      const brut: any = completerTir(
        await lanceur.castRay({ position, items: [], snappingClasses: [FRAGS.SnappingClass.FACE] } as any),
        position,
      );
      if (!brut?.point) return null;
      hit = { ...brut, snappingClass: FRAGS.SnappingClass.FACE, snappedEdgeP1: undefined, snappedEdgeP2: undefined };
    }
  }
  return {
    point: hit.point.clone(),
    classe: hit.snappingClass ?? FRAGS.SnappingClass.FACE,
    p1: hit.snappedEdgeP1?.clone(),
    p2: hit.snappedEdgeP2?.clone(),
  };
}

/** Triangles d'un élément dans le repère de la scène (gardés pour les survols suivants). */
const geometries = new Map<string, Promise<{ points: number[]; normales: THREE.Vector3[] } | null>>();
// Une maquette recalée change de place : ses triangles gardés ne valent plus.
calageModifie.on(() => geometries.clear());

function trianglesMonde(mid: string, id: number) {
  const cle = `${mid}:${id}`;
  let p = geometries.get(cle);
  if (!p) {
    p = (async () => {
      const m = maquettes.get(mid);
      if (!m) return null;
      const geos = await m.modele.getItemsGeometry([id]);
      m.modele.object.updateMatrixWorld();
      const decalage = decalageDe(mid, id);
      const points: number[] = [];
      const normales: THREE.Vector3[] = [];
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const c = new THREE.Vector3();
      for (const md of geos[0] ?? []) {
        if (!md.positions || !md.indices) continue;
        const brute = md.transform as unknown as { elements?: number[] } | number[];
        const matrice = new THREE.Matrix4()
          .fromArray(Array.isArray(brute) ? brute : (brute.elements ?? new THREE.Matrix4().elements))
          .premultiply(m.modele.object.matrixWorld);
        if (decalage) matrice.premultiply(new THREE.Matrix4().makeTranslation(decalage.x, decalage.y, decalage.z));
        const pos = md.positions;
        const idx = md.indices;
        for (let t = 0; t + 2 < idx.length; t += 3) {
          a.set(pos[idx[t] * 3], pos[idx[t] * 3 + 1], pos[idx[t] * 3 + 2]).applyMatrix4(matrice);
          b.set(pos[idx[t + 1] * 3], pos[idx[t + 1] * 3 + 1], pos[idx[t + 1] * 3 + 2]).applyMatrix4(matrice);
          c.set(pos[idx[t + 2] * 3], pos[idx[t + 2] * 3 + 1], pos[idx[t + 2] * 3 + 2]).applyMatrix4(matrice);
          const n = new THREE.Vector3().crossVectors(b.clone().sub(a), c.clone().sub(a));
          if (n.lengthSq() < 1e-12) continue;
          points.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
          normales.push(n.normalize());
        }
      }
      return { points, normales };
    })().catch(() => null);
    geometries.set(cle, p);
    if (geometries.size > 60) geometries.delete(geometries.keys().next().value!);
  }
  return p;
}

/**
 * Face de l'élément autour du point visé, par croissance de proche en proche : on part du
 * triangle touché et on ajoute les triangles voisins (arête commune) tant que l'angle avec le
 * voisin reste faible (10°) et l'orientation proche de celle de départ (25°). Le dessus d'une
 * dalle en pente légère (forme de pente, toiture) reste ainsi une seule face ; le chant de la
 * dalle (à 90°) l'arrête.
 */
async function faceAutour(mid: string, id: number, point: THREE.Vector3, normale: THREE.Vector3) {
  const geo = await trianglesMonde(mid, id);
  if (!geo || !geo.normales.length) return null;
  const nt = geo.normales.length;
  const n = normale.clone().normalize();
  // Sommets confondus et arêtes partagées.
  const cleSommet = (i: number) =>
    `${Math.round(geo.points[i * 3] * 1e4)},${Math.round(geo.points[i * 3 + 1] * 1e4)},${Math.round(geo.points[i * 3 + 2] * 1e4)}`;
  const sommets = new Map<string, number>();
  const s3 = new Int32Array(nt * 3);
  for (let i = 0; i < nt * 3; i++) {
    const c = cleSommet(i);
    let v = sommets.get(c);
    if (v === undefined) sommets.set(c, (v = sommets.size));
    s3[i] = v;
  }
  const parArete = new Map<string, number[]>();
  for (let t = 0; t < nt; t++)
    for (let k = 0; k < 3; k++) {
      const a = s3[t * 3 + k];
      const b = s3[t * 3 + ((k + 1) % 3)];
      if (a === b) continue;
      const cle = a < b ? `${a}-${b}` : `${b}-${a}`;
      (parArete.get(cle) ?? parArete.set(cle, []).get(cle)!).push(t);
    }
  // Triangle de départ : celui qui contient le point visé, orienté comme la face touchée.
  const tri = new THREE.Triangle();
  const proche = new THREE.Vector3();
  let depart = -1;
  let meilleur = Infinity;
  for (let t = 0; t < nt; t++) {
    if (geo.normales[t].dot(n) < 0.9) continue;
    tri.a.fromArray(geo.points, t * 9);
    tri.b.fromArray(geo.points, t * 9 + 3);
    tri.c.fromArray(geo.points, t * 9 + 6);
    tri.closestPointToPoint(point, proche);
    const d = proche.distanceTo(point);
    if (d < meilleur) {
      meilleur = d;
      depart = t;
    }
  }
  if (depart < 0 || meilleur > 0.02) return null;
  const voisin = Math.cos(THREE.MathUtils.degToRad(10));
  const general = Math.cos(THREE.MathUtils.degToRad(25));
  const douce = Math.cos(THREE.MathUtils.degToRad(50));
  const facettes: THREE.Vector3[] = [];
  const n0 = geo.normales[depart];
  const pris = new Uint8Array(nt);
  const file = [depart];
  pris[depart] = 1;
  while (file.length) {
    const t = file.pop()!;
    for (let k = 0; k < 3; k++) {
      const a = s3[t * 3 + k];
      const b = s3[t * 3 + ((k + 1) % 3)];
      for (const u of parArete.get(a < b ? `${a}-${b}` : `${b}-${a}`) ?? []) {
        if (pris[u]) continue;
        if (geo.normales[u].dot(geo.normales[t]) < voisin || geo.normales[u].dot(n0) < general) {
          // Facette voisine à peine tournée (moins de 50°) : la face fait partie d'un fût rond.
          const d = geo.normales[u].dot(geo.normales[t]);
          if (d > douce && d < 0.9995) facettes.push(geo.normales[u]);
          continue;
        }
        pris[u] = 1;
        file.push(u);
      }
    }
  }
  const points: number[] = [];
  // Surface courbe (fût de poteau rond, de pieu, de gaine) : les normales tournent autour d'un
  // axe. On ne cote alors que la longueur le long de cet axe, pas les facettes.
  let ecart = n0;
  for (let t = 0; t < nt; t++) {
    if (!pris[t]) continue;
    points.push(...geo.points.slice(t * 9, t * 9 + 9));
    if (geo.normales[t].dot(n0) < ecart.dot(n0)) ecart = geo.normales[t];
  }
  const boucle = contourDeFace(points, Array.from({ length: points.length / 3 }, (_, i) => i));
  if (!boucle) return null;
  let longueurAxe: [THREE.Vector3, THREE.Vector3] | undefined;
  const courbe = ecart.dot(n0) < Math.cos(THREE.MathUtils.degToRad(4));
  // Fût à facettes (peu de côtés) : la face touchée est plane, mais ses deux voisines tournent
  // autour du même axe, une de chaque côté. Un simple pan de toiture ne remplit pas ces conditions.
  let facette: THREE.Vector3 | null = null;
  if (!courbe) {
    const axes = facettes.map((f) => new THREE.Vector3().crossVectors(n0, f).normalize());
    const i = axes.findIndex((a, k) => axes.some((b, j) => j !== k && a.dot(b) < -0.98));
    if (i >= 0) facette = facettes[i];
  }
  if (courbe || facette) {
    const axe = new THREE.Vector3().crossVectors(n0, courbe ? ecart : facette!).normalize();
    let min = Infinity;
    let max = -Infinity;
    const v = new THREE.Vector3();
    for (let i = 0; i < points.length; i += 3) {
      const d = v.set(points[i], points[i + 1], points[i + 2]).dot(axe);
      min = Math.min(min, d);
      max = Math.max(max, d);
    }
    // Largeur de la bande touchée : un fût à facettes est plus long que large.
    const travers = new THREE.Vector3().crossVectors(axe, n0).normalize();
    let l1 = Infinity;
    let l2 = -Infinity;
    for (let i = 0; i < points.length; i += 3) {
      const d = v.set(points[i], points[i + 1], points[i + 2]).dot(travers);
      l1 = Math.min(l1, d);
      l2 = Math.max(l2, d);
    }
    const d0 = point.dot(axe);
    if (max - min > 1e-3 && (courbe || max - min >= (l2 - l1) * 1.5)) longueurAxe = [point.clone().addScaledVector(axe, min - d0), point.clone().addScaledVector(axe, max - d0)];
  }
  return { boucle, longueurAxe };
}

/** Ce que le mode Contour propose pour une face : ses côtés, ou une seule cote bien choisie. */
type Proposition =
  | { genre: "contour"; boucle: THREE.Vector3[] }
  | { genre: "cote"; boucle: THREE.Vector3[]; calcul: Calcul };

/**
 * Cote « intelligente » d'une face : un disque (bout de poteau rond, de pieu, de tube) donne
 * son diamètre ; une surface courbe, sa seule longueur ; une face plane, tous ses côtés.
 */
function proposer(boucle: THREE.Vector3[], longueurAxe?: [THREE.Vector3, THREE.Vector3]): Proposition {
  if (longueurAxe) {
    const [a, b] = longueurAxe;
    const vertical = Math.abs(b.clone().sub(a).normalize().y) > 0.985;
    return { genre: "cote", boucle, calcul: { a: a.clone(), b: b.clone(), axe: vertical ? "hauteur" : "libre", valeur: a.distanceTo(b), f1: a.clone(), f2: b.clone() } };
  }
  const n = boucle.length;
  if (n >= 8) {
    const c = boucle.reduce((s, p) => s.addScaledVector(p, 1 / n), new THREE.Vector3());
    const rayons = boucle.map((p) => p.distanceTo(c));
    const r = rayons.reduce((s, x) => s + x, 0) / n;
    const cotes = boucle.map((p, i) => p.distanceTo(boucle[(i + 1) % n]));
    const moyen = cotes.reduce((s, x) => s + x, 0) / n;
    const rond = r > 1e-3 && rayons.every((x) => Math.abs(x - r) < r * 0.06) && cotes.every((x) => x < moyen * 2.2);
    if (rond) {
      // Diamètre tracé à l'horizontale quand c'est possible (lisible), par le centre.
      const normale = new THREE.Vector3().crossVectors(boucle[0].clone().sub(c), boucle[Math.floor(n / 4)].clone().sub(c)).normalize();
      let dir = new THREE.Vector3().crossVectors(normale, new THREE.Vector3(0, 1, 0));
      if (dir.lengthSq() < 1e-4) dir = boucle[0].clone().sub(c);
      dir.normalize();
      const a = c.clone().addScaledVector(dir, -r);
      const b = c.clone().addScaledVector(dir, r);
      return { genre: "cote", boucle, calcul: { a, b: b.clone(), axe: "diametre", valeur: 2 * r, f1: a.clone(), f2: b } };
    }
  }
  return { genre: "contour", boucle };
}

/** Contour de la face visée (mode Contour), ou null hors d'une face plane. */
async function viserFace(e: { clientX: number; clientY: number }): Promise<Proposition | null> {
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  const position = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  const hit: any = await lanceur.castRay({ position, items: [], snappingClasses: [FRAGS.SnappingClass.FACE] } as any);
  if (!hit?.point) return null;
  const face = hit.facePoints && hit.faceIndices ? contourDeFace(hit.facePoints, hit.faceIndices) : null;
  // La face est recomposée à partir des triangles de l'élément (dessus de dalle entier, même
  // en pente ou maillé) ; à défaut, le polygone de face donné par la bibliothèque.
  const mid = hit.fragments?.modelId;
  let normale: THREE.Vector3 | null = hit.normal ? hit.normal.clone() : null;
  if (hit.facePoints?.length >= 9) {
    // Normale tirée des points de la face (coordonnées de la scène), plus sûre.
    const f = hit.facePoints as ArrayLike<number>;
    const a = new THREE.Vector3(f[0], f[1], f[2]);
    const n = new THREE.Vector3()
      .subVectors(new THREE.Vector3(f[3], f[4], f[5]), a)
      .cross(new THREE.Vector3(f[6], f[7], f[8]).sub(a));
    if (n.lengthSq() > 1e-12) normale = n.normalize();
  }
  if (mid && hit.localId != null && normale) {
    const recomposee = await faceAutour(mid, hit.localId, hit.point, normale);
    if (recomposee) return proposer(recomposee.boucle, recomposee.longueurAxe);
  }
  return face ? proposer(face) : null;
}

function tracerRepere() {
  const p = actif && survol ? ecran(survol.point) : null;
  repere.style.display = p ? "" : "none";
  if (!survol || !p) return;
  const classe = survol.classe;
  const taille = classe === FRAGS.SnappingClass.POINT ? 10 : classe === FRAGS.SnappingClass.LINE ? 9 : 7;
  attr(marque, { x: p.x - taille / 2, y: p.y - taille / 2, width: taille, height: taille });
  marque.setAttribute("rx", classe === FRAGS.SnappingClass.FACE ? String(taille / 2) : "1");
  marque.setAttribute("transform", classe === FRAGS.SnappingClass.LINE ? `rotate(45 ${p.x} ${p.y})` : "");
  const e1 = classe === FRAGS.SnappingClass.LINE && survol.p1 ? ecran(survol.p1) : null;
  const e2 = classe === FRAGS.SnappingClass.LINE && survol.p2 ? ecran(survol.p2) : null;
  arete.style.display = e1 && e2 ? "" : "none";
  if (e1 && e2) attr(arete, { x1: e1.x, y1: e1.y, x2: e2.x, y2: e2.y });
}

// --- Saisie en cours ------------------------------------------------------------------

let premier: Point | null = null;
let apercuDistance: { trace: SVGGElement; etiquette: HTMLElement; m: Calcul } | null = null;
let polygone: Point[] = [];
let apercuSurface: { trace: SVGGElement; etiquette: HTMLElement } | null = null;
let chaine: Point[] = [];
let apercuChaine: { trace: SVGGElement; etiquette: HTMLElement } | null = null;
/** Mode Contour : contour de la face survolée, et son aperçu. */
let faceSurvol: THREE.Vector3[] | null = null;
let propositionSurvol: Proposition | null = null;
let apercuContour: { trace: SVGGElement; etiquette: HTMLElement } | null = null;

function oublierContour() {
  faceSurvol = null;
  apercuContour?.trace.remove();
  apercuContour?.etiquette.remove();
  apercuContour = null;
}

function oublierSaisie() {
  chaine = [];
  apercuChaine?.trace.remove();
  apercuChaine?.etiquette.remove();
  apercuChaine = null;
  oublierContour();
  premier = null;
  contrainte = null;
  apercuDistance?.trace.remove();
  apercuDistance?.etiquette.remove();
  apercuDistance = null;
  polygone = [];
  apercuSurface?.trace.remove();
  apercuSurface?.etiquette.remove();
  apercuSurface = null;
  majActions();
}

function pointsApercuChaine() {
  const pts = chaine.map((p) => p.point);
  if (survol) pts.push(pointSurface(chaine[chaine.length - 1] ?? null, survol.point));
  return pts;
}

function pointsApercuSurface() {
  const pts = polygone.map((p) => p.point);
  if (survol) pts.push(pointSurface(polygone[polygone.length - 1] ?? null, survol.point));
  return pts;
}

function majApercus() {
  if (premier && survol) {
    if (!apercuDistance) {
      const etiquette = cree("div", "cote apercu");
      calque.append(etiquette);
      apercuDistance = { trace: nouveauTraceDistance(true), etiquette, m: calculer(premier, survol.point) };
    }
    apercuDistance.m = calculer(premier, survol.point);
    apercuDistance.etiquette.textContent = texteDistance(apercuDistance.m);
  }
  if (polygone.length) {
    if (!apercuSurface) {
      const etiquette = cree("div", "cote surface apercu");
      calque.append(etiquette);
      apercuSurface = { trace: nouveauTraceSurface(true), etiquette };
    }
    apercuSurface.etiquette.textContent = texteSurface(aireDe(pointsApercuSurface()));
  }
  if (chaine.length) {
    if (!apercuChaine) {
      const etiquette = cree("div", "cotes-chaine");
      calque.append(etiquette);
      apercuChaine = { trace: nouveauTraceChaine(true), etiquette };
    }
    ecrireEtiquettesChaine(apercuChaine.etiquette, pointsApercuChaine(), false, true);
  }
  if (faceSurvol) {
    if (!apercuContour) {
      const etiquette = cree("div", "cote surface apercu");
      calque.append(etiquette);
      apercuContour = { trace: nouveauTraceSurface(true), etiquette };
    }
    apercuContour.etiquette.textContent =
      propositionSurvol?.genre === "cote"
        ? `${propositionSurvol.calcul.axe === "diametre" ? "Diamètre" : propositionSurvol.calcul.axe === "hauteur" ? "Hauteur" : "Longueur"} ${longueur(propositionSurvol.calcul.valeur)} · toucher pour coter`
        : `${faceSurvol.length} côtés · toucher pour coter`;
  } else if (apercuContour) oublierContour();
}

function retracer() {
  poses = [];
  for (const m of mesures) {
    if (m.type === "distance") tracerDistance(m.trace, m.etiquette, m);
    else if (m.type === "chaine") tracerChaine(m.trace, m.etiquette, m.points, m.fermee);
    else tracerSurface(m.trace, m.etiquette, m.points, true);
  }
  if (apercuDistance) tracerDistance(apercuDistance.trace, apercuDistance.etiquette, apercuDistance.m);
  if (apercuSurface) tracerSurface(apercuSurface.trace, apercuSurface.etiquette, pointsApercuSurface(), false);
  if (apercuChaine) tracerChaine(apercuChaine.trace, apercuChaine.etiquette, pointsApercuChaine(), false);
  if (apercuContour && faceSurvol) tracerSurface(apercuContour.trace, apercuContour.etiquette, faceSurvol, true);
  eviterChevauchements();
  tracerRepere();
}
monde.renderer!.onAfterUpdate.add(retracer);

// Survol à la souris : un seul calcul à la fois, au plus une fois par image.
const canvas = monde.renderer!.three.domElement;
let enCalcul = false;
let dernier: PointerEvent | null = null;
canvas.addEventListener("pointermove", (e) => {
  if (!actif || e.pointerType !== "mouse" || e.buttons !== 0) return;
  dernier = e;
  if (enCalcul) return;
  enCalcul = true;
  requestAnimationFrame(async () => {
    try {
      if (reglages.mode === "contour") {
        survol = null;
        propositionSurvol = await viserFace(dernier!);
        faceSurvol = propositionSurvol?.boucle ?? null;
      } else survol = await viserMesure(dernier!);
      majApercus();
      retracer();
    } catch (err) {
      console.warn(err);
    } finally {
      enCalcul = false;
    }
  });
});
canvas.addEventListener("pointerleave", () => {
  survol = null;
  if (faceSurvol) oublierContour();
  retracer();
});

// --- Validation des clics --------------------------------------------------------------

/** Le toucher ferme-t-il la chaîne ou la surface en cours (près de son premier point) ? */
function fermeture(e: PointerEvent, points: Point[]) {
  const debut = points.length >= 3 ? ecran(points[0].point) : null;
  return !!debut && Math.hypot(debut.x - e.clientX, debut.y - e.clientY) < 14;
}

async function toucher(e: PointerEvent) {
  // Le bruitage part tout de suite, avant la recherche du point (qui peut prendre un instant
  // sur une grosse maquette) : il doit coller au toucher.
  const pose =
    reglages.mode === "contour" ||
    (reglages.mode === "distance" && !!premier) ||
    (reglages.mode === "chaine" && fermeture(e, chaine)) ||
    (reglages.mode === "surface" && fermeture(e, polygone));
  jouerBruitage(pose ? "cote" : "cote_point");
  if (reglages.mode === "contour") {
    const proposition = await viserFace(e);
    oublierContour();
    if (!proposition) {
      alerte("Touchez une face : dessus de dalle, voile, plancher, poteau…", 3000);
      return;
    }
    if (proposition.genre === "cote") {
      // Rond ou surface courbe : une seule cote (diamètre, hauteur ou longueur).
      const m = proposition.calcul;
      const etiquette = cree("div", "cote", texteDistance(m));
      calque.append(etiquette);
      const mesure: Distance = { type: "distance", ...m, trace: nouveauTraceDistance(), etiquette };
      mesures.push(mesure);
      tracerDistance(mesure.trace, mesure.etiquette, mesure);
      dessinerListe();
      return;
    }
    ajouterChaine(proposition.boucle, true, true, false);
    return;
  }
  const v = await viserMesure(e);
  if (!v) {
    alerte("Touchez un élément de la maquette.", 2500);
    return;
  }
  survol = v;
  if (reglages.mode === "distance") {
    if (!premier) {
      premier = v;
      majApercus();
      retracer();
      majActions();
      return;
    }
    const m = calculer(premier, v.point);
    oublierSaisie();
    if (m.valeur < 1e-4) return;
    const etiquette = cree("div", "cote", texteDistance(m));
    calque.append(etiquette);
    const mesure: Distance = { type: "distance", ...m, trace: nouveauTraceDistance(), etiquette };
    mesures.push(mesure);
    tracerDistance(mesure.trace, mesure.etiquette, mesure);
    dessinerListe();
    return;
  }
  if (reglages.mode === "chaine") {
    // Un clic près du premier point ferme le contour.
    if (fermeture(e, chaine)) {
      terminerChaine(true, false);
      return;
    }
    const p = pointSurface(chaine[chaine.length - 1] ?? null, v.point);
    if (chaine.length && p.distanceTo(chaine[chaine.length - 1].point) < 1e-4) return;
    chaine.push({ ...v, point: p });
    majApercus();
    retracer();
    majActions();
    return;
  }
  // Surface : un clic près du premier sommet ferme le polygone.
  if (fermeture(e, polygone)) {
    terminerSurface(false);
    return;
  }
  polygone.push({ ...v, point: pointSurface(polygone[polygone.length - 1] ?? null, v.point) });
  majApercus();
  retracer();
  majActions();
}

/** Nouvelle chaîne de cotes (une par côté). */
function ajouterChaine(points: THREE.Vector3[], fermee: boolean, contour: boolean, son = true) {
  const etiquette = cree("div", "cotes-chaine");
  calque.append(etiquette);
  const m: Chaine = { type: "chaine", points, fermee, contour, trace: nouveauTraceChaine(), etiquette };
  ecrireEtiquettesChaine(etiquette, points, fermee);
  mesures.push(m);
  if (son) jouerBruitage("cote");
  tracerChaine(m.trace, m.etiquette, points, fermee);
  dessinerListe();
}

function terminerChaine(fermee: boolean, son = true) {
  const points = chaine.map((p) => p.point);
  oublierSaisie();
  if (points.length < 2) {
    alerte("Une chaîne demande au moins 2 points.", 2500);
    return;
  }
  ajouterChaine(points, fermee && points.length >= 3, false, son);
}

function terminerSurface(son = true) {
  const points = polygone.map((p) => p.point);
  oublierSaisie();
  if (points.length < 3) {
    alerte("Une surface demande au moins 3 points.", 2500);
    return;
  }
  const aire = aireDe(points);
  const etiquette = cree("div", "cote surface", texteSurface(aire));
  calque.append(etiquette);
  const mesure: Surface = {
    type: "surface",
    points,
    aire,
    perimetre: perimetreDe(points),
    trace: nouveauTraceSurface(),
    etiquette,
  };
  mesures.push(mesure);
  if (son) jouerBruitage("cote");
  tracerSurface(mesure.trace, mesure.etiquette, points, true);
  dessinerListe();
}

window.addEventListener(
  "keydown",
  (e) => {
    if (!actif) return;
    // Premier point posé : les flèches contraignent la cote (au lieu de tourner la vue).
    const fleche = e.key === "ArrowUp" || e.key === "ArrowDown" ? "verticale" : e.key === "ArrowLeft" || e.key === "ArrowRight" ? "horizontale" : null;
    if (fleche && premier && reglages.mode === "distance" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const c = e.target as HTMLElement | null;
      if (c?.closest("input, textarea, select, [contenteditable]")) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.repeat) return;
      contrainte = contrainte === fleche ? null : fleche;
      alerte(
        contrainte === "verticale"
          ? "↕ Cote verticale. Flèche haut ou bas pour libérer."
          : contrainte === "horizontale"
            ? "↔ Cote horizontale. Flèche gauche ou droite pour libérer."
            : "Cote libérée.",
        2200,
      );
      majApercus();
      retracer();
      return;
    }
    if (e.key === "Enter" && polygone.length) terminerSurface();
    else if (e.key === "Enter" && chaine.length) terminerChaine(false);
    else if (e.key === "Escape" && (premier || polygone.length || chaine.length)) {
      e.stopImmediatePropagation();
      oublierSaisie();
    } else if (e.key === "Escape") {
      // Rien en cours de saisie : Échap quitte la mesure et revient à la sélection.
      const c = e.target as HTMLElement | null;
      if (c?.closest("input, textarea, select, [contenteditable]") || [...document.querySelectorAll(".dialogue, [role='dialog'], .pswp, .annoter")].some((d) => d.getClientRects().length)) return;
      e.stopImmediatePropagation();
      ouvrirOutil("selection");
    }
  },
  true,
);

// --- État des cotes (enregistré avec une capture) et dessin dans une image ---------------

type V3 = [number, number, number];
export type EtatCote =
  | { t: "d"; a: V3; b: V3; axe: Axe; v: number; f1: V3; f2: V3 }
  | { t: "s"; p: V3[]; aire: number; per: number }
  | { t: "c"; p: V3[]; f: boolean; k: boolean };

const v3 = (p: THREE.Vector3): V3 => [p.x, p.y, p.z];
const vec = (a: number[]) => new THREE.Vector3(a[0], a[1], a[2]);

export function etatCotes(): EtatCote[] {
  return mesures.map((m): EtatCote =>
    m.type === "distance"
      ? { t: "d", a: v3(m.a), b: v3(m.b), axe: m.axe, v: m.valeur, f1: v3(m.f1), f2: v3(m.f2) }
      : m.type === "chaine"
        ? { t: "c", p: m.points.map(v3), f: m.fermee, k: m.contour }
        : { t: "s", p: m.points.map(v3), aire: m.aire, per: m.perimetre },
  );
}

/** Remplace les cotes affichées par celles données (vue d'une capture). */
export function remplacerCotes(liste: EtatCote[]) {
  oublierSaisie();
  for (const m of [...mesures]) {
    m.trace.remove();
    m.etiquette.remove();
  }
  mesures.length = 0;
  for (const c of liste ?? []) {
    if (c.t === "d") {
      const calcul: Calcul = { a: vec(c.a), b: vec(c.b), axe: c.axe, valeur: c.v, f1: vec(c.f1), f2: vec(c.f2) };
      const etiquette = cree("div", "cote", texteDistance(calcul));
      calque.append(etiquette);
      const m: Distance = { type: "distance", ...calcul, trace: nouveauTraceDistance(), etiquette };
      mesures.push(m);
      tracerDistance(m.trace, m.etiquette, m);
    } else if (c.t === "s" && c.p?.length >= 3) {
      const points = c.p.map(vec);
      const etiquette = cree("div", "cote surface", texteSurface(c.aire));
      calque.append(etiquette);
      const m: Surface = { type: "surface", points, aire: c.aire, perimetre: c.per, trace: nouveauTraceSurface(), etiquette };
      mesures.push(m);
      tracerSurface(m.trace, m.etiquette, points, true);
    } else if (c.t === "c" && c.p?.length >= 2) {
      const points = c.p.map(vec);
      const etiquette = cree("div", "cotes-chaine");
      calque.append(etiquette);
      const m: Chaine = { type: "chaine", points, fermee: !!c.f, contour: !!c.k, trace: nouveauTraceChaine(), etiquette };
      ecrireEtiquettesChaine(etiquette, points, m.fermee);
      mesures.push(m);
      tracerChaine(m.trace, m.etiquette, points, m.fermee);
    }
  }
  dessinerListe();
}

enregistrerEtat("cotes", etatCotes, remplacerCotes, 3);
enregistrerDessin((g, l, h, k) => dessinerCotes(g, l, h, k));

/** Projection d'un point de la scène dans une image de largeur l × hauteur h (vue actuelle). */
function versImage(p: THREE.Vector3, l: number, h: number): P2 | null {
  const v = p.clone().project(monde.camera.three);
  if (v.z > 1 || v.z < -1) return null;
  return { x: ((v.x + 1) / 2) * l, y: ((1 - v.y) / 2) * h };
}

const VERT = "#4cf08a";
const HALO = "rgba(4, 20, 10, 0.6)";

function pastille(g: CanvasRenderingContext2D, texte: string, p: P2, k: number) {
  g.save();
  g.font = `700 ${11.5 * k}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
  const l = g.measureText(texte).width + 14 * k;
  const h = 18 * k;
  const x = p.x - l / 2;
  const y = p.y - h / 2;
  g.shadowColor = "rgba(0, 0, 0, 0.45)";
  g.shadowBlur = 4 * k;
  g.shadowOffsetY = 1 * k;
  g.beginPath();
  g.roundRect(x, y, l, h, h / 2);
  g.fillStyle = VERT;
  g.fill();
  g.shadowColor = "transparent";
  g.lineWidth = 1 * k;
  g.strokeStyle = "rgba(6, 36, 15, 0.55)";
  g.stroke();
  g.fillStyle = "#052611";
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(texte, p.x, p.y + 0.5 * k);
  g.restore();
}

function flecheImage(g: CanvasRenderingContext2D, p: P2, dx: number, dy: number, long: number) {
  const larg = long * 0.42;
  const bx = p.x - dx * long;
  const by = p.y - dy * long;
  g.beginPath();
  g.moveTo(p.x, p.y);
  g.lineTo(bx - dy * larg, by + dx * larg);
  g.lineTo(bx + dy * larg, by - dx * larg);
  g.closePath();
  g.fill();
  g.stroke();
}

/**
 * Dessine les cotes affichées dans une image de la vue (capture, remarque) : mêmes traits,
 * flèches et étiquettes qu'à l'écran. k : échelle des traits (1 = taille écran).
 */
export function dessinerCotes(g: CanvasRenderingContext2D, l: number, h: number, k = 1) {
  if (!mesures.length) return;
  g.save();
  g.lineCap = "round";
  g.lineJoin = "round";
  for (const m of mesures) {
    if (m.type === "distance") {
      const p1 = versImage(m.f1, l, h);
      const p2 = versImage(m.f2, l, h);
      if (!p1 || !p2) continue;
      const pa = versImage(m.a, l, h);
      const longueur = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1;
      const dx = (p2.x - p1.x) / longueur;
      const dy = (p2.y - p1.y) / longueur;
      const tete = Math.min(13 * k, longueur / 3);
      if (m.axe !== "libre" && pa && Math.hypot(pa.x - p1.x, pa.y - p1.y) > 2 * k) {
        g.save();
        g.setLineDash([4 * k, 3 * k]);
        g.globalAlpha = 0.85;
        g.strokeStyle = VERT;
        g.lineWidth = 1.2 * k;
        g.beginPath();
        g.moveTo(pa.x, pa.y);
        g.lineTo(p1.x, p1.y);
        g.stroke();
        g.restore();
      }
      const x1 = p1.x + dx * tete * 0.6;
      const y1 = p1.y + dy * tete * 0.6;
      const x2 = p2.x - dx * tete * 0.6;
      const y2 = p2.y - dy * tete * 0.6;
      for (const [couleur, largeur] of [
        [HALO, 5],
        [VERT, 2.2],
      ] as const) {
        g.strokeStyle = couleur;
        g.lineWidth = largeur * k;
        g.beginPath();
        g.moveTo(x1, y1);
        g.lineTo(x2, y2);
        g.stroke();
      }
      g.fillStyle = VERT;
      g.strokeStyle = HALO;
      g.lineWidth = 1 * k;
      flecheImage(g, p1, -dx, -dy, tete);
      flecheImage(g, p2, dx, dy, tete);
      pastille(g, texteDistance(m), { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 }, k);
    } else if (m.type === "chaine") {
      const pts = m.points.map((p) => versImage(p, l, h));
      if (pts.some((p) => !p) || pts.length < 2) continue;
      const segs = geometrieChaine(pts as P2[], m.fermee, 11 * k, ECART_ETIQUETTE * k);
      const cs = cotes(m.points, m.fermee);
      segs.forEach((sg, i) => {
        for (const [couleur, largeur] of [
          [HALO, 5],
          [VERT, 2.2],
        ] as const) {
          g.strokeStyle = couleur;
          g.lineWidth = largeur * k;
          g.beginPath();
          g.moveTo(sg.p1.x + sg.dx * sg.t * 0.6, sg.p1.y + sg.dy * sg.t * 0.6);
          g.lineTo(sg.p2.x - sg.dx * sg.t * 0.6, sg.p2.y - sg.dy * sg.t * 0.6);
          g.stroke();
        }
        g.fillStyle = VERT;
        g.strokeStyle = HALO;
        g.lineWidth = 1 * k;
        flecheImage(g, sg.p1, -sg.dx, -sg.dy, sg.t);
        flecheImage(g, sg.p2, sg.dx, sg.dy, sg.t);
      });
      segs.forEach((sg, i) => {
        if (sg.l > 18 * k) pastille(g, longueur(cs[i][0].distanceTo(cs[i][1])), sg.etiquette, k * 0.92);
      });
    } else {
      const pts = m.points.map((p) => versImage(p, l, h));
      if (pts.some((p) => !p) || pts.length < 3) continue;
      const ps = pts as P2[];
      g.beginPath();
      ps.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.closePath();
      g.fillStyle = "rgba(76, 240, 138, 0.2)";
      g.fill();
      g.strokeStyle = VERT;
      g.lineWidth = 2 * k;
      g.stroke();
      for (const p of ps) {
        g.beginPath();
        g.arc(p.x, p.y, 3.2 * k, 0, Math.PI * 2);
        g.fillStyle = VERT;
        g.fill();
        g.lineWidth = 1 * k;
        g.strokeStyle = "rgba(4, 20, 10, 0.7)";
        g.stroke();
      }
      const c = ps.reduce((s, p) => ({ x: s.x + p.x / ps.length, y: s.y + p.y / ps.length }), { x: 0, y: 0 });
      pastille(g, texteSurface(m.aire), c, k);
    }
  }
  g.restore();
}

// --- Panneau ---------------------------------------------------------------------------

function supprimer(m: Mesure) {
  jouerBruitage("suppression");
  m.trace.remove();
  m.etiquette.remove();
  mesures.splice(mesures.indexOf(m), 1);
  dessinerListe();
}

function dessinerListe() {
  marquerOutil("mesure", mesures.length ? String(mesures.length) : false);
  const l = liste;
  if (!l) return;
  l.replaceChildren();
  mesures.forEach((m, i) => {
    const rang = cree("div", "resultat");
    const txt = cree("div", "resultat-texte");
    if (m.type === "distance") {
      txt.append(
        cree("strong", "", `${i + 1}. ${NOMS_AXE[m.axe]} ${longueur(m.valeur)}`),
        cree(
          "span",
          "petit",
          m.axe === "libre" ? "cote oblique" : `en ligne droite : ${longueur(m.a.distanceTo(m.b))}`,
        ),
      );
    } else if (m.type === "chaine") {
      const total = cotes(m.points, m.fermee).reduce((t, [a, b]) => t + a.distanceTo(b), 0);
      const nb = cotes(m.points, m.fermee).length;
      txt.append(
        cree("strong", "", `${i + 1}. ${m.contour ? "Contour" : "Chaîne"} · ${nb} côté${nb > 1 ? "s" : ""}`),
        cree("span", "petit", `${m.fermee ? "périmètre" : "longueur totale"} ${longueur(total)}${m.fermee ? ` · aire ${nombre(aireDe(m.points))} m²` : ""}`),
      );
    } else {
      txt.append(
        cree("strong", "", `${i + 1}. Surface ${nombre(m.aire)} m²`),
        cree("span", "petit", `${m.points.length} sommets · périmètre ${longueur(m.perimetre)}`),
      );
    }
    rang.append(txt, boutonIcone("retirer", () => supprimer(m), "Supprimer cette mesure"));
    l.append(rang);
  });
}

/** Unité changée : toutes les étiquettes et la liste sont réécrites. */
function majTextes() {
  for (const m of mesures) {
    if (m.type === "distance") m.etiquette.textContent = texteDistance(m);
    else if (m.type === "chaine") ecrireEtiquettesChaine(m.etiquette, m.points, m.fermee);
  }
  majApercus();
  retracer();
  dessinerListe();
}

function majActions() {
  if (!actions) return;
  actions.replaceChildren();
  if (polygone.length) {
    actions.append(
      bouton("btn principal", `Terminer (${polygone.length} sommets)`, terminerSurface),
      bouton("btn", "Annuler", oublierSaisie),
    );
  } else if (chaine.length) {
    actions.append(
      ...(chaine.length >= 2 ? [bouton("btn principal", `Terminer (${chaine.length - 1} côté${chaine.length > 2 ? "s" : ""})`, () => terminerChaine(false))] : []),
      ...(chaine.length >= 3 ? [bouton("btn", "Fermer le contour", () => terminerChaine(true))] : []),
      bouton("btn", "Annuler", oublierSaisie),
    );
  } else if (premier) {
    actions.append(bouton("btn", "Annuler le premier point", oublierSaisie));
  }
}

enregistrerOutil("mesure", "Mesure", "Mesurer", (section) => {
  liste = cree("div", "liste");
  actions = cree("div", "rangee mesure-actions");
  const modes = cree("div", "segments mesure-modes");
  const unites = cree("div", "segments mesure-unites");
  const aide = note("");
  const dessinerModes = () => {
    const NOMS: Record<Mode, [string, string]> = {
      distance: ["Distance", "Une cote entre deux points"],
      chaine: ["Chaîne", "Une cote par côté, point après point"],
      contour: ["Contour", "Toutes les cotes d'une face en un toucher ; un rond donne son diamètre, un fût sa hauteur"],
      surface: ["Surface", "Aire et périmètre"],
    };
    modes.replaceChildren(
      ...(["distance", "chaine", "contour", "surface"] as const).map((mode) => {
        const b = bouton("segment" + (reglages.mode === mode ? " actif" : ""), NOMS[mode][0], () => {
          reglages.mode = mode;
          sauver();
          oublierSaisie();
          survol = null;
          retracer();
          dessinerModes();
        }, NOMS[mode][1]);
        b.setAttribute("aria-pressed", String(reglages.mode === mode));
        return b;
      }),
    );
    aide.textContent = {
      distance: "Touchez deux points : la cote suit le pointeur après le premier. Après le premier point, flèche ↑ ou ↓ : cote verticale ; ← ou → : cote horizontale. Repère vert : sommet (carré), arête (losange).",
      chaine: "Touchez les angles l'un après l'autre : chaque côté reçoit sa cote. Touchez le premier point pour fermer, ou « Terminer » (Entrée).",
      contour: "Touchez une face (dessus de dalle, voile…) : chaque côté de son contour est coté. En vue de dessus, c'est le plan coté de la dalle.",
      surface: "Touchez les sommets, puis le premier sommet (ou « Terminer », ou Entrée) pour fermer la surface.",
    }[reglages.mode];
    unites.replaceChildren(
      cree("span", "mesure-unite-titre", "Unité"),
      ...(["m", "cm", "mm"] as const).map((u) => {
        const b = bouton("segment" + (reglages.unite === u ? " actif" : ""), u, () => {
          reglages.unite = u;
          sauver();
          majTextes();
          dessinerModes();
        });
        b.setAttribute("aria-pressed", String(reglages.unite === u));
        return b;
      }),
    );
  };
  dessinerModes();
  section.append(
    modes,
    unites,
    interrupteur("Orthogonale (hauteur ou horizontale)", reglages.ortho, (v) => {
      reglages.ortho = v;
      sauver();
      majApercus();
      retracer();
    }).racine,
    aide,
    actions,
    liste,
    bouton("btn", "Effacer les mesures", async () => {
      // Une seule mesure se refait vite ; au-delà, on demande avant de tout effacer.
      if (mesures.length > 1 && !(await demanderConfirmation("Effacer toutes les mesures ?", `Les ${mesures.length} mesures seront retirées de la vue.`, "Tout effacer", true))) return;
      oublierSaisie();
      for (const m of [...mesures]) supprimer(m);
    }),
  );
  dessinerListe();
  return {
    ouvrir: () => {
      actif = true;
      definirModeClic(toucher);
      dessinerListe();
    },
    fermer: () => {
      actif = false;
      survol = null;
      oublierSaisie();
      retracer();
      definirModeClic(null);
    },
  };
});
