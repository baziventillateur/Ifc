// Projet dans le cloud : maquettes déposées, personnes invitées, compte, panneau admin.
import * as THREE from "three";
import { basculerTheme, themeActuel } from "../theme";
import {
  deplacementsModifies,
  exporter as exporterDeplacements,
  importer as importerDeplacements,
  type Donnees,
} from "../deplacements";
import type { User } from "@supabase/supabase-js";
import { blocReglagesPas } from "../reglages-app";
import { appliquerCalages, calageDe, chargerCalages, demarrerCalage, retirerCalage, texteCalage } from "../calage";
import { alerte, attente, bouton, cree, el, icone, Signal } from "../noyau";
import { detecterLot, maquettes as affichees } from "../registre";
import {
  afficherMaquettes,
  ajouterIfc,
  bufferDe,
  chargementOccupe,
  noterVersion,
  ouvrirTemporaire,
  definirInfosCalques,
  redessinerCalques,
  type InfoCalque,
  chargerExemple,
  exempleAffiche,
  ouvrirDepuisNuage,
  retirer,
} from "../maquettes";
import {
  appeler,
  demanderProjet,
  MAQUETTES_MAX,
  nuage,
  projetDemande,
  PROJETS_MAX,
  OCTETS_MAX,
  OCTETS_MAX_ADMIN,
  taille,
} from "./client";
import { compresser, decompresser, envoyerMaquette } from "./envoi";
import { seDeconnecter } from "./compte";
import { numeroVersion, ouvrirVersions } from "../mise-a-jour";
import { accueilSiNouveau, ouvrirAccueil } from "./accueil";
import {
  activerNotifications,
  appliInstallee,
  appareil,
  demarrerAppli,
  desactiverNotifications,
  etatNotifications,
  installer,
  lieuChange,
} from "./appli";
import { modeVisite } from "../navigation";
import { comparer, terminerComparaison } from "./comparer";

type Projet = { id: string; nom: string; proprietaire: string };
type Fichier = {
  id: string;
  nom: string;
  chemin: string;
  taille: number;
  cree_le: string;
  supprime_le: string | null;
  chemin_frag: string | null;
  taille_frag: number | null;
  /** Dossier où la maquette est rangée (null : non classée). */
  dossier_id: string | null;
  /** Identifiant commun à toutes les versions d'une même maquette. */
  serie: string;
  /** Date à laquelle une version plus récente l'a remplacée (null : version actuelle). */
  remplacee_le: string | null;
  depose_par: string;
};
/** Dossier de maquettes : dossier principal (parent null) ou sous-dossier (lot). */
type Dossier = { id: string; parent_id: string | null; nom: string; ordre: number };
/** Tous les fichiers d'une maquette dans le stockage (IFC et version convertie). */
const cheminsDe = (f: Fichier) => [f.chemin, f.chemin_frag].filter((c): c is string => !!c);
const CORBEILLE_JOURS = 60;
type Personne = {
  utilisateur_id: string | null;
  email: string;
  prenom: string;
  role: string;
  /** Rôle choisi par le créateur. Le détail des droits n'est connu que de lui et de la personne. */
  acces: "collaborateur" | "sous_traitant" | null;
  societe: string;
  peut_telecharger: boolean | null;
  peut_deposer: boolean | null;
  dossiers: string[] | null;
};

type ProjetAutre = Projet & { titulaire: string; maquettes: number };

const etat = {
  moi: { id: "", email: "", prenom: "", taille: null as number | null },
  admin: false,
  projets: [] as Projet[],
  /** Administrateur : projets des autres comptes, chargés à la demande (« + »). */
  autres: null as ProjetAutre[] | null,
  courant: null as Projet | null,
  /** Maquettes en cours (dernière version de chacune). */
  fichiers: [] as Fichier[],
  corbeille: [] as Fichier[],
  /** Toutes les versions, par série, de la plus ancienne à la plus récente. */
  versions: new Map<string, Fichier[]>(),
  dossiers: [] as Dossier[],
  /**
   * Maquettes que j'ai choisi de charger : série → version chargée. null : jamais choisi
   * (premier accès : rien n'est chargé, le gestionnaire s'ouvre).
   */
  choix: null as Record<string, string> | null,
  /** État des maquettes du projet à la dernière lecture (pour repérer une nouvelle version). */
  signature: "",
  /** Taille maximale d'un fichier déposé dans ce projet. */
  plafond: OCTETS_MAX,
  personnes: [] as Personne[],
};

const CLE_PROJET = "nexbim-projet";
const btnAjouter = el<HTMLButtonElement>("btn-ajouter");
const btnProjet = el<HTMLButtonElement>("btn-projet");
const btnCompte = el<HTMLButtonElement>("btn-compte");

const createur = () => !!etat.courant && etat.courant.proprietaire === etat.moi.id;

// --- Mes droits dans le projet affiché (le serveur applique les mêmes règles) -----------------
/** Lecture des droits impossible : on ne propose ni dépôt ni téléchargement. */
let droitsInconnus = false;
/** Ma fiche si je suis sous-traitant ici ; null pour le créateur et les collaborateurs. */
function maFicheST() {
  if (createur()) return null;
  if (droitsInconnus) return { utilisateur_id: etat.moi.id, email: "", prenom: "", role: "invite", acces: "sous_traitant", societe: "", peut_telecharger: false, peut_deposer: false, dossiers: [] } as Personne;
  const moi = etat.personnes.find((p) => p.utilisateur_id === etat.moi.id);
  return moi?.acces === "sous_traitant" ? moi : null;
}
/** Un dossier est couvert s'il est choisi, ou si son dossier principal l'est. */
function couvre(choisis: string[], id: string | null) {
  if (!id) return false;
  if (choisis.includes(id)) return true;
  const parent = etat.dossiers.find((d) => d.id === id)?.parent_id;
  return !!parent && choisis.includes(parent);
}
function peutDeposerDans(id: string | null) {
  const st = maFicheST();
  return !st || (!!st.peut_deposer && couvre(st.dossiers ?? [], id));
}
/** Dossiers où je peux déposer (sous-traitant). */
const mesDossiers = () => etat.dossiers.filter((d) => peutDeposerDans(d.id));
const peutDeposerQuelquePart = () => !maFicheST() || mesDossiers().length > 0;
const peutTelecharger = () => maFicheST()?.peut_telecharger !== false;
function cheminDossier(id: string) {
  const d = etat.dossiers.find((x) => x.id === id);
  const parent = d?.parent_id ? etat.dossiers.find((x) => x.id === d.parent_id) : undefined;
  return d ? (parent ? `${parent.nom} › ${d.nom}` : d.nom) : "";
}
const nomLocal = (nom: string) => nom.replace(/\.ifc$/i, "");

// --- Fenêtres ---------------------------------------------------------------------

const fond = cree("div", "modale-fond");
fond.hidden = true;
const modale = cree("div", "modale");
fond.append(modale);
document.body.append(fond);
fond.addEventListener("click", (e) => {
  if (e.target === fond) fermer();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !fond.hidden) fermer();
});

function fermer() {
  fond.hidden = true;
  modale.replaceChildren();
}

function ouvrirFenetre(titre: string, large = false) {
  modale.className = large ? "modale large" : "modale";
  modale.setAttribute("role", "dialog");
  modale.setAttribute("aria-modal", "true");
  modale.setAttribute("aria-label", titre);
  const entete = cree("div", "modale-entete");
  const x = bouton("fermer", "✕", fermer, "Fermer");
  entete.append(cree("span", "", titre), x);
  const corps = cree("div", "modale-corps");
  modale.replaceChildren(entete, corps);
  fond.hidden = false;
  return corps;
}

/** Fenêtre de confirmation : le bouton d'action est explicite, Annuler revient au panneau. */
function confirmer(titre: string, texte: string, action: string, danger = false): Promise<boolean> {
  return new Promise((ok) => {
    const corps = ouvrirFenetre(titre);
    const pied = cree("div", "modale-pied confirmer");
    pied.append(
      bouton("btn", "Annuler", () => ok(false)),
      bouton(danger ? "btn danger" : "btn principal", action, () => ok(true)),
    );
    corps.append(cree("p", "modale-texte", texte), pied);
  });
}

