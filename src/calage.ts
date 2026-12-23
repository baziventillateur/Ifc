// Calage d'une maquette mal géoréférencée sur les autres. On désigne un ou deux points de
// repère communs (sur la maquette à caler, puis sur une maquette de référence) : l'appli en tire
// un déplacement, et avec deux points une rotation autour de la verticale. Le calage est appliqué
// à l'affichage (le fichier IFC n'est pas modifié), enregistré sur le projet par série : il vaut
// pour toutes les versions de la maquette et pour toutes les personnes du projet.
import { ACCROCHE_PX, oublierAccroches, versFenetre, viserAccroche } from "./accroche";
import * as THREE from "three";
import * as FRAGS from "@thatopen/fragments";
import { alerte, bouton, cadrer, cree, fragments, monde, nombre, rafraichir, Signal } from "./noyau";
import { oublierIndex } from "./index-elements";
import { changement, maquettes, type Maquette } from "./registre";
import { nuage } from "./nuage/client";

/** Rotation autour de la verticale (radians), puis translation, dans le repère absolu de la scène. */
export type Calage = { angle: number; t: [number, number, number] };

const calages = new Map<string, Calage>();
/** Placement donné par le moteur à chaque maquette chargée, avant tout calage. */
const origines = new WeakMap<THREE.Object3D, { p: THREE.Vector3; q: THREE.Quaternion }>();
const appliques = new WeakMap<THREE.Object3D, string>();
/** Émis quand une maquette a changé de place (les géométries gardées en mémoire sont à refaire). */
export const calageModifie = new Signal();
calageModifie.on(oublierAccroches);
changement.on(oublierAccroches);

let projet: string | null = null;
let createur = false;
/** Hors projet, chacun cale pour sa session ; dans un projet, seul le créateur (le calage vaut pour tous). */
export const peutCaler = () => maquettes.size > 1 && (!projet || createur);
let serieDe: (nom: string) => string | null = () => null;
const cle = (m: Maquette) => serieDe(m.id) ?? m.id;
const VERTICALE = new THREE.Vector3(0, 1, 0);
const base = () => {
  const b = fragments.core.baseCoordinates ?? [0, 0, 0];
  return new THREE.Vector3(b[0], b[1], b[2]);
};

export const calageDe = (nom: string) => {
  const m = maquettes.get(nom);
  return (m ? calages.get(cle(m)) : undefined) ?? null;
};

/**
 * Texte court d'un calage : « déplacée de 12,40 m, tournée de 3,2° ». Le déplacement est celui du
 * centre de la maquette (avec une rotation, chaque point bouge d'une distance différente).
 */
export function texteCalage(c: Calage, nom?: string) {
  const m = nom ? maquettes.get(nom) : undefined;
  const r = new THREE.Quaternion().setFromAxisAngle(VERTICALE, c.angle);
  const b = base();
  const dep = new THREE.Vector3(...c.t).add(b).sub(b.clone().applyQuaternion(r));
  let d = dep.length();
  if (m && !m.modele.box.isEmpty()) {
    // Centre actuel → centre avant calage, si ce calage est celui qui est appliqué ; sinon l'inverse.
    const centre = m.modele.box.getCenter(new THREE.Vector3());
    const applique = (appliques.get(m.modele.object) ?? "").startsWith(JSON.stringify([c]).slice(0, -1));
    const avant = applique ? centre.clone().sub(dep).applyQuaternion(r.clone().invert()) : centre;
    d = avant.clone().applyQuaternion(r).add(dep).distanceTo(avant);
  }
  const a = Math.abs(THREE.MathUtils.radToDeg(c.angle));
  return a > 0.05 ? `déplacée de ${nombre(d)} m, tournée de ${nombre(a, 1)}°` : `déplacée de ${nombre(d)} m`;
}

/** Remet une maquette à sa place d'origine puis applique son calage ; vrai si elle a bougé. */
function placer(m: Maquette) {
  const o = m.modele.object;
  const c = calages.get(cle(m)) ?? null;
  const b = base();
  const signature = c ? JSON.stringify([c, b.toArray()]) : "";
  if ((appliques.get(o) ?? "") === signature) return false;
  if (!origines.has(o)) origines.set(o, { p: o.position.clone(), q: o.quaternion.clone() });
  const d = origines.get(o)!;
  o.position.copy(d.p);
  o.quaternion.copy(d.q);
  if (c) {
    // Dans le repère absolu : p' = R·p + t. La scène est décalée de b : p' = R·p + (t + b − R·b).
    const r = new THREE.Quaternion().setFromAxisAngle(VERTICALE, c.angle);
    const dep = new THREE.Vector3(...c.t).add(b).sub(b.clone().applyQuaternion(r));
    o.position.applyQuaternion(r).add(dep);
    o.quaternion.premultiply(r);
  }
  o.updateMatrixWorld(true);
  appliques.set(o, signature);
  oublierIndex(m.id);
  return true;
}

