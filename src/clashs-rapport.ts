// Rapport de clashs : prises de vue automatiques, rapport PDF (jsPDF, github.com/parallax/jsPDF,
// licence MIT) et fichier BCF 2.1 (lu par Revit, Navisworks, BIMcollab, Solibri…).
import * as THREE from "three";
import JSZip from "jszip";
import { cree, definirProjection, directionVersIfc, estOrtho, monde, nombre, rafraichir, recentrerPivot, telecharger, versIfc } from "./noyau";
import { definirCouche, idsDe, retirerCouche, STYLES } from "./apparence";
import { suspendreEffets } from "./effets";
import { libelleCategorie } from "./libelles";
import type { Clash, Statut } from "./clashs-moteur";

type Vec = [number, number, number];
export type VueClash = { position: Vec; direction: Vec; haut: Vec; fov: number; image?: HTMLCanvasElement };

/** Au-delà, les clashs figurent dans la liste du rapport mais sans fiche illustrée. */
export const IMAGES_MAX = 150;
const LARGEUR = 960;
const HAUTEUR = 540;

export const LIBELLES_STATUT: Record<Statut, string> = {
  nouveau: "À traiter",
  "a-traiter": "À traiter",
  accepte: "Accepté",
  resolu: "Résolu",
};
const nomDe = (e: { nom: string; cat: string }) => e.nom || libelleCategorie(e.cat);
const centreIfc = (c: Clash) => versIfc(c.boite.getCenter(new THREE.Vector3()));
const image = () => new Promise<void>((ok) => requestAnimationFrame(() => ok()));

// --- Prises de vue --------------------------------------------------------------------

/**
 * Place la caméra devant chaque clash (vue de trois quarts, du dessus), les deux éléments en
 * rouge et vert, et garde l'image des `nbImages` premiers. La caméra est remise à sa place.
 */
export async function prendreVues(clashs: Clash[], nbImages: number, progres: (fait: number) => void) {
  const vues = new Map<Clash, VueClash>();
  const ctl = monde.camera.controls;
  const p0 = ctl.getPosition(new THREE.Vector3());
  const c0 = ctl.getTarget(new THREE.Vector3());
  const etaitOrtho = estOrtho();
  if (etaitOrtho) await definirProjection("Perspective");
  const cam = monde.camera.three as THREE.PerspectiveCamera;
  const toile = monde.renderer!.three.domElement;
  const fovV = THREE.MathUtils.degToRad(cam.fov || 60);
  // Le clash doit tenir dans l'image recadrée en 16/9, quelle que soit la forme de l'écran.
  const aspect = Math.min(toile.width / Math.max(1, toile.height), LARGEUR / HAUTEUR);
  const demi = Math.min(fovV / 2, Math.atan(Math.tan(fovV / 2) * aspect));
  const dir = new THREE.Vector3(-1, -0.85, -1).normalize();
  const droite = new THREE.Vector3().crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
  const haut = new THREE.Vector3().crossVectors(droite, dir).normalize();
  recentrerPivot();
  suspendreEffets(true);
  // Fond clair le temps des prises de vue : lisible une fois imprimé.
  const scene = monde.scene.three;
  const fond = scene.background;
  scene.background = new THREE.Color("#eef1f4");
  try {
    for (let i = 0; i < clashs.length; i++) {
      const c = clashs[i];
      const s = c.boite.clone().expandByScalar(1.2).getBoundingSphere(new THREE.Sphere());
      s.radius = Math.max(s.radius * 1.25, 1.4);
      const pos = s.center.clone().addScaledVector(dir, -s.radius / Math.sin(demi));
      const vue: VueClash = { position: versIfc(pos), direction: directionVersIfc(dir), haut: directionVersIfc(haut), fov: cam.fov || 60 };
      vues.set(c, vue);
      if (i >= nbImages) continue;
      c.a.m.modele.object.visible = true;
      c.b.m.modele.object.visible = true;
      await definirCouche("clash-a", STYLES.clashA, idsDe(c.a.m.id, c.a.e.id), true);
      await definirCouche("clash-b", STYLES.clashB, idsDe(c.b.m.id, c.b.e.id), true);
      await ctl.setLookAt(pos.x, pos.y, pos.z, s.center.x, s.center.y, s.center.z, false);
      ctl.update(0);
      await image();
      await rafraichir();
      await image();
      monde.renderer!.update();
      vue.image = recadrer(toile);
      progres(i + 1);
    }
  } finally {
    scene.background = fond;
    suspendreEffets(false);
    await retirerCouche("clash-a");
    await retirerCouche("clash-b");
    if (etaitOrtho) await definirProjection("Orthographic");
    await ctl.setLookAt(p0.x, p0.y, p0.z, c0.x, c0.y, c0.z, false);
    await rafraichir();
  }
  return vues;
}

