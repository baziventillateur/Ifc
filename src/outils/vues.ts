// Vues enregistrées : chacun garde ses propres vues de travail (personne d'autre ne les voit).
// Une vue retient tout ce qui fait l'écran : caméra, maquettes affichées ou masquées et leur
// transparence, éléments masqués, isolés ou recolorés, filtres, coupes et cotes. Un clic la
// remet ; « Mettre à jour » la remplace par ce qu'on voit. Les vues se rangent par groupes.
import { oublierAncre } from "../zoom-ortho";
import * as THREE from "three";
import { alerte, bouton, cree, definirProjection, demanderConfirmation, estOrtho, monde, recentrerPivot } from "../noyau";
import { changement, maquettes } from "../registre";
import { etatActuel, restaurerEtat, type EtatVue } from "../etat-vue";
import { nuage } from "../nuage/client";
import { projetCharge } from "../nuage/projets";
import { suspendreEffets } from "../effets";
import { quitterVisite, visiteActive } from "../visite";
import { enregistrerOutil, marquerOutil } from "./panneau";
import { note } from "./ui";

type Camera = { p: number[]; c: number[]; ortho: boolean; fov: number };
type Vue = {
  id: string;
  nom: string;
  groupe: string;
  ordre: number;
  vue: Camera;
  etat: EtatVue | null;
  vignette: string | null;
  maj_le: string;
};

const LOCAL = "nexbim-vues";
const MAX = 200;
const COLONNES = "id, nom, groupe, ordre, vue, etat, vignette, maj_le";
let projet: string | null = null;
let vues: Vue[] = [];
/** Vue appliquée en dernier : c'est elle que « Mettre à jour » propose en premier. */
let courante: string | null = null;
const replies = new Set<string>();
let dessiner: () => void = () => {};

// --- Lecture et écriture : sur le projet (personnel) ou sur l'appareil hors projet -----------

function lireLocal(): Vue[] {
  try {
    return JSON.parse(localStorage.getItem(LOCAL) ?? "[]") as Vue[];
  } catch {
    return [];
  }
}
function ecrireLocal() {
  try {
    localStorage.setItem(LOCAL, JSON.stringify(vues));
  } catch {
    alerte("Mémoire de l'appareil pleine : la vue n'est gardée que pour cette session.", 4000);
  }
}

async function charger(id: string | null) {
  projet = id;
  courante = null;
  if (!id) vues = lireLocal();
  else {
    const { data, error } = await nuage.from("vues").select(COLONNES).eq("projet_id", id).order("ordre").order("cree_le").limit(MAX);
    if (projet !== id) return;
    if (error) console.error("Vues", error);
    vues = (data ?? []) as Vue[];
  }
  marquer();
  dessiner();
}
vues = lireLocal();
projetCharge.on((id) => void charger(id));

// Un point sur le bouton quand une vue est affichée (pas un nombre : il se lirait comme sur les coupes).
const marquer = () => marquerOutil("vues", !!courante && vues.some((v) => v.id === courante));

/** Empreinte de l'écran (affichage et caméra arrondie) : sert à savoir si la vue affichée a été modifiée. */
function empreinte() {
  const c = cameraActuelle();
  const r = (l: number[]) => l.map((x) => Math.round(x * 20) / 20);
  return JSON.stringify([etatActuel(), r(c.p), r(c.c), c.ortho]);
}
let empreinteAppliquee = "";
let modifiee = false;
function poserEmpreinte() {
  empreinteAppliquee = empreinte();
  modifiee = false;
}
// Vérification légère, seulement quand le panneau est ouvert et qu'une vue est affichée.
let panneauOuvert = false;
setInterval(() => {
  if (!panneauOuvert || !courante || !empreinteAppliquee) return;
  const m = empreinte() !== empreinteAppliquee;
  if (m !== modifiee) {
    modifiee = m;
    dessiner();
  }
}, 1200);

function cameraActuelle(): Camera {
  const c = monde.camera.controls;
  return {
    p: c.getPosition(new THREE.Vector3()).toArray(),
    c: c.getTarget(new THREE.Vector3()).toArray(),
    ortho: estOrtho(),
    fov: monde.camera.threePersp.fov,
  };
}

/** Petite image de la vue, pour la reconnaître dans la liste. */
function vignetteActuelle() {
  try {
    suspendreEffets(true);
    monde.renderer!.update();
    const source = monde.renderer!.three.domElement;
    const L = 240;
    const H = 135;
    const c = cree("canvas");
    c.width = L;
    c.height = H;
    const k = Math.max(L / source.width, H / source.height);
    const l = L / k;
    const h = H / k;
    c.getContext("2d")!.drawImage(source, (source.width - l) / 2, (source.height - h) / 2, l, h, 0, 0, L, H);
    return c.toDataURL("image/jpeg", 0.62);
  } catch {
    return null;
  } finally {
    suspendreEffets(false);
  }
}

