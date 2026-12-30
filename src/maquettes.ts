// Chargement des maquettes (exemple, IFC, mémoire de l'appareil) et panneau « Maquettes ».
import { oublierAncre } from "./zoom-ortho";
import * as THREE from "three";
import { jouerBruitage } from "./sons";
import * as OBC from "@thatopen/components";
import {
  alerte,
  attente,
  bouton,
  boutonIcone,
  cadrer,
  composants,
  cree,
  el,
  fragments,
  grille,
  recentrerPivot,
  monde,
  rafraichir,
} from "./noyau";
import {
  changement,
  definirCouleurMaquette,
  maquettes,
  marquerExemple,
  reglages,
  visibles,
  type Maquette,
} from "./registre";
import {
  appliquerApparence,
  appliquerVisibilite,
  couleursModifiees,
  enregistrer,
  oublierMaquette,
  persoModifiee,
  reinitialiserCouleurs,
  definirLocauxMasques,
  locauxModifies,
  locauxSontMasques,
  nombreLocaux,
  suivreLocaux,
  selectionIds,
  selectionModifiee,
} from "./apparence";
import { fermerFiche } from "./fiche";
import { calageDe, demarrerCalage, peutCaler } from "./calage";
import { oublierIndex } from "./index-elements";
import { demanderPersistance, ecrire, effacer, lire, lireTout } from "./stockage";

const MODELES_EXEMPLE = [
  { id: "Architecture", fichier: "modeles/ecole_architecture.frag" },
  { id: "Structure", fichier: "modeles/ecole_structure.frag" },
];

const calques = el("calques");
const calquesEntete = el("calques-entete");
const calquesTitre = el("calques-titre");
const calquesListe = el("calques-liste");
const calquesPied = el("calques-pied");
const nomMaquette = el("nom-maquette");
const btnCouleurs = el<HTMLButtonElement>("btn-couleurs");

export const exempleAffiche = () => [...maquettes.values()].some((m) => m.exemple);

// --- Titre et panneau ------------------------------------------------------------

function majTitre() {
  const n = maquettes.size;
  if (exempleAffiche()) nomMaquette.textContent = "École (exemple)";
  else if (n === 0) nomMaquette.textContent = "Aucune maquette";
  else if (n === 1) nomMaquette.textContent = [...maquettes.keys()][0];
  else nomMaquette.textContent = `${n} maquettes`;
}

async function changerVisibilite(changements: [Maquette, boolean][], libelle = "affichage des maquettes") {
  // Bruitage : une maquette qui apparaît, ou qui disparaît.
  const allumees = changements.filter(([m, v]) => v && !m.modele.object.visible).length;
  const eteintes = changements.filter(([m, v]) => !v && m.modele.object.visible).length;
  if (allumees || eteintes) jouerBruitage(allumees ? "affiche" : "masque");
  enregistrer(libelle, () => {
    for (const [m, v] of changements) m.modele.object.visible = v;
  });
  await fermerFiche();
  await rafraichir();
  changement.emit();
}

/** Affiche ou masque des maquettes chargées (panneau Projet), avec bruitage et annulation. */
export async function afficherMaquettes(ids: string[], visible: boolean) {
  const liste = ids.map((id) => maquettes.get(id)).filter((m): m is Maquette => !!m);
  if (!liste.length) return;
  const libelle = liste.length === 1 ? `« ${liste[0].id} » ${visible ? "affichée" : "masquée"}` : visible ? "tout afficher" : "tout masquer";
  await changerVisibilite(liste.map((m) => [m, visible]), libelle);
}

/** Marque discrètement les maquettes qui contiennent un élément sélectionné. */
function marquerChoisies() {
  const choisies = selectionIds();
  let nombre = 0;
  for (const rang of calquesListe.querySelectorAll<HTMLElement>(".calque")) {
    const oui = (choisies.get(rang.dataset.maquette ?? "")?.size ?? 0) > 0;
    rang.classList.toggle("choisie", oui);
    if (oui) nombre += 1;
  }
  // Panneau replié : le titre dit quand même quelle maquette est concernée.
  calques.classList.toggle("a-selection", nombre > 0);
}
selectionModifiee.on(marquerChoisies);

