// Éditeur d'annotation des captures, des photos et des remarques, bâti sur Konva
// (konvajs.org, licence MIT : dessin, sélection, poignées de transformation), à la manière
// de l'éditeur de dessin de PaceApp.
// - Crayon prêt dès l'ouverture ; flèche, trait, cadre, ellipse, nuage de révision, texte et
//   bulle (texte relié à une flèche qui désigne un endroit de l'image).
// - Échap : outil Sélection (toucher une annotation pour la choisir, la déplacer, la
//   redimensionner ; Suppr pour l'effacer ; glisser dans le vide pour en choisir plusieurs).
// - Ctrl+Z / Ctrl+Y (ou Ctrl+Maj+Z) : annuler / rétablir, aussi par les boutons.
// - Molette ou pincement : zoom ; glisser à deux doigts, clic du milieu ou Espace : déplacer.
// - Image : bouton « Image », collage (Ctrl+V) ou dépôt sur la vue ; elle se déplace et se
//   redimensionne comme les autres annotations.
// - Fermer sans enregistrer garde un brouillon sur l'appareil, repris à la réouverture.
// Les annotations restent modifiables : elles sont gardées (formes en coordonnées de l'image)
// à côté de l'image d'origine ; l'image annotée est recalculée à chaque enregistrement.
import Konva from "konva";
import { alerte, copierImage, telecharger } from "./noyau";
import { ecrireBrouillon, effacerBrouillon, lireBrouillon } from "./brouillons";

export type Annotations = Record<string, unknown>;
export type ResultatAnnotation = { image: HTMLCanvasElement; annotations: Annotations | null };

type Outil = "selection" | "crayon" | "fleche" | "trait" | "cadre" | "ellipse" | "nuage" | "texte" | "bulle";
type Base = { id: string; couleur: string; ep: number };
type Bulle = Base & { t: "bulle"; x: number; y: number; texte: string; taille: number; larg?: number; px: number; py: number };
type Texte = Base & { t: "texte"; x: number; y: number; texte: string; taille: number; larg?: number };
/** Image insérée (collée, déposée ou choisie) : gardée dans l'annotation, réduite pour rester légère. */
type Photo = Base & { t: "image"; x: number; y: number; l: number; h: number; src: string };
/** Cadre de l'image choisi à la main (agrandi ou rogné) ; absent : cadre automatique. Une seule. */
type Zone = Base & { t: "zone"; x: number; y: number; l: number; h: number };
type Forme =
  | (Base & { t: "crayon" | "fleche" | "trait"; pts: number[] })
  | (Base & { t: "cadre" | "ellipse" | "nuage"; x: number; y: number; l: number; h: number })
  | Texte
  | Bulle
  | Photo
  | Zone;

const COULEURS = ["#ff3b30", "#ff8a1f", "#ffd60a", "#34c759", "#0a84ff", "#1b1f24", "#ffffff"];
/** Épaisseurs (fin, moyen, épais) et tailles de texte, en unités d'image (voir `u`). */
const EPAISSEURS = [2.2, 4, 7];
const TAILLES = [15, 21, 30];
const POLICE = "system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";
const TRANSPARENT = "rgba(0,0,0,0)";
const ACCENT = "#ff8a1f";

const OUTILS: { o: Outil; nom: string; touche: string; icone: string }[] = [
  { o: "selection", nom: "Sélection", touche: "Échap", icone: '<path d="M5 3l14 7-6 2-2 6z"/>' },
  { o: "crayon", nom: "Crayon", touche: "P", icone: '<path d="M4 20l4-1L19 8l-3-3L5 16z"/><path d="M14 7l3 3"/>' },
  { o: "fleche", nom: "Flèche", touche: "A", icone: '<path d="M5 19L19 5"/><path d="M9 5h10v10"/>' },
  { o: "trait", nom: "Trait", touche: "L", icone: '<path d="M5 19L19 5"/>' },
  { o: "cadre", nom: "Cadre", touche: "R", icone: '<rect x="4" y="6" width="16" height="12" rx="1"/>' },
  { o: "ellipse", nom: "Ellipse", touche: "O", icone: '<ellipse cx="12" cy="12" rx="8.5" ry="6.5"/>' },
  {
    o: "nuage",
    nom: "Nuage de révision",
    touche: "N",
    icone:
      '<path d="M6 8a2 2 0 0 1 4-1 2 2 0 0 1 4 0 2 2 0 0 1 4 1 2 2 0 0 1 0 4 2 2 0 0 1 0 4 2 2 0 0 1-4 1 2 2 0 0 1-4 0 2 2 0 0 1-4-1 2 2 0 0 1 0-4 2 2 0 0 1 0-4z"/>',
  },
  { o: "texte", nom: "Texte", touche: "T", icone: '<path d="M5 6V4h14v2"/><path d="M12 4v16"/><path d="M9 20h6"/>' },
  {
    o: "bulle",
    nom: "Bulle (texte + flèche)",
    touche: "B",
    icone: '<rect x="9" y="3" width="12" height="9" rx="2"/><path d="M11 12l-7 8"/><path d="M4 20l1-4M4 20l4-1"/>',
  },
];

const svg = (corps: string, taille = 18) =>
  `<svg viewBox="0 0 24 24" width="${taille}" height="${taille}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${corps}</svg>`;
const ICONE_ANNULER = '<path d="M9 14L4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>';
const ICONE_RETABLIR = '<path d="M15 14l5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>';
const ICONE_FERMER = '<path d="M6 6l12 12M18 6L6 18"/>';
const ICONE_SUPPRIMER = '<path d="M4 7h16"/><path d="M10 11v6M14 11v6"/><path d="M6 7l1 13h10l1-13"/><path d="M9 7V4h6v3"/>';
const ICONE_IMAGE = '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 17 5-5 3.5 3.5 2.5-2.5 4 4"/>';
/** Place totale des images insérées dans une annotation (caractères), et par image. */
const PLACE_IMAGES = 300_000;
const PLACE_IMAGE = 140_000;

/** Réduit une image pour qu'elle tienne dans « place » caractères (WebP, sinon JPEG). */
async function reduire(fichier: Blob, place: number): Promise<{ src: string; l: number; h: number } | null> {
  const adresse = URL.createObjectURL(fichier);
  try {
    const img = new Image();
    await new Promise<void>((ok, ko) => {
      img.onload = () => ok();
      img.onerror = () => ko(new Error("image"));
      img.src = adresse;
    });
    if (!img.naturalWidth || !img.naturalHeight) return null;
    let cote = Math.min(1400, Math.max(img.naturalWidth, img.naturalHeight));
    for (let essai = 0; essai < 12; essai++) {
      const k = cote / Math.max(img.naturalWidth, img.naturalHeight);
      const toile = document.createElement("canvas");
      toile.width = Math.max(1, Math.round(img.naturalWidth * k));
      toile.height = Math.max(1, Math.round(img.naturalHeight * k));
      const ctx = toile.getContext("2d")!;
      let src = toile.toDataURL("image/webp", 0.8);
      const webp = src.startsWith("data:image/webp");
      if (!webp) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, toile.width, toile.height);
      }
      ctx.drawImage(img, 0, 0, toile.width, toile.height);
      src = webp ? toile.toDataURL("image/webp", 0.8) : toile.toDataURL("image/jpeg", 0.8);
      if (src.length <= place) return { src, l: img.naturalWidth, h: img.naturalHeight };
      cote = Math.round(cote * 0.8);
      if (cote < 48) break;
    }
    return null;
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(adresse);
  }
}

const ICONE_CADRE = '<path d="M7 3v14h14"/><path d="M3 7h14v14"/>';
const ICONE_COPIER = '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>';
const ICONE_TELECHARGER = '<path d="M12 4v11"/><path d="m7.5 10.5 4.5 4.5 4.5-4.5"/><path d="M5 19.5h14"/>';
const ICONE_AJUSTER = '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>';

const nouvelId = () => "a" + Math.random().toString(36).slice(2, 10);
const arrondi = (v: number) => Math.round(v * 10) / 10;

function element<K extends keyof HTMLElementTagNameMap>(tag: K, classe = "", texte = "") {
  const e = document.createElement(tag);
  if (classe) e.className = classe;
  if (texte) e.textContent = texte;
  return e;
}

// --- Anciennes annotations (éditeur Filerobot des versions 1.98 et 1.99) -------------------

type AncienneForme = Record<string, unknown> & { name?: string };