const jours = (iso: string) =>
  Math.max(0, CORBEILLE_JOURS - Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

// --- Bandeau « Commencer » ---------------------------------------------------------

const bandeau = cree("div", "bandeau");
bandeau.hidden = true;
document.body.append(bandeau);

// Liste de gauche : accès au gestionnaire de maquettes.
const btnGerer = bouton("lien", "Gérer", () => ouvrirPanneau("", "maquettes"), "Gestionnaire de maquettes : choisir celles qui sont chargées, et leur version");
btnGerer.hidden = true;
document.getElementById("calques-pied")?.append(btnGerer);

function majBandeau() {
  btnAjouter.hidden = false;
  btnProjet.textContent = etat.courant ? etat.courant.nom : "Projet";
  bandeau.replaceChildren();
  if (!etat.courant) {
    bandeau.append(
      cree("span", "", "Maquette d'essai : explorez librement."),
      bouton("btn principal", "Commencer", () => ouvrirPanneau(), "Créer votre projet et déposer vos maquettes"),
    );
  } else if (etat.fichiers.length === 0) {
    bandeau.append(
      cree(
        "span",
        "",
        "Projet vide : voici la maquette d'essai.",
      ),
    );
    bandeau.append(bouton("btn principal", "Déposer une maquette", () => btnAjouter.click()));
  } else if (affichees.size === 0) {
    bandeau.append(
      cree("span", "", "Aucune maquette chargée."),
      bouton("btn principal", "Choisir les maquettes", () => ouvrirPanneau("", "maquettes"), "Ouvrir le gestionnaire de maquettes"),
    );
  }
  btnGerer.hidden = !etat.courant || etat.fichiers.length === 0;
  bandeau.hidden = bandeau.childElementCount === 0;
}

// --- Données ----------------------------------------------------------------------

function messageErreur(e: { message?: string; code?: string; statut?: number } | null) {
  const m = e?.message ?? "";
  if (m.includes("LIMITE_PROJETS")) return `Vous avez déjà ${PROJETS_MAX} projets : c'est le maximum par compte.`;
  if (m.includes("LIMITE_MAQUETTES")) return `Le projet a déjà ${MAQUETTES_MAX} maquettes (maximum).`;
  if (m.includes("LIMITE_DEPOTS_HEURE")) return `vous avez déjà déposé ${DEPOTS_HEURE} maquettes en une heure : réessayez un peu plus tard, ou demandez au créateur du projet`;
  if (m.includes("LIMITE_DEPOTS_JOUR")) return `vous avez déjà déposé ${DEPOTS_JOUR} maquettes en 24 h : réessayez demain, ou demandez au créateur du projet`;
  if (e?.code === "23505") return "Une maquette porte déjà ce nom dans le projet.";
  if (e?.statut === 413 || /maximum allowed size|payload too large/i.test(m) || m.includes("TAILLE_MAX"))
    return etat.admin
      ? "refusé par le stockage : la limite d'envoi de Supabase (Storage → Settings → Upload file size limit) est plus basse que ce fichier."
      : `fichier trop lourd (${taille(etat.plafond)} maximum).`;
  if (m.includes("MAQUETTE_INCONNUE")) return "cette maquette n'existe plus dans le projet.";
  if (m.includes("DEPOT_INTERDIT")) return "vous n'avez pas le droit de déposer dans ce dossier : demandez au créateur du projet.";
  if (m.includes("DOSSIERS_REQUIS")) return "Les dossiers choisis n'existent plus. Choisissez-en d'autres.";
  if (m.includes("PERSONNE_INCONNUE")) return "Cette personne ne fait plus partie du projet.";
  if (m.includes("DOSSIER_INCONNU")) return "ce dossier n'existe plus.";
  if (m.includes("LIMITE_DOSSIERS")) return "Trop de dossiers dans ce projet.";
  // L'administrateur voit le message exact, pour pouvoir diagnostiquer.
  if (etat.admin && m) return `échec (${e?.statut ?? e?.code ?? "?"}) : ${m.slice(0, 160)}`;
  return "L'opération a échoué. Réessayez.";
}

async function chargerProjets() {
  const [{ data: tous }, { data: liens }] = await Promise.all([
    nuage.from("projets").select("id, nom, proprietaire").order("cree_le"),
    nuage.from("membres").select("projet_id").eq("utilisateur_id", etat.moi.id),
  ]);
  const invite = new Set((liens ?? []).map((l) => l.projet_id as string));
  // L'admin peut lire tous les projets ; ici on ne montre que les siens.
  etat.projets = ((tous ?? []) as Projet[]).filter((p) => p.proprietaire === etat.moi.id || invite.has(p.id));
}

async function chargerDetails() {
  etat.fichiers = [];
  etat.corbeille = [];
  etat.personnes = [];
  etat.choix = null;
  etat.versions = new Map();
  etat.dossiers = [];
  if (!etat.courant) return;
  const [{ data: f }, { data: p, error: erreurDroits }, { data: d }, { data: plafond }, { data: choisi }] = await Promise.all([
    nuage
      .from("maquettes")
      .select("id, nom, chemin, taille, cree_le, supprime_le, chemin_frag, taille_frag, dossier_id, serie, remplacee_le, depose_par")
      .eq("projet_id", etat.courant.id)
      .order("cree_le"),
    nuage.rpc("personnes_et_acces", { p: etat.courant.id }),
    nuage.from("dossiers").select("id, parent_id, nom, ordre").eq("projet_id", etat.courant.id).order("ordre").order("nom"),
    nuage.rpc("plafond_depot", { p: etat.courant.id }),
    nuage.from("choix_maquettes").select("choix").eq("projet_id", etat.courant.id).eq("utilisateur_id", etat.moi.id).maybeSingle(),
  ]);
  etat.choix = (choisi?.choix as Record<string, string> | undefined) ?? null;
  etat.signature = signatureDe((f ?? []) as Fichier[]);
  const tous = ((f ?? []) as Fichier[]).map((x) => ({ ...x, serie: x.serie ?? x.id }));
  etat.fichiers = tous.filter((x) => !x.supprime_le && !x.remplacee_le);
  etat.corbeille = tous.filter((x) => x.supprime_le && !x.remplacee_le);
  for (const x of tous) {
    if (!etat.versions.has(x.serie)) etat.versions.set(x.serie, []);
    etat.versions.get(x.serie)!.push(x);
  }
  etat.dossiers = (d ?? []) as Dossier[];
  etat.plafond = typeof plafond === "number" && plafond > 0 ? plafond : etat.admin ? OCTETS_MAX_ADMIN : OCTETS_MAX;
  etat.personnes = (p ?? []) as Personne[];
  droitsInconnus = !!erreurDroits;
}

/** Relit les droits (le créateur a pu les changer). Renvoie true s'ils ont bougé. */
async function actualiserDroits() {
  const projet = etat.courant;
  if (!projet || createur()) return false;
  const { data, error } = await nuage.rpc("personnes_et_acces", { p: projet.id });
  if (error || etat.courant !== projet) return false;
  const change = droitsInconnus || JSON.stringify(data ?? []) !== JSON.stringify(etat.personnes);
  droitsInconnus = false;
  etat.personnes = (data ?? []) as Personne[];
  return change;
}

// --- Modifications (éléments déplacés) enregistrées dans le projet -----------------

let modifsLues = "{}";
let modifsPretes = false;
let minuterieModifs = 0;
/** Émis quand l'état d'enregistrement des modifications change. */
export const enregistrementModifie = new Signal();
let etatModifs: "" | "enregistre" | "erreur" = "";

/** Où vont les modifications : dans le projet, ou seulement sur cet écran. */
export function enregistrementModifs(): { mode: "projet" | "invite" | "exemple"; etat: typeof etatModifs } {
  if (!etat.courant || etat.fichiers.length === 0) return { mode: "exemple", etat: "" };
  return { mode: createur() ? "projet" : "invite", etat: etatModifs };
}

async function chargerModifications() {
  modifsPretes = false;
  etatModifs = "";
  let donnees: Donnees | null = null;
  if (etat.courant && etat.fichiers.length > 0) {
    const { data } = await nuage
      .from("modifications")
      .select("deplacements")
      .eq("projet_id", etat.courant.id)
      .maybeSingle();
    donnees = (data?.deplacements as Donnees | undefined) ?? null;
  }
  await importerDeplacements(donnees);
  modifsLues = JSON.stringify(await exporterDeplacements());
  modifsPretes = true;
  enregistrementModifie.emit();
}

async function enregistrerModifications() {
  const projet = etat.courant;
  if (!modifsPretes || !projet || !createur() || etat.fichiers.length === 0) return;
  const donnees = await exporterDeplacements();
  const texte = JSON.stringify(donnees);
  if (texte === modifsLues) return;
  const { error } = await nuage
    .from("modifications")
    .upsert({ projet_id: projet.id, deplacements: donnees, maj_le: new Date().toISOString(), maj_par: etat.moi.id });
  if (etat.courant !== projet) return;
  if (error) {
    console.error("Enregistrement des modifications", error);
    etatModifs = "erreur";
  } else {
    modifsLues = texte;
    etatModifs = "enregistre";
  }
  enregistrementModifie.emit();
}

deplacementsModifies.on(() => {
  if (!modifsPretes) return;
  window.clearTimeout(minuterieModifs);
  minuterieModifs = window.setTimeout(() => void enregistrerModifications(), 900);
});

async function ouvrirProjet(projet: Projet | null, apresDetails?: () => void) {
  versionsChargees.clear();
  modifsPretes = false;
  window.clearTimeout(minuterieModifs);
  await importerDeplacements(null);
  if (projet?.id !== etat.courant?.id) {
    // Une invitation ou des droits en cours de saisie ne passent pas d'un projet à l'autre.
    brouillon = { email: "", droits: nouveauxDroits() };
    droitsOuverts = null;
  }
  etat.courant = projet;
  lieuChange();
  try {
    if (projet) localStorage.setItem(CLE_PROJET, projet.id);
  } catch {
    // Mémoire locale indisponible.
  }
  await chargerDetails();
  // La liste du projet est connue : on peut déjà l'afficher, sans attendre la 3D.
  apresDetails?.();
  if (etat.fichiers.length === 0) {
    await chargerExemple();
  } else {
    // Seulement les maquettes que j'ai choisies dans le gestionnaire.
    const liste = aCharger();
    await ouvrirDepuisNuage(liste.map(versNuage));
    for (const f of liste) if (affichees.has(nomLocal(f.nom))) versionsChargees.set(nomLocal(f.nom), f.id);
  }
  await chargerModifications().catch((e) => console.error("Modifications du projet", e));
  await chargerCalages(etat.courant && etat.fichiers.length > 0 ? etat.courant.id : null, serieChargee, createur()).catch((e) => console.error("Calages du projet", e));
  majBandeau();
  redessinerCalques();
  projetCharge.emit(etat.courant && etat.fichiers.length > 0 ? etat.courant.id : null);
  // Premier accès au projet : on choisit ses maquettes.
  if (etat.courant && etat.fichiers.length > 0 && !etat.choix && membre()) {
    ouvrirPanneau("Cochez les maquettes (ou les dossiers) à charger dans votre vue, puis « Charger ».", "maquettes");
  }
}

// --- Gestionnaire de maquettes : chacun charge celles qu'il veut ---------------------------

/** Maquette du cloud chargée sous chaque nom dans la vue (nom → identifiant de la version). */
const versionsChargees = new Map<string, string>();
const membre = () => !!etat.courant && etat.projets.some((p) => p.id === etat.courant!.id);
const signatureDe = (liste: Fichier[]) => liste.map((f) => `${f.id}${f.remplacee_le ? "r" : ""}${f.supprime_le ? "s" : ""}`).sort().join("|");

function versNuage(f: Fichier) {
  return {
    nom: nomLocal(f.nom),
    version: f.id,
    date: f.cree_le,
    frag: f.chemin_frag ? async () => (await telechargerFichier(f.chemin_frag!)).arrayBuffer() : undefined,
    ifc: async () => {
      const brut = await telechargerFichier(f.chemin);
      return new File([f.chemin.endsWith(".gz") ? await decompresser(brut) : brut], f.nom);
    },
    sansFrag: createur() && !f.remplacee_le ? (ifc?: File) => mettreANiveau(f, ifc) : undefined,
  };
}

/** Version choisie d'une série (à défaut, ou si elle a disparu : l'actuelle). */
function versionChoisie(serie: string, id: string | undefined) {
  const versions = (etat.versions.get(serie) ?? []).filter((v) => !v.supprime_le);
  return versions.find((v) => v.id === id) ?? versions.find((v) => !v.remplacee_le) ?? null;
}

/** Maquettes à charger pour moi. Accès administrateur à un projet d'un autre : toutes. */
function aCharger(): Fichier[] {
  if (!etat.choix) return membre() ? [] : etat.fichiers;
  const liste: Fichier[] = [];
  for (const [serie, id] of Object.entries(etat.choix)) {
    const f = versionChoisie(serie, id);
    if (f) liste.push(f);
  }
  return liste.sort((a, b) => a.cree_le.localeCompare(b.cree_le));
}

async function enregistrerChoix(choix: Record<string, string>) {
  etat.choix = choix;
  if (!etat.courant || !membre()) return;
  const { error } = await nuage
    .from("choix_maquettes")
    .upsert({ projet_id: etat.courant.id, choix, maj_le: new Date().toISOString() }, { onConflict: "projet_id,utilisateur_id" });
  if (error) console.error("Choix des maquettes", error);
}

/** Met la vue en accord avec mon choix : retire ce qui n'y est plus, charge ce qui manque. */
async function appliquerChoix() {
  if (!etat.courant) return;
  if (chargementOccupe()) return alerte("Une maquette est en cours de chargement : attendez la fin.");
  const voulu = aCharger();
  const parNom = new Map(voulu.map((f) => [nomLocal(f.nom), f]));
  await terminerComparaison();
  const essai = exempleAffiche();
  for (const [nom, id] of [...versionsChargees]) {
    if (parNom.get(nom)?.id === id && affichees.has(nom)) continue;
    if (affichees.has(nom)) await retirer(nom);
    versionsChargees.delete(nom);
  }
  const manque = voulu.filter((f) => !versionsChargees.has(nomLocal(f.nom)));
  if (manque.length) {
    await ouvrirDepuisNuage(manque.map(versNuage), !essai);
    for (const f of manque) if (affichees.has(nomLocal(f.nom))) versionsChargees.set(nomLocal(f.nom), f.id);
    await chargerModifications().catch((e) => console.error("Modifications du projet", e));
    await appliquerCalages();
  }
  majBandeau();
  redessinerCalques();
}

/** Passe à la version actuelle d'une maquette chargée dans une version dépassée. */
async function actualiser(serie: string) {
  const actuelle = versionChoisie(serie, undefined);
  if (!actuelle) return;
  await enregistrerChoix({ ...(etat.choix ?? {}), [serie]: actuelle.id });
  await appliquerChoix();
  alerte(`« ${nomLocal(actuelle.nom)} » est à jour (version ${numeroDe(actuelle)}).`, 3500);
}

/** Série (toutes versions confondues) de la maquette chargée sous ce nom. */
function serieChargee(nom: string) {
  const id = versionsChargees.get(nom);
  if (!id) return null;
  for (const versions of etat.versions.values()) {
    const f = versions.find((v) => v.id === id);
    if (f) return f.serie;
  }
  return null;
}

/** Dossier et fraîcheur d'une maquette de la liste de gauche. */
function infoCalque(nom: string): InfoCalque | null {
  const id = versionsChargees.get(nom);
  if (!id || !etat.courant) return null;
  let f: Fichier | undefined;
  for (const versions of etat.versions.values()) if ((f = versions.find((v) => v.id === id))) break;
  if (!f) return null;
  const dossier = etat.dossiers.find((d) => d.id === f!.dossier_id);
  const parent = dossier?.parent_id ? etat.dossiers.find((d) => d.id === dossier.parent_id) : undefined;
  const chemin = dossier ? (parent ? [parent.nom, dossier.nom] : [dossier.nom]) : [];
  const ordre = sousDossiers(null).flatMap((r) => [r, ...sousDossiers(r.id)]);
  const rang = dossier ? ordre.indexOf(dossier) : ordre.length;
  if (!f.remplacee_le) return { chemin, rang };
  const actuelle = versionChoisie(f.serie, undefined);
  const serie = f.serie;
  return {
    chemin,
    rang,
    pasAJour: () => actualiser(serie),
    aide: `Version ${numeroDe(f)} chargée. ${actuelle ? `La version ${numeroDe(actuelle)}, déposée le ${jour(actuelle.cree_le)} par ${deposePar(actuelle)}, est disponible : ` : ""}toucher pour actualiser.`,
  };
}
definirInfosCalques(infoCalque);

// Nouvelle version déposée par quelqu'un pendant que NexBim est ouvert : l'étiquette « Pas à
// jour » apparaît d'elle-même (vérification légère toutes les deux minutes, écran allumé).
let derniereVerif = 0;
async function verifierVersions(silencieux = false) {
  const projet = etat.courant;
  if (!projet || document.visibilityState !== "visible" || depotEnCours || Date.now() - derniereVerif < 30_000) return;
  derniereVerif = Date.now();
  if ((await actualiserDroits()) && !fond.hidden && modale.classList.contains("projet")) redessiner();
  const { data, error } = await nuage.from("maquettes").select("id, remplacee_le, supprime_le").eq("projet_id", projet.id);
  if (error || etat.courant !== projet || signatureDe((data ?? []) as Fichier[]) === etat.signature) return;
  const avant = new Set([...versionsChargees].filter(([nom]) => infoCalque(nom)?.pasAJour).map(([nom]) => nom));
  await chargerDetails();
  redessinerCalques();
  const nouvelles = [...versionsChargees.keys()].filter((nom) => infoCalque(nom)?.pasAJour && !avant.has(nom));
  if (nouvelles.length && !silencieux) alerte(`Nouvelle version de « ${nouvelles[0]} »${nouvelles.length > 1 ? ` et de ${nouvelles.length - 1} autre(s)` : ""} : touchez « Pas à jour » dans la liste des maquettes pour l'afficher.`, 9000);
  if (!fond.hidden && modale.classList.contains("projet")) redessiner();
}
window.setInterval(() => void verifierVersions(), 120_000);
document.addEventListener("visibilitychange", () => void verifierVersions());

async function telechargerFichier(chemin: string) {
  const { data, error } = await nuage.storage.from("maquettes").download(chemin);
  if (error || !data) throw error ?? new Error("Téléchargement impossible");
  return data;
}

/**
 * Ancienne maquette sans version convertie dans le cloud : le créateur l'y envoie (et
 * remplace l'IFC par sa version compressée), en arrière-plan. Les prochaines ouvertures,
 * sur tous les appareils, se font sans conversion.
 */
async function mettreANiveau(f: Fichier, ifc?: File) {
  if (!createur() || f.chemin_frag) return;
  const local = nomLocal(f.nom);
  const dossier = f.chemin.split("/")[0];
  const base = `${dossier}/${crypto.randomUUID()}`;
  const frag = await bufferDe(local);
  const cheminFrag = `${base}.frag`;
  if (await envoyerMaquette(cheminFrag, new Blob([frag]), () => {})) return;
  const maj: { chemin_frag: string; taille_frag: number; chemin?: string } = {
    chemin_frag: cheminFrag,
    taille_frag: frag.byteLength,
  };
  const nouveaux = [cheminFrag];
  if (ifc && !f.chemin.endsWith(".gz")) {
    const cheminGz = `${base}.ifc.gz`;
    if (!(await envoyerMaquette(cheminGz, await compresser(ifc), () => {}))) {
      maj.chemin = cheminGz;
      nouveaux.push(cheminGz);
    }
  }
  const { error } = await nuage.from("maquettes").update(maj).eq("id", f.id);
  if (error) {
    console.error("Mise à niveau", error);
    await nuage.storage.from("maquettes").remove(nouveaux);
    return;
  }
  if (maj.chemin) await nuage.storage.from("maquettes").remove([f.chemin]);
  Object.assign(f, maj);
  alerte(`« ${local} » optimisée : elle s'ouvrira vite sur tous vos appareils.`);
}

/** Émis quand un projet vient d'être ouvert : son identifiant, ou null (maquette d'essai). */
export const projetCharge = new Signal<string | null>();

/** Prénom de la personne connectée (sinon son e-mail), pour signer captures et remarques. */
export const monPrenom = () => etat.moi.prenom || etat.moi.email.split("@")[0] || "";
export const monId = () => etat.moi.id;
/** La personne connectée est-elle le créateur du projet ouvert ? */
export const suisCreateur = () => createur();
export const monEmail = () => etat.moi.email;
export const nomProjetCourant = () => etat.courant?.nom ?? "";

/** Administrateur connecté (fonctions en essai, réservées pour l'instant). */
export const estAdmin = () => etat.admin;

// --- Cloche : ouvrir ce que désigne une notification ------------------------------------------

/**
 * Tient les maquettes du projet affiché à jour dès que la cloche s'ouvre ou qu'une notification
 * arrive : au clic, la fenêtre « Projet » s'affiche aussitôt, déjà à jour.
 */
export function prechargerPourCloche() {
  derniereVerif = 0;
  void verifierVersions(true);
}

/** Met en avant la ligne d'une maquette dans la fenêtre « Projet ». */
function montrerMaquette(serie: string, defiler: boolean) {
  const ligne = [...modale.querySelectorAll<HTMLElement>(".pj-maq")].find((l) => l.dataset.serie === serie);
  if (!ligne) return;
  if (defiler) ligne.scrollIntoView({ block: "center" });
  ligne.classList.add("pj-signalee");
  window.setTimeout(() => ligne.classList.remove("pj-signalee"), 4000);
}

/**
 * Ouvre le projet d'une notification sur ses maquettes ; « series » : les maquettes à montrer.
 * La fenêtre s'affiche tout de suite avec ce qu'on a, puis se met à jour.
 */
export async function ouvrirDepuisCloche(projetId: string | null, info: string, series: string[] = []) {
  let p = etat.projets.find((x) => x.id === projetId);
  if (!p) {
    // Projet partagé à l'instant, ou liste pas encore lue : on vérifie avant de conclure.
    await chargerProjets().catch(() => undefined);
    p = etat.projets.find((x) => x.id === projetId);
  }
  if (!p) {
    alerte("Ce projet n'est plus accessible depuis votre compte.");
    return;
  }
  const cible = p;
  const ouverte = () => !fond.hidden && modale.classList.contains("projet") && etat.courant?.id === cible.id;
  const afficher = (aJour: boolean) => {
    const trouvees = series.map((s) => etat.fichiers.find((x) => x.serie === s)).filter((f): f is Fichier => !!f);
    if (trouvees.length) {
      // Les lignes doivent être visibles : dossiers dépliés, liste entière, pas de filtre.
      for (const f of trouvees)
        for (let d = etat.dossiers.find((x) => x.id === f.dossier_id); d; d = etat.dossiers.find((x) => x.id === d!.parent_id)) vuePanneau.dossiersFermes.delete(d.id);
      vuePanneau.toutesMaquettes = true;
      vuePanneau.filtre = "";
      vuePanneau.repliee = false;
    }
    // Ce que la personne veut faire en arrivant : voir la maquette dans la 3D.
    let action: { libelle: string; faire: () => void } | undefined;
    if (series.length === 1 && trouvees.length === 1) {
      const f = trouvees[0];
      const chargee = [...versionsChargees].find(([nom]) => serieChargee(nom) === f.serie);
      if (!chargee || chargee[1] !== f.id)
        action = {
          libelle: chargee ? "Mettre à jour la vue" : "Afficher dans la 3D",
          faire: () => {
            fermer();
            void actualiser(f.serie);
          },
        };
    }
    const manque = aJour && trouvees.length < series.length;
    const suite = !manque ? "" : series.length === 1 ? " — cette maquette n'est plus dans le projet." : " — certaines de ces maquettes ne sont plus dans le projet.";
    ouvrirPanneau(info + suite, "maquettes", action);
    trouvees.forEach((f, i) => montrerMaquette(f.serie, i === 0));
    return trouvees.length === series.length;
  };

  if (etat.courant?.id !== cible.id) {
    if (depotEnCours || chargementOccupe()) {
      alerte("Un chargement est en cours : rouvrez la notification dans un instant.");
      return;
    }
    // Changer de projet remplace la vue 3D : on le dit avant.
    if (etat.courant && versionsChargees.size > 0) {
      const d = cree("p", "modale-texte", `La vue actuelle (« ${etat.courant.nom} ») sera remplacée par ce projet.`);
      if (!(await demander(`Ouvrir « ${cible.nom} » ?`, [d], "Ouvrir"))) return;
    } else alerte(`Ouverture de « ${cible.nom} »…`, 3000);
    await ouvrirProjet(cible, () => afficher(true));
    if (ouverte() && !modale.querySelector(".modale-info")) afficher(true);
    return;
  }
  if (!afficher(false)) {
    // La maquette vient peut-être d'arriver : on relit, puis on la montre (ou on dit qu'elle n'y est plus).
    await chargerDetails();
    redessinerCalques();
    if (ouverte()) afficher(true);
    return;
  }
  // Vérification en arrière-plan ; si elle redessine la fenêtre, on remet le message et les lignes.
  derniereVerif = 0;
  await verifierVersions(true);
  if (ouverte() && !modale.querySelector(".modale-info")) afficher(true);
}

/**
 * Hauteur de la vue en visite à la première personne : celle du téléphone tenu en main,
 * vers les épaules (taille − 30 cm). Sans taille renseignée : 1,40 m.
 */
export const hauteurTelephone = () => (etat.moi.taille ? etat.moi.taille / 100 - 0.3 : 1.4);

export async function demarrerNuage(utilisateur: User) {
  etat.moi.id = utilisateur.id;
  etat.moi.email = utilisateur.email ?? "";
  const [{ data: profil }, { data: admin }] = await Promise.all([
    nuage.from("profils").select("prenom, taille_cm, version_app").eq("id", utilisateur.id).maybeSingle(),
    nuage.rpc("suis_je_admin"),
  ]);
  etat.moi.prenom = profil?.prenom ?? "";
  etat.moi.taille = typeof profil?.taille_cm === "number" ? profil.taille_cm : null;
  etat.admin = admin === true;
  // Version de l'appli utilisée (fenêtre des versions de l'administrateur).
  if (numeroVersion !== "locale" && profil?.version_app !== numeroVersion) {
    void nuage
      .from("profils")
      .update({ version_app: numeroVersion, version_le: new Date().toISOString() })
      .eq("id", utilisateur.id)
      .then(({ error }) => error && console.warn("version", error.message));
  }
  majCompte();
  await chargerProjets();
  let memorise: string | null = null;
  try {
    memorise = localStorage.getItem(CLE_PROJET);
  } catch {
    // Mémoire locale indisponible.
  }
  // Lien reçu par e-mail : ce projet passe avant le dernier ouvert.
  const voulu = projetDemande();
  demanderProjet(null);
  const parLien = voulu ? etat.projets.find((p) => p.id === voulu) : undefined;
  let cible = parLien ?? etat.projets.find((p) => p.id === memorise);
  if (!cible && etat.admin && memorise) {
    // L'administrateur retrouve le projet d'un autre compte qu'il consultait.
    const { data } = await nuage.from("projets").select("id, nom, proprietaire").eq("id", memorise).maybeSingle();
    if (data) cible = data as Projet;
  }
  await ouvrirProjet(cible ?? etat.projets[0] ?? null);
  if (voulu && !parLien) alerte("Ce projet n'est plus partagé avec vous.", 5000);
  else if (parLien && parLien.proprietaire !== etat.moi.id)
    alerte(`Projet « ${parLien.nom} » ouvert.`, 4000);
  // Présence (panneau admin), propositions d'installer l'appli et d'activer les notifications,
  // et accueil animé pour un compte qui n'a encore jamais vu NexBim.
  demarrerAppli(() => [modeVisite() ? "visite" : etat.courant ? "maquette" : "projets", etat.courant?.nom ?? ""]);
  void accueilSiNouveau();
}

// --- Dépôt de maquettes -----------------------------------------------------------

/** Vérifie qu'un dépôt est possible ; sinon explique pourquoi. */
export function demanderDepot() {
  if (!etat.courant) {
    ouvrirPanneau();
    return false;
  }
  if (!etat.projets.some((p) => p.id === etat.courant!.id)) {
    alerte("Accès administrateur : ce projet se consulte en lecture seule.");
    return false;
  }
  if (!peutDeposerQuelquePart()) {
    alerte("Vous pouvez consulter ce projet, pas y déposer de maquette. Demandez l'accès au créateur du projet.", 7000);
    return false;
  }
  if (etat.fichiers.length >= MAQUETTES_MAX) {
    alerte(`Le projet a déjà ${MAQUETTES_MAX} maquettes (maximum). Supprimez-en une dans « Projet ».`);
    return false;
  }
  // Limite de cadence annoncée avant de choisir le fichier, pas après.
  const cadence = cadenceDepassee();
  if (cadence) {
    alerte(cadence, 9000);
    return false;
  }
  return true;
}

let depotEnCours = false;

// Cadence des dépôts d'une personne invitée (le serveur applique la même règle) : une maquette
// à la fois, 3 par heure, 8 par 24 h. Le créateur du projet n'est pas limité.
const DEPOTS_HEURE = 3;
const DEPOTS_JOUR = 8;
function cadenceDepassee() {
  if (createur() || etat.admin) return "";
  const miens = [...etat.versions.values()].flat().filter((f) => f.depose_par === etat.moi?.id).map((f) => Date.now() - new Date(f.cree_le).getTime());
  if (miens.filter((t) => t < 3_600_000).length >= DEPOTS_HEURE) {
    const attendre = Math.ceil((3_600_000 - Math.max(...miens.filter((t) => t < 3_600_000))) / 60_000);
    return `Vous avez déjà déposé ${DEPOTS_HEURE} maquettes en une heure. Prochain dépôt possible dans ${attendre} min, ou demandez au créateur du projet.`;
  }
  if (miens.filter((t) => t < 86_400_000).length >= DEPOTS_JOUR) return `Vous avez déjà déposé ${DEPOTS_JOUR} maquettes en 24 h. Réessayez demain, ou demandez au créateur du projet.`;
  return "";
}

/** Fenêtre à deux boutons avec un contenu libre ; fermer la fenêtre vaut « Annuler ». */
function demander(titre: string, contenu: HTMLElement[], action: string, large = false): Promise<boolean> {
  return new Promise((ok) => {
    const corps = ouvrirFenetre(titre, large);
    let fini = false;
    const finir = (v: boolean) => {
      if (fini) return;
      fini = true;
      window.removeEventListener("keydown", clavier, true);
      fond.removeEventListener("click", dehors);
      fermer();
      ok(v);
    };
    const clavier = (e: KeyboardEvent) => {
      if (e.key === "Escape") finir(false);
    };
    // Un clic à côté de la fenêtre vaut aussi « Annuler » (sinon la suite attendrait pour toujours).
    const dehors = (e: MouseEvent) => {
      if (e.target === fond) finir(false);
    };
    window.addEventListener("keydown", clavier, true);
    fond.addEventListener("click", dehors);
    modale.querySelector(".modale-entete .fermer")?.addEventListener("click", () => finir(false));
    // Boutons hors de la zone qui défile : toujours visibles, même sur un petit téléphone.
    const pied = cree("div", "modale-pied confirmer fixe");
    const principal = bouton("btn principal", action, () => finir(true));
    pied.append(bouton("btn", "Annuler", () => finir(false)), principal);
    corps.append(...contenu);
    modale.append(pied);
    principal.focus({ preventScroll: true });
    corps.scrollTop = 0;
  });
}

/** Sous-traitant : choix du dossier de dépôt parmi les siens (aucun choix à faire s'il n'en a qu'un). */
async function choisirMonDossier(fichier: string): Promise<string | null> {
  const possibles = mesDossiers();
  if (possibles.length <= 1) return possibles[0]?.id ?? null;
  let choix: string | null = null;
  const groupe = cree("div", "acces-dossiers");
  for (const d of possibles) {
    const l = cree("label", "acces-dossier");
    const c = cree("input");
    c.type = "radio";
    c.name = "dossier-depot";
    c.addEventListener("change", () => {
      choix = d.id;
      const b = modale.querySelector<HTMLButtonElement>(".modale-pied .principal");
      if (b) b.disabled = false;
    });
    l.append(c, cree("span", "", cheminDossier(d.id)));
    groupe.append(l);
  }
  const reponse = demander("Dans quel dossier ?", [cree("p", "modale-texte", `« ${nomLocal(fichier)} » sera rangée dans :`), groupe], "Continuer");
  // Rien de coché d'avance : une maquette mal rangée ne peut être déplacée que par le créateur.
  modale.querySelector<HTMLButtonElement>(".modale-pied .principal")!.disabled = true;
  groupe.querySelector("input")?.focus();
  return (await reponse) ? choix : null;
}

const CLE_RAPPEL = "nexbim-rappel-depot-vu";
/**
 * Rappel avant un dépôt : ce qu'une maquette doit respecter pour bien se superposer aux autres.
 * Affiché à chaque dépôt tant qu'on n'a pas coché « Ne plus afficher ».
 */
async function rappelDepot(fichiers: File[], cible: Cible) {
  let vu = false;
  try {
    vu = localStorage.getItem(CLE_RAPPEL) === "1";
  } catch {
    // Rappel affiché.
  }
  const version = cible.version;
  const dossier = cible.dossier ? etat.dossiers.find((d) => d.id === cible.dossier) : undefined;
  // Première maquette du projet : rien à quoi se superposer, c'est elle qui fixe le repère.
  const premiere = !version && etat.fichiers.length === 0;
  const resume = cree("div", "depot-resume");
  for (const f of fichiers) {
    const l = cree("div", "depot-fichier");
    l.append(cree("strong", "", f.name), cree("span", "", taille(f.size)));
    resume.append(l);
  }
  resume.append(
    cree(
      "p",
      "depot-destination",
      version
        ? `Nouvelle version de « ${nomLocal(version.nom)} » (même lot, même phase) : elle la remplace pour tout le monde ; l'ancienne reste consultable.`
        : `Nouvelle maquette${dossier ? `, dans le dossier « ${dossier.nom} »` : ", non classée"}.${premiere ? "" : " Pour mettre à jour une maquette existante : Annuler, puis « Projet » → bouton « Version » de cette maquette."}`,
    ),
  );
  if (vu)
    return demander(
      version ? "Déposer cette version ?" : "Déposer cette maquette ?",
      [resume, cree("p", "depot-suite", premiere ? "Rappel : géoréférencée, elle fixe le repère du projet." : "Rappel : géoréférencée, même repère et mêmes unités que le projet.")],
      "Déposer",
    );

  const point = (titre: string, detail: string) => {
    const li = cree("li");
    li.append(cree("strong", "", titre), cree("span", "", detail));
    return li;
  };
  const liste = cree("ul", "depot-controle");
  liste.append(
    premiere
      ? point("Maquette géoréférencée", "Exportez-la en coordonnées partagées (point de topographie) : tous les lots suivants devront utiliser le même repère.")
      : point("Maquette géoréférencée, même repère que le projet", "Même origine, même orientation et même altitude que les autres lots (coordonnées partagées / point de topographie). Sinon elle apparaîtra décalée, parfois à des kilomètres."),
    point(premiere ? "Unités du projet" : "Mêmes unités que les autres lots", "Laissez l'unité du projet (m ou mm) à l'export, sans facteur d'échelle."),
    point("Un lot par fichier, allégé", "Structure, CVC, électricité… séparés, sans mobilier de présentation ni maquettes liées : elle s'ouvrira plus vite sur chantier."),
  );
  const revit = cree("details", "depot-aide");
  revit.append(
    cree("summary", "", "Où régler les coordonnées à l'export ?"),
    cree("p", "", "Revit : Fichier → Exporter → IFC → Modifier la configuration → « Base de coordonnées » : Coordonnées partagées. Dans les autres logiciels, choisissez l'option équivalente (point de topographie, coordonnées du site) et gardez la même pour tous les lots."),
  );
  const plus = cree("label", "depot-plus");
  const coche = cree("input");
  coche.type = "checkbox";
  plus.append(coche, cree("span", "", "Raccourcir ce rappel sur cet appareil"));
  const suite = cree("p", "depot-suite", "NexBim signale ensuite les écarts flagrants (maquette très loin ou échelle aberrante) ; les petits décalages restent à vérifier à l'œil.");
  const ok = await demander(
    "Avant de déposer",
    [resume, cree("p", "depot-titre", premiere ? "Cette première maquette fixe le repère du projet :" : "Pour qu'elle se superpose aux autres, vérifiez :"), liste, revit, ...(premiere ? [] : [suite]), plus],
    "J'ai vérifié, déposer",
    true,
  );
  if (ok && coche.checked) {
    try {
      localStorage.setItem(CLE_RAPPEL, "1");
    } catch {
      // Rappel affiché la prochaine fois.
    }
  }
  return ok;
}

/**
 * Contrôle d'une maquette tout juste lue, avant l'envoi : est-elle à la bonne place et à la bonne
 * échelle par rapport aux autres ? Renvoie le problème constaté, ou une chaîne vide.
 */
function controlePlacement(local: string) {
  const m = affichees.get(local);
  if (!m || m.modele.box.isEmpty()) return "";
  const boite = m.modele.box;
  const t = boite.getSize(new THREE.Vector3());
  const plusGrand = Math.max(t.x, t.y, t.z);
  if (plusGrand > 5000) return `Elle mesure ${Math.round(plusGrand / 100) / 10} km de long : les unités du fichier sont peut-être fausses (millimètres lus comme des mètres).`;
  if (plusGrand < 0.5) return `Elle mesure ${Math.round(plusGrand * 100)} cm : les unités du fichier sont peut-être fausses (mètres lus comme des millimètres).`;
  const autres = new THREE.Box3();
  for (const [id, a] of affichees) if (id !== local && !a.exemple && !a.modele.box.isEmpty()) autres.union(a.modele.box);
  if (autres.isEmpty()) return "";
  const ecart = boite.distanceToPoint(autres.clampPoint(boite.getCenter(new THREE.Vector3()), new THREE.Vector3()));
  const repere = Math.max(50, autres.getSize(new THREE.Vector3()).length());
  if (ecart > repere) {
    const d = ecart >= 1000 ? `${Math.round(ecart / 100) / 10} km` : `${Math.round(ecart)} m`;
    return `Elle se trouve à ${d} des autres maquettes : elle n'est sans doute pas exportée dans le même repère que le projet.`;
  }
  return "";
}

/** Où va le dépôt : dans un dossier, ou comme nouvelle version d'une maquette. */
type Cible = { dossier?: string | null; version?: Fichier };

// Dépôt ciblé (dossier ou nouvelle version) : son propre sélecteur de fichier.
const champCible = cree("input");
champCible.type = "file";
champCible.accept = ".ifc";
champCible.hidden = true;
champCible.id = "fichier-cible";
document.body.append(champCible);
let cibleEnAttente: Cible = {};
champCible.addEventListener("change", () => {
  const fichiers = [...(champCible.files ?? [])];
  champCible.value = "";
  if (fichiers.length > 0) void deposer(fichiers, cibleEnAttente);
});
function choisirFichier(cible: Cible) {
  if (!cible.version && !demanderDepot()) return;
  const cadence = cible.version ? cadenceDepassee() : "";
  if (cadence) {
    alerte(cadence, 9000);
    return;
  }
  cibleEnAttente = cible;
  // Plusieurs fichiers d'un coup : réservé au créateur du projet.
  champCible.multiple = !cible.version && createur();
  fermer();
  champCible.click();
}

export async function deposer(fichiers: File[], cible: Cible = {}) {
  if (depotEnCours) {
    alerte("Un envoi est déjà en cours : attendez la fin, puis redéposez le fichier.");
    return;
  }
  const remplacee = cible.version;
  // Les droits ont pu changer depuis l'ouverture : on le sait avant de convertir et d'envoyer.
  await actualiserDroits();
  if (!etat.courant || (!remplacee && !demanderDepot())) return;
  const projet = etat.courant;
  if (remplacee && !peutDeposerDans(remplacee.dossier_id)) {
    alerte("Vous ne pouvez pas déposer de version dans ce dossier. Demandez l'accès au créateur du projet.", 7000);
    return;
  }
  // Nouvelle version : un seul fichier, qui remplace la maquette choisie.
  const ifc = fichiers.filter((f) => /\.ifc$/i.test(f.name)).slice(0, remplacee ? 1 : undefined);
  if (ifc.length === 0) {
    alerte("Ce fichier n'est pas un IFC. Depuis Revit : Fichier → Exporter → IFC.");
    return;
  }
  const refus: string[] = [];
  const retenus: File[] = [];
  const pris = new Set(etat.fichiers.filter((f) => f.id !== remplacee?.id).map((f) => nomLocal(f.nom).toLowerCase()));
  for (const f of ifc) {
    const cle = nomLocal(f.name).toLowerCase();
    const plafond = etat.plafond;
    if (f.size > plafond) refus.push(`« ${f.name} » dépasse ${taille(plafond)} (${taille(f.size)})`);
    else if (f.size === 0) refus.push(`« ${f.name} » est vide`);
    else if (pris.has(cle)) refus.push(`« ${f.name} » existe déjà : pour la mettre à jour, « Projet » → bouton « Version » de cette maquette`);
    else if (!remplacee && etat.fichiers.length + retenus.length >= MAQUETTES_MAX)
      refus.push(`« ${f.name} » : maximum de ${MAQUETTES_MAX} maquettes atteint`);
    else {
      pris.add(cle);
      retenus.push(f);
    }
  }
  if (retenus.length === 0) {
    alerte(refus.join(" · "), 9000);
    return;
  }
  // Personnes invitées : une maquette à la fois, et pas plus de quelques dépôts par heure.
  if (!createur() && retenus.length > 1) {
    alerte(`Déposez une maquette à la fois (${retenus.length} fichiers choisis). Seul le créateur du projet peut en déposer plusieurs d'un coup.`, 8000);
    return;
  }
  const cadence = cadenceDepassee();
  if (cadence) {
    alerte(cadence, 9000);
    return;
  }
  // Sous-traitant : la maquette va dans un de ses dossiers.
  if (!remplacee && !peutDeposerDans(cible.dossier ?? null)) {
    const dossier = await choisirMonDossier(retenus[0].name);
    if (!dossier) return;
    cible = { ...cible, dossier };
  }
  if (!(await rappelDepot(retenus, cible))) return;

  if (chargementOccupe()) {
    alerte("Une maquette est en cours de chargement : attendez la fin, puis redéposez le fichier.");
    return;
  }
  depotEnCours = true;
  let versionAjoutee = false;
  try {
    await terminerComparaison();
    // Une copie affichée mais non enregistrée porterait le même nom : on la retire d'abord.
    for (const f of retenus) if (affichees.has(nomLocal(f.name))) await retirer(nomLocal(f.name));
    // Conversion d'abord : on n'envoie dans le cloud que des fichiers lisibles.
    const lus = new Set(await ajouterIfc(retenus));
    for (const [i, f] of retenus.entries()) {
      const local = nomLocal(f.name);
      if (!lus.has(local)) {
        refus.push(`« ${f.name} » n'a pas pu être lue (IFC illisible ou trop lourd pour ce navigateur)`);
        continue;
      }
      // Maquette lue : avant de l'envoyer, on vérifie qu'elle tombe au bon endroit.
      const souci = remplacee && calageDe(nomLocal(remplacee.nom)) ? "" : controlePlacement(local);
      if (souci) {
        attente(null);
        const envoyer = await demander(
          "Cette maquette semble mal placée",
          [
            cree("p", "modale-texte", `« ${local} » : ${souci}`),
            cree("p", "modale-texte", `Le mieux : annuler, corriger l'export (coordonnées partagées, unités) et la redéposer. Si vous la déposez quand même, ${createur() ? "vous pourrez" : "le créateur du projet pourra"} la recaler avec « Caler… ».`),
          ],
          "Déposer quand même",
        );
        if (!envoyer) {
          refus.push(`« ${f.name} » : dépôt annulé (maquette mal placée)`);
          await retirer(local);
          continue;
        }
      }
      // On envoie l'IFC compressé et sa version convertie, qui s'ouvrira sans conversion.
      const base = `${projet.id}/${crypto.randomUUID()}`;
      const chemin = `${base}.ifc.gz`;
      const cheminFrag = `${base}.frag`;
      attente(`Compression de « ${local} » (${taille(f.size)})…`, i / retenus.length);
      const [gz, frag] = await Promise.all([compresser(f), bufferDe(local)]);
      const avance = (part: number) =>
        attente(
          `Envoi de « ${local} » : ${Math.round(part * 100)} % de ${taille(gz.size + frag.byteLength)} ` +
            `(${taille(f.size)} avant compression)… Ne fermez pas la page.`,
          (i + part) / retenus.length,
        );
      const partIfc = gz.size / (gz.size + frag.byteLength);
      avance(0);
      let erreur: { message?: string; code?: string; statut?: number } | null = await envoyerMaquette(
        chemin,
        gz,
        (p) => avance(p * partIfc),
      );
      if (!erreur) erreur = await envoyerMaquette(cheminFrag, new Blob([frag]), (p) => avance(partIfc + p * (1 - partIfc)));
      if (!erreur) {
        const ligne = await nuage
          .from("maquettes")
          .insert({
            projet_id: projet.id,
            nom: f.name,
            chemin,
            taille: f.size,
            chemin_frag: cheminFrag,
            taille_frag: frag.byteLength,
            ...(remplacee ? { serie: remplacee.serie } : cible.dossier ? { dossier_id: cible.dossier } : {}),
          })
          .select("id")
          .single();
        erreur = ligne.error;
        if (!erreur && ligne.data) {
          await noterVersion(local, ligne.data.id);
          // Ce que je dépose est chargé chez moi.
          versionsChargees.set(local, ligne.data.id);
          await enregistrerChoix({ ...(etat.choix ?? {}), [remplacee?.serie ?? ligne.data.id]: ligne.data.id });
        }
        if (!erreur && remplacee) versionAjoutee = true;
      }
      if (erreur) await nuage.storage.from("maquettes").remove([chemin, cheminFrag]);
      if (erreur) {
        console.error(erreur);
        refus.push(`« ${f.name} » : ${messageErreur(erreur)}`);
        await retirer(local);
      }
    }
  } finally {
    attente(null);
    depotEnCours = false;
  }
  if (remplacee) {
    const ancien = nomLocal(remplacee.nom);
    if (versionAjoutee) {
      // L'ancienne version quitte la vue (si son fichier portait un autre nom).
      if (nomLocal(retenus[0].name) !== ancien) {
        if (affichees.has(ancien)) await retirer(ancien);
        versionsChargees.delete(ancien);
      }
      for (const id of [...affichees.keys()]) if (id.startsWith(`${ancien} · v`)) await retirer(id);
    } else if (!affichees.has(ancien)) {
      // Échec : on remet la maquette en place.
      await ouvrirProjet(projet);
      if (refus.length > 0) alerte(`Version non enregistrée — ${refus.join(" · ")}`, 15000);
      return;
    }
  }
  await chargerDetails();
  majBandeau();
  redessinerCalques();
  if (affichees.size === 0) await chargerExemple();
  if (refus.length > 0) alerte(`Non enregistré dans le projet — ${refus.join(" · ")}`, 15000);
  else if (versionAjoutee && remplacee) {
    const n = etat.versions.get(remplacee.serie)?.length ?? 2;
    alerte(`Version ${n} de « ${nomLocal(retenus[0].name)} » enregistrée. La précédente reste dans « Projet », sous la maquette.`, 7000);
  }
}

// --- Panneau « Projet » -----------------------------------------------------------

function formulaire(indication: string, libelle: string, type: string, envoyer: (v: string) => Promise<string | void>) {
  const f = cree("form", "modale-form");
  const saisie = cree("input");
  saisie.type = type;
  saisie.placeholder = indication;
  saisie.required = true;
  saisie.maxLength = type === "email" ? 254 : 80;
  const ok = cree("button", "btn principal", libelle);
  ok.type = "submit";
  const retour = cree("p", "modale-retour");
  f.append(saisie, ok, retour);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    ok.disabled = true;
    retour.textContent = "…";
    try {
      retour.textContent = (await envoyer(saisie.value.trim())) ?? "";
    } catch (err) {
      console.error(err);
      retour.textContent = "L'opération a échoué. Réessayez.";
    } finally {
      ok.disabled = false;
    }
  });
  return f;
}