/** Renseignements du projet sur une maquette de la liste : dossier, et version dépassée. */
export type InfoCalque = { chemin: string[]; rang: number; pasAJour?: () => Promise<void> | void; aide?: string };
let infosCalque: ((id: string) => InfoCalque | null) | null = null;
export function definirInfosCalques(f: typeof infosCalque) {
  infosCalque = f;
}
export const redessinerCalques = () => dessinerCalques();
const NON_CLASSEES = "Non classées";
const dossiersReplies = new Set<string>();

function dessinerCalques() {
  const liste = [...maquettes.values()];
  calques.hidden = liste.length === 0;
  // Repliée, la barre se range contre le bord gauche : on n'y voit plus que le nombre.
  calquesTitre.innerHTML = `<span class="calques-mot">Maquettes · </span>${liste.length}`;
  calquesListe.replaceChildren();
  const ligne = (m: (typeof liste)[number]) => {
    const rang = cree("div", "calque");
    rang.dataset.maquette = m.id;
    rang.classList.toggle("masque", !m.modele.object.visible);
    const nom = bouton(
      "calque-nom",
      "",
      () => void changerVisibilite([[m, !m.modele.object.visible]]),
      `Afficher / masquer « ${m.id} » (${m.lot})`,
    );
    const choix = cree("input", "choix-couleur");
    choix.type = "color";
    choix.value = m.hex;
    choix.style.setProperty("--teinte", m.hex);
    choix.title = `Couleur de « ${m.id} »`;
    choix.setAttribute("aria-label", `Couleur de « ${m.id} »`);
    choix.addEventListener("input", () => {
      // Aperçu immédiat de la pastille ; la recoloration se fait au relâchement.
      choix.style.setProperty("--teinte", choix.value);
    });
    choix.addEventListener("change", () => {
      // Choisir une couleur allume le mode couleurs, sinon elle ne se voit pas.
      enregistrer(`couleur de « ${m.id} »`, () => {
        definirCouleurMaquette(m, choix.value);
        if (!reglages.couleurs) {
          reglages.couleurs = true;
          try {
            localStorage.setItem("visio-couleurs", "1");
          } catch {
            // Mémoire locale indisponible : réglage gardé pour la session.
          }
        }
      });
      void appliquerApparence();
      dessinerCalques();
    });
    nom.append(cree("span", "texte", m.id));
    rang.append(choix, nom);

    const transp = boutonIcone(
      "transparence",
      () => {
        enregistrer(m.transparente ? `« ${m.id} » opaque` : `« ${m.id} » transparente`, () => {
          m.transparente = !m.transparente;
        });
        void appliquerApparence([m.id]);
        dessinerCalques();
      },
      m.transparente ? `Rendre « ${m.id} » opaque` : `Rendre « ${m.id} » transparente`,
      "icone" + (m.transparente ? " allume" : ""),
    );
    rang.append(transp);
    if (m.transparente) {
      const curseur = cree("input", "curseur-transparence");
      curseur.type = "range";
      curseur.min = "5";
      curseur.max = "100";
      curseur.step = "5";
      curseur.value = String(Math.round(m.opacite * 100));
      curseur.title = `Opacité de « ${m.id} »`;
      curseur.setAttribute("aria-label", `Opacité de « ${m.id} »`);
      const valeur = cree("span", "valeur-transparence", `${curseur.value} %`);
      curseur.addEventListener("input", () => {
        enregistrer(
          `opacité de « ${m.id} »`,
          () => {
            m.opacite = Number(curseur.value) / 100;
          },
          `opacite-${m.id}`,
        );
        valeur.textContent = `${curseur.value} %`;
        void appliquerApparence([m.id]);
      });
      rang.append(
        curseur,
        valeur,
        boutonIcone(
          "traverser",
          () => {
            enregistrer(m.traversable ? `« ${m.id} » cliquable` : `« ${m.id} » traversée par les clics`, () => {
              m.traversable = !m.traversable;
            });
            dessinerCalques();
          },
          m.traversable
            ? `Les clics traversent « ${m.id} » : on touche ce qui est derrière. Toucher pour la rendre cliquable.`
            : `« ${m.id} » est cliquable. Toucher pour que les clics la traversent et atteignent ce qui est derrière.`,
          "icone" + (m.traversable ? " allume" : ""),
        ),
      );
    }
    if (liste.length > 1) {
      rang.append(
        boutonIcone(
          "isoler",
          () => void changerVisibilite(liste.map((x) => [x, x === m]), `« ${m.id} » seule`),
          `Afficher seulement « ${m.id} »`,
        ),
      );
    }
    // Masquer seulement : la suppression d'une maquette se fait dans « Projet » (corbeille).
    const visible = m.modele.object.visible;
    rang.append(
      boutonIcone(
        visible ? "oeil" : "oeilBarre",
        () => void changerVisibilite([[m, !visible]], visible ? `« ${m.id} » masquée` : `« ${m.id} » affichée`),
        visible ? `Masquer « ${m.id} »` : `Afficher « ${m.id} »`,
        "icone" + (visible ? "" : " eteint"),
      ),
    );
    return rang;
  };

  // Dans un projet rangé en dossiers : mêmes dossiers ici, à déplier, avec un œil par dossier.
  const infos = new Map(liste.map((m) => [m.id, infosCalque?.(m.id) ?? null]));
  const range = liste.some((m) => (infos.get(m.id)?.chemin.length ?? 0) > 0);
  const tries = range ? [...liste].sort((x, y) => (infos.get(x.id)?.rang ?? 1e9) - (infos.get(y.id)?.rang ?? 1e9)) : liste;
  let courant: string[] = [];
  const enTete = (chemin: string[], niveau: number) => {
    const cle = chemin.slice(0, niveau + 1).join(" › ");
    const dedans = tries.filter((m) => (infos.get(m.id)?.chemin ?? [NON_CLASSEES]).slice(0, niveau + 1).join(" › ") === cle);
    const ferme = dossiersReplies.has(cle);
    const tete = cree("div", "calque-dossier" + (niveau ? " sous" : "") + (ferme ? " ferme" : ""));
    const nom = bouton("calque-dossier-nom", "", () => {
      if (ferme) dossiersReplies.delete(cle);
      else dossiersReplies.add(cle);
      dessinerCalques();
    }, ferme ? "Déplier le dossier" : "Replier le dossier");
    nom.setAttribute("aria-expanded", String(!ferme));
    nom.append(cree("span", "calque-dossier-fleche", "›"), cree("span", "texte", chemin[niveau]), cree("small", "", String(dedans.length)));
    const visibles = dedans.some((m) => m.modele.object.visible);
    tete.append(
      nom,
      boutonIcone(
        visibles ? "oeil" : "oeilBarre",
        () => void changerVisibilite(dedans.map((m) => [m, !visibles]), `« ${chemin[niveau]} » ${visibles ? "masqué" : "affiché"}`),
        visibles ? `Masquer tout le dossier « ${chemin[niveau]} »` : `Afficher tout le dossier « ${chemin[niveau]} »`,
        "icone" + (visibles ? "" : " eteint"),
      ),
    );
    calquesListe.append(tete);
  };
  for (const m of tries) {
    const info = infos.get(m.id);
    const chemin = range ? (info?.chemin.length ? info.chemin : [NON_CLASSEES]) : [];
    for (let n = 0; n < chemin.length; n++) {
      if (chemin.slice(0, n + 1).join(" › ") === courant.slice(0, n + 1).join(" › ")) continue;
      if (!chemin.slice(0, n).some((_, i) => dossiersReplies.has(chemin.slice(0, i + 1).join(" › ")))) enTete(chemin, n);
    }
    courant = chemin;
    if (chemin.some((_, i) => dossiersReplies.has(chemin.slice(0, i + 1).join(" › ")))) continue;
    const rang = ligne(m);
    if (chemin.length) rang.classList.add(chemin.length > 1 ? "niveau-2" : "niveau-1");
    if (info?.pasAJour) {
      const etiquette = bouton("calque-perimee", "Pas à jour", () => void info.pasAJour!(), info.aide ?? "Une version plus récente a été déposée : toucher pour l'afficher");
      rang.querySelector(".calque-nom")?.after(etiquette);
    }
    calquesListe.append(rang);
  }
  marquerChoisies();
  calquesPied.classList.toggle("seul", liste.length < 2);
  btnCouleurs.classList.toggle("allume", reglages.couleurs);
  btnCouleurs.setAttribute("aria-pressed", String(reglages.couleurs));
  majReinit();
  majTitre();
}

