// Cache des images de captures sur l'appareil (Cache API), à la manière des images de notes
// de PaceApp : une image est téléchargée une seule fois, puis relue sans passer par le
// serveur. La clé est stable (chemin + version de l'image), sans jeton d'accès.
// Au-delà du plafond, les images les plus anciennement consultées sont retirées (elles
// restent sur le serveur).
const NOM = "nexbim-images-v1";
const CLE_INDEX = "nexbim-cache-images";
const PLAFOND = 500 * 1024 * 1024;

/** clé → [taille en octets, dernier accès]. */
let index: Record<string, [number, number]> | null = null;
function lireIndex() {
  if (index) return index;
  try {
    index = JSON.parse(localStorage.getItem(CLE_INDEX) || "{}") || {};
  } catch {
    index = {};
  }
  return index!;
}
let minuterie = 0;
function noter() {
  if (minuterie) return;
  minuterie = window.setTimeout(() => {
    minuterie = 0;
    try {
      localStorage.setItem(CLE_INDEX, JSON.stringify(lireIndex()));
    } catch {
      // Stockage plein : l'index sera reconstruit au fil des lectures.
    }
  }, 1500);
}

const cle = (chemin: string, version: number) => `https://images.nexbim.invalid/${encodeURI(chemin)}?v=${version}`;
const ouvrir = () => caches.open(NOM);

export async function lireImage(chemin: string, version: number): Promise<Blob | null> {
  try {
    const k = cle(chemin, version);
    const r = await (await ouvrir()).match(k);
    if (!r) return null;
    const b = await r.blob();
    lireIndex()[k] = [b.size, Date.now()];
    noter();
    return b;
  } catch {
    return null;
  }
}

export async function ecrireImage(chemin: string, version: number, blob: Blob) {
  try {
    const k = cle(chemin, version);
    const c = await ouvrir();
    // Les versions précédentes de la même image ne servent plus.
    const i = lireIndex();
    const base = k.split("?")[0] + "?";
    for (const autre of Object.keys(i)) {
      if (autre !== k && autre.startsWith(base)) {
        delete i[autre];
        void c.delete(autre);
      }
    }
    await c.put(k, new Response(blob, { headers: { "content-type": blob.type || "image/jpeg" } }));
    i[k] = [blob.size, Date.now()];
    noter();
    void alleger();
  } catch {
    // Pas de cache (navigation privée, stockage plein) : l'image vient du serveur.
  }
}

export async function oublierImages(chemins: string[]) {
  try {
    const c = await ouvrir();
    const i = lireIndex();
    for (const chemin of chemins) {
      const base = cle(chemin, 0).split("?")[0] + "?";
      for (const k of Object.keys(i)) {
        if (k.startsWith(base)) {
          delete i[k];
          await c.delete(k);
        }
      }
    }
    noter();
  } catch {
    // Rien à oublier.
  }
}

let allegement = false;
async function alleger() {
  if (allegement) return;
  allegement = true;
  try {
    const i = lireIndex();
    let total = Object.values(i).reduce((n, [t]) => n + t, 0);
    if (total <= PLAFOND) return;
    const c = await ouvrir();
    for (const [k, [taille]] of Object.entries(i).sort((a, b) => a[1][1] - b[1][1])) {
      if (total <= PLAFOND * 0.9) break;
      await c.delete(k);
      delete i[k];
      total -= taille;
    }
    noter();
  } catch {
    // Réessayé à la prochaine écriture.
  } finally {
    allegement = false;
  }
}