/** Copie la vue 3D, recadrée au centre en 16/9. */
function recadrer(source: HTMLCanvasElement) {
  const c = cree("canvas");
  c.width = LARGEUR;
  c.height = HAUTEUR;
  const k = Math.max(LARGEUR / source.width, HAUTEUR / source.height);
  const l = LARGEUR / k;
  const h = HAUTEUR / k;
  const g = c.getContext("2d")!;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, LARGEUR, HAUTEUR);
  g.drawImage(source, (source.width - l) / 2, (source.height - h) / 2, l, h, 0, 0, LARGEUR, HAUTEUR);
  return c;
}

// --- Rapport PDF ----------------------------------------------------------------------

export type InfosRapport = { projet: string; maquetteA: string; maquetteB: string; filtres: string; auteur: string; total: number };

const COULEURS: Record<Statut, [number, number, number]> = {
  nouveau: [217, 119, 6],
  "a-traiter": [217, 119, 6],
  accepte: [37, 99, 235],
  resolu: [22, 163, 74],
};

async function base64De(adresse: string) {
  const r = await fetch(adresse);
  if (!r.ok) throw new Error(adresse);
  const o = new Uint8Array(await r.arrayBuffer());
  let s = "";
  for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode(...o.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function rapportPdf(clashs: Clash[], vues: Map<Clash, VueClash>, infos: InfosRapport) {
  const { jsPDF } = await import("jspdf");
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  // Police complète (accents, Φ, ×, ≈…) : celle de jsPDF ne connaît que le latin de base.
  let police = "helvetica";
  try {
    const base = import.meta.env.BASE_URL + "polices/";
    const [normal, gras] = await Promise.all([base64De(base + "DejaVuSans.ttf"), base64De(base + "DejaVuSans-Bold.ttf")]);
    doc.addFileToVFS("DejaVuSans.ttf", normal);
    doc.addFont("DejaVuSans.ttf", "dejavu", "normal");
    doc.addFileToVFS("DejaVuSans-Bold.ttf", gras);
    doc.addFont("DejaVuSans-Bold.ttf", "dejavu", "bold");
    police = "dejavu";
  } catch {
    /* police de secours */
  }
  const propre = (t: string) => (police === "dejavu" ? t : t.replace(/[^\x20-\xff]/g, "?"));
  const L = 210;
  const H = 297;
  const M = 12;
  const UTILE = L - 2 * M;
  const ecrire = (t: string, x: number, y: number, taille = 9, gras = false, couleur: [number, number, number] = [30, 34, 40], align: "left" | "right" | "center" = "left") => {
    doc.setFont(police, gras ? "bold" : "normal");
    doc.setFontSize(taille);
    doc.setTextColor(...couleur);
    doc.text(propre(t), x, y, { align });
  };
  /** Coupe un texte trop long pour sa colonne (la police et la taille doivent être réglées). */
  const couper = (t: string, largeur: number, taille: number, gras = false) => {
    doc.setFont(police, gras ? "bold" : "normal");
    doc.setFontSize(taille);
    t = propre(t);
    if (doc.getTextWidth(t) <= largeur) return t;
    while (t.length > 1 && doc.getTextWidth(t + "…") > largeur) t = t.slice(0, -1);
    return t.trimEnd() + "…";
  };
  const GRIS: [number, number, number] = [110, 118, 129];
  const date = new Date();
  const dateTexte = date.toLocaleDateString("fr-FR", { day: "2-digit", month: "long", year: "numeric" });

  // --- Page de synthèse ---
  doc.setFillColor(255, 138, 31);
  doc.rect(0, 0, L, 24, "F");
  try {
    doc.addImage(await base64De(import.meta.env.BASE_URL + "logo/nexbim-128.png"), "PNG", M, 5, 14, 14);
  } catch {
    /* sans logo */
  }
  ecrire("Rapport de clashs", M + 18, 12, 17, true, [27, 18, 6]);
  ecrire(infos.projet ? `Projet ${infos.projet}` : "NexBim", M + 18, 18.5, 9.5, false, [60, 36, 8]);
  ecrire(dateTexte, L - M, 12, 9.5, true, [27, 18, 6], "right");
  ecrire("nexbim.paceapp.fr", L - M, 18.5, 8.5, false, [60, 36, 8], "right");

  let y = 33;
  const ligneInfo = (nom: string, valeur: string) => {
    if (!valeur) return;
    ecrire(nom, M, y, 8.5, false, GRIS);
    const lignes = doc.setFont(police, "bold").setFontSize(8.5).splitTextToSize(propre(valeur), UTILE - 30) as string[];
    for (const l of lignes.slice(0, 3)) {
      ecrire(l, M + 30, y, 8.5, true);
      y += 4.6;
    }
    y += 0.6;
  };
  ligneInfo("Maquette A", infos.maquetteA);
  ligneInfo("Maquette B", infos.maquetteB);
  ligneInfo("Sélection", infos.filtres);
  ligneInfo("Établi par", infos.auteur);

  const ouverts = (l: Clash[]) => l.filter((c) => c.statut === "nouveau" || c.statut === "a-traiter").length;
  const de = (l: Clash[], s: Statut) => l.filter((c) => c.statut === s).length;
  y += 2;
  const tuiles: [string, number, [number, number, number]][] = [
    ["Clashs dans ce rapport", clashs.length, [30, 34, 40]],
    ["À traiter", ouverts(clashs), COULEURS["a-traiter"]],
    ["Acceptés", de(clashs, "accepte"), COULEURS.accepte],
    ["Résolus", de(clashs, "resolu"), COULEURS.resolu],
  ];
  const lt = (UTILE - 3 * 4) / 4;
  tuiles.forEach(([nom, n, couleur], k) => {
    const x = M + k * (lt + 4);
    doc.setFillColor(246, 247, 249);
    doc.roundedRect(x, y, lt, 17, 2, 2, "F");
    doc.setFillColor(...couleur);
    doc.roundedRect(x, y, 1.6, 17, 0.8, 0.8, "F");
    ecrire(nombre(n, 0), x + 5, y + 8.5, 15, true, couleur);
    ecrire(nom, x + 5, y + 13.8, 7.5, false, GRIS);
  });
  y += 23;
  if (infos.total > clashs.length) {
    ecrire(`Sélection de ${nombre(clashs.length, 0)} clashs sur les ${nombre(infos.total, 0)} détectés.`, M, y, 8, false, GRIS);
    y += 6;
  }

  // Tableaux : en-tête répété à chaque page.
  type Colonne = { titre: string; l: number; droite?: boolean };
  const tableau = (titre: string, colonnes: Colonne[], lignes: (string | { t: string; c: [number, number, number] })[][], hl = 5.4) => {
    const entete = () => {
      doc.setFillColor(36, 41, 48);
      doc.rect(M, y, UTILE, 6, "F");
      let x = M;
      for (const col of colonnes) {
        ecrire(col.titre, col.droite ? x + col.l - 2 : x + 2, y + 4.1, 7.5, true, [255, 255, 255], col.droite ? "right" : "left");
        x += col.l;
      }
      y += 6;
    };
    if (y + 20 > H - 14) {
      doc.addPage();
      y = M + 4;
    }
    ecrire(titre, M, y, 11, true);
    y += 3.5;
    entete();
    lignes.forEach((ligne, k) => {
      if (y + hl > H - 14) {
        doc.addPage();
        y = M + 4;
        entete();
      }
      if (k % 2) {
        doc.setFillColor(246, 247, 249);
        doc.rect(M, y, UTILE, hl, "F");
      }
      let x = M;
      ligne.forEach((cellule, j) => {
        const col = colonnes[j];
        const t = typeof cellule === "string" ? cellule : cellule.t;
        const couleur = typeof cellule === "string" ? ([30, 34, 40] as [number, number, number]) : cellule.c;
        const gras = typeof cellule !== "string";
        ecrire(couper(t, col.l - 3.5, 7.5, gras), col.droite ? x + col.l - 2 : x + 2, y + hl - 1.6, 7.5, gras, couleur, col.droite ? "right" : "left");
        x += col.l;
      });
      y += hl;
    });
    y += 7;
  };

  const etages = [...new Set(clashs.map((c) => c.niveau))];
  tableau(
    "Par étage",
    [
      { titre: "Étage", l: UTILE - 4 * 26 },
      { titre: "À traiter", l: 26, droite: true },
      { titre: "Acceptés", l: 26, droite: true },
      { titre: "Résolus", l: 26, droite: true },
      { titre: "Total", l: 26, droite: true },
    ],
    etages.map((e) => {
      const l = clashs.filter((c) => c.niveau === e);
      return [e, String(ouverts(l)), String(de(l, "accepte")), String(de(l, "resolu")), { t: String(l.length), c: [30, 34, 40] as [number, number, number] }];
    }),
  );
  tableau(
    "Liste des clashs",
    [
      { titre: "N°", l: 12, droite: true },
      { titre: "Étage", l: 26 },
      { titre: "Élément A", l: 56 },
      { titre: "Élément B", l: 56 },
      { titre: "Pénétr.", l: 16, droite: true },
      { titre: "Statut", l: UTILE - 166 },
    ],
    clashs.map((c) => [
      String(c.n),
      c.niveau,
      `${nomDe(c.a.e)} · ${libelleCategorie(c.a.e.cat)}`,
      `${nomDe(c.b.e)} · ${libelleCategorie(c.b.e.cat)}`,
      `${nombre(c.penetration * 100, 0)} cm`,
      { t: LIBELLES_STATUT[c.statut] + (c.remarque ? " ✎" : ""), c: COULEURS[c.statut] },
    ]),
  );

  // --- Fiches illustrées : 4 par page ---
  const illustres = clashs.filter((c) => vues.get(c)?.image);
  const HF = 64;
  const LI = 96;
  const HI = 54;
  illustres.forEach((c, k) => {
    if (k % 4 === 0) {
      doc.addPage();
      y = M + 2;
      ecrire("Fiches des clashs", M, y + 2, 11, true);
      ecrire(`${k + 1} à ${Math.min(k + 4, illustres.length)} sur ${illustres.length}`, L - M, y + 2, 8, false, GRIS, "right");
      y += 6;
    }
    const y0 = y;
    doc.setDrawColor(222, 226, 231);
    doc.setLineWidth(0.25);
    doc.roundedRect(M, y0, UTILE, HF - 3, 1.8, 1.8, "S");
    doc.addImage(vues.get(c)!.image!.toDataURL("image/jpeg", 0.8), "JPEG", M + 3, y0 + 3.5, LI, HI, undefined, "FAST");
    doc.setDrawColor(222, 226, 231);
    doc.rect(M + 3, y0 + 3.5, LI, HI, "S");
    const x = M + LI + 7;
    const l = UTILE - LI - 10;
    let yy = y0 + 7.5;
    ecrire(`Clash n° ${c.n}`, x, yy, 11, true);
    const st = LIBELLES_STATUT[c.statut];
    doc.setFont(police, "bold").setFontSize(7.5);
    const ls = doc.getTextWidth(st) + 5;
    doc.setFillColor(...COULEURS[c.statut]);
    doc.roundedRect(M + UTILE - 3 - ls, yy - 3.6, ls, 5, 2.5, 2.5, "F");
    ecrire(st, M + UTILE - 3 - ls / 2, yy - 0.1, 7.5, true, [255, 255, 255], "center");
    yy += 4.6;
    ecrire(couper(`${c.niveau} · pénétration ≈ ${nombre(c.penetration * 100, 0)} cm`, l, 8), x, yy, 8, false, GRIS);
    yy += 5.6;
    const element = (couleur: [number, number, number], e: Clash["a"]) => {
      doc.setFillColor(...couleur);
      doc.circle(x + 1.3, yy - 1.1, 1.3, "F");
      ecrire(couper(nomDe(e.e), l - 5, 8.5, true), x + 4.5, yy, 8.5, true);
      yy += 3.8;
      ecrire(couper(`${libelleCategorie(e.e.cat)} · ${e.m.id}`, l - 5, 7), x + 4.5, yy, 7, false, GRIS);
      yy += 3.4;
      if (e.e.guid) {
        ecrire(e.e.guid, x + 4.5, yy, 6.5, false, [150, 156, 165]);
        yy += 4.6;
      } else yy += 1.2;
    };
    element([239, 68, 68], c.a);
    element([34, 197, 94], c.b);
    const [px, py, pz] = centreIfc(c);
    ecrire(couper(`X ${px.toFixed(2)}   Y ${py.toFixed(2)}   Z ${pz.toFixed(2)}`, l, 7), x, yy, 7, false, GRIS);
    yy += 5;
    ecrire("Remarque", x, yy, 7, true, GRIS);
    yy += 3.8;
    if (c.remarque.trim()) {
      const lignes = doc.setFont(police, "normal").setFontSize(8).splitTextToSize(propre(c.remarque.trim()), l) as string[];
      const place = Math.max(1, Math.floor((y0 + HF - 5 - yy) / 3.7) + 1);
      lignes.slice(0, place).forEach((t, n) => {
        ecrire(n === place - 1 && lignes.length > place ? couper(t + " …", l, 8) : t, x, yy, 8);
        yy += 3.7;
      });
    } else {
      ecrire("—", x, yy, 8, false, GRIS);
    }
    y = y0 + HF;
  });
  if (illustres.length < clashs.length) {
    if (y + 10 > H - 14 || !illustres.length) {
      doc.addPage();
      y = M + 6;
    }
    ecrire(
      illustres.length
        ? `Fiches illustrées pour les ${illustres.length} premiers clashs ; les suivants figurent dans la liste.`
        : "Rapport sans fiches illustrées.",
      M,
      y + 2,
      8,
      false,
      GRIS,
    );
  }

  // Pied de page.
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(222, 226, 231);
    doc.setLineWidth(0.2);
    doc.line(M, H - 10, L - M, H - 10);
    ecrire(couper(`NexBim · Rapport de clashs${infos.projet ? " · " + infos.projet : ""} · ${dateTexte}`, UTILE - 30, 7), M, H - 6, 7, false, GRIS);
    ecrire(`${p} / ${pages}`, L - M, H - 6, 7, false, GRIS, "right");
  }
  telecharger(`${nomFichier(infos.projet)}.pdf`, doc.output("blob"));
}

const nomFichier = (projet: string) =>
  ["clashs", projet.normalize("NFD").replace(/[^\w -]/g, "").trim().replace(/\s+/g, "-").slice(0, 40), new Date().toISOString().slice(0, 10)]
    .filter(Boolean)
    .join("-");

// --- BCF 2.1 --------------------------------------------------------------------------

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const xyz = (nom: string, v: Vec) => `<${nom}><X>${v[0]}</X><Y>${v[1]}</Y><Z>${v[2]}</Z></${nom}>`;

/** Identifiant stable tiré d'un texte : réimporter le fichier met les sujets à jour au lieu de les doubler. */
async function guidDe(texte: string) {
  const o = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode("nexbim-clash:" + texte))).slice(0, 16);
  o[6] = (o[6] & 0x0f) | 0x50;
  o[8] = (o[8] & 0x3f) | 0x80;
  const h = [...o].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const STATUT_BCF: Record<Statut, string> = { nouveau: "Open", "a-traiter": "Open", accepte: "Closed", resolu: "Resolved" };

