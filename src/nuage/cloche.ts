// Cloche : les notifications gardées dans l'appli (dépôts de maquettes, nouvelles versions, ajout
// à un projet). Même principe que la cloche de PaceApp :
// - la pastille compte ce qui est arrivé depuis la dernière ouverture de la cloche ;
// - une ligne reste en gras tant qu'on ne l'a pas touchée ;
// - la liste est gardée sur l'appareil : elle s'affiche tout de suite, puis se met à jour ;
// - arrivée en direct (temps réel), avec une relecture de secours au retour sur l'onglet.
import type { RealtimeChannel } from "@supabase/supabase-js";
import { alerte, bouton, cree, el } from "../noyau";
import { nuage } from "./client";
import { activerNotifications, etatNotifications } from "./appli";
import { ouvrirDepuisCloche, prechargerPourCloche } from "./projets";

interface Notif {
  id: string;
  projet_id: string | null;
  genre: "maquette" | "version" | "ajout";
  donnees: { nom?: string; par?: string; projet?: string; dossier?: string | null; version?: number; serie?: string };
  cree_le: string;
  vue_le: string | null;
  lue_le: string | null;
}

const COLONNES = "id, projet_id, genre, donnees, cree_le, vue_le, lue_le";
const GARDEES = 60;
/** Lignes montrées avant « Tout voir ». */
const PREMIERES = 8;

const btn = el<HTMLButtonElement>("btn-cloche");
btn.innerHTML =
  '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 6 2.5 7.5 2.5 7.5h-17S6 15 6 9"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/></svg><span class="cloche-pastille" hidden></span>';
const pastille = btn.querySelector<HTMLElement>(".cloche-pastille")!;

let moi: string | null = null;
let liste: Notif[] = [];
let chargee = false;
let canal: RealtimeChannel | null = null;
let panneau: HTMLElement | null = null;
let toutVoir = false;
/** Non lues à l'ouverture : elles restent dans « Nouvelles » tant que la cloche est ouverte. */
let fraiches = new Set<string>();
let derniereLecture = 0;
let enPanne = false;
/** Marquages faits sur cet appareil pendant la session (identifiant → date). */
const marquees = { vue_le: new Map<string, string>(), lue_le: new Map<string, string>() };

const cle = () => `nexbim-cloche-${moi}`;
function memoriser() {
  try {
    if (moi) localStorage.setItem(cle(), JSON.stringify(liste.slice(0, GARDEES)));
  } catch {
    // Sans mémoire locale : la liste est simplement relue à chaque ouverture.
  }
}
function relireMemoire() {
  try {
    const brut = JSON.parse(localStorage.getItem(cle()) ?? "[]");
    return Array.isArray(brut) ? (brut as Notif[]).filter((n) => n && typeof n.id === "string" && n.donnees) : [];
  } catch {
    return [];
  }
}

// --- Textes ------------------------------------------------------------------------------------

const entre = (t: string) => `«\u00a0${t}\u00a0»`;
function phrase(n: Notif) {
  const d = n.donnees;
  const qui = d.par || "Quelqu'un";
  if (n.genre === "ajout") return `${qui} vous a ajouté au projet ${entre(d.projet ?? "sans nom")}`;
  if (n.genre === "version") return `${qui} a déposé la version ${d.version ?? 2} de ${entre(d.nom ?? "une maquette")}`;
  return `${qui} a déposé une nouvelle maquette : ${entre(d.nom ?? "sans nom")}`;
}
const EMOJI = { maquette: "🧊", version: "🔁", ajout: "👋" } as const;

/** Une ligne de la cloche : une notification, ou plusieurs dépôts d'affilée de la même personne. */
type Groupe = Notif[];
const QUART_HEURE = 15 * 60_000;
function grouper(notifs: Notif[]) {
  const groupes: Groupe[] = [];
  for (const n of notifs) {
    const g = groupes[groupes.length - 1];
    const p = g?.[g.length - 1];
    const memeLot =
      p && n.genre !== "ajout" && p.genre !== "ajout" && p.projet_id === n.projet_id && p.donnees.par === n.donnees.par &&
      !p.lue_le === !n.lue_le && Math.abs(Date.parse(p.cree_le) - Date.parse(n.cree_le)) < QUART_HEURE;
    if (memeLot) g.push(n);
    else groupes.push([n]);
  }
  return groupes;
}
function phraseGroupe(g: Groupe) {
  if (g.length === 1) return phrase(g[0]);
  const d = g[0].donnees;
  const dossiers = new Set(g.map((n) => n.donnees.dossier ?? ""));
  return `${d.par || "Quelqu'un"} a déposé ${g.length} maquettes${dossiers.size === 1 && d.dossier ? ` dans ${entre(d.dossier)}` : ""}`;
}