changement.on(dessinerCalques);

// « Caler… » au pied de la liste : là où l'on voit qu'une maquette est mal placée.
const lienCaler = bouton("lien", "Caler…", () => {
  const liste = [...maquettes.values()];
  if (liste.length < 2) return;
  const menu = cree("div", "menu-compte menu-coupe");
  menu.append(cree("div", "menu-titre", "Quelle maquette est mal placée ?"));
  const fermer = () => {
    menu.remove();
    document.removeEventListener("pointerdown", dehors, true);
  };
  const dehors = (e: Event) => {
    if (!menu.contains(e.target as Node)) fermer();
  };
  for (const m of liste)
    menu.append(
      bouton("menu-compte-item", (calageDe(m.id) ? "↻ " : "") + m.id, () => {
        fermer();
        demarrerCalage(m.id);
      }, calageDe(m.id) ? "Déjà calée : refaire son calage" : "Caler cette maquette sur les autres"),
    );
  document.body.append(menu);
  const r = lienCaler.getBoundingClientRect();
  const t = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(Math.max(6, r.left), window.innerWidth - t.width - 6)}px`;
  menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - t.height - 6)}px`;
  setTimeout(() => document.addEventListener("pointerdown", dehors, true), 0);
}, "Une maquette est décalée ou mal orientée par rapport aux autres : la replacer en désignant un ou deux points communs");
lienCaler.hidden = true;
calquesPied.append(lienCaler);
changement.on(() => (lienCaler.hidden = !peutCaler()));