export async function exporterBcfClashs(clashs: Clash[], vues: Map<Clash, VueClash>, infos: InfosRapport) {
  const zip = new JSZip();
  zip.file("bcf.version", `<?xml version="1.0" encoding="UTF-8"?>\n<Version VersionId="2.1"><DetailedVersion>2.1</DetailedVersion></Version>`);
  const date = new Date().toISOString();
  const auteur = xml(infos.auteur || "NexBim");
  for (const c of clashs) {
    const sujet = await guidDe(c.cle);
    const vp = await guidDe(c.cle + "#vue");
    const vue = vues.get(c);
    const dossier = zip.folder(sujet)!;
    const titre = `Clash n° ${c.n} — ${nomDe(c.a.e)} × ${nomDe(c.b.e)} (${c.niveau})`;
    const [x, y, z] = centreIfc(c);
    const description =
      `${libelleCategorie(c.a.e.cat)} « ${nomDe(c.a.e)} » (${c.a.m.id}) contre ${libelleCategorie(c.b.e.cat)} « ${nomDe(c.b.e)} » (${c.b.m.id}).\n` +
      `Étage : ${c.niveau}. Pénétration ≈ ${nombre(c.penetration * 100, 0)} cm. Position X ${x.toFixed(2)} Y ${y.toFixed(2)} Z ${z.toFixed(2)}.\n` +
      `Statut NexBim : ${LIBELLES_STATUT[c.statut]}.`;
    const fichiers = [...new Set([c.a.m.id, c.b.m.id])].map((f) => `<File isExternal="true"><Filename>${xml(f)}</Filename></File>`).join("");
    const commentaire = c.remarque.trim()
      ? `\n  <Comment Guid="${await guidDe(c.cle + "#remarque")}"><Date>${date}</Date><Author>${auteur}</Author><Comment>${xml(c.remarque.trim())}</Comment><Viewpoint Guid="${vp}"/></Comment>`
      : "";
    dossier.file(
      "markup.bcf",
      `<?xml version="1.0" encoding="UTF-8"?>
<Markup>
  <Header>${fichiers}</Header>
  <Topic Guid="${sujet}" TopicType="Clash" TopicStatus="${STATUT_BCF[c.statut]}">
    <Title>${xml(titre)}</Title>
    <Index>${c.n}</Index>
    <Labels>${xml(c.niveau)}</Labels>
    <Labels>${xml(LIBELLES_STATUT[c.statut])}</Labels>
    <CreationDate>${date}</CreationDate>
    <CreationAuthor>${auteur}</CreationAuthor>
    <Description>${xml(description)}</Description>
  </Topic>${commentaire}
  <Viewpoints Guid="${vp}">
    <Viewpoint>viewpoint.bcfv</Viewpoint>${vue?.image ? "\n    <Snapshot>snapshot.png</Snapshot>" : ""}
  </Viewpoints>
</Markup>`,
    );
    const comp = (e: Clash["a"]) => (e.e.guid ? `<Component IfcGuid="${xml(e.e.guid)}"/>` : "");
    const selection = comp(c.a) + comp(c.b);
    const couleurs =
      (comp(c.a) ? `<Color Color="FFEF4444">${comp(c.a)}</Color>` : "") + (comp(c.b) ? `<Color Color="FF22C55E">${comp(c.b)}</Color>` : "");
    const camera = vue
      ? `<PerspectiveCamera>${xyz("CameraViewPoint", vue.position)}${xyz("CameraDirection", vue.direction)}${xyz("CameraUpVector", vue.haut)}<FieldOfView>${vue.fov}</FieldOfView></PerspectiveCamera>`
      : "";
    dossier.file(
      "viewpoint.bcfv",
      `<?xml version="1.0" encoding="UTF-8"?>
<VisualizationInfo Guid="${vp}"><Components>${selection ? `<Selection>${selection}</Selection>` : ""}<Visibility DefaultVisibility="true"/>${couleurs ? `<Coloring>${couleurs}</Coloring>` : ""}</Components>${camera}</VisualizationInfo>`,
    );
    if (vue?.image) dossier.file("snapshot.png", vue.image.toDataURL("image/png").split(",")[1], { base64: true });
  }
  const blob = await zip.generateAsync({ type: "blob", mimeType: "application/octet-stream", compression: "DEFLATE" });
  telecharger(`${nomFichier(infos.projet)}.bcfzip`, blob);
}