/** Invite (ou réinvite) une adresse dans le projet affiché ; renvoie le message d'erreur éventuel. */
async function inviter(email: string, droits?: Droits) {
  if (!etat.courant) return;
  const { data, code } = await appeler<{ etat?: string; mail?: boolean }>("inviter", {
    projet: etat.courant.id,
    email,
    ...(droits ? { acces: { role: droits.role, societe: droits.societe, telecharger: droits.telecharger, deposer: droits.deposer, dossiers: [...droits.dossiers] } } : {}),
  });
  if (code === "EMAIL") return "Adresse e-mail incorrecte.";
  if (code === "SOI_MEME") return "C'est votre propre adresse.";
  if (code === "LIMITE") return "Maximum de 20 personnes par projet atteint.";
  if (code === "TROP_TOT") return "Invitation déjà envoyée il y a moins d'une minute.";
  if (code === "DOSSIERS") return "Les dossiers choisis n'existent plus. Choisissez-en d'autres.";
  if (code === "QUOTA") return "Trop d'invitations envoyées aujourd'hui. Réessayez demain.";
  if (code) return "L'invitation a échoué. Réessayez.";
  if (droits) brouillon = { email: "", droits: nouveauxDroits() };
  await chargerDetails();
  const mail = data?.mail;
  const messages: Record<string, string> = {
    deja: `${email} fait déjà partie du projet. Pour changer ses droits, touchez « Droits » sur sa ligne.`,
    ajoute: mail
      ? `${email} a déjà un compte NexBim : ajouté au projet et prévenu par e-mail.`
      : `${email} a déjà un compte NexBim : ajouté au projet (l'e-mail de notification n'a pas pu partir).`,
    invite: mail
      ? `Invitation envoyée à ${email}. Il entrera dans le projet en créant son compte depuis l'e-mail.`
      : `${email} est invité, mais l'e-mail n'a pas pu partir. Réessayez avec « Renvoyer ».`,
    renvoye: mail ? `Nouvelle invitation envoyée à ${email}.` : `L'e-mail n'a pas pu partir. Réessayez dans une minute.`,
  };
  ouvrirPanneau(messages[data?.etat ?? ""] ?? "Invitation enregistrée.");
}

