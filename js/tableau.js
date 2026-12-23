// Tableau de bord The Bureau (Charles, Oscar) : page séparée de l'outil de pointage. Seul le Recouvrement agit : relances
// envoyées avec les fenêtres de l'outil de Patrick (relance-ui.js), avec le mot de passe seul (relais serveur) ou un compte.
// Accès : mot de passe partagé (vérifié par la fonction « tableau », qui renvoie un jeton de 30 jours gardé dans ce
// navigateur), ou session d'un compte autorisé de l'outil de pointage (sans mot de passe).
// Toutes les données passent par la fonction « tableau » ; aucune clé ni donnée dans cette page.

import { calculer, BATIMENTS, CATEGORIES, HORIZON_JOURS, REGLE_OCC, revalorisations, ajouterMois, ajouterJours, PREAVIS_JOURS, codes } from './occupation.js?v=20261214-1';
import { relanceProposee, libModele, libNiveau, MOTIF_PARTI, derniereRelanceHtml } from './relances.js?v=20261223-3';
import { installerRelances } from './relance-ui.js?v=20261223-3';
import { calculerCA, REGLE_CA, DEBUT_LECTURE, LECTURE_CA, NATURES, NATURES_ABO, NATURES_ADD, total as totalCA, moisSuivant } from './ca.js?v=20261214-10';

