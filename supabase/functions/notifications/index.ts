// Notifications sur l'appareil (Web Push) de NexBim.
// 1. Depuis la base (pg_net, en-tête x-cle-outil, voir prive.notifier) :
//    - « arrivee »  : quelqu'un ouvre NexBim → l'administrateur est prévenu (s'il l'a demandé) ;
//    - « maquette » : nouvelle maquette dans un projet → les autres personnes du projet, et un
//                     e-mail au créateur du projet (quand ce n'est pas lui qui dépose) ;
//    - « recap »    : chaque semaine, un e-mail par projet à ses membres : maquettes et versions
//                     déposées dans les 7 derniers jours (rien n'est envoyé s'il n'y en a pas) ;
//    - « membre »   : invité arrivé → le créateur du projet ; projet partagé → la personne ajoutée.
// 2. Depuis l'appli (personne connectée) :
//    - « preparer » : crée les clés VAPID au tout premier usage et renvoie la clé publique ;
//    - « tester »   : une notification d'essai sur ses propres appareils ;
//    - « envoyer »  : administrateur seulement, un message à une personne ou à tous.
// Les clés : publique dans prive.vapid, privée dans le coffre (vault), lue ici seulement.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";
import { envoyer } from "../_partage/courriels/envoi.ts";
import { COULEURS, SITE, echapper, miseEnPage } from "../_partage/courriels/mise-en-page.ts";
import { COMMUN } from "../_partage/courriels/textes.ts";

const ENTETES = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const ADMIN = "baziventillateur@gmail.com";
const reponse = (corps: unknown, statut = 200) => new Response(JSON.stringify(corps), { status: statut, headers: ENTETES });

const service = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

interface Message {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

/** Clés VAPID : créées une seule fois, au premier besoin. */
let cles: { publique: string; privee: string } | null = null;
async function clesVapid() {
  if (cles) return cles;
  let { data: publique } = await service.rpc("vapid_publique");
  if (!publique) {
    const k = webpush.generateVAPIDKeys();
    await service.rpc("notif_vapid_enregistrer", { p_publique: k.publicKey, p_privee: k.privateKey });
    ({ data: publique } = await service.rpc("vapid_publique"));
  }
  const { data: privee } = await service.rpc("notif_vapid_privee");
  if (!publique || !privee) throw new Error("VAPID");
  cles = { publique: publique as string, privee: privee as string };
  webpush.setVapidDetails(`mailto:${ADMIN}`, cles.publique, cles.privee);
  return cles;
}

/** Envoie à tous les appareils des comptes donnés ; retire les abonnements expirés. */
async function envoyerA(utilisateurs: string[], m: Message) {
  const ids = [...new Set(utilisateurs.filter(Boolean))];
  if (!ids.length) return { envoyes: 0, echecs: 0 };
  const { data: abonnements } = await service
    .from("push_abonnements")
    .select("endpoint, p256dh, auth")
    .in("utilisateur_id", ids);
  if (!abonnements?.length) return { envoyes: 0, echecs: 0 };
  await clesVapid();
  const charge = JSON.stringify({ title: m.title, body: m.body, url: m.url ?? "./", tag: m.tag ?? "nexbim" });
  const perimes: string[] = [];
  let envoyes = 0;
  let echecs = 0;
  await Promise.all(
    abonnements.map(async (a) => {
      try {
        await webpush.sendNotification({ endpoint: a.endpoint, keys: { p256dh: a.p256dh, auth: a.auth } }, charge, {
          TTL: 6 * 3600,
          urgency: "normal",
        });
        envoyes++;
      } catch (e) {
        echecs++;
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) perimes.push(a.endpoint);
        else console.error("notification", code ?? String(e).slice(0, 160));
      }
    }),
  );
  if (perimes.length) await service.from("push_abonnements").delete().in("endpoint", perimes);
  return { envoyes, echecs };
}

const nomDe = (p: { prenom?: string | null; email?: string | null } | null) =>
  (p?.prenom ?? "").trim() || (p?.email ?? "").split("@")[0] || "Quelqu'un";

async function reglage(cle: string) {
  const { data } = await service.from("reglages_app").select("valeur").eq("cle", cle).maybeSingle();
  return (data?.valeur ?? {}) as Record<string, unknown>;
}