let enCours = false;
/** Applique les calages connus aux maquettes chargées (appelé à chaque chargement). */
export async function appliquerCalages() {
  if (enCours) return;
  enCours = true;
  try {
    let bouge = false;
    for (const m of maquettes.values()) bouge = placer(m) || bouge;
    if (!bouge) return;
    calageModifie.emit();
    await fragments.core.update(true);
    await rafraichir();
    changement.emit();
  } finally {
    enCours = false;
  }
}
changement.on(() => void appliquerCalages());

/** Projet ouvert : lit ses calages. `serie` donne la série d'une maquette chargée. */
export async function chargerCalages(id: string | null, serie: (nom: string) => string | null, estCreateur = false) {
  projet = id;
  serieDe = serie;
  createur = estCreateur;
  calages.clear();
  if (id) {
    const { data, error } = await nuage.from("calages").select("serie, angle, tx, ty, tz").eq("projet_id", id);
    if (projet !== id) return;
    if (error) console.error("Calages", error);
    for (const r of data ?? []) calages.set(r.serie as string, { angle: Number(r.angle) || 0, t: [Number(r.tx) || 0, Number(r.ty) || 0, Number(r.tz) || 0] });
  }
  await appliquerCalages();
}

async function enregistrer(m: Maquette, c: Calage | null) {
  const k = cle(m);
  const serie = serieDe(m.id);
  if (projet && serie) {
    const r = c
      ? await nuage.from("calages").upsert({ projet_id: projet, serie, angle: c.angle, tx: c.t[0], ty: c.t[1], tz: c.t[2], le: new Date().toISOString() }, { onConflict: "projet_id,serie" })
      : await nuage.from("calages").delete().eq("projet_id", projet).eq("serie", serie);
    if (r.error) {
      console.error("Calages", r.error);
      alerte("Le calage n'a pas pu être enregistré sur le projet : il ne vaut que pour cette session.", 5000);
    }
  }
  if (c) calages.set(k, c);
  else calages.delete(k);
  await appliquerCalages();
}

/** Retire le calage d'une maquette : elle retrouve la place donnée par son fichier. */
export async function retirerCalage(nom: string) {
  const m = maquettes.get(nom);
  if (!m) return;
  await enregistrer(m, null);
  alerte(`Calage de « ${nom} » retiré.`, 3000);
}

// --- Calage guidé : deux maquettes, un ou deux points de repère communs ---------------------

type Paire = { a: THREE.Vector3; b?: THREE.Vector3 };
let arreter: (() => void) | null = null;

/** Point visé, accroché aux sommets et aux arêtes (le calage se joue au centimètre). */
async function viser(e: { clientX: number; clientY: number; pointerType?: string }, autour: boolean) {
  const v = await viserAccroche(e, autour);
  if (!v) return null;
  const genre: "sommet" | "arete" | "face" = v.classe === FRAGS.SnappingClass.POINT ? "sommet" : v.classe === FRAGS.SnappingClass.LINE ? "arete" : "face";
  return { point: v.point, genre };
}

/** Déplacement (et rotation avec deux paires) qui amène les points A sur les points B. */
function resoudre(paires: Paire[]) {
  const [p1, p2] = paires;
  const r = new THREE.Quaternion();
  let angle = 0;
  let echelle = 1;
  /** Deuxième point trop près du premier : la rotation ne peut pas être calculée. */
  let tropProche = false;
  if (p2?.b && p1.b) {
    const va = p2.a.clone().sub(p1.a).setY(0);
    const vb = p2.b.clone().sub(p1.b).setY(0);
    tropProche = va.length() <= 0.5 || vb.length() <= 0.5;
    if (!tropProche) {
      echelle = vb.length() / va.length();
      // Angle signé autour de la verticale, de va vers vb.
      angle = Math.atan2(va.clone().cross(vb).y, va.dot(vb));
      r.setFromAxisAngle(VERTICALE, angle);
    }
  }
  const t = p1.b!.clone().sub(p1.a.clone().applyQuaternion(r));
  const ecart = p2?.b ? p2.a.clone().applyQuaternion(r).add(t).distanceTo(p2.b) : 0;
  return { r, angle, t, ecart, echelle, tropProche };
}