const groupes = () => [...new Set(vues.map((v) => v.groupe).filter(Boolean))].sort((a, b) => a.localeCompare(b, "fr"));
/** « gros œuvre » rejoint le groupe « Gros œuvre » déjà créé (pas de doublon à la casse près). */
const groupeConnu = (g: string) => groupes().find((x) => x.localeCompare(g.trim(), "fr", { sensitivity: "base" }) === 0) ?? g.trim().slice(0, 60);

function nomLibre() {
  let n = vues.length + 1;
  while (vues.some((v) => v.nom === `Vue ${n}`)) n++;
  return `Vue ${n}`;
}

async function creer(nom: string, groupe: string) {
  if (!maquettes.size) return alerte("Ouvrez d'abord une maquette.", 3000);
  if (vues.length >= MAX) return alerte(`${MAX} vues au plus. Supprimez-en pour en enregistrer d'autres.`, 4000);
  const base = { nom: nom.trim().slice(0, 80) || nomLibre(), groupe: groupeConnu(groupe), ordre: vues.length, vue: cameraActuelle(), etat: etatActuel(), vignette: vignetteActuelle() };
  let v: Vue;
  if (!projet) v = { ...base, id: crypto.randomUUID(), maj_le: new Date().toISOString() };
  else {
    const { data, error } = await nuage.from("vues").insert({ ...base, projet_id: projet }).select(COLONNES).single();
    if (error || !data) {
      console.error("Vues", error);
      return alerte("La vue n'a pas pu être enregistrée. Vérifiez la connexion.", 4000);
    }
    v = data as Vue;
  }
  vues.push(v);
  courante = v.id;
  poserEmpreinte();
  if (!projet) ecrireLocal();
  marquer();
  dessiner();
  alerte(`Vue « ${v.nom} » enregistrée.`, 2500);
}

async function modifier(v: Vue, champs: Partial<Pick<Vue, "nom" | "groupe" | "vue" | "etat" | "vignette">>) {
  const avant = { ...v };
  Object.assign(v, champs, { maj_le: new Date().toISOString() });
  dessiner();
  if (!projet) return ecrireLocal(), true;
  const { error } = await nuage.from("vues").update({ ...champs, maj_le: v.maj_le }).eq("id", v.id);
  if (!error) return true;
  console.error("Vues", error);
  Object.assign(v, avant);
  dessiner();
  alerte("La modification n'a pas pu être enregistrée. Vérifiez la connexion.", 4000);
  return false;
}

/** Remplace la vue par l'écran actuel. Pour la vue affichée : sans dialogue, avec « Annuler ». */
async function mettreAJour(v: Vue) {
  const directe = v.id === courante;
  if (!directe && !(await demanderConfirmation(`Remplacer « ${v.nom} » ?`, "La vue enregistrée sera remplacée par l'écran actuel : caméra, maquettes, éléments masqués, coupes et cotes.", "Remplacer"))) return;
  const avant = { vue: v.vue, etat: v.etat, vignette: v.vignette };
  if (!(await modifier(v, { vue: cameraActuelle(), etat: etatActuel(), vignette: vignetteActuelle() }))) return;
  courante = v.id;
  poserEmpreinte();
  marquer();
  dessiner();
  alerte(`Vue « ${v.nom} » mise à jour.`, 6000, {
    libelle: "Annuler",
    faire: () => void modifier(v, avant).then((ok) => ok && ((modifiee = true), dessiner(), alerte(`Vue « ${v.nom} » rétablie comme avant.`, 2500))),
  });
}

async function supprimer(v: Vue) {
  if (!(await demanderConfirmation(`Supprimer la vue « ${v.nom} » ?`, "Elle sera retirée de vos vues. L'affichage actuel ne change pas.", "Supprimer", true))) return;
  if (projet) {
    const { error } = await nuage.from("vues").delete().eq("id", v.id);
    if (error) return alerte("La vue n'a pas pu être supprimée. Vérifiez la connexion.", 4000);
  }
  vues = vues.filter((x) => x !== v);
  if (courante === v.id) courante = null;
  if (!projet) ecrireLocal();
  marquer();
  dessiner();
  alerte(`Vue « ${v.nom} » supprimée.`, 2500);
}