export function ilYA(iso: string, maintenant = Date.now()) {
  const s = Math.max(0, Math.round((maintenant - Date.parse(iso)) / 1000));
  if (s < 60) return "à l'instant";
  if (s < 3600) return `il y a ${Math.floor(s / 60)} min`;
  if (s < 86_400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 7 * 86_400) return `il y a ${Math.floor(s / 86_400)} j`;
  return new Date(iso).toLocaleDateString("fr-FR", { day: "numeric", month: "short" });
}

// --- Données -----------------------------------------------------------------------------------

function majPastille() {
  const n = liste.filter((x) => !x.vue_le).length;
  pastille.hidden = n === 0;
  pastille.textContent = n > 9 ? "9+" : String(n);
  btn.classList.toggle("nouvelles", n > 0);
  btn.setAttribute("aria-label", n > 0 ? `Notifications : ${n} nouvelle${n > 1 ? "s" : ""}` : "Notifications");
  // Pastille sur l'icône de l'appli installée, quand le système le permet.
  const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
  void (n > 0 ? nav.setAppBadge?.(n) : nav.clearAppBadge?.())?.catch(() => undefined);
}

async function lire() {
  const qui = moi;
  if (!qui) return;
  derniereLecture = Date.now();
  const { data, error } = await nuage.from("notifications").select(COLONNES).order("cree_le", { ascending: false }).limit(GARDEES);
  if (qui !== moi) return;
  if (error) {
    // Hors ligne : on garde ce qu'on a, et on le dit si la liste est vide.
    enPanne = true;
    chargee = true;
    if (panneau) dessiner();
    return;
  }
  enPanne = false;
  liste = (data ?? []) as Notif[];
  // Ce qui vient d'être marqué ici l'emporte sur une lecture partie juste avant l'enregistrement.
  for (const n of liste) {
    n.vue_le ??= marquees.vue_le.get(n.id) ?? null;
    n.lue_le ??= marquees.lue_le.get(n.id) ?? null;
  }
  chargee = true;
  memoriser();
  majPastille();
  if (panneau) dessiner();
}

/** Marquages pas encore enregistrés (réseau coupé) : rejoués au retour de la connexion. */
const enAttente = { vue_le: new Set<string>(), lue_le: new Set<string>() };
async function envoyer(champ: "vue_le" | "lue_le") {
  const ids = [...enAttente[champ]];
  if (ids.length === 0 || !moi) return;
  const quand = new Date().toISOString();
  const { error } = await nuage.from("notifications").update(champ === "lue_le" ? { lue_le: quand, vue_le: quand } : { vue_le: quand }).in("id", ids).is(champ, null);
  if (error) console.error("cloche : marquage", error.message);
  else for (const id of ids) enAttente[champ].delete(id);
}
const rejouer = () => void envoyer("lue_le").then(() => envoyer("vue_le"));
window.addEventListener("online", rejouer);

/** Marque tout de suite à l'écran, puis en base ; un échec est rejoué plus tard. */
function marquer(ids: string[], champ: "vue_le" | "lue_le") {
  if (ids.length === 0) return;
  const maintenant = new Date().toISOString();
  const jeu = new Set(ids);
  for (const n of liste) {
    if (!jeu.has(n.id)) continue;
    n[champ] ??= maintenant;
    n.vue_le ??= maintenant;
    marquees[champ].set(n.id, n[champ]!);
    marquees.vue_le.set(n.id, n.vue_le);
    enAttente[champ].add(n.id);
  }
  memoriser();
  majPastille();
  void envoyer(champ);
}

// Plusieurs arrivées d'affilée : un seul bandeau.
let rafale: Notif[] = [];
let minuterieRafale = 0;
function annoncer(n: Notif) {
  rafale.push(n);
  window.clearTimeout(minuterieRafale);
  minuterieRafale = window.setTimeout(() => {
    const lot = rafale;
    rafale = [];
    if (panneau || lot.length === 0) return;
    alerte(lot.length === 1 ? phrase(lot[0]) : `${lot.length} nouvelles notifications`, 8000, { libelle: "Voir", faire: () => ouvrir() });
  }, 1500);
}

function arrivee(n: Notif) {
  if (liste.some((x) => x.id === n.id)) return;
  liste = [n, ...liste].slice(0, GARDEES);
  memoriser();
  majPastille();
  prechargerPourCloche();
  if (panneau) {
    fraiches.add(n.id);
    dessiner();
  } else annoncer(n);
}