export function demarrerCalage(nom: string) {
  arreter?.();
  const cible = maquettes.get(nom);
  const autres = [...maquettes.values()].filter((m) => m !== cible);
  if (!cible) return alerte("Chargez d'abord la maquette à caler (cochez-la dans le projet).", 4500);
  if (!autres.length) return alerte("Chargez aussi une maquette de référence, bien placée, pour caler celle-ci dessus.", 5000);

  const toile = monde.renderer!.three.domElement;
  const visibles = new Map([...maquettes.values()].map((m) => [m, m.modele.object.visible]));
  const depart = calages.get(cle(cible)) ?? null;
  const paires: Paire[] = [];
  let cote: "cible" | "reference" = "cible";
  let apercu: Calage | null = null;

  const bandeau = cree("div", "calage-bandeau");
  const texte = cree("div", "calage-texte");
  const actions = cree("div", "calage-actions");
  bandeau.append(texte, actions);
  document.body.append(bandeau);
  const reperes = cree("div", "calage-reperes");
  document.body.append(reperes);

  async function montrer(c: "cible" | "reference" | "tout") {
    if (c !== "tout") cote = c;
    for (const m of maquettes.values()) m.modele.object.visible = c === "tout" ? true : c === "cible" ? m === cible : m !== cible && (visibles.get(m) ?? true);
    changement.emit();
    await rafraichir();
    // Chaque côté est recadré en entier : on voit où prendre le point suivant.
    const boite = new THREE.Box3();
    for (const m of maquettes.values()) if (m.modele.object.visible) boite.union(m.modele.box);
    if (!boite.isEmpty()) await cadrer(boite);
  }

  // Repères posés (A = maquette à caler, B = référence), dessinés par-dessus la vue.
  function dessinerReperes() {
    reperes.replaceChildren();
    const cam = monde.camera.three;
    const r = toile.getBoundingClientRect();
    const un = (p: THREE.Vector3 | undefined, nomRepere: string, classe: string, visible: boolean) => {
      if (!p || !visible) return;
      const v = p.clone().project(cam);
      if (v.z > 1 || v.z < -1) return;
      const s = cree("span", "calage-repere " + classe, nomRepere);
      s.style.transform = `translate(${r.left + ((v.x + 1) / 2) * r.width}px, ${r.top + ((1 - v.y) / 2) * r.height}px)`;
      reperes.append(s);
    };
    paires.forEach((p, i) => {
      un(p.a, `A${i + 1}`, "a", apercu ? false : cote === "cible");
      un(p.b, `B${i + 1}`, "b", apercu ? true : cote === "reference");
    });
  }
  monde.renderer!.onAfterUpdate.add(dessinerReperes);

  const tactile = window.matchMedia("(pointer: coarse)").matches;
  const geste = tactile ? "touchez" : "cliquez sur";
  const conseil = tactile ? "Zoomez d'abord sur le repère." : "Zoomez d'abord sur le repère ; le marqueur devient vert sur un angle ou une arête.";
  function etape() {
    actions.replaceChildren();
    const n = paires.length;
    const derniere = paires[n - 1];
    const annuler = bouton("lien", "Annuler", () => finir(false));
    if (apercu) {
      const s = resoudre(paires);
      const lignes = [`Aperçu : « ${nom} » ${texteCalage(apercu, nom)}.`];
      if (paires.length > 1) {
        if (s.tropProche) lignes.push("2e point trop proche du premier : rotation non corrigée.");
        else if (s.ecart > 0.05) lignes.push(`⚠ Écart de ${s.ecart >= 1 ? nombre(s.ecart) + " m" : nombre(s.ecart * 100, 0) + " cm"} au 2e point : un des points est sans doute mal pris.`);
        else lignes.push(`Écart au 2e point : ${nombre(s.ecart * 100, 1)} cm.`);
      }
      if (Math.abs(s.echelle - 1) > 0.02 && !s.tropProche) lignes.push("⚠ Les deux maquettes n'ont pas la même échelle (unités du fichier ?) : le calage restera approximatif.");
      lignes.push("Tournez autour de la maquette pour vérifier avant de valider.");
      texte.textContent = lignes.join(" ");
      actions.append(bouton("btn principal", "Valider le calage", () => finir(true), "Enregistrer ce calage : il vaudra pour toutes les personnes du projet"));
      if (paires.length === 1) actions.append(bouton("btn", "Corriger aussi la rotation (2e point)", () => void versRotation(), "La maquette est aussi mal orientée : prendre un second point de repère"));
      actions.append(bouton("btn", "Recommencer", () => void recommencer()), annuler);
      return;
    }
    const rang = !derniere || derniere.b ? n + 1 : n;
    if (!derniere || derniere.b) {
      // Point à prendre sur la maquette à caler.
      texte.textContent =
        `Point ${rang} sur 2 · Maquette à caler « ${nom} » : ` +
        (n === 0 ? `${geste} un point de repère facile à retrouver (angle de poteau, de voile, de dalle…). ` : `${geste} un 2e point de repère, loin du premier. `) +
        conseil;
    } else {
      texte.textContent = `Point ${rang} sur 2 · Maquette de référence : ${geste} le même point que le repère ${rang}. ${conseil}`;
    }
    if (n) actions.append(bouton("btn", "Reprendre ce point", () => void reprendre(), "Effacer le dernier point pris et le refaire"), bouton("btn", "Recommencer", () => void recommencer()));
    actions.append(annuler);
  }

  /** Remet la maquette à caler à sa place de départ (les points se prennent toujours de là). */
  function replacerDepart() {
    apercu = null;
    calages.delete(cle(cible!));
    if (depart) calages.set(cle(cible!), depart);
    appliques.delete(cible!.modele.object);
    placer(cible!);
    calageModifie.emit();
  }

  async function recommencer() {
    paires.length = 0;
    replacerDepart();
    await fragments.core.update(true);
    await montrer("cible");
    etape();
  }

  /** Efface le dernier point pris et revient à sa prise. */
  async function reprendre() {
    const derniere = paires[paires.length - 1];
    if (!derniere) return;
    if (derniere.b) {
      derniere.b = undefined;
      await montrer("reference");
    } else {
      paires.pop();
      await montrer("cible");
    }
    etape();
  }

  /** Depuis l'aperçu à un point : on prend un second point pour corriger aussi la rotation. */
  async function versRotation() {
    replacerDepart();
    await fragments.core.update(true);
    await montrer("cible");
    etape();
  }

  /** Applique le calage calculé, sans l'enregistrer, et montre toutes les maquettes ensemble. */
  async function previsualiser() {
    const s = resoudre(paires);
    // Les points ont été pris avec le calage de départ appliqué : on compose les deux.
    const b = base();
    const tc = new THREE.Vector3(...(depart?.t ?? [0, 0, 0]));
    const t = tc.applyQuaternion(s.r).add(s.t).add(b.clone().applyQuaternion(s.r)).sub(b);
    apercu = { angle: (depart?.angle ?? 0) + s.angle, t: t.toArray() as [number, number, number] };
    calages.set(cle(cible!), apercu);
    placer(cible!);
    calageModifie.emit();
    await fragments.core.update(true);
    await montrer("tout");
    etape();
  }

  // Marqueur qui suit le pointeur : vert sur un sommet ou une arête, gris en pleine face.
  const marqueur = cree("span", "calage-marqueur");
  marqueur.hidden = true;
  document.body.append(marqueur);
  type Vise = NonNullable<Awaited<ReturnType<typeof viser>>>;
  type Souris = { clientX: number; clientY: number; pointerType: string };
  let vise: Vise | null = null;
  let survolEnCours = false;
  let souris: Souris | null = null;
  let minuterieRepos = 0;
  /** Replace le marqueur sur son point à chaque image : il reste collé quand la vue bouge. */
  function placerMarqueur() {
    const s = vise && !apercu ? versFenetre(vise.point) : null;
    marqueur.hidden = !s;
    if (!s || !vise) return;
    marqueur.className = "calage-marqueur " + vise.genre;
    // « translate » et non « transform » : le losange des arêtes tourne ainsi sur lui-même.
    marqueur.style.translate = `${s.x}px ${s.y}px`;
  }
  monde.renderer!.onAfterUpdate.add(placerMarqueur);
  /** Vise sous le pointeur ; s'il a bougé pendant le calcul, on recommence à sa nouvelle place. */
  async function suivre(autour: boolean) {
    if (survolEnCours) return;
    survolEnCours = true;
    try {
      let fait: Souris | null = null;
      while (souris && souris !== fait && !apercu) {
        fait = souris;
        const v = await viser(fait, autour);
        if (souris === fait) vise = v;
      }
      placerMarqueur();
    } finally {
      survolEnCours = false;
    }
  }
  /** Pointeur arrêté (ou vue immobile après un zoom) : visée fine, y compris juste à côté. */
  function auRepos() {
    window.clearTimeout(minuterieRepos);
    minuterieRepos = window.setTimeout(() => (survolEnCours ? auRepos() : void suivre(true)), 90);
  }
  const survol = (e: PointerEvent) => {
    if (apercu || e.pointerType !== "mouse" || e.buttons) return;
    souris = { clientX: e.clientX, clientY: e.clientY, pointerType: e.pointerType };
    void suivre(false);
    auRepos();
  };
  const sortie = () => {
    souris = vise = null;
    placerMarqueur();
  };
  const vueBougee = () => {
    if (souris) auRepos();
  };
  toile.addEventListener("pointerleave", sortie);
  monde.camera.controls.addEventListener("update", vueBougee);
  toile.addEventListener("pointermove", survol);

  let appui: { x: number; y: number; id: number } | null = null;
  const bas = (e: PointerEvent) => (appui = { x: e.clientX, y: e.clientY, id: e.pointerId });
  const haut = (e: PointerEvent) => {
    const d = appui;
    appui = null;
    if (apercu || !d || d.id !== e.pointerId || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.stopImmediatePropagation();
    // Le point pris est celui que montre le marqueur, s'il est bien sous le pointeur.
    const s = vise && vise.genre !== "face" && e.pointerType === "mouse" ? versFenetre(vise.point) : null;
    const montre = s && Math.hypot(s.x - e.clientX, s.y - e.clientY) <= ACCROCHE_PX.souris.sommet ? vise : null;
    void (montre ? Promise.resolve(montre) : viser(e, true)).then(async (v) => {
      if (!v) return alerte("Visez un élément de la maquette.", 2500);
      // À la souris, le marqueur guide : on n'accepte qu'un angle ou une arête. Au doigt, on prévient.
      if (v.genre === "face") {
        if (!tactile) return alerte("Visez un angle ou une arête : le marqueur devient vert. Zoomez si besoin.", 3500);
        alerte("Point pris en pleine face : moins précis. « Reprendre ce point » pour viser un angle.", 4000);
      }
      const p = v.point.clone();
      vise = souris = null;
      placerMarqueur();
      const derniere = paires[paires.length - 1];
      if (!derniere || derniere.b) {
        paires.push({ a: p });
        await montrer("reference");
      } else {
        derniere.b = p;
        // Dès la première paire, on montre le résultat : la rotation n'est demandée que si besoin.
        return void previsualiser();
      }
      etape();
    });
  };
  const clavier = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.stopImmediatePropagation();
    finir(false);
  };
  toile.addEventListener("pointerdown", bas, true);
  toile.addEventListener("pointerup", haut, true);
  window.addEventListener("keydown", clavier, true);
  toile.style.cursor = "crosshair";

  async function finir(valider: boolean) {
    toile.removeEventListener("pointerdown", bas, true);
    toile.removeEventListener("pointerup", haut, true);
    toile.removeEventListener("pointermove", survol);
    toile.removeEventListener("pointerleave", sortie);
    monde.camera.controls.removeEventListener("update", vueBougee);
    monde.renderer!.onAfterUpdate.remove(placerMarqueur);
    window.clearTimeout(minuterieRepos);
    souris = null;
    marqueur.remove();
    document.body.classList.remove("calage-en-cours");
    window.removeEventListener("keydown", clavier, true);
    monde.renderer!.onAfterUpdate.remove(dessinerReperes);
    toile.style.cursor = "";
    bandeau.remove();
    reperes.remove();
    arreter = null;
    for (const [m, v] of visibles) m.modele.object.visible = v;
    const retenu = valider ? apercu : null;
    // On repart du calage de départ ; « valider » enregistre le nouveau.
    calages.delete(cle(cible!));
    if (depart) calages.set(cle(cible!), depart);
    appliques.delete(cible!.modele.object);
    if (retenu) {
      await enregistrer(cible!, retenu);
      alerte(`« ${nom} » est calée : ${texteCalage(retenu, nom)}. Le calage vaut pour ses prochaines versions${projet ? " et pour toutes les personnes du projet" : ""}.`, 6500);
    } else {
      await appliquerCalages();
      changement.emit();
      await rafraichir();
    }
  }
  arreter = () => void finir(false);

  document.body.classList.add("calage-en-cours");
  void montrer("cible").then(etape);
}