function depuisAncien(a: Annotations, l: number): Forme[] {
  const dims = a.shownImageDimensions as { width?: number } | undefined;
  const k = dims?.width ? l / dims.width : 1;
  const formes: Forme[] = [];
  const nb = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  for (const x of Object.values((a.annotations ?? {}) as Record<string, AncienneForme>)) {
    const couleur = String(x.stroke || x.fill || "#ff3b30");
    const ep = Math.max(1, nb(x.strokeWidth, 4) * k);
    const sx = nb(x.scaleX, 1);
    const sy = nb(x.scaleY, 1);
    const ox = nb(x.x);
    const oy = nb(x.y);
    const pts = Array.isArray(x.points) ? (x.points as number[]) : [];
    const abs = (i: number, v: number) => arrondi((i % 2 === 0 ? ox + v * sx : oy + v * sy) * k);
    if (x.name === "Pen" && pts.length >= 2) formes.push({ id: nouvelId(), t: "crayon", couleur, ep, pts: pts.map((v, i) => abs(i, v)) });
    else if ((x.name === "Arrow" || x.name === "Line") && pts.length >= 4)
      formes.push({ id: nouvelId(), t: x.name === "Arrow" ? "fleche" : "trait", couleur, ep, pts: pts.slice(0, 4).map((v, i) => abs(i, v)) });
    else if (x.name === "Rect")
      formes.push({ id: nouvelId(), t: "cadre", couleur, ep, x: ox * k, y: oy * k, l: nb(x.width) * sx * k, h: nb(x.height) * sy * k });
    else if (x.name === "Ellipse") {
      const rx = nb(x.radiusX) * sx * k;
      const ry = nb(x.radiusY) * sy * k;
      formes.push({ id: nouvelId(), t: "ellipse", couleur, ep, x: ox * k - rx, y: oy * k - ry, l: rx * 2, h: ry * 2 });
    } else if (x.name === "Text" && String(x.text ?? "").trim())
      formes.push({
        id: nouvelId(),
        t: "texte",
        couleur: String(x.fill || "#ff3b30"),
        ep: 4,
        x: ox * k,
        y: oy * k,
        texte: String(x.text),
        taille: nb(x.fontSize, 32) * sy * k,
        larg: x.width ? nb(x.width) * sx * k : undefined,
      });
  }
  return formes;
}

function formesDe(a: Annotations | null | undefined, l: number): Forme[] {
  if (!a) return [];
  if (a.v === 2 && Array.isArray(a.formes)) return structuredClone(a.formes as Forme[]);
  if (a.annotations) return depuisAncien(a, l);
  return [];
}

// --- Géométrie ------------------------------------------------------------------------------

/** Point d'attache de la flèche d'une bulle : bord de la bulle, vers la pointe. */
function ancreBulle(x: number, y: number, w: number, h: number, px: number, py: number) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = px - cx;
  const dy = py - cy;
  if (!dx && !dy) return { x: cx, y: cy };
  const t = Math.min(dx ? w / 2 / Math.abs(dx) : Infinity, dy ? h / 2 / Math.abs(dy) : Infinity);
  return Number.isFinite(t) ? { x: cx + dx * t, y: cy + dy * t } : { x: cx, y: cy };
}

/** Nuage de révision : arcs bombés vers l'extérieur le long du rectangle. */
function dessinerNuage(ctx: Konva.Context, forme: Konva.Shape) {
  const l = forme.width();
  const h = forme.height();
  const r = Math.max(4, Math.min(Math.min(l, h) / 4, (forme.getAttr("arc") as number) || 24));
  const coins = [
    [0, 0],
    [l, 0],
    [l, h],
    [0, h],
  ];
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (let c = 0; c < 4; c++) {
    const [ax, ay] = coins[c];
    const [bx, by] = coins[(c + 1) % 4];
    const long = Math.hypot(bx - ax, by - ay);
    const n = Math.max(1, Math.round(long / (r * 1.6)));
    // Normale extérieure du côté (rectangle parcouru dans le sens horaire à l'écran).
    const nx = (by - ay) / (long || 1);
    const ny = -(bx - ax) / (long || 1);
    for (let i = 0; i < n; i++) {
      const x1 = ax + ((bx - ax) * (i + 1)) / n;
      const y1 = ay + ((by - ay) * (i + 1)) / n;
      const mx = ax + ((bx - ax) * (i + 0.5)) / n - nx * (long / n) * 0.55;
      const my = ay + ((by - ay) * (i + 0.5)) / n - ny * (long / n) * 0.55;
      ctx.quadraticCurveTo(mx, my, x1, y1);
    }
  }
  ctx.closePath();
  ctx.fillStrokeShape(forme);
}

// --- Éditeur ---------------------------------------------------------------------------------

let ouvert = false;

/**
 * Ouvre l'éditeur sur une image (adresse) ; « annotations » : celles enregistrées, reprises
 * pour être modifiées ; « cle » : identifie l'image pour garder un brouillon.
 * Rend l'image annotée et ses annotations, ou null si l'on ferme sans enregistrer.
 */
export async function annoterImage(
  source: string,
  annotations?: Annotations | null,
  cle?: string,
  nom = "image annotée",
): Promise<ResultatAnnotation | null> {
  if (ouvert) return null;
  ouvert = true;
  const image = new Image();
  image.crossOrigin = "anonymous";
  try {
    await new Promise<void>((ok, ko) => {
      image.onload = () => ok();
      image.onerror = () => ko(new Error("image"));
      image.src = source;
    });
  } catch (e) {
    ouvert = false;
    throw e;
  }
  return new Promise((resoudre) => {
    try {
      new Editeur(image, annotations ?? null, cle ?? null, nom, (r) => {
        ouvert = false;
        resoudre(r);
      });
    } catch (e) {
      ouvert = false;
      throw e;
    }
  });
}

class Editeur {
  private readonly l: number;
  private readonly h: number;
  /** Unité de taille : un millième du grand côté de l'image (traits et textes proportionnés). */
  private readonly u: number;
  private formes: Forme[];
  private readonly initial: string;
  private historique: string[] = [];
  private position = 0;
  private outil: Outil = "crayon";
  private couleur = COULEURS[0];
  private niveau = 1;
  private choisis = new Set<string>();

  private readonly ecran: HTMLDivElement;
  private readonly zone: HTMLDivElement;
  private readonly boutonsOutils = new Map<Outil, HTMLButtonElement>();
  private readonly pastilles: HTMLButtonElement[] = [];
  private readonly epaisseurs: HTMLButtonElement[] = [];
  private readonly btnAnnuler: HTMLButtonElement;
  private readonly btnRetablir: HTMLButtonElement;
  private readonly btnSupprimer: HTMLButtonElement;
  private readonly bandeau: HTMLDivElement;
  private readonly aide: HTMLDivElement;

  private readonly stage: Konva.Stage;
  private readonly calque: Konva.Layer;
  private readonly monde: Konva.Group;
  private readonly groupeFormes: Konva.Group;
  private readonly groupePoignees: Konva.Group;
  private readonly transformateur: Konva.Transformer;
  private readonly lasso: Konva.Rect;

  private enCours: { forme: Forme; noeud: Konva.Node; depart: { x: number; y: number } } | null = null;
  private saisie: { forme: Texte | Bulle; zone: HTMLTextAreaElement } | null = null;
  private pointeurs = new Map<number, { x: number; y: number }>();
  private pincement: { d: number; c: { x: number; y: number }; echelle: number; pos: { x: number; y: number } } | null = null;
  private glisse: { x: number; y: number; pos: { x: number; y: number } } | null = null;
  private selectionRect: { x: number; y: number } | null = null;
  private espace = false;
  private deplacement: { ids: string[]; depart: Map<string, { x: number; y: number }> } | null = null;
  private readonly observateur: ResizeObserver;
  /** Images insérées : contenu rangé à part (l'historique ne garde qu'un repère), et images chargées. */
  private readonly banque: string[] = [];
  private readonly chargees = new Map<string, HTMLImageElement>();
  private readonly champImage: HTMLInputElement;
  /** Cadre de l'image rendue : fond blanc, contour, et poignées en mode « Cadre ». */
  private readonly fondCadre: Konva.Rect;
  private readonly contourCadre: Konva.Rect;
  private readonly poigneesCadre: Konva.Transformer;
  private readonly btnCadre: HTMLButtonElement;
  private modeCadre = false;
  private fini = false;