const C = window.CONFIG || {};
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (v) => Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const eur0 = (v) => Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) + ' €';
const dfr = (s) => (s ? s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4) : '');
const dcourt = (s) => (s ? s.slice(8, 10) + '/' + s.slice(5, 7) : '');
const quand = (d) => `${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
const jours = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);

const CLE_JETON = 'tableau_jeton';
const AUTO_MIN = 10; // minutes entre deux relectures automatiques d'Archie
const ONGLETS = [
  { id: 'revalo', titre: 'Revalorisation 3 %' },
  { id: 'recouvrement', titre: 'Recouvrement' },
  { id: 'ca', titre: 'CA' },
  { id: 'occupation', titre: 'Occupation' },
  { id: 'clients', titre: 'Clients' },
  { id: 'plan', titre: 'Plan' },
];

let sb = null, PRENOM = '', ONGLET = 'recouvrement';
let REC = null; // { R, chargement, maj, erreur, erreurMaj, dernierEssai }
let TRI = 'retard', Q = '', NIV_F = 'tous', ABO_F = 'avec'; // recouvrement : tri, recherche, niveau selon le retard, abonnement en cours (avec / sans / tous)
let DATE_DU = '', DATE_AU = '', CAL = null; // recouvrement : période de facture (AAAA-MM-JJ, bornes incluses) ; CAL = petit calendrier ouvert { mois, debut }
let OCC = null; // { inst: { calcule_le, par, donnees }, chargement, maj, progression, erreur, erreurMaj }
// Filtre bâtiment commun à tous les onglets (demande de Charles, 30/11/2026) : choisi dans un onglet, il vaut partout,
// chiffres du haut compris, et reste choisi à la visite suivante.
const BAT_VALIDES = ['tous', 'TB1', 'TB2', 'TB3', 'TB4'];
let BAT = (() => { try { const v = localStorage.getItem('tb_bat'); return BAT_VALIDES.includes(v) ? v : 'tous'; } catch { return 'tous'; } })();
const dansBat = (code) => BAT === 'tous' || code === BAT;
let OCC_STATUT = 'tous', OCC_Q = '';
let CLI_TRI = 'loyer', CLI_Q = '', CLI_ETAT = 'en_cours'; // clients : tri, recherche, en cours / à venir / échus
/** Client en cours = au moins un contrat en cours aujourd'hui (pas seulement à venir). */
const estEnCours = (c) => (c.abonnements || []).some((a) => !a.a_venir);
/** Clients selon le filtre : en cours, à venir seulement, ou échus (plus aucun contrat, liste à part dans l'instantané). */
const clientsDuFiltre = (D) => (CLI_ETAT === 'echus' ? D?.clients_echus || [] : (D?.clients || []).filter((c) => (CLI_ETAT === 'en_cours') === estEnCours(c)));
const ETATS_CLI = [['en_cours', 'Clients en cours'], ['a_venir', 'Clients à venir'], ['echus', 'Clients échus']];
let RV_STATUT = 'a_traiter', RV_CAT = 'bureaux', RV_Q = '';
let PLANS = null, PLAN_BAT = BAT !== 'tous' ? BAT : 'TB1', PLAN_CHOIX = null, PLAN_STATUT = 'tous', PLAN_Q = ''; // plans d'étage, bâtiment affiché, bureau cliqué, filtres
const CLI_OUVERTS = new Set(); // fiches clients dépliées
const OCC_PERIME_H = 12; // l'instantané est recalculé à l'ouverture s'il a plus de 12 heures
const OUVERTS = new Set();
let CA = null; // { inst: { calcule_le, par, donnees }, chargement, maj, progression, erreur, erreurMaj }
let CA_PER = 'glissant', CA_MOIS = null, CA_Q = ''; // période affichée ; mois du détail par client

// ---------------------------------------------------------------------------- relances (mêmes fenêtres que l'outil de Patrick)
// Tout le monde voit la même liste et les mêmes boutons (demande de Charles, 04/12/2026). Avec un compte autorisé de l'outil
// ouvert dans ce navigateur, les fenêtres lisent et écrivent directement ; sinon (mot de passe du tableau de bord seul, cas
// d'Oscar : demande de Charles du 07/12/2026), tout passe par la fonction « tableau » (actions rel_*), qui vérifie la session
// du tableau de bord puis relaie l'envoi à la fonction « relance » (contacts de facturation Archie seulement).
let COMPTE = null; // { email } : session de l'outil de pointage ouverte dans ce navigateur
const CLE_ADRESSE = 'tb_adresse'; // adresse « Réponses à » retenue après un envoi réussi (relais)
const adresseRetenue = () => { try { return localStorage.getItem(CLE_ADRESSE) || ''; } catch { return ''; } };
/** Appel relayé : une session du tableau de bord terminée renvoie à l'écran du mot de passe. */
const relai = (quoi, extra) => appel(quoi, extra).catch((e) => { if (e.statut === 401) { fermerFenetre(true); sessionPerdue(e); } throw e; });
const RELAIS = {
  historique: (g) => relai('rel_historique', { group_uuid: g }),
  historiqueMasse: async (groupes) => (await relai('rel_historique_masse', { groupes })).relances,
  contexte: () => relai('rel_contexte'),
  emailTexte: async (id) => (await relai('rel_email', { id })).texte,
  async envoyer(corps) {
    const r = await appelBrut('rel_envoyer', { corps });
    if (r.statut === 401) { fermerFenetre(true); sessionPerdue({ statut: 401, message: r.j?.error || 'Session terminée' }); }
    if (r.statut >= 200 && r.statut < 300) {
      if (r.j?.email?.statut === 'ok') try { localStorage.setItem(CLE_ADRESSE, corps.repondre_a); } catch { /* stockage indisponible */ }
      return { data: r.j, statut: r.statut, msg: null };
    }
    return { data: r.j, statut: r.statut, msg: r.j?.error || `Erreur ${r.statut}` };
  },
  exclure: (g, client, motif) => relai('rel_exclure', { group_uuid: g, client, motif }),
  reintegrer: (g) => relai('rel_reintegrer', { group_uuid: g }),
  noter: (champs) => relai('rel_noter', champs),
  retirer: (id) => relai('rel_retirer', { id }),
};
let VISIBLES = new Set(); // clients affichés (pour « tout cocher »)
let OCCUPE = false; // un email part : la fenêtre ne se ferme pas
const RS = { get relances() { return REC?.R || null; } }; // état lu et rangé par les fenêtres de relance
function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('show'), 3600); }
function fermerFenetre(force = false) {
  if (OCCUPE && force !== true) return;
  $('#mbg').classList.remove('show');
  const m = $('#modal'); m.className = 'modal'; m.dataset.cle = '';
}
/** Après un envoi : la liste relit le calendrier enregistré (recalculé avec la relance qui vient de partir). */
async function rechargerRecouvrement() {
  const etat = REC; if (!etat) return;
  try { const R = await appel('recouvrement'); if (REC === etat) { etat.R = R; etat.erreur = null; } } catch (e) { if (!sessionPerdue(e)) toast(`Liste non rafraîchie : ${e.message}`); }
}
const RU = installerRelances({
  sb: () => sb, etat: () => RS, email: () => COMPTE?.email || adresseRetenue(), toast, fermer: () => fermerFenetre(), rendre: () => rendu(),
  occupe: (v) => (v === undefined ? OCCUPE : (OCCUPE = v)), apresEnvoi: rechargerRecouvrement, visibles: () => VISIBLES,
  api: () => (COMPTE ? null : RELAIS),
  journal: (action, champs = {}) => (COMPTE
    ? sb.from('journal').insert({ action, releve_id: null, ...champs }).then(({ error }) => { if (error) console.warn('Journal :', error.message); })
    : appel('rel_journal', { action, resultat: champs.resultat || '' }).catch((e) => console.warn('Journal :', e.message))),
});
window.A = { ...RU.actions, fermer: () => fermerFenetre() };
async function lireCompte() {
  // accès direct seulement pour un compte de la liste d'autorisation ; tout autre cas passe par le relais (mot de passe)
  try {
    const { data } = await sb.auth.getSession();
    const email = data.session?.user?.email;
    const acces = email ? (await sb.rpc('mon_acces')).data : null;
    COMPTE = email && acces === 'complet' ? { email } : null;
  } catch { COMPTE = null; }
}

// ---------------------------------------------------------------------------- appels à la fonction « tableau »
/** Appel à la fonction « tableau » → { statut, j } (réponse lue telle quelle, erreurs comprises). */
async function appelBrut(quoi, extra = {}) {
  const headers = { 'Content-Type': 'application/json', apikey: C.SUPABASE_ANON_KEY };
  const corps = { quoi, ...extra };
  const jeton = localStorage.getItem(CLE_JETON);
  if (jeton && !('mdp' in extra)) corps.jeton = jeton;
  else if (sb && quoi !== 'entrer') {
    const { data } = await sb.auth.getSession();
    if (data.session) headers.Authorization = `Bearer ${data.session.access_token}`;
  }
  const r = await fetch(`${C.SUPABASE_URL}/functions/v1/tableau`, { method: 'POST', headers, body: JSON.stringify(corps) });
  return { statut: r.status, j: await r.json().catch(() => ({})) };
}
async function appel(quoi, extra = {}) {
  const { statut, j } = await appelBrut(quoi, extra);
  if (statut < 200 || statut >= 300) { const e = new Error(j.error || `Erreur ${statut}`); e.statut = statut; throw e; }
  return j;
}
/** Session terminée ou tableau fermé : retour à l'écran du mot de passe. */
function sessionPerdue(e) {
  if (e.statut !== 401) return false;
  localStorage.removeItem(CLE_JETON);
  vueEntree(e.message);
  return true;
}

// ---------------------------------------------------------------------------- entrée
function vueEntree(msg) {
  PRENOM = ''; REC = null;
  $('#who').textContent = ''; $('#b-out').hidden = true; $('#nav').innerHTML = '';
  $('#main').innerHTML = `<div class="center"><h2>Tableau de bord</h2><p>Saisissez le mot de passe du tableau de bord.</p>
    <form class="form" id="f-entree" autocomplete="off">
      <label for="prenom">Votre prénom</label>
      <select id="prenom" required><option value="">Choisir…</option><option>Charles</option><option>Oscar</option><option>Patrick</option><option value="*">Autre…</option></select>
      <input id="prenom-autre" placeholder="Prénom" maxlength="30" hidden>
      <label for="mdp">Mot de passe</label>
      <input id="mdp" type="password" autocomplete="current-password" required>
      <button class="btn primary" id="b-entrer">Entrer</button>
      <div class="err" id="err">${esc(msg || '')}</div>
    </form></div>`;
  const dernier = localStorage.getItem('tableau_prenom');
  if (dernier) {
    const s = $('#prenom');
    if ([...s.options].some((o) => o.value === dernier || o.text === dernier)) s.value = dernier;
    else { s.value = '*'; $('#prenom-autre').hidden = false; $('#prenom-autre').value = dernier; }
  }
  $('#prenom').addEventListener('change', (e) => { $('#prenom-autre').hidden = e.target.value !== '*'; });
  $('#f-entree').addEventListener('submit', async (e) => {
    e.preventDefault();
    const choix = $('#prenom').value;
    const prenom = (choix === '*' ? $('#prenom-autre').value : choix).trim();
    if (!prenom) { $('#err').textContent = 'Indiquez votre prénom.'; return; }
    $('#b-entrer').disabled = true; $('#err').textContent = '';
    try {
      localStorage.removeItem(CLE_JETON);
      const r = await appel('entrer', { mdp: $('#mdp').value, prenom });
      localStorage.setItem(CLE_JETON, r.jeton);
      localStorage.setItem('tableau_prenom', prenom);
      entrer(r.prenom);
    } catch (err) {
      $('#b-entrer').disabled = false; $('#err').textContent = err.message;
    }
  });
}
function entrer(prenom) {
  PRENOM = prenom;
  if (sb) lireCompte();
  $('#who').textContent = prenom; $('#b-out').hidden = !localStorage.getItem(CLE_JETON);
  rendu();
  demarrerRecouvrement();
  demarrerOccupation();
  demarrerCA();
  chargerRegles();
  chargerPlans();
}

// ---------------------------------------------------------------------------- recouvrement (données de la fonction « suivi »)
async function demarrerRecouvrement() {
  REC = { R: null, chargement: true, maj: false };
  const etat = REC;
  rendu();
  try { etat.R = await appel('recouvrement'); } catch (e) { if (sessionPerdue(e)) return; etat.erreur = e.message; }
  if (REC !== etat) return;
  etat.chargement = false;
  rendu();
  actualiser();
}
async function actualiser() {
  const etat = REC;
  if (!etat || etat.maj) return;
  etat.maj = true; etat.erreurMaj = null; etat.dernierEssai = Date.now();
  rendu();
  try {
    const R = await appel('recouvrement_actualiser');
    if (REC !== etat) return;
    etat.R = R; etat.erreur = null;
  } catch (e) {
    if (sessionPerdue(e)) return;
    etat.erreurMaj = e.message;
  }
  etat.maj = false;
  if (REC === etat) rendu();
}

// ---------------------------------------------------------------------------- rendu
// Mise en page commune : onglets dans l'en-tête, puis pour chaque onglet un titre, l'état de fraîcheur des données,
// au plus quatre chiffres clés, et des listes filtrables (recherche + listes déroulantes).
function nav() {
  const R = REC?.R, T = OCC?.inst?.donnees?.total, K = OCC?.inst?.donnees?.clients, RV = lignesRevalo();
  const nb = {
    revalo: RV ? RV.filter((r) => r.cat === 'bureaux' && A_TRAITER.has(r.statut)).length : null,
    recouvrement: R ? R.clients.filter((c) => !c.exclu && !c.parti).length : null,
    occupation: T ? pct(T.surface_occupee, T.surface) : null,
    clients: K ? K.length : null,
    plan: null,
    ca: null,
  };
  $('#nav').innerHTML = ONGLETS.map((o) => `<a class="${ONGLET === o.id ? 'on' : ''}" href="#${o.id}">${esc(o.titre)}${nb[o.id] != null && nb[o.id] !== 0
    ? ` <span class="nb ${o.id === 'revalo' || o.id === 'recouvrement' ? 'alerte' : ''}">${esc(nb[o.id])}</span>` : ''}</a>`).join('');
}

/** Titre de l'onglet, phrase de contexte, fraîcheur des données à droite. */
function tete(titre, phrase, fraicheur = '') {
  return `<div class="tete"><div><h1>${esc(titre)}</h1>${phrase ? `<p>${phrase}</p>` : ''}</div><div class="fraicheur">${fraicheur}</div></div>`;
}
/** Fraîcheur : date du dernier calcul, lecture en cours, erreur, bouton « Actualiser ». */
function fraicheur(date, enCours, erreur, id, progression = '') {
  return `${enCours ? `<span class="spin"></span><span>Lecture d'Archie${progression ? ` · <span id="occ-progression">${esc(progression)}</span>` : '…'}</span>`
    : erreur ? `<span class="ko">Archie non relu : ${esc(erreur)}</span>`
      : date ? `<span>Mis à jour le ${esc(quand(new Date(date)))}</span>` : ''}
    <span>·</span><button class="lienbtn" id="${id}" ${enCours ? 'disabled' : ''}>Actualiser</button>`;
}
/** Chiffres clés : [{ l, v, s, c }] (c : classe de la valeur, « neg » ou « pos »). */
function kpis(L) {
  return `<div class="kpis">${L.map((k) => `<div class="kpi"><div class="l">${esc(k.l)}</div><div class="v ${k.c || ''}">${esc(k.v)}</div>${k.s ? `<div class="s">${esc(k.s)}</div>` : ''}</div>`).join('')}</div>`;
}
/** Liste déroulante de filtre, liée à une variable d'état (data-f). */
function choix(f, valeur, options) {
  return `<select class="choix-f ${valeur !== options[0][0] ? 'actif' : ''}" data-f="${f}">${options.map(([k, t]) => `<option value="${esc(k)}" ${k === valeur ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
}
const OPT_BATS = (tous = 'Tous les bâtiments') => [['tous', tous], ...BATIMENTS.map((b) => [b.code, `${b.code} · ${b.nom}`])];
const attente = (t = 'Chargement…') => `<div class="center"><div class="big-spin"></div><p>${esc(t)}</p></div>`;

function rendu() {
  if (!PRENOM) return;
  nav();
  const m = $('#main');
  const defilement = window.scrollY, actif = document.activeElement?.id, curseur = ['q', 'oq', 'cq', 'rq', 'pq', 'kq'].includes(actif) ? document.activeElement.selectionStart : null;
  const vues = { recouvrement: [vueRecouvrement, lignes, 'q', (v) => (Q = v)], occupation: [vueOccupation, lignesBureaux, 'oq', (v) => (OCC_Q = v)], clients: [vueClients, lignesClients, 'cq', (v) => (CLI_Q = v)], revalo: [vueRevalo, lignesRevaloTable, 'rq', (v) => (RV_Q = v)], ca: [vueCA, lignesClientsCA, 'kq', (v) => (CA_Q = v)], plan: [vuePlan, null, 'pq', (v) => { PLAN_Q = v; surlignerPlan(); }] };
  const [vue, remplir, idq, poser] = vues[ONGLET] || vues.recouvrement;
  document.body.classList.toggle('large', vue === vueRecouvrement);
  m.innerHTML = vue();
  const q = $('#' + idq);
  if (q) { q.addEventListener('input', (e) => { poser(e.target.value); remplir?.(); }); if (curseur !== null && actif === idq) { q.focus(); q.setSelectionRange(curseur, curseur); } }
  remplir?.();
  if (ONGLET === 'plan') { surlignerPlan(); afficherChoixPlan(); }
  window.scrollTo(0, defilement);
}

/** Code du bâtiment d'une facture ou d'un avoir, d'après son site (« 25 rue du 4 Septembre » → TB3). */
const batDuSite = (site) => BATIMENTS.find((b) => b.nom.toLowerCase() === String(site || '').trim().toLowerCase())?.code || null;
/** Facture dans la période de facture choisie (bornes incluses) ; une facture sans date n'y est jamais. */
const dansPeriode = (f) => (!DATE_DU && !DATE_AU) || (Boolean(f.date) && (!DATE_DU || f.date >= DATE_DU) && (!DATE_AU || f.date <= DATE_AU));
/** Clients du recouvrement limités au bâtiment et à la période de facture choisis : seules ces factures comptent
 *  (les avoirs suivent le bâtiment, pas la période : ils peuvent solder n'importe quelle facture du client). */
function clientsRec(R) {
  if (BAT === 'tous' && !DATE_DU && !DATE_AU) return R.clients;
  return R.clients.map((c) => {
    const factures = c.factures.filter((f) => (BAT === 'tous' || batDuSite(f.site) === BAT) && dansPeriode(f));
    if (!factures.length) return null;
    if (BAT === 'tous' && factures.length === c.factures.length) return c;
    const avoirs = (c.avoirs || []).filter((a) => BAT === 'tous' || batDuSite(a.site) === BAT);
    const total = Math.round(factures.reduce((s, f) => s + Number(f.reste || 0), 0) * 100) / 100;
    const total_avoirs = Math.round(avoirs.reduce((s, a) => s + Number(a.reste || 0), 0) * 100) / 100;
    // un même bâtiment = une même société : l'avoir peut solder l'impayé jusqu'à son montant ; tous bâtiments : la part
    // imputable calculée par la fonction « suivi » (sociétés comprises), plafonnée au reste dû des factures retenues
    const imputables = BAT === 'tous' ? Math.min(total, c.avoirs_imputables || 0) : Math.min(total, total_avoirs);
    return { ...c, factures, avoirs, sites: BAT === 'tous' ? c.sites : [BATIMENTS.find((b) => b.code === BAT).nom], total, total_avoirs, avoirs_imputables: imputables,
      couverture: imputables >= total - 0.01 && total > 0 ? 'totale' : imputables > 0.005 ? 'partielle' : null,
      retard_max: Math.max(...factures.map((f) => f.retard ?? (f.echeance ? jours(R.aujourdhui, f.echeance) : 0))),
      niveau_retard: Math.max(...factures.map((f) => f.niveau_retard || 0)) };
  }).filter(Boolean);
}
// ---------------------------------------------------------------------------- période de facture (petit calendrier)
// Demande de Charles (15/12/2026) : choisir une période de facture avec un petit calendrier. Un premier clic fixe le début,
// un second la fin ; raccourcis (ce mois-ci, mois dernier…), clic sur le nom du mois = tout le mois, saisie directe possible.
const MOIS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const pad2 = (n) => String(n).padStart(2, '0');
const finMois = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate(); // m de 1 à 12
const moisEntier = (y, m) => [`${y}-${pad2(m)}-01`, `${y}-${pad2(m)}-${pad2(finMois(y, m))}`];
const decalerMois = (ym, n) => { let y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + n; while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; } return `${y}-${pad2(m)}`; };
const aujRec = () => REC?.R?.aujourdhui || new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());
function raccourcisPeriode(auj) {
  const y = Number(auj.slice(0, 4)), m = Number(auj.slice(5, 7)), fin = moisEntier(y, m)[1];
  const prec = decalerMois(auj.slice(0, 7), -1);
  return [['Ce mois-ci', ...moisEntier(y, m)], ['Mois dernier', ...moisEntier(Number(prec.slice(0, 4)), Number(prec.slice(5, 7)))],
    ['3 derniers mois', decalerMois(auj.slice(0, 7), -2) + '-01', fin], ['6 derniers mois', decalerMois(auj.slice(0, 7), -5) + '-01', fin],
    [`Année ${y}`, `${y}-01-01`, `${y}-12-31`], [`Année ${y - 1}`, `${y - 1}-01-01`, `${y - 1}-12-31`]];
}
function libPeriode() {
  if (!DATE_DU && !DATE_AU) return 'Toutes les dates de facture';
  if (DATE_DU && DATE_AU) return DATE_DU === DATE_AU ? `Factures du ${dfr(DATE_DU)}` : `Factures du ${dfr(DATE_DU)} au ${dfr(DATE_AU)}`;
  return DATE_DU ? `Factures depuis le ${dfr(DATE_DU)}` : `Factures jusqu'au ${dfr(DATE_AU)}`;
}
function periodeHtml() {
  const actif = Boolean(DATE_DU || DATE_AU);
  let h = `<button class="choix-f per-btn ${actif ? 'actif' : ''}" data-per="ouvrir" title="Filtrer par date de facture">${esc(libPeriode())}</button>`
    + (actif ? '<button class="per-x" data-per="effacer" title="Toutes les dates de facture">×</button>' : '');
  if (!CAL) return h;
  const auj = aujRec(), y = Number(CAL.mois.slice(0, 4)), m = Number(CAL.mois.slice(5, 7));
  const decal = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // semaine commençant le lundi
  const du = CAL.debut || DATE_DU, au = CAL.debut ? CAL.debut : DATE_AU;
  let cases = '<span></span>'.repeat(decal);
  for (let d = 1; d <= finMois(y, m); d++) {
    const j = `${y}-${pad2(m)}-${pad2(d)}`;
    const cl = [j === auj ? 'auj' : '', du && au && j >= du && j <= au ? 'dans' : '', j === du || j === au ? 'borne' : ''].filter(Boolean).join(' ');
    cases += `<button class="${cl}" data-per="jour" data-j="${j}">${d}</button>`;
  }
  return h + `<div class="per-pop">
    <div class="per-raccourcis">${raccourcisPeriode(auj).map(([l, a, b]) => `<button data-per="raccourci" data-du="${a}" data-au="${b}" class="${a === DATE_DU && b === DATE_AU ? 'on' : ''}">${esc(l)}</button>`).join('')}
      <button data-per="effacer" class="${actif ? '' : 'on'}">Toutes les dates</button></div>
    <div class="per-cal">
      <div class="per-tete"><button data-per="prec" title="Mois précédent">‹</button><button data-per="mois" title="Choisir tout le mois">${MOIS_FR[m - 1]} ${y}</button><button data-per="suiv" title="Mois suivant">›</button></div>
      <div class="per-jours">${['lu', 'ma', 'me', 'je', 've', 'sa', 'di'].map((x) => `<span class="js">${x}</span>`).join('')}${cases}</div>
      <p class="per-aide">${CAL.debut ? `Début : ${dfr(CAL.debut)}. Cliquez la date de fin.` : 'Cliquez la date de début, puis la date de fin.'}</p>
      <div class="per-saisie"><label>Du <input type="date" data-per="du" value="${DATE_DU}"></label><label>au <input type="date" data-per="au" value="${DATE_AU}"></label></div>
    </div></div>`;
}
const majPeriode = () => {
  const z = $('#periode'); if (!z) return;
  z.innerHTML = periodeHtml();
  // calendrier gardé dans l'écran : décalé vers la gauche s'il dépasse à droite
  const p = z.querySelector('.per-pop'); if (p) { const r = p.getBoundingClientRect(); if (r.right > window.innerWidth - 8) p.style.left = `${Math.round(window.innerWidth - 8 - r.right)}px`; }
};
document.addEventListener('click', (e) => {
  const z = $('#periode');
  if (!z) return;
  if (!z.contains(e.target)) { if (CAL) { CAL = null; majPeriode(); } return; }
  const b = e.target.closest('[data-per]'); if (!b || b.tagName === 'INPUT') return;
  const fixer = (du, au) => { DATE_DU = du; DATE_AU = au; CAL = null; rendu(); };
  switch (b.dataset.per) {
    case 'ouvrir': CAL = CAL ? null : { mois: (DATE_DU || aujRec()).slice(0, 7), debut: '' }; return majPeriode();
    case 'effacer': return fixer('', '');
    case 'raccourci': return fixer(b.dataset.du, b.dataset.au);
    case 'prec': case 'suiv': CAL.mois = decalerMois(CAL.mois, b.dataset.per === 'prec' ? -1 : 1); return majPeriode();
    case 'mois': return fixer(...moisEntier(Number(CAL.mois.slice(0, 4)), Number(CAL.mois.slice(5, 7))));
    case 'jour': {
      const j = b.dataset.j;
      if (!CAL.debut) { CAL.debut = j; return majPeriode(); }
      return fixer(...[CAL.debut, j].sort());
    }
  }
});
document.addEventListener('change', (e) => {
  const i = e.target.closest('#periode input[data-per]'); if (!i) return;
  if (i.dataset.per === 'du') DATE_DU = i.value; else DATE_AU = i.value;
  if (DATE_DU && DATE_AU && DATE_DU > DATE_AU) [DATE_DU, DATE_AU] = [DATE_AU, DATE_DU];
  CAL = null; rendu();
});

// Liste, colonnes et règles identiques à l'écran « Relances » de l'outil de Patrick (demande de Charles, 02/12/2026) :
// mêmes clients (exclus affichés et signalés, clients partis à part), même relance proposée, mêmes rappels Archie.
const NIV_REC = [['tous', 'Tous les niveaux'], ['5', 'Niveau 5 · ultime'], ['4', 'Niveau 4'], ['3', 'Niveau 3'], ['2', 'Niveau 2'], ['1', 'Niveau 1']];
const actifsRec = (L) => L.filter((c) => !c.exclu && !c.parti);
// filtre « abonnement en cours » (demande de Charles, 15/12/2026) : « avec » = la liste des relances (par défaut),
// « sans » = clients sans abonnement en cours dans Archie (plus relancés), « tous » = les deux
const filtreAbo = (L) => (ABO_F === 'sans' ? L.filter((c) => c.parti) : ABO_F === 'avec' ? L.filter((c) => !c.parti) : L);
const OPT_ABO = (tous) => { const n = tous.filter((c) => c.parti).length;
  return [['avec', `Avec abonnement en cours (${tous.length - n})`], ['sans', `Sans abonnement en cours (${n})`], ['tous', `Tous les clients (${tous.length})`]]; };

function vueRecouvrement() {
  if (!REC || (REC.chargement && !REC.R)) return attente();
  const R = REC.R;
  let h = tete('Recouvrement', 'Clients en retard de paiement et relance proposée : la même liste que l\'écran Relances de l\'outil de Patrick.', fraicheur(R?.calcule_le, REC.maj, REC.erreurMaj, 'b-actualiser'));
  if (REC.erreur && !R) return h + `<div class="empty">Chargement impossible : ${esc(REC.erreur)}</div>`;
  if (!R) return h + `<div class="empty">Lecture d'Archie en cours…</div>`;
  const tous = clientsRec(R), base = filtreAbo(tous);
  // chiffres clés selon le filtre : « avec » = clients à relancer (exclus à part, comme avant) ; « sans » et « tous » = clients affichés
  const cibles = ABO_F === 'avec' ? actifsRec(base) : base;
  const exclus = base.filter((c) => c.exclu && !c.parti);
  const somme = (L) => L.reduce((s, c) => s + c.total, 0);
  const A = cibles.filter((c) => c.avoirs?.length);
  h += kpis([
    { l: ABO_F === 'sans' ? 'Clients sans abonnement en cours' : ABO_F === 'tous' ? 'Clients en retard' : 'Clients à relancer', v: String(cibles.length), s: `${(() => { const n = cibles.reduce((s, c) => s + c.factures.length, 0); return `${n} facture${n > 1 ? 's' : ''}`; })()}${ABO_F === 'sans' ? ' · non relancés' : ''}` },
    { l: 'Restant dû', v: eur0(somme(cibles)), c: 'neg' },
    { l: 'Exclus · ne pas relancer', v: String(exclus.length), s: exclus.length ? eur0(somme(exclus)) : '' },
    { l: 'Avoirs disponibles', v: eur0(A.reduce((s, c) => s + (c.total_avoirs || 0), 0)), s: (() => { const n = A.filter((c) => c.couverture === 'totale').length; return `${A.length} client${A.length > 1 ? 's' : ''}${n ? ` · ${n} entièrement couvert${n > 1 ? 's' : ''}` : ''}`; })() },
  ]);
  // factures des clients retenus, par niveau selon le retard (même tableau que l'outil de Patrick)
  const F = cibles.flatMap((c) => c.factures);
  h += `<div class="niveaux">${[1, 2, 3, 4, 5].map((n) => { const L = F.filter((f) => f.niveau_retard === n); return `<div class="nv${NIV_F === String(n) ? ' on' : ''}" data-niv="${n}"><div class="l">${esc(libNiveau(n))}</div><div class="v">${L.length} facture${L.length > 1 ? 's' : ''}</div><div class="s">${eur0(L.reduce((s, f) => s + Number(f.reste || 0), 0))}</div></div>`; }).join('')}</div>`;
  h += `<p class="note envoi">Prochain créneau automatique : ${R.creneau ? `${dfr(R.creneau)} à 8 h` : '—'}${R.actives ? '' : ' · envoi automatique désactivé : les relances partent à la main (bouton Relancer)'}${R.hors?.factures ? ` · hors périmètre (échues avant le 01/09/2026) : ${R.hors.factures} facture${R.hors.factures > 1 ? 's' : ''}, ${eur0(R.hors.total)}` : ''}.</p>`;
  h += `<div class="filtres"><input class="search" id="q" placeholder="Client, email, facture…" value="${esc(Q)}">
    ${choix('BAT', BAT, OPT_BATS())}
    <div class="periode" id="periode">${periodeHtml()}</div>
    ${choix('ABO_REC', ABO_F, OPT_ABO(tous))}
    ${choix('NIV_REC', NIV_F, NIV_REC)}
    ${choix('TRI', TRI, [['retard', 'Trier par retard'], ['montant', 'Trier par montant'], ['relances', 'Trier par relances']])}
    <span class="compte-res" id="rec-compte"></span></div>
    <div class="selbar" id="rel-sel">${RU.barreSel()}</div>
    <div class="tablewrap"><table class="rec"><thead><tr><th class="c-sel"><input type="checkbox" class="cb" id="rel-tout" onchange="A.selTout(this.checked)" title="Cocher les clients affichés à relancer aujourd'hui (avec un contact, impayé non couvert par un avoir)"></th><th>Client</th><th>Factures en retard</th><th class="num">Reste dû</th><th class="num">Retard max</th><th>Dernière relance</th><th>Relance proposée</th><th class="num">Action</th></tr></thead><tbody id="corps"></tbody></table></div>
    ${(() => { if (!DATE_DU && !DATE_AU) return ''; const n = R.clients.reduce((s, c) => s + c.factures.filter((f) => !f.date).length, 0);
      return n ? `<p class="note">${n} facture${n > 1 ? 's' : ''} sans date de facture enregistrée, donc hors période : cliquez « Actualiser » pour relire les dates dans Archie.</p>` : ''; })()}
    <p class="note">La relance proposée suit les relances envoyées par l'outil et celles notées à la main (téléphone, vive voix) ; les rappels automatiques d'Archie sont indiqués à part.</p>
    <div style="height:60px"></div>`;
  return h;
}

function lignes() {
  const R = REC?.R; if (!R || !$('#corps')) return;
  const tous = clientsRec(R), actifs = actifsRec(tous);
  const q = Q.trim().toLowerCase();
  const L = filtreAbo(tous).filter((c) => (NIV_F === 'tous' || c.niveau_retard === Number(NIV_F))
    && (!q || [c.client, c.manager, c.manager_email, ...(c.contacts || []), ...c.factures.map((f) => f.ref)].join(' ').toLowerCase().includes(q)));
  const cle = { retard: (c) => c.retard_max, montant: (c) => c.total, relances: (c) => c.relances.length };
  // clients à relancer d'abord, puis exclus, puis clients partis (comme l'outil de Patrick, qui grise les deux derniers)
  const rang = (c) => (c.parti ? 2 : c.exclu ? 1 : 0);
  L.sort((a, b) => rang(a) - rang(b) || cle[TRI](b) - cle[TRI](a) || b.retard_max - a.retard_max);
  const nA = L.filter((c) => !c.exclu && !c.parti).length, nS = L.filter((c) => c.parti).length;
  $('#rec-compte').textContent = ABO_F === 'sans' ? `${nS} client${nS > 1 ? 's' : ''} sans abonnement en cours, non relancé${nS > 1 ? 's' : ''}`
    : (nA === actifs.length ? `${actifs.length} clients à relancer` : `${nA} sur ${actifs.length} clients à relancer`) + (ABO_F === 'tous' && nS ? ` · ${nS} sans abonnement en cours` : '');
  VISIBLES = new Set(L.filter((c) => c.group_uuid).map((c) => c.group_uuid));
  $('#corps').innerHTML = L.length ? L.map((c) => ligne(c, R)).join('')
    : `<tr><td colspan="8" class="empty">${tous.length ? 'Aucun client ne correspond.' : DATE_DU || DATE_AU ? 'Aucune facture en retard dans cette période.' : 'Aucune facture en retard.'}</td></tr>`;
  const t = $('#rel-tout'); if (t) { const A = RU.aCocher(); t.disabled = !A.length; }
  RU.majSel();
}

/** Avoirs Archie disponibles : même phrase que l'outil de Patrick (à imputer dans Archie avant de relancer). */
function avoirRec(c) {
  if (!c.avoirs?.length) return '';
  const portee = c.couverture === 'totale' ? 'suffit à solder tout l\'impayé'
    : c.couverture === 'partielle' ? `peut solder ${eur(c.avoirs_imputables)} sur ${eur(c.total)}` : 'émis par une autre société : ne peut pas solder ces factures';
  return `<div class="avoir">Avoir disponible : <b>${eur(c.total_avoirs)}</b> · ${portee}${c.avoirs.map((a) =>
    `<div class="sub">${esc(a.ref || 'sans numéro')}${a.date ? ` du ${dfr(a.date)}` : ''} · ${esc(a.site || '')} · ${eur(a.reste)}</div>`).join('')}</div>`;
}
/** Dernière relance : même affichage que l'outil de Patrick (date, niveau, moyen, auteur, commentaire, rappels Archie). */
const derniereRec = (c, R) => derniereRelanceHtml(c, R.aujourdhui);
/** Relance proposée : la même que l'outil de Patrick ; aucune pour un client exclu ou parti. */
function proposeeRec(c, R) {
  if (c.parti) return '<span class="sub">aucune (plus d\'abonnement)</span>';
  if (c.exclu) return '<span class="sub">aucune (exclu)</span>';
  const p = relanceProposee(c, R.aujourdhui);
  return `<span class="niv">${esc(libModele(p.code))}</span><div class="sub">${p.aRelancer ? 'à relancer' : `pas avant le ${dfr(p.des)}`}</div>`;
}

function ligne(c, R) {
  // même ligne que l'écran Relances de l'outil de Patrick (demande de Charles, 04/12/2026) : une facture par ligne,
  // retard en clair, boutons Relancer / Historique / Exclure dans la colonne Action
  const facs = c.factures.slice(0, 6).map((f) => `<div><span class="ref">${esc(f.ref)}</span>${f.date ? ` du ${dfr(f.date)}` : ''} · ${esc(f.site)} · <span class="insec">éch. ${dfr(f.echeance)} · ${eur(f.reste)}</span></div>`).join('')
    + (c.factures.length > 6 ? `<div class="sub">+ ${c.factures.length - 6} autre(s)</div>` : '');
  const etiquettes = (c.particulier ? '<span class="tag">Particulier : pas de frais de 40 €</span>' : '')
    + (c.parti ? `<span class="tag gris">${esc(MOTIF_PARTI)} : non relancé</span>` : '')
    + (c.exclu ? `<span class="tag gris">Exclu${c.exclu.motif ? ' : ' + esc(c.exclu.motif) : ''}</span>` : '');
  const g = c.group_uuid;
  const actions = !g ? '' : (!c.exclu && !c.parti ? `<button class="btn sm primary" onclick="A.relanceBox('${g}')">Relancer</button>` : '')
    + `<button class="btn sm" onclick="A.noterBox('${g}')" title="Relance faite par téléphone ou de vive voix">Noter une relance</button>`
    + `<button class="btn sm" onclick="A.historiqueBox('${g}')">Historique</button>`
    + (c.exclu ? `<button class="btn sm" onclick="A.reintegrer('${g}')">Réintégrer</button>` : `<button class="btn sm danger" onclick="A.exclureBox('${g}')">Exclure</button>`);
  return `<tr class="${c.exclu || c.parti ? 'eteint' : ''}">
    <td class="c-sel">${RU.caseRel(c)}</td>
    <td class="c-client"><div class="client">${esc(c.client)}</div>${etiquettes ? `<div class="tags">${etiquettes}</div>` : ''}${avoirRec(c)}
      ${c.contacts?.length ? `<div class="sub contact">✉ ${esc(c.contacts.join(', '))}</div>` : '<div class="sub">aucun contact de facturation dans Archie</div>'}</td>
    <td class="c-facs facs">${facs}</td>
    <td class="num c-montant"><span class="montant">${eur(c.total)}</span></td>
    <td class="num c-retard">${c.retard_max} j</td>
    <td class="c-rel">${derniereRec(c, R)}</td>
    <td class="c-prop">${proposeeRec(c, R)}</td>
    <td class="num c-act"><div class="boutons">${actions}</div></td>
  </tr>`;
}

// ---------------------------------------------------------------------------- événements
/** Filtres en liste déroulante : variable d'état modifiée, puis liste rafraîchie (sans redessiner la page). */
const FILTRES = {
  TRI: [(v) => (TRI = v), () => lignes()],
  NIV_REC: [(v) => (NIV_F = v), () => lignes()],
  ABO_REC: [(v) => (ABO_F = v), () => rendu()],
  BAT: [(v) => { BAT = v; if (v !== 'tous') PLAN_BAT = v; try { localStorage.setItem('tb_bat', v); } catch { /* stockage indisponible */ } }, () => rendu()],
  OCC_STATUT: [(v) => (OCC_STATUT = v), () => lignesBureaux()],
  CLI_TRI: [(v) => (CLI_TRI = v), () => lignesClients()],
  CLI_ETAT: [(v) => (CLI_ETAT = v), () => rendu()],
  RV_STATUT: [(v) => (RV_STATUT = v), () => lignesRevaloTable()], RV_CAT: [(v) => (RV_CAT = v), () => lignesRevaloTable()],
  PLAN_STATUT: [(v) => (PLAN_STATUT = v), () => surlignerPlan()],
  CA_PER: [(v) => (CA_PER = v), () => rendu()], CA_MOIS: [(v) => (CA_MOIS = v), () => lignesClientsCA()],
};
/** Rafraîchit sans bouger de place : si la liste filtrée est plus courte (ou vide), la page garde assez de hauteur pour ne pas remonter. */
function surPlace(rafraichir) {
  const y = window.scrollY;
  document.body.style.minHeight = y ? `${y + window.innerHeight}px` : '';
  rafraichir();
  window.scrollTo(0, y);
}
document.addEventListener('change', (e) => {
  const s = e.target.closest('select[data-f]'); if (!s || !FILTRES[s.dataset.f]) return;
  const [poser, rafraichir] = FILTRES[s.dataset.f];
  poser(s.value); s.classList.toggle('actif', s.selectedIndex > 0); surPlace(rafraichir);
});
document.addEventListener('click', (e) => {
  const t = e.target.closest('#b-ca-actualiser, #b-ca-tout, #b-ca-export, #b-actualiser, #b-occ-actualiser, [data-fiche], [data-pbat], [data-pz], #b-fermer-detail, [data-niv]');
  if (!t) return;
  if (t.dataset.niv) { NIV_F = NIV_F === t.dataset.niv ? 'tous' : t.dataset.niv; surPlace(rendu); return; }
  if (t.dataset.pbat) { PLAN_BAT = t.dataset.pbat; PLAN_CHOIX = null; if (BAT !== 'tous') { BAT = PLAN_BAT; try { localStorage.setItem('tb_bat', BAT); } catch { /* stockage indisponible */ } } rendu(); return; }
  if (t.dataset.pz) { PLAN_CHOIX = PLAN_CHOIX === t.dataset.pz ? null : t.dataset.pz; afficherChoixPlan(); return; }
  if (t.id === 'b-fermer-detail') { PLAN_CHOIX = null; afficherChoixPlan(); return; }
  if (t.dataset.fiche) { const k = t.dataset.fiche; if (CLI_OUVERTS.has(k)) CLI_OUVERTS.delete(k); else CLI_OUVERTS.add(k); lignesClients(); }
  else if (t.id === 'b-actualiser') actualiser();
  else if (t.id === 'b-occ-actualiser') actualiserOccupation();
  else if (t.id === 'b-ca-actualiser') actualiserCA(false);
  else if (t.id === 'b-ca-tout') actualiserCA(true);
  else if (t.id === 'b-ca-export') exporterCA();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#mbg').classList.contains('show')) { fermerFenetre(); return; }
  if (e.key === 'Escape' && PLAN_CHOIX) { PLAN_CHOIX = null; afficherChoixPlan(); }
});
$('#mbg').addEventListener('click', (e) => { if (e.target.id === 'mbg') fermerFenetre(); });
document.addEventListener('toggle', (e) => {
  const c = e.target?.dataset?.c; if (c) { if (e.target.open) OUVERTS.add(c); else OUVERTS.delete(c); }
}, true);
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (ONGLETS.some((o) => o.id === h)) { ONGLET = h; document.body.style.minHeight = ''; window.scrollTo(0, 0); rendu(); if (h === 'ca') caSiPerime(); }
});
$('#b-out').addEventListener('click', async () => {
  try { await appel('sortir'); } catch { /* jeton déjà invalide */ }
  localStorage.removeItem(CLE_JETON);
  vueEntree();
});
const perimees = () => Date.now() - (REC?.dernierEssai || 0) >= AUTO_MIN * 60000 - 5000;
setInterval(() => { if (document.visibilityState === 'visible' && REC && !REC.chargement && !REC.maj && perimees()) actualiser(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && REC && !REC.chargement && !REC.maj && perimees()) actualiser(); });