// Panneau en onglets, façon page de dépôt GitHub : en-tête du projet (sélecteur),
// onglets Maquettes / Personnes / Corbeille / Réglages, listes repliables.
type Onglet = "maquettes" | "personnes" | "corbeille" | "reglages";
const vuePanneau = {
  onglet: "maquettes" as Onglet,
  /** Menu de choix du projet déplié. */
  projetsOuverts: false,
  /** Liste des maquettes repliée (en-tête seul). */
  repliee: false,
  /** Listes affichées en entier au lieu des premières lignes. */
  toutesMaquettes: false,
  /** Groupes de personnes affichés en entier. */
  toutesPersonnes: new Set<string>(),
  filtre: "",
  /** Maquettes dont le détail est déplié. */
  details: new Set<string>(),
  /** Choix en cours de modification dans le gestionnaire (pas encore appliqué). */
  brouillon: null as Record<string, string> | null,
  /** Dossiers repliés. */
  dossiersFermes: new Set<string>(),
  /** Saisie d'un nom de dossier en cours : nouveau (dans « parent ») ou renommage. */
  saisieDossier: null as { parent: string | null; renomme?: string } | null,
};
const PREMIERES_LIGNES = 5;

function ico(d: string, taille = 14) {
  return `<svg viewBox="0 0 24 24" width="${taille}" height="${taille}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
}
const ICO = {
  dossier: ico('<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z"/>', 16),
  maquettes: ico('<path d="M12 3 3.5 7.5 12 12l8.5-4.5L12 3Z"/><path d="m3.5 12 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/>'),
  personnes: ico('<circle cx="9" cy="8" r="3.2"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><circle cx="17" cy="9" r="2.4"/><path d="M15.8 14.6c2.4.2 4.3 1.8 4.9 4.4"/>'),
  corbeille: ico('<path d="M4 7h16"/><path d="M9.5 7V4.5h5V7"/><path d="m6.5 7 .9 12.2a1.5 1.5 0 0 0 1.5 1.4h6.2a1.5 1.5 0 0 0 1.5-1.4L17.5 7"/>'),
  reglages: ico('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  chevron: ico('<path d="m9 6 6 6-6 6"/>', 12),
  bas: ico('<path d="m6 9 6 6 6-6"/>', 12),
  plus: ico('<path d="M12 5v14M5 12h14"/>', 13),
  coche: ico('<path d="m5 12.5 4.5 4.5L19 7.5"/>', 13),
  loupe: ico('<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>', 13),
  telecharger: ico('<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/>', 13),
  dossierPlus: ico('<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z"/><path d="M12 11.5v5M9.5 14h5"/>', 14),
  crayon: ico('<path d="M4 20l4-1L19 8l-3-3L5 16z"/>', 13),
  version: ico('<path d="M12 16V5"/><path d="m7.5 9.5 4.5-4.5 4.5 4.5"/><path d="M5 19.5h14"/>', 13),
};
const avecIcone = (classe: string, svg: string, texte?: string) => {
  const s = cree("span", classe);
  s.innerHTML = svg;
  if (texte !== undefined) s.append(cree("span", "", texte));
  return s;
};
const pluriel = (n: number, mot: string) => `${n} ${mot}${n > 1 ? "s" : ""}`;
const sansAccents = (t: string) => t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const dateCourte = (iso: string) => new Date(iso).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", year: "2-digit" });

/** Réaffiche le panneau à la même hauteur de défilement (dépliage, œil, etc.). */
function redessiner(info = "") {
  const avant = modale.querySelector<HTMLElement>(".modale-corps")?.scrollTop ?? 0;
  ouvrirPanneau(info);
  const corps = modale.querySelector<HTMLElement>(".modale-corps");
  if (corps) corps.scrollTop = avant;
}

/** Ouvre le panneau avec le choix des projets déplié (menu du compte). */
function ouvrirMesProjets() {
  vuePanneau.projetsOuverts = true;
  ouvrirPanneau();
}

function changerDeProjet(p: Projet, message?: string) {
  vuePanneau.projetsOuverts = false;
  vuePanneau.filtre = "";
  vuePanneau.toutesMaquettes = false;
  vuePanneau.toutesPersonnes.clear();
  vuePanneau.details.clear();
  vuePanneau.onglet = "maquettes";
  fermer();
  void ouvrirProjet(p).then(() => message && alerte(message, 4500));
}

function ouvrirPanneau(info = "", onglet?: Onglet, action?: { libelle: string; faire: () => void }) {
  if (onglet) vuePanneau.onglet = onglet;
  const corps = ouvrirFenetre("Projet");
  modale.classList.add("projet");
  const messages: HTMLElement[] = [];
  if (info) {
    const rappel = cree("p", "modale-info", info);
    if (action) {
      rappel.classList.add("avec-action");
      rappel.append(bouton("btn principal", action.libelle, action.faire));
    }
    messages.push(rappel);
  }
  const projet = etat.courant;
  corps.append(enteteProjet(projet), ...messages);
  if (!projet || vuePanneau.projetsOuverts) corps.append(menuProjets());
  if (projet) {
    const avecCorbeille = createur() && etat.corbeille.length > 0;
    if (vuePanneau.onglet === "corbeille" && !avecCorbeille) vuePanneau.onglet = "maquettes";
    corps.append(barreOnglets(avecCorbeille));
    const zone = cree("div", "pj-zone");
    zone.setAttribute("role", "tabpanel");
    if (vuePanneau.onglet === "maquettes") ongletMaquettes(zone, projet);
    else if (vuePanneau.onglet === "personnes") ongletPersonnes(zone, projet);
    else if (vuePanneau.onglet === "corbeille") ongletCorbeille(zone, projet);
    else ongletReglages(zone, projet);
    corps.append(zone);
  } else if (!exempleAffiche()) {
    corps.append(bouton("lien pj-essai", "Voir la maquette d'essai", () => (fermer(), void chargerExemple())));
  }
  modale.classList.toggle("sans-projet", !projet);
  const signature = cree("a", "signature", "NexBim · une application PaceApp");
  signature.href = "https://paceapp.fr";
  signature.target = "_blank";
  signature.rel = "noopener";
  corps.append(signature);
}

// --- En-tête : nom du projet, rôle, chiffres ; un clic déplie le choix des projets ---

function roleDansProjet(p: Projet) {
  if (p.proprietaire === etat.moi.id) return { texte: "Créateur", classe: "createur" };
  const moi = p.id === etat.courant?.id ? etat.personnes.find((x) => x.utilisateur_id === etat.moi.id) : undefined;
  if (moi?.acces) return { texte: moi.acces === "sous_traitant" ? "Sous-traitant" : "Collaborateur", classe: "invite" };
  if (etat.projets.some((x) => x.id === p.id)) return { texte: "Invité", classe: "invite" };
  return { texte: "Admin · lecture", classe: "admin" };
}

function enteteProjet(projet: Projet | null) {
  const tete = cree("div", "pj-tete");
  const ouvert = !projet || vuePanneau.projetsOuverts;
  const sel = bouton(
    "pj-selecteur" + (ouvert ? " ouvert" : ""),
    "",
    () => {
      if (!projet) return;
      vuePanneau.projetsOuverts = !vuePanneau.projetsOuverts;
      redessiner();
    },
    projet ? "Changer de projet" : undefined,
  );
  sel.setAttribute("aria-expanded", String(ouvert));
  sel.append(avecIcone("pj-icone", ICO.dossier), cree("span", "pj-nom", projet ? projet.nom : "Choisir un projet"));
  if (projet) {
    const r = roleDansProjet(projet);
    sel.append(cree("span", `pj-badge ${r.classe}`, r.texte));
  }
  if (projet) sel.append(cree("span", "pj-changer", ouvert ? "Fermer la liste" : "Changer de projet"));
  sel.append(avecIcone("pj-fleche", ICO.bas));
  // Bandeau du projet : sur grand écran, illustration, nom en grand et chiffres clés.
  if (projet) {
    const decor = cree("div", "pj-decor");
    decor.setAttribute("aria-hidden", "true");
    decor.innerHTML = DECOR;
    tete.append(decor, cree("span", "pj-surtitre", "Projet BIM"));
  }
  tete.append(sel);
  if (projet) {
    const volume = etat.fichiers.reduce((s, f) => s + f.taille, 0);
    tete.append(
      cree(
        "div",
        "pj-stats",
        `${pluriel(etat.fichiers.length, "maquette")} · ${taille(volume)} · ${pluriel(etat.personnes.length, "personne")}`,
      ),
      chiffresProjet(volume),
    );
  }
  return tete;
}

/** Chiffres clés du projet, sur grand écran (le téléphone garde la ligne résumée). */
function chiffresProjet(volume: number) {
  const zone = cree("div", "pj-chiffres");
  const carte = (valeur: string, libelle: string, plus?: HTMLElement) => {
    const c = cree("div", "pj-chiffre");
    c.append(cree("strong", "", valeur), cree("span", "", libelle));
    if (plus) c.append(plus);
    zone.append(c);
  };
  const n = etat.fichiers.length;
  const vues = etat.fichiers.filter((f) => affichees.has(nomLocal(f.nom))).length;
  carte(String(n), n > 1 ? "maquettes" : "maquette");
  carte(`${vues} / ${n}`, "dans ma vue");
  carte(taille(volume), "de fichiers IFC");
  const derniere = etat.fichiers.reduce<Fichier | null>((d, f) => (!d || f.cree_le > d.cree_le ? f : d), null);
  if (derniere) carte(dateCourte(derniere.cree_le), "dernier dépôt");
  const equipe = cree("div", "pj-equipe");
  equipe.append(...etat.personnes.slice(0, 5).map(avatar));
  if (etat.personnes.length > 5) equipe.append(cree("span", "pj-avatar reste", `+${etat.personnes.length - 5}`));
  carte(String(etat.personnes.length), etat.personnes.length > 1 ? "personnes" : "personne", equipe);
  return zone;
}

/** Bâtiment filaire en perspective, dans le bandeau du projet. */
const DECOR = (() => {
  const etages = 5;
  const h = 26;
  const plan = (y: number) => `M20 ${y} 130 ${y + 44} 270 ${y - 12} 160 ${y - 56}Z`;
  let d = "";
  for (let i = 0; i <= etages; i++) d += `<path d="${plan(190 - i * h)}" fill="currentColor" fill-opacity="${i === etages ? 0.16 : 0.05}"/>`;
  const haut = etages * h;
  for (const [x, y] of [[20, 190], [56.7, 204.7], [93.3, 219.3], [130, 234], [165, 220], [200, 206], [235, 192], [270, 178]]) d += `<path d="M${x} ${y}V${y - haut}"/>`;
  return `<svg viewBox="0 0 290 250" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linejoin="round">${d}</svg>`;
})();

function menuProjets() {
  const menu = cree("div", "pj-menu");
  const miens = etat.projets.filter((p) => p.proprietaire === etat.moi.id);
  const partages = etat.projets.filter((p) => p.proprietaire !== etat.moi.id);
  const ligneProjet = (p: Projet, detail = "", autre = false, message?: string) => {
    const actif = p.id === etat.courant?.id;
    const l = bouton(
      "pj-projet" + (actif ? " actif" : "") + (autre ? " autre" : ""),
      "",
      () => (actif ? ((vuePanneau.projetsOuverts = false), redessiner()) : changerDeProjet(p, message)),
      actif ? "Projet affiché" : "Ouvrir ce projet",
    );
    l.append(avecIcone("pj-coche", actif ? ICO.coche : ""), cree("span", "pj-projet-nom", p.nom));
    if (detail) l.append(cree("span", "pj-projet-detail", detail));
    return l;
  };
  const titre = cree("div", "pj-menu-titre");
  titre.append(cree("span", "", etat.admin ? `Mes projets · ${miens.length}` : `Mes projets · ${miens.length}/${PROJETS_MAX}`));
  if (etat.admin) {
    titre.append(
      bouton(
        "lien pj-admin-tous",
        etat.autres ? "Masquer les autres comptes" : "Tous les comptes",
        () => void basculerTousProjets(),
        "Projets de tous les comptes (administrateur)",
      ),
    );
  }
  menu.append(titre);
  if (!etat.projets.length) {
    menu.append(cree("p", "modale-aide", `Un projet regroupe jusqu'à ${MAQUETTES_MAX} maquettes IFC et les personnes que vous invitez.`));
  }
  for (const p of miens) menu.append(ligneProjet(p));
  // Administrateur : projet d'un autre compte en cours de consultation.
  const courant = etat.courant;
  if (courant && !etat.projets.some((p) => p.id === courant.id) && !etat.autres?.some((p) => p.id === courant.id)) {
    menu.append(ligneProjet(courant, "admin", true));
  }
  if (partages.length) {
    menu.append(cree("div", "pj-menu-titre", `Partagés avec moi · ${partages.length}`));
    for (const p of partages) menu.append(ligneProjet(p, "lecture"));
  }
  if (etat.admin && etat.autres) {
    menu.append(cree("div", "pj-menu-titre", `Autres comptes · ${etat.autres.length}`));
    if (!etat.autres.length) menu.append(cree("p", "modale-aide", "Aucun autre projet pour l'instant."));
    for (const p of etat.autres) {
      menu.append(
        ligneProjet(p, `${p.titulaire} · ${p.maquettes} maq.`, true, `Projet de ${p.titulaire} ouvert en lecture seule (accès administrateur).`),
      );
    }
  }
  if (etat.admin || miens.length < PROJETS_MAX) {
    const f = formulaire("Nom du nouveau projet", "Créer", "text", async (nom) => {
      const { data, error } = await nuage.from("projets").insert({ nom }).select("id, nom, proprietaire").single();
      if (error || !data) return messageErreur(error);
      etat.projets.push(data as Projet);
      vuePanneau.projetsOuverts = false;
      vuePanneau.onglet = "maquettes";
      fermer();
      await ouvrirProjet(data as Projet);
      ouvrirPanneau("Projet créé. Déposez votre première maquette.");
    });
    f.classList.add("pj-creer");
    menu.append(f);
  } else {
    menu.append(cree("p", "modale-aide", `${PROJETS_MAX} projets au maximum par compte. Supprimez-en un pour en créer un autre.`));
  }
  return menu;
}

// --- Onglets ------------------------------------------------------------------------

function barreOnglets(avecCorbeille: boolean) {
  const nav = cree("div", "pj-onglets");
  nav.setAttribute("role", "tablist");
  const liste: [Onglet, string, string, number | null][] = [
    ["maquettes", "Maquettes", ICO.maquettes, etat.fichiers.length],
    ["personnes", "Personnes", ICO.personnes, etat.personnes.length],
  ];
  if (avecCorbeille) liste.push(["corbeille", "Corbeille", ICO.corbeille, etat.corbeille.length]);
  liste.push(["reglages", "Réglages", ICO.reglages, null]);
  for (const [id, texte, svg, n] of liste) {
    const actif = vuePanneau.onglet === id;
    const b = bouton("pj-onglet" + (actif ? " actif" : ""), "", () => {
      if (actif) return;
      vuePanneau.onglet = id;
      ouvrirPanneau();
      modale.querySelector<HTMLElement>(".pj-onglet.actif")?.focus({ preventScroll: true });
    });
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(actif));
    b.innerHTML = svg;
    b.append(cree("span", "", texte));
    if (n !== null) b.append(cree("span", "pj-compte", String(n)));
    nav.append(b);
  }
  return nav;
}

/** Boîte bordée avec en-tête (titre à gauche, actions à droite) et liste. */
function boite(titre: HTMLElement, actions: HTMLElement[] = []) {
  const b = cree("div", "pj-boite");
  const tete = cree("div", "pj-boite-tete");
  const a = cree("div", "pj-boite-actions");
  a.append(...actions);
  tete.append(titre, a);
  const liste = cree("div", "pj-liste");
  b.append(tete, liste);
  return { b, tete, liste };
}

function boutonToutVoir(total: number, tout: boolean, basculer: () => void) {
  return bouton("pj-tout-voir", tout ? "Réduire" : `Tout voir (${total})`, basculer);
}

// --- Onglet Maquettes ----------------------------------------------------------------