function ecouter() {
  if (!moi) return;
  canal = nuage
    .channel(`cloche-${moi}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "notifications", filter: `utilisateur_id=eq.${moi}` }, (p) => arrivee(p.new as Notif))
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "notifications", filter: `utilisateur_id=eq.${moi}` }, (p) => {
      // Lue sur un autre appareil : même état ici.
      const maj = p.new as Notif;
      const n = liste.find((x) => x.id === maj.id);
      if (!n) return;
      n.vue_le = maj.vue_le ?? n.vue_le;
      n.lue_le = maj.lue_le ?? n.lue_le;
      memoriser();
      majPastille();
      if (panneau) dessiner();
    })
    .subscribe((etat) => {
      // Connexion rétablie après une coupure : on relit, au cas où une arrivée aurait été manquée.
      if (etat !== "SUBSCRIBED") return;
      rejouer();
      if (chargee && Date.now() - derniereLecture > 20_000) void lire();
    });
}

// --- Panneau -----------------------------------------------------------------------------------

function ligne(g: Groupe) {
  const n = g[0];
  const nonLue = !n.lue_le;
  const li = cree("li");
  const b = cree("button", "cloche-ligne" + (nonLue ? " non-lue" : ""));
  b.type = "button";
  b.dataset.id = n.id;
  const texte = cree("span", "cloche-texte");
  const dossier = g.length === 1 ? n.donnees.dossier : "";
  const sous = cree("small", "", [n.genre === "ajout" ? "" : n.donnees.projet, dossier, ilYA(n.cree_le)].filter(Boolean).join(" · "));
  const dit = cree("span", "cloche-phrase", phraseGroupe(g));
  if (nonLue) dit.prepend(cree("span", "cloche-lecteur", "Non lue · "));
  texte.append(dit, sous);
  const emoji = cree("span", "cloche-emoji", g.length > 1 ? "📦" : (EMOJI[n.genre] ?? "🔔"));
  emoji.setAttribute("aria-hidden", "true");
  const chevron = cree("span", "cloche-chevron", "›");
  chevron.setAttribute("aria-hidden", "true");
  b.append(emoji, texte, chevron);
  // Dès le doigt posé, on prépare ce qui va s'ouvrir : le clic affiche sans attendre.
  b.addEventListener("pointerdown", () => prechargerPourCloche(), { passive: true });
  b.addEventListener("click", () => {
    marquer(g.map((x) => x.id), "lue_le");
    fermer();
    const series = n.genre === "ajout" ? [] : [...new Set(g.map((x) => x.donnees.serie).filter((x): x is string => !!x))];
    void ouvrirDepuisCloche(n.projet_id, `${phraseGroupe(g)} · ${ilYA(n.cree_le)}`, series);
  });
  li.append(b);
  return li;
}

function section(titre: string, groupes: Groupe[], nombre = 0, action?: HTMLElement) {
  const s = cree("section", "cloche-section");
  if (titre) {
    const h = cree("h3", "", titre);
    if (nombre) h.append(cree("span", "cloche-nombre", String(nombre)));
    if (action) h.append(action);
    s.append(h);
  }
  const ul = cree("ul");
  ul.append(...groupes.map(ligne));
  s.append(ul);
  return s;
}

async function lignePush(zone: HTMLElement) {
  const etat = await etatNotifications().catch(() => "nosup" as const);
  if (etat !== "off" || !panneau || !zone.isConnected || zone.querySelector(".cloche-push")) return;
  const l = cree("div", "cloche-push");
  l.append(
    cree("span", "", "Être prévenu aussi quand NexBim est fermé"),
    bouton("btn", "Activer", () => void activerNotifications().then((ok) => ok && l.remove())),
  );
  zone.prepend(l);
}

function dessiner() {
  if (!panneau) return;
  const corps = panneau.querySelector<HTMLElement>(".cloche-corps")!;
  const haut = corps.scrollTop;
  const aLeFocus = (document.activeElement as HTMLElement | null)?.dataset?.id;
  // « Non lues » : en gras, toutes affichées. Celles qu'on vient de lire y restent le temps de la visite.
  const nonLues = liste.filter((n) => !n.lue_le || fraiches.has(n.id));
  const lues = liste.filter((n) => !nonLues.includes(n));
  const aLire = nonLues.filter((n) => !n.lue_le);
  const groupesLus = grouper(lues);
  const montres = toutVoir ? groupesLus : groupesLus.slice(0, PREMIERES);
  const contenu: HTMLElement[] = [];
  if (nonLues.length) {
    const toutLire = aLire.length
      ? bouton("lien cloche-tout-lire", "Tout marquer comme lu", () => {
          marquer(aLire.map((n) => n.id), "lue_le");
          dessiner();
        })
      : undefined;
    contenu.push(section("Non lues", grouper(nonLues), aLire.length, toutLire));
  }
  if (montres.length) contenu.push(section(nonLues.length ? "Déjà lues" : "", montres));
  if (groupesLus.length > montres.length) {
    contenu.push(
      bouton("lien cloche-tout", `Tout voir (${groupesLus.length - montres.length} de plus)`, () => {
        toutVoir = true;
        dessiner();
      }),
    );
  }
  if (liste.length === 0) {
    const vide = cree("div", "cloche-vide");
    if (enPanne) {
      vide.append(cree("span", "cloche-vide-emoji", "📡"), cree("strong", "", "Hors ligne"), cree("span", "", "Les notifications n'ont pas pu être lues."), bouton("btn", "Réessayer", () => void lire()));
    } else {
      vide.append(
        cree("span", "cloche-vide-emoji", chargee ? "🔔" : "…"),
        cree("strong", "", chargee ? "Rien pour l'instant" : "Chargement…"),
        cree("span", "", chargee ? "Les dépôts de maquettes et les nouvelles versions de vos projets arriveront ici." : ""),
      );
    }
    contenu.push(vide);
  }
  corps.replaceChildren(...contenu);
  corps.scrollTop = haut;
  if (aLeFocus) [...corps.querySelectorAll<HTMLElement>(".cloche-ligne")].find((l) => l.dataset.id === aLeFocus)?.focus({ preventScroll: true });
  void lignePush(corps);
}

function dehors(e: PointerEvent) {
  const c = e.target as Node;
  if (panneau && !panneau.contains(c) && !btn.contains(c)) fermer();
}
function clavier(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  e.stopPropagation();
  fermer(true);
}

let minuterieVue = 0;
function fermer(rendreFocus = false) {
  if (!panneau) return;
  const dedans = panneau.contains(document.activeElement);
  panneau.remove();
  panneau = null;
  fraiches = new Set();
  toutVoir = false;
  window.clearTimeout(minuterieVue);
  btn.setAttribute("aria-expanded", "false");
  window.removeEventListener("pointerdown", dehors, true);
  window.removeEventListener("keydown", clavier, true);
  if (rendreFocus || dedans) btn.focus({ preventScroll: true });
}

function ouvrir() {
  if (panneau || !moi) return;
  panneau = cree("div", "cloche-panneau");
  panneau.setAttribute("role", "dialog");
  panneau.setAttribute("aria-label", "Notifications");
  panneau.tabIndex = -1;
  const tete = cree("div", "cloche-tete");
  tete.append(cree("strong", "", "Notifications"), bouton("fermer", "✕", () => fermer(true), "Fermer"));
  panneau.append(tete, cree("div", "cloche-corps"));
  document.body.append(panneau);
  btn.setAttribute("aria-expanded", "true");
  fraiches = new Set(liste.filter((n) => !n.lue_le).map((n) => n.id));
  dessiner();
  panneau.focus({ preventScroll: true });
  window.addEventListener("pointerdown", dehors, true);
  window.addEventListener("keydown", clavier, true);
  // La pastille s'éteint une fois la liste vraiment regardée (pas sur une ouverture par erreur) ;
  // le gras, lui, reste jusqu'au clic sur la ligne.
  minuterieVue = window.setTimeout(() => marquer(liste.filter((n) => !n.vue_le).map((n) => n.id), "vue_le"), 800);
  // On relit en arrière-plan et on prépare le projet affiché, pour un clic sans attente.
  if (Date.now() - derniereLecture > 5000) void lire();
  prechargerPourCloche();
}

btn.addEventListener("click", () => (panneau ? fermer() : ouvrir()));

// --- Cycle de vie ------------------------------------------------------------------------------

function demarrer(id: string) {
  if (moi === id) return;
  arreter();
  moi = id;
  liste = relireMemoire();
  chargee = false;
  btn.hidden = false;
  majPastille();
  void lire();
  ecouter();
}
function arreter() {
  fermer();
  if (canal) void nuage.removeChannel(canal);
  canal = null;
  moi = null;
  liste = [];
  btn.hidden = true;
  majPastille();
}

nuage.auth.onAuthStateChange((evenement, session) => {
  // Déconnexion voulue : on ne laisse pas la liste sur un appareil partagé.
  if (evenement === "SIGNED_OUT" && moi) {
    try {
      localStorage.removeItem(cle());
    } catch {
      // Rien à effacer.
    }
  }
  // Hors du rappel d'authentification : il ne faut pas y lancer de requête.
  window.setTimeout(() => (session?.user ? demarrer(session.user.id) : arreter()), 0);
});

// Secours si le temps réel a décroché : relecture au retour sur l'onglet, et toutes les 3 minutes.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && moi && Date.now() - derniereLecture > 30_000) void lire();
});
window.setInterval(() => {
  if (document.visibilityState === "visible" && moi && Date.now() - derniereLecture > 170_000) void lire();
}, 60_000);

// Clic sur une notification du téléphone alors que NexBim est déjà ouvert : la cloche se relit.
navigator.serviceWorker?.addEventListener("message", (e) => {
  if ((e.data as { nexbimNotif?: boolean } | null)?.nexbimNotif && moi) void lire();
});