// --- E-mails de dépôt : au créateur à chaque dépôt, récapitulatif hebdomadaire à l'équipe -----
const POLICE = "'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const sansIfc = (nom: unknown) => String(nom ?? "").replace(/\.ifc$/i, "");
const quand = (iso: string) =>
  new Date(iso).toLocaleString("fr-FR", { timeZone: "Europe/Paris", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const poids = (o: number) => (o >= 1e6 ? `${(o / 1e6).toFixed(1).replace(".", ",")} Mo` : `${Math.max(1, Math.round(o / 1e3))} Ko`);

interface Depot {
  id: string;
  nom: string;
  serie: string;
  dossier_id: string | null;
  depose_par: string;
  cree_le: string;
  taille: number;
}

/** Complète des dépôts : numéro de version, dossier, prénom de la personne. */
async function decrire(projetId: string, depots: Depot[]) {
  const [{ data: toutes }, { data: dossiers }, { data: profils }] = await Promise.all([
    service.from("maquettes").select("id, serie, cree_le").eq("projet_id", projetId).is("supprime_le", null),
    service.from("dossiers").select("id, parent_id, nom").eq("projet_id", projetId),
    service.from("profils").select("id, prenom, email").in("id", [...new Set(depots.map((d) => d.depose_par))]),
  ]);
  const dossier = (id: string | null) => {
    const d = (dossiers ?? []).find((x) => x.id === id);
    if (!d) return "Non classée";
    const parent = (dossiers ?? []).find((x) => x.id === d.parent_id);
    return parent ? `${parent.nom} › ${d.nom}` : d.nom;
  };
  return depots.map((d) => {
    const serie = (toutes ?? []).filter((x) => x.serie === d.serie).sort((a, b) => a.cree_le.localeCompare(b.cree_le));
    const rang = Math.max(1, serie.findIndex((x) => x.id === d.id) + 1);
    return {
      nom: sansIfc(d.nom),
      version: rang,
      nouvelle: rang === 1,
      dossier: dossier(d.dossier_id),
      par: nomDe((profils ?? []).find((x) => x.id === d.depose_par) ?? null),
      le: quand(d.cree_le),
      taille: poids(d.taille),
    };
  });
}
type Ligne = Awaited<ReturnType<typeof decrire>>[number];

/** Liste des dépôts, en carte blanche sous le bouton. */
function carteDepots(lignes: Ligne[]) {
  const rangs = lignes
    .map(
      (l, i) => `<tr><td style="padding:12px 16px;${i ? `border-top:1px solid #E6E9EE;` : ""}">
<div style="font:700 15px/21px ${POLICE};color:${COULEURS.nuit};">${echapper(l.nom)}</div>
<div style="font:400 13px/19px ${POLICE};color:${COULEURS.texte};padding-top:2px;">
<span style="display:inline-block;background:${l.nouvelle ? "#E7F6EC" : "#FFF1E0"};color:${l.nouvelle ? "#17703A" : "#9A4E07"};font:700 11px/16px ${POLICE};padding:1px 8px;border-radius:999px;">${l.nouvelle ? "Nouvelle maquette" : `Version ${l.version}`}</span>
&nbsp;${echapper(l.dossier)} · ${echapper(l.taille)}</div>
<div style="font:400 12px/18px ${POLICE};color:${COULEURS.pied};padding-top:2px;">Déposée par ${echapper(l.par)}, ${echapper(l.le)}</div>
</td></tr>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${COULEURS.blanc};border-radius:14px;">${rangs}</table>`;
}
const texteDepots = (lignes: Ligne[]) =>
  lignes.map((l) => `- ${l.nom} — ${l.nouvelle ? "nouvelle maquette" : `version ${l.version}`} — ${l.dossier} — par ${l.par}, ${l.le}`).join("\n");

function courrielDepots(o: { sujet: string; apercu: string; badge: string; titre: string; intro: string; lignes: Ligne[]; projetId: string; raison: string }) {
  const c = COMMUN.fr;
  const lien = `${SITE}?projet=${o.projetId}`;
  const { html, texte } = miseEnPage({
    langue: "fr",
    apercu: o.apercu,
    badge: o.badge,
    titre: o.titre,
    introHtml: echapper(o.intro),
    introTexte: o.intro,
    bouton: { libelle: "Ouvrir le projet", lien },
    visuel: carteDepots(o.lignes),
    visuelTexte: texteDepots(o.lignes),
    secours: c.secours,
    raison: o.raison,
    application: c.application,
    contact: c.contact,
    slogan: c.slogan,
  });
  return { sujet: o.sujet, html, texte };
}

/** E-mail au créateur du projet : quelqu'un d'autre vient d'y déposer une maquette. */
async function courrielDepot(projet: { nom: string; proprietaire: string }, projetId: string, depot: Depot) {
  if (depot.depose_par === projet.proprietaire) return { ignore: "createur" };
  const { data: createur } = await service.from("profils").select("email").eq("id", projet.proprietaire).maybeSingle();
  if (!createur?.email) return { ignore: "sans e-mail" };
  const [ligne] = await decrire(projetId, [depot]);
  const quoi = ligne.nouvelle ? "une nouvelle maquette" : `la version ${ligne.version} d'une maquette`;
  return envoyer(
    createur.email,
    courrielDepots({
      sujet: `${ligne.par} a déposé ${ligne.nouvelle ? "une maquette" : `une version ${ligne.version}`} · ${projet.nom}`,
      apercu: `« ${ligne.nom} » dans ${ligne.dossier}.`,
      badge: "Nouveau dépôt",
      titre: `${ligne.par} a déposé ${quoi}`,
      intro: `Dans votre projet « ${projet.nom} ». Ouvrez-le pour vérifier qu'elle est bien placée et rangée dans le bon dossier.`,
      lignes: [ligne],
      projetId,
      raison: `Vous recevez cet e-mail parce que vous avez créé le projet « ${projet.nom} » sur NexBim.`,
    }),
    { etiquette: "depot" },
  );
}

/**
 * Récapitulatif de la semaine : un e-mail par projet à son créateur et à ses membres, s'il y a eu
 * des dépôts dans les 7 derniers jours. `essai` : une seule adresse reçoit tout (aperçu).
 */
async function recapitulatif(essai?: string) {
  const depuis = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const { data: recents } = await service
    .from("maquettes")
    .select("id, projet_id, nom, serie, dossier_id, depose_par, cree_le, taille")
    .is("supprime_le", null)
    .gt("cree_le", depuis)
    .order("cree_le", { ascending: false })
    .limit(500);
  const parProjet = new Map<string, Depot[]>();
  for (const d of recents ?? []) parProjet.set(d.projet_id, [...(parProjet.get(d.projet_id) ?? []), d as Depot]);
  let envoyes = 0;
  let echecs = 0;
  for (const [projetId, depots] of parProjet) {
    const [{ data: projet }, { data: membres }] = await Promise.all([
      service.from("projets").select("nom, proprietaire").eq("id", projetId).maybeSingle(),
      service.from("membres").select("utilisateur_id").eq("projet_id", projetId),
    ]);
    if (!projet) continue;
    const ids = [...new Set([projet.proprietaire, ...(membres ?? []).map((m) => m.utilisateur_id)])];
    const { data: profils } = await service.from("profils").select("email").in("id", ids);
    const adresses = essai ? [essai] : [...new Set((profils ?? []).map((p) => p.email).filter(Boolean))];
    const lignes = await decrire(projetId, depots.slice(0, 30));
    const n = depots.length;
    const courriel = courrielDepots({
      sujet: `Cette semaine sur « ${projet.nom} » : ${n} dépôt${n > 1 ? "s" : ""} de maquette`,
      apercu: lignes.slice(0, 3).map((l) => l.nom).join(", "),
      badge: "Récap de la semaine",
      titre: n > 1 ? `${n} maquettes déposées cette semaine` : "1 maquette déposée cette semaine",
      intro: `Voici ce qui a été déposé dans le projet « ${projet.nom} » ces 7 derniers jours. Dans NexBim, « Projet » puis « Maquettes » permet de charger les nouvelles versions.`,
      lignes,
      projetId,
      raison: `Vous recevez ce récapitulatif chaque semaine où des maquettes sont déposées, parce que vous faites partie du projet « ${projet.nom} » sur NexBim.`,
    });
    for (const a of adresses) {
      const r = await envoyer(a as string, courriel, { etiquette: "recap_depots" });
      if (r.ok) envoyes++;
      else echecs++;
    }
  }
  return { projets: parProjet.size, envoyes, echecs };
}

// --- Événements venus de la base ------------------------------------------------------------
async function evenement(e: Record<string, unknown>) {
  if (e.evenement === "arrivee") {
    const alertes = await reglage("alertes_admin");
    if (alertes.arrivee !== true) return { ignore: "alertes desactivees" };
    const [{ data: qui }, { data: admin }] = await Promise.all([
      service.from("profils").select("prenom, email, en_ligne_lieu").eq("id", String(e.utilisateur)).maybeSingle(),
      service.from("profils").select("id").eq("email", ADMIN).maybeSingle(),
    ]);
    if (!qui || !admin) return { ignore: "inconnu" };
    return envoyerA([admin.id], {
      title: `🟢 ${nomDe(qui)} est sur NexBim`,
      body: qui.email ?? "",
      tag: `arrivee-${e.utilisateur}`,
    });
  }

  if (e.evenement === "maquette") {
    const projetId = String(e.projet);
    const [{ data: projet }, { data: membres }, { data: auteur }] = await Promise.all([
      service.from("projets").select("nom, proprietaire").eq("id", projetId).maybeSingle(),
      service.from("membres").select("utilisateur_id").eq("projet_id", projetId),
      service.from("profils").select("prenom, email").eq("id", String(e.par)).maybeSingle(),
    ]);
    if (!projet) return { ignore: "projet" };
    const cibles = [projet.proprietaire, ...(membres ?? []).map((m) => m.utilisateur_id)].filter((id) => id !== e.par);
    const [push, courriel] = await Promise.all([
      envoyerA(cibles, {
        title: `Nouvelle maquette · ${projet.nom}`,
        body: `${nomDe(auteur)} a déposé « ${String(e.nom ?? "").replace(/\.ifc$/i, "")} ».`,
        url: `./?projet=${projetId}`,
        tag: `maquette-${projetId}`,
      }),
      (async () => {
        if (!e.id) return { ignore: "sans identifiant" };
        const { data: depot } = await service
          .from("maquettes")
          .select("id, nom, serie, dossier_id, depose_par, cree_le, taille")
          .eq("id", String(e.id))
          .maybeSingle();
        return depot ? courrielDepot(projet, projetId, depot as Depot) : { ignore: "maquette" };
      })().catch((x) => ({ erreur: String(x).slice(0, 120) })),
    ]);
    return { ...push, courriel };
  }

  if (e.evenement === "recap") {
    const essai = typeof e.essai === "string" && /^[^@\s]+@[^@\s]+$/.test(e.essai) ? e.essai : undefined;
    return recapitulatif(essai);
  }

  if (e.evenement === "membre") {
    const projetId = String(e.projet);
    const [{ data: projet }, { data: qui }] = await Promise.all([
      service.from("projets").select("nom, proprietaire").eq("id", projetId).maybeSingle(),
      service.from("profils").select("prenom, email, cree_le").eq("id", String(e.utilisateur)).maybeSingle(),
    ]);
    if (!projet || !qui) return { ignore: "inconnu" };
    // Compte tout juste créé depuis le lien : c'est l'invité qui arrive, on prévient le créateur.
    const nouveau = Date.now() - new Date(qui.cree_le).getTime() < 15 * 60 * 1000;
    if (nouveau) {
      return envoyerA([projet.proprietaire], {
        title: `🎉 ${nomDe(qui)} a rejoint « ${projet.nom} »`,
        body: "Votre invitation a été acceptée : il peut consulter les maquettes du projet.",
        url: `./?projet=${projetId}`,
        tag: `membre-${projetId}`,
      });
    }
    const { data: createur } = await service.from("profils").select("prenom, email").eq("id", projet.proprietaire).maybeSingle();
    return envoyerA([String(e.utilisateur)], {
      title: `Projet partagé · ${projet.nom}`,
      body: `${nomDe(createur)} a partagé ce projet avec vous.`,
      url: `./?projet=${projetId}`,
      tag: `membre-${projetId}`,
    });
  }
  return { ignore: "evenement" };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: ENTETES });
  if (req.method !== "POST") return reponse({ erreur: "METHODE" }, 405);
  let corps: Record<string, unknown> = {};
  try {
    corps = await req.json();
  } catch {
    return reponse({ erreur: "DEMANDE" }, 400);
  }

  try {
    // Appel de la base.
    const cleOutil = req.headers.get("x-cle-outil");
    if (cleOutil) {
      const { data: valide } = await service.rpc("verifier_cle_outil_courriel", { c: cleOutil });
      if (valide !== true) return reponse({ erreur: "INTERDIT" }, 403);
      return reponse(await evenement(corps));
    }

    // Appel de l'appli : personne connectée.
    const jeton = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: qui } = await service.auth.getUser(jeton);
    const moi = qui?.user;
    if (!moi) return reponse({ erreur: "NON_CONNECTE" }, 401);
    const admin = (moi.email ?? "").toLowerCase() === ADMIN && !!moi.email_confirmed_at;

    if (corps.action === "preparer") return reponse({ cle: (await clesVapid()).publique });

    if (corps.action === "tester") {
      const r = await envoyerA([moi.id], {
        title: "🔔 Notifications activées",
        body: "Vous serez prévenu ici des nouvelles maquettes et des invités qui rejoignent vos projets.",
        tag: "nexbim-essai",
      });
      return reponse(r);
    }

    if (corps.action === "envoyer") {
      if (!admin) return reponse({ erreur: "INTERDIT" }, 403);
      const titre = String(corps.titre ?? "").trim().slice(0, 80);
      const texte = String(corps.texte ?? "").trim().slice(0, 240);
      if (!titre) return reponse({ erreur: "TITRE" }, 400);
      let cibles: string[];
      if (corps.cible === "tous") {
        const { data } = await service.from("push_abonnements").select("utilisateur_id");
        cibles = (data ?? []).map((x) => x.utilisateur_id);
      } else {
        cibles = [String(corps.cible ?? "")].filter((x) => /^[0-9a-f-]{36}$/i.test(x));
      }
      return reponse(await envoyerA(cibles, { title: titre, body: texte, tag: `admin-${Date.now()}` }));
    }
    return reponse({ erreur: "DEMANDE" }, 400);
  } catch (e) {
    console.error("notifications", e);
    return reponse({ erreur: "SERVEUR" }, 500);
  }
});