async function telechargerIfc(f: Fichier) {
  attente(`Préparation de « ${f.nom} »…`);
  try {
    const brut = await telechargerFichier(f.chemin);
    const ifc = f.chemin.endsWith(".gz") ? await decompresser(brut) : brut;
    const a = cree("a");
    a.href = URL.createObjectURL(new Blob([ifc], { type: "application/x-step" }));
    a.download = /\.ifc$/i.test(f.nom) ? f.nom : `${f.nom}.ifc`;
    document.body.append(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
  } catch (e) {
    console.error(e);
    alerte("Téléchargement impossible. Réessayez.");
  } finally {
    attente(null);
  }
}

async function mettreALaCorbeille(f: Fichier) {
  const versions = etat.versions.get(f.serie)?.length ?? 1;
  const oui = await confirmer(
    "Supprimer la maquette ?",
    `« ${f.nom} »${versions > 1 ? ` et ses ${versions - 1} version(s) précédente(s)` : ""} quittera le projet, pour vous et pour les personnes invitées. ` +
      `Elle reste dans la corbeille pendant ${CORBEILLE_JOURS} jours : vous pourrez la restaurer d'ici là. ` +
      `Ensuite, elle sera effacée définitivement.`,
    "Mettre à la corbeille",
    true,
  );
  if (!oui) return redessiner();
  const { error } = await nuage.from("maquettes").update({ supprime_le: new Date().toISOString() }).eq("serie", f.serie);
  if (error) {
    alerte(messageErreur(error));
    return redessiner();
  }
  await terminerComparaison();
  const local = nomLocal(f.nom);
  for (const id of [...affichees.keys()]) if (id === local || id.startsWith(`${local} · v`)) await retirer(id);
  versionsChargees.delete(local);
  if (etat.choix && f.serie in etat.choix) {
    const { [f.serie]: _retiree, ...reste } = etat.choix;
    await enregistrerChoix(reste);
  }
  vuePanneau.details.delete(f.id);
  await chargerDetails();
  if (affichees.size === 0) await chargerExemple();
  majBandeau();
  ouvrirPanneau(`« ${f.nom} » est dans la corbeille (${CORBEILLE_JOURS} jours).`);
}

// --- Dossiers et versions ------------------------------------------------------------

/** Prénom de la personne qui a déposé un fichier (« vous » pour soi). */
/** Prénom d'une personne du projet (« vous » pour soi), pour le suivi et l'historique. */
export function prenomDe(id: string | null | undefined) {
  if (!id) return "";
  if (id === etat.moi.id) return "vous";
  const p = etat.personnes.find((x) => x.utilisateur_id === id);
  return p ? p.prenom || p.email.split("@")[0] : "quelqu'un";
}

function deposePar(f: Fichier) {
  if (f.depose_par === etat.moi.id) return "vous";
  const p = etat.personnes.find((x) => x.utilisateur_id === f.depose_par);
  return p ? p.prenom || p.email.split("@")[0] : "une personne qui a quitté le projet";
}

const versionsDe = (f: Fichier) => (etat.versions.get(f.serie) ?? [f]).filter((v) => !v.supprime_le);
const numeroDe = (f: Fichier) => Math.max(1, versionsDe(f).findIndex((v) => v.id === f.id) + 1);
/** Nom, dans la vue, d'une ancienne version ouverte pour être consultée. */
const idVersion = (f: Fichier) => `${nomLocal(f.nom)} · v${numeroDe(f)}`;
const sousDossiers = (parent: string | null) => etat.dossiers.filter((d) => d.parent_id === parent);
const dossierExiste = (id: string | null) => !!id && etat.dossiers.some((d) => d.id === id);

async function enregistrerDossier(nom: string, saisie: { parent: string | null; renomme?: string }) {
  const propre = nom.trim().slice(0, 60);
  if (!propre || !etat.courant) return;
  const { error } = saisie.renomme
    ? await nuage.from("dossiers").update({ nom: propre }).eq("id", saisie.renomme)
    : await nuage.from("dossiers").insert({
        projet_id: etat.courant.id,
        parent_id: saisie.parent,
        nom: propre,
        ordre: sousDossiers(saisie.parent).length,
      });
  if (error) alerte(messageErreur(error));
  if (saisie.parent) vuePanneau.dossiersFermes.delete(saisie.parent);
  await chargerDetails();
}

async function supprimerDossier(d: Dossier) {
  const dedans = new Set([d.id, ...sousDossiers(d.id).map((x) => x.id)]);
  const n = etat.fichiers.filter((f) => f.dossier_id && dedans.has(f.dossier_id)).length;
  const oui = await confirmer(
    "Supprimer le dossier ?",
    `« ${d.nom} »${dedans.size > 1 ? ` et ses ${dedans.size - 1} sous-dossier(s)` : ""} sera supprimé. ` +
      (n ? `Ses ${n} maquette(s) ne sont pas supprimées : elles passent dans « Non classées ».` : "Il ne contient aucune maquette."),
    "Supprimer le dossier",
    true,
  );
  if (oui) {
    const { error } = await nuage.from("dossiers").delete().eq("id", d.id);
    if (error) alerte(messageErreur(error));
    await chargerDetails();
  }
  redessiner();
}

/** Affiche une ancienne version dans la vue (sans la garder sur l'appareil). */
async function ouvrirVersion(f: Fichier): Promise<string | null> {
  const id = idVersion(f);
  if (affichees.has(id)) return id;
  if (chargementOccupe()) {
    alerte("Une maquette est en cours de chargement : attendez la fin.");
    return null;
  }
  attente(`Ouverture de la version ${numeroDe(f)} de « ${nomLocal(f.nom)} »…`);
  try {
    if (f.chemin_frag) {
      await ouvrirTemporaire(id, await (await telechargerFichier(f.chemin_frag)).arrayBuffer());
    } else {
      const brut = await telechargerFichier(f.chemin);
      const ifc = f.chemin.endsWith(".gz") ? await decompresser(brut) : brut;
      await ajouterIfc([new File([ifc], `${id}.ifc`)]);
    }
  } catch (e) {
    console.error(e);
    alerte("Cette version n'a pas pu être ouverte. Réessayez.");
    return null;
  } finally {
    attente(null);
  }
  return affichees.has(id) ? id : null;
}

async function comparerVersion(f: Fichier, actuelle: Fichier) {
  const courante = nomLocal(actuelle.nom);
  if (versionsChargees.get(courante) !== actuelle.id || !affichees.has(courante)) return alerte("Chargez d'abord la version actuelle de cette maquette pour la comparer.", 4500);
  fermer();
  const id = await ouvrirVersion(f);
  if (!id) return;
  attente("Comparaison des deux versions…");
  try {
    await comparer(id, courante, `« ${courante} » : v${numeroDe(f)} → v${numeroDe(actuelle)}`, async () => {
      if (affichees.has(id)) await retirer(id);
    });
  } catch (e) {
    console.error(e);
    alerte("Comparaison impossible sur cette maquette.");
    if (affichees.has(id)) await retirer(id);
  } finally {
    attente(null);
  }
}

/** Choix affiché dans le gestionnaire : celui en cours de modification, sinon l'enregistré. */
const coche = (): Record<string, string> => vuePanneau.brouillon ?? etat.choix ?? {};
function modifier(action: (c: Record<string, string>) => void) {
  vuePanneau.brouillon = { ...coche() };
  action(vuePanneau.brouillon);
}

function ongletMaquettes(zone: HTMLElement, projet: Projet) {
  const n = etat.fichiers.length;
  const peutDeposer = n < MAQUETTES_MAX && peutDeposerQuelquePart();
  const barre = cree("div", "pj-barre");
  if (n > PREMIERES_LIGNES) {
    const recherche = cree("label", "pj-recherche");
    recherche.innerHTML = ICO.loupe;
    const saisie = cree("input");
    saisie.type = "search";
    saisie.placeholder = "Filtrer les maquettes…";
    saisie.value = vuePanneau.filtre;
    saisie.addEventListener("input", () => {
      vuePanneau.filtre = saisie.value;
      remplir();
    });
    recherche.append(saisie);
    barre.append(recherche);
  } else {
    barre.append(cree("span", "pj-barre-texte", createur() ? "Maquettes IFC du projet" : "Maquettes partagées avec vous"));
  }
  if (createur()) {
    const dos = bouton("btn pj-deposer", "", () => {
      vuePanneau.saisieDossier = { parent: null };
      remplir();
    }, "Nouveau dossier principal (ex. « Maquettes EXE »)");
    dos.innerHTML = ICO.dossierPlus;
    dos.append(cree("span", "", "Dossier"));
    barre.append(dos);
  }
  if (peutDeposer) {
    const dep = bouton("btn principal pj-deposer", "", () => (fermer(), btnAjouter.click()), "Déposer une maquette IFC");
    dep.innerHTML = ICO.plus;
    dep.append(cree("span", "", "Déposer"));
    barre.append(dep);
  }
  zone.append(barre);
  const st = maFicheST();
  if (st) zone.append(cree("p", "pj-aide pj-mes-droits", `🔑 ${droitsInconnus ? "Vos droits n'ont pas pu être lus : rechargez la page." : mesDroitsEnClair(st)}`));

  if (n > 0) {
    const entetes = cree("div", "pj-colonnes");
    entetes.setAttribute("aria-hidden", "true");
    for (const [c, t] of [["nom", "Maquette"], ["etat", "Ma vue"], ["version", "Version"], ["poids", "Poids"], ["date", "Déposée le"], ["auteur", "Par"], ["action", ""]]) entetes.append(cree("span", `pj-col ${c}`, t));
    zone.append(entetes);
  }
  const arbre = cree("div", "pj-arbre");
  zone.append(arbre);

  /** Champ de saisie du nom d'un dossier (nouveau ou renommé). */
  function champDossier(valeur: string) {
    const saisie = vuePanneau.saisieDossier!;
    const rang = cree("form", "pj-dossier-saisie");
    const champ = cree("input");
    champ.type = "text";
    champ.maxLength = 60;
    champ.value = valeur;
    champ.placeholder = saisie.parent ? "Nom du sous-dossier (ex. Lot gros œuvre)" : "Nom du dossier (ex. Maquettes EXE)";
    champ.setAttribute("aria-label", saisie.parent ? "Nom du sous-dossier" : "Nom du dossier");
    const fin = async (ok: boolean) => {
      vuePanneau.saisieDossier = null;
      if (ok && champ.value.trim() && champ.value.trim() !== valeur) await enregistrerDossier(champ.value, saisie);
      remplir();
    };
    rang.addEventListener("submit", (e) => {
      e.preventDefault();
      void fin(true);
    });
    champ.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        void fin(false);
      }
    });
    const ok = cree("button", "btn principal", "OK");
    ok.type = "submit";
    rang.append(champ, ok, bouton("btn", "Annuler", () => void fin(false)));
    window.setTimeout(() => {
      champ.focus();
      champ.select();
    }, 0);
    return rang;
  }

  function lignesMaquettes(liste: Fichier[], cible: HTMLElement) {
    const filtre = sansAccents(vuePanneau.filtre.trim());
    const montres = filtre || vuePanneau.toutesMaquettes ? liste : liste.slice(0, PREMIERES_LIGNES);
    for (const f of montres) cible.append(ligneMaquette(f, remplir));
    if (!filtre && liste.length > PREMIERES_LIGNES) {
      cible.append(
        boutonToutVoir(liste.length, vuePanneau.toutesMaquettes, () => {
          vuePanneau.toutesMaquettes = !vuePanneau.toutesMaquettes;
          remplir();
        }),
      );
    }
  }

  /** Un dossier : en-tête (nom, nombre, actions), puis sous-dossiers et maquettes. */
  function blocDossier(d: Dossier | null, titreLibre: string, maquettes: Fichier[], enfants: HTMLElement[], total: number) {
    const cle = d?.id ?? "libre";
    const filtre = !!vuePanneau.filtre.trim();
    const ferme = !filtre && vuePanneau.dossiersFermes.has(cle);
    const bloc = cree("div", "pj-dossier" + (d?.parent_id ? " sous" : "") + (d ? "" : " libre"));
    bloc.dataset.dossier = cle;
    const tete = cree("div", "pj-dossier-tete");
    const repli = bouton("pj-repli", "", () => {
      if (ferme) vuePanneau.dossiersFermes.delete(cle);
      else vuePanneau.dossiersFermes.add(cle);
      remplir();
    }, ferme ? "Déplier" : "Replier");
    repli.setAttribute("aria-expanded", String(!ferme));
    repli.append(avecIcone("pj-chevron" + (ferme ? "" : " ouvert"), ICO.chevron));
    if (d) repli.append(avecIcone("pj-dossier-ico", ICO.dossier));
    repli.append(cree("span", "pj-dossier-nom", d?.nom ?? titreLibre), cree("small", "pj-dossier-nb", String(total)));
    const toutes = d ? etat.fichiers.filter((f) => f.dossier_id === d.id || sousDossiers(d.id).some((x) => x.id === f.dossier_id)) : maquettes;
    if (toutes.length) {
      const nb = toutes.filter((f) => f.serie in coche()).length;
      const tout = cree("input", "pj-coche");
      tout.type = "checkbox";
      tout.checked = nb === toutes.length;
      tout.indeterminate = nb > 0 && nb < toutes.length;
      tout.title = tout.checked ? "Tout décocher dans ce dossier" : "Charger toutes les maquettes de ce dossier";
      tout.setAttribute("aria-label", `Charger tout « ${d?.nom ?? titreLibre} »`);
      tout.addEventListener("change", () => {
        modifier((c) => {
          for (const f of toutes) {
            if (!tout.checked) delete c[f.serie];
            else if (!(f.serie in c)) c[f.serie] = f.id;
          }
        });
        remplir();
      });
      tete.append(tout);
    }
    tete.append(repli);
    const actions = cree("div", "pj-dossier-actions");
    if (d && peutDeposer && peutDeposerDans(d.id)) {
      const plus = bouton("pj-mini accent", "", () => choisirFichier({ dossier: d.id }), `Ajouter une maquette dans « ${d.nom} »`);
      plus.innerHTML = ICO.plus;
      plus.append(cree("span", "", "Maquette"));
      actions.append(plus);
    }
    if (d && createur()) {
      if (!d.parent_id) {
        const sous = bouton("pj-mini", "", () => {
          vuePanneau.dossiersFermes.delete(d.id);
          vuePanneau.saisieDossier = { parent: d.id };
          remplir();
        }, "Ajouter un sous-dossier (un lot)");
        sous.innerHTML = ICO.dossierPlus;
        actions.append(sous);
      }
      const ren = bouton("pj-mini", "", () => {
        vuePanneau.saisieDossier = { parent: d.parent_id, renomme: d.id };
        remplir();
      }, "Renommer le dossier");
      ren.innerHTML = ICO.crayon;
      const sup = bouton("pj-mini danger", "", () => void supprimerDossier(d), "Supprimer le dossier (les maquettes sont gardées)");
      sup.innerHTML = ICO.corbeille;
      actions.append(ren, sup);
    }
    tete.append(actions);
    const saisie = vuePanneau.saisieDossier;
    if (d && saisie?.renomme === d.id) bloc.append(champDossier(d.nom));
    else bloc.append(tete);
    if (!ferme) {
      const corps = cree("div", "pj-dossier-corps");
      if (d && saisie && !saisie.renomme && saisie.parent === d.id) corps.append(champDossier(""));
      corps.append(...enfants);
      lignesMaquettes(maquettes, corps);
      if (!corps.childElementCount) {
        corps.append(cree("p", "pj-aucun", filtre ? "Aucune maquette ne correspond." : d ? "Dossier vide." : "Aucune maquette."));
      }
      bloc.append(corps);
    }
    return bloc;
  }

  let remplir = () => {
    arbre.replaceChildren();
    const filtre = sansAccents(vuePanneau.filtre.trim());
    const garde = (f: Fichier) => !filtre || sansAccents(f.nom).includes(filtre);
    const dans = (id: string | null) => etat.fichiers.filter((f) => (dossierExiste(f.dossier_id) ? f.dossier_id : null) === id && garde(f));
    const saisie = vuePanneau.saisieDossier;
    if (saisie && !saisie.renomme && saisie.parent === null) arbre.append(champDossier(""));
    if (n === 0 && etat.dossiers.length === 0) {
      if (saisie) return;
      const vide = cree("div", "pj-vide");
      vide.innerHTML = ico('<path d="M12 3 3.5 7.5 12 12l8.5-4.5L12 3Z"/><path d="m3.5 12 8.5 4.5 8.5-4.5"/><path d="m3.5 16.5 8.5 4.5 8.5-4.5"/>', 26);
      vide.append(cree("strong", "", "Aucune maquette"), cree("span", "", `Déposez jusqu'à ${MAQUETTES_MAX} fichiers IFC.`));
      arbre.append(vide);
      return;
    }
    for (const racine of sousDossiers(null)) {
      const blocs: HTMLElement[] = [];
      let total = 0;
      for (const lot of sousDossiers(racine.id)) {
        const m = dans(lot.id);
        total += m.length;
        if (filtre && !m.length) continue;
        blocs.push(blocDossier(lot, "", m, [], m.length));
      }
      const directes = dans(racine.id);
      total += directes.length;
      if (filtre && !total) continue;
      arbre.append(blocDossier(racine, "", directes, blocs, total));
    }
    const libres = dans(null);
    if (libres.length || !etat.dossiers.length) {
      const titre = etat.dossiers.length ? "Non classées" : n > 1 ? "Maquettes" : "Maquette";
      arbre.append(blocDossier(null, titre, libres, [], libres.length));
    }
    if (filtre && !arbre.childElementCount) arbre.append(cree("p", "pj-aucun", "Aucune maquette ne correspond."));
  }
  const appliquer = cree("div", "pj-appliquer");
  zone.append(appliquer);
  const majAppliquer = () => {
    const b = vuePanneau.brouillon;
    const change = !!b && JSON.stringify(Object.entries(b).sort()) !== JSON.stringify(Object.entries(etat.choix ?? {}).sort());
    const rien = !Object.keys(coche()).length;
    appliquer.hidden = !etat.fichiers.length || (!change && !!etat.choix && !rien);
    appliquer.replaceChildren();
    if (appliquer.hidden) return;
    const choisies = Object.entries(coche()).map(([serie, id]) => versionChoisie(serie, id)).filter((f): f is Fichier => !!f);
    const poids = choisies.reduce((n, f) => n + (f.taille_frag ?? f.taille), 0);
    appliquer.append(cree("span", "", choisies.length ? `${pluriel(choisies.length, "maquette")} cochée${choisies.length > 1 ? "s" : ""} · ${taille(poids)} à afficher` : "Cochez les maquettes à afficher dans la vue 3D"));
    if (!choisies.length && !change) return;
    if (b && etat.choix && change) {
      appliquer.append(bouton("btn", "Annuler", () => {
        vuePanneau.brouillon = null;
        remplir();
      }));
    }
    const ok = bouton("btn principal", choisies.length ? "Charger dans ma vue" : "Vider ma vue", async () => {
      const c = { ...coche() };
      vuePanneau.brouillon = null;
      fermer();
      await enregistrerChoix(c);
      await appliquerChoix();
    }, "Enregistrer mon choix et mettre la vue à jour");
    ok.disabled = !change && !choisies.length;
    appliquer.append(ok);
  };
  const remplirArbre = remplir;
  const reperes = ".pj-coche, .pj-deplier, .pj-repli, .pj-mini, .pj-version-actions .lien";
  remplir = () => {
    // La liste est reconstruite : on rend le focus au même bouton de la même ligne (clavier).
    const actif = document.activeElement as HTMLElement | null;
    const ligne = actif && arbre.contains(actif) ? actif.closest<HTMLElement>("[data-serie], [data-dossier]") : null;
    const cle = ligne && (ligne.dataset.serie ? `[data-serie="${ligne.dataset.serie}"]` : `[data-dossier="${ligne.dataset.dossier}"]`);
    const rang = ligne ? [...ligne.querySelectorAll(reperes)].indexOf(actif!) : -1;
    remplirArbre();
    majAppliquer();
    if (cle && rang >= 0) arbre.querySelector(cle)?.querySelectorAll<HTMLElement>(reperes)[rang]?.focus({ preventScroll: true });
  };
  remplir();

  const pied = cree("div", "pj-pied");
  const chargees = etat.fichiers.map((f) => affichees.get(nomLocal(f.nom))).filter((m) => !!m);
  if (chargees.length > 1) {
    const toutesVisibles = chargees.every((m) => m!.modele.object.visible);
    pied.append(
      bouton("lien", toutesVisibles ? "Tout masquer" : "Tout afficher", async () => {
        await afficherMaquettes(chargees.map((m) => m!.id), !toutesVisibles);
        redessiner();
      }),
    );
  }
  if (!exempleAffiche()) {
    pied.append(bouton("lien", "Voir la maquette d'essai", () => (fermer(), void chargerExemple())));
  } else if (n > 0) {
    pied.append(bouton("lien", "Revenir à mes maquettes", () => (fermer(), void ouvrirProjet(projet))));
  }
  if (pied.childElementCount) zone.append(pied);
}