// Ligne « Locaux (volumes) » sous les maquettes : même œil que pour une maquette, il affiche
// ou masque d'un coup tous les locaux (IfcSpace), sans toucher aux éléments.
const rangLocaux = cree("div", "calque calque-locaux");
rangLocaux.hidden = true;
calquesPied.before(rangLocaux);
// Rappel dans l'en-tête, visible panneau replié : les locaux sont masqués.
const rappelLocaux = cree("span", "calques-locaux-masques");
rappelLocaux.hidden = true;
rappelLocaux.title = "Locaux masqués";
rappelLocaux.innerHTML =
  '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 8s2.4-4 6.5-4 6.5 4 6.5 4-2.4 4-6.5 4-6.5-4-6.5-4Z"/><path d="M3 13 13 3"/></svg>';
el("calques-titre").after(rappelLocaux);
async function dessinerLocaux() {
  const n = await nombreLocaux();
  rangLocaux.hidden = n === 0;
  const masques = locauxSontMasques();
  rappelLocaux.hidden = n === 0 || !masques;
  if (!n) return;
  const basculer = () => {
    void definirLocauxMasques(!masques);
    alerte(masques ? "Locaux affichés." : `${n} loc${n > 1 ? "aux" : "al"} masqué${n > 1 ? "s" : ""}.`, 2500);
  };
  const info = masques ? "Afficher les volumes des locaux (toutes les maquettes)" : "Masquer les volumes des locaux (toutes les maquettes)";
  const nom = cree("button", "calque-nom");
  nom.type = "button";
  nom.title = info;
  nom.addEventListener("click", basculer);
  const icone = cree("span", "locaux-icone");
  icone.innerHTML =
    '<svg viewBox="0 0 16 16" width="14" height="14" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round" aria-hidden="true"><path d="M8 1.8 13.5 4.6v6.8L8 14.2 2.5 11.4V4.6Z" fill="currentColor" fill-opacity="0.28"/><path d="M2.5 4.6 8 7.4l5.5-2.8M8 7.4v6.8" fill="none"/></svg>';
  const nombre = cree("span", "locaux-nombre", String(n));
  nombre.title = `${n} loc${n > 1 ? "aux" : "al"} dans les maquettes ouvertes`;
  nom.append(icone, cree("span", "texte", "Locaux (volumes)"), nombre);
  const oeil = boutonIcone(masques ? "oeilBarre" : "oeil", basculer, info, "icone" + (masques ? " eteint" : ""));
  oeil.setAttribute("aria-pressed", String(!masques));
  rangLocaux.replaceChildren(nom, oeil);
}
locauxModifies.on(() => void dessinerLocaux());
changement.on(() => void suivreLocaux());

calquesEntete.addEventListener("click", () => replierCalques(!calques.classList.contains("replie")));

/** Replie (ou déplie) la liste des maquettes ; renvoie l'état d'avant. */
export function replierCalques(oui: boolean) {
  const avant = calques.classList.contains("replie");
  calques.classList.toggle("replie", oui);
  calquesEntete.setAttribute("aria-expanded", String(!oui));
  // Ouverte, la liste passe devant les boutons ronds de la vue.
  document.body.classList.toggle("calques-ouverts", !oui);
  return avant;
}

