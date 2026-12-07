// Suivi de l'avancement du chantier. Un élément est « En cours » (bleu) ou « Réalisé »
// (vert) ; il se marque depuis sa fiche (dans l'outil « Suivi » ou pendant la visite à pied),
// ou par lot sur toute la sélection. L'outil « Suivi » permet aussi de masquer les couleurs,
// d'isoler (réalisés, en cours, reste à faire, sélection, période), de lire l'avancement en
// pourcentage, de parcourir l'historique daté et d'exporter un tableau.
// L'avancement est enregistré dans le projet (toutes les personnes le voient et le
// modifient) ; un élément est repéré par son identifiant IFC, stable d'une version à l'autre.
import {
  definirCouche,
  definirIsolement,
  isolementActif,
  nombreSelection,
  retirerCouche,
  selectionCourante,
  selectionIds,
  selectionModifiee,
  STYLES,
  type Ids,
} from "./apparence";
import { selectionChangee } from "./fiche";
import { indexDeTout, SANS_NIVEAU } from "./index-elements";
import { libelleCategorie } from "./libelles";
import { alerte, attente, bouton, cree, el, telechargerCsv } from "./noyau";
import { nuage } from "./nuage/client";
import { nomProjetCourant, prenomDe, projetCharge } from "./nuage/projets";
import { enregistrerOutil, marquerOutil } from "./outils/panneau";
import { interrupteur, note, selecteur, titreSection } from "./outils/ui";
import { changement, maquettes } from "./registre";

type Etat = "en_cours" | "realise";
type Marque = { etat: Etat; le: string; par: string | null };
const LIBELLE: Record<Etat, string> = { en_cours: "En cours", realise: "Réalisé" };
const COUCHES: Record<Etat, string> = { en_cours: "en-cours", realise: "realise" };
const CLE = "nexbim-suivi";

let projet: string | null = null;
/** État de chaque élément marqué : identifiant IFC → état, date, auteur. */
const marques = new Map<string, Marque>();
/** Où se trouve chaque élément marqué dans les maquettes chargées. */
let places = new Map<string, { modele: string; id: number }[]>();
let visite = false;
let panneauOuvert = false;
let couleurs = true;
try {
  couleurs = JSON.parse(localStorage.getItem(CLE) || "{}").couleurs !== false;
} catch {
  // Réglage par défaut.
}
const actif = () => visite || panneauOuvert;
const jour = (d: string) => new Date(d).toLocaleDateString("fr-FR");
const pourcent = (n: number, total: number) => (total ? `${Math.round((n / total) * 100)} %` : "–");

// --- Boutons dans la fiche de l'élément ---------------------------------------------------

let courant: { modele: string; id: number; guid: string } | null = null;
let tour = 0;
const boutonsFiche = cree("span", "fiche-suivi");
boutonsFiche.hidden = true;
el("fiche-entete").insertBefore(boutonsFiche, el("fiche-fermer"));
const btnFiche = {} as Record<Etat, HTMLButtonElement>;
for (const e of ["en_cours", "realise"] as const) {
  btnFiche[e] = bouton("fiche-realise " + e, "", () => {
    if (!courant) return;
    const deja = marques.get(courant.guid)?.etat === e;
    void marquer([courant.guid], deja ? null : e);
  });
  boutonsFiche.append(btnFiche[e]);
}

function majFiche() {
  boutonsFiche.hidden = !actif() || !courant;
  if (!courant) return;
  const m = marques.get(courant.guid);
  for (const e of ["en_cours", "realise"] as const) {
    const oui = m?.etat === e;
    const b = btnFiche[e];
    b.classList.toggle("fait", oui);
    b.innerHTML = `<span class="fiche-realise-case" aria-hidden="true">${oui ? "✓" : ""}</span>${LIBELLE[e]}`;
    b.setAttribute("aria-pressed", String(oui));
    b.title = oui
      ? `${LIBELLE[e]} depuis le ${jour(m!.le)}${m!.par ? ` (${prenomDe(m!.par)})` : ""}. Toucher pour remettre à faire.`
      : `Marquer cet élément « ${LIBELLE[e]} »`;
  }
}

selectionChangee.on((c) => void suivreSelection(c));
async function suivreSelection(c: { modele: string; id: number } | null) {
  const mien = ++tour;
  courant = null;
  majFiche();
  if (!actif() || !c) return;
  const m = maquettes.get(c.modele);
  if (!m) return;
  const [guid] = await m.modele.getGuidsByLocalIds([c.id]).catch(() => [null]);
  if (mien !== tour || !guid) return;
  courant = { ...c, guid };
  majFiche();
}