/** Lot d'une maquette (nom et couleur) : d'après son nom, sinon d'après son dossier. */
function lotDe(f: Fichier): { lot: string; hex: string } {
  const m = affichees.get(nomLocal(f.nom));
  const lot = m ? { lot: m.lot, hex: m.hex } : detecterLot(f.nom);
  if (!/^autre/i.test(lot.lot)) return lot;
  const dossier = etat.dossiers.find((d) => d.id === f.dossier_id)?.nom;
  // Maquette affichée : la pastille garde la couleur qu'elle a dans la vue 3D.
  return dossier ? { lot: detecterLot(dossier).lot, hex: m?.hex ?? detecterLot(dossier).hex } : lot;
}

function ligneMaquette(f: Fichier, remplir: () => void) {
  const m = affichees.get(nomLocal(f.nom));
  const ouverte = vuePanneau.details.has(f.id);
  const versions = versionsDe(f);
  const rang = cree("div", "pj-ligne pj-maq" + (ouverte ? " ouverte" : ""));
  rang.dataset.serie = f.serie;
  const tete = cree("div", "pj-ligne-tete");
  const deplier = bouton("pj-deplier", "", () => {
    if (ouverte) vuePanneau.details.delete(f.id);
    else vuePanneau.details.add(f.id);
    remplir();
  }, ouverte ? "Replier" : "Versions, détails et actions");
  deplier.setAttribute("aria-expanded", String(ouverte));
  const pastille = cree("span", "pj-pastille");
  pastille.style.setProperty("--lot", lotDe(f).hex);
  pastille.innerHTML = ICO.maquettes;
  const texte = cree("span", "pj-ligne-texte");
  texte.append(
    cree("span", "pj-ligne-nom", nomLocal(f.nom)),
    cree("small", "pj-resume", `v${numeroDe(f)} · ${taille(f.taille)} · ${dateCourte(f.cree_le)} · par ${deposePar(f)}`),
    cree("small", "pj-lot", lotDe(f).lot),
  );
  texte.title = nomLocal(f.nom);
  deplier.append(avecIcone("pj-chevron" + (ouverte ? " ouvert" : ""), ICO.chevron), pastille, texte);
  // Colonnes du tableau, sur grand écran.
  const voulue = coche()[f.serie];
  const enregistree = etat.choix?.[f.serie];
  const etatVue =
    voulue && voulue !== enregistree
      ? ["À charger", " attente"]
      : !voulue && enregistree
        ? ["À retirer", " attente"]
        : !m
          ? ["Non chargée", ""]
          : m.modele.object.visible
            ? ["Affichée", " oui"]
            : ["Masquée", " masquee"];
  const colonne = (classe: string, contenu: string) => cree("span", `pj-col ${classe}`, contenu);
  const cEtat = cree("span", "pj-col etat");
  cEtat.append(cree("span", "pj-etat" + etatVue[1], etatVue[0]));
  deplier.append(cEtat, colonne("version", `v${numeroDe(f)}`), colonne("poids", taille(f.taille)), colonne("date", dateCourte(f.cree_le)), colonne("auteur", deposePar(f)));
  const charger = cree("input", "pj-coche");
  charger.type = "checkbox";
  charger.checked = f.serie in coche();
  charger.title = charger.checked ? "Chargée dans ma vue : décocher pour la retirer" : "Cocher pour charger cette maquette dans ma vue";
  charger.setAttribute("aria-label", `Charger « ${nomLocal(f.nom)} »`);
  charger.addEventListener("change", () => {
    modifier((c) => {
      if (charger.checked) c[f.serie] = f.id;
      else delete c[f.serie];
    });
    remplir();
  });
  const choisie = coche()[f.serie];
  if (choisie && choisie !== f.id) {
    const ancienne = versions.find((x) => x.id === choisie);
    if (ancienne) texte.append(cree("small", "pj-ancienne", `Ancienne version choisie : v${numeroDe(ancienne)} du ${jour(ancienne.cree_le)}`));
  }
  tete.append(charger, deplier);
  const nouvelle = bouton("pj-mini accent", "", () => choisirFichier({ version: f }), "Déposer une nouvelle version : elle remplace celle-ci, qui reste consultable");
  nouvelle.innerHTML = ICO.version;
  nouvelle.append(cree("span", "", "Version"));
  if (peutDeposerDans(f.dossier_id)) tete.append(nouvelle);
  else tete.append(cree("span", "pj-col action"));
  rang.append(tete);
  if (ouverte) {
    const det = cree("div", "pj-details");

    // Versions, de la plus récente à la plus ancienne : date, auteur, actions.
    const liste = cree("div", "pj-versions");
    liste.append(cree("div", "pj-versions-titre", versions.length > 1 ? `${versions.length} versions` : "1 version"));
    for (const v of [...versions].reverse()) {
      const actuelle = v.id === f.id;
      const ligne = cree("div", "pj-version" + (actuelle ? " actuelle" : ""));
      const quoi = cree("span", "pj-version-texte");
      quoi.append(
        cree("strong", "", `v${numeroDe(v)}${actuelle ? " · actuelle" : ""}`),
        cree("small", "", `${jour(v.cree_le)} · par ${deposePar(v)} · ${taille(v.taille)}`),
      );
      const actions = cree("span", "pj-version-actions");
      if (coche()[f.serie] === v.id) actions.append(cree("span", "pj-version-choisie", "✓ choisie"));
      else {
        actions.append(bouton("lien", "Charger", () => {
          modifier((c) => (c[f.serie] = v.id));
          remplir();
        }, actuelle ? "Charger la version actuelle dans ma vue" : "Charger cette ancienne version dans ma vue, à la place de l'actuelle"));
      }
      if (!actuelle) {
        actions.append(bouton("lien", "Comparer", () => void comparerVersion(v, f), "Voir ce qui a été ajouté, supprimé ou modifié depuis cette version"));
        if (createur()) {
          actions.append(bouton("lien", "Restaurer", async () => {
            const oui = await confirmer(
              "Remettre cette version en version actuelle ?",
              `La version ${numeroDe(v)} du ${jour(v.cree_le)} redeviendra celle que tout le monde voit. Les autres versions restent dans la liste.`,
              "Restaurer",
            );
            if (!oui) return redessiner();
            const { error } = await nuage.rpc("restaurer_version", { m: v.id });
            if (error) return alerte(messageErreur(error));
            if (etat.choix && f.serie in etat.choix) await enregistrerChoix({ ...etat.choix, [f.serie]: v.id });
            await terminerComparaison();
            vuePanneau.details.delete(f.id);
            vuePanneau.details.add(v.id);
            if (etat.courant) await ouvrirProjet(etat.courant);
            ouvrirPanneau(`Version ${numeroDe(v)} restaurée.`);
          }, "Créateur du projet : remettre cette version en version actuelle"));
        }
      }
      // Déposée par erreur comme version d'une autre maquette : le créateur la détache, elle
      // devient une maquette à part, rangée dans le dossier choisi.
      let detacher: HTMLElement | null = null;
      if (createur() && versions.length > 1) {
        actions.append(bouton("lien", "Détacher", () => {
          if (!detacher) return;
          const ouvrir = detacher.hidden;
          // Un seul bandeau ouvert à la fois.
          for (const autre of liste.querySelectorAll<HTMLElement>(".pj-detacher")) autre.hidden = true;
          detacher.hidden = !ouvrir;
        }, "Ce fichier n'est pas une version de cette maquette : en faire une maquette à part, dans le dossier de votre choix"));
        detacher = cree("div", "pj-detacher");
        detacher.hidden = true;
        const ou = cree("select", "pj-ranger");
        ou.setAttribute("aria-label", "Dossier de destination");
        const option = (valeur: string, libelle: string) => {
          const o = cree("option", "", libelle);
          o.value = valeur;
          o.selected = (dossierExiste(f.dossier_id) ? f.dossier_id : "") === valeur;
          ou.append(o);
        };
        option("", "Non classée");
        for (const racine of sousDossiers(null)) {
          option(racine.id, racine.nom);
          for (const lot of sousDossiers(racine.id)) option(lot.id, `   ${racine.nom} › ${lot.nom}`);
        }
        // Si c'est la version actuelle, la plus récente des autres reprend ce rôle.
        const reste = [...versions].reverse().find((x) => x.id !== v.id);
        const bandeau = detacher;
        const n = numeroDe(v);
        detacher.append(
          cree("span", "", `Ce fichier n'est pas une version de cette maquette ? Faire de la v${n} une maquette à part, dans :`),
          ou,
          bouton("btn principal", `Détacher la v${n}`, async () => {
            const { error } = await nuage.rpc("detacher_version", { m: v.id, dossier: ou.value || null });
            if (error) return alerte(/SEULE/.test(error.message) ? "C'est la seule version de cette maquette : utilisez « Déplacer dans le dossier »." : messageErreur(error));
            const dossier = ou.selectedOptions[0]?.textContent?.trim() || "Non classée";
            await terminerComparaison();
            vuePanneau.details.delete(f.id);
            vuePanneau.details.add(v.id);
            if (etat.courant) await ouvrirProjet(etat.courant);
            const nom = etat.fichiers.find((x) => x.id === v.id)?.nom ?? v.nom;
            ouvrirPanneau(
              `v${n} détachée : c'est maintenant la maquette « ${nomLocal(nom)} », dans ${dossier}. Cochez-la pour la charger.` +
                (actuelle && reste ? ` La v${numeroDe(reste)} est redevenue la version actuelle.` : ""),
            );
          }),
          bouton("lien", "Annuler", () => (bandeau.hidden = true)),
          cree("small", "pj-detacher-note", `Action définitive : la v${n} quittera cet historique.` + (actuelle && reste ? ` La v${numeroDe(reste)} redeviendra la version actuelle.` : "")),
        );
      }
      const tel = bouton("pj-mini", "", () => void telechargerIfc(v), "Télécharger le fichier IFC de cette version");
      tel.innerHTML = ICO.telecharger;
      if (peutTelecharger() || v.depose_par === etat.moi.id) actions.append(tel);
      ligne.append(quoi, actions);
      liste.append(ligne);
      if (detacher) liste.append(detacher);
    }
    det.append(liste);

    const infos = cree("dl", "pj-infos");
    const info = (k: string, v: string) => infos.append(cree("dt", "", k), cree("dd", "", v));
    info("Fichier", f.nom);
    info("Version rapide", f.taille_frag ? taille(f.taille_frag) : "créée à la prochaine ouverture");
    info("Lot", lotDe(f).lot);
    info("Dans la vue", m ? (m.modele.object.visible ? "affichée" : "masquée") : "non chargée");
    det.append(infos);

    if (createur()) {
      const actions = cree("div", "pj-details-actions");
      if (etat.dossiers.length) {
        const ranger = cree("select", "pj-ranger");
        ranger.title = "Ranger la maquette dans un dossier";
        const option = (valeur: string, libelle: string) => {
          const o = cree("option", "", libelle);
          o.value = valeur;
          o.selected = (dossierExiste(f.dossier_id) ? f.dossier_id : "") === valeur;
          ranger.append(o);
        };
        option("", "Non classée");
        for (const racine of sousDossiers(null)) {
          option(racine.id, racine.nom);
          for (const lot of sousDossiers(racine.id)) option(lot.id, `   ${racine.nom} › ${lot.nom}`);
        }
        ranger.addEventListener("change", async () => {
          const { error } = await nuage.from("maquettes").update({ dossier_id: ranger.value || null }).eq("serie", f.serie);
          if (error) alerte(messageErreur(error));
          await chargerDetails();
          redessiner();
        });
        const etiquette = cree("label", "pj-ranger-etiquette", "Déplacer dans le dossier ");
        etiquette.append(ranger);
        actions.append(etiquette);
        // Le déplacement emporte toutes les versions : on aiguille vers « Détacher » pour un seul fichier.
        if (versions.length > 1)
          det.append(cree("small", "pj-ranger-aide", `Déplace les ${versions.length} versions. Un seul fichier mal rangé ? Utilisez « Détacher » sur sa ligne.`));
      }
      // Maquette mal géoréférencée : on la cale sur une autre, en désignant des points communs.
      const cale = calageDe(nomLocal(f.nom));
      const caler = cree("div", "pj-calage");
      caler.append(
        bouton("lien", cale ? "Refaire le calage…" : "Caler la maquette…", () => {
          if (!m) return alerte("Cochez d'abord cette maquette pour la charger, puis lancez le calage.", 4500);
          fermer();
          demarrerCalage(nomLocal(f.nom));
        }, "Maquette décalée ou mal orientée par rapport aux autres : la replacer en désignant un ou deux points communs"),
      );
      if (cale) {
        caler.append(
          cree("small", "", `Calée : ${texteCalage(cale, nomLocal(f.nom))}.`),
          bouton("lien", "Retirer le calage", async () => {
            await retirerCalage(nomLocal(f.nom));
            redessiner();
          }, "La maquette retrouve la place donnée par son fichier"),
        );
      }
      det.append(caler);
      actions.append(bouton("lien danger", "Supprimer", () => void mettreALaCorbeille(f)));
      det.append(actions);
    }
    rang.append(det);
  }
  return rang;
}

// --- Onglet Personnes ----------------------------------------------------------------

const TEINTES_AVATAR = ["#e8833a", "#4f8ff7", "#3fb68b", "#b07ef0", "#e05d6f", "#d9a43c", "#38a8c9"];
function avatar(p: Personne) {
  const nom = p.prenom || p.email;
  const initiales = (p.prenom ? p.prenom.split(/\s+/).map((x) => x[0]).join("") : p.email[0]).slice(0, 2).toUpperCase();
  let h = 0;
  for (const c of p.email) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const a = cree("span", "pj-avatar", initiales);
  a.style.background = TEINTES_AVATAR[h % TEINTES_AVATAR.length];
  a.title = nom;
  return a;
}

/** Rôle et droits d'une personne, tels que le créateur les règle. */
interface Droits {
  role: "collaborateur" | "sous_traitant";
  societe: string;
  telecharger: boolean;
  deposer: boolean;
  dossiers: Set<string>;
}
const droitsDe = (p: Personne): Droits => ({
  role: p.acces ?? "collaborateur",
  societe: p.societe ?? "",
  telecharger: p.peut_telecharger !== false,
  deposer: p.peut_deposer !== false,
  // Un dossier supprimé depuis ne compte plus.
  dossiers: new Set((p.dossiers ?? []).filter((id) => etat.dossiers.some((d) => d.id === id))),
});

/** « dépose dans PRO-CVC, EXE-CVC · télécharge les IFC » */
function resumeDroits(d: Droits, tous = false) {
  if (d.role === "collaborateur") return "Dépose dans tous les dossiers · télécharge les IFC";
  const noms = [...d.dossiers].map(cheminDossier);
  const montres = tous ? noms : noms.slice(0, 2);
  const reste = noms.length - montres.length;
  const depot = !d.deposer ? "" : noms.length ? `Dépose dans ${montres.join(", ")}${reste > 0 ? ` +${reste}` : ""}` : "Aucun dossier de dépôt choisi";
  return [depot, d.telecharger ? (depot ? "télécharge les IFC" : "Télécharge les IFC") : ""].filter(Boolean).join(" · ") || "Consultation seule";
}

/** La même chose, dite au sous-traitant lui-même. */
function mesDroitsEnClair(p: Personne) {
  const noms = mesDossiers().filter((d) => p.dossiers?.includes(d.id)).map((d) => cheminDossier(d.id));
  if (noms.length) return `Vous pouvez déposer dans : ${noms.join(", ")}${peutTelecharger() ? ", et télécharger les IFC" : ""}.`;
  return peutTelecharger() ? "Vous pouvez consulter les maquettes et télécharger les IFC." : "Vous pouvez consulter les maquettes.";
}

/** Réglage du rôle et des droits : sert à l'invitation et à chaque ligne. */
let numeroEditeur = 0;
function editeurDroits(d: Droits, change: () => void = () => undefined) {
  const bloc = cree("div", "acces");
  const groupe = `acces-role-${++numeroEditeur}`;
  const dessiner = () => {
    bloc.replaceChildren();
    const roles = cree("div", "acces-roles");
    roles.setAttribute("role", "radiogroup");
    roles.setAttribute("aria-label", "Rôle");
    for (const [role, emoji, nom, texte] of [
      ["sous_traitant", "👷", "Sous-traitant", "Voit les maquettes. Vous choisissez s'il télécharge, et où il dépose."],
      ["collaborateur", "🤝", "Collaborateur", "Votre équipe : télécharge tout et dépose dans tous les dossiers."],
    ] as const) {
      const b = cree("label", "acces-role" + (d.role === role ? " actif" : ""));
      const c = cree("input");
      c.type = "radio";
      c.name = groupe;
      c.checked = d.role === role;
      c.addEventListener("change", () => {
        d.role = role;
        dessiner();
        bloc.querySelector<HTMLElement>(".acces-role.actif input")?.focus({ preventScroll: true });
        change();
      });
      const t = cree("span", "acces-role-texte");
      t.append(cree("strong", "", nom), cree("small", "", texte));
      b.append(c, cree("span", "acces-emoji", emoji), t);
      roles.append(b);
    }
    bloc.append(roles);

    const champ = cree("label", "acces-societe");
    const societe = cree("input");
    societe.type = "text";
    societe.maxLength = 80;
    societe.value = d.societe;
    societe.placeholder = "ex. CETI, lot CVC";
    societe.addEventListener("input", () => {
      d.societe = societe.value;
      change();
    });
    // Entrée ne doit pas envoyer l'invitation avant le choix des droits.
    societe.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault();
    });
    champ.append(cree("span", "", "Société ou lot (facultatif)"), societe);
    bloc.append(champ);
    if (d.role !== "sous_traitant") return;

    const interrupteur = (texte: string, valeur: boolean, faire: (v: boolean) => void) => {
      const l = cree("label", "acces-option");
      const c = cree("input", "pj-coche");
      c.type = "checkbox";
      c.checked = valeur;
      c.addEventListener("change", () => {
        faire(c.checked);
        change();
      });
      l.append(c, cree("span", "", texte));
      return l;
    };
    bloc.append(
      interrupteur("Peut télécharger les fichiers IFC", d.telecharger, (v) => (d.telecharger = v)),
      interrupteur("Peut déposer des maquettes et de nouvelles versions", d.deposer, (v) => {
        d.deposer = v;
        dessiner();
      }),
    );
    if (!d.deposer) return;
    const zone = cree("div", "acces-ou");
    zone.append(cree("strong", "", "Dans quels dossiers ?"));
    if (!etat.dossiers.length) {
      zone.append(cree("p", "pj-aide", "Le projet n'a pas encore de dossier. Créez-en un dans « Maquettes », puis revenez ici."));
    } else {
      const liste = cree("div", "acces-dossiers");
      const ajouter = (ou: HTMLElement, id: string, nom: string, sous: boolean) => {
        const parent = etat.dossiers.find((x) => x.id === id)?.parent_id;
        const herite = !!parent && d.dossiers.has(parent);
        const l = cree("label", "acces-dossier" + (sous ? " sous" : ""));
        const c = cree("input", "pj-coche");
        c.type = "checkbox";
        c.checked = herite || d.dossiers.has(id);
        c.disabled = herite;
        c.dataset.dossier = id;
        c.addEventListener("change", () => {
          if (c.checked) d.dossiers.add(id);
          else d.dossiers.delete(id);
          // Le dossier principal couvre ses sous-dossiers.
          if (c.checked) for (const s of sousDossiers(id)) d.dossiers.delete(s.id);
          dessiner();
          bloc.querySelector<HTMLElement>(`[data-dossier="${id}"]`)?.focus({ preventScroll: true });
          change();
        });
        l.append(c, cree("span", "", nom));
        if (herite) l.title = "Déjà compris dans le dossier principal";
        ou.append(l);
      };
      for (const racine of sousDossiers(null)) {
        const bloc1 = cree("div", "acces-groupe");
        ajouter(bloc1, racine.id, racine.nom, false);
        for (const lot of sousDossiers(racine.id)) ajouter(bloc1, lot.id, lot.nom, true);
        liste.append(bloc1);
      }
      zone.append(liste);
    }
    bloc.append(zone);
  };
  dessiner();
  return bloc;
}