(async function init() {
  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY) { $('#main').innerHTML = '<div class="center"><h2>Configuration en attente</h2></div>'; return; }
  const h = location.hash.slice(1);
  if (ONGLETS.some((o) => o.id === h)) ONGLET = h;
  // session éventuelle de l'outil de pointage (même site) : un compte autorisé entre sans mot de passe
  if (window.supabase) sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, { auth: { persistSession: true, detectSessionInUrl: false } });
  try {
    const r = await appel('moi');
    entrer(r.prenom);
  } catch (e) {
    localStorage.removeItem(CLE_JETON);
    vueEntree(e.statut === 401 ? '' : e.message);
  }
})();

// ---------------------------------------------------------------------------- occupation
// (déclarations de fonctions : disponibles dès le chargement du module)
function pct(a, b) { return b > 0 ? Math.round((100 * a) / b) + ' %' : '—'; }
function m2(v) { return Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) + ' m²'; }
const STATUTS = { libre: 'Libre', arrive: 'Signé', occupe: 'Occupé', se_libere: 'Sur le départ' }; // libellés du classeur
const codeBat = (space) => BATIMENTS.find((b) => b.space === space)?.code || '';
const aujourdhuiParis = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date());

async function demarrerOccupation() {
  OCC = { inst: null, chargement: true, maj: false };
  const etat = OCC;
  try { etat.inst = await appel('occupation'); } catch (e) { if (sessionPerdue(e)) return; etat.erreur = e.message; }
  if (OCC !== etat) return;
  etat.chargement = false;
  // recalcul si l'instantané est ancien, s'il date d'avant l'onglet Clients ou d'une règle de statuts antérieure
  if (!etat.erreur && (!etat.inst?.donnees?.clients || etat.inst.donnees.regle !== REGLE_OCC || Date.now() - Date.parse(etat.inst.calcule_le) > OCC_PERIME_H * 3600000)) actualiserOccupation();
  else rendu();
}