// --- Marquer (un élément ou un lot) -----------------------------------------------------------

/** Passe des éléments à un état (null : à faire). Montré tout de suite, annulé si l'envoi échoue. */
async function marquer(guids: string[], etat: Etat | null) {
  if (!guids.length) return;
  const avant = new Map(guids.map((g) => [g, marques.get(g)]));
  const le = new Date().toISOString();
  for (const g of guids) {
    if (etat) marques.set(g, { etat, le, par: null });
    else marques.delete(g);
  }
  const rafraichir = async () => {
    majFiche();
    await situer();
    await colorer();
    majPanneau();
  };
  await rafraichir();
  if (!projet) return; // maquette d'essai : rien n'est enregistré
  let erreur: unknown = null;
  for (let i = 0; i < guids.length && !erreur; i += 400) {
    const lot = guids.slice(i, i + 400);
    const { data: moi } = await nuage.auth.getUser();
    const r = etat
      ? await nuage
          .from("avancements")
          .upsert(lot.map((guid) => ({ projet_id: projet, guid, etat, realise_le: le, realise_par: moi.user?.id })), { onConflict: "projet_id,guid" })
      : await nuage.from("avancements").delete().eq("projet_id", projet).in("guid", lot);
    erreur = r.error;
    if (!erreur && etat) for (const g of lot) marques.set(g, { etat, le, par: moi.user?.id ?? null });
  }
  if (!erreur) return majPanneau();
  console.error("Avancement", erreur);
  for (const [g, m] of avant) {
    if (m) marques.set(g, m);
    else marques.delete(g);
  }
  await rafraichir();
  alerte("L'avancement n'a pas pu être enregistré. Vérifiez la connexion et réessayez.", 5000);
}

/** Identifiants IFC des éléments sélectionnés. */
async function guidsSelection() {
  const guids: string[] = [];
  for (const [modele, ids] of selectionIds()) {
    const m = maquettes.get(modele);
    if (!m || !ids.size) continue;
    const g = await m.modele.getGuidsByLocalIds([...ids]).catch(() => [] as (string | null)[]);
    for (const x of g) if (x) guids.push(x);
  }
  return [...new Set(guids)];
}

// --- Couleurs --------------------------------------------------------------------------------

/** Retrouve les éléments marqués dans les maquettes chargées. */
async function situer() {
  const nouvelles = new Map<string, { modele: string; id: number }[]>();
  const guids = [...marques.keys()];
  if (guids.length) {
    for (const m of maquettes.values()) {
      const ids = await m.modele.getLocalIdsByGuids(guids).catch(() => [] as (number | null)[]);
      ids.forEach((id, i) => {
        if (id === null || id === undefined) return;
        if (!nouvelles.has(guids[i])) nouvelles.set(guids[i], []);
        nouvelles.get(guids[i])!.push({ modele: m.id, id });
      });
    }
  }
  places = nouvelles;
}

/** Éléments (dans les maquettes chargées) dont la marque satisfait un critère. */
function idsOu(garde: (m: Marque) => boolean): Ids {
  const ids: Ids = new Map();
  for (const [guid, m] of marques) {
    if (!garde(m)) continue;
    for (const p of places.get(guid) ?? []) {
      if (!ids.has(p.modele)) ids.set(p.modele, new Set());
      ids.get(p.modele)!.add(p.id);
    }
  }
  return ids;
}

async function colorer() {
  for (const e of ["en_cours", "realise"] as const) {
    const ids = actif() && couleurs ? idsOu((m) => m.etat === e) : null;
    if (ids?.size) await definirCouche(COUCHES[e], e === "realise" ? STYLES.realise : STYLES.enCours, ids);
    else await retirerCouche(COUCHES[e]);
  }
}

/** Visite à la première personne : boutons dans la fiche et couleurs du suivi. */
export function activerAvancement(oui: boolean) {
  if (visite === oui) return;
  visite = oui;
  void rafraichirTout();
}

async function rafraichirTout() {
  if (!actif()) courant = null;
  else void suivreSelection(selectionCourante());
  majFiche();
  if (actif()) await situer();
  await colorer();
  majPanneau();
}
// Maquettes chargées ou retirées : les éléments marqués sont retrouvés.
let minuterie = 0;
changement.on(() => {
  window.clearTimeout(minuterie);
  minuterie = window.setTimeout(() => actif() && void rafraichirTout(), 400);
});

// --- Outil « Suivi » ---------------------------------------------------------------------------