// Épingle : sans elle, la liste se replie dès qu'on touche ailleurs (la vue, un autre
// bouton) ; épinglée, elle reste ouverte. Réglage gardé sur l'appareil.
const CLE_EPINGLE = "nexbim-calques-epingle";
let epingle = false;
try {
  epingle = localStorage.getItem(CLE_EPINGLE) === "1";
} catch {
  // Non épinglée par défaut.
}
const ICONE_EPINGLE =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/></svg>';
const btnEpingle = cree("button", "calques-epingle");
btnEpingle.type = "button";
btnEpingle.innerHTML = ICONE_EPINGLE;
function majEpingle() {
  btnEpingle.classList.toggle("actif", epingle);
  btnEpingle.setAttribute("aria-pressed", String(epingle));
  btnEpingle.setAttribute("aria-label", epingle ? "Désépingler la liste" : "Épingler la liste ouverte");
  btnEpingle.title = epingle ? "Épinglée : reste ouverte. Toucher pour qu'elle se replie seule." : "Épingler : garder la liste ouverte";
}
majEpingle();
btnEpingle.addEventListener("click", () => {
  epingle = !epingle;
  try {
    localStorage.setItem(CLE_EPINGLE, epingle ? "1" : "0");
  } catch {
    // Gardé pour la session.
  }
  majEpingle();
});
calquesEntete.after(btnEpingle);
document.addEventListener(
  "pointerdown",
  (e) => {
    if (epingle || calques.hidden || calques.classList.contains("replie")) return;
    const cible = e.target as Element | null;
    if (!cible || calques.contains(cible)) return;
    // Une fenêtre ou un menu ouvert depuis la liste ne la replie pas.
    if (cible.closest(".dialogue, [role='dialog'], [role='menu'], .menu, .choix-angle, .porte")) return;
    // Sur la vue 3D : tout de suite. Ailleurs (un outil placé sous la liste) : une fois le doigt
    // relevé, sinon le panneau remonte sous le doigt et le clic en cours est perdu.
    if (cible instanceof HTMLCanvasElement) return replierCalques(true);
    const apres = () => {
      window.removeEventListener("pointerup", apres, true);
      window.removeEventListener("pointercancel", apres, true);
      setTimeout(() => !epingle && replierCalques(true), 0);
    };
    window.addEventListener("pointerup", apres, true);
    window.addEventListener("pointercancel", apres, true);
  },
  true,
);
document.body.classList.toggle("calques-ouverts", !calques.classList.contains("replie"));

btnCouleurs.addEventListener("click", () => {
  enregistrer(reglages.couleurs ? "couleurs éteintes" : "couleurs allumées", () => {
    reglages.couleurs = !reglages.couleurs;
    try {
      localStorage.setItem("visio-couleurs", reglages.couleurs ? "1" : "0");
    } catch {
      // Mémoire locale indisponible : réglage gardé pour la session.
    }
  });
  void appliquerApparence();
  dessinerCalques();
});

// Petit bouton « ↺ » à côté de « Couleurs » : revenir aux couleurs d'origine de la maquette.
const btnReinit = el<HTMLButtonElement>("btn-couleurs-init");
function majReinit() {
  btnReinit.hidden = !couleursModifiees();
}
btnReinit.addEventListener("click", () => {
  void reinitialiserCouleurs();
  dessinerCalques();
  alerte("Couleurs d'origine rétablies. Ctrl+Z ou ↶ pour revenir en arrière.", 3500);
});
persoModifiee.on(majReinit);
try {
  reglages.couleurs = localStorage.getItem("visio-couleurs") === "1";
} catch {
  reglages.couleurs = false;
}

el("btn-tout-afficher").addEventListener("click", () =>
  void changerVisibilite([...maquettes.values()].map((m) => [m, true]), "tout afficher"),
);

el("btn-tout-retirer").addEventListener("click", () =>
  void changerVisibilite([...maquettes.values()].map((m) => [m, false]), "tout masquer"),
);

// --- Vue ------------------------------------------------------------------------------