/** Relit Archie (bureaux, forfaits, abonnements des 4 bâtiments, par lots), recalcule et enregistre l'instantané. */
async function actualiserOccupation() {
  const etat = OCC;
  if (!etat || etat.maj) return;
  etat.maj = true; etat.erreurMaj = null;
  const D = { espaces: [], forfaits: [], abonnements: [], clients: [], factures: [] };
  let appels = 0;
  const maj = () => {
    etat.progression = `${appels} lecture${appels > 1 ? 's' : ''} · ${D.abonnements.length} abonnements${D.factures.length ? ` · ${D.factures.length} lignes de factures` : ''}`;
    const e = $('#occ-progression'); if (e) e.textContent = etat.progression;
  };
  rendu();
  try {
    await Promise.all(BATIMENTS.map(async (B, i) => {
      // les fiches clients d'Archie sont communes aux 4 bâtiments : lues une seule fois
      // factures des 14 derniers mois : datent la dernière hausse réellement facturée (remise comprise)
      for (const lot of i === 0 ? ['espaces', 'forfaits', 'abonnements', 'clients', 'factures'] : ['espaces', 'forfaits', 'abonnements', 'factures']) {
        let curseur = null;
        do {
          const r = await appel('occupation_lot', { space: B.space, lot, curseur });
          D[lot].push(...r.items); curseur = r.curseur; appels++; maj();
        } while (curseur);
      }
    }));
    const donnees = calculer(D, aujourdhuiParis());
    await appel('occupation_enregistrer', { donnees });
    if (OCC !== etat) return;
    etat.inst = { calcule_le: new Date().toISOString(), par: PRENOM, donnees };
  } catch (e) {
    if (sessionPerdue(e)) return;
    etat.erreurMaj = e.message;
  }
  etat.maj = false;
  if (OCC === etat) rendu();
}

function vueOccupation() {
  if (!OCC || (OCC.chargement && !OCC.inst)) return attente();
  const I = OCC.inst, R = I?.donnees;
  let h = tete('Occupation', 'Bureaux des quatre bâtiments, d\'après les contrats Archie.', fraicheur(I?.calcule_le, OCC.maj, OCC.erreurMaj, 'b-occ-actualiser', OCC.progression));
  if (OCC.erreur && !R) return h + `<div class="empty">Chargement impossible : ${esc(OCC.erreur)}</div>`;
  if (!R) return h + `<div class="empty">Lecture d'Archie en cours (environ 20 secondes)…</div>`;
  const T = BAT === 'tous' ? R.total : R.batiments.find((b) => b.code === BAT) || R.total;
  const loyersTotal = (x) => CATEGORIES.reduce((s, [k]) => s + (x.loyers[k] || 0), 0);
  const L = BAT === 'tous' ? [...R.batiments, R.total] : [T];
  h += kpis([
    { l: 'Surface occupée', v: pct(T.surface_occupee, T.surface), s: `${m2(T.surface_occupee)} sur ${m2(T.surface)}` },
    { l: 'Bureaux libres', v: `${T.libres}`, s: `sur ${T.bureaux} bureaux` },
    { l: 'Loyers HT du mois', v: eur0(loyersTotal(T)), s: 'tous abonnements' },
    { l: 'Libres au prix catalogue', v: eur0(T.stock_vide), s: 'par mois' },
  ]);

  h += `<div class="section"><h2>${BAT === 'tous' ? 'Par bâtiment' : 'Bâtiment ' + esc(BAT)}</h2><div class="tablewrap"><table class="synth"><thead><tr><th>Bâtiment</th><th class="num">Occupation</th><th class="num">Bureaux occupés</th><th class="num">Postes occupés</th><th class="num">Loyers HT du mois</th><th class="num">Libres au catalogue</th><th class="num">Écart au catalogue</th></tr></thead><tbody>${L.map((b) => `<tr class="${b.code === 'Total' ? 'total' : ''}">
      <td><b>${esc(b.code)}</b> <span class="sub">${esc(b.nom)}</span></td>
      <td class="num">${pct(b.surface_occupee, b.surface)} <span class="sub">${m2(b.surface)}</span></td>
      <td class="num">${b.occupes} / ${b.bureaux}</td>
      <td class="num">${b.postes_occupes} / ${b.postes}</td>
      <td class="num">${eur0(loyersTotal(b))}</td>
      <td class="num">${eur0(b.stock_vide)}</td>
      <td class="num">${b.grille_bureaux_occupes ? (b.remise_bureaux > 0 ? '+' : '') + pct(b.remise_bureaux, b.grille_bureaux_occupes) : '—'}</td></tr>`).join('')}</tbody></table></div></div>`;

  // mouvements à venir : départs et arrivées dans une seule liste chronologique
  const mvts = [...R.a_venir.departs.map((u) => ({ ...u, sens: 'depart' })), ...R.a_venir.arrivees.map((u) => ({ ...u, sens: u.statut !== 'arrive' && u.prochain?.client === u.client ? 'renouvellement' : 'arrivee' }))].filter((u) => dansBat(codeBat(u.space))).sort((a, b) => a.date.localeCompare(b.date));
  const SENS = { depart: ['se_libere', 'Départ'], arrivee: ['arrive', 'Arrivée'], renouvellement: ['occupe', 'Renouvellement'] };
  h += `<div class="section"><h2>Mouvements dans les ${HORIZON_JOURS} jours <span class="sub">${['depart', 'arrivee', 'renouvellement'].map((k) => { const n = mvts.filter((m) => m.sens === k).length; return n ? `${n} ${SENS[k][1].toLowerCase()}${n > 1 ? 's' : ''}` : ''; }).filter(Boolean).join(' · ')}</span></h2>
    ${mvts.length ? `<div class="tablewrap"><table class="synth"><tbody>${mvts.map((u) => `<tr><td>${dfr(u.date)}</td>
      <td><span class="statut ${SENS[u.sens][0]}">${SENS[u.sens][1]}</span></td>
      <td><b>${esc(u.nom)}</b> <span class="sub">${esc(codeBat(u.space))}</span></td><td>${esc(u.client)}</td>
      <td class="num">${u.loyer != null ? eur0(u.loyer) : '–'}</td></tr>`).join('')}</tbody></table></div>` : '<p class="sub">Aucun mouvement prévu.</p>'}</div>`;

  h += `<div class="section"><h2>Bureaux</h2><div class="filtres">
    <input class="search" id="oq" placeholder="Bureau, client…" value="${esc(OCC_Q)}">
    ${choix('BAT', BAT, OPT_BATS())}
    ${choix('OCC_STATUT', OCC_STATUT, [['tous', 'Tous les statuts'], ['libre', 'Libres'], ['se_libere', 'Sur le départ'], ['arrive', 'Signés'], ['occupe', 'Occupés']])}
    <span class="compte-res" id="occ-compte"></span></div>
    <div class="tablewrap"><table><thead><tr><th>Bureau</th><th>Étage</th><th class="num">Surface</th><th class="num">Postes</th><th>Statut</th><th>Client</th><th class="num">Loyer HT</th><th class="num">Catalogue</th></tr></thead><tbody id="obureaux"></tbody></table></div></div>`;

  const ligneMois = (titre, cle, classe) => `<tr><td>${titre}</td>${L.map((b) => { const v = CATEGORIES.reduce((s, [k]) => s + b[cle][k], 0); return `<td class="num ${classe}">${v ? eur0(v) : '–'}</td>`; }).join('')}</tr>`;
  h += `<details class="pli"><summary>Loyers du mois par catégorie <span class="sub">bureaux, co-résidents, parking…</span></summary><div class="tablewrap"><table class="synth"><thead><tr><th></th>${L.map((b) => `<th class="num">${esc(b.code)}</th>`).join('')}</tr></thead><tbody>
    ${CATEGORIES.map(([k, t]) => `<tr><td>${esc(t)}</td>${L.map((b) => `<td class="num">${b.loyers[k] ? eur0(b.loyers[k]) : '–'}</td>`).join('')}</tr>`).join('')}
    <tr class="total"><td>Total</td>${L.map((b) => `<td class="num">${eur0(loyersTotal(b))}</td>`).join('')}</tr>
    ${ligneMois('Entrées du mois', 'entrees', 'pos')}${ligneMois('Départs du mois', 'departs', 'neg')}
    </tbody></table></div></details>`;
  if (R.non_rattaches?.length) {
    h += `<p class="alerte-l">Abonnements de bureau sans bureau reconnu dans Archie (non comptés) : ${R.non_rattaches.map((a) => `${esc(a.client)} (${esc(a.nom)})`).join(' · ')}</p>`;
  }
  return h + '<div style="height:60px"></div>';
}