type Vue = "tout" | "realise" | "en_cours" | "reste" | "selection" | "periode";
let vue: Vue = "tout";
let periode = "semaine";
let majPanneau: () => void = () => {};
let toutHistorique = false;

function debutPeriode() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (periode === "semaine") d.setDate(d.getDate() - 6);
  else if (periode === "mois") d.setDate(1);
  return d.getTime();
}

/** Tous les éléments dessinés des maquettes visibles. */
async function tousLesElements(): Promise<Ids> {
  const ids: Ids = new Map();
  for (const m of maquettes.values()) {
    if (!m.modele.object.visible) continue;
    ids.set(m.id, new Set(await m.modele.getItemsIdsWithGeometry()));
  }
  return ids;
}

async function isoler(v: Vue) {
  vue = v;
  let ids: Ids | null = null;
  if (v === "realise" || v === "en_cours") ids = idsOu((m) => m.etat === v);
  else if (v === "periode") {
    const depuis = debutPeriode();
    ids = idsOu((m) => m.etat === "realise" && new Date(m.le).getTime() >= depuis);
  } else if (v === "selection") ids = new Map([...selectionIds()].map(([k, s]) => [k, new Set(s)]));
  else if (v === "reste") {
    ids = await tousLesElements();
    for (const [modele, faits] of idsOu(() => true)) for (const id of faits) ids.get(modele)?.delete(id);
  }
  if (ids && ![...ids.values()].some((s) => s.size)) {
    alerte(v === "selection" ? "Sélectionnez d'abord des éléments (outil Sélection)." : "Aucun élément à isoler pour ce choix.", 3500);
    vue = "tout";
    ids = null;
  }
  if (ids || isolementActif()) await definirIsolement(ids);
  majPanneau();
}

async function exporter() {
  attente("Préparation du tableau…");
  try {
    const index = await indexDeTout([...maquettes.values()]);
    const lignes: (string | number)[][] = [["Maquette", "Niveau", "Type", "Nom", "État", "Date", "Par", "Identifiant IFC"]];
    for (const { m, idx } of index) {
      for (const e of idx.elements.values()) {
        const marque = marques.get(e.guid);
        lignes.push([m.id, e.niveau || SANS_NIVEAU, libelleCategorie(e.cat), e.nom, marque ? LIBELLE[marque.etat] : "À faire", marque ? jour(marque.le) : "", marque ? prenomDe(marque.par).replace("vous", "moi") : "", e.guid]);
      }
    }
    telechargerCsv(`${nomProjetCourant() || "NexBim"}_avancement_${new Date().toISOString().slice(0, 10)}.csv`, lignes);
  } catch (e) {
    console.error(e);
    alerte("L'export n'a pas pu être préparé.");
  } finally {
    attente(null);
  }
}