/** Remet la vue : l'affichage d'abord, puis la caméra. */
async function appliquer(v: Vue) {
  oublierAncre();
  if (visiteActive()) await quitterVisite();
  // Maquettes que la vue connaît mais qui ne sont plus ouvertes, et maquettes ouvertes depuis.
  const connues = new Set(((v.etat?.affichage as { vues?: [string, ...unknown[]][] } | undefined)?.vues ?? []).map((x) => x[0]));
  const absentes = [...connues].filter((id) => !maquettes.has(id)).length;
  const nouvelles = connues.size ? [...maquettes.values()].filter((m) => !connues.has(m.id)) : [];
  if (v.etat) await restaurerEtat(v.etat);
  // Une maquette ouverte après l'enregistrement ne faisait pas partie de la vue : on la masque.
  for (const m of nouvelles) m.modele.object.visible = false;
  if (nouvelles.length) changement.emit();
  const c = v.vue;
  await definirProjection(c.ortho ? "Orthographic" : "Perspective");
  recentrerPivot();
  await monde.camera.controls.setLookAt(c.p[0], c.p[1], c.p[2], c.c[0], c.c[1], c.c[2], true);
  courante = v.id;
  poserEmpreinte();
  marquer();
  dessiner();
  const s = (n: number) => (n > 1 ? "s" : "");
  const reserves = [
    absentes ? `sans ${absentes} maquette${s(absentes)} qui n'${absentes > 1 ? "sont" : "est"} plus ouverte${s(absentes)}` : "",
    nouvelles.length ? `${nouvelles.length} maquette${s(nouvelles.length)} ajoutée${s(nouvelles.length)} depuis ${nouvelles.length > 1 ? "sont masquées" : "est masquée"}` : "",
  ].filter(Boolean);
  alerte(`Vue « ${v.nom} » affichée${reserves.length ? ", " + reserves.join(" ; ") : ""}.`, reserves.length ? 5500 : 1800);
}

// --- Petit menu d'une vue ------------------------------------------------------------------
let menu: HTMLElement | null = null;
function fermerMenu() {
  menu?.remove();
  menu = null;
}
document.addEventListener(
  "pointerdown",
  (e) => {
    if (menu && !menu.contains(e.target as Node)) fermerMenu();
  },
  true,
);
function ouvrirMenu(ancre: HTMLElement, items: [string, () => void, string?][]) {
  fermerMenu();
  const m = cree("div", "menu-compte menu-coupe");
  for (const [texte, action, classe] of items)
    m.append(
      bouton("menu-compte-item" + (classe ? ` ${classe}` : ""), texte, () => {
        fermerMenu();
        action();
      }),
    );
  document.body.append(m);
  const r = ancre.getBoundingClientRect();
  const t = m.getBoundingClientRect();
  m.style.left = `${Math.min(Math.max(6, r.left), window.innerWidth - t.width - 6)}px`;
  m.style.top = `${Math.min(Math.max(6, r.bottom + 4), window.innerHeight - t.height - 6)}px`;
  menu = m;
}