  constructor(
    image: HTMLImageElement,
    annotations: Annotations | null,
    private readonly cle: string | null,
    private readonly nom: string,
    private readonly terminer: (r: ResultatAnnotation | null) => void,
  ) {
    this.l = image.naturalWidth;
    this.h = image.naturalHeight;
    this.u = Math.max(this.l, this.h) / 1000;
    this.formes = formesDe(annotations, this.l);
    this.initial = this.figer();

    // --- Interface
    this.ecran = element("div", "annoter");
    this.ecran.setAttribute("role", "dialog");
    this.ecran.setAttribute("aria-label", "Annoter l'image");
    const haut = element("div", "annoter-haut");
    const fermer = this.bouton("annoter-btn", svg(ICONE_FERMER, 16) + "<span>Fermer</span>", "Fermer (le dessin reste en brouillon)", () => this.fermer());
    this.bandeau = element("div", "annoter-bandeau");
    this.bandeau.hidden = true;
    this.btnAnnuler = this.bouton("annoter-btn icone", svg(ICONE_ANNULER), "Annuler (Ctrl+Z)", () => this.annuler());
    this.btnRetablir = this.bouton("annoter-btn icone", svg(ICONE_RETABLIR), "Rétablir (Ctrl+Y)", () => this.retablir());
    const inserer = this.bouton("annoter-btn", svg(ICONE_IMAGE, 16) + "<span>Image</span>", "Insérer une image (ou la coller : Ctrl+V, ou la déposer sur la vue)", () => this.champImage.click());
    this.champImage = element("input");
    this.champImage.type = "file";
    this.champImage.accept = "image/*";
    this.champImage.multiple = true;
    this.champImage.hidden = true;
    this.champImage.addEventListener("change", () => {
      const fichiers = [...(this.champImage.files ?? [])];
      this.champImage.value = "";
      void this.insererImages(fichiers);
    });
    this.btnCadre = this.bouton("annoter-btn icone", svg(ICONE_CADRE), "Cadre de l'image : l'agrandir ou la rogner (il s'agrandit seul quand une annotation dépasse)", () => this.basculerCadre());
    const copier = this.bouton("annoter-btn icone", svg(ICONE_COPIER), "Copier l'image avec ses annotations (Ctrl+C)", () => void this.copier());
    const charger = this.bouton("annoter-btn icone", svg(ICONE_TELECHARGER), "Télécharger l'image avec ses annotations", () => this.telecharger());
    const ajuster = this.bouton("annoter-btn icone large", svg(ICONE_AJUSTER), "Ajuster à l'écran (F)", () => this.ajuster());
    const enregistrer = this.bouton("annoter-btn principal", "Enregistrer", "Enregistrer l'annotation (Ctrl+Entrée)", () => this.enregistrer());
    haut.append(fermer, element("strong", "annoter-titre", "Annoter"), this.bandeau, element("span", "annoter-espace"), inserer, this.champImage, this.btnCadre, copier, charger, this.btnAnnuler, this.btnRetablir, ajuster, enregistrer);

    const barre = element("div", "annoter-outils");
    for (const d of OUTILS) {
      const b = this.bouton("annoter-outil", svg(d.icone), `${d.nom} (${d.touche})`, () => this.choisirOutil(d.o));
      b.setAttribute("aria-label", d.nom);
      this.boutonsOutils.set(d.o, b);
      barre.append(b);
    }
    barre.append(element("span", "annoter-separateur"));
    for (const c of COULEURS) {
      const b = this.bouton("annoter-couleur", "", "Couleur", () => this.choisirCouleur(c));
      b.style.setProperty("--c", c);
      b.setAttribute("aria-label", `Couleur ${c}`);
      this.pastilles.push(b);
      barre.append(b);
    }
    barre.append(element("span", "annoter-separateur"));
    ["Fin", "Moyen", "Épais"].forEach((nom, i) => {
      const b = this.bouton("annoter-epaisseur", `<i style="--e:${2 + i * 2.5}px"></i>`, `Épaisseur et taille du texte : ${nom.toLowerCase()}`, () => this.choisirNiveau(i));
      b.setAttribute("aria-label", nom);
      this.epaisseurs.push(b);
      barre.append(b);
    });
    barre.append(element("span", "annoter-separateur"));
    this.btnSupprimer = this.bouton("annoter-outil danger", svg(ICONE_SUPPRIMER), "Supprimer la sélection (Suppr)", () => this.supprimerChoisis());
    barre.append(this.btnSupprimer);

    const corps = element("div", "annoter-corps");
    this.zone = element("div", "annoter-zone");
    this.aide = element("div", "annoter-aide");
    const conteneur = element("div", "annoter-scene");
    this.zone.append(conteneur, this.aide);
    corps.append(barre, this.zone);
    this.ecran.append(haut, corps);
    document.body.append(this.ecran);

    // --- Scène Konva : l'image et les formes dans un groupe zoomé et déplacé ensemble.
    this.stage = new Konva.Stage({ container: conteneur, width: this.zone.clientWidth || 800, height: this.zone.clientHeight || 600 });
    this.calque = new Konva.Layer();
    this.stage.add(this.calque);
    this.monde = new Konva.Group();
    this.fondCadre = new Konva.Rect({ fill: "#ffffff", name: "fond" });
    this.contourCadre = new Konva.Rect({ stroke: ACCENT, strokeWidth: 1.5, dash: [8, 5], strokeScaleEnabled: false, listening: false, name: "contour" });
    this.monde.add(this.fondCadre, new Konva.Image({ image, width: this.l, height: this.h, name: "fond" }));
    this.groupeFormes = new Konva.Group();
    this.groupePoignees = new Konva.Group();
    this.lasso = new Konva.Rect({ visible: false, fill: "rgba(255,138,31,0.08)", stroke: ACCENT, dash: [6, 4], strokeScaleEnabled: false, listening: false });
    this.monde.add(this.groupeFormes, this.lasso, this.contourCadre);
    this.poigneesCadre = new Konva.Transformer({
      rotateEnabled: false,
      flipEnabled: false,
      ignoreStroke: true,
      keepRatio: false,
      borderStroke: ACCENT,
      borderStrokeWidth: 2,
      anchorStroke: ACCENT,
      anchorFill: "#ffffff",
      anchorSize: 13,
      anchorCornerRadius: 3,
      boundBoxFunc: (vieux, neuf) => (Math.abs(neuf.width) < 30 || Math.abs(neuf.height) < 30 ? vieux : neuf),
    });
    this.poigneesCadre.on("transformend", () => this.finCadre());
    this.transformateur = new Konva.Transformer({
      rotateEnabled: false,
      flipEnabled: false,
      ignoreStroke: true,
      borderStroke: ACCENT,
      borderStrokeWidth: 1.5,
      anchorStroke: ACCENT,
      anchorFill: "#ffffff",
      anchorSize: 10,
      anchorCornerRadius: 3,
      padding: 4,
      keepRatio: false,
      boundBoxFunc: (vieux, neuf) => (Math.abs(neuf.width) < 8 || Math.abs(neuf.height) < 8 ? vieux : neuf),
    });
    this.calque.add(this.monde, this.transformateur, this.groupePoignees, this.poigneesCadre);
    this.transformateur.on("transformend", () => this.finTransformation());

    // Brouillon laissé la dernière fois (fermé sans enregistrer) : on le reprend.
    const brouillon = cle ? lireBrouillon(cle) : null;
    if (brouillon && this.figer(brouillon.formes as Forme[]) !== this.initial) {
      this.formes = brouillon.formes as Forme[];
      this.montrerBandeau();
    }
    this.historique = [this.figer()];

    this.ecouter();
    this.observateur = new ResizeObserver(() => this.redimensionner());
    this.observateur.observe(this.zone);
    this.redimensionner(true);
    this.choisirCouleur(this.couleur);
    this.choisirNiveau(1);
    this.choisirOutil("crayon");
  }

  // --- Interface -------------------------------------------------------------------------