enregistrerOutil("suivi", "Suivi", "Suivi de l'avancement", (section) => {
  const resume = cree("div", "suivi-resume");
  const lot = cree("div", "suivi-lot");
  const zoneIsoler = cree("div", "suivi-isoler");
  const detail = cree("div", "suivi-detail");
  const historique = cree("div", "suivi-historique");
  const couleur = interrupteur("Colorer les éléments (vert : réalisé, bleu : en cours)", couleurs, (v) => {
    couleurs = v;
    try {
      localStorage.setItem(CLE, JSON.stringify({ couleurs }));
    } catch {
      // Gardé pour la session.
    }
    void colorer();
  });
  let detailOuvert = false;
  let totaux: { total: number } | null = null;

  const barre = (libelle: string, fait: number, cours: number, total: number, action?: () => void) => {
    const r = cree(action ? "button" : "div", "suivi-barre");
    if (action) {
      (r as HTMLButtonElement).type = "button";
      r.addEventListener("click", action);
      r.title = "Isoler ces éléments";
    }
    const jauge = cree("span", "suivi-jauge");
    const v = cree("i", "fait");
    v.style.width = `${total ? (fait / total) * 100 : 0}%`;
    const o = cree("i", "cours");
    o.style.width = `${total ? (cours / total) * 100 : 0}%`;
    jauge.append(v, o);
    r.append(cree("span", "suivi-barre-nom", libelle), jauge, cree("span", "suivi-barre-nb", `${pourcent(fait, total)} · ${fait}/${total}`));
    return r;
  };

  async function dessinerDetail() {
    detail.replaceChildren();
    if (!detailOuvert) {
      detail.append(bouton("lien", "Détail par maquette, par niveau et par type ›", () => {
        detailOuvert = true;
        void dessinerDetail();
      }, "Lit les éléments des maquettes (quelques secondes la première fois)"));
      return;
    }
    detail.append(note("Lecture des maquettes…"));
    const index = await indexDeTout([...maquettes.values()].filter((m) => m.modele.object.visible));
    detail.replaceChildren();
    const groupes: [string, (e: { niveau: string; cat: string }, m: string) => string][] = [
      ["Par maquette", (_e, m) => m],
      ["Par niveau", (e) => e.niveau || SANS_NIVEAU],
      ["Par type", (e) => (e.cat ? libelleCategorie(e.cat) : "Autre")],
    ];
    for (const [titre, cle] of groupes) {
      const compte = new Map<string, { fait: number; cours: number; total: number; ids: Ids }>();
      for (const { m, idx } of index) {
        const dessines = new Set(await m.modele.getItemsIdsWithGeometry());
        for (const e of idx.elements.values()) {
          if (!dessines.has(e.id)) continue;
          const k = cle(e, m.id);
          if (!compte.has(k)) compte.set(k, { fait: 0, cours: 0, total: 0, ids: new Map() });
          const c = compte.get(k)!;
          c.total += 1;
          const etat = marques.get(e.guid)?.etat;
          if (etat === "realise") c.fait += 1;
          else if (etat === "en_cours") c.cours += 1;
          if (!c.ids.has(m.id)) c.ids.set(m.id, new Set());
          c.ids.get(m.id)!.add(e.id);
        }
      }
      detail.append(titreSection(titre));
      const tries = [...compte].sort((a, b) => b[1].fait / b[1].total - a[1].fait / a[1].total || a[0].localeCompare(b[0], "fr", { numeric: true }));
      const montrer = (tout: boolean) => {
        const bloc = cree("div", "suivi-groupe");
        for (const [nom, c] of tout ? tries : tries.slice(0, 5)) {
          bloc.append(barre(nom, c.fait, c.cours, c.total, () => {
            vue = "tout";
            void definirIsolement(c.ids).then(majPanneau);
          }));
        }
        if (!tout && tries.length > 5) bloc.append(bouton("lien", `Tout voir (${tries.length})`, () => bloc.replaceWith(montrer(true))));
        return bloc;
      };
      detail.append(montrer(false));
    }
  }

  function dessinerHistorique() {
    historique.replaceChildren(titreSection("Historique"));
    // Un groupe par jour, par personne et par état : « 07/12 · Yacine · 12 réalisés ».
    const groupes = new Map<string, { jour: string; par: string | null; etat: Etat; guids: string[]; t: number }>();
    for (const [guid, m] of marques) {
      const k = `${m.le.slice(0, 10)}|${m.par ?? ""}|${m.etat}`;
      if (!groupes.has(k)) groupes.set(k, { jour: jour(m.le), par: m.par, etat: m.etat, guids: [], t: new Date(m.le).getTime() });
      groupes.get(k)!.guids.push(guid);
    }
    const tries = [...groupes.values()].sort((a, b) => b.t - a.t);
    if (!tries.length) return void historique.append(note("Rien n'est encore marqué."));
    for (const g of toutHistorique ? tries : tries.slice(0, 5)) {
      const n = g.guids.length;
      const ligne = bouton("suivi-ligne", "", () => {
        const choisis = new Set(g.guids);
        const ids: Ids = new Map();
        for (const guid of choisis) for (const p of places.get(guid) ?? []) (ids.get(p.modele) ?? ids.set(p.modele, new Set()).get(p.modele)!).add(p.id);
        if (!ids.size) return alerte("Ces éléments ne sont pas dans les maquettes chargées.", 3500);
        vue = "tout";
        void definirIsolement(ids).then(majPanneau);
      }, "Isoler ces éléments");
      ligne.append(
        cree("span", "suivi-pastille " + g.etat),
        cree("span", "", `${g.jour} · ${prenomDe(g.par) || "–"}`),
        cree("strong", "", `${n} ${g.etat === "realise" ? "réalisé" : "en cours"}${n > 1 && g.etat === "realise" ? "s" : ""}`),
      );
      historique.append(ligne);
    }
    if (tries.length > 5) {
      historique.append(bouton("lien", toutHistorique ? "Réduire" : `Tout voir (${tries.length})`, () => {
        toutHistorique = !toutHistorique;
        dessinerHistorique();
      }));
    }
  }

  async function dessiner() {
    if (!panneauOuvert) return;
    // Résumé : sur les éléments dessinés des maquettes visibles.
    const tous = await tousLesElements();
    const total = [...tous.values()].reduce((n, s) => n + s.size, 0);
    const compter = (e: Etat) => [...idsOu((m) => m.etat === e)].reduce((n, [modele, s]) => n + [...s].filter((id) => tous.get(modele)?.has(id)).length, 0);
    const faits = compter("realise");
    const cours = compter("en_cours");
    totaux = { total };
    resume.replaceChildren(barre("Avancement", faits, cours, total), note(`${faits} réalisé${faits > 1 ? "s" : ""} · ${cours} en cours · ${Math.max(0, total - faits - cours)} à faire`));
    marquerOutil("suivi", faits + cours > 0 ? pourcent(faits, total) : false);

    // Sélection : marquage par lot.
    const n = nombreSelection();
    lot.replaceChildren(titreSection(n ? `Sélection · ${n} élément${n > 1 ? "s" : ""}` : "Marquer"));
    if (!n) lot.append(note("Touchez un élément puis « En cours » ou « Réalisé » dans sa fiche. Pour plusieurs à la fois : sélectionnez-les (outil Sélection, Filtres ou Recherche), puis marquez-les ici."));
    else {
      const rang = cree("div", "puces");
      const lotBouton = (texte: string, etat: Etat | null, classe: string) =>
        bouton("puce " + classe, texte, async () => marquer(await guidsSelection(), etat), `Passer toute la sélection à « ${texte} »`);
      rang.append(lotBouton("En cours", "en_cours", "suivi-cours"), lotBouton("Réalisé", "realise", "suivi-fait"), lotBouton("À faire", null, ""));
      lot.append(rang);
    }

    // Isoler.
    zoneIsoler.replaceChildren(titreSection("Isoler"));
    const rang = cree("div", "puces");
    const choix: [Vue, string][] = [["tout", "Tout"], ["realise", "Réalisés"], ["en_cours", "En cours"], ["reste", "Reste à faire"], ["selection", "Ma sélection"], ["periode", "Réalisés depuis…"]];
    const courante = isolementActif() ? vue : "tout";
    for (const [v, texte] of choix) rang.append(bouton("puce" + (courante === v && (v !== "tout" || !isolementActif()) ? " allume" : ""), texte, () => void isoler(v)));
    zoneIsoler.append(rang);
    if (courante === "periode") {
      zoneIsoler.append(selecteur([{ valeur: "jour", libelle: "Aujourd'hui" }, { valeur: "semaine", libelle: "7 derniers jours" }, { valeur: "mois", libelle: "Ce mois-ci" }], periode, (v) => {
        periode = v;
        void isoler("periode");
      }));
    }
    if (isolementActif() && vue === "tout") zoneIsoler.append(note("Un groupe d'éléments est isolé : « Tout » pour tout réafficher."));
    dessinerHistorique();
    void totaux;
  }
  majPanneau = () => void dessiner();
  selectionModifiee.on(() => panneauOuvert && void dessiner());

  const pied = cree("div", "suivi-pied");
  pied.append(bouton("btn", "Exporter le tableau (CSV)", () => void exporter(), "Tous les éléments avec leur état, la date et l'auteur : s'ouvre dans Excel"));
  section.append(resume, couleur.racine, lot, zoneIsoler, detail, historique, pied);
  return {
    ouvrir: () => {
      panneauOuvert = true;
      void rafraichirTout().then(() => dessinerDetail());
    },
    fermer: () => {
      panneauOuvert = false;
      detailOuvert = false;
      void rafraichirTout();
    },
  };
});

// --- Chargement avec le projet ----------------------------------------------------------

projetCharge.on((id) => void charger(id));
async function charger(id: string | null) {
  projet = id;
  marques.clear();
  places = new Map();
  courant = null;
  if (id) {
    // Lu par paquets de 1000 (limite d'une réponse).
    for (let debut = 0; ; debut += 1000) {
      const { data, error } = await nuage
        .from("avancements")
        .select("guid, etat, realise_le, realise_par")
        .eq("projet_id", id)
        .range(debut, debut + 999);
      if (error || projet !== id) {
        if (error) console.error("Avancement", error);
        break;
      }
      for (const r of data ?? []) marques.set(r.guid as string, { etat: r.etat as Etat, le: r.realise_le as string, par: r.realise_par as string | null });
      if (!data || data.length < 1000) break;
    }
  }
  await rafraichirTout();
}

// Le bouton « Suivi » se range avant « Remarques » dans la barre d'outils.
window.setTimeout(() => {
  const b = document.querySelector<HTMLElement>('.outil-btn[data-outil="suivi"]');
  const avant = document.querySelector<HTMLElement>('.outil-btn[data-outil="remarques"]');
  if (b && avant) avant.before(b);
}, 0);
