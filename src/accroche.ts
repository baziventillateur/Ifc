// Accrochage aux angles et aux arêtes, commun à la mesure et au calage.
// La bibliothèque accroche dans un rayon en mètres (jusqu'à 1 m) : de près, le repère sautait loin
// du pointeur. Ici, le rayon suit le zoom et le résultat est contrôlé en pixels à l'écran.
import * as THREE from "three";
import * as FRAGS from "@thatopen/fragments";
import * as OBC from "@thatopen/components";
import { composants, lanceur, monde } from "./noyau";
import { completerTir } from "./deplacements";

export interface Accroche {
  point: THREE.Vector3;
  classe: FRAGS.SnappingClass;
  p1?: THREE.Vector3;
  p2?: THREE.Vector3;
}
type Pointeur = { clientX: number; clientY: number; pointerType?: string };

export const ACCROCHE_PX = { souris: { sommet: 10, arete: 7 }, doigt: { sommet: 22, arete: 16 } };
const { POINT, LINE, FACE } = FRAGS.SnappingClass;
const resolveur = composants.get(OBC.SnapResolvers).get();
// Loin de l'origine (maquette non géoréférencée à côté d'une autre qui l'est), la précision simple
// arrondit les angles à plusieurs dizaines de centimètres.
resolveur.precision = "full";
/** Oublie les angles et arêtes gardés en mémoire : une maquette a bougé ou changé de version. */
export const oublierAccroches = () => resolveur.clear();
let derniereProfondeur = 0;

/** Position d'un point de la scène dans la fenêtre, en pixels (null s'il est hors champ). */
export function versFenetre(p: THREE.Vector3) {
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  const v = p.clone().project(monde.camera.three);
  if (v.z > 1 || v.z < -1) return null;
  return { x: r.left + ((v.x + 1) / 2) * r.width, y: r.top + ((1 - v.y) / 2) * r.height };
}

/** Mètres couverts par un pixel de l'écran, à une profondeur donnée. */
function metresParPixel(profondeur: number) {
  const hauteur = monde.renderer!.three.domElement.clientHeight || 1;
  const cam = monde.camera.three as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / cam.zoom / hauteur;
  return (2 * Math.max(profondeur, 0.05) * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / hauteur;
}

function profondeurDe(p: THREE.Vector3) {
  const cam = monde.camera.three;
  return p.clone().sub(cam.position).dot(cam.getWorldDirection(new THREE.Vector3()));
}

async function tirer(x: number, y: number, classes: FRAGS.SnappingClass[]) {
  const r = monde.renderer!.three.domElement.getBoundingClientRect();
  const position = new THREE.Vector2(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  const hit: any = completerTir(await lanceur.castRay({ position, items: [], snappingClasses: classes } as any), position);
  return hit?.point ? hit : null;
}

/**
 * Point visé : l'angle ou l'arête sous le pointeur, sinon le point de la face.
 * « autour » : si rien n'accroche, on sonde aussi juste à côté. Un angle vu en silhouette se
 * vise souvent un ou deux pixels dehors, là où le tir passe à côté de l'élément.
 */
export async function viserAccroche(e: Pointeur, autour = false): Promise<Accroche | null> {
  const seuils = e.pointerType && e.pointerType !== "mouse" ? ACCROCHE_PX.doigt : ACCROCHE_PX.souris;
  const ecart = (p: THREE.Vector3) => {
    const s = versFenetre(p);
    return s ? Math.hypot(s.x - e.clientX, s.y - e.clientY) : Infinity;
  };
  const accroche = (hit: any) =>
    (hit?.snappingClass === POINT && ecart(hit.point) <= seuils.sommet) || (hit?.snappingClass === LINE && ecart(hit.point) <= seuils.arete);
  const sonder = async (x: number, y: number) => {
    const estimee = derniereProfondeur || monde.camera.controls.distance;
    resolveur.maxDistance = Math.max(0.003, metresParPixel(estimee) * seuils.sommet * 1.5);
    let hit = await tirer(x, y, [POINT, LINE, FACE]);
    if (!hit) return null;
    const reelle = Math.max(0.05, profondeurDe(hit.point));
    derniereProfondeur = reelle;
    // Tolérance calculée pour une tout autre distance (on vient de zoomer) : on refait le tir.
    if (reelle / estimee > 1.6 || estimee / reelle > 1.6) {
      resolveur.maxDistance = Math.max(0.003, metresParPixel(reelle) * seuils.sommet * 1.5);
      hit = (await tirer(x, y, [POINT, LINE, FACE])) ?? hit;
    }
    return hit;
  };
  const rendre = (hit: any): Accroche => ({
    point: hit.point.clone(),
    classe: hit.snappingClass ?? FACE,
    p1: hit.snappedEdgeP1?.clone(),
    p2: hit.snappedEdgeP2?.clone(),
  });

  const direct = await sonder(e.clientX, e.clientY);
  if (accroche(direct)) return rendre(direct);
  if (autour) {
    const d = seuils.arete * 0.8;
    let mieux: any = null;
    for (const [dx, dy] of [[-d, -d], [d, -d], [-d, d], [d, d]]) {
      const hit = await sonder(e.clientX + dx, e.clientY + dy);
      if (!accroche(hit)) continue;
      // Un angle l'emporte sur une arête, puis le plus proche du pointeur.
      const note = ecart(hit.point) + (hit.snappingClass === POINT ? 0 : 100);
      if (!mieux || note < mieux.note) mieux = { hit, note };
    }
    if (mieux) return rendre(mieux.hit);
  }
  if (!direct) return null;
  if (direct.snappingClass !== POINT && direct.snappingClass !== LINE) return rendre(direct);
  // Accroché trop loin du pointeur : on prend le point de la face, exactement dessous.
  const brut = await tirer(e.clientX, e.clientY, [FACE]);
  return brut ? { point: brut.point.clone(), classe: FACE } : null;
}