function lignesBureaux() {
  const R = OCC?.inst?.donnees; if (!R || !$('#obureaux')) return;
  const q = OCC_Q.trim().toLowerCase();
  const L = R.unites.filter((u) => dansBat(codeBat(u.space)) && (OCC_STATUT === 'tous' || u.statut === OCC_STATUT)
    && (!q || [u.nom, u.client, u.etage].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => codeBat(a.space).localeCompare(codeBat(b.space)) || a.nom.localeCompare(b.nom, 'fr', { numeric: true }));
  $('#occ-compte').textContent = L.length === R.unites.length ? `${L.length} bureaux` : `${L.length} sur ${R.unites.length}`;
  $('#obureaux').innerHTML = L.length ? L.map((u) => `<tr>
      <td><b>${esc(u.nom)}</b> <span class="sub">${esc(codeBat(u.space))}</span></td>
      <td>${esc(u.etage)}</td><td class="num">${u.surface ? m2(u.surface) : '–'}</td><td class="num">${u.postes || '–'}</td>
      <td><span class="statut ${u.statut}">${STATUTS[u.statut]}${u.date ? ` · ${dfr(u.date)}` : ''}</span></td>
      <td>${esc(u.client)}${u.lot ? `<div class="sub">${esc(u.lot)}</div>` : ''}${u.statut !== 'arrive' && u.prochain ? `<div class="sub">puis ${esc(u.prochain.client)} le ${dfr(u.prochain.debut)}</div>` : ''}</td>
      <td class="num">${u.loyer != null ? eur(u.loyer) : '–'}</td><td class="num faible">${u.prix_grille != null ? eur0(u.prix_grille) : '–'}</td></tr>`).join('')
    : '<tr><td colspan="8" class="empty">Aucun bureau ne correspond.</td></tr>';
}

// ---------------------------------------------------------------------------- clients
const CAT_COURT = { bureaux: 'bureau', coresidents: 'co-résident', itinerants: 'itinérant', parking: 'parking', domiciliation: 'domiciliation', autres: 'autre' };
const normNom = (s) => String(s ?? '').toUpperCase().replace(/\s*\(.*?\)\s*/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim();

/** Impayés au niveau 5 (onglet Recouvrement : clients relancés, niveau selon le retard), par nom de client. */
function impayes() {
  const m = new Map();
  for (const c of REC?.R?.clients || []) if (!c.exclu && !c.parti && c.niveau_retard >= 5) m.set(normNom(c.client), c);
  return m;
}

function vueClients() {
  if (!OCC || (OCC.chargement && !OCC.inst)) return attente();
  const I = OCC.inst, K = I?.donnees?.clients;
  let h = tete('Clients', 'Clients en cours, à venir ou échus, regroupés par client. Cliquez un nom pour voir ses contrats et contacts.', fraicheur(I?.calcule_le, OCC.maj, OCC.erreurMaj, 'b-occ-actualiser', OCC.progression));
  if (!K) return h + `<div class="empty">Lecture d'Archie en cours (environ 20 secondes)…</div>`;
  const imp = impayes();
  const KB = clientsDuFiltre(I.donnees).filter((c) => BAT === 'tous' || c.batiments.includes(BAT));
  const libEtat = { en_cours: 'contrat en cours', a_venir: 'contrat à venir seulement', echus: 'plus aucun contrat' }[CLI_ETAT];
  const ilYA1an = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const loyerBat = (c) => (BAT === 'tous' ? c.loyer : (c.abonnements || []).filter((a) => a.batiment === BAT && !a.a_venir).reduce((s, a) => s + (a.loyer || 0), 0));
  h += kpis(CLI_ETAT === 'echus' ? [
    { l: 'Clients échus', v: String(KB.length), s: BAT === 'tous' ? libEtat : `passés par ${BAT}` },
    { l: 'Partis depuis un an', v: String(KB.filter((c) => c.fin >= ilYA1an).length), s: 'fin du dernier contrat' },
  ] : [
    { l: 'Clients', v: String(KB.length), s: BAT === 'tous' ? libEtat : `${libEtat} à ${BAT}` },
    { l: 'Loyers HT du mois', v: eur0(KB.reduce((s, c) => s + loyerBat(c), 0)), s: BAT === 'tous' ? '' : `à ${BAT}` },
    { l: 'Hausses programmées', v: String(KB.filter((c) => c.prochaine_hausse).length), s: 'dans Archie' },
    { l: 'Au niveau 5 de relance', v: REC?.R ? String(KB.filter((c) => imp.has(normNom(c.nom))).length) : '…', c: 'neg' },
  ]);
  h += `<div class="filtres"><input class="search" id="cq" placeholder="Client, bureau, email…" value="${esc(CLI_Q)}">
    ${choix('BAT', BAT, OPT_BATS())}
    ${choix('CLI_ETAT', CLI_ETAT, ETATS_CLI)}
    ${choix('CLI_TRI', CLI_TRI, [['loyer', 'Trier par loyer'], ['nom', 'Trier par nom'], ['depuis', 'Trier par ancienneté'], ['hausse', 'Trier par prochaine hausse']])}
    <span class="compte-res" id="cli-compte"></span></div>
    <div class="tablewrap"><table><thead><tr><th>Client</th><th>Bâtiments</th><th>Bureaux et services</th><th class="num">Loyer HT / mois</th><th>Client depuis</th><th>Prochaine hausse</th><th class="num">Impayé niv. 5</th></tr></thead><tbody id="cclients"></tbody></table></div>
    <div style="height:60px"></div>`;
  return h;
}

function lignesClients() {
  if (!OCC?.inst?.donnees?.clients || !$('#cclients')) return;
  const K = clientsDuFiltre(OCC.inst.donnees);
  const imp = impayes();
  const q = CLI_Q.trim().toLowerCase();
  const tri = {
    loyer: (a, b) => (b.loyer || b.dernier_loyer || 0) - (a.loyer || a.dernier_loyer || 0),
    nom: (a, b) => a.nom.localeCompare(b.nom, 'fr'),
    depuis: (a, b) => (a.depuis || '9999').localeCompare(b.depuis || '9999'),
    hausse: (a, b) => (a.prochaine_hausse?.date || '9999').localeCompare(b.prochaine_hausse?.date || '9999') || b.loyer - a.loyer,
  }[CLI_TRI];
  const L = K.filter((c) => (BAT === 'tous' || c.batiments.includes(BAT))
    && (!q || [c.nom, c.responsable, ...c.emails, ...c.bureaux, ...c.abonnements.map((a) => a.nom)].join(' ').toLowerCase().includes(q))).sort(tri);
  $('#cli-compte').textContent = L.length === K.length ? `${K.length} client${K.length > 1 ? 's' : ''}` : `${L.length} sur ${K.length}`;
  $('#cclients').innerHTML = L.length ? L.map((c) => ligneClient(c, imp.get(normNom(c.nom)))).join('')
    : '<tr><td colspan="7" class="empty">Aucun client ne correspond.</td></tr>';
}

function ligneClient(c, impaye) {
  const services = Object.entries(c.categories).filter(([k]) => k !== 'bureaux').map(([k, n]) => `${n} ${CAT_COURT[k]}${n > 1 ? 's' : ''}`);
  const h = c.prochaine_hausse;
  const contrats = c.abonnements.map((a) => `<tr${a.a_venir ? ' class="a-venir"' : ''}>
      <td>${esc(a.nom)}${a.a_venir ? ' <span class="tag">à venir</span>' : ''}</td><td>${esc(a.batiment)}</td>
      <td>${a.debut ? dfr(a.debut) : '–'} → ${a.fin ? dfr(a.fin) : 'sans fin'}</td>
      <td class="num">${eur(a.loyer)}${a.remise ? `<div class="sub">remise ${a.remise} %${a.fin_remise ? ` jusqu'au ${dfr(a.fin_remise)}` : ''}</div>` : ''}</td>
      <td>${a.echu ? '<span class="sub">terminé</span>' : a.prochaine_hausse ? `${dfr(a.prochaine_hausse.date)} · ${a.prochaine_hausse.pct > 0 ? '+' : ''}${a.prochaine_hausse.pct} %` : '<span class="sub">aucune programmée</span>'}${a.derniere_hausse ? `<div class="sub">dernière le ${dfr(a.derniere_hausse)}</div>` : ''}</td></tr>`).join('');
  const contacts = [
    c.responsable ? `<div>Responsable : ${esc(c.responsable)}${c.responsable_email ? ` · <a href="mailto:${esc(c.responsable_email)}">${esc(c.responsable_email)}</a>` : ''}</div>` : '',
    c.emails.length ? `<div>Facturation : ${c.emails.map((e) => `<a href="mailto:${esc(e)}">${esc(e)}</a>`).join(', ')}</div>` : '<div class="sub">Aucun email de facturation dans Archie</div>',
    c.siret ? `<div class="sub">SIRET ${esc(c.siret)}</div>` : '',
  ].join('');
  const ouvert = CLI_OUVERTS.has(c.cle);
  const fiche = ouvert ? `<tr class="fiche-ligne"><td colspan="7"><div class="fiche">${contacts}
        <table class="synth contrats"><thead><tr><th>Contrat</th><th>Bât.</th><th>Période</th><th class="num">Loyer HT</th><th>Hausse</th></tr></thead><tbody>${contrats}</tbody></table></div></td></tr>` : '';
  return `<tr class="${ouvert ? 'ouvert' : ''}">
    <td><button class="lien" data-fiche="${esc(c.cle)}"><span class="chev">${ouvert ? '▾' : '▸'}</span>${esc(c.nom)}</button>${c.particulier ? '<span class="tag">particulier</span>' : ''}</td>
    <td>${esc(c.batiments.join(' + '))}</td>
    <td>${c.bureaux.length ? esc(c.bureaux.join(', ')) : ''}${services.length ? `<div class="sub">${esc(services.join(' · '))}</div>` : ''}</td>
    <td class="num">${c.echu ? `${eur(c.dernier_loyer)}<div class="sub">dernier loyer</div>` : `<b>${eur(c.loyer)}</b>`}${c.loyer_a_venir ? `<div class="sub">+ ${eur0(c.loyer_a_venir)} à venir</div>` : ''}</td>
    <td>${c.depuis ? dfr(c.depuis) : '–'}${c.fin ? `<div class="sub">fin ${dfr(c.fin)}</div>` : ''}</td>
    <td>${h ? `${dfr(h.date)} <span class="sub">${h.pct > 0 ? '+' : ''}${h.pct} %</span>` : '<span class="faible">–</span>'}</td>
    <td class="num">${impaye ? `<span class="neg"><b>${eur0(impaye.total)}</b></span><div class="sub">${impaye.retard_max} j de retard</div>` : '<span class="faible">–</span>'}</td>
  </tr>${fiche}`;
}

// ---------------------------------------------------------------------------- revalorisation (lecture seule)
const RV_STATUTS = {
  en_retard: 'En retard', a_programmer: 'À programmer', a_prevenir: 'À prévenir', programmee: 'Programmée', a_jour: 'À jour',
  bloquee: 'Bloquée', se_termine: 'Se termine avant',
};
const A_TRAITER = new Set(['en_retard', 'a_programmer', 'a_prevenir']);
let REGLES = null; // règles du classeur (fonction « tableau », quoi: 'regles')
let VERIFIES = []; // contrats dont les documents ont été lus dans Archie (contrats_verifies)
async function chargerRegles() {
  try { const r = await appel('regles'); REGLES = r.regles || []; VERIFIES = r.verifies || []; RV_CACHE = { inst: null, rows: null }; rendu(); }
  catch (e) { if (!sessionPerdue(e)) REGLES = []; }
}
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
let RV_CACHE = { inst: null, rows: null };
/** Contrats et statuts de revalorisation, recalculés seulement quand l'instantané change. */
function lignesRevalo() {
  const I = OCC?.inst;
  if (!I?.donnees?.clients) return null;
  if (RV_CACHE.inst !== I) RV_CACHE = { inst: I, rows: revalorisations(I.donnees.clients, aujourdhuiParis(), REGLES || [], VERIFIES) };
  return RV_CACHE.rows;
}

function vueRevalo() {
  if (!OCC || (OCC.chargement && !OCC.inst)) return attente();
  const I = OCC.inst, RV = lignesRevalo();
  let h = tete('Revalorisation 3 %', 'Hausse de 3 % à chaque anniversaire du contrat (date d\'entrée en vigueur). Lecture seule pour l\'instant.', fraicheur(I?.calcule_le, OCC.maj, OCC.erreurMaj, 'b-occ-actualiser', OCC.progression));
  if (!RV) return h + `<div class="empty">Lecture d'Archie en cours (environ 20 secondes)…</div>`;
  const RVB = RV.filter((r) => dansBat(r.batiment)); // bâtiment choisi (chiffres du haut, calendrier)
  const bureaux = RVB.filter((r) => r.cat === 'bureaux');
  const n = (s, l = bureaux) => l.filter((r) => r.statut === s);
  const somme = (l) => l.reduce((s, r) => s + r.gain, 0);
  h += kpis([
    { l: 'Bureaux en retard', v: String(n('en_retard').length), s: `+${eur0(somme(n('en_retard')))} / mois à +3 %`, c: n('en_retard').length ? 'neg' : '' },
    { l: 'À programmer ou prévenir', v: String(n('a_programmer').length + n('a_prevenir').length), s: 'bureaux' },
    { l: 'Hausses programmées', v: String(n('programmee').length), s: `+${eur0(somme(n('programmee')))} / mois`, c: 'pos' },
    { l: 'À jour ou bloqués', v: String(n('a_jour').length + n('bloquee').length), s: `${n('bloquee').length} bloqués (contrat, plafond)` },
  ]);

  h += `<div class="filtres"><input class="search" id="rq" placeholder="Client, bureau…" value="${esc(RV_Q)}">
    ${choix('RV_STATUT', RV_STATUT, [['a_traiter', 'À traiter'], ['en_retard', 'En retard'], ['a_programmer', 'À programmer'], ['a_prevenir', 'À prévenir'], ['programmee', 'Programmées'], ['a_jour', 'À jour'], ['bloquee', 'Bloquées'], ['se_termine', 'Se terminent avant'], ['tous', 'Tous les statuts']])}
    ${choix('RV_CAT', RV_CAT, [['bureaux', 'Bureaux'], ['coresidents', 'Co-résidents'], ['itinerants', 'Itinérants'], ['parking', 'Parking'], ['domiciliation', 'Domiciliation'], ['tous', 'Toutes catégories']])}
    ${choix('BAT', BAT, OPT_BATS())}
    <span class="compte-res" id="rv-compte"></span></div>
    <div class="tablewrap"><table><thead><tr><th>Statut</th><th>Client</th><th>Bât.</th><th>Bureau</th><th>Dernière hausse</th><th>Préavis</th><th>Départ</th><th class="num">Ancien prix HT</th><th class="num">Remise</th><th class="num">Après remise</th><th class="num">Nouveau prix HT</th><th class="num">Revalo</th></tr></thead><tbody id="rcontrats"></tbody></table></div>`;

  // calendrier des 12 prochains mois (tous contrats), replié
  const auj = I.donnees.aujourdhui || aujourdhuiParis();
  const mois = Array.from({ length: 12 }, (_, i) => ajouterMois(auj.slice(0, 7) + '-01', i).slice(0, 7));
  const P = Object.fromEntries(mois.map((m) => [m, RVB.filter((r) => r.statut === 'programmee' && r.anniversaire?.slice(0, 7) === m)]));
  const A = Object.fromEntries(mois.map((m) => [m, []]));
  for (const r of RVB) if ((r.statut === 'a_prevenir' || r.statut === 'a_jour') && A[r.anniversaire?.slice(0, 7)]) A[r.anniversaire.slice(0, 7)].push(r);
  const libMois = (m) => `${MOIS[Number(m.slice(5)) - 1]} ${m.slice(2, 4)}`;
  h += `<details class="pli" style="margin-top:26px"><summary>Calendrier des 12 prochains mois <span class="sub">tous contrats${BAT === 'tous' ? '' : ', ' + esc(BAT)}</span></summary><div class="tablewrap"><table class="synth"><thead><tr><th></th>${mois.map((m) => `<th class="num">${libMois(m)}</th>`).join('')}</tr></thead><tbody>
    <tr><td>Hausses programmées</td>${mois.map((m) => `<td class="num">${P[m].length || '–'}</td>`).join('')}</tr>
    <tr><td class="sub">gain mensuel</td>${mois.map((m) => `<td class="num pos">${P[m].length ? '+' + eur0(somme(P[m])) : ''}</td>`).join('')}</tr>
    <tr><td>Anniversaires sans hausse programmée</td>${mois.map((m) => `<td class="num">${A[m].length || '–'}</td>`).join('')}</tr>
    </tbody></table></div></details>`;
  const nRegles = RV.filter((r) => r.regle).length;
  h += `<p class="note">La hausse tombe 12 mois après la dernière revalorisation inscrite dans Archie (calendrier des prix), jamais d'après le classeur ; sans revalorisation, à l'anniversaire du contrat (date de début dans Archie, ou date du classeur pour les contrats saisis au 01/05/2021). « À programmer » : hausses du mois suivant seulement. « À prévenir » : contrats avec préavis dont la date limite pour prévenir le client tombe d'ici la fin du mois suivant. « avenant ? » : la dernière hausse ne tombe pas à l'anniversaire du contrat et ses documents n'ont pas encore été lus ; « contrat lu » : documents et avenants lus dans Archie (${VERIFIES.length} contrats), la date du contrat lue prévaut sur celle d'Archie. Le classeur « Recap +3% Contrats »${REGLES ? ` (${REGLES.length} lignes, rapprochées de ${nRegles} contrats)` : ''} sert seulement pour les préavis, blocages et plafonds.</p><div style="height:60px"></div>`;
  return h;
}

function lignesRevaloTable() {
  const RV = lignesRevalo(); if (!RV || !$('#rcontrats')) return;
  const q = RV_Q.trim().toLowerCase();
  const ordre = { en_retard: 0, a_programmer: 1, a_prevenir: 2, programmee: 3, a_jour: 4, bloquee: 5, se_termine: 6 };
  const L = RV.filter((r) => (RV_STATUT === 'tous' || r.statut === RV_STATUT || (RV_STATUT === 'a_traiter' && A_TRAITER.has(r.statut)))
    && (RV_CAT === 'tous' || r.cat === RV_CAT) && dansBat(r.batiment)
    && (!q || [r.client, r.contrat, ...(r.bureaux || [])].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => ordre[a.statut] - ordre[b.statut] || (a.anniversaire || '9999').localeCompare(b.anniversaire || '9999'));
  const gain = L.reduce((s, r) => s + r.gain, 0);
  $('#rv-compte').textContent = `${L.length} contrat${L.length > 1 ? 's' : ''}${gain ? ` · +${eur0(gain)} / mois` : ''}`;
  // Tableau voulu par Charles : statut et date de la hausse, client, bâtiment, bureau, dernière hausse, préavis, départ, puis les prix :
  // ancien prix (de base, avant remise), remise, prix après remise, nouveau prix (de base, en couleur) et montant de la revalo. Le détail (motif d'un blocage, observations du classeur) passe en info-bulle.
  $('#rcontrats').innerHTML = L.length ? L.map((r) => {
    const dateHausse = r.statut === 'programmee' ? r.prochaine?.date : ['en_retard', 'a_programmer', 'a_prevenir', 'a_jour'].includes(r.statut) ? r.anniversaire : null;
    const aCorriger = r.statut === 'programmee' && r.motif;
    const bulle = [r.motif, r.regle?.observations].filter(Boolean).join(' — ');
    const preavis = !r.regle ? '<span class="faible" title="Contrat absent du classeur Recap +3%">–</span>' : r.regle.preavis_mois >= 2 ? `${r.regle.preavis_mois} mois` : '<span class="faible">–</span>';
    const bureau = r.bureaux?.length ? [...r.bureaux].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })).join(', ') : r.contrat;
    return `<tr${bulle ? ` title="${esc(bulle)}"` : ''}>
      <td><span class="statut rv-${r.statut}">${RV_STATUTS[r.statut]}</span>${dateHausse ? `<div style="white-space:nowrap" class="sub${r.statut === 'en_retard' ? ' neg' : ''}">${r.statut === 'en_retard' ? 'depuis le ' : 'au '}${dfr(dateHausse)}</div>` : ''}${aCorriger ? '<div class="sub neg">à corriger dans Archie</div>' : ''}</td>
      <td><b>${esc(r.client)}</b></td>
      <td>${esc(r.batiment)}</td>
      <td>${esc(bureau)}</td>
      <td style="white-space:nowrap">${r.derniere ? dfr(r.derniere) : '<span class="faible" title="Aucune hausse dans le calendrier des prix d’Archie">aucune</span>'}${r.hors_anniversaire ? (r.verifie ? `<div class="sub" title="${esc(r.verifie.detail)}">contrat du ${dfr(r.date_contrat)} lu : ${esc(r.verifie.conclusion)}</div>` : `<div class="sub neg" title="La dernière hausse ne tombe pas à l'anniversaire du contrat : en général un avenant, à vérifier">avenant ? contrat du ${dfr(r.date_contrat)}</div>`) : ''}</td>
      <td style="white-space:nowrap">${preavis}</td>
      <td style="white-space:nowrap">${r.fin ? dfr(r.fin) : '<span class="faible">–</span>'}</td>
      <td class="num">${eur(r.prix ?? r.loyer)}</td>
      <td class="num">${r.remise ? `${String(r.remise).replace('.', ',')} %` : (r.prix ?? r.loyer) - r.loyer > 0.005 ? `−${eur(Math.round(((r.prix ?? r.loyer) - r.loyer) * 100) / 100)}` : '<span class="faible">–</span>'}${(r.remise || (r.prix ?? r.loyer) - r.loyer > 0.005) && r.fin_remise ? `<div class="sub">jusqu'au ${dfr(r.fin_remise)}</div>` : ''}</td>
      <td class="num">${eur(r.loyer)}</td>
      <td class="num">${r.nouveau_prix ? `<b class="nouveau-prix">${eur(r.nouveau_prix)}</b>` : '<span class="faible">–</span>'}</td>
      <td class="num" style="white-space:nowrap">${r.hausse ? `<b class="pos">+${eur(r.hausse)}</b>` : '<span class="faible">–</span>'}</td></tr>`;
  }).join('') : '<tr><td colspan="12" class="empty">Aucun contrat ne correspond.</td></tr>';
}

// ---------------------------------------------------------------------------- plan
// Plans d'étage redessinés d'après le plan schématique « Plan occupation The Bureau » (PDF) : fonds fixes (communs,
// circulations, salles), murs, libellés et forme de chaque bureau, en points de page (géométrie en base, fonction
// « tableau »). Chaque bureau prend la couleur de son occupation calculée depuis Archie (onglet Occupation).
const PLAN_STATUTS = { occupe: 'Occupé', se_libere: 'Sur le départ', arrive: 'Signé', libre: 'Libre', inconnu: 'Non trouvé dans Archie', attente: 'Occupation en cours de chargement' };
const PLAN_COUL = { occupe: ['#F4A6A6', '#7F1D1D'], se_libere: ['#FBC9A8', '#9A3412'], arrive: ['#D9F2C4', '#166534'], libre: ['#B7E4C7', '#14532D'], inconnu: ['#FFFFFF', '#6B7280'], attente: ['#F3F4F6', '#6B7280'] };
const couleurSure = (c, defaut) => (/^#[0-9a-f]{3,8}$/i.test(String(c)) ? c : defaut);
/** Numéro d'un étage du plan : « 4E ÉTAGE » → 4, « RDC » → 0. */
const numEtage = (titre) => (/^RDC/i.test(titre) ? 0 : Number((String(titre).match(/^(\d+)/) || [])[1] ?? -1));
const normCode = (s) => String(s ?? '').toUpperCase().replace(/\s+/g, '');
/** Nombre de bureaux d'une zone du plan, comme la colonne « Nb bureaux » du classeur : 0 pour un poste de co-résident, 2 pour « A404-405 ». */
const nbBureauxZone = (code) => (/^P\d{1,2}$/i.test(normCode(code)) ? 0 : Math.max(1, codes(code).length));

async function chargerPlans() {
  try { PLANS = (await appel('plans')).plans || []; rendu(); } catch (e) { if (!sessionPerdue(e)) PLANS = []; }
}

/** Bureau Archie (onglet Occupation) correspondant à un code du plan ; postes de co-résident « P02 » : abonnement « poste n°02 ». */
function etatZone(code, bat) {
  const D = OCC?.inst?.donnees; if (!D) return null;
  const space = BATIMENTS.find((b) => b.code === bat)?.space;
  const n = normCode(code);
  const U = D.unites.filter((u) => u.space === space);
  let u = U.find((x) => normCode(x.nom) === n);
  if (!u) { const cs = codes(code); if (cs.length) u = U.find((x) => codes(x.nom).some((c) => cs.includes(c))) || U.find((x) => cs.some((c) => normCode(x.nom).startsWith(c))); }
  if (u) return { statut: u.statut, client: u.client, loyer: u.loyer, fin: u.fin, date: u.date, surface: u.surface, postes: u.postes, nom: u.nom, prochain: u.prochain };
  const p = n.match(/^P(\d{1,2})$/);
  if (p) {
    const num = Number(p[1]);
    const nom = `Co-résident poste ${num}`;
    const L = [];
    for (const c of D.clients || []) for (const a of c.abonnements || []) {
      const m = String(a.nom).match(/poste\s*n[°o]?\s*0*(\d+)/i);
      if (a.batiment === bat && a.cat === 'coresidents' && m && Number(m[1]) === num) L.push({ ...a, client: c.nom });
    }
    // même règle que les bureaux : « sur le départ » si une fin est connue sans successeur le lendemain, « signé » si seulement à venir
    const actuel = L.find((a) => !a.a_venir);
    const suivant = L.filter((a) => a.a_venir && a.debut).sort((x, y) => x.debut.localeCompare(y.debut))[0];
    if (actuel) {
      const relaye = actuel.fin && suivant && suivant.debut <= ajouterJours(actuel.fin, 1);
      const part = actuel.fin && !relaye;
      return { statut: part ? 'se_libere' : 'occupe', date: part ? actuel.fin : null, client: actuel.client, loyer: actuel.loyer, fin: actuel.fin, nom,
        prochain: suivant ? { client: suivant.client, debut: suivant.debut } : null };
    }
    if (suivant) return { statut: 'arrive', date: suivant.debut, client: suivant.client, loyer: suivant.loyer, nom };
    return { statut: 'libre', client: '', nom };
  }
  return { statut: 'inconnu', client: '', nom: code };
}

/** Nombre de libres et d'occupés d'un étage (en bureaux, comme le classeur) ; postes de co-résident à part. */
function comptesEtage(e, bat) {
  let occupes = 0, libres = 0;
  const vus = new Set(); // un bureau Archie dessiné en plusieurs pièces (z.ref, ex. D600) ne compte qu'une fois
  for (const z of e.bureaux) {
    if (z.code.startsWith('ZONE:')) continue;
    if (z.ref) { if (vus.has(z.ref)) continue; vus.add(z.ref); }
    const st = etatZone(z.ref || z.code, bat)?.statut; const nb = nbBureauxZone(z.ref || z.code);
    if (st === 'occupe' || st === 'se_libere') occupes += nb; else if (st === 'libre' || st === 'arrive') libres += nb;
  }
  for (const code of e.absents || []) {
    const st = etatZone(code, bat)?.statut; const nb = nbBureauxZone(code);
    if (st === 'occupe' || st === 'se_libere') occupes += nb; else if (st === 'libre' || st === 'arrive') libres += nb;
  }
  return { occupes, libres };
}

/** Bureaux Archie du bâtiment que le plan ne dessine pas, rangés par étage (chiffre des centaines du code : A407 → 4). */
function absentsPlan(P) {
  const D = OCC?.inst?.donnees; const par = new Map(); if (!D) return par;
  const space = BATIMENTS.find((b) => b.code === P.batiment)?.space;
  const vus = new Set(P.etages.flatMap((e) => e.bureaux.flatMap((z) => codes(z.ref || z.code))));
  for (const u of D.unites.filter((x) => x.space === space)) {
    const cs = codes(u.nom); if (!cs.length || cs.some((c) => vus.has(c))) continue;
    const n = Number(cs[0].charAt(1));
    if (!par.has(n)) par.set(n, []); par.get(n).push(u.nom);
  }
  return par;
}

/** Dessin d'un étage : fonds fixes, bureaux colorés selon Archie (code et client), murs, libellés fixes. */
function dessinEtage(e, bat, occ) {
  const fonds = (e.fonds || []).map((f) => `<path d="${esc(f.d)}" fill="${couleurSure(f.c, '#EEF0F3')}"/>`).join('');
  const bureaux = e.bureaux.map((z) => {
    const [lx, ly] = [Number(z.lab[0]), Number(z.lab[1])];
    if (z.code.startsWith('ZONE:')) { // zone sans bureau (hot desking) : neutre, non cliquable
      return `<g class="zone"><path d="${esc(z.d)}" fill="#ECE7F6"/><text x="${lx}" y="${ly}" text-anchor="middle" dominant-baseline="central" fill="#5B21B6" style="font-size:5.5px">${esc(z.code.slice(5))}</text></g>`;
    }
    // z.ref : bureau Archie d'une pièce qui n'a pas son propre code (TB4 6e étage, tout l'étage = D600)
    const s = etatZone(z.ref || z.code, bat);
    const st = s?.statut || (occ ? 'inconnu' : 'attente');
    const [fond, encre] = PLAN_COUL[st];
    const cle = `${bat}|${z.ref || z.code}`;
    const etiq = String(z.code).replace(/^[A-D](?=\d)/, '');
    const larg = Number(z.larg) || 20, haut = Number(z.haut) || 12;
    const fs = Math.max(4.2, Math.min(8, (larg / Math.max(3, etiq.length)) * 1.5, haut * 0.45));
    // nom du client sous le code quand la place le permet, raccourci à la largeur du bureau
    const max = Math.floor(larg / (fs * 0.33));
    const nomClient = s?.client && haut > fs * 2.6 && larg > 22 ? (s.client.length > max ? s.client.slice(0, Math.max(4, max) - 1) + '…' : s.client) : '';
    const titre = `${z.code}${z.ref && z.ref !== z.code ? ` (${z.ref})` : ''} · ${PLAN_STATUTS[st]}${s?.client ? ' · ' + s.client : ''}`;
    return `<g class="pz${PLAN_CHOIX === cle ? ' choisi' : ''}" data-pz="${esc(cle)}" data-st="${st}" data-q="${esc((z.code + ' ' + (s?.client || '')).toLowerCase())}"><title>${esc(titre)}</title>
      <path d="${esc(z.d)}" fill="${fond}"${st === 'inconnu' ? ' class="inconnu"' : ''}/>
      <text x="${lx}" y="${(ly - (nomClient ? fs * 0.35 : 0)).toFixed(1)}" text-anchor="middle" dominant-baseline="central" font-weight="650" fill="${encre}" style="font-size:${fs.toFixed(1)}px">${esc(etiq)}</text>${nomClient ? `
      <text x="${lx}" y="${(ly + fs * 0.95).toFixed(1)}" text-anchor="middle" dominant-baseline="central" fill="${encre}" style="font-size:${(fs * 0.6).toFixed(1)}px;opacity:.85">${esc(nomClient)}</text>` : ''}</g>`;
  }).join('');
  // murs (traits foncés) et cloisons entre bureaux (traits fins) du plan d'origine
  const traits = (e.traits || []).map((t) => { const mur = t.c === '#111827'; return `<path d="${esc(t.d)}" fill="none" stroke="${mur ? '#374151' : couleurSure(t.c, '#4B5563')}" stroke-width="${mur ? 1 : 0.45}" stroke-linecap="square"/>`; }).join('');
  const textes = (e.textes || []).map((t) => `<text x="${Number(t.x)}" y="${Number(t.y)}" fill="#6B7280" style="font-size:${Math.min(Number(t.s) || 6, 6)}px">${esc(t.t)}</text>`).join('');
  return `<svg class="plan" viewBox="${Number(e.x)} ${Number(e.y)} ${Number(e.l)} ${Number(e.h)}" role="img" aria-label="${esc(e.titre)}">${fonds}${bureaux}${traits}${textes}</svg>`;
}

function vuePlan() {
  if (!PLANS) return attente('Chargement des plans…');
  if (!PLANS.length) return `<div class="empty">Aucun plan enregistré.</div>`;
  const P = PLANS.find((p) => p.batiment === PLAN_BAT) || PLANS[0];
  if (!P.etages?.[0]?.fonds) return `<div class="empty">Plans en cours de mise à jour, rechargez la page dans un instant.</div>`;
  const B = BATIMENTS.find((b) => b.code === P.batiment);
  const occ = OCC?.inst?.donnees;
  const ABS = absentsPlan(P);
  const etages = P.etages.map((e) => ({ ...e, absents: ABS.get(numEtage(e.titre)) || [] }));
  let h = tete('Plan', 'Plans des étages d\'après les plans retravaillés de décembre 2026, colorés selon l\'occupation Archie. Cliquez un bureau pour le détail.',
    OCC ? fraicheur(OCC.inst?.calcule_le, OCC.maj, OCC.erreurMaj, 'b-occ-actualiser', OCC.progression) : '');
  const tot = etages.reduce((a, e) => { const c = comptesEtage(e, P.batiment); return { o: a.o + c.occupes, l: a.l + c.libres }; }, { o: 0, l: 0 });
  h += `<div class="filtres">
    <span class="segments">${PLANS.map((p) => `<button class="${p.batiment === P.batiment ? 'on' : ''}" data-pbat="${p.batiment}">${p.batiment}</button>`).join('')}</span>
    <input class="search" id="pq" placeholder="Bureau, client…" value="${esc(PLAN_Q)}">
    ${choix('PLAN_STATUT', PLAN_STATUT, [['tous', 'Tous les statuts'], ['libre', 'Libres'], ['se_libere', 'Sur le départ'], ['arrive', 'Signés'], ['occupe', 'Occupés']])}
    <span class="compte-res">${esc(B?.nom || '')}${occ ? ` · ${tot.o} occupés · ${tot.l} libres` : ''}</span></div>
    <div class="legende" style="margin:0 0 14px">${['occupe', 'se_libere', 'arrive', 'libre'].map((s) => `<span><i style="background:${PLAN_COUL[s][0]}"></i>${PLAN_STATUTS[s]}</span>`).join('')}<span><i style="background:#DCE6F1"></i>Salle de réunion</span><span><i style="background:#DADDE2"></i>Communs</span></div>
    <div class="etages">`;
  for (const e of etages) {
    const c = comptesEtage(e, P.batiment);
    // bureaux d'Archie que le plan ne dessine pas : listés sous le dessin avec leur statut
    const absents = e.absents.map((code) => { const s = etatZone(code, P.batiment); return `<span class="statut ${s?.statut || ''}">${esc(code)}${s?.client ? ' · ' + esc(s.client) : ''}</span>`; });
    h += `<div class="etage${Number(e.l) / Number(e.h) > 1.8 ? ' large' : ''}"><div class="etage-t"><b>${esc(e.titre.charAt(0) + e.titre.slice(1).toLowerCase())}</b><span class="sub">${c.occupes} occupé${c.occupes > 1 ? 's' : ''} · ${c.libres} libre${c.libres > 1 ? 's' : ''}</span></div>
      ${dessinEtage(e, P.batiment, occ)}
      ${absents.length ? `<div class="sub" style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px 12px">Non situés sur ce plan : ${absents.join('')}</div>` : ''}</div>`;
  }
  return h + '</div><div id="plan-detail"></div><div style="height:80px"></div>';
}

/** Estompe les bureaux hors filtre (statut, recherche) sans redessiner les plans. */
function surlignerPlan() {
  const q = PLAN_Q.trim().toLowerCase();
  document.querySelectorAll('svg.plan .pz').forEach((g) => {
    const ok = (PLAN_STATUT === 'tous' || g.dataset.st === PLAN_STATUT) && (!q || g.dataset.q.includes(q));
    g.classList.toggle('estompe', !ok);
  });
}

/** Fiche du bureau cliqué, en carte flottante (sans redessiner le plan). */
function afficherChoixPlan() {
  document.querySelectorAll('svg.plan .pz').forEach((g) => g.classList.toggle('choisi', g.dataset.pz === PLAN_CHOIX));
  const el = $('#plan-detail'); if (!el) return;
  if (!PLAN_CHOIX) { el.innerHTML = ''; return; }
  const [bat, code] = PLAN_CHOIX.split('|');
  const s = etatZone(code, bat) || { statut: 'inconnu' };
  const rv = (lignesRevalo() || []).find((r) => r.batiment === bat && r.client === s.client && (r.bureaux || []).some((b) => normCode(b) === normCode(s.nom)));
  const ligne = (t, v) => (v ? `<dt>${t}</dt><dd>${v}</dd>` : '');
  el.innerHTML = `<div class="detail"><button class="fermer" id="b-fermer-detail" title="Fermer">×</button>
    <h3>${esc(code)} <span class="sub" style="font-weight:400">${esc(bat)}</span></h3>
    <span class="statut ${s.statut}">${esc(PLAN_STATUTS[s.statut] || '')}${s.date ? ' · ' + dfr(s.date) : ''}</span>
    <dl>${ligne('Client', s.client ? esc(s.client) : '')}${ligne('Loyer HT', s.loyer != null ? eur(s.loyer) + ' / mois' : '')}${ligne('Surface', s.surface ? m2(s.surface) : '')}${ligne('Postes', s.postes ? String(s.postes) : '')}
      ${ligne('Fin du contrat', s.fin ? dfr(s.fin) : '')}${ligne('Ensuite', s.prochain ? `${esc(s.prochain.client)} le ${dfr(s.prochain.debut)}` : '')}
      ${ligne('Revalorisation', rv ? `${esc(RV_STATUTS[rv.statut])}${rv.prochaine ? ` · ${dfr(rv.prochaine.date)} +${rv.prochaine.pct} %` : rv.anniversaire ? ` · anniversaire le ${dfr(rv.anniversaire)}` : ''}` : '')}</dl></div>`;
}

// ---------------------------------------------------------------------------- chiffre d'affaires (demande de Caroline, 14/12/2026)
// Réel au jour le jour (factures et avoirs Archie, HT, hors dépôts de garantie, rangés dans le mois qu'ils couvrent) et estimé
// des mois à venir (abonnements). Lire Archie est lent : les factures sont gardées en base, réduites ; chaque mise à jour ne relit
// que les factures des deux derniers mois (et tous les avoirs), une fois par jour à l'ouverture de l'onglet.
const MOIS_NOMS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const nomMois = (m, court = false) => { const n = MOIS_NOMS[+m.slice(5, 7) - 1]; return court ? `${n.slice(0, 4).replace(/\.$/, '')}${n.length > 4 ? '.' : ''} ${m.slice(2, 4)}` : `${n} ${m.slice(0, 4)}`; };
const jourDe = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(iso));
const relireToutCA = (d) => !d || d.debut_lecture !== DEBUT_LECTURE || (d.lecture || 1) !== LECTURE_CA;
const caPerime = (inst) => !inst?.donnees || inst.donnees.regle !== REGLE_CA || relireToutCA(inst.donnees) || jourDe(inst.calcule_le) < aujourdhuiParis();

async function demarrerCA() {
  CA = { inst: null, chargement: true, maj: false };
  const etat = CA;
  try { etat.inst = await appel('ca'); } catch (e) { if (sessionPerdue(e)) return; etat.erreur = e.message; }
  if (CA !== etat) return;
  etat.chargement = false;
  if (ONGLET === 'ca') { rendu(); caSiPerime(); }
}
/** Mise à jour automatique : une fois par jour, à l'ouverture de l'onglet. */
function caSiPerime() { if (CA && !CA.chargement && !CA.maj && !CA.erreur && caPerime(CA.inst)) actualiserCA(relireToutCA(CA.inst?.donnees)); }

/** Relit Archie (tout depuis septembre 2025, ou les deux derniers mois), garde les documents, recalcule et enregistre. */
async function actualiserCA(tout) {
  const etat = CA;
  if (!etat || etat.maj) return;
  etat.maj = true; etat.erreurMaj = null;
  const auj = aujourdhuiParis();
  const depuis = tout ? DEBUT_LECTURE : moisSuivant(auj.slice(0, 7), -1) + '-01';
  let appels = 0, nf = 0, na = 0;
  const abonnements = [], produits = [];
  const maj = (t) => { etat.progression = t || `${appels} lecture${appels > 1 ? 's' : ''} · ${nf} factures · ${na} avoirs`; const e = $('#occ-progression'); if (e) e.textContent = etat.progression; };
  rendu();
  try {
    await Promise.all(BATIMENTS.map(async (B) => {
      const lire = async (lot, extra = {}) => {
        const out = []; let curseur = null;
        do { const r = await appel('occupation_lot', { space: B.space, lot, curseur, ...extra }); out.push(...r.items); curseur = r.curseur; appels++; maj(); } while (curseur);
        return out;
      };
      abonnements.push(...await lire('abonnements'));
      // catégorie des produits (EVENT…) : si Archie ne la donne pas, les événements sont reconnus au libellé
      try { produits.push(...await lire('produits')); } catch (e) { if (sessionPerdue(e)) throw e; }
      const avoirs = await lire('ca_avoirs', { depuis: DEBUT_LECTURE }); na += avoirs.length;
      const factures = await lire('ca_factures', { depuis }); nf += factures.length;
      maj();
      await appel('ca_remplacer', { space: B.space, genre: 'avoir', depuis: DEBUT_LECTURE, docs: avoirs.filter((x) => x.u) });
      await appel('ca_remplacer', { space: B.space, genre: 'facture', depuis, docs: factures.filter((x) => x.u) });
    }));
    maj('Calcul…');
    const { docs } = await appel('ca_documents');
    const D = { factures: docs.filter((d) => d.genre === 'facture').map((d) => d.donnees), avoirs: docs.filter((d) => d.genre === 'avoir').map((d) => d.donnees), abonnements, produits };
    const donnees = calculerCA(D, auj);
    donnees.relu_depuis = depuis; donnees.debut_lecture = DEBUT_LECTURE; donnees.lecture = tout ? LECTURE_CA : (CA.inst?.donnees?.lecture || 1); // date de début changée : tout est relu une fois
    await appel('ca_enregistrer', { donnees });
    if (CA !== etat) return;
    etat.inst = { calcule_le: new Date().toISOString(), par: PRENOM, donnees };
  } catch (e) {
    if (sessionPerdue(e)) return;
    etat.erreurMaj = e.message;
  }
  etat.maj = false; etat.progression = '';
  if (CA === etat && ONGLET === 'ca') rendu();
}

const batCA = () => (BAT === 'tous' ? '' : BAT);
/** Montant d'une cellule du tableau : mois passés = réel ; mois en cours et à venir = réel + abonnements pas encore facturés (CA additionnel : seulement le facturé). */
function celluleCA(R, m, natures) {
  const b = batCA();
  const reel = totalCA(R.reel, m, b, natures);
  if (m < R.courant) return reel;
  const abo = natures.filter((n) => NATURES_ABO.includes(n)), add = natures.filter((n) => NATURES_ADD.includes(n));
  let v = totalCA(R.reel, m, b, abo) + totalCA(R.restant, m, b, abo);
  // CA additionnel (salles, impressions…) : pas d'estimation (demande de Charles, 14/12/2026) ; seulement ce qui est déjà facturé
  if (add.length) v += totalCA(R.reel, m, b, add);
  return v;
}
function moisAffiches(R) {
  if (CA_PER === 'glissant') return R.mois.filter((m) => m >= moisSuivant(R.courant, -6) && m <= moisSuivant(R.courant, 6));
  return R.mois.filter((m) => m.startsWith(CA_PER));
}
function optionsPeriodeCA(R) {
  const ans = [...new Set(R.mois.map((m) => m.slice(0, 4)))];
  return [['glissant', '6 mois passés et 6 à venir'], ...ans.map((a) => [a, `Année ${a}`])];
}
const TYPES_ALERTE = {
  remise_echue: ['Remises échues encore facturées', 'la remise est finie dans Archie, mais les factures gardent le prix remisé : date de fin à vérifier'],
  sans_facture: ['Facturé moins que le contrat', 'abonnement en cours dans Archie, rien ou moins facturé pour ces mois'],
  doublon: ['Factures en double', 'même client, même montant, même période, aucune annulée par un avoir'],
  brouillon: ['Brouillons non émis', 'factures restées en brouillon dans Archie (non comptées)'],
  dg_libelle: ['Dépôts de garantie dans une ligne libre', 'exclus du CA ; à saisir comme dépôt dans Archie'],
};

function vueCA() {
  if (!CA || (CA.chargement && !CA.inst)) return attente();
  const I = CA.inst, R = I?.donnees;
  let h = tete('Chiffre d\'affaires', 'Réel tiré des factures et avoirs Archie (HT, hors dépôts de garantie), estimé des mois à venir d\'après les abonnements.',
    fraicheur(I?.calcule_le, CA.maj, CA.erreurMaj, 'b-ca-actualiser', CA.progression));
  if (CA.erreur && !R) return h + `<div class="empty">Chargement impossible : ${esc(CA.erreur)}</div>`;
  if (!R || R.regle !== REGLE_CA) return h + `<div class="empty">${CA.maj ? `Lecture des factures Archie et calcul en cours (depuis le ${dfr(DEBUT_LECTURE)} s'il s'agit d'une relecture complète : quelques minutes)…` : 'Calcul à faire : cliquez sur « Actualiser ».'}</div>`;
  const b = batCA(), c = R.courant, suivant = moisSuivant(c), precedent = moisSuivant(c, -1);
  const TOUT = [...NATURES_ABO, ...NATURES_ADD];
  const reelC = totalCA(R.reel, c, b), resteC = totalCA(R.restant, c, b), atterrissage = celluleCA(R, c, TOUT), estS = celluleCA(R, suivant, TOUT);
  h += kpis([
    { l: `CA de ${nomMois(precedent)}`, v: eur0(celluleCA(R, precedent, TOUT)), s: 'réel, mois terminé' },
    { l: `CA de ${nomMois(c)} (estimé)`, v: eur0(atterrissage), s: `dont ${eur0(reelC)} facturés pour ${MOIS_NOMS[+c.slice(5, 7) - 1]}` },
    { l: `Reste à facturer pour ${MOIS_NOMS[+c.slice(5, 7) - 1]}`, v: eur0(resteC), s: 'abonnements pas encore facturés' },
    { l: `Estimé ${nomMois(suivant)}`, v: eur0(estS), s: 'abonnements, sans CA additionnel' },
  ]);

  const MS = moisAffiches(R);
  const lignesNat = NATURES.filter(([k]) => MS.some((m) => Math.abs(celluleCA(R, m, [k]) || 0) >= 0.5));
  const cl = (m) => (m === c ? 'cours' : m > c ? 'est' : '');
  const cellule = (m, nats, gras = false) => { const v = celluleCA(R, m, nats); return `<td class="num ${cl(m)} ${gras ? 'g' : ''}">${v == null ? '' : Math.abs(v) < 0.5 ? '–' : eur0(v)}</td>`; };
  const ligne = (titre, nats, classe = '') => `<tr class="${classe}"><td>${titre}</td>${MS.map((m) => cellule(m, nats, !!classe)).join('')}</tr>`;
  const info = (titre, f) => `<tr class="info"><td>${titre}</td>${MS.map((m) => { const v = f(m); return `<td class="num">${v == null ? '' : Math.abs(v) < 0.5 ? '–' : eur0(v)}</td>`; }).join('')}</tr>`;
  h += `<div class="section"><h2>Mois par mois</h2><div class="filtres">
    ${choix('BAT', BAT, OPT_BATS())}
    ${choix('CA_PER', CA_PER, optionsPeriodeCA(R))}
    <span class="compte-res"><button class="lienbtn" id="b-ca-export">Exporter pour Excel</button></span></div>
    <div class="tablewrap"><table class="synth ca"><thead><tr><th></th>${MS.map((m) => `<th class="num ${cl(m)}">${esc(nomMois(m, true))}${m === c ? '<div class="sub">en cours</div>' : ''}</th>`).join('')}</tr></thead><tbody>
    ${lignesNat.filter(([k]) => NATURES_ABO.includes(k)).map(([k, t]) => ligne(esc(t), [k])).join('')}
    ${ligne('Abonnements', NATURES_ABO, 'sous')}
    ${lignesNat.filter(([k]) => NATURES_ADD.includes(k)).map(([k, t]) => ligne(esc(t), [k])).join('')}
    ${ligne('CA additionnel', NATURES_ADD, 'sous')}
    ${ligne('Total', [...NATURES_ABO, ...NATURES_ADD], 'total')}
    ${info('dont reste à facturer', (m) => (m >= c ? totalCA(R.restant, m, b) : null))}
    </tbody></table></div>
    <p class="note">Chaque ligne de facture et chaque avoir compte dans le mois de prestation qu'il couvre, quelle que soit la date de la facture (un loyer de janvier facturé le 31/12 compte en janvier ; une ligne sur plusieurs mois est répartie au prorata des jours).
      Mois passés : réel. Mois en cours et mois à venir (en gris) : déjà facturé pour ces mois, plus abonnements pas encore facturés. Le CA additionnel (salles, événements, services, impressions, frais) n'est pas estimé : seul ce qui est déjà facturé est compté.
      Lu dans Archie : ${R.lus.factures} factures, ${R.lus.avoirs} avoirs, ${R.lus.abonnements} abonnements${R.lus.produits ? `, ${R.lus.produits} produits (catégorie EVENT d'Archie pour les événements)` : ''}, depuis le ${dfr(DEBUT_LECTURE)}.</p></div>`;

  // points à vérifier
  const A = (R.alertes || []).filter((a) => dansBat(a.bat));
  if (A.length) {
    h += `<details class="pli" data-c="ca-alertes" ${OUVERTS.has('ca-alertes') ? 'open' : ''}><summary>Points à vérifier</summary><div>`;
    for (const [type, [titre, expl]] of Object.entries(TYPES_ALERTE)) {
      const L = A.filter((a) => a.type === type); if (!L.length) continue;
      let lignes;
      if (type === 'sans_facture') { // une ligne par client : les mois concernés et l'écart cumulé
        const G = new Map();
        for (const a of L) { const k = a.bat + '|' + a.client; const g = G.get(k) || { ...a, mois: [], ecart: 0, estime: 0, facture: 0 }; g.mois.push(a.mois); g.ecart += a.estime - a.facture; g.estime += a.estime; g.facture += a.facture; G.set(k, g); }
        lignes = [...G.values()].sort((x, y) => y.ecart - x.ecart).map((g) => `<tr><td><b>${esc(g.client)}</b> <span class="sub">${esc(g.bat)}</span></td>
          <td>${esc(g.mois.sort().map((m) => nomMois(m, true)).join(', '))}</td><td class="sub">contrat ${eur0(g.estime)} · facturé ${eur0(g.facture)}</td><td class="num">${eur0(g.ecart)}</td></tr>`);
      } else lignes = L.map((a) => `<tr>
        <td><b>${esc(a.client)}</b> <span class="sub">${esc(a.bat)}</span></td>
        <td>${type === 'remise_echue' ? `${esc(a.contrat)} <span class="sub">remise finie le ${dfr(a.fin_remise)}</span>` : esc(dfr(a.date || a.dates?.[1]))}</td>
        <td>${type === 'remise_echue' ? `facturé au prix remisé : ${esc(a.mois.map((m) => nomMois(m, true)).join(', '))} <span class="sub">· prix plein ${eur0(a.prix)} par mois</span>`
          : type === 'doublon' ? `${esc(a.refs.join(' et '))} <span class="sub">${esc(a.dates.map(dfr).join(' / '))}</span>` : esc(a.ref || a.libelle || '')}</td>
        <td class="num">${type === 'remise_echue' ? eur0(a.manque) : eur0(a.ht)}</td></tr>`);
      h += `<h3 class="h3">${esc(titre)} <span class="sub">${lignes.length} · ${esc(expl)}</span></h3><div class="tablewrap"><table class="synth"><tbody>${lignes.slice(0, 200).join('')}</tbody></table></div>`;
    }
    h += `</div></details>`;
  }

  // par client, pour un mois
  const moisCli = R.mois.filter((m) => m <= moisSuivant(c, 3));
  if (!CA_MOIS || !moisCli.includes(CA_MOIS)) CA_MOIS = c;
  h += `<div class="section"><h2>Par client</h2><div class="filtres">
    <input class="search" id="kq" placeholder="Client…" value="${esc(CA_Q)}">
    ${choix('CA_MOIS', CA_MOIS, [...moisCli].reverse().map((m) => [m, nomMois(m) + (m === c ? ' (en cours)' : '')]))}
    <span class="compte-res" id="ca-compte"></span></div>
    <div class="tablewrap"><table><thead><tr><th>Client</th><th>Bât.</th><th class="num">Facturé pour ce mois de prestation</th><th class="num">Reste à facturer</th><th class="num">Total</th></tr></thead><tbody id="kclients"></tbody></table></div></div>`;
  h += `<details class="pli"><summary>Relire toutes les factures <span class="sub">depuis le ${dfr(DEBUT_LECTURE)}, si une ancienne facture a été modifiée dans Archie (quelques minutes)</span></summary><div>
    <button class="btn" id="b-ca-tout" ${CA.maj ? 'disabled' : ''}>Tout relire</button>${R.relu_depuis ? ` <span class="sub">Dernière lecture : factures depuis le ${dfr(R.relu_depuis)}.</span>` : ''}</div></details>`;
  return h + '<div style="height:60px"></div>';
}

function lignesClientsCA() {
  const R = CA?.inst?.donnees; if (!R || !$('#kclients')) return;
  const q = CA_Q.trim().toLowerCase(), m = CA_MOIS;
  const L = (R.clients || []).filter((x) => dansBat(x.bat) && x.m[m] && (!q || String(x.nom).toLowerCase().includes(q)))
    .map((x) => ({ ...x, r: x.m[m][0], e: x.m[m][1] })).sort((a, b) => (b.r + b.e) - (a.r + a.e));
  const tot = L.reduce((s, x) => s + x.r + x.e, 0);
  $('#ca-compte').textContent = `${L.length} client${L.length > 1 ? 's' : ''} · ${eur0(tot)}`;
  $('#kclients').innerHTML = L.length ? L.slice(0, 400).map((x) => `<tr><td><b>${esc(x.nom)}</b></td><td>${esc(x.bat)}</td>
    <td class="num ${x.r < 0 ? 'neg' : ''}">${Math.abs(x.r) >= 0.5 ? eur(x.r) : '–'}</td><td class="num">${x.e >= 0.5 ? eur(x.e) : '–'}</td><td class="num"><b>${eur(x.r + x.e)}</b></td></tr>`).join('')
    : '<tr><td colspan="5" class="empty">Aucun client pour ce mois.</td></tr>';
}

/** Tableau mois par mois (tous les mois calculés) en CSV pour Excel : séparateur « ; », virgule décimale, BOM UTF-8. */
function exporterCA() {
  const R = CA?.inst?.donnees; if (!R) return;
  const b = batCA(), MS = R.mois, n = (v) => (v == null ? '' : (Math.round(v * 100) / 100).toFixed(2).replace('.', ','));
  const L = [[`CA The Bureau · ${b || 'tous les bâtiments'} · par mois de prestation · calculé le ${quand(new Date(CA.inst.calcule_le))}`],
    ['', ...MS.map((m) => nomMois(m) + (m < R.courant ? ' (réel)' : m === R.courant ? ' (en cours)' : ' (estimé)'))]];
  for (const [k, t] of NATURES) L.push([t, ...MS.map((m) => n(celluleCA(R, m, [k])))]);
  L.push(['Abonnements', ...MS.map((m) => n(celluleCA(R, m, NATURES_ABO)))], ['CA additionnel', ...MS.map((m) => n(celluleCA(R, m, NATURES_ADD)))], ['Total', ...MS.map((m) => n(celluleCA(R, m, [...NATURES_ABO, ...NATURES_ADD])))]);
  L.push(['dont reste à facturer', ...MS.map((m) => n(m >= R.courant ? totalCA(R.restant, m, b) : null))]);
  const csv = '\ufeff' + L.map((l) => l.map((x) => (/[;"\n]/.test(String(x)) ? `"${String(x).replace(/"/g, '""')}"` : x)).join(';')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `CA The Bureau ${b || 'TB1-TB4'} ${aujourdhuiParis()}.csv`;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
