// Outil « Clashs » : lancer la détection, parcourir les conflits, rapport.
import * as THREE from "three";
import { alerte, attente, bouton, boutonIcone, cadrer, cree, demanderConfirmation, nombre, rafraichir, telechargerCsv, versIfc } from "../noyau";
import { appliquerSuivis, enregistrerSuivi, suivisCharges } from "../clashs-suivi";
import { monPrenom, nomProjetCourant } from "../nuage/projets";
import { changement, maquettes } from "../registre";
import { definirCouche, idsDe, retirerCouche, STYLES } from "../apparence";
import { fermerFiche } from "../fiche";
import { libelleCategorie } from "../libelles";
import { demandeRemarque } from "../evenements";
import { detecterClashs, type Clash, type Statut } from "../clashs-moteur";
import { enregistrerOutil, marquerOutil } from "./panneau";
import { interrupteur, note, puces, selecteur, titreSection } from "./ui";

export const STATUTS: Record<Statut, string> = {
  nouveau: "Nouveau",
  "a-traiter": "À traiter",
  accepte: "Accepté",
  resolu: "Résolu",
};

/** Derniers résultats, lus aussi par l'assistant. */
export let derniersClashs: Clash[] = [];
let courant: Clash | null = null;

async function quitterVue() {
  courant = null;
  await retirerCouche("clash-a");
  await retirerCouche("clash-b");
}

async function voir(c: Clash) {
  courant = c;
  await fermerFiche();
  c.a.m.modele.object.visible = true;
  c.b.m.modele.object.visible = true;
  await definirCouche("clash-a", STYLES.clashA, idsDe(c.a.m.id, c.a.e.id), true);
  await definirCouche("clash-b", STYLES.clashB, idsDe(c.b.m.id, c.b.e.id), true);
  await rafraichir();
  await cadrer(c.boite.clone().expandByScalar(1.5), 1.3);
  changement.emit();
}

export const nomElement = (e: { nom: string; cat: string }) => e.nom || libelleCategorie(e.cat);

export { detecterClashs };

