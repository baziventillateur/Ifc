// Images en plein écran : zoom au pincement, à la molette ou au double toucher, déplacement,
// et glissement à gauche / à droite pour passer d'une image à l'autre. Repose sur PhotoSwipe
// (github.com/dimsemenov/PhotoSwipe, licence MIT), chargé à la demande.
export type ImageZoom = {
  /** Vignette montrée tout de suite, le temps que la grande image arrive. */
  vignette?: string;
  largeur?: number;
  hauteur?: number;
  /** Adresse de la grande image (lue dans le cache de l'appareil ou téléchargée). */
  charger: () => Promise<string>;
};
export type ActionZoom = { nom: string; html: string; titre: string; action: (index: number) => void };

const VIDE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

export async function ouvrirZoom(images: ImageZoom[], index: number, actions: ActionZoom[] = [], enFermant?: (index: number) => void) {
  const [{ default: PhotoSwipe }] = await Promise.all([import("photoswipe"), import("photoswipe/style.css")]);
  const source = images.map((im) => ({
    src: im.vignette || VIDE,
    msrc: im.vignette,
    width: im.largeur || 1600,
    height: im.hauteur || 900,
  }));
  const pswp = new PhotoSwipe({
    dataSource: source,
    index,
    bgOpacity: 0.97,
    showHideAnimationType: "fade",
    wheelToZoom: true,
    initialZoomLevel: "fit",
    secondaryZoomLevel: 2.5,
    maxZoomLevel: 8,
    preload: [1, 1],
    closeTitle: "Fermer (Échap)",
    zoomTitle: "Zoom",
    arrowPrevTitle: "Image précédente",
    arrowNextTitle: "Image suivante",
    errorMsg: "Image indisponible",
    indexIndicatorSep: " / ",
  });
  const lues = new Set<number>();
  const lire = async (i: number) => {
    if (i < 0 || i >= images.length || lues.has(i)) return;
    lues.add(i);
    const adresse = await images[i].charger().catch(() => "");
    if (!adresse || pswp.isDestroying) return;
    // Taille réelle de l'image (une annotation a pu agrandir son cadre).
    const im = new Image();
    im.src = adresse;
    await im.decode().catch(() => undefined);
    if (pswp.isDestroying) return;
    source[i].src = adresse;
    if (im.naturalWidth) {
      source[i].width = im.naturalWidth;
      source[i].height = im.naturalHeight;
    }
    pswp.refreshSlideContent(i);
  };
  const autour = () => {
    for (const d of [0, 1, -1]) void lire(pswp.currIndex + d);
  };
  pswp.on("change", autour);
  pswp.on("uiRegister", () => {
    actions.forEach((a, k) => {
      pswp.ui?.registerElement({
        name: a.nom,
        order: 8 - k * 0.1,
        isButton: true,
        html: a.html,
        title: a.titre,
        onClick: () => {
          const i = pswp.currIndex;
          pswp.close();
          a.action(i);
        },
      });
    });
  });
  pswp.on("destroy", () => enFermant?.(pswp.currIndex));
  pswp.init();
  autour();
}