  private bouton(classe: string, html: string, titre: string, action: () => void) {
    const b = element("button", classe);
    b.type = "button";
    b.innerHTML = html;
    b.title = titre;
    // Le bouton ne garde pas le focus : le clavier reste aux raccourcis de l'éditeur.
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", (e) => {
      e.preventDefault();
      action();
    });
    return b;
  }

  private montrerBandeau() {
    this.bandeau.hidden = false;
    const abandon = element("button", "annoter-lien", "Revenir à la version enregistrée");
    abandon.type = "button";
    abandon.addEventListener("click", () => {
      if (this.cle) effacerBrouillon(this.cle);
      this.formes = this.degeler(this.initial);
      this.choisis.clear();
      this.valider();
      this.redessiner();
      this.bandeau.hidden = true;
    });
    this.bandeau.replaceChildren(element("span", "", "Brouillon repris"), abandon);
  }

  private choisirOutil(o: Outil) {
    this.modeCadre = false;
    this.terminerSaisie();
    this.annulerTrace();
    this.outil = o;
    if (o !== "selection") this.choisis.clear();
    for (const [k, b] of this.boutonsOutils) {
      b.classList.toggle("actif", k === o);
      b.setAttribute("aria-pressed", String(k === o));
    }
    this.curseur();
    this.aide.textContent =
      o === "selection"
        ? "Touchez une annotation pour la choisir, la déplacer ou la redimensionner · Suppr : effacer · glisser dans le vide : en choisir plusieurs · double-clic sur un texte : le modifier · Ctrl+V : coller une image"
        : o === "bulle"
          ? "Touchez l'endroit à désigner, glissez jusqu'à la place de la bulle, puis écrivez · Échap : sélection"
          : o === "texte"
            ? "Touchez l'image pour écrire · Entrée : valider · Maj+Entrée : nouvelle ligne · Échap : sélection"
            : "Dessinez sur l'image · Maj : droit ou carré · Échap : sélection · Ctrl+Z : annuler";
    this.redessiner();
  }

  private curseur() {
    const o = this.outil;
    this.stage.container().style.cursor = this.espace ? "grab" : o === "selection" ? "default" : o === "texte" ? "text" : "crosshair";
  }

  private choisirCouleur(c: string) {
    this.couleur = c;
    this.pastilles.forEach((b, i) => b.classList.toggle("actif", COULEURS[i] === c));
    if (this.choisis.size) {
      for (const f of this.formesChoisies()) f.couleur = c;
      this.valider();
      this.redessiner();
    }
  }

  private choisirNiveau(i: number) {
    this.niveau = i;
    this.epaisseurs.forEach((b, k) => b.classList.toggle("actif", k === i));
    if (this.choisis.size) {
      for (const f of this.formesChoisies()) {
        f.ep = EPAISSEURS[i] * this.u;
        if (f.t === "texte" || f.t === "bulle") f.taille = TAILLES[i] * this.u;
      }
      this.valider();
      this.redessiner();
    }
  }

  private majBoutons() {
    this.btnAnnuler.disabled = this.position <= 0 && !this.saisie;
    this.btnRetablir.disabled = this.position >= this.historique.length - 1;
    this.btnSupprimer.disabled = this.choisis.size === 0;
  }

  // --- Vue : zoom et déplacement -------------------------------------------------------------

  private redimensionner(ajuster = false) {
    const w = this.zone.clientWidth;
    const h = this.zone.clientHeight;
    if (!w || !h) return;
    this.stage.size({ width: w, height: h });
    if (ajuster) this.ajuster();
    else this.apresZoom();
  }

  private ajuster() {
    const w = this.stage.width();
    const h = this.stage.height();
    const c = this.cadre();
    const s = Math.min((w - 24) / c.l, (h - 24) / c.h);
    this.monde.scale({ x: s, y: s });
    this.monde.position({ x: (w - c.l * s) / 2 - c.x * s, y: (h - c.h * s) / 2 - c.y * s });
    this.apresZoom();
  }

  private zoomer(facteur: number, centre: { x: number; y: number }) {
    const ancien = this.monde.scaleX();
    const base = Math.min(this.stage.width() / this.l, this.stage.height() / this.h);
    const s = Math.min(Math.max(ancien * facteur, base * 0.3), base * 12);
    const p = this.monde.position();
    const m = { x: (centre.x - p.x) / ancien, y: (centre.y - p.y) / ancien };
    this.monde.scale({ x: s, y: s });
    this.monde.position({ x: centre.x - m.x * s, y: centre.y - m.y * s });
    this.apresZoom();
  }

  /** Les traits fins se touchent aussi facilement quel que soit le zoom. */
  private apresZoom() {
    const s = this.monde.scaleX() || 1;
    this.groupeFormes.find("Line, Arrow").forEach((n) => (n as Konva.Line).hitStrokeWidth(Math.max((n as Konva.Line).strokeWidth(), 16 / s)));
    this.majPoignees();
    if (this.saisie) this.placerSaisie();
    this.calque.batchDraw();
  }

  /** Position dans l'image d'un point de la scène. */
  private versImage(p: { x: number; y: number }) {
    const s = this.monde.scaleX();
    const o = this.monde.position();
    return { x: (p.x - o.x) / s, y: (p.y - o.y) / s };
  }

  // --- Formes : modèle → dessin ----------------------------------------------------------

  private formesChoisies() {
    return this.formes.filter((f) => this.choisis.has(f.id));
  }

  private noeud(f: Forme): Konva.Shape | Konva.Group {
    const ecoute = this.outil === "selection";
    const commun = { id: f.id, name: "forme", listening: ecoute, draggable: ecoute };
    const clic = Math.max(f.ep, 16 / (this.monde.scaleX() || 1));
    switch (f.t) {
      case "crayon":
        return new Konva.Line({ ...commun, points: f.pts, stroke: f.couleur, strokeWidth: f.ep, tension: 0.35, lineCap: "round", lineJoin: "round", hitStrokeWidth: clic });
      case "trait":
        return new Konva.Line({ ...commun, points: f.pts, stroke: f.couleur, strokeWidth: f.ep, lineCap: "round", hitStrokeWidth: clic });
      case "fleche":
        return new Konva.Arrow({
          ...commun,
          points: f.pts,
          stroke: f.couleur,
          fill: f.couleur,
          strokeWidth: f.ep,
          pointerLength: f.ep * 3.4,
          pointerWidth: f.ep * 3.2,
          lineCap: "round",
          lineJoin: "round",
          hitStrokeWidth: clic,
        });
      case "cadre":
        return new Konva.Rect({ ...commun, x: f.x, y: f.y, width: f.l, height: f.h, stroke: f.couleur, strokeWidth: f.ep, fill: TRANSPARENT, cornerRadius: f.ep });
      case "ellipse":
        return new Konva.Ellipse({ ...commun, x: f.x + f.l / 2, y: f.y + f.h / 2, radiusX: f.l / 2, radiusY: f.h / 2, stroke: f.couleur, strokeWidth: f.ep, fill: TRANSPARENT });
      case "nuage":
        return new Konva.Shape({
          ...commun,
          x: f.x,
          y: f.y,
          width: f.l,
          height: f.h,
          stroke: f.couleur,
          strokeWidth: f.ep,
          fill: TRANSPARENT,
          lineJoin: "round",
          arc: 16 * this.u,
          sceneFunc: dessinerNuage,
        });
      case "texte":
        return new Konva.Text({
          ...commun,
          x: f.x,
          y: f.y,
          text: f.texte || " ",
          fontSize: f.taille,
          fontFamily: POLICE,
          fontStyle: "bold",
          lineHeight: 1.18,
          fill: f.couleur,
          // Liseré clair (ou foncé pour un texte blanc) : lisible sur n'importe quel fond.
          stroke: f.couleur === "#ffffff" ? "#1b1f24" : "#ffffff",
          strokeWidth: f.taille * 0.16,
          fillAfterStrokeEnabled: true,
          width: f.larg,
          wrap: "word",
        });
      case "bulle":
        return this.groupeBulle(f, commun);
      case "zone":
        return new Konva.Group({ id: f.id, listening: false });
      case "image":
        return new Konva.Image({ ...commun, x: f.x, y: f.y, width: f.l, height: f.h, image: this.imageDe(f.src) });
    }
  }

  private mesureBulle(f: Bulle) {
    const texte = new Konva.Text({
      text: f.texte || " ",
      fontSize: f.taille,
      fontFamily: POLICE,
      fontStyle: "600",
      lineHeight: 1.2,
      padding: f.taille * 0.5,
      fill: "#1b232d",
      wrap: "word",
      name: "texte-bulle",
    });
    const max = Math.max(this.l * 0.42, f.taille * 8);
    if (f.larg) texte.width(f.larg);
    else if (texte.width() > max) texte.width(max);
    return texte;
  }

  private groupeBulle(f: Bulle, commun: Konva.ContainerConfig) {
    const g = new Konva.Group({ ...commun, x: f.x, y: f.y });
    const texte = this.mesureBulle(f);
    const w = texte.width();
    const h = texte.height();
    const fleche = new Konva.Arrow({
      points: this.pointsBulle(f, w, h, f.x, f.y),
      stroke: f.couleur,
      fill: f.couleur,
      strokeWidth: f.ep,
      pointerLength: f.ep * 3.2,
      pointerWidth: f.ep * 3,
      lineCap: "round",
      name: "fleche-bulle",
      hitStrokeWidth: Math.max(f.ep, 16 / (this.monde.scaleX() || 1)),
    });
    const cadre = new Konva.Rect({
      width: w,
      height: h,
      fill: "#ffffff",
      stroke: f.couleur,
      strokeWidth: Math.max(1, f.ep * 0.7),
      cornerRadius: Math.min(f.taille * 0.5, h / 2),
      shadowColor: "rgba(0,0,0,0.3)",
      shadowBlur: f.ep * 2.5,
      shadowOffsetY: f.ep * 0.6,
      name: "cadre-bulle",
    });
    g.add(fleche, cadre, texte);
    g.setAttr("taille", { w, h });
    return g;
  }

  /** Flèche d'une bulle placée en (x, y) : du bord de la bulle à la pointe (fixe). */
  private pointsBulle(f: Bulle, w: number, h: number, x: number, y: number) {
    const a = ancreBulle(x, y, w, h, f.px, f.py);
    return [a.x - x, a.y - y, f.px - x, f.py - y];
  }

  private noeudDe(id: string) {
    return this.groupeFormes.getChildren().find((n) => n.id() === id) ?? null;
  }

  private redessiner() {
    this.groupeFormes.destroyChildren();
    for (const f of this.formes) {
      if (f.t === "zone") continue;
      const n = this.noeud(f);
      this.brancher(n, f);
      this.groupeFormes.add(n);
      if (this.saisie?.forme.id === f.id) this.cacherTexte(n);
    }
    this.majCadre();
    this.majSelection();
  }

  // --- Cadre de l'image rendue -----------------------------------------------------------

  /**
   * Cadre de l'image enregistrée : celui choisi à la main, sinon l'image d'origine agrandie
   * pour contenir toutes les annotations (une image collée à côté, par exemple).
   */
  private cadre(): { x: number; y: number; l: number; h: number } {
    const z = this.formes.find((f) => f.t === "zone") as Zone | undefined;
    if (z) return { x: z.x, y: z.y, l: z.l, h: z.h };
    let x1 = 0;
    let y1 = 0;
    let x2 = this.l;
    let y2 = this.h;
    for (const n of this.groupeFormes.getChildren()) {
      if (!n.visible()) continue;
      const r = n.getClientRect({ relativeTo: this.monde, skipShadow: true });
      if (!r.width && !r.height) continue;
      x1 = Math.min(x1, r.x);
      y1 = Math.min(y1, r.y);
      x2 = Math.max(x2, r.x + r.width);
      y2 = Math.max(y2, r.y + r.height);
    }
    // Garde-fou : pas plus de trois fois l'image de chaque côté.
    x1 = Math.max(Math.floor(x1), -3 * this.l);
    y1 = Math.max(Math.floor(y1), -3 * this.h);
    x2 = Math.min(Math.ceil(x2), 4 * this.l);
    y2 = Math.min(Math.ceil(y2), 4 * this.h);
    return { x: x1, y: y1, l: x2 - x1, h: y2 - y1 };
  }

  private majCadre() {
    const c = this.cadre();
    const pareil = c.x === 0 && c.y === 0 && c.l === this.l && c.h === this.h;
    this.fondCadre.setAttrs({ x: c.x, y: c.y, width: c.l, height: c.h });
    this.contourCadre.setAttrs({ x: c.x, y: c.y, width: c.l, height: c.h, scaleX: 1, scaleY: 1, visible: !pareil || this.modeCadre, listening: this.modeCadre });
    this.poigneesCadre.nodes(this.modeCadre ? [this.contourCadre] : []);
    this.btnCadre.classList.toggle("actif", this.modeCadre);
  }

  /** Mode « Cadre » : poignées sur le cadre de l'image, pour l'agrandir ou la rogner. */
  private basculerCadre() {
    if (this.modeCadre) return this.choisirOutil("selection");
    this.choisirOutil("selection");
    this.choisis.clear();
    this.modeCadre = true;
    this.aide.textContent = "Tirez les poignées pour agrandir ou rogner l'image · double-clic : cadre automatique · Échap : terminer";
    this.redessiner();
  }

  private finCadre() {
    const n = this.contourCadre;
    const x = Math.round(n.x());
    const y = Math.round(n.y());
    const l = Math.max(30, Math.round(n.width() * Math.abs(n.scaleX())));
    const h = Math.max(30, Math.round(n.height() * Math.abs(n.scaleY())));
    this.formes = this.formes.filter((f) => f.t !== "zone");
    this.formes.push({ id: nouvelId(), t: "zone", couleur: "", ep: 0, x, y, l, h });
    this.valider();
    this.redessiner();
  }

  private cadreAutomatique() {
    if (!this.formes.some((f) => f.t === "zone")) return;
    this.formes = this.formes.filter((f) => f.t !== "zone");
    this.valider();
    this.redessiner();
  }

  /** Remplace le dessin d'une seule forme (saisie de texte en cours). */
  private remplacer(f: Forme) {
    const ancien = this.noeudDe(f.id);
    const n = this.noeud(f);
    this.brancher(n, f);
    this.groupeFormes.add(n);
    if (ancien) {
      n.zIndex(ancien.zIndex());
      ancien.destroy();
    }
    if (this.saisie?.forme.id === f.id) this.cacherTexte(n);
    this.majSelection();
  }

  private cacherTexte(n: Konva.Node) {
    if (n instanceof Konva.Text) n.opacity(0);
    else (n as Konva.Group).findOne(".texte-bulle")?.opacity(0);
  }

  /** Événements d'une forme : déplacement (avec toute la sélection), double-clic. */
  private brancher(n: Konva.Node, f: Forme) {
    n.on("dragstart", (e) => {
      if (!this.choisis.has(f.id)) {
        if (!(e.evt as MouseEvent | undefined)?.shiftKey) this.choisis.clear();
        this.choisis.add(f.id);
        this.majSelection();
      }
      const depart = new Map<string, { x: number; y: number }>();
      for (const id of this.choisis) {
        const m = this.noeudDe(id);
        if (m) depart.set(id, m.position());
      }
      this.deplacement = { ids: [...this.choisis], depart };
      this.groupePoignees.visible(false);
    });
    n.on("dragmove", () => {
      const d = this.deplacement;
      if (!d) return;
      const p0 = d.depart.get(f.id);
      if (!p0) return;
      const dx = n.x() - p0.x;
      const dy = n.y() - p0.y;
      for (const id of d.ids) {
        const m = this.noeudDe(id);
        const p = d.depart.get(id);
        if (!m || !p) continue;
        if (m !== n) m.position({ x: p.x + dx, y: p.y + dy });
        // Bulle : la pointe reste où elle est, la flèche suit la bulle.
        const fm = this.formes.find((x) => x.id === id);
        if (fm?.t === "bulle") {
          const t = m.getAttr("taille") as { w: number; h: number };
          (m as Konva.Group).findOne<Konva.Arrow>(".fleche-bulle")?.points(this.pointsBulle(fm, t.w, t.h, m.x(), m.y()));
        }
      }
    });
    n.on("dragend", () => {
      const d = this.deplacement;
      this.deplacement = null;
      this.groupePoignees.visible(true);
      if (!d) return;
      for (const id of d.ids) {
        const m = this.noeudDe(id);
        const fm = this.formes.find((x) => x.id === id);
        if (m && fm) this.fixerPosition(fm, m);
      }
      this.valider();
      this.redessiner();
    });
    n.on("dblclick dbltap", () => {
      if (this.outil === "selection" && (f.t === "texte" || f.t === "bulle")) this.ouvrirSaisie(f);
    });
  }

  /** Reporte dans le modèle la position d'un dessin déplacé. */
  private fixerPosition(f: Forme, n: Konva.Node) {
    if ("pts" in f) {
      const dx = n.x();
      const dy = n.y();
      f.pts = f.pts.map((v, i) => arrondi(v + (i % 2 ? dy : dx)));
    } else if (f.t === "ellipse") {
      f.x = n.x() - f.l / 2;
      f.y = n.y() - f.h / 2;
    } else {
      f.x = n.x();
      f.y = n.y();
    }
  }

  /** Fin d'un redimensionnement : l'échelle est intégrée aux dimensions de la forme. */
  private finTransformation() {
    for (const n of this.transformateur.nodes()) {
      const f = this.formes.find((x) => x.id === n.id());
      if (!f) continue;
      const sx = Math.abs(n.scaleX());
      const sy = Math.abs(n.scaleY());
      if ("pts" in f) {
        const t = n.getTransform();
        const pts: number[] = [];
        for (let i = 0; i + 1 < f.pts.length; i += 2) {
          const p = t.point({ x: f.pts[i], y: f.pts[i + 1] });
          pts.push(arrondi(p.x), arrondi(p.y));
        }
        f.pts = pts;
      } else if (f.t === "cadre" || f.t === "nuage" || f.t === "image") {
        f.x = n.x();
        f.y = n.y();
        f.l = Math.max(4, f.l * sx);
        f.h = Math.max(4, f.h * sy);
      } else if (f.t === "ellipse") {
        f.l = Math.max(4, f.l * sx);
        f.h = Math.max(4, f.h * sy);
        f.x = n.x() - f.l / 2;
        f.y = n.y() - f.h / 2;
      } else if (f.t === "texte") {
        f.x = n.x();
        f.y = n.y();
        f.taille = Math.max(6, f.taille * sy);
        if (f.larg) f.larg *= sx;
      } else {
        f.x = n.x();
        f.y = n.y();
      }
    }
    this.valider();
    this.redessiner();
  }

  // --- Sélection et poignées -------------------------------------------------------------

  private majSelection() {
    for (const id of [...this.choisis]) if (!this.formes.some((f) => f.id === id)) this.choisis.delete(id);
    const noeuds = [...this.choisis].map((id) => this.noeudDe(id)).filter((n) => !!n) as Konva.Node[];
    const seule = this.choisis.size === 1 ? this.formesChoisies()[0] : null;
    const sansCadre = !!seule && (seule.t === "trait" || seule.t === "fleche");
    this.transformateur.nodes(this.outil === "selection" && !this.saisie && !sansCadre ? noeuds : []);
    this.transformateur.resizeEnabled(!this.formesChoisies().some((f) => f.t === "bulle"));
    const proportions = seule?.t === "texte" || seule?.t === "image";
    this.transformateur.keepRatio(proportions);
    this.transformateur.enabledAnchors(
      proportions
        ? ["top-left", "top-right", "bottom-left", "bottom-right"]
        : ["top-left", "top-center", "top-right", "middle-right", "middle-left", "bottom-left", "bottom-center", "bottom-right"],
    );
    this.majPoignees();
    this.majBoutons();
    this.calque.batchDraw();
  }

  /** Poignées d'extrémités (trait, flèche) et de pointe (bulle), en coordonnées de la scène. */
  private majPoignees() {
    this.groupePoignees.destroyChildren();
    if (this.outil !== "selection" || this.choisis.size !== 1 || this.saisie) return;
    const f = this.formesChoisies()[0];
    if (!f) return;
    const points: { x: number; y: number; regler: (x: number, y: number) => void }[] = [];
    if (f.t === "trait" || f.t === "fleche") {
      points.push({ x: f.pts[0], y: f.pts[1], regler: (x, y) => ((f.pts[0] = x), (f.pts[1] = y)) });
      points.push({ x: f.pts[2], y: f.pts[3], regler: (x, y) => ((f.pts[2] = x), (f.pts[3] = y)) });
    } else if (f.t === "bulle") {
      points.push({ x: f.px, y: f.py, regler: (x, y) => ((f.px = x), (f.py = y)) });
    }
    const s = this.monde.scaleX();
    const o = this.monde.position();
    for (const p of points) {
      const c = new Konva.Circle({
        x: o.x + p.x * s,
        y: o.y + p.y * s,
        radius: 7,
        fill: "#ffffff",
        stroke: ACCENT,
        strokeWidth: 2.5,
        draggable: true,
        hitStrokeWidth: 16,
        name: "poignee",
      });
      c.on("mouseenter", () => (this.stage.container().style.cursor = "move"));
      c.on("mouseleave", () => this.curseur());
      c.on("dragmove", () => {
        const q = this.versImage(c.position());
        p.regler(arrondi(q.x), arrondi(q.y));
        const n = this.noeudDe(f.id);
        if (!n) return;
        if (f.t === "bulle") {
          const t = n.getAttr("taille") as { w: number; h: number };
          (n as Konva.Group).findOne<Konva.Arrow>(".fleche-bulle")?.points(this.pointsBulle(f, t.w, t.h, n.x(), n.y()));
        } else if ("pts" in f) (n as Konva.Line).points([...f.pts]);
        this.calque.batchDraw();
      });
      c.on("dragend", () => {
        this.valider();
        this.redessiner();
      });
      this.groupePoignees.add(c);
    }
  }

  private supprimerChoisis() {
    if (!this.choisis.size) return;
    this.formes = this.formes.filter((f) => !this.choisis.has(f.id));
    this.choisis.clear();
    this.valider();
    this.redessiner();
  }

  // --- Historique et brouillon -----------------------------------------------------------

  private valider() {
    const j = this.figer();
    if (j !== this.historique[this.position]) {
      this.historique = this.historique.slice(0, this.position + 1);
      this.historique.push(j);
      if (this.historique.length > 150) this.historique.shift();
      this.position = this.historique.length - 1;
      this.garderBrouillon(j);
    }
    this.majBoutons();
  }

  private garderBrouillon(j: string) {
    if (!this.cle) return;
    if (j === this.initial) effacerBrouillon(this.cle);
    else ecrireBrouillon(this.cle, this.formes);
  }

  private allerA(position: number) {
    this.annulerTrace();
    if (position < 0 || position >= this.historique.length) return;
    this.position = position;
    this.formes = this.degeler(this.historique[position]);
    this.choisis.clear();
    this.garderBrouillon(this.historique[position]);
    this.redessiner();
    this.majBoutons();
  }

  private annuler() {
    // Texte en cours d'écriture : Ctrl+Z l'abandonne d'abord.
    if (this.saisie) {
      this.terminerSaisie();
      return;
    }
    this.allerA(this.position - 1);
  }

  private retablir() {
    this.terminerSaisie();
    this.allerA(this.position + 1);
  }

  // --- Pointeur : dessin, sélection, zoom et déplacement ------------------------------------

  private ecouter() {
    const stage = this.stage;
    stage.on("wheel", (e) => {
      e.evt.preventDefault();
      const p = stage.getPointerPosition();
      if (!p) return;
      // Pavé tactile à deux doigts : déplace ; molette ou pincement (Ctrl) : zoom.
      const pave = !e.evt.ctrlKey && e.evt.deltaMode === 0 && Math.abs(e.evt.deltaY) < 40 && Math.abs(e.evt.deltaX) > 0;
      if (pave) {
        this.monde.position({ x: this.monde.x() - e.evt.deltaX, y: this.monde.y() - e.evt.deltaY });
        this.apresZoom();
        return;
      }
      this.zoomer(Math.exp(-e.evt.deltaY * (e.evt.ctrlKey ? 0.01 : 0.0015)), p);
    });

    stage.on("pointerdown", (e) => {
      const evt = e.evt as PointerEvent;
      this.pointeurs.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
      // Deux doigts : zoom et déplacement ; le trait commencé est abandonné.
      if (this.pointeurs.size === 2) {
        this.annulerTrace();
        this.selectionRect = null;
        this.lasso.visible(false);
        const [a, b] = [...this.pointeurs.values()];
        const r = stage.container().getBoundingClientRect();
        this.pincement = {
          d: Math.hypot(a.x - b.x, a.y - b.y),
          c: { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top },
          echelle: this.monde.scaleX(),
          pos: this.monde.position(),
        };
        return;
      }
      if (this.pointeurs.size > 2) return;
      const p = stage.getPointerPosition();
      if (!p) return;
      const cible = e.target;
      if (cible.hasName("poignee") || cible.getParent() instanceof Konva.Transformer) return;
      // Déplacer la vue : clic du milieu, ou Espace enfoncée.
      if (evt.button === 1 || this.espace) {
        evt.preventDefault();
        this.glisse = { x: p.x, y: p.y, pos: this.monde.position() };
        return;
      }
      // Mode « Cadre » : hors des poignées, on déplace seulement la vue.
      if (this.modeCadre) {
        this.glisse = { x: p.x, y: p.y, pos: this.monde.position() };
        return;
      }
      if (this.saisie) {
        const dedans = this.formeDe(cible)?.id === this.saisie.forme.id;
        this.terminerSaisie();
        if (dedans || this.outil === "texte" || this.outil === "bulle") return;
      }
      const q = this.versImage(p);
      if (this.outil === "selection") {
        const f = this.formeDe(cible);
        if (f) {
          if (evt.shiftKey) {
            if (this.choisis.has(f.id)) this.choisis.delete(f.id);
            else this.choisis.add(f.id);
          } else if (!this.choisis.has(f.id)) {
            this.choisis.clear();
            this.choisis.add(f.id);
          }
          this.majSelection();
          return;
        }
        if (!evt.shiftKey) this.choisis.clear();
        this.majSelection();
        // Dans le vide : au doigt, on déplace la vue ; à la souris, on choisit par un cadre.
        if (evt.pointerType === "touch") this.glisse = { x: p.x, y: p.y, pos: this.monde.position() };
        else {
          this.selectionRect = q;
          this.lasso.setAttrs({ x: q.x, y: q.y, width: 0, height: 0, visible: true });
        }
        return;
      }
      if (this.outil === "texte") {
        const taille = TAILLES[this.niveau] * this.u;
        const f: Texte = { id: nouvelId(), t: "texte", couleur: this.couleur, ep: EPAISSEURS[this.niveau] * this.u, x: q.x, y: q.y - taille * 0.6, texte: "", taille };
        this.formes.push(f);
        this.redessiner();
        this.ouvrirSaisie(f);
        return;
      }
      this.commencerTrace(q);
    });

    stage.on("pointermove", (e) => {
      const evt = e.evt as PointerEvent;
      if (this.pointeurs.has(evt.pointerId)) this.pointeurs.set(evt.pointerId, { x: evt.clientX, y: evt.clientY });
      if (this.pincement && this.pointeurs.size >= 2) {
        const [a, b] = [...this.pointeurs.values()];
        const r = stage.container().getBoundingClientRect();
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const c = { x: (a.x + b.x) / 2 - r.left, y: (a.y + b.y) / 2 - r.top };
        const pz = this.pincement;
        const s = Math.min(Math.max((pz.echelle * d) / (pz.d || 1), 0.02), 50);
        const m = { x: (pz.c.x - pz.pos.x) / pz.echelle, y: (pz.c.y - pz.pos.y) / pz.echelle };
        this.monde.scale({ x: s, y: s });
        this.monde.position({ x: c.x - m.x * s, y: c.y - m.y * s });
        this.apresZoom();
        return;
      }
      const p = stage.getPointerPosition();
      if (!p) return;
      if (this.glisse) {
        this.monde.position({ x: this.glisse.pos.x + p.x - this.glisse.x, y: this.glisse.pos.y + p.y - this.glisse.y });
        this.apresZoom();
        return;
      }
      const q = this.versImage(p);
      if (this.selectionRect) {
        const a = this.selectionRect;
        this.lasso.setAttrs({ x: Math.min(a.x, q.x), y: Math.min(a.y, q.y), width: Math.abs(q.x - a.x), height: Math.abs(q.y - a.y) });
        this.calque.batchDraw();
        return;
      }
      if (this.enCours) this.poursuivreTrace(q, evt.shiftKey);
    });

    stage.on("pointerup pointercancel", (e) => this.relacher(e.evt as PointerEvent));
    stage.on("dblclick dbltap", () => this.modeCadre && this.cadreAutomatique());
    window.addEventListener("pointerup", this.relacheDehors);
    window.addEventListener("keydown", this.clavier, true);
    window.addEventListener("keyup", this.clavierHaut, true);
    window.addEventListener("paste", this.coller, true);
    this.zone.addEventListener("dragover", (e) => e.preventDefault());
    this.zone.addEventListener("drop", (e) => {
      e.preventDefault();
      void this.insererImages([...(e.dataTransfer?.files ?? [])]);
    });
  }

  private relacher(evt: PointerEvent) {
    this.pointeurs.delete(evt.pointerId);
    if (this.pincement) {
      if (this.pointeurs.size < 2) this.pincement = null;
      return;
    }
    if (this.glisse) {
      this.glisse = null;
      return;
    }
    if (this.selectionRect) {
      const boite = this.lasso.getClientRect();
      this.lasso.visible(false);
      this.selectionRect = null;
      if (boite.width > 3 || boite.height > 3)
        for (const n of this.groupeFormes.getChildren()) if (Konva.Util.haveIntersection(boite, n.getClientRect())) this.choisis.add(n.id());
      this.majSelection();
      return;
    }
    if (this.enCours) this.finirTrace();
  }

  /** Pointeur relâché hors de la scène (trait tiré jusqu'au bord) : le geste se termine. */
  private relacheDehors = (e: PointerEvent) => {
    if (this.stage.container().contains(e.target as Node)) return;
    if (this.enCours || this.glisse || this.selectionRect || this.pincement) this.relacher(e);
  };

  private formeDe(n: Konva.Node | null): Forme | null {
    let x: Konva.Node | null = n;
    while (x && !x.hasName("forme")) x = x.getParent();
    const id = x?.id();
    return id ? (this.formes.find((f) => f.id === id) ?? null) : null;
  }

  private commencerTrace(q: { x: number; y: number }) {
    const ep = EPAISSEURS[this.niveau] * this.u;
    const base = { id: nouvelId(), couleur: this.couleur, ep };
    let f: Forme;
    if (this.outil === "crayon") f = { ...base, t: "crayon", pts: [arrondi(q.x), arrondi(q.y), arrondi(q.x) + 0.1, arrondi(q.y)] };
    else if (this.outil === "fleche" || this.outil === "trait") f = { ...base, t: this.outil, pts: [q.x, q.y, q.x, q.y] };
    else if (this.outil === "bulle") f = { ...base, t: "bulle", x: q.x, y: q.y, texte: "", taille: TAILLES[this.niveau] * this.u, px: q.x, py: q.y };
    else f = { ...base, t: this.outil as "cadre" | "ellipse" | "nuage", x: q.x, y: q.y, l: 0, h: 0 };
    const n = this.noeud(f);
    n.listening(false);
    if (f.t === "bulle") n.visible(false);
    this.groupeFormes.add(n);
    this.enCours = { forme: f, noeud: n, depart: q };
    this.calque.batchDraw();
  }

  private poursuivreTrace(q: { x: number; y: number }, droit: boolean) {
    const c = this.enCours!;
    const f = c.forme;
    const d = c.depart;
    const s = this.monde.scaleX();
    if (f.t === "crayon") {
      const n = f.pts.length;
      // Points espacés d'au moins 1,5 pixel à l'écran : trait lisse et léger.
      if (Math.hypot(q.x - f.pts[n - 2], q.y - f.pts[n - 1]) * s < 1.5) return;
      if (f.pts.length === 4 && f.pts[2] === arrondi(f.pts[0] + 0.1)) f.pts.splice(2, 2);
      f.pts.push(arrondi(q.x), arrondi(q.y));
      (c.noeud as Konva.Line).points(f.pts);
    } else if (f.t === "fleche" || f.t === "trait") {
      let x = q.x;
      let y = q.y;
      if (droit) {
        // Maj : angle arrondi au multiple de 15° le plus proche.
        const a = Math.round(Math.atan2(y - d.y, x - d.x) / (Math.PI / 12)) * (Math.PI / 12);
        const r = Math.hypot(x - d.x, y - d.y);
        x = d.x + Math.cos(a) * r;
        y = d.y + Math.sin(a) * r;
      }
      f.pts = [arrondi(d.x), arrondi(d.y), arrondi(x), arrondi(y)];
      (c.noeud as Konva.Line).points(f.pts);
    } else if (f.t === "bulle") {
      // Aperçu : la bulle suit le pointeur, la pointe reste au point de départ.
      if (Math.hypot(q.x - d.x, q.y - d.y) * s > 6) {
        f.x = q.x;
        f.y = q.y;
        const neuf = this.noeud({ ...f, texte: "…" });
        neuf.listening(false);
        c.noeud.destroy();
        this.groupeFormes.add(neuf);
        c.noeud = neuf;
      }
    } else if (f.t === "cadre" || f.t === "ellipse" || f.t === "nuage") {
      let w = q.x - d.x;
      let h = q.y - d.y;
      if (droit) {
        const m = Math.max(Math.abs(w), Math.abs(h));
        w = Math.sign(w || 1) * m;
        h = Math.sign(h || 1) * m;
      }
      f.x = Math.min(d.x, d.x + w);
      f.y = Math.min(d.y, d.y + h);
      f.l = Math.abs(w);
      f.h = Math.abs(h);
      if (f.t === "ellipse") c.noeud.setAttrs({ x: f.x + f.l / 2, y: f.y + f.h / 2, radiusX: f.l / 2, radiusY: f.h / 2 });
      else c.noeud.setAttrs({ x: f.x, y: f.y, width: f.l, height: f.h });
    }
    this.calque.batchDraw();
  }

  private finirTrace() {
    const c = this.enCours;
    if (!c) return;
    this.enCours = null;
    c.noeud.destroy();
    const f = c.forme;
    const s = this.monde.scaleX();
    if (f.t === "fleche" || f.t === "trait") {
      if (Math.hypot(f.pts[2] - f.pts[0], f.pts[3] - f.pts[1]) * s < 4) {
        this.calque.batchDraw();
        return;
      }
    } else if (f.t === "cadre" || f.t === "ellipse" || f.t === "nuage") {
      if (f.l * s < 4 && f.h * s < 4) {
        // Simple toucher : forme de taille par défaut, centrée sur le point.
        const t = 70 * this.u;
        f.x -= t / 2;
        f.y -= t / 2;
        f.l = f.h = t;
      }
    } else if (f.t === "bulle") {
      // La bulle se place du côté du glissement, sans couvrir la pointe ;
      // simple toucher : en haut à droite du point désigné.
      const glisse = Math.hypot(f.x - f.px, f.y - f.py) * s > 6;
      const mesure = this.mesureBulle({ ...f, texte: "Texte…" });
      const w = mesure.width();
      const h = mesure.height();
      if (glisse) {
        f.x = f.x >= f.px ? f.x : f.x - w;
        f.y = f.y >= f.py ? f.y : f.y - h;
      } else {
        f.x = f.px + 40 * this.u;
        f.y = f.py - 40 * this.u - h;
      }
    }
    this.formes.push(f);
    if (f.t === "bulle") {
      this.redessiner();
      this.ouvrirSaisie(f);
      return;
    }
    this.valider();
    this.redessiner();
  }

  private annulerTrace() {
    if (!this.enCours) return;
    this.enCours.noeud.destroy();
    this.enCours = null;
    this.calque.batchDraw();
  }

  // --- Saisie des textes (texte libre et bulle) -------------------------------------------

  private ouvrirSaisie(f: Texte | Bulle) {
    this.terminerSaisie();
    const zone = element("textarea", "annoter-saisie");
    zone.value = f.texte;
    zone.placeholder = "Écrivez…";
    zone.setAttribute("aria-label", "Texte de l'annotation");
    this.zone.append(zone);
    this.saisie = { forme: f, zone };
    this.choisis.clear();
    this.choisis.add(f.id);
    this.remplacer(f);
    this.placerSaisie();
    this.majBoutons();
    zone.addEventListener("input", () => {
      f.texte = zone.value;
      this.remplacer(f);
      this.placerSaisie();
    });
    // Le toucher qui ouvre la saisie peut reprendre le focus juste après : on le redonne.
    const debut = Date.now();
    zone.addEventListener("blur", () =>
      window.setTimeout(() => {
        if (this.saisie?.zone !== zone) return;
        if (Date.now() - debut < 400) zone.focus();
        else this.terminerSaisie();
      }, 0),
    );
    zone.focus();
    zone.setSelectionRange(zone.value.length, zone.value.length);
  }

  /** Cadre de saisie posé exactement sur le texte (même police, au zoom de la vue). */
  private placerSaisie() {
    const s = this.saisie;
    if (!s) return;
    const f = s.forme;
    const n = this.noeudDe(f.id);
    if (!n) return;
    const e = this.monde.scaleX();
    const o = this.monde.position();
    const z = s.zone;
    const marge = f.t === "bulle" ? f.taille * 0.5 : 0;
    const t = f.t === "bulle" ? (n.getAttr("taille") as { w: number; h: number }) : { w: (n as Konva.Text).width(), h: (n as Konva.Text).height() };
    z.style.left = `${o.x + (f.x + marge) * e}px`;
    z.style.top = `${o.y + (f.y + marge) * e}px`;
    z.style.width = `${Math.max(f.taille * 5, t.w - marge * 2 + f.taille) * e}px`;
    z.style.height = `${Math.max(f.taille * 1.3, t.h - marge * 2) * e}px`;
    z.style.fontSize = `${f.taille * e}px`;
    z.style.lineHeight = f.t === "bulle" ? "1.2" : "1.18";
    z.style.fontWeight = f.t === "bulle" ? "600" : "700";
    z.style.color = f.t === "bulle" ? "#1b232d" : f.couleur;
    z.classList.toggle("halo", f.t === "texte");
  }

  private terminerSaisie() {
    const s = this.saisie;
    if (!s) return;
    this.saisie = null;
    s.zone.remove();
    const f = s.forme;
    f.texte = f.texte.replace(/\s+$/, "");
    if (!f.texte.trim()) this.formes = this.formes.filter((x) => x.id !== f.id);
    this.valider();
    this.redessiner();
  }

  // --- Clavier ----------------------------------------------------------------------------

  private clavier = (e: KeyboardEvent) => {
    // Le clavier reste à l'éditeur : pas de raccourcis de la maquette en dessous.
    e.stopImmediatePropagation();
    if (this.saisie) {
      // Texte en cours : Entrée valide, Maj+Entrée va à la ligne, Échap termine ; le reste s'écrit.
      if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        this.terminerSaisie();
      } else if (e.target !== this.saisie.zone) this.saisie.zone.focus();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const t = e.key.toLowerCase();
    if (ctrl && t === "z") {
      e.preventDefault();
      if (e.shiftKey) this.retablir();
      else this.annuler();
    } else if (ctrl && t === "y") {
      e.preventDefault();
      this.retablir();
    } else if (ctrl && t === "c") {
      e.preventDefault();
      void this.copier();
    } else if (ctrl && e.key === "Enter") {
      e.preventDefault();
      this.enregistrer();
    } else if (ctrl && t === "a") {
      e.preventDefault();
      if (this.outil !== "selection") this.choisirOutil("selection");
      for (const f of this.formes) if (f.t !== "zone") this.choisis.add(f.id);
      this.majSelection();
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (this.enCours) this.annulerTrace();
      else if (this.modeCadre || this.outil !== "selection") this.choisirOutil("selection");
      else if (this.choisis.size) {
        this.choisis.clear();
        this.majSelection();
      }
    } else if ((e.key === "Delete" || e.key === "Backspace") && this.choisis.size) {
      e.preventDefault();
      this.supprimerChoisis();
    } else if (e.key === " ") {
      e.preventDefault();
      if (!this.espace) {
        this.espace = true;
        this.curseur();
      }
    } else if (e.key === "Enter" && this.choisis.size === 1) {
      const f = this.formesChoisies()[0];
      if (f.t === "texte" || f.t === "bulle") {
        e.preventDefault();
        this.ouvrirSaisie(f);
      }
    } else if (!ctrl && !e.altKey) {
      const raccourci = OUTILS.find((d) => d.touche.length === 1 && d.touche.toLowerCase() === t);
      if (raccourci) this.choisirOutil(raccourci.o);
      else if (t === "v") this.choisirOutil("selection");
      else if (t === "f" || t === "0") this.ajuster();
      else if (e.key === "+" || e.key === "=") this.zoomer(1.25, { x: this.stage.width() / 2, y: this.stage.height() / 2 });
      else if (e.key === "-") this.zoomer(0.8, { x: this.stage.width() / 2, y: this.stage.height() / 2 });
    }
  };

  private clavierHaut = (e: KeyboardEvent) => {
    e.stopImmediatePropagation();
    if (e.key === " ") {
      this.espace = false;
      this.curseur();
    }
  };

  // --- Fin ----------------------------------------------------------------------------------

  // --- Images insérées ------------------------------------------------------------------

  /** Formes en texte, pour l'historique : le contenu des images est remplacé par un repère. */
  private figer(formes: Forme[] = this.formes) {
    return JSON.stringify(formes, (cle, v) => {
      if (cle !== "src" || typeof v !== "string") return v;
      let i = this.banque.indexOf(v);
      if (i < 0) i = this.banque.push(v) - 1;
      return `@${i}`;
    });
  }

  private degeler(texte: string): Forme[] {
    return JSON.parse(texte, (cle, v) => (cle === "src" && typeof v === "string" && v.startsWith("@") ? (this.banque[+v.slice(1)] ?? "") : v));
  }

  /** Image chargée d'une forme ; pas encore prête (annotation rouverte) : redessin à l'arrivée. */
  private imageDe(src: string) {
    let img = this.chargees.get(src);
    if (!img) {
      img = new Image();
      img.onload = () => !this.fini && this.redessiner();
      img.src = src;
      this.chargees.set(src, img);
    }
    return img;
  }

  private coller = (e: ClipboardEvent) => {
    const fichiers = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!fichiers.length) return;
    e.preventDefault();
    e.stopPropagation();
    void this.insererImages(fichiers);
  };

  /** Pose des images au milieu de la vue, sélectionnées, prêtes à être déplacées. */
  private async insererImages(fichiers: File[]) {
    const images = fichiers.filter((f) => f.type.startsWith("image/"));
    if (!images.length) {
      if (fichiers.length) alerte("Ce fichier n'est pas une image.", 3000);
      return;
    }
    this.terminerSaisie();
    this.annulerTrace();
    const poses: string[] = [];
    let refus = 0;
    for (const fichier of images) {
      const prise = this.formes.reduce((n, f) => n + (f.t === "image" ? f.src.length : 0), 0);
      const place = Math.min(PLACE_IMAGE, PLACE_IMAGES - prise);
      const r = place > 12_000 ? await reduire(fichier, place) : null;
      if (this.fini) return;
      if (!r) {
        refus += 1;
        continue;
      }
      const img = new Image();
      img.src = r.src;
      await img.decode().catch(() => undefined);
      this.chargees.set(r.src, img);
      // Au plus 45 % de la vue, sans dépasser la taille d'origine à l'échelle de l'image.
      const vue = { l: this.stage.width() / this.monde.scaleX(), h: this.stage.height() / this.monde.scaleX() };
      const k = Math.min((vue.l * 0.45) / r.l, (vue.h * 0.45) / r.h, (this.l * 0.6) / r.l, (this.h * 0.6) / r.h);
      const l = r.l * k;
      const h = r.h * k;
      const centre = this.versImage({ x: this.stage.width() / 2, y: this.stage.height() / 2 });
      const decalage = poses.length * 24 * this.u;
      const f: Photo = { id: nouvelId(), t: "image", couleur: this.couleur, ep: 0, x: centre.x - l / 2 + decalage, y: centre.y - h / 2 + decalage, l, h, src: r.src };
      this.formes.push(f);
      poses.push(f.id);
    }
    if (refus) alerte(poses.length || refus < images.length ? "Plus de place pour d'autres images dans cette annotation." : "Image illisible, ou plus de place pour des images dans cette annotation.", 4500);
    if (!poses.length) return;
    this.valider();
    this.choisirOutil("selection");
    for (const id of poses) this.choisis.add(id);
    this.majSelection();
  }

  private fermer() {
    this.terminerSaisie();
    this.annulerTrace();
    if (this.cle && this.figer() !== this.initial) {
      ecrireBrouillon(this.cle, this.formes);
      alerte("Annotation gardée en brouillon : rouvrez « Annoter » pour la reprendre et l'enregistrer.", 4500);
    }
    this.detruire();
    this.terminer(null);
  }

  /** Image rendue à sa taille réelle (cadre compris), sans poignées ni contours. */
  private rendre(): HTMLCanvasElement {
    const choisis = [...this.choisis];
    const cadre = this.modeCadre;
    this.modeCadre = false;
    this.choisis.clear();
    this.majCadre();
    this.majSelection();
    this.contourCadre.visible(false);
    this.lasso.visible(false);
    const c = this.cadre();
    // Très grande image : réduite pour rester sous 6000 px de côté.
    const k = Math.min(1, 6000 / Math.max(c.l, c.h));
    const pos = this.monde.position();
    const ech = this.monde.scale();
    this.monde.position({ x: 0, y: 0 });
    this.monde.scale({ x: 1, y: 1 });
    try {
      return this.monde.toCanvas({ x: c.x, y: c.y, width: c.l, height: c.h, pixelRatio: k });
    } finally {
      this.monde.position(pos);
      this.monde.scale(ech);
      this.modeCadre = cadre;
      for (const id of choisis) this.choisis.add(id);
      this.majCadre();
      this.majSelection();
    }
  }

  private preparer() {
    this.terminerSaisie();
    this.annulerTrace();
  }

  private async copier() {
    this.preparer();
    const ok = await copierImage(this.rendre());
    alerte(ok ? "Image copiée avec ses annotations : collez-la où vous voulez (Ctrl+V)." : "Copie impossible dans ce navigateur : utilisez « Télécharger ».", 3500);
  }

  private telecharger() {
    this.preparer();
    this.rendre().toBlob((b) => b && telecharger(this.nom.replace(/\.(jpe?g|png|webp)$/i, "") + ".jpg", b), "image/jpeg", 0.92);
  }

  private enregistrer() {
    this.preparer();
    this.modeCadre = false;
    this.choisis.clear();
    const toile = this.rendre();
    if (this.cle) effacerBrouillon(this.cle);
    const formes = this.degeler(this.figer());
    this.detruire();
    this.terminer({ image: toile, annotations: formes.length ? { v: 2, l: this.l, h: this.h, formes } : null });
  }

  private detruire() {
    if (this.fini) return;
    this.fini = true;
    window.removeEventListener("keydown", this.clavier, true);
    window.removeEventListener("keyup", this.clavierHaut, true);
    window.removeEventListener("paste", this.coller, true);
    window.removeEventListener("pointerup", this.relacheDehors);
    this.observateur.disconnect();
    this.stage.destroy();
    this.ecran.remove();
  }
}
