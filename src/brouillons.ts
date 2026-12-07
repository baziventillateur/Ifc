// Brouillons d'annotation : on peut quitter l'éditeur sans enregistrer, le dessin en cours
// est gardé sur l'appareil et repris à la prochaine ouverture de la même image.

const PREFIXE = "nexbim-brouillon-annotation:";

export type Brouillon = { formes: unknown[]; quand: number };

export function lireBrouillon(cle: string): Brouillon | null {
  try {
    const t = localStorage.getItem(PREFIXE + cle);
    if (!t) return null;
    const b = JSON.parse(t) as Brouillon;
    return Array.isArray(b?.formes) ? b : null;
  } catch {
    return null;
  }
}

export function ecrireBrouillon(cle: string, formes: unknown[]) {
  try {
    localStorage.setItem(PREFIXE + cle, JSON.stringify({ formes, quand: Date.now() }));
  } catch {
    // Mémoire de l'appareil pleine : le brouillon n'est pas gardé.
  }
}

export function effacerBrouillon(cle: string) {
  try {
    localStorage.removeItem(PREFIXE + cle);
  } catch {
    // Rien à faire.
  }
}

export const brouillonExiste = (cle: string) => lireBrouillon(cle) !== null;