export async function recadrer() {
  await rafraichir();
  const liste = visibles();
  if (liste.length === 0) return;

  oublierAncre();
  recentrerPivot();
  // Sur l'exemple, on cadre le bâtiment plutôt que le terrain autour.
  const batiment = exempleAffiche() ? maquettes.get("Structure") : undefined;
  if (batiment && batiment.modele.object.visible) {
    const sphere = batiment.modele.box.getBoundingSphere(new THREE.Sphere());
    if (sphere.radius > 0) {
      sphere.radius *= 0.8;
      await monde.camera.controls.setLookAt(
        sphere.center.x + sphere.radius * 1.1,
        sphere.center.y + sphere.radius * 0.9,
        sphere.center.z + sphere.radius * 1.1,
        sphere.center.x,
        sphere.center.y,
        sphere.center.z,
        false,
      );
      await monde.camera.controls.fitToSphere(sphere, true);
      return;
    }
  }
  const boite = new THREE.Box3();
  for (const m of liste) boite.union(m.modele.box);
  await cadrer(boite, 1);
}

/** Pose la grille sous le point le plus bas des maquettes, pour qu'elle ne traverse pas le bâtiment. */
function caleGrille() {
  const boite = new THREE.Box3();
  for (const m of maquettes.values()) boite.union(m.modele.box);
  grille.three.position.y = boite.isEmpty() ? 0 : boite.min.y - 0.02;
}

// --- Chargement et retrait ------------------------------------------------------

export async function vider(garderEnMemoire = false) {
  await fermerFiche();
  for (const id of [...maquettes.keys()]) {
    oublierMaquette(id);
    oublierIndex(id);
    await fragments.core.disposeModel(id);
  }
  // La prochaine maquette chargée redéfinit le repère commun.
  fragments.core.baseCoordinates = null;
  if (!garderEnMemoire) await effacer("maquettes");
  caleGrille();
  changement.emit();
}

export async function retirer(id: string) {
  await fermerFiche();
  oublierMaquette(id);
  oublierIndex(id);
  await fragments.core.disposeModel(id);
  if (maquettes.size === 0) fragments.core.baseCoordinates = null;
  await effacer("maquettes", id);
  caleGrille();
  await appliquerApparence();
  await appliquerVisibilite();
  changement.emit();
}

async function apresChargement() {
  caleGrille();
  await appliquerApparence();
  await appliquerVisibilite();
  await recadrer();
  changement.emit();
}

export async function chargerExemple() {
  try {
    attente("Chargement de la maquette d'exemple…", 0.1);
    await vider();
    marquerExemple(true);
    let fait = 0;
    await Promise.all(
      MODELES_EXEMPLE.map(async ({ id, fichier }) => {
        const reponse = await fetch(new URL(fichier, document.baseURI));
        if (!reponse.ok) throw new Error(`Fichier introuvable : ${fichier}`);
        await fragments.core.load(await reponse.arrayBuffer(), { modelId: id });
        fait += 1;
        attente("Chargement de la maquette d'exemple…", fait / MODELES_EXEMPLE.length);
      }),
    );
    await apresChargement();
  } catch (erreur) {
    console.error(erreur);
    alerte("La maquette d'exemple n'a pas pu être chargée.");
  } finally {
    marquerExemple(false);
    attente(null);
  }
}

const chargeurIfc = composants.get(OBC.IfcLoader);
let chargeurPret: Promise<void> | null = null;
function preparerChargeurIfc() {
  if (!chargeurPret) {
    chargeurPret = chargeurIfc.setup({
      autoSetWasm: false,
      wasm: { path: new URL("wasm/", document.baseURI).href, absolute: true },
    });
    chargeurPret.catch(() => (chargeurPret = null));
  }
  return chargeurPret;
}

function idUnique(nom: string) {
  if (!maquettes.has(nom)) return nom;
  let i = 2;
  while (maquettes.has(`${nom} (${i})`)) i += 1;
  return `${nom} (${i})`;
}

/** Copie convertie gardée sur l'appareil ; « version » = identifiant de la maquette dans le cloud. */
type Enregistrement = { id: string; ordre: number; date: string; version?: string; donnees: ArrayBuffer };

/** Version convertie (.frag) d'une maquette affichée, prête à être envoyée ou gardée. */
/** Ouvre une maquette en plus des autres, sans la garder sur l'appareil (ancienne version). */
export async function ouvrirTemporaire(id: string, donnees: ArrayBuffer) {
  await fragments.core.load(donnees, { modelId: id });
  caleGrille();
  await appliquerApparence();
  await appliquerVisibilite();
  changement.emit();
}

export async function bufferDe(id: string) {
  const m = maquettes.get(id);
  if (!m) throw new Error(`Maquette absente : ${id}`);
  return m.modele.getBuffer(false);
}