/** Sous-traitant qui peut déposer, mais sans dossier choisi : le réglage n'a pas de sens. */
function erreurDroits(d: Droits) {
  if (droitsIncomplets(d)) return "Cochez au moins un dossier de dépôt, ou décochez « Peut déposer ».";
  if (d.dossiers.size > 60) return "60 dossiers au maximum : cochez plutôt les dossiers principaux.";
  return "";
}
const droitsIncomplets = (d: Droits) => d.role === "sous_traitant" && d.deposer && d.dossiers.size === 0;

const nouveauxDroits = (): Droits => ({ role: "sous_traitant", societe: "", telecharger: true, deposer: true, dossiers: new Set() });
/** Saisie d'invitation en cours, gardée si la fenêtre se redessine. */
let brouillon = { email: "", droits: nouveauxDroits() };

function formulaireInvitation() {
  const f = cree("form", "acces-inviter");
  const ligne = cree("div", "modale-form pj-inviter");
  const saisie = cree("input");
  saisie.type = "email";
  saisie.required = true;
  saisie.maxLength = 254;
  saisie.placeholder = "E-mail de la personne à inviter";
  saisie.setAttribute("aria-label", "E-mail de la personne à inviter");
  saisie.value = brouillon.email;
  const envoyer = () => {
    const b = cree("button", "btn principal", "Inviter");
    b.type = "submit";
    return b;
  };
  // Tant que l'e-mail est vide : bouton à côté du champ. Ensuite : sous les droits à choisir.
  const enHaut = envoyer();
  const enBas = envoyer();
  ligne.append(saisie, enHaut);
  const retour = cree("p", "modale-retour");
  retour.setAttribute("role", "status");
  const reglages = cree("div", "acces-reglages");
  const pied = cree("div", "acces-pied");
  pied.append(
    retour,
    bouton("btn", "Annuler", () => {
      brouillon = { email: "", droits: nouveauxDroits() };
      redessiner();
    }),
    enBas,
  );
  reglages.append(editeurDroits(brouillon.droits, () => (retour.textContent = "")), pied);
  const montrer = (oui: boolean) => {
    reglages.hidden = !oui;
    enHaut.hidden = oui;
  };
  montrer(!!brouillon.email);
  saisie.addEventListener("input", () => {
    brouillon.email = saisie.value.trim();
    if (brouillon.email) montrer(true);
  });
  f.append(ligne, reglages);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (enBas.disabled) return;
    if (reglages.hidden) return montrer(true);
    const { email, droits } = brouillon;
    const manque = erreurDroits(droits);
    if (manque) {
      retour.textContent = manque;
      return;
    }
    enBas.disabled = true;
    retour.textContent = "Envoi…";
    let erreur: string | void;
    try {
      erreur = await inviter(email, droits);
    } catch (err) {
      console.error(err);
      erreur = "L'opération a échoué. Réessayez.";
    }
    if (!erreur) return;
    // La fenêtre a pu être redessinée entre-temps : l'erreur ne doit pas se perdre.
    if (!retour.isConnected) return alerte(erreur, 7000);
    retour.textContent = erreur;
    enBas.disabled = false;
  });
  return f;
}

/** Par groupe ; au-delà, « Tout voir ». */
const PREMIERES_PERSONNES = 5;

function ongletPersonnes(zone: HTMLElement, projet: Projet) {
  // Un dossier supprimé pendant la saisie quitte la sélection.
  for (const d of [brouillon.droits, droitsOuverts?.droits]) {
    if (d) for (const id of d.dossiers) if (!etat.dossiers.some((x) => x.id === id)) d.dossiers.delete(id);
  }
  if (createur()) zone.append(formulaireInvitation());
  const groupes: [string, (p: Personne) => boolean][] = [
    ["Créateur", (p) => p.role === "createur"],
    ["Collaborateurs", (p) => p.role !== "createur" && p.acces !== "sous_traitant"],
    ["Sous-traitants", (p) => p.role !== "createur" && p.acces === "sous_traitant"],
  ];
  for (const [nom, garde] of groupes) {
    // Les personnes déjà entrées d'abord, puis les invitations en attente.
    const personnes = etat.personnes.filter(garde).sort((a, c) => Number(a.role === "en_attente") - Number(c.role === "en_attente"));
    if (!personnes.length) continue;
    const titre = cree("span", "pj-boite-titre", nom);
    if (nom !== "Créateur") titre.append(cree("span", "pj-dossier-nb", String(personnes.length)));
    const { b, liste } = boite(titre);
    const tout = vuePanneau.toutesPersonnes.has(nom);
    for (const p of tout ? personnes : personnes.slice(0, PREMIERES_PERSONNES)) liste.append(...lignePersonne(p, projet));
    if (personnes.length > PREMIERES_PERSONNES) {
      liste.append(
        boutonToutVoir(personnes.length, tout, () => {
          if (tout) vuePanneau.toutesPersonnes.delete(nom);
          else vuePanneau.toutesPersonnes.add(nom);
          redessiner();
        }),
      );
    }
    zone.append(b);
  }
}

/** Réglage des droits ouvert : la personne, et la saisie en cours (gardée si la fenêtre se redessine). */
let droitsOuverts: { cle: string; droits: Droits } | null = null;

function lignePersonne(p: Personne, projet: Projet) {
  const cle = p.utilisateur_id ?? p.email;
  const enAttente = p.role === "en_attente";
  const rang = cree("div", "pj-ligne pj-personne");
  const ouvert = droitsOuverts?.cle === cle;
  const droits = droitsDe(p);
  const texte = cree("span", "pj-ligne-texte");
  const nom = cree("span", "pj-ligne-nom", p.prenom || p.email);
  texte.append(nom);
  const sous = [p.prenom ? p.email : "", p.societe].filter(Boolean).join(" · ");
  if (sous) texte.append(cree("small", "", sous));
  const connu = p.acces === "sous_traitant" && p.peut_deposer !== null && p.peut_deposer !== undefined;
  if (connu) texte.append(cree("small", "acces-resume" + (droitsIncomplets(droits) ? " alerte" : ""), resumeDroits(droits)));
  rang.append(avatar(p), texte);
  if (enAttente) rang.append(cree("span", "pj-badge attente", "En attente"));
  if (!createur() || p.role === "createur") return [rang];

  const actions = cree("div", "pj-ligne-actions");
  const regler = bouton("btn acces-regler", "Droits", () => {
    droitsOuverts = ouvert ? null : { cle, droits: droitsDe(p) };
    redessiner();
    modale.querySelector<HTMLElement>(ouvert ? `.acces-regler[data-personne="${CSS.escape(cle)}"]` : ".acces-panneau .acces-role.actif input")?.focus();
  }, "Rôle et droits de cette personne");
  regler.dataset.personne = cle;
  regler.setAttribute("aria-expanded", String(ouvert));
  actions.append(regler);
  rang.append(actions);
  if (!ouvert) return [rang];
  const saisis = droitsOuverts!.droits;

  rang.classList.add("ouverte");
  const panneau = cree("div", "acces-panneau");
  const retour = cree("p", "modale-retour");
  retour.setAttribute("role", "status");
  const enregistrer = bouton("btn principal", "Enregistrer", async () => {
    if (erreurDroits(saisis)) {
      retour.textContent = erreurDroits(saisis);
      return;
    }
    enregistrer.disabled = true;
    const { error } = await nuage.rpc("definir_acces", {
      p: projet.id,
      personne: p.utilisateur_id,
      adresse: p.email,
      nouveau_role: saisis.role,
      nom_societe: saisis.societe,
      telecharger: saisis.telecharger,
      deposer: saisis.deposer,
      dossiers_permis: [...saisis.dossiers],
    });
    if (error) {
      enregistrer.disabled = false;
      retour.textContent = messageErreur(error);
      return;
    }
    droitsOuverts = null;
    await chargerDetails();
    ouvrirPanneau(`Droits de ${p.prenom || p.email} enregistrés.`);
  });
  const gestion = cree("div", "acces-gestion");
  if (enAttente) {
    gestion.append(
      bouton("lien", "Renvoyer", async () => {
        const erreur = await inviter(p.email);
        if (erreur) alerte(erreur);
      }, "Renvoyer l'e-mail d'invitation"),
    );
  }
  gestion.append(
    bouton("lien danger", "Retirer", async () => {
      const qui = p.prenom || p.email;
      const oui = await confirmer(
        enAttente ? "Annuler l'invitation ?" : "Retirer cette personne ?",
        enAttente ? `Le lien envoyé à ${p.email} ne fonctionnera plus.` : `${qui} n'aura plus accès au projet « ${projet.nom} ». Vous pourrez l'inviter à nouveau.`,
        enAttente ? "Annuler l'invitation" : "Retirer",
        true,
      );
      if (!oui) return redessiner();
      const { error } = await (enAttente
        ? nuage.from("invitations").delete().eq("projet_id", projet.id).eq("email", p.email)
        : nuage.from("membres").delete().eq("projet_id", projet.id).eq("utilisateur_id", p.utilisateur_id));
      if (error) {
        alerte(messageErreur(error));
        return redessiner();
      }
      await chargerDetails();
      ouvrirPanneau(enAttente ? `Invitation de ${p.email} annulée.` : `${qui} n'a plus accès au projet.`);
    }, enAttente ? "Annuler l'invitation" : "Retirer l'accès"),
  );
  const pied = cree("div", "acces-pied");
  const fermerDroits = bouton("btn", "Annuler", () => {
    droitsOuverts = null;
    redessiner();
    modale.querySelector<HTMLElement>(`.acces-regler[data-personne="${CSS.escape(cle)}"]`)?.focus();
  });
  pied.append(gestion, retour, fermerDroits, enregistrer);
  panneau.append(editeurDroits(saisis, () => (retour.textContent = "")), pied);
  return [rang, panneau];
}

// --- Onglet Corbeille ----------------------------------------------------------------

function ongletCorbeille(zone: HTMLElement, projet: Projet) {
  zone.append(cree("p", "pj-aide", `Les maquettes supprimées restent ici ${CORBEILLE_JOURS} jours, puis sont effacées.`));
  const { b, liste } = boite(cree("span", "pj-boite-titre", pluriel(etat.corbeille.length, "maquette")));
  for (const f of etat.corbeille) {
    const reste = jours(f.supprime_le!);
    const rang = cree("div", "pj-ligne");
    const texte = cree("span", "pj-ligne-texte");
    texte.append(
      cree("span", "pj-ligne-nom", nomLocal(f.nom)),
      cree("small", "", `${taille(f.taille)} · effacée dans ${pluriel(reste, "jour")}`),
    );
    const actions = cree("div", "pj-ligne-actions");
    actions.append(
      bouton("lien", "Restaurer", async () => {
        const { error } = await nuage.from("maquettes").update({ supprime_le: null }).eq("serie", f.serie);
        if (error) {
          alerte(error.code === "23505" ? "Une maquette du projet porte déjà ce nom : supprimez-la d'abord." : messageErreur(error));
          return;
        }
        await chargerDetails();
        majBandeau();
        await ouvrirProjet(projet);
        ouvrirPanneau(`« ${f.nom} » est de retour dans le projet.`, etat.corbeille.length ? "corbeille" : "maquettes");
      }),
      bouton("lien danger", "Effacer", async () => {
        const oui = await confirmer(
          "Effacer définitivement ?",
          `« ${f.nom} » sera effacée tout de suite, sans retour possible.`,
          "Effacer définitivement",
          true,
        );
        if (oui) {
          // La maquette et toutes ses versions.
          const toutes = etat.versions.get(f.serie) ?? [f];
          await nuage.storage.from("maquettes").remove(toutes.flatMap(cheminsDe));
          const { error } = await nuage.from("maquettes").delete().eq("serie", f.serie);
          if (error) alerte(messageErreur(error));
          await chargerDetails();
        }
        redessiner();
      }),
    );
    rang.append(texte, actions);
    liste.append(rang);
  }
  zone.append(b);
}

// --- Onglet Réglages -----------------------------------------------------------------

function ongletReglages(zone: HTMLElement, projet: Projet) {
  if (createur()) {
    zone.append(cree("div", "pj-section", "Nom du projet"));
    const f = cree("form", "modale-form pj-renommer");
    const saisie = cree("input");
    saisie.value = projet.nom;
    saisie.maxLength = 80;
    saisie.required = true;
    const ok = cree("button", "btn", "Renommer");
    ok.type = "submit";
    const retour = cree("p", "modale-retour");
    f.append(saisie, ok, retour);
    f.addEventListener("submit", async (e) => {
      e.preventDefault();
      const nom = saisie.value.trim();
      if (!nom || nom === projet.nom) return;
      ok.disabled = true;
      const { error } = await nuage.from("projets").update({ nom }).eq("id", projet.id);
      ok.disabled = false;
      if (error) {
        retour.textContent = messageErreur(error);
        return;
      }
      projet.nom = nom;
      const p = etat.projets.find((x) => x.id === projet.id);
      if (p) p.nom = nom;
      majBandeau();
      redessiner("Projet renommé.");
    });
    zone.append(f);
  }

  zone.append(cree("div", "pj-section", "Accès"));
  const acces = cree("dl", "pj-infos pj-infos-large");
  const r = roleDansProjet(projet);
  acces.append(
    cree("dt", "", "Votre rôle"),
    cree("dd", "", r.texte),
    cree("dt", "", "Maquettes"),
    cree("dd", "", etat.admin ? String(etat.fichiers.length) : `${etat.fichiers.length} sur ${MAQUETTES_MAX}`),
    cree("dt", "", "Invités"),
    cree("dd", "", createur() ? `${etat.personnes.length - 1} sur 20 · rôles et droits dans « Personnes »` : maFicheST() ? mesDroitsEnClair(maFicheST()!) : "consultation, téléchargement, dépôt dans tous les dossiers"),
  );
  zone.append(acces);

  const danger = cree("div", "pj-danger");
  danger.append(cree("div", "pj-danger-titre", "Zone sensible"));
  const rang = cree("div", "pj-danger-ligne");
  const texte = cree("div", "pj-danger-texte");
  if (createur()) {
    texte.append(
      cree("strong", "", "Supprimer le projet"),
      cree("span", "", "Maquettes, corbeille et accès des invités effacés tout de suite, sans retour."),
    );
    rang.append(
      texte,
      bouton("btn pj-btn-danger", "Supprimer", async () => {
        const oui = await confirmer(
          "Supprimer le projet ?",
          `Le projet « ${projet.nom} », ses ${etat.fichiers.length + etat.corbeille.length} maquette(s), corbeille comprise, ` +
            `et les accès des personnes invitées seront effacés tout de suite, sans corbeille ni retour possible.`,
          "Supprimer le projet",
          true,
        );
        if (!oui) return redessiner();
        const chemins = [...etat.fichiers, ...etat.corbeille].flatMap(cheminsDe);
        if (chemins.length) await nuage.storage.from("maquettes").remove(chemins);
        const { error } = await nuage.from("projets").delete().eq("id", projet.id);
        if (error) return alerte(messageErreur(error));
        vuePanneau.onglet = "maquettes";
        fermer();
        await chargerProjets();
        await ouvrirProjet(etat.projets[0] ?? null);
      }),
    );
  } else if (!etat.projets.some((p) => p.id === projet.id)) {
    texte.append(cree("strong", "", "Accès administrateur"), cree("span", "", "Vous consultez ce projet en lecture seule."));
    rang.append(texte);
  } else {
    texte.append(cree("strong", "", "Quitter ce projet"), cree("span", "", "Le créateur pourra vous inviter à nouveau."));
    rang.append(
      texte,
      bouton("btn pj-btn-danger", "Quitter", async () => {
        const oui = await confirmer(
          "Quitter le projet ?",
          `Vous ne verrez plus les maquettes de « ${projet.nom} ». Le créateur pourra vous inviter à nouveau.`,
          "Quitter",
        );
        if (!oui) return redessiner();
        await nuage.from("membres").delete().eq("projet_id", projet.id).eq("utilisateur_id", etat.moi.id);
        vuePanneau.onglet = "maquettes";
        fermer();
        await chargerProjets();
        await ouvrirProjet(etat.projets[0] ?? null);
      }),
    );
  }
  danger.append(rang);
  zone.append(danger);
}

btnProjet.addEventListener("click", () => ouvrirPanneau());

/** Administrateur : affiche ou masque les projets de tous les comptes. */
async function basculerTousProjets() {
  if (etat.autres) {
    etat.autres = null;
    return ouvrirPanneau();
  }
  const [{ data: tous, error }, { data: maq }] = await Promise.all([
    nuage.from("projets").select("id, nom, proprietaire, cree_le").order("cree_le", { ascending: false }),
    nuage.from("maquettes").select("projet_id").is("supprime_le", null),
  ]);
  if (error) return alerte(messageErreur(error));
  const autres = ((tous ?? []) as Projet[]).filter(
    (p) => p.proprietaire !== etat.moi.id && !etat.projets.some((x) => x.id === p.id),
  );
  const titulaires = [...new Set(autres.map((p) => p.proprietaire))];
  const { data: profils } = titulaires.length
    ? await nuage.from("profils").select("id, prenom, email").in("id", titulaires)
    : { data: [] };
  const noms = new Map(
    ((profils ?? []) as { id: string; prenom: string; email: string }[]).map((x) => [x.id, x.prenom || x.email]),
  );
  const compte = new Map<string, number>();
  for (const m of (maq ?? []) as { projet_id: string }[]) compte.set(m.projet_id, (compte.get(m.projet_id) ?? 0) + 1);
  etat.autres = autres.map((p) => ({ ...p, titulaire: noms.get(p.proprietaire) ?? "compte inconnu", maquettes: compte.get(p.id) ?? 0 }));
  ouvrirPanneau();
}

// --- Menu du compte (pastille en haut à droite, comme dans PaceApp) ------------------