enregistrerOutil(
  "vues",
  "Mes vues",
  "Mes vues enregistrées",
  (section) => {
    const formulaire = cree("form", "vues-formulaire");
    formulaire.hidden = true;
    const titreFormulaire = cree("strong", "vues-formulaire-titre", "");
    const champNom = cree("input", "champ");
    champNom.maxLength = 80;
    champNom.placeholder = "Nom de la vue";
    champNom.setAttribute("aria-label", "Nom de la vue");
    const champGroupe = cree("input", "champ");
    champGroupe.maxLength = 60;
    champGroupe.placeholder = "Groupe (facultatif) : Gros œuvre, CVC…";
    champGroupe.setAttribute("aria-label", "Groupe");
    champGroupe.setAttribute("list", "vues-groupes");
    const liste = cree("datalist");
    liste.id = "vues-groupes";
    const valider = cree("button", "btn principal", "Enregistrer");
    valider.type = "submit";
    const rang = cree("div", "vues-formulaire-actions");
    rang.append(valider, bouton("btn", "Annuler", () => fermerFormulaire()));
    const pastilles = cree("div", "puces vues-groupes");
    formulaire.append(titreFormulaire, champNom, champGroupe, pastilles, liste, rang);
    formulaire.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      fermerFormulaire();
    });
    /** Vue en cours de renommage ou de rangement ; nulle pour une nouvelle vue. */
    let cible: Vue | null = null;
    formulaire.addEventListener("submit", (e) => {
      e.preventDefault();
      const nom = champNom.value.trim();
      const groupe = champGroupe.value.trim();
      const v = cible;
      fermerFormulaire();
      if (v) void modifier(v, { nom: nom.slice(0, 80) || v.nom, groupe: groupeConnu(groupe) });
      else void creer(nom, groupe);
    });
    const nouveau = bouton("btn principal vues-nouveau", "＋ Enregistrer la vue actuelle", () => ouvrirFormulaire(null), "Garde la caméra, les maquettes affichées, les éléments masqués, les coupes et les cotes");
    function ouvrirFormulaire(v: Vue | null) {
      if (!v && !maquettes.size) return alerte("Ouvrez d'abord une maquette.", 3000);
      cible = v;
      champNom.value = v ? v.nom : nomLibre();
      champGroupe.value = v ? v.groupe : (vues.find((x) => x.id === courante)?.groupe ?? "");
      liste.replaceChildren(...groupes().map((g) => Object.assign(cree("option"), { value: g })));
      // Groupes existants en pastilles : un toucher suffit (la liste déroulante est peu fiable sur téléphone).
      pastilles.replaceChildren(...groupes().map((g) => bouton("puce", g, () => ((champGroupe.value = g), champNom.focus()))));
      pastilles.hidden = !groupes().length;
      titreFormulaire.textContent = v ? "Renommer la vue" : "Nouvelle vue";
      valider.textContent = v ? "Valider" : "Enregistrer";
      formulaire.hidden = false;
      nouveau.hidden = true;
      champNom.focus();
      champNom.select();
    }
    function fermerFormulaire() {
      formulaire.hidden = true;
      nouveau.hidden = false;
      cible = null;
    }

    const zone = cree("div", "vues-liste");
    const aide = note("");
    section.append(nouveau, formulaire, zone, aide);

    const dateCourte = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
    function ligne(v: Vue) {
      const estCourante = v.id === courante;
      const l = cree("div", "vue-ligne" + (estCourante ? " courante" : ""));
      const ouvrir = cree("button", "vue-ouvrir");
      ouvrir.type = "button";
      ouvrir.title = `Afficher la vue « ${v.nom} »`;
      const img = cree("img", "vue-vignette");
      img.alt = "";
      if (v.vignette) img.src = v.vignette;
      const texte = cree("span", "vue-texte");
      texte.append(cree("strong", "", v.nom), cree("span", "petit", estCourante ? (modifiee ? "Vue modifiée" : "Vue affichée") : dateCourte(v.maj_le)));
      ouvrir.append(img, texte);
      ouvrir.addEventListener("click", () => void appliquer(v));
      const plus = bouton("icone vue-plus", "⋯", () =>
        ouvrirMenu(plus, [
          ["↻ Remplacer par l'écran actuel", () => void mettreAJour(v)],
          ["✎ Renommer / changer de groupe", () => ouvrirFormulaire(v)],
          ["✕ Supprimer", () => void supprimer(v), "danger"],
        ]),
      "Remplacer, renommer, ranger, supprimer");
      plus.setAttribute("aria-label", `Actions pour la vue ${v.nom}`);
      l.append(ouvrir, plus);
      if (!estCourante || !modifiee) return l;
      // Vue affichée puis modifiée : la mise à jour est proposée sur sa propre ligne.
      const bloc = cree("div", "vue-bloc");
      const maj = cree("div", "vue-maj-ligne");
      maj.append(
        cree("span", "petit", "L'écran a changé depuis."),
        bouton("lien vue-maj", "Mettre à jour", () => void mettreAJour(v), "Remplacer cette vue par l'écran actuel (annulable)"),
        bouton("lien", "Revenir à la vue", () => void appliquer(v), "Remettre l'écran comme dans la vue enregistrée"),
      );
      bloc.append(l, maj);
      return bloc;
    }

    dessiner = () => {
      zone.replaceChildren();
      const noms = groupes();
      const sans = vues.filter((v) => !v.groupe);
      for (const v of sans) zone.append(ligne(v));
      for (const g of noms) {
        const membres = vues.filter((v) => v.groupe === g);
        const replie = replies.has(g);
        const tete = bouton("vues-groupe", "", () => {
          if (replie) replies.delete(g);
          else replies.add(g);
          dessiner();
        }, replie ? "Déplier le groupe" : "Replier le groupe");
        tete.setAttribute("aria-expanded", String(!replie));
        tete.append(cree("span", "chevron", replie ? "▸" : "▾"), cree("span", "vues-groupe-nom", g), cree("span", "vues-groupe-nombre", String(membres.length)));
        zone.append(tete);
        if (!replie) for (const v of membres) zone.append(ligne(v));
      }
      aide.textContent = vues.length
        ? "Vos vues sont personnelles : les autres personnes du projet ne les voient pas."
        : "Réglez l'écran comme vous voulez (maquettes masquées, coupes, cotes…), puis enregistrez la vue : un clic la remettra à l'identique. Vos vues sont personnelles.";
    };
    dessiner();
    changement.on(() => {
      if (!section.hidden) dessiner();
    });
    return {
      ouvrir: () => ((panneauOuvert = true), dessiner()),
      fermer: () => ((panneauOuvert = false), fermerMenu(), fermerFormulaire()),
    };
  },
);