/** Rattache la copie de l'appareil à sa maquette du cloud (elle sera reconnue à coup sûr). */
export async function noterVersion(id: string, version: string) {
  const e = await lire<Enregistrement>("maquettes", id);
  if (e && e.version !== version) await ecrire("maquettes", id, { ...e, version });
}

/** Garde la maquette convertie sur l'appareil, pour la rouvrir sans reconversion. */
async function memoriser(id: string) {
  const m = maquettes.get(id);
  if (!m) return;
  try {
    const donnees = await m.modele.getBuffer(false);
    const ordre = [...maquettes.keys()].indexOf(id);
    const ok = await ecrire("maquettes", id, { id, ordre, date: new Date().toISOString(), donnees });
    if (!ok) alerte("Mémoire de l'appareil pleine : la maquette ne sera pas gardée.");
  } catch (e) {
    console.warn("Maquette non mémorisée", e);
  }
}

let chargementEnCours = false;
/** Vrai pendant qu'une maquette est lue ou convertie. */
export const chargementOccupe = () => chargementEnCours;

/** Ajoute une ou plusieurs maquettes IFC à celles déjà affichées. */
export async function ajouterIfc(fichiers: File[]): Promise<string[]> {
  if (chargementEnCours) return [];
  const ifc = fichiers.filter((f) => /\.ifc$/i.test(f.name));
  if (ifc.length === 0) {
    alerte("Ce fichier n'est pas un IFC. Depuis Revit : Fichier → Exporter → IFC.");
    return [];
  }
  chargementEnCours = true;
  const echecs: string[] = [];
  const ajoutees: string[] = [];
  try {
    attente("Préparation…", 0.02);
    await preparerChargeurIfc();
    if (exempleAffiche()) await vider();
    // Une maquette après l'autre : moins de mémoire, surtout sur téléphone.
    for (const [rang, fichier] of ifc.entries()) {
      const nom = fichier.name.replace(/\.ifc$/i, "");
      const etape = ifc.length > 1 ? `${rang + 1}/${ifc.length} · ` : "";
      try {
        attente(`${etape}Lecture de « ${nom} »…`, 0.02);
        const tampon = new Uint8Array(await fichier.arrayBuffer());
        const id = idUnique(nom);
        await chargeurIfc.load(tampon, true, id, {
          processData: {
            progressCallback: (a: number) => attente(`${etape}Conversion de « ${nom} »…`, a),
          },
        });
        ajoutees.push(id);
      } catch (erreur) {
        console.error(erreur);
        echecs.push(fichier.name);
      }
    }
    await apresChargement();
  } catch (erreur) {
    console.error(erreur);
    echecs.splice(0, echecs.length, ...ifc.map((f) => f.name));
  } finally {
    chargementEnCours = false;
    attente(null);
  }

  if (ajoutees.length) {
    demanderPersistance();
    for (const id of ajoutees) await memoriser(id);
  }
  if (echecs.length > 0) {
    alerte(
      echecs.length === 1
        ? `« ${echecs[0]} » n'a pas pu être lu. Vérifiez qu'il n'est pas corrompu.`
        : `${echecs.length} fichiers n'ont pas pu être lus.`,
    );
  } else if (ifc.length < fichiers.length) {
    alerte("Seuls les fichiers .ifc ont été ajoutés.");
  }
  return ajoutees;
}

export type MaquetteNuage = {
  /** Nom affiché (identifiant local de la maquette). */
  nom: string;
  /** Identifiant de la maquette dans le cloud : une copie de cette version est à jour. */
  version: string;
  /** Date de dépôt, pour reconnaître les copies gardées avant les versions. */
  date: string;
  /** Version convertie (.frag) dans le cloud, si elle existe. */
  frag?: () => Promise<ArrayBuffer>;
  /** Fichier IFC d'origine, en dernier recours. */
  ifc: () => Promise<File>;
  /** Appelé quand la maquette a dû être convertie ici (mise à niveau dans le cloud). */
  sansFrag?: (ifc?: File) => Promise<void>;
};

/**
 * Affiche les maquettes d'un projet du cloud, de la plus rapide à la plus lente :
 * 1. copie déjà sur l'appareil (aucun téléchargement) ;
 * 2. version convertie gardée dans le cloud (légère, ouverte sans conversion) ;
 * 3. fichier IFC, converti ici en dernier recours (anciennes maquettes).
 */