const SVG = (d: string) =>
  `<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICONES_MENU = {
  decouvrir: SVG('<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2Z"/>'),
  clair: SVG('<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"/>'),
  sombre: SVG('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z"/>'),
  installer: SVG('<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M12 7v7M9 11l3 3 3-3"/>'),
  notifications: SVG('<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15L6 16Z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>'),
  admin: SVG('<path d="M12 3 4.5 6v5.5c0 4.6 3.2 8.3 7.5 9.5 4.3-1.2 7.5-4.9 7.5-9.5V6L12 3Z"/>'),
  projets: SVG('<path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v8.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5Z"/>'),
  versions: SVG('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 4v7h-7"/>'),
  taille: SVG('<circle cx="9" cy="4.5" r="2"/><path d="M9 8v6m0 0-2.5 6M9 14l2.5 6M5.5 10.5h7"/><path d="M18 3v18M16.5 4.5h3M16.5 19.5h3"/>'),
  applis: SVG('<rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/>'),
  sortie: SVG('<path d="M15 4h3.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H15"/><path d="M10 16l-4-4 4-4"/><path d="M6 12h10"/>'),
};

const AUTRES_APPLIS = [
  { nom: "PaceApp", url: "https://paceapp.fr", texte: "Dossiers, notes et courriers" },
  { nom: "CovoitGo", url: "https://covoitgo.paceapp.fr", texte: "Covoiturage du quotidien" },
  { nom: "Bonplein", url: "https://bonplein.paceapp.fr", texte: "Prix des carburants en direct" },
  { nom: "Malino", url: "https://malino.paceapp.fr", texte: "Maths et lecture pour les enfants" },
];

function majCompte() {
  const nom = (etat.moi.prenom || etat.moi.email).trim();
  btnCompte.textContent = (nom[0] ?? "?").toUpperCase();
  btnCompte.title = `Mon compte · ${etat.moi.email}`;
  btnCompte.classList.toggle("admin", etat.admin);
  btnCompte.hidden = false;
}

let menuCompte: HTMLElement | null = null;

function fermerMenuCompte() {
  menuCompte?.remove();
  menuCompte = null;
  btnCompte.setAttribute("aria-expanded", "false");
  window.removeEventListener("pointerdown", dehorsMenuCompte, true);
  window.removeEventListener("keydown", toucheMenuCompte, true);
}
function dehorsMenuCompte(e: PointerEvent) {
  const cible = e.target as Node;
  if (menuCompte?.contains(cible) || btnCompte.contains(cible)) return;
  fermerMenuCompte();
}
function toucheMenuCompte(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.stopImmediatePropagation();
  fermerMenuCompte();
}

function ouvrirMenuCompte() {
  if (menuCompte) return fermerMenuCompte();
  const menu = cree("div", "menu-compte");
  menu.setAttribute("role", "menu");
  const entete = cree("div", "menu-compte-entete");
  entete.append(cree("strong", "", etat.moi.prenom || "Mon compte"), cree("span", "", etat.moi.email));
  menu.append(entete);
  const item = (classe: string, icone: string, texte: string, action: () => void) => {
    const b = bouton("menu-compte-item" + (classe ? ` ${classe}` : ""), "", () => {
      fermerMenuCompte();
      action();
    });
    b.setAttribute("role", "menuitem");
    b.innerHTML = icone;
    b.append(cree("span", "", texte));
    menu.append(b);
  };
  if (etat.admin) item("admin", ICONES_MENU.admin, "Panneau admin", () => void ouvrirAdmin());
  item("", ICONES_MENU.projets, "Mes projets", ouvrirMesProjets);
  item("", ICONES_MENU.decouvrir, "Découvrir NexBim", ouvrirAccueil);
  if (!appliInstallee()) item("", ICONES_MENU.installer, "Installer l'appli", () => void installer());
  item("", ICONES_MENU.notifications, "Notifications", ouvrirNotifications);
  item(
    "",
    themeActuel() === "clair" ? ICONES_MENU.sombre : ICONES_MENU.clair,
    themeActuel() === "clair" ? "Thème sombre" : "Thème clair",
    basculerTheme,
  );
  item("", ICONES_MENU.versions, "Versions et mises à jour", () => ouvrirVersions());
  item(
    "",
    ICONES_MENU.taille,
    etat.moi.taille ? `Ma taille · ${(etat.moi.taille / 100).toFixed(2).replace(".", ",")} m` : "Ma taille (visite)",
    ouvrirTaille,
  );
  item("", ICONES_MENU.applis, "Autres applications PaceApp", ouvrirAutresApplis);
  menu.append(cree("div", "menu-compte-sep"));
  item("danger", ICONES_MENU.sortie, "Se déconnecter", () => {
    void confirmer(
      "Se déconnecter ?",
      "Pour revenir, il faudra saisir à nouveau votre e-mail et votre mot de passe.",
      "Se déconnecter",
    ).then((oui) => (oui ? seDeconnecter() : fermer()));
  });
  document.body.append(menu);
  menuCompte = menu;
  btnCompte.setAttribute("aria-expanded", "true");
  window.addEventListener("pointerdown", dehorsMenuCompte, true);
  window.addEventListener("keydown", toucheMenuCompte, true);
}

/** Notifications sur cet appareil : état, activer / désactiver, essai. */
async function ouvrirNotifications() {
  const corps = ouvrirFenetre("Notifications");
  const e = await etatNotifications();
  corps.append(
    cree(
      "p",
      "modale-aide",
      "Une notification sur cet appareil quand une maquette est déposée dans l'un de vos projets ou quand un invité rejoint votre projet. Jamais de publicité.",
    ),
  );
  if (e === "on") {
    corps.append(
      cree("p", "modale-info", "🔔 Activées sur cet appareil."),
      bouton("btn", "Envoyer une notification d'essai", () => {
        void appeler("notifications", { action: "tester" });
        alerte("Notification d'essai envoyée.");
      }),
      bouton("btn", "Désactiver sur cet appareil", async () => {
        await desactiverNotifications();
        fermer();
      }),
    );
  } else if (e === "nosup") {
    corps.append(
      cree(
        "p",
        "modale-info",
        appareil.ios()
          ? "Sur iPhone et iPad : installez d'abord NexBim sur l'écran d'accueil, ouvrez-le depuis son icône, puis revenez ici."
          : "Ce navigateur ne permet pas les notifications. Essayez Chrome, Edge ou Safari.",
      ),
    );
    if (appareil.ios() && !appliInstallee()) corps.append(bouton("btn principal", "Installer l'appli", () => (fermer(), void installer())));
  } else {
    corps.append(
      bouton("btn principal", e === "refuse" ? "Débloquer les notifications" : "Activer les notifications", async () => {
        fermer();
        await activerNotifications();
      }),
    );
  }
}

/** Taille de la personne : place la vue à hauteur du téléphone dans la visite. */
function ouvrirTaille() {
  const corps = ouvrirFenetre("Ma taille");
  corps.append(
    cree(
      "p",
      "modale-aide",
      "En visite à la première personne, la vue se place à la hauteur du téléphone tenu en main : votre taille moins 30 cm. Sans taille : 1,40 m.",
    ),
  );
  const f = formulaire("Taille en cm, ex. 175", "Enregistrer", "number", async (v) => {
    const cm = Math.round(Number(v));
    if (!(cm >= 100 && cm <= 230)) return "Indiquez une taille entre 100 et 230 cm.";
    const { error } = await nuage.from("profils").update({ taille_cm: cm }).eq("id", etat.moi.id);
    if (error) throw error;
    etat.moi.taille = cm;
    fermer();
    alerte(`Taille enregistrée : la vue de la visite sera à ${hauteurTelephone().toFixed(2).replace(".", ",")} m.`, 4000);
  });
  const champ = f.querySelector("input")!;
  champ.min = "100";
  champ.max = "230";
  champ.inputMode = "numeric";
  if (etat.moi.taille) champ.value = String(etat.moi.taille);
  corps.append(f);
  if (etat.moi.taille) {
    corps.append(
      bouton("lien", "Revenir à 1,40 m (sans taille)", async () => {
        const { error } = await nuage.from("profils").update({ taille_cm: null }).eq("id", etat.moi.id);
        if (error) return alerte("L'enregistrement a échoué. Réessayez.");
        etat.moi.taille = null;
        fermer();
      }),
    );
  }
}

function ouvrirAutresApplis() {
  const corps = ouvrirFenetre("Autres applications PaceApp");
  corps.append(cree("p", "modale-aide", "Les autres applications du groupe PaceApp, avec le même esprit."));
  const liste = cree("div", "projets-liste");
  for (const a of AUTRES_APPLIS) {
    const lien = cree("a", "projet-ligne");
    lien.href = a.url;
    lien.target = "_blank";
    lien.rel = "noopener";
    lien.append(cree("span", "projet-nom", a.nom), cree("span", "projet-role", a.texte));
    liste.append(lien);
  }
  corps.append(liste);
}

btnCompte.addEventListener("click", ouvrirMenuCompte);

// --- Panneau admin ----------------------------------------------------------------

type Compte = {
  id: string;
  email: string;
  prenom: string;
  inscrit_le: string;
  derniere_connexion: string | null;
  confirme: boolean;
  projets: number;
  invitations_recues: number;
  maquettes: number;
  octets: number;
  ia_questions: number;
  ia_actif: boolean;
  ia_demande: string | null;
  en_ligne_le: string | null;
  en_ligne_debut: string | null;
  en_ligne_lieu: string | null;
  en_ligne_detail: string | null;
  appareils: Record<string, string> | null;
  installe_le: string | null;
  push_etat: string | null;
  abonnements: number;
};

const jour = (d: string | null) => (d ? new Date(d).toLocaleDateString("fr-FR") : "—");

/** État de l'assistant IA d'un compte, avec le bouton pour l'ouvrir ou le couper. */
function celluleIA(c: Compte) {
  const td = cree("td", "admin-ia");
  const libelle = c.ia_actif
    ? "Activée"
    : c.ia_demande
      ? `Demande · ${c.ia_questions}/3`
      : `Essai · ${c.ia_questions}/3`;
  const basculer = bouton(c.ia_actif ? "lien danger" : "puce allume", c.ia_actif ? "Couper" : "Activer", async () => {
    basculer.disabled = true;
    const { error } = await nuage.rpc("admin_ia", { p_uid: c.id, p_actif: !c.ia_actif });
    if (error) {
      basculer.disabled = false;
      alerte("Impossible de changer l'accès à l'IA.");
      return;
    }
    await ouvrirAdmin();
  });
  td.append(cree("span", "", libelle), basculer);
  return td;
}

async function ouvrirAdmin() {
  const corps = ouvrirFenetre("Panneau admin", true);
  corps.append(cree("p", "modale-aide", "Chargement…"));
  const { data, error } = await nuage.rpc("admin_comptes_presence");
  if (error) {
    corps.replaceChildren(cree("p", "modale-aide", "Accès refusé."));
    return;
  }
  const comptes = (data ?? []) as Compte[];
  const demandes = comptes.filter((x) => x.ia_demande && !x.ia_actif).length;
  const somme = (c: (x: Compte) => number) => comptes.reduce((s, x) => s + Number(c(x)), 0);
  const enLigne = comptes.filter(estEnLigne);
  const chiffres = cree("div", "admin-chiffres");
  for (const [valeur, nom, classe] of [
    [String(enLigne.length), "en ligne", enLigne.length ? "vert" : ""],
    [String(comptes.length), "inscrits", ""],
    [String(comptes.filter((x) => x.installe_le).length), "appli installée", ""],
    [String(comptes.filter((x) => x.push_etat === "on").length), "notifications", ""],
    [String(somme((x) => x.projets)), "projets", ""],
    [String(somme((x) => x.maquettes)), "maquettes", ""],
    [taille(somme((x) => x.octets)), "stockage", ""],
    [String(demandes), "demandes IA", ""],
  ]) {
    const c = cree("div", "admin-chiffre" + (classe ? ` ${classe}` : ""));
    c.append(cree("strong", "", valeur), cree("span", "", nom));
    chiffres.append(c);
  }

  // Notifications de l'administrateur : être prévenu des arrivées, écrire à tous.
  const notifs = cree("div", "admin-notifs");
  const { data: reglage } = await nuage.from("reglages_app").select("valeur").eq("cle", "alertes_admin").maybeSingle();
  const alertes = { arrivee: false, ...((reglage?.valeur ?? {}) as { arrivee?: boolean }) };
  const caseArrivee = cree("label", "admin-case");
  const coche = cree("input");
  coche.type = "checkbox";
  coche.checked = alertes.arrivee === true;
  coche.addEventListener("change", async () => {
    const { error: e } = await nuage
      .from("reglages_app")
      .upsert({ cle: "alertes_admin", valeur: { ...alertes, arrivee: coche.checked }, maj_le: new Date().toISOString() });
    if (e) {
      coche.checked = !coche.checked;
      return alerte(messageErreur(e));
    }
    alertes.arrivee = coche.checked;
    if (coche.checked && (await etatNotifications()) !== "on") await activerNotifications();
  });
  caseArrivee.append(coche, document.createTextNode("Me notifier quand quelqu'un ouvre NexBim"));
  notifs.append(
    caseArrivee,
    bouton("btn", "Notifier tout le monde", () => ecrireNotification(null, comptes.filter((x) => x.abonnements > 0).length)),
  );

  const table = cree("table", "admin-table");
  const tete = cree("tr");
  for (const t of ["", "Prénom", "E-mail", "Inscrit", "Vu", "Appareils", "Appli", "Notif", "Projets", "Invité", "Maquettes", "Stockage", "IA"])
    tete.append(cree("th", "", t));
  table.append(tete);
  const lignes: HTMLTableRowElement[] = [];
  for (const c of comptes) {
    const tr = cree("tr");
    const point = cree("td", "admin-presence");
    point.append(cree("span", "admin-point" + (estEnLigne(c) ? " en-ligne" : "")));
    point.title = estEnLigne(c)
      ? `En ligne depuis ${depuis(c.en_ligne_debut)}${c.en_ligne_lieu ? ` · ${LIEUX[c.en_ligne_lieu] ?? c.en_ligne_lieu}` : ""}${c.en_ligne_detail ? ` · ${c.en_ligne_detail}` : ""}`
      : c.en_ligne_le
        ? `Vu ${depuis(c.en_ligne_le)}`
        : "Jamais vu depuis le suivi";
    tr.append(point);
    for (const v of [c.prenom || "—", c.email + (c.confirme ? "" : " (non confirmé)"), jour(c.inscrit_le)]) tr.append(cree("td", "", v));
    const vu = cree("td", "", estEnLigne(c) ? "maintenant" : c.en_ligne_le ? depuis(c.en_ligne_le) : jour(c.derniere_connexion));
    if (estEnLigne(c) && c.en_ligne_detail) vu.title = c.en_ligne_detail;
    tr.append(vu, cree("td", "admin-appareils", iconesAppareils(c.appareils)));
    tr.append(cree("td", "", c.installe_le ? "📲" : "—"));
    const notif = cree("td", "admin-notif");
    notif.append(
      cree("span", "", c.push_etat === "on" && c.abonnements ? "🔔" : c.push_etat === "refuse" ? "🔕" : "—"),
    );
    if (c.abonnements > 0)
      notif.append(bouton("lien", "Écrire", () => ecrireNotification(c, 1), `Envoyer une notification à ${c.prenom || c.email}`));
    tr.append(notif);
    for (const v of [String(c.projets), String(c.invitations_recues), String(c.maquettes), Number(c.octets) ? taille(Number(c.octets)) : "—"])
      tr.append(cree("td", "", v));
    tr.append(celluleIA(c));
    tr.classList.toggle("demande-ia", !!c.ia_demande && !c.ia_actif);
    tr.classList.toggle("en-ligne", estEnLigne(c));
    table.append(tr);
    lignes.push(tr);
  }
  // Premières lignes seulement (en ligne et demandes IA en tête), puis « Tout voir ».
  const PREMIERES = 8;
  let tout = false;
  const toutVoir = bouton("btn admin-tout-voir", "", () => {
    tout = !tout;
    majLignes();
  });
  const majLignes = () => {
    lignes.forEach((l, k) => (l.hidden = !tout && k >= PREMIERES));
    toutVoir.textContent = tout ? "Réduire" : `Tout voir (${lignes.length})`;
    toutVoir.hidden = lignes.length <= PREMIERES;
  };
  majLignes();
  const defile = cree("div", "admin-defile");
  defile.append(table);
  corps.replaceChildren(chiffres, notifs, defile, toutVoir, blocReglagesPas(), bouton("btn", "Retour", () => ouvrirPanneau()));
}

const LIEUX: Record<string, string> = { visite: "en visite", maquette: "sur la maquette", projets: "dans ses projets" };
/** En ligne : signalé il y a moins de 2 min 30. */
const estEnLigne = (c: Compte) => !!c.en_ligne_le && Date.now() - new Date(c.en_ligne_le).getTime() < 150_000;
function depuis(d: string | null) {
  if (!d) return "—";
  const min = Math.round((Date.now() - new Date(d).getTime()) / 60_000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `il y a ${h} h`;
  return new Date(d).toLocaleDateString("fr-FR");
}
const NOMS_APPAREILS: Record<string, string> = {
  "ios:tel": "📱 iPhone",
  "ios:tab": "📱 iPad",
  "android:tel": "📱 Android",
  "android:tab": "📱 Tablette Android",
  "mac:ordi": "💻 Mac",
  "windows:ordi": "💻 PC",
  "linux:ordi": "💻 Linux",
  "autre:ordi": "💻 Ordinateur",
};
function iconesAppareils(a: Record<string, string> | null) {
  const cles = Object.keys(a ?? {}).sort((x, y) => new Date(a![y]).getTime() - new Date(a![x]).getTime());
  return cles.length ? cles.map((k) => (NOMS_APPAREILS[k] ?? k).split(" ")[0]).join(" ") : "—";
}

/** Notification écrite par l'administrateur, à une personne ou à tous ceux qui les ont activées. */
function ecrireNotification(c: Compte | null, n: number) {
  const corps = ouvrirFenetre(c ? `Notifier ${c.prenom || c.email}` : "Notifier tout le monde");
  if (!n) {
    corps.append(cree("p", "modale-aide", "Personne n'a encore activé les notifications."));
    return;
  }
  corps.append(cree("p", "modale-aide", c ? "Sur tous ses appareils où les notifications sont activées." : `${n} personne${n > 1 ? "s" : ""} avec les notifications activées.`));
  const f = cree("form", "modale-form admin-notif-form");
  const titre = cree("input");
  titre.placeholder = "ex. Nouvelle version de NexBim";
  titre.maxLength = 80;
  titre.required = true;
  const texte = cree("textarea");
  texte.placeholder = "";
  texte.maxLength = 240;
  texte.rows = 3;
  const ok = cree("button", "btn principal", "Envoyer");
  ok.type = "submit";
  const retour = cree("p", "modale-retour");
  const nomChamp = (libelle: string, champ: HTMLElement) => {
    const bloc = cree("label", "porte-champ");
    bloc.append(cree("span", "", libelle), champ);
    return bloc;
  };
  f.append(nomChamp("Titre", titre), nomChamp("Message (facultatif)", texte), ok, retour);
  f.addEventListener("submit", async (e) => {
    e.preventDefault();
    ok.disabled = true;
    const { data: r, code } = await appeler<{ envoyes: number; echecs: number }>("notifications", {
      action: "envoyer",
      cible: c ? c.id : "tous",
      titre: titre.value,
      texte: texte.value,
    });
    ok.disabled = false;
    if (code) return void (retour.textContent = "Envoi impossible. Réessayez.");
    fermer();
    alerte(r?.envoyes ? `Notification envoyée sur ${r.envoyes} appareil${r.envoyes > 1 ? "s" : ""}.` : "Aucun appareil joignable.", 4000);
  });
  corps.append(f);
  titre.focus();
}