enregistrerOutil("clashs", "Clashs", "Détection des clashs", (section) => {
  let idA = "";
  let idB = "";
  let tolerance = 1;
  let exclure = true;

  const choixA = cree("div", "champ-groupe");
  const choixB = cree("div", "champ-groupe");
  const rangeeChoix = cree("div", "rangee choix-maquettes");
  rangeeChoix.append(choixA, cree("span", "contre", "contre"), choixB);

  const tol = cree("input", "champ nombre");
  tol.type = "number";
  tol.min = "0";
  tol.max = "50";
  tol.step = "0.5";
  tol.value = String(tolerance);
  tol.addEventListener("change", () => (tolerance = Math.max(0, Number(tol.value) || 0)));
  const ligneTol = cree("label", "rangee petit");
  ligneTol.append(cree("span", "", "Ignorer les contacts de moins de"), tol, cree("span", "", "cm"));
  const exc = interrupteur("Ignorer locaux, réservations et terrain", exclure, (v) => (exclure = v));
  const lancer = bouton("btn principal large", "Lancer la détection", () => void detecter());
  const bilan = note("Choisissez deux maquettes, par exemple la CVC contre la structure.");

  const detail = cree("div", "detail-clash");
  detail.hidden = true;
  const entete = cree("div", "rangee-titre");
  const listeTitre = titreSection("");
  entete.append(listeTitre);
  entete.hidden = true;

  // --- Filtres, tri et cases à cocher : ce qui part dans le rapport PDF, le BCF et l'Excel ---
  const etages = new Set<string>();
  let categorie = "";
  let penMin = 0;
  let avecRemarque = false;
  let tri: "etage" | "penetration" | "categorie" = "etage";
  const coches = new Set<string>();
  const paire = (c: Clash) => `${libelleCategorie(c.a.e.cat)} × ${libelleCategorie(c.b.e.cat)}`;

  const zoneEtages = cree("div", "puces clash-etages");
  const choixCategorie = cree("div", "champ-groupe");
  const pen = cree("input", "champ nombre");
  pen.type = "number";
  pen.min = "0";
  pen.step = "1";
  pen.value = "0";
  pen.addEventListener("change", () => {
    penMin = Math.max(0, Number(pen.value) || 0);
    dessinerListe();
  });
  const lignePen = cree("label", "rangee petit");
  lignePen.append(cree("span", "", "Pénétration d'au moins"), pen, cree("span", "", "cm"));
  const rem = interrupteur("Avec remarque seulement", false, (v) => {
    avecRemarque = v;
    dessinerListe();
  });
  const choixTri = selecteur(
    [
      { valeur: "etage", libelle: "Trier par étage" },
      { valeur: "penetration", libelle: "Trier par pénétration (les plus forts d'abord)" },
      { valeur: "categorie", libelle: "Trier par catégorie" },
    ],
    tri,
    (v) => {
      tri = v as typeof tri;
      dessinerListe();
    },
  );
  const plus = cree("details", "clash-plus");
  const plusTitre = cree("summary", "petit", "Catégorie, pénétration, remarque, tri");
  const plusCorps = cree("div", "clash-plus-corps");
  plusCorps.append(choixCategorie, lignePen, rem.racine, choixTri);
  plus.append(plusTitre, plusCorps);

  const toutCocher = cree("input");
  toutCocher.type = "checkbox";
  const toutTexte = cree("span", "", "");
  const toutLabel = cree("label", "clash-tout petit");
  toutLabel.append(toutCocher, toutTexte);
  toutCocher.addEventListener("change", () => {
    for (const c of visibles()) {
      if (toutCocher.checked) coches.add(c.cle);
      else coches.delete(c.cle);
    }
    dessinerListe();
  });
  const decocher = bouton("lien", "Tout décocher", () => {
    coches.clear();
    dessinerListe();
  });
  const barreCoches = cree("div", "rangee clash-coches");
  barreCoches.append(toutLabel, decocher);
  const bPdf = bouton("puce allume", "Rapport PDF", () => void exporter("pdf"), "Rapport PDF : synthèse par étage, liste et fiches avec image");
  const bBcf = bouton("puce", "BCF (Revit…)", () => void exporter("bcf"), "Fichier BCF : les clashs et leurs remarques s'ouvrent dans Revit, Navisworks, BIMcollab, Solibri");
  const bCsv = bouton("puce", "Excel (CSV)", () => exporterCsv());
  const exports = cree("div", "puces clash-exports");
  exports.append(bPdf, bBcf, bCsv);
  const noteExport = cree("div", "petit");
  const zoneFiltres = cree("div", "clash-filtres");
  zoneFiltres.hidden = true;
  let filtreActuel = "tous";
  const filtre = puces(
    [
      { valeur: "tous", libelle: "Tous" },
      { valeur: "ouverts", libelle: "À traiter" },
      { valeur: "fermes", libelle: "Acceptés / résolus" },
    ],
    "tous",
    (v) => {
      filtreActuel = v;
      dessinerListe();
    },
  );
  zoneFiltres.append(zoneEtages, filtre.racine, plus, barreCoches, exports, noteExport);
  const liste = cree("div", "liste");

  section.append(rangeeChoix, ligneTol, exc.racine, lancer, bilan, detail, entete, zoneFiltres, liste);

  const ouvert = (c: Clash) => c.statut === "nouveau" || c.statut === "a-traiter";
  /** Les clashs qui passent les filtres, dans l'ordre du tri. */
  function visibles() {
    const l = derniersClashs.filter(
      (c) =>
        (!etages.size || etages.has(c.niveau)) &&
        (filtreActuel === "ouverts" ? ouvert(c) : filtreActuel === "fermes" ? !ouvert(c) : true) &&
        (!categorie || paire(c) === categorie) &&
        c.penetration * 100 >= penMin &&
        (!avecRemarque || !!c.remarque.trim()),
    );
    if (tri === "penetration") l.sort((x, y) => y.penetration - x.penetration);
    else if (tri === "categorie") l.sort((x, y) => paire(x).localeCompare(paire(y), "fr") || x.n - y.n);
    return l;
  }
  /** Ce qui part à l'export : les clashs cochés, sinon tous ceux affichés. */
  function cible() {
    const l = coches.size ? derniersClashs.filter((c) => coches.has(c.cle)) : visibles();
    return l;
  }
  function texteFiltres() {
    const t: string[] = [];
    if (coches.size) t.push(`${coches.size} clash${coches.size > 1 ? "s" : ""} coché${coches.size > 1 ? "s" : ""}`);
    else {
      t.push(etages.size ? `Étages : ${[...etages].join(", ")}` : "Tous les étages");
      if (filtreActuel !== "tous") t.push(filtreActuel === "ouverts" ? "à traiter" : "acceptés ou résolus");
      if (categorie) t.push(categorie);
      if (penMin) t.push(`pénétration ≥ ${penMin} cm`);
      if (avecRemarque) t.push("avec remarque");
    }
    return t.join(" · ");
  }

  function dessinerFiltres() {
    // Étages présents, dans l'ordre des altitudes (celui de la détection).
    const noms = [...new Set(derniersClashs.map((c) => c.niveau))];
    for (const e of [...etages]) if (!noms.includes(e)) etages.delete(e);
    const tous = bouton("puce" + (etages.size ? "" : " allume"), "Tous les étages", () => {
      etages.clear();
      dessinerListe();
    });
    zoneEtages.replaceChildren(
      tous,
      ...noms.map((n) => {
        const b = bouton("puce" + (etages.has(n) ? " allume" : ""), "", () => {
          if (etages.has(n)) etages.delete(n);
          else etages.add(n);
          dessinerListe();
        });
        b.append(n, cree("span", "clash-nb", String(derniersClashs.filter((c) => c.niveau === n).length)));
        return b;
      }),
    );
    const compte = new Map<string, number>();
    for (const c of derniersClashs) compte.set(paire(c), (compte.get(paire(c)) ?? 0) + 1);
    if (categorie && !compte.has(categorie)) categorie = "";
    choixCategorie.replaceChildren(
      selecteur(
        [
          { valeur: "", libelle: "Toutes les catégories" },
          ...[...compte].sort((x, y) => y[1] - x[1]).map(([k, n]) => ({ valeur: k, libelle: `${k} (${n})` })),
        ],
        categorie,
        (v) => {
          categorie = v;
          dessinerListe();
        },
      ),
    );
    const actifs = (categorie ? 1 : 0) + (penMin ? 1 : 0) + (avecRemarque ? 1 : 0) + (tri !== "etage" ? 1 : 0);
    plusTitre.textContent = "Catégorie, pénétration, remarque, tri" + (actifs ? ` · ${actifs} actif${actifs > 1 ? "s" : ""}` : "");
  }

  let exportEnCours = false;
  async function exporter(genre: "pdf" | "bcf") {
    const l = cible();
    if (!l.length || exportEnCours) return;
    const { IMAGES_MAX, prendreVues, rapportPdf, exporterBcfClashs } = await import("../clashs-rapport");
    if (
      l.length > IMAGES_MAX &&
      !(await demanderConfirmation(
        `${nombre(l.length, 0)} clashs à exporter`,
        `Les ${IMAGES_MAX} premiers auront une image ; les suivants seront exportés sans image. Pour un rapport plus ciblé, filtrez par étage ou cochez les clashs à envoyer.`,
        "Exporter quand même",
      ))
    )
      return;
    exportEnCours = true;
    const nb = Math.min(l.length, IMAGES_MAX);
    const infos = {
      projet: nomProjetCourant(),
      maquetteA: l[0].a.m.id,
      maquetteB: l[0].b.m.id,
      filtres: texteFiltres(),
      auteur: monPrenom(),
      total: derniersClashs.length,
    };
    try {
      attente(`Prises de vue… 0 / ${nb}`, 0);
      const vues = await prendreVues(l, nb, (i) => attente(`Prises de vue… ${i} / ${nb}`, (i / nb) * 0.9));
      attente(genre === "pdf" ? "Mise en page du rapport…" : "Écriture du fichier BCF…", 0.95);
      if (genre === "pdf") await rapportPdf(l, vues, infos);
      else await exporterBcfClashs(l, vues, infos);
    } catch (e) {
      console.error(e);
      alerte(genre === "pdf" ? "Le rapport PDF n'a pas pu être produit." : "Le fichier BCF n'a pas pu être produit.");
    } finally {
      attente(null);
      exportEnCours = false;
      // La vue du conflit ouvert retrouve ses couleurs.
      if (courant) {
        await definirCouche("clash-a", STYLES.clashA, idsDe(courant.a.m.id, courant.a.e.id), true);
        await definirCouche("clash-b", STYLES.clashB, idsDe(courant.b.m.id, courant.b.e.id), true);
        await rafraichir();
      }
    }
  }

  function remplirChoix() {
    const liste = [...maquettes.values()];
    const options = liste.map((m) => ({ valeur: m.id, libelle: m.id }));
    const valide = (id: string) => maquettes.has(id);
    if (!valide(idA) || !valide(idB) || (idA === idB && liste.length > 1)) {
      // Par défaut : un réseau (CVC, plomberie…) contre la structure, si on les reconnaît.
      const str = liste.find((m) => m.lot === "Structure");
      const res = liste.find((m) => !["Structure", "Architecture"].includes(m.lot) && m !== str);
      if (str && res) [idA, idB] = [res.id, str.id];
      else [idA, idB] = [liste[0]?.id ?? "", (liste[1] ?? liste[0])?.id ?? ""];
    }
    choixA.replaceChildren(cree("span", "petit", "Maquette A"), selecteur(options, idA, (v) => (idA = v)));
    choixB.replaceChildren(cree("span", "petit", "Maquette B"), selecteur(options, idB, (v) => (idB = v)));
    lancer.disabled = options.length === 0;
  }

  async function detecter() {
    const ma = maquettes.get(idA);
    const mb = maquettes.get(idB);
    if (!ma || !mb) return;
    lancer.disabled = true;
    await quitterVue();
    detail.hidden = true;
    liste.replaceChildren();
    try {
      derniersClashs = await detecterClashs(ma, mb, { tolerance: tolerance / 100, exclure }, (t) => {
        bilan.textContent = t;
      });
      appliquerSuivis(derniersClashs);
      coches.clear();
      bilan.textContent = derniersClashs.length
        ? `${derniersClashs.length} conflit${derniersClashs.length > 1 ? "s" : ""} entre « ${ma.id} » et « ${mb.id} ».`
        : `Aucun conflit entre « ${ma.id} » et « ${mb.id} ».`;
    } catch (e) {
      console.error(e);
      bilan.textContent = "La détection a échoué sur ces maquettes.";
      derniersClashs = [];
    } finally {
      lancer.disabled = false;
    }
    dessinerListe();
  }

  function compteOuverts() {
    return derniersClashs.filter((c) => c.statut === "nouveau" || c.statut === "a-traiter").length;
  }

  function dessinerListe() {
    entete.hidden = derniersClashs.length === 0;
    zoneFiltres.hidden = derniersClashs.length === 0;
    listeTitre.textContent = `Conflits · ${compteOuverts()} à traiter`;
    marquerOutil("clashs", compteOuverts() ? String(compteOuverts()) : false);
    dessinerFiltres();
    const l = visibles();
    const connus = new Set(derniersClashs.map((c) => c.cle));
    for (const k of [...coches]) if (!connus.has(k)) coches.delete(k);
    const cochesVisibles = l.filter((c) => coches.has(c.cle)).length;
    toutCocher.checked = l.length > 0 && cochesVisibles === l.length;
    toutCocher.indeterminate = cochesVisibles > 0 && cochesVisibles < l.length;
    toutTexte.textContent = `Tout cocher · ${nombre(l.length, 0)} affiché${l.length > 1 ? "s" : ""}`;
    decocher.hidden = coches.size === 0;
    decocher.textContent = `Décocher (${coches.size})`;
    const n = cible().length;
    for (const b of [bPdf, bBcf, bCsv]) b.disabled = n === 0;
    noteExport.textContent = coches.size
      ? `L'export reprend les ${nombre(coches.size, 0)} clashs cochés.`
      : `Sans case cochée, l'export reprend les ${nombre(l.length, 0)} clashs affichés.`;
    let groupe = "";
    const enfants: HTMLElement[] = [];
    for (const c of l.slice(0, 400)) {
      const g = tri === "categorie" ? paire(c) : tri === "etage" ? c.niveau : "";
      if (g && g !== groupe) {
        groupe = g;
        const membres = l.filter((x) => (tri === "categorie" ? paire(x) : x.niveau) === g);
        const tous = membres.every((x) => coches.has(x.cle));
        const t = bouton("sous-titre-liste clash-groupe", "", () => {
          for (const x of membres) {
            if (tous) coches.delete(x.cle);
            else coches.add(x.cle);
          }
          dessinerListe();
        }, tous ? "Décocher ce groupe" : "Cocher tout ce groupe");
        t.append(cree("span", "", `${g} · ${membres.length}`), cree("span", "clash-groupe-action", tous ? "Décocher" : "Cocher"));
        enfants.push(t);
      }
      const rangee = cree("div", "clash-rangee");
      const case_ = cree("input");
      case_.type = "checkbox";
      case_.checked = coches.has(c.cle);
      case_.title = "Inclure dans le rapport";
      case_.addEventListener("change", () => {
        if (case_.checked) coches.add(c.cle);
        else coches.delete(c.cle);
        dessinerListe();
      });
      const r = cree("button", "resultat" + (c === courant ? " actif" : ""));
      r.type = "button";
      const t = cree("div", "resultat-texte");
      t.append(
        cree("strong", "", `${c.n}. ${nomElement(c.a.e)} × ${nomElement(c.b.e)}`),
        cree("span", "petit", `${c.remarque.trim() ? "✎ " : ""}${paire(c)} · ≈ ${nombre(c.penetration * 100, 0)} cm${tri === "etage" ? "" : " · " + c.niveau}`),
      );
      const pastille = cree("span", "statut " + c.statut, STATUTS[c.statut]);
      r.append(t, pastille);
      r.addEventListener("click", () => void ouvrir(c));
      rangee.append(case_, r);
      enfants.push(rangee);
    }
    if (l.length > 400) enfants.push(note(`Les 400 premiers sont affichés ; les filtres et l'export portent bien sur les ${nombre(l.length, 0)}.`));
    if (!l.length && derniersClashs.length) enfants.push(note("Aucun clash ne correspond à ces filtres."));
    liste.replaceChildren(...enfants);
  }

  async function ouvrir(c: Clash) {
    await voir(c);
    if (c.statut === "nouveau") c.statut = "a-traiter";
    dessinerDetail();
    dessinerListe();
  }

  function dessinerDetail() {
    const c = courant;
    detail.hidden = !c;
    if (!c) return;
    const i = derniersClashs.indexOf(c);
    const nav = cree("div", "rangee-titre");
    nav.append(
      titreSection(`Conflit ${c.n} / ${derniersClashs.length} · ${c.niveau}`),
      boutonIcone("precedent", () => i > 0 && void ouvrir(derniersClashs[i - 1]), "Conflit précédent"),
      boutonIcone("suivant", () => i < derniersClashs.length - 1 && void ouvrir(derniersClashs[i + 1]), "Conflit suivant"),
    );
    const ligneEl = (couleur: string, x: Clash["a"]) => {
      const d = cree("div", "ligne-clash");
      const p = cree("span", "point");
      p.style.setProperty("--teinte", couleur);
      d.append(p, cree("span", "", `${nomElement(x.e)} — ${libelleCategorie(x.e.cat)} (${x.m.id})`));
      return d;
    };
    const statut = puces(
      (Object.keys(STATUTS) as Statut[]).filter((s) => s !== "nouveau").map((s) => ({ valeur: s, libelle: STATUTS[s] })),
      c.statut === "nouveau" ? null : c.statut,
      (v) => {
        c.statut = v as Statut;
        dessinerListe();
        void sauver(c);
      },
    );
    const remarque = cree("textarea", "champ clash-remarque");
    remarque.rows = 2;
    remarque.maxLength = 2000;
    remarque.placeholder = "Remarque sur ce clash (reprise dans le PDF et le BCF)…";
    remarque.value = c.remarque;
    remarque.addEventListener("change", () => {
      c.remarque = remarque.value.trim();
      dessinerListe();
      void sauver(c);
    });
    const actions = cree("div", "puces");
    actions.append(
      bouton("puce", "+ Remarque", () =>
        demandeRemarque.emit({
          type: "Clash",
          titre: `Clash : ${nomElement(c.a.e)} × ${nomElement(c.b.e)}`,
          description: `${c.niveau} — ${libelleCategorie(c.a.e.cat)} (${c.a.m.id}) contre ${libelleCategorie(c.b.e.cat)} (${c.b.m.id}), pénétration ≈ ${nombre(c.penetration * 100, 0)} cm.${c.remarque ? "\n" + c.remarque : ""}`,
          elements: [
            { modele: c.a.m.id, id: c.a.e.id },
            { modele: c.b.m.id, id: c.b.e.id },
          ],
        }),
      ),
      bouton("puce", "Recentrer", () => void cadrer(c.boite.clone().expandByScalar(1.5), 1.3)),
      bouton("puce", "Quitter la vue conflit", async () => {
        await quitterVue();
        detail.hidden = true;
        dessinerListe();
      }),
    );
    detail.replaceChildren(nav, ligneEl("#ef4444", c.a), ligneEl("#22c55e", c.b), statut.racine, remarque, actions);
  }

  async function sauver(c: Clash) {
    if (!(await enregistrerSuivi(c))) alerte("Le statut ou la remarque n'a pas pu être enregistré. Vérifiez la connexion.");
  }
  suivisCharges.on(() => {
    appliquerSuivis(derniersClashs);
    dessinerListe();
    if (courant) dessinerDetail();
  });

  function exporterCsv() {
    const centre = (c: Clash) => versIfc(c.boite.getCenter(new THREE.Vector3()));
    telechargerCsv(`clashs-${new Date().toISOString().slice(0, 10)}.csv`, [
      [
        "N°",
        "Statut",
        "Niveau",
        "Maquette A",
        "Élément A",
        "Catégorie A",
        "GUID A",
        "Maquette B",
        "Élément B",
        "Catégorie B",
        "GUID B",
        "Pénétration (cm)",
        "X",
        "Y",
        "Z",
        "Remarque",
      ],
      ...cible().map((c) => {
        const [x, y, z] = centre(c);
        return [
          c.n,
          STATUTS[c.statut],
          c.niveau,
          c.a.m.id,
          nomElement(c.a.e),
          libelleCategorie(c.a.e.cat),
          c.a.e.guid,
          c.b.m.id,
          nomElement(c.b.e),
          libelleCategorie(c.b.e.cat),
          c.b.e.guid,
          Number((c.penetration * 100).toFixed(1)),
          Number(x.toFixed(3)),
          Number(y.toFixed(3)),
          Number(z.toFixed(3)),
          c.remarque,
        ];
      }),
    ]);
  }

  changement.on(() => {
    if (!section.hidden) remplirChoix();
    const ids = new Set(maquettes.keys());
    if (derniersClashs.some((c) => !ids.has(c.a.m.id) || !ids.has(c.b.m.id))) {
      derniersClashs = [];
      courant = null;
      detail.hidden = true;
      dessinerListe();
    }
  });

  return {
    ouvrir: () => remplirChoix(),
    fermer: () => {
      void quitterVue();
      detail.hidden = true;
      dessinerListe();
    },
  };
});

/** Pour l'assistant : lance une détection et met à jour la liste de l'outil. */
export async function detecterPourAssistant(a: string, b: string, toleranceCm = 1) {
  const ma = maquettes.get(a);
  const mb = maquettes.get(b);
  if (!ma || !mb) throw new Error("Maquette introuvable");
  derniersClashs = await detecterClashs(ma, mb, { tolerance: toleranceCm / 100, exclure: true });
  appliquerSuivis(derniersClashs);
  marquerOutil("clashs", derniersClashs.length ? String(derniersClashs.length) : false);
  return derniersClashs;
}