export async function ouvrirDepuisNuage(liste: MaquetteNuage[], ajout = false) {
  // « ajout » : les maquettes s'ajoutent à celles déjà dans la vue (gestionnaire de maquettes).
  if (!ajout) await vider(true);
  const cache = await lireTout<Enregistrement>("maquettes");
  if (!ajout) {
    const noms = new Set(liste.map((l) => l.nom));
    for (const e of cache) if (!noms.has(e.id)) await effacer("maquettes", e.id);
  }

  const total = liste.length;
  let ouvertes = 0;
  let echecs = 0;
  const aConvertir: MaquetteNuage[] = [];
  const aCompleter: MaquetteNuage[] = [];
  try {
    // 1. Copies de l'appareil.
    const reste: MaquetteNuage[] = [];
    for (const l of liste) {
      const garde = cache.find(
        (c) =>
          c.id === l.nom &&
          (c.version === l.version || (!c.version && Date.parse(c.date) >= Date.parse(l.date))),
      );
      if (!garde) {
        reste.push(l);
        continue;
      }
      attente(`Ouverture de « ${l.nom} »…`, ouvertes / total);
      try {
        await fragments.core.load(garde.donnees, { modelId: l.nom });
        ouvertes += 1;
        if (garde.version !== l.version) await noterVersion(l.nom, l.version);
        if (!l.frag) aCompleter.push(l);
      } catch (err) {
        console.error(err);
        reste.push(l);
      }
    }

    // 2. Versions converties du cloud : téléchargées en même temps, ouvertes à l'arrivée.
    const avecFrag = reste.filter((l) => l.frag);
    aConvertir.push(...reste.filter((l) => !l.frag));
    if (avecFrag.length) attente(`Téléchargement de ${avecFrag.length} maquette(s)…`, ouvertes / total);
    const arrivees = avecFrag.map(async (l) => {
      try {
        return { l, donnees: await l.frag!() };
      } catch (err) {
        console.error(err);
        return { l, donnees: null };
      }
    });
    for (const arrivee of arrivees) {
      const { l, donnees } = await arrivee;
      if (!donnees) {
        aConvertir.push(l);
        continue;
      }
      attente(`Ouverture de « ${l.nom} »…`, ouvertes / total);
      try {
        // Copie gardée avant l'ouverture : le moteur reprend le fichier pour lui en l'ouvrant.
        const copie: Enregistrement = {
          id: l.nom,
          ordre: liste.indexOf(l),
          date: new Date().toISOString(),
          version: l.version,
          donnees,
        };
        demanderPersistance();
        if (!(await ecrire("maquettes", l.nom, copie))) console.warn("Copie non gardée", l.nom);
        await fragments.core.load(donnees, { modelId: l.nom });
        ouvertes += 1;
      } catch (err) {
        console.error(err);
        aConvertir.push(l);
      }
    }
    if (maquettes.size > 0) await apresChargement();
  } finally {
    attente(null);
  }

  // 3. Dernier recours : l'IFC, converti ici.
  for (const l of aConvertir) {
    let fichier: File;
    try {
      attente(`Téléchargement de « ${l.nom} » (fichier d'origine)…`, 0.05);
      fichier = await l.ifc();
    } catch (err) {
      console.error(err);
      echecs += 1;
      attente(null);
      continue;
    }
    const ids = await ajouterIfc([fichier]);
    if (ids.includes(l.nom)) {
      await noterVersion(l.nom, l.version);
      if (l.sansFrag) void l.sansFrag(fichier).catch((err) => console.error("Mise à niveau", err));
    }
  }
  // Copies d'appareil d'anciennes maquettes : on envoie leur version convertie au cloud.
  for (const l of aCompleter) if (l.sansFrag) void l.sansFrag().catch((err) => console.error("Mise à niveau", err));
  if (echecs > 0) alerte(`${echecs} maquette(s) n'ont pas pu être téléchargées.`);
}

/** Rouvre les maquettes gardées sur l'appareil. Renvoie false s'il n'y en a pas. */
export async function rouvrirMemorisees() {
  const liste = (await lireTout<Enregistrement>("maquettes")).sort((a, b) => a.ordre - b.ordre);
  if (liste.length === 0) return false;
  try {
    for (const [i, e] of liste.entries()) {
      attente(`Ouverture de « ${e.id} »…`, i / liste.length);
      try {
        await fragments.core.load(e.donnees, { modelId: e.id });
      } catch (err) {
        console.error(err);
        await effacer("maquettes", e.id);
      }
    }
    await apresChargement();
  } finally {
    attente(null);
  }
  return maquettes.size > 0;
}
