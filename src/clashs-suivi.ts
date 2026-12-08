// Statut et remarque des clashs, gardés d'une détection à l'autre. Dans un projet : sur le
// serveur, partagés avec les personnes du projet. Hors projet (maquette d'essai) : sur l'appareil.
import { nuage } from "./nuage/client";
import { projetCharge } from "./nuage/projets";
import type { Clash, Statut } from "./clashs-moteur";
import { Signal } from "./noyau";

type Suivi = { statut: Exclude<Statut, "nouveau">; remarque: string; par: string | null; le: string };

const LOCAL = "nexbim-clashs-suivi";
let projet: string | null = null;
let suivis = new Map<string, Suivi>();
/** Émis quand les suivis du projet viennent d'être lus. */
export const suivisCharges = new Signal<void>();

function lireLocal() {
  try {
    return new Map<string, Suivi>(Object.entries(JSON.parse(localStorage.getItem(LOCAL) ?? "{}")));
  } catch {
    return new Map<string, Suivi>();
  }
}

async function charger(id: string | null) {
  projet = id;
  suivis = id ? new Map() : lireLocal();
  if (id) {
    for (let debut = 0; ; debut += 1000) {
      const { data, error } = await nuage
        .from("clashs_suivi")
        .select("cle, statut, remarque, modifie_par, modifie_le")
        .eq("projet_id", id)
        .range(debut, debut + 999);
      if (error || projet !== id) {
        if (error) console.error("Clashs", error);
        break;
      }
      for (const r of data ?? [])
        suivis.set(r.cle as string, { statut: r.statut as Suivi["statut"], remarque: (r.remarque as string) ?? "", par: r.modifie_par as string | null, le: r.modifie_le as string });
      if (!data || data.length < 1000) break;
    }
  }
  suivisCharges.emit();
}
suivis = lireLocal();
projetCharge.on((id) => void charger(id));

/** Reporte sur des clashs fraîchement détectés les statuts et remarques déjà enregistrés. */
export function appliquerSuivis(clashs: Clash[]) {
  for (const c of clashs) {
    const s = suivis.get(c.cle);
    if (!s) continue;
    c.statut = s.statut;
    c.remarque = s.remarque;
  }
}

export const suiviDe = (c: Clash) => suivis.get(c.cle) ?? null;

/** Enregistre le statut et la remarque d'un clash. Renvoie false si l'envoi a échoué. */
export async function enregistrerSuivi(c: Clash) {
  const statut = c.statut === "nouveau" ? "a-traiter" : c.statut;
  const le = new Date().toISOString();
  const remarque = c.remarque.slice(0, 2000);
  if (!projet) {
    suivis.set(c.cle, { statut, remarque, par: null, le });
    try {
      localStorage.setItem(LOCAL, JSON.stringify(Object.fromEntries([...suivis].slice(-3000))));
    } catch {
      /* stockage plein : gardé pour la session */
    }
    return true;
  }
  const { data: moi } = await nuage.auth.getUser();
  const { error } = await nuage
    .from("clashs_suivi")
    .upsert({ projet_id: projet, cle: c.cle, statut, remarque, modifie_par: moi.user?.id, modifie_le: le }, { onConflict: "projet_id,cle" });
  if (error) {
    console.error("Clashs", error);
    return false;
  }
  suivis.set(c.cle, { statut, remarque, par: moi.user?.id ?? null, le });
  return true;
}
