// Zoom en vue orthogonale : le point sous la souris (ou entre les deux doigts) ne bouge pas.
// La bibliothèque vise juste tant que le centre de rotation est au milieu de l'écran. Or il est
// posé sur l'objet touché (pivot.ts) : le zoom partait alors sur le côté. Ici, on corrige
// d'après ce que la caméra affiche vraiment, image par image, où que soit ce centre.
// La perspective garde le zoom de la bibliothèque, inchangé.
import * as THREE from "three";
import { estOrtho, monde, projectionModifiee } from "./noyau";
import { modeVisite } from "./navigation";

const toile = monde.renderer!.three.domElement;
const controles = monde.camera.controls;
/** Parties internes de la bibliothèque : la cible affichée et celle visée, déplacées ensemble. */
const interne = controles as unknown as { _target: THREE.Vector3; _targetEnd: THREE.Vector3; _zoom: number; _zoomEnd: number; _needsUpdate: boolean };

/** Point fixe du zoom, en pixels dans la page. */
let ancre: { x: number; y: number } | null = null;
let molette = 0;
/** Un cadrage demandé par l'appli reste centré, même juste après un coup de molette. */
export function oublierAncre() {
  ancre = null;
}
const droite = new THREE.Vector3();
const haut = new THREE.Vector3();

/** Décale la vue dans le plan de l'écran, sans toucher au geste en cours. */
function decaler(x: number, y: number) {
  const cam = monde.camera.threeOrtho;
  cam.updateMatrixWorld();
  const d = droite.setFromMatrixColumn(cam.matrixWorld, 0).multiplyScalar(x).add(haut.setFromMatrixColumn(cam.matrixWorld, 1).multiplyScalar(y));
  interne._target.add(d);
  interne._targetEnd.add(d);
  cam.position.add(d);
  cam.updateMatrixWorld();
  interne._needsUpdate = true;
}

const majCamera = controles.update.bind(controles);
controles.update = (delta: number) => {
  const cam = monde.camera.threeOrtho;
  const avant = cam.zoom;
  const change = majCamera(delta);
  if (!ancre || !estOrtho()) return change;
  if (cam.zoom !== avant) {
    const r = toile.getBoundingClientRect();
    const nx = ((ancre.x - r.left) / r.width) * 2 - 1;
    const ny = 1 - ((ancre.y - r.top) / r.height) * 2;
    const k = 1 / avant - 1 / cam.zoom;
    decaler(((nx * (cam.right - cam.left)) / 2) * k, ((ny * (cam.top - cam.bottom)) / 2) * k);
    return true;
  }
  // Zoom terminé : un zoom lancé ensuite par l'appli (cadrage, clavier) reste centré.
  if (doigts.size < 2 && interne._zoom === interne._zoomEnd && performance.now() - molette > 200) ancre = null;
  return change;
};

window.addEventListener(
  "wheel",
  (e) => {
    if (!estOrtho() || !toile.contains(e.target as Node)) return;
    ancre = { x: e.clientX, y: e.clientY };
    molette = performance.now();
  },
  { capture: true, passive: true },
);

// --- Deux doigts : la vue suit leur milieu et s'agrandit avec leur écart -------------------
const doigts = new Map<number, { x: number; y: number }>();
let pince: { x: number; y: number; ecart: number } | null = null;
/** Un peu plus vif que l'écart des doigts, pour ne pas pincer plusieurs fois de suite. */
const VIVACITE = 1.25;

function mesurer() {
  const [a, b] = [...doigts.values()];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, ecart: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) };
}
toile.addEventListener(
  "pointerdown",
  (e) => {
    if (e.pointerType === "mouse") return;
    doigts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    pince = doigts.size === 2 ? mesurer() : null;
  },
  true,
);
window.addEventListener(
  "pointermove",
  (e) => {
    const d = doigts.get(e.pointerId);
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (doigts.size !== 2 || !pince || !estOrtho()) return;
    const m = mesurer();
    const cam = monde.camera.threeOrtho;
    if (!modeVisite()) {
      const r = toile.getBoundingClientRect();
      decaler(((pince.x - m.x) / r.width) * ((cam.right - cam.left) / cam.zoom), ((m.y - pince.y) / r.height) * ((cam.top - cam.bottom) / cam.zoom));
    }
    ancre = { x: m.x, y: m.y };
    void controles.zoomTo(interne._zoomEnd * Math.pow(m.ecart / pince.ecart, VIVACITE), false);
    pince = m;
  },
  true,
);
const lever = (e: PointerEvent) => {
  doigts.delete(e.pointerId);
  pince = doigts.size === 2 ? mesurer() : null;
};
window.addEventListener("pointerup", lever, true);
window.addEventListener("pointercancel", lever, true);
// Doigt levé hors de la page : on repart de zéro, sinon le suivant passerait pour un pincement.
const vider = () => {
  doigts.clear();
  pince = null;
};
window.addEventListener("blur", vider);
document.addEventListener("visibilitychange", vider);

// En orthogonale, la correction de la bibliothèque est coupée ; en perspective, elle reste.
function reglerCurseur() {
  ancre = null;
  controles.dollyToCursor = !estOrtho();
}
projectionModifiee.on(reglerCurseur);
reglerCurseur();
