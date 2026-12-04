// Écran « Pointage » : connexion, dépôt du relevé, analyse (moteur dans le navigateur), validation vers Archie.
// Portage de src_reference/ui/index.html + server.py sur Supabase.
import { lireReleve } from './releve.js?v=20261127-10';
import * as E from './engine.js?v=20261130-1';
import * as RL from './relances.js?v=20261202-1';
import * as D from './relances-donnees.js?v=20261202-1';

const C = window.CONFIG || {};
const XLSX = window.XLSX;
const SPACES = ['16-cours-albert-1er', '25-rue-du-4-septembre', '28-cours-albert-1er', '42-rue-notre-dame-des-victoires'];
const LOT_ENVOI = 5; // lignes par appel à la fonction « pointer »

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (v) => (v == null ? '' : Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
const eur0 = (v) => Number(v).toLocaleString('fr-FR', { maximumFractionDigits: 0 }) + ' €';
const dfr = (s) => (s ? s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4) : '');
const jsq = (s) => esc(JSON.stringify(String(s))); // chaîne sûre dans un attribut onclick
const estMembre = (e) => String(e || '').toLowerCase().endsWith('@' + C.DOMAINE);

let sb = null, USER = null, NOM = '', courant;
let S = null; // état de l'écran
let TAB = 'pret', SEL = new Set(), Q = '', HIDE = false, FILT = { verif: '', cote: '' }, OVR = {}, PICK = new Set();
const TABS = { pret: 'Prêt à pointer', verif: 'À vérifier', cote: 'Mis de côté', deja: 'Déjà pointé' };
const PB = { 'Facture à confirmer': 'confirmer', 'Montant insuffisant': 'partiel', 'Trop payé': 'trop', 'Doublon possible': 'doublon', 'Montant différent': 'different', 'Payeur inconnu': 'inconnu', 'Saisi dans Archie sans virement': 'archie', 'Avance à imputer': 'trop' };
const SECTIONS = ['Saisi dans Archie sans virement', 'Avance à imputer']; // filtres qui ne concernent pas les lignes du relevé

function toast(t) { const e = $('#toast'); e.textContent = t; e.classList.add('show'); clearTimeout(e._t); e._t = setTimeout(() => e.classList.remove('show'), 3600); }
function vue(html) { $('#main').innerHTML = html; }
function boutons() {
  const co = Boolean(USER), pret = S && S.status === 'ready';
  $('#b-out').hidden = !co; $('#b-deposer').hidden = !co; $('#b-excel').hidden = !co;
  $('#b-emails').hidden = !co || !pret; $('#b-emails').classList.toggle('on', TAB === 'emails');
  $('#b-reload').hidden = !co || !S?.releve;
  const occupe = !S || S.status === 'loading' || S.sending;
  $('#b-deposer').disabled = occupe; $('#b-reload').disabled = occupe || !pret || S.archieEnCours;
  $('#b-out').disabled = Boolean(S?.sending); // pas de déconnexion au milieu d'un envoi vers Archie
  $('#who').textContent = USER ? USER.email : '';
}
const journal = (action, champs = {}) => sb.from('journal').insert({ action, releve_id: S?.releve?.id ?? null, ...champs }).then(({ error }) => { if (error) console.warn('Journal :', error.message); });

async function erreurFonction(error) {
  try {
    const j = await error.context.json();
    return j.error || (j.message ? `${j.message}${j.code ? ' (' + j.code + ')' : ''}` : error.message);
  } catch { return error.message; }
}

/** Appel d'une fonction, avec deux nouvelles tentatives si l'instance manque de ressources (code 546) ou ne répond pas. */
async function appelFonction(nom, body) {
  for (let essai = 0; ; essai++) {
    const { data, error } = await sb.functions.invoke(nom, { body });
    if (!error) return data;
    const statut = error.context?.status;
    if (essai < 2 && (!statut || statut === 546 || statut >= 502)) { await new Promise((r) => setTimeout(r, 1500 * (essai + 1))); continue; }
    throw new Error(await erreurFonction(error));
  }
}

/** Lecture d'un bâtiment par lots (même contenu et même ordre que archie.Client.fetch). */
async function lireBatiment(space, sinceInv, sincePay, unLot) {
  const { compte_virement, compte_trop_percu } = await appelFonction('archie-donnees', { space, quoi: 'compte' });
  const inv = [], pay = [];
  let site = space;
  for (const [quoi, since, dest] of [['ouvertes', sinceInv, inv], ['payees', sinceInv, inv], ['paiements', sincePay, pay]]) {
    let curseur = null;
    do {
      const r = await appelFonction('archie-donnees', { space, quoi, since, curseur });
      dest.push(...r.items);
      if (r.items[0]) site = r.items[0].site;
      curseur = r.curseur;
      unLot();
    } while (curseur);
  }
  // avoirs encore disponibles (indication pour les relances) : une lecture en échec n'empêche pas le pointage
  const avoirs = await D.lireAvoirs(appelFonction, space, unLot).catch((e) => { console.warn(`Avoirs non lus (${space}) :`, e.message); return null; });
  // abonnements en cours (relances : un client sans abonnement n'est plus relancé) ; un échec n'empêche pas le pointage
  const abonnements = await D.lireAbonnements(appelFonction, space, unLot).catch((e) => { console.warn(`Abonnements non lus (${space}) :`, e.message); return null; });
  return { space, site, compte_virement, compte_trop_percu, inv, pay, avoirs, abonnements };
}

// ============================================================================ écarts et avances
const SEUIL_ECART = 5;
const societe = (space) => (space === '42-rue-notre-dame-des-victoires' ? '42' : 'the-bureau');
async function chargerAvances() {
  const { data, error } = await sb.from('avances').select('*').eq('statut', 'ouverte').order('cree_le');
  if (error) throw new Error(error.message);
  S.avances = data.map((a) => ({ ...a, restant: Math.round((Number(a.montant) - Number(a.montant_impute)) * 100) / 100 }));
}
/** Factures ouvertes du même client, imputables (même société), les plus anciennes d'abord. */
function facturesPour(a) {
  return (S.invoices || []).filter((i) => a.group_uuid && i.group_uuid === a.group_uuid && societe(i.space) === societe(a.space) && i.reste > 0.005)
    .sort((x, y) => (x.date || '').localeCompare(y.date || ''));
}
// ============================================================================ relances (lecture seule)
async function calculerRelances(factures, avoirs = S.avoirs || [], partis = S.partis || null) {
  const R = D.calculer(factures, await D.contexte(sb), new Date(), avoirs, partis);
  S.relances = R;
  S.facturesOuvertes = factures;
  S.avoirs = avoirs;
  S.partis = partis;
  // mémorisé pour l'export Excel et la page de suivi (remplace le précédent)
  D.enregistrer(sb, R).catch((e) => console.warn('Relances non enregistrées :', e.message));
}
/** Relit seulement les factures ouvertes dans Archie (plus rapide qu'une analyse complète). */
async function actualiserRelances() {
  const etat = S;
  if (!etat || etat.relancesEnCours || etat.archieEnCours) return; // une seule relecture à la fois
  etat.relancesEnCours = true; etat.relancesProgression = "Lecture d'Archie…"; renderBody();
  try {
    const [factures, avoirs, abonnements] = await Promise.all([
      D.lireOuvertes(appelFonction, (texte) => {
        etat.relancesProgression = texte;
        const b = $('#b-act-rel'); if (b && S === etat) b.textContent = texte;
      }),
      D.lireTousAvoirs(appelFonction).catch(() => etat.avoirs || []), // à défaut : derniers avoirs connus
      D.lireTousAbonnements(appelFonction).catch(() => null), // à défaut : derniers clients partis connus
    ]);
    const partis = abonnements ? D.clientsPartis(factures, abonnements) : etat.partis || null;
    if (S === etat) { await calculerRelances(factures, avoirs, partis); toast('Relances actualisées'); }
  } catch (e) { toast(`Actualisation impossible : ${e.message}`); }
  etat.relancesEnCours = false;
  if (S === etat) renduSansCouperLaSaisie();
}
const NIV = RL.libNiveau;
/**
 * Factures réglées depuis l'outil (pointage, imputation d'avance) : retirées tout de suite du calendrier des relances
 * — et donc de la page de suivi, qui lit le calendrier enregistré — sans attendre la prochaine lecture d'Archie.
 */
async function deduireDesRelances(etat, paiements) {
  if (!etat.facturesOuvertes || !paiements.length) return;
  let change = false;
  for (const p of paiements) {
    const f = etat.facturesOuvertes.find((x) => x.uuid === p.uuid);
    if (!f) continue;
    f.reste = Math.round((f.reste - Number(p.montant || 0)) * 100) / 100;
    if (f.reste <= 0.005) f.state = 'paid';
    change = true;
  }
  if (!change || S !== etat) return;
  try { await calculerRelances(etat.facturesOuvertes.filter((f) => f.state !== 'paid')); } catch (e) { console.warn('Relances non recalculées :', e.message); }
}
/** Avoirs Archie disponibles pour un client en retard (indication : à imputer dans Archie avant de relancer). */
function avoirClient(c) {
  if (!c.avoirs?.length) return '';
  const refs = c.avoirs.map((a) => `${a.ref || 'avoir'} (${a.site}, ${eur(a.reste)})`).join(', ');
  const portee = c.couverture === 'totale' ? 'suffit à solder tout l\'impayé'
    : c.couverture === 'partielle' ? `peut solder ${eur(c.avoirs_imputables)} sur ${eur(c.total)}`
    : 'émis par une autre société : ne peut pas solder ces factures';
  return `<div class="avoir ${c.couverture === 'totale' ? 'tout' : ''}" title="${esc(refs)}">Avoir disponible : <b>${eur(c.total_avoirs)}</b> — ${portee}<div class="sub">${esc(refs)}</div></div>`;
}

// ---- relances envoyées à la main (étape 1, demande de Charles du 30/11/2026) : fonction « relance », rien d'automatique
// règles et libellés communs avec le Recouvrement du tableau de bord (relances.js)
const { NIVEAU_MODELE, relanceProposee, libModele } = RL;
/** Colonne « Dernière relance » (même affichage que le tableau de bord) : relance de l'outil, puis rappels automatiques d'Archie. */
function derniereRelance(c) {
  const A = RL.rappelsArchie(c);
  const archie = A.length ? `<div class="sub" title="Rappels automatiques envoyés par Archie">${A.length} rappel${A.length > 1 ? 's' : ''} Archie · dernier le ${dfr(A[A.length - 1])}</div>` : '';
  if (c.niveau_atteint) return `${esc(RL.libAtteint(c))}<div class="sub">le ${dfr(c.date_atteint)}</div>${archie}`;
  return A.length ? `<span class="sub">aucune relance de l'outil</span>${archie}` : '<span class="sub">aucune relance</span>';
}

/** Historique d'un client : relances et emails envoyés par l'outil, rappels faits par Archie (du plus récent au plus ancien). */
async function historiqueClient(c) {
  const out = [];
  if (c.group_uuid) {
    const [em, rel] = await Promise.all([
      sb.from('emails_envoyes').select('id,cree_le,envoye_le,type,motif,niveau,objet,destinataires,copie,repondre_a,pieces_jointes,par_email,statut,erreur,factures,client,montant,date_virement')
        .eq('group_uuid', c.group_uuid).order('cree_le', { ascending: false }).limit(100),
      sb.from('relances').select('id,niveau,quand,statut,par_email,destinataires,email_id,mode').eq('group_uuid', c.group_uuid).order('quand', { ascending: false }).limit(100),
    ]);
    if (em.error) throw new Error(em.error.message);
    for (const e of em.data || []) {
      if (!(S.emails || []).some((x) => x.id === e.id)) S.emails = [...(S.emails || []), e]; // pour « voir l'email »
      const test = /^Test/.test(e.motif || '');
      out.push({ quand: e.envoye_le || e.cree_le, type: e.type === 'relance' ? (test ? 'test' : 'relance') : 'email', niveau: e.type === 'relance' && !test && e.statut === 'ok' ? e.niveau : null,
        libelle: e.motif || e.objet, a: e.destinataires || [], par: e.par_email, statut: e.statut, email_id: e.id, rib: (e.pieces_jointes || []).length > 0, repondre: e.repondre_a });
    }
    for (const r of rel.data || []) if (!r.email_id && r.statut === 'envoye') out.push({ quand: r.quand, type: 'relance', niveau: r.niveau, libelle: `Relance ${NIV(r.niveau)}`, a: r.destinataires || [], par: r.par_email, statut: 'ok' });
  }
  for (const d of new Set(c.factures.flatMap((f) => f.rappels_archie || []))) out.push({ quand: d, type: 'archie', libelle: "Rappel automatique d'Archie", a: [], statut: 'archie' });
  return out.sort((a, b) => String(b.quand).localeCompare(String(a.quand)));
}
function ligneHistorique(h) {
  const statut = h.statut === 'ok' ? (h.type === 'test' ? '<span class="badge b-inconnu">Test</span>' : '<span class="badge b-ok">Envoyé</span>')
    : h.statut === 'erreur' ? '<span class="badge b-partiel">Échec</span>' : h.statut === 'archie' ? '<span class="badge b-archiem">Archie</span>' : '<span class="badge b-inconnu">En cours</span>';
  const quand = /T/.test(String(h.quand)) ? quandFr(h.quand) : dfr(h.quand);
  return `<tr><td class="date">${quand}</td><td><div>${esc(h.libelle || '')}${h.par ? ` <span class="sub">par ${esc(nomDepuisEmail(h.par))}</span>` : ''}</div>
    ${h.a.length || h.email_id ? `<div class="sub">${h.a.length ? `à ${esc(h.a.join(', '))}` : ''}${h.rib ? ' · RIB joint' : ''}${h.repondre ? ` · réponses à ${esc(h.repondre)}` : ''}${h.email_id ? ` · <button class="link" onclick="A.voirEmail(${h.email_id})">voir l'email</button>` : ''}</div>` : ''}</td>
    <td class="num">${statut}</td></tr>`;
}
async function historiqueBox(g) {
  const c = S.relances?.clients.find((x) => x.group_uuid === g); if (!c) return;
  const m = $('#modal'); m.className = 'modal large'; m.dataset.cle = '';
  m.innerHTML = `<h3>Historique · ${esc(c.client)}</h3><p class="sub">Chargement…</p>`;
  $('#mbg').classList.add('show');
  let H = [];
  try { H = await historiqueClient(c); } catch (e) { m.innerHTML = `<h3>Historique · ${esc(c.client)}</h3><div class="errmsg">Historique illisible : ${esc(e.message)}</div><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`; return; }
  m.innerHTML = `<h3>Historique · ${esc(c.client)}</h3>
    <div class="kv"><span>Reste dû</span><b>${eur(c.total)} · ${c.factures.length} facture(s) en retard</b><span>Dernière relance</span><b>${c.niveau_atteint ? `${esc(NIV(c.niveau_atteint))} le ${dfr(c.date_atteint)}` : 'aucune'}</b></div>
    ${H.length ? `<table><tbody>${H.map(ligneHistorique).join('')}</tbody></table>` : '<p class="sub">Aucune relance, aucun email et aucun rappel Archie pour ce client.</p>'}
    <div class="row"><button class="btn" onclick="A.fermer()">Fermer</button>${!c.exclu && !c.parti && c.group_uuid ? `<button class="btn primary" onclick="A.relanceBox('${c.group_uuid}')">Relancer</button>` : ''}</div>`;
}

/** Ajoute ou retire la phrase annonçant le RIB (juste avant « Bien cordialement, »). */
/** Phrase des textes de relance qui annonce les factures jointes : retirée si on ne les joint pas, remise sinon. */
const PHRASE_FACTURES = 'Vous trouverez les factures en pièce jointe.';
function phraseFactures(texte, avec) {
  if (!avec) return texte.replace(PHRASE_FACTURES, '').replace(/\n{3,}/g, '\n\n');
  if (texte.includes(PHRASE_FACTURES)) return texte;
  const i = texte.search(/Je reste|Bien cordialement/);
  return i >= 0 ? `${texte.slice(0, i)}${PHRASE_FACTURES}\n\n${texte.slice(i)}` : `${texte}\n\n${PHRASE_FACTURES}`;
}
function phraseRib(texte, avec) {
  const p = S.rib?.mention; if (!p) return texte;
  if (!avec) return texte.replace(p, '').replace(/\n{3,}/g, '\n\n');
  if (texte.includes(p)) return texte;
  const i = texte.lastIndexOf('Bien cordialement');
  return i >= 0 ? `${texte.slice(0, i)}${p}\n\n${texte.slice(i)}` : `${texte}\n\n${p}`;
}
async function relanceBox(g) {
  const R = S.relances, c = R?.clients.find((x) => x.group_uuid === g); if (!c || !c.group_uuid || EMAIL_EN_COURS) return;
  const m = $('#modal'); m.className = 'modal large'; m.dataset.cle = 'relance:' + g;
  m.innerHTML = `<h3>Relancer ${esc(c.client)}</h3><p class="sub">Préparation…</p>`;
  $('#mbg').classList.add('show');
  let H = [];
  try { if (!S.modeles) await chargerModeles(); H = await historiqueClient(c); } catch (e) { m.innerHTML = `<h3>Relancer ${esc(c.client)}</h3><div class="errmsg">${esc(e.message)}</div><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`; return; }
  const auj = R.aujourdhui, p = relanceProposee(c, auj);
  const dejaAujourdhui = H.some((h) => h.type === 'relance' && h.statut === 'ok' && /T/.test(String(h.quand)) && jourParis(h.quand) === auj);
  const trame = (S.modeles.find((x) => x.code === 'ultime') || {}).corps || '';
  const histoNiveaux = H.filter((h) => h.niveau).map((h) => ({ niveau: h.niveau, date: jourParis(h.quand) })).reverse();
  const d = { code: p.code, a: (c.contacts || []).join(', '), repondre: USER.email, factures: true, rib: Boolean(S.rib), copie: false, service: RL.SERVICE_DEFAUT, renvoi: false };
  const remplir = () => {
    const mo = S.modeles.find((x) => x.code === d.code) || {};
    const v = RL.variablesRelance(c, auj, histoNiveaux, trame, d.rib && S.rib ? S.rib.mention : '');
    v.signature = ''; // la fonction d'envoi pose la signature (service + logo)
    d.objet = RL.rendreModele(mo.objet || '', v); d.texte = RL.rendreModele(mo.corps || '', v).replace(/\s+$/, '');
    if (d.factures === false) d.texte = phraseFactures(d.texte, false);
    d.statutModele = mo.statut;
  };
  remplir();
  const codes = ['niveau1', 'niveau2', 'niveau3', c.particulier ? 'niveau4_particulier' : 'niveau4', 'ultime'];
  const ferme = !S.relancesManuelles;
  m.innerHTML = `<h3>Relancer ${esc(c.client)}</h3>
    <div class="kv"><span>Reste dû</span><b>${eur(c.total)} · ${c.factures.length} facture(s) · retard ${c.retard_max} j</b>
      <span>Dernière relance</span><b>${c.niveau_atteint ? `${esc(NIV(c.niveau_atteint))} le ${dfr(c.date_atteint)}` : 'aucune'}</b>
      <span>Proposé</span><b>${esc(libModele(p.code))}${p.aRelancer ? '' : ` · normalement pas avant le ${dfr(p.des)}`}</b></div>
    ${ferme ? `<div class="warn">L'envoi des relances aux clients n'est pas encore ouvert : seul « M'envoyer un test » est possible pour l'instant.</div>` : ''}
    ${c.couverture ? `<div class="warn">Un avoir disponible ${c.couverture === 'totale' ? 'couvre tout l\'impayé' : 'couvre une partie de l\'impayé'} : imputez-le dans Archie avant de relancer.</div>` : ''}
    ${dejaAujourdhui ? `<div class="warn">Ce client a déjà été relancé aujourd'hui. <label class="check" style="margin-top:6px"><input type="checkbox" id="rl-renvoi"> Envoyer quand même</label></div>` : ''}
    <div class="emailform">
      <label for="rl-modele">Modèle</label><select class="t" id="rl-modele">${codes.map((k) => `<option value="${k}" ${k === d.code ? 'selected' : ''}>${esc(libModele(k))}${k === p.code ? ' (proposé)' : ''}</option>`).join('')}</select>
      <label for="rl-a">À</label><input class="t" id="rl-a" value="${esc(d.a)}" placeholder="adresse@client.fr" autocomplete="off">
      <label for="rl-rep">Réponses à</label><input class="t" id="rl-rep" value="${esc(d.repondre)}" autocomplete="off">
      <label for="rl-objet">Objet</label><input class="t" id="rl-objet" value="${esc(d.objet)}" maxlength="200">
      <label for="rl-texte">Message</label><textarea id="rl-texte" rows="16">${esc(d.texte)}</textarea>
      <label for="rl-service">Signature</label><input class="t" id="rl-service" list="em-services" value="${esc(d.service)}" maxlength="60">
      <datalist id="em-services">${RL.SERVICES.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
      <label class="check"><input type="checkbox" id="rl-factures" checked> Joindre les factures (PDF Archie : ${c.factures.map((f) => esc(f.ref)).join(', ')})</label>
      ${S.rib ? `<label class="check"><input type="checkbox" id="rl-rib" checked> Joindre le RIB Themis Banque (PDF)</label>` : '<p class="sub">Aucun RIB actif à joindre.</p>'}
      <label class="check"><input type="checkbox" id="rl-copie"> M'envoyer une copie (${esc(USER.email)})</label>
      <p class="sub"><span id="rl-statut">${d.statutModele === 'valide' ? '' : 'Texte par défaut encore en brouillon : relisez-le avant d\'envoyer. '}</span>Expéditeur : The Bureau &lt;comptabilite@notifications.thebureau.paris&gt;.</p>
      <div class="errmsg" id="rl-err"></div>
    </div>
    <div class="row"><button class="link" onclick="A.historiqueBox('${c.group_uuid}')">Historique</button><span class="spacer"></span><button class="btn" onclick="A.fermer()">Annuler</button>
      <button class="btn" id="rl-test">M'envoyer un test</button><button class="btn primary" id="rl-ok" ${ferme ? 'disabled title="Envoi aux clients pas encore ouvert"' : ''}>Envoyer la relance</button></div>`;
  const lire = () => {
    d.a = $('#rl-a').value; d.repondre = $('#rl-rep').value.trim().toLowerCase(); d.objet = $('#rl-objet').value; d.texte = $('#rl-texte').value;
    d.service = $('#rl-service').value.trim() || RL.SERVICE_DEFAUT; d.copie = $('#rl-copie').checked; d.renvoi = Boolean($('#rl-renvoi')?.checked);
  };
  $('#rl-modele').addEventListener('change', (e) => {
    lire(); d.code = e.target.value; remplir();
    $('#rl-objet').value = d.objet; $('#rl-texte').value = d.texte;
    $('#rl-statut').textContent =d.statutModele === 'valide' ? '' : 'Texte par défaut encore en brouillon : relisez-le avant d\'envoyer. ';
  });
  $('#rl-rib')?.addEventListener('change', (e) => { lire(); d.rib = e.target.checked; $('#rl-texte').value = d.texte = phraseRib(d.texte, d.rib); });
  $('#rl-factures').addEventListener('change', (e) => { lire(); d.factures = e.target.checked; $('#rl-texte').value = d.texte = phraseFactures(d.texte, d.factures); });
  $('#rl-test').onclick = () => { lire(); envoyerRelance(c, d, true); };
  $('#rl-ok').onclick = () => { lire(); envoyerRelance(c, d, false); };
}
async function envoyerRelance(c, d, test) {
  if (EMAIL_EN_COURS) return;
  const err = (t) => { const e = $('#rl-err'); if (e) e.textContent = t; };
  const dest = adresses(d.a);
  if (!test && !dest.length) return err('Indiquez au moins une adresse email.');
  const fausse = [...(test ? [] : dest), d.repondre].find((x) => !EMAIL_RE.test(x));
  if (fausse) return err(`Adresse non valide : ${fausse}`);
  if (!d.repondre.endsWith('@thebureau.paris')) return err('Les réponses doivent arriver à une adresse @thebureau.paris.');
  if (/\{[a-z_]+\}/.test(d.objet + d.texte)) return err('Le texte contient encore une variable entre accolades : complétez-la avant d\'envoyer.');
  const b = $(test ? '#rl-test' : '#rl-ok'), libelle = b.textContent;
  EMAIL_EN_COURS = true; b.disabled = true; b.textContent = 'Envoi…'; err('');
  let data = null, msg = null;
  try {
    const r = await sb.functions.invoke('relance', { body: {
      quoi: 'envoyer', test, group_uuid: c.group_uuid, client: c.client, modele: d.code,
      factures: c.factures.map((f) => ({ uuid: f.uuid, space: f.space, ref: f.ref, reste: f.reste })),
      destinataires: dest, repondre_a: d.repondre, copie_moi: d.copie, joindre_factures: d.factures, joindre_rib: Boolean(d.rib && S.rib),
      objet: d.objet.trim(), texte: d.texte, service: d.service, confirme_renvoi: d.renvoi,
    } });
    if (r.error) { const j = await r.error.context?.json?.().catch(() => null); msg = j?.error || r.error.message; data = j; } else data = r.data;
  } catch (e) { msg = e.message; } finally { EMAIL_EN_COURS = false; }
  if (data?.email) S.emails = [...(S.emails || []).filter((e) => e.id !== data.email.id), data.email];
  if (b.isConnected) { b.disabled = test ? false : !S.relancesManuelles; b.textContent = libelle; }
  if (!msg && data?.email?.statut === 'ok') {
    journal(test ? 'test de relance' : 'relance envoyée', { resultat: `${c.client} · ${libModele(d.code)} · ${test ? USER.email : dest.join(', ')}` });
    if (test) { err(''); toast(`Test envoyé à ${USER.email}`); return; }
    closeM(); toast(`Relance envoyée à ${dest.join(', ')}`);
    try { await calculerRelances(S.facturesOuvertes.filter((f) => f.state !== 'paid')); } catch (e) { console.warn('Relances non recalculées :', e.message); }
    renderBody();
    return;
  }
  err(`${test ? 'Test non envoyé' : 'Relance non envoyée'} : ${msg || 'réponse illisible'}`);
}

// ---- relance groupée (demande de Charles du 02/12/2026) : plusieurs clients cochés, relancés en une fois. Chaque client
// reçoit le texte du modèle choisi, sans retouche ; les envois partent un par un par la fonction « relance », avec les mêmes
// contrôles qu'un envoi seul (verrou d'ouverture, factures relues dans Archie, un envoi par client et par jour, 100 emails par 24 h).
const MAX_EMAILS_24H = 100; // garde-fou de la fonction d'envoi (offre Resend : 100 emails par jour, tous emails confondus)
const selRel = () => (S.selRel ||= new Set());
const relancables = () => (S.relances?.clients || []).filter((c) => c.group_uuid && !c.exclu && !c.parti);
/** Clients cochés par « tout cocher » : à relancer aujourd'hui, avec un contact, et dont l'impayé n'est pas couvert par un avoir. */
const aCocher = () => relancables().filter((c) => c.contacts?.length && c.couverture !== 'totale' && relanceProposee(c, S.relances.aujourdhui).aRelancer);
function barreSel() {
  const n = selRel().size;
  return `<span class="sub">${n ? `<b style="color:var(--ink)">${n} client${n > 1 ? 's' : ''} coché${n > 1 ? 's' : ''}</b>` : 'Cochez des clients pour les relancer en une fois'}</span>
    <button class="btn sm primary" onclick="A.relanceMasse()" ${n ? '' : 'disabled'}>Relancer la sélection</button>
    ${n ? '<button class="link" onclick="A.selAucun()">Tout décocher</button>' : ''}`;
}
function majSel() {
  const b = $('#rel-sel'); if (b) b.innerHTML = barreSel();
  const t = $('#rel-tout'); if (t) { const L = aCocher(); t.checked = L.length > 0 && L.every((c) => selRel().has(c.group_uuid)); }
}
const caseRel = (c) => (c.group_uuid && !c.exclu && !c.parti
  ? `<input type="checkbox" class="cb" ${selRel().has(c.group_uuid) ? 'checked' : ''} onchange="A.selRel('${c.group_uuid}',this.checked)" title="Cocher pour la relance groupée">` : '');

async function relanceMasse() {
  const R = S.relances; if (!R || EMAIL_EN_COURS || S.masse?.enCours) return;
  const C = relancables().filter((c) => selRel().has(c.group_uuid));
  if (!C.length) return;
  const m = $('#modal'); m.className = 'modal large masse'; m.dataset.cle = 'relance-masse';
  m.innerHTML = `<h3>Relance groupée</h3><p class="sub">Préparation…</p>`;
  $('#mbg').classList.add('show');
  let hist = [];
  try {
    if (!S.modeles) await chargerModeles();
    const { data, error } = await sb.from('relances').select('group_uuid,niveau,quand').in('group_uuid', C.map((c) => c.group_uuid)).eq('statut', 'envoye').order('quand').limit(5000);
    if (error) throw new Error(error.message);
    hist = data || [];
  } catch (e) {
    m.innerHTML = `<h3>Relance groupée</h3><div class="errmsg">${esc(e.message)}</div><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`;
    return;
  }
  const auj = R.aujourdhui;
  const L = C.map((c) => {
    const p = relanceProposee(c, auj);
    const H = hist.filter((h) => h.group_uuid === c.group_uuid);
    const motif = !c.contacts?.length ? 'aucun contact de facturation dans Archie'
      : H.some((h) => jourParis(h.quand) === auj) ? 'déjà relancé aujourd\'hui'
        : c.couverture === 'totale' ? 'un avoir couvre tout l\'impayé : à imputer dans Archie' : null;
    const attention = c.couverture === 'partielle' ? 'un avoir couvre une partie de l\'impayé' : !p.aRelancer ? `normalement pas avant le ${dfr(p.des)}` : null;
    return { c, code: p.code, propose: p.code, H: H.map((h) => ({ niveau: h.niveau, date: jourParis(h.quand) })), motif, attention, coche: !motif, etat: null, msg: '' };
  });
  S.masse = { L, opt: { factures: true, rib: Boolean(S.rib), copie: false, repondre: USER.email, service: RL.SERVICE_DEFAUT }, enCours: false, fini: false, confirmer: false };
  dessinMasse();
}

function dessinMasse() {
  const M = S.masse, m = $('#modal');
  if (!M || m.dataset.cle !== 'relance-masse' || !$('#mbg').classList.contains('show')) return;
  const o = M.opt, ferme = !S.relancesManuelles;
  const choisis = M.L.filter((x) => x.coche && !x.motif && x.etat !== 'ok');
  const brouillons = [...new Set(choisis.map((x) => x.code))].filter((k) => (S.modeles.find((mo) => mo.code === k) || {}).statut !== 'valide');
  const faits = M.L.filter((x) => x.etat === 'ok').length, rates = M.L.filter((x) => x.etat === 'erreur').length;
  const etat = (x) => x.etat === 'ok' ? '<span class="badge b-ok">Envoyée</span>'
    : x.etat === 'envoi' ? '<span class="spin"></span> <span class="sub">envoi…</span>'
      : x.etat === 'erreur' ? `<span class="badge b-partiel">Non envoyée</span><div class="sub" style="color:var(--red)">${esc(x.msg)}</div>`
        : x.motif ? `<span class="sub">Écarté : ${esc(x.motif)}</span>` : x.attention ? `<span class="sub" style="color:#92400E">${esc(x.attention)}</span>` : '';
  const codes = (c) => ['niveau1', 'niveau2', 'niveau3', c.particulier ? 'niveau4_particulier' : 'niveau4', 'ultime'];
  const bloque = M.enCours || M.fini;
  m.innerHTML = `<h3>Relance groupée · ${M.L.length} client${M.L.length > 1 ? 's' : ''}</h3>
    ${ferme ? `<div class="warn">L'envoi des relances aux clients n'est pas encore ouvert : seul « M'envoyer un test » est possible pour l'instant.</div>` : ''}
    ${brouillons.length ? `<div class="warn">Texte encore en brouillon : ${brouillons.map((k) => esc(libModele(k))).join(', ')}. Relisez-le dans « Textes des relances » avant d'envoyer.</div>` : ''}
    ${choisis.length > MAX_EMAILS_24H ? `<div class="warn">${choisis.length} relances cochées : au plus ${MAX_EMAILS_24H} emails partent sur 24 heures (tous emails confondus). Les suivantes seront refusées : relancez-les demain.</div>` : ''}
    <p class="sub">Chaque client reçoit le texte du modèle indiqué, sans retouche, avec ses factures. Juste avant chaque envoi, les factures sont relues dans Archie : une facture payée ou modifiée bloque l'envoi pour ce client. Pour adapter le texte d'un client, relancez-le seul.</p>
    <div class="masse-liste"><table><thead><tr><th style="width:28px"></th><th>Client</th><th>Modèle</th><th class="num">Reste dû</th><th style="width:210px">État</th></tr></thead><tbody>
    ${M.L.map((x, i) => `<tr class="${x.motif ? 'err' : ''}"><td>${x.motif || x.etat === 'ok' ? '' : `<input type="checkbox" class="cb" ${x.coche ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseCoche(${i},this.checked)">`}</td>
      <td><div class="strong">${esc(x.c.client)}</div><div class="sub">${x.c.factures.length} facture(s) · retard ${x.c.retard_max} j</div>${x.c.contacts?.length ? `<div class="sub" style="overflow-wrap:anywhere">✉ ${esc(x.c.contacts.join(', '))}</div>` : ''}</td>
      <td>${x.motif ? '' : `<select class="search" style="width:auto;max-width:300px;padding:4px 8px;font-size:12.5px" ${bloque || x.etat === 'ok' ? 'disabled' : ''} onchange="A.masseModele(${i},this.value)">${codes(x.c).map((k) => `<option value="${k}" ${k === x.code ? 'selected' : ''}>${esc(libModele(k))}${k === x.propose ? ' (proposé)' : ''}</option>`).join('')}</select>`}</td>
      <td class="num strong">${eur(x.c.total)}</td><td>${etat(x)}</td></tr>`).join('')}
    </tbody></table></div>
    <div class="emailform">
      <label for="rm-rep">Réponses à</label><input class="t" id="rm-rep" value="${esc(o.repondre)}" autocomplete="off" ${bloque ? 'disabled' : ''} oninput="A.masseOpt('repondre',this.value)">
      <label for="rm-service">Signature</label><input class="t" id="rm-service" list="rm-services" value="${esc(o.service)}" maxlength="60" ${bloque ? 'disabled' : ''} oninput="A.masseOpt('service',this.value)">
      <datalist id="rm-services">${RL.SERVICES.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
      <label class="check"><input type="checkbox" ${o.factures ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseOpt('factures',this.checked)"> Joindre les factures de chaque client (PDF Archie)</label>
      ${S.rib ? `<label class="check"><input type="checkbox" ${o.rib ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseOpt('rib',this.checked)"> Joindre le RIB Themis Banque (PDF)</label>` : '<p class="sub">Aucun RIB actif à joindre.</p>'}
      <label class="check"><input type="checkbox" ${o.copie ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseOpt('copie',this.checked)"> M'envoyer une copie de chaque relance (${esc(USER.email)})</label>
      <div class="errmsg" id="rm-err">${esc(M.erreur || '')}</div>
    </div>
    <div class="row">${M.fini ? `<span class="sub">${faits} relance${faits > 1 ? 's' : ''} envoyée${faits > 1 ? 's' : ''}${rates ? ` · ${rates} non envoyée${rates > 1 ? 's' : ''}` : ''}</span>` : ''}<span class="spacer"></span>
      <button class="btn" onclick="A.fermer()" ${M.enCours ? 'disabled' : ''}>${M.fini ? 'Fermer' : 'Annuler'}</button>
      ${M.fini ? '' : `<button class="btn" id="rm-test" ${M.enCours || !choisis.length ? 'disabled' : ''} onclick="A.envoyerMasse(true)" title="Le premier client coché, envoyé à vous seul">M'envoyer un test</button>
      <button class="btn ${M.confirmer ? 'danger' : 'primary'}" ${ferme || !choisis.length || M.enCours ? 'disabled' : ''} ${ferme ? 'title="Envoi aux clients pas encore ouvert"' : ''} onclick="A.envoyerMasse(false)">${M.enCours ? 'Envoi en cours…' : M.confirmer ? `Confirmer : envoyer ${choisis.length} relance${choisis.length > 1 ? 's' : ''} aux clients` : `Envoyer ${choisis.length} relance${choisis.length > 1 ? 's' : ''}`}</button>`}</div>`;
}

/** Objet et texte d'un client de la relance groupée : le modèle rendu tel quel, comme dans « Relancer » avant retouche. */
function texteMasse(x, o) {
  const mo = S.modeles.find((k) => k.code === x.code) || {};
  const trame = (S.modeles.find((k) => k.code === 'ultime') || {}).corps || '';
  const v = RL.variablesRelance(x.c, S.relances.aujourdhui, x.H, trame, o.rib && S.rib ? S.rib.mention : '');
  v.signature = ''; // la fonction d'envoi pose la signature (service + logo)
  let texte = RL.rendreModele(mo.corps || '', v).replace(/\s+$/, '');
  if (!o.factures) texte = phraseFactures(texte, false);
  return { objet: RL.rendreModele(mo.objet || '', v).trim(), texte, valide: mo.statut === 'valide' };
}

async function appelMasse(x, o, test) {
  const c = x.c, t = texteMasse(x, o);
  try {
    const r = await sb.functions.invoke('relance', { body: {
      quoi: 'envoyer', test, group_uuid: c.group_uuid, client: c.client, modele: x.code,
      factures: c.factures.map((f) => ({ uuid: f.uuid, space: f.space, ref: f.ref, reste: f.reste })),
      destinataires: test ? [] : c.contacts, repondre_a: o.repondre, copie_moi: o.copie, joindre_factures: o.factures, joindre_rib: Boolean(o.rib && S.rib),
      objet: t.objet, texte: t.texte, service: o.service, confirme_renvoi: false,
    } });
    if (r.error) {
      const j = await r.error.context?.json?.().catch(() => null);
      if (j?.email) S.emails = [...(S.emails || []).filter((e) => e.id !== j.email.id), j.email];
      return { ok: false, statut: r.error.context?.status || 0, msg: j?.error || r.error.message };
    }
    if (r.data?.email) S.emails = [...(S.emails || []).filter((e) => e.id !== r.data.email.id), r.data.email];
    return r.data?.email?.statut === 'ok' ? { ok: true } : { ok: false, statut: 0, msg: 'réponse illisible' };
  } catch (e) { return { ok: false, statut: 0, msg: e.message }; }
}

async function envoyerMasse(test) {
  const M = S.masse; if (!M || M.enCours || M.fini || EMAIL_EN_COURS) return;
  const o = M.opt;
  o.repondre = String(o.repondre || '').trim().toLowerCase(); o.service = String(o.service || '').trim() || RL.SERVICE_DEFAUT;
  M.erreur = '';
  const choisis = M.L.filter((x) => x.coche && !x.motif && x.etat !== 'ok');
  if (!choisis.length) { M.erreur = 'Aucun client coché.'; return dessinMasse(); }
  if (!EMAIL_RE.test(o.repondre) || !o.repondre.endsWith('@thebureau.paris')) { M.erreur = 'Les réponses doivent arriver à une adresse @thebureau.paris.'; return dessinMasse(); }
  const trou = choisis.find((x) => /\{[a-z_]+\}/.test(Object.values(texteMasse(x, o)).join(' ')));
  if (trou) { M.erreur = `Le texte de ${trou.c.client} contient encore une variable entre accolades : corrigez le modèle « ${libModele(trou.code)} ».`; return dessinMasse(); }
  if (test) {
    const x = choisis[0];
    M.enCours = true; EMAIL_EN_COURS = true; dessinMasse();
    const r = await appelMasse(x, o, true);
    M.enCours = false; EMAIL_EN_COURS = false;
    if (r.ok) { journal('test de relance groupée', { resultat: `${x.c.client} · ${libModele(x.code)} · ${USER.email}` }); toast(`Test envoyé à ${USER.email} (${x.c.client})`); }
    else M.erreur = `Test non envoyé : ${r.msg}`;
    return dessinMasse();
  }
  if (!S.relancesManuelles) { M.erreur = 'L\'envoi des relances aux clients n\'est pas encore ouvert.'; return dessinMasse(); }
  if (!M.confirmer) { M.confirmer = true; return dessinMasse(); } // deuxième clic pour confirmer
  M.confirmer = false; M.enCours = true; EMAIL_EN_COURS = true;
  for (const x of choisis) {
    x.etat = 'envoi'; dessinMasse();
    const r = await appelMasse(x, o, false);
    if (r.ok) { x.etat = 'ok'; selRel().delete(x.c.group_uuid); journal('relance envoyée', { resultat: `${x.c.client} · ${libModele(x.code)} · ${(x.c.contacts || []).join(', ')} (relance groupée)` }); continue; }
    x.etat = 'erreur'; x.msg = r.msg;
    if (r.statut === 429 || r.statut === 403) { // limite des 24 h atteinte ou envoi refermé : on s'arrête là
      for (const y of choisis) if (!y.etat) { y.etat = 'erreur'; y.msg = 'non envoyée : envoi arrêté (voir plus haut)'; }
      break;
    }
  }
  M.enCours = false; M.fini = true; EMAIL_EN_COURS = false;
  const n = M.L.filter((x) => x.etat === 'ok').length;
  if (n) toast(`${n} relance${n > 1 ? 's' : ''} envoyée${n > 1 ? 's' : ''}`);
  dessinMasse();
  if (n) { try { await calculerRelances(S.facturesOuvertes.filter((f) => f.state !== 'paid')); } catch (e) { console.warn('Relances non recalculées :', e.message); } }
  renderBody();
}

// ---- textes des relances (à valider avant tout envoi)
async function chargerModeles() {
  const { data, error } = await sb.from('modeles_relances').select('*').order('ordre');
  if (error) throw new Error(error.message);
  S.modeles = data;
  // nouveau RIB joint aux relances (parametres.relances_rib) : phrase {rib} et nom de la pièce jointe pour l'aperçu
  const { data: rib } = await sb.from('parametres').select('valeur').eq('cle', 'relances_rib').maybeSingle();
  S.rib = rib?.valeur?.actif ? rib.valeur : null;
  // envoi des relances aux clients : fermé tant que Charles ne l'a pas ouvert (seul le test vers soi-même est possible)
  const { data: ouvert } = await sb.from('parametres').select('valeur').eq('cle', 'relances_manuelles_actives').maybeSingle();
  S.relancesManuelles = ouvert?.valeur === true;
}
function exempleClient(code) {
  const C = (S.relances?.clients || []).filter((c) => !c.exclu && !c.parti);
  if (code === 'niveau4_particulier') return C.find((c) => c.particulier) || C[0];
  const choisi = C.find((c) => c.cle === S.apercuClient);
  return choisi || C.find((c) => c.factures.length > 1) || C[0];
}
function apercu(m) {
  const c = exempleClient(m.code);
  if (!c) return '<span class="sub">Aucun client en retard pour l\'aperçu.</span>';
  const trame = (S.modeles.find((x) => x.code === 'ultime') || {}).corps || '';
  const v = RL.variablesRelance(c, S.relances.creneau, [], trame, m.destinataire !== 'interne' && S.rib ? S.rib.mention : '');
  const objet = $(`#mo-${m.code}`)?.value ?? m.objet, corps = $(`#mc-${m.code}`)?.value ?? m.corps;
  return `<div class="sub">Aperçu avec ${esc(c.client)} (envoi le ${dfr(S.relances.creneau)})</div>
    <div style="border:1px solid var(--line);border-radius:8px;padding:10px 12px;margin-top:6px;background:#fff">
      <div class="strong" style="margin-bottom:8px">${esc(RL.rendreModele(objet, v))}</div>
      <div style="white-space:pre-wrap;font-size:13px">${esc(RL.rendreModele(corps, v))}</div>
      ${m.destinataire !== 'interne' && S.rib ? `<div class="sub" style="margin-top:8px">📎 Pièce jointe : ${esc(S.rib.nom)}</div>` : ''}</div>`;
}
function textesView() {
  if (!S.modeles) return `<div class="empty">Chargement des textes…</div>`;
  const nbValides = S.modeles.filter((m) => m.statut === 'valide').length;
  const clients = (S.relances?.clients || []).filter((c) => !c.exclu && !c.parti);
  const nbAuto = S.modeles.filter((m) => m.envoi_auto).length;
  let h = `<div class="info"><b>Textes des relances : ${nbValides}/${S.modeles.length} validés.</b> Aucun envoi n'est possible tant que tous ne sont pas validés.
    <br><b>Envoi automatique à l'échéance : ${nbAuto ? `${nbAuto}/${S.modeles.length} activé${nbAuto > 1 ? 's' : ''}` : 'tout est désactivé'}.</b> L'envoi automatique n'est pas encore en service : chaque interrupteur indique si ce texte partira seul, sans relecture, à l'échéance de son niveau quand il le sera. Seul un texte validé peut être activé.
    Variables : ${RL.VARIABLES.map((v) => `<code>{${v}}</code>`).join(' ')}.
    <button class="btn sm" style="margin-left:8px" onclick="A.vueRelances('calendrier')">Retour au calendrier</button></div>
    <div class="tools"><label class="sub">Aperçu avec le client <select class="search" style="width:320px" onchange="A.apercuClient(this.value)">${clients.slice(0, 200).map((c) => `<option value="${esc(c.cle)}" ${exempleClient('').cle === c.cle ? 'selected' : ''}>${esc(c.client)} · ${c.factures.length} facture(s)${c.particulier ? ' · particulier' : ''}</option>`).join('')}</select></label></div>`;
  for (const m of S.modeles) {
    const statut = m.statut === 'valide'
      ? `<span class="badge" style="background:var(--green-l);color:var(--green)">Validé par ${esc(m.valide_par_email)} le ${new Date(m.valide_le).toLocaleDateString('fr-FR')}</span>`
      : '<span class="badge b-confirmer">Brouillon à valider</span>';
    h += `<div class="section">${esc(m.titre)} <small>version ${m.version} · ${m.destinataire === 'client' ? 'envoyé au client' : m.destinataire === 'interne' ? 'envoyé à Oscar et Charles' : 'envoyé à la main par les opérationnels'}</small></div>
      <div style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:16px;align-items:start">
        <div>${statut}<div>${interAuto(m)}</div>
          <input id="mo-${m.code}" class="search" style="width:100%;margin:8px 0" value="${esc(m.objet)}" oninput="A.apercuMaj('${m.code}')">
          <textarea id="mc-${m.code}" rows="16" style="width:100%;border:1px solid var(--line);border-radius:8px;padding:8px;font-family:inherit;font-size:13px;line-height:1.45" oninput="A.apercuMaj('${m.code}')">${esc(m.corps)}</textarea>
          <div class="acts" style="justify-content:flex-start;flex-wrap:wrap;margin-top:6px"><button class="btn sm" onclick="A.enregistrerModele('${m.code}')">Enregistrer les modifications</button>
          <button class="btn sm primary" onclick="A.validerModele('${m.code}')" ${m.statut === 'valide' ? 'disabled' : ''}>Valider ce texte</button></div></div>
        <div id="ap-${m.code}">${apercu(m)}</div></div>`;
  }
  return h;
}
async function enregistrerModele(code) {
  const m = S.modeles.find((x) => x.code === code);
  const objet = $(`#mo-${code}`).value.trim(), corps = $(`#mc-${code}`).value.replace(/\s+$/, '');
  if (objet === m.objet && corps === m.corps) { toast('Aucune modification'); return; }
  // un texte modifié repasse en brouillon et perd l'envoi automatique (à revalider, puis à réactiver)
  const maj = { objet, corps, version: m.version + 1, statut: 'brouillon', modifie_par_email: USER.email, modifie_le: new Date().toISOString(), valide_par_email: null, valide_le: null,
    ...(m.envoi_auto ? { envoi_auto: false, envoi_auto_par_email: USER.email, envoi_auto_le: new Date().toISOString() } : {}) };
  const { error } = await sb.from('modeles_relances').update(maj).eq('code', code);
  if (error) { toast(`Enregistrement impossible : ${error.message}`); return; }
  await sb.from('modeles_relances_historique').insert({ code, version: maj.version, objet, corps, statut: 'brouillon' });
  journal('texte de relance modifié', { resultat: `${m.titre} · version ${maj.version}` });
  await chargerModeles(); renderBody(); toast('Texte enregistré (à revalider)');
}
/** Interrupteur « envoi automatique à l'échéance » d'un modèle (désactivé par défaut ; seul un texte validé peut être activé). */
function interAuto(m) {
  const qui = m.envoi_auto_par_email ? ` · ${m.envoi_auto ? 'activé' : 'désactivé'} par ${esc(nomDepuisEmail(m.envoi_auto_par_email))} le ${new Date(m.envoi_auto_le).toLocaleDateString('fr-FR')}` : '';
  const off = m.statut !== 'valide' && !m.envoi_auto;
  return `<label class="inter${off ? ' off' : ''}" title="${off ? 'Validez d\'abord ce texte pour pouvoir l\'activer' : 'Envoi automatique de ce texte à l\'échéance de son niveau'}">
    <input type="checkbox" ${m.envoi_auto ? 'checked' : ''} ${off ? 'disabled' : ''} onchange="A.envoiAuto('${m.code}',this.checked)"><span></span>
    Envoi automatique : <b>${m.envoi_auto ? 'activé' : 'désactivé'}</b><small class="sub">${off ? ' · texte à valider d\'abord' : qui}</small></label>`;
}
async function envoiAuto(code, on) {
  const m = S.modeles.find((x) => x.code === code); if (!m) return;
  renderBody(); // l'interrupteur ne bouge qu'une fois le changement enregistré
  const appliquer = async () => {
    const { error } = await sb.from('modeles_relances').update({ envoi_auto: on, envoi_auto_par_email: USER.email, envoi_auto_le: new Date().toISOString() }).eq('code', code);
    if (error) { toast(`Changement impossible : ${error.message}`); return; }
    journal(on ? 'envoi automatique activé' : 'envoi automatique désactivé', { resultat: m.titre });
    await chargerModeles(); renderBody(); toast(on ? 'Envoi automatique activé' : 'Envoi automatique désactivé');
  };
  if (!on) return appliquer();
  if (m.statut !== 'valide') { toast('Validez d\'abord ce texte'); return; }
  confirmBox('Activer l\'envoi automatique ?', `<p>${esc(m.titre)}, version ${m.version}.</p><p class="sub">Quand l'envoi automatique sera en service, ce texte partira seul, sans relecture, à l'échéance de ce niveau. Rien ne part tant que le verrou général des relances est fermé.</p>`, 'Activer', appliquer);
}
function validerModele(code) {
  const m = S.modeles.find((x) => x.code === code);
  if ($(`#mo-${code}`).value.trim() !== m.objet || $(`#mc-${code}`).value.replace(/\s+$/, '') !== m.corps) { toast('Enregistrez d\'abord vos modifications'); return; }
  confirmBox('Valider ce texte ?', `<p>${esc(m.titre)}, version ${m.version}.</p><p class="sub">Il pourra être utilisé pour les envois. Toute modification ultérieure le repassera en brouillon.</p>`, 'Valider', async () => {
    const { error } = await sb.from('modeles_relances').update({ statut: 'valide', valide_par_email: USER.email, valide_le: new Date().toISOString() }).eq('code', code);
    if (error) { toast(`Validation impossible : ${error.message}`); return; }
    await sb.from('modeles_relances_historique').insert({ code, version: m.version, objet: m.objet, corps: m.corps, statut: 'valide' });
    journal('texte de relance validé', { resultat: `${m.titre} · version ${m.version}` });
    await chargerModeles(); renderBody(); toast('Texte validé');
  });
}

function relancesView() {
  if (S.vueRelances === 'textes') return textesView();
  const R = S.relances;
  if (!R && S.archieEnCours) return `<div class="empty">Calendrier en cours de calcul : lecture d'Archie en arrière-plan…</div>`;
  if (!R) return `<div class="empty">Relances non calculées. <button class="btn sm" onclick="A.actualiserRelances()">Actualiser</button></div>`;
  // clients sans abonnement en cours dans Archie : plus relancés, retirés de la liste (demande de Charles, 30/11/2026)
  const partis = R.clients.filter((c) => c.parti);
  const actifs = R.clients.filter((c) => !c.exclu && !c.parti);
  const tot = (L) => L.reduce((s, c) => s + c.total, 0);
  const parRetard = [1, 2, 3, 4, 5].map((n) => { const F = actifs.flatMap((c) => c.factures).filter((f) => f.niveau_retard === n); return [n, F.length, F.reduce((s, f) => s + f.reste, 0)]; });
  const prochains = actifs.filter((c) => c.prochaine_date === R.creneau);
  // verrou de l'envoi manuel : lu une fois à l'affichage de l'onglet (sinon seulement à l'ouverture de « Relancer »)
  if (S.relancesManuelles === undefined && !S.verrouLu) {
    const etat = S; etat.verrouLu = true;
    sb.from('parametres').select('valeur').eq('cle', 'relances_manuelles_actives').maybeSingle()
      .then(({ data }) => { etat.relancesManuelles = data?.valeur === true; if (S === etat) renderBody(); }, () => { etat.verrouLu = false; });
  }
  const manuel = S.relancesManuelles === undefined ? '<b>Envoi manuel :</b> vérification…'
    : S.relancesManuelles ? '<b>Envoi manuel ouvert</b> : relancez un client avec « Relancer », ou plusieurs en les cochant.'
    : '<b>Envoi manuel fermé</b> : seul « M\'envoyer un test » fonctionne.';
  let h = `<div class="info">${manuel}
    <b>${R.actives ? 'Envoi automatique activé.' : 'Envoi automatique désactivé'}</b>${R.actives ? '' : ' : rien ne part tout seul.'}
    ${R.pasAvant ? `<b>Aucun envoi avant le ${dfr(R.pasAvant)}</b> (verrou demandé par Charles).` : ''}
    Dernier relevé déposé le ${R.dernierReleve ? dfr(R.dernierReleve) : '—'}${R.suspendues ? ' — <b>plus de 2 jours ouvrés : l\'envoi automatique serait suspendu</b>' : ''}.
    Calcul du ${R.calcule_le.toLocaleDateString('fr-FR')} à ${R.calcule_le.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}.
    <button class="btn sm" id="b-act-rel" style="margin-left:8px" onclick="A.actualiserRelances()" ${S.relancesEnCours || S.archieEnCours ? 'disabled' : ''}>${S.relancesEnCours ? esc(S.relancesProgression || "Lecture d'Archie…") : S.archieEnCours ? 'Mise à jour en cours…' : 'Actualiser'}</button>
    <button class="btn sm" onclick="A.vueRelances('textes')">Textes des relances</button></div>
    <div class="modal" style="width:auto;max-width:none;box-shadow:none;border:1px solid var(--line);padding:16px 20px"><div class="kv" style="grid-template-columns:260px 1fr;margin:0">
      <span>Clients à relancer</span><b>${actifs.length} · ${actifs.reduce((s, c) => s + c.factures.length, 0)} factures · ${eur(tot(actifs))}</b>
      <span>Clients exclus (« ne pas relancer »)</span><b>${R.clients.filter((c) => c.exclu && !c.parti).length}</b>
      ${partis.length ? `<span>Plus d'abonnement en cours (non relancés)</span><b>${partis.length} · ${eur(tot(partis))} dont ${partis.filter((c) => c.couverture === 'totale').length} entièrement couverts par un avoir
        <button class="link" onclick="A.voirPartis()">${S.voirPartis ? 'masquer' : 'voir la liste'}</button></b>` : ''}
      ${(() => { const A = actifs.filter((c) => c.avoirs?.length); return A.length ? `<span>Clients ayant un avoir disponible</span><b>${A.length} · ${eur(A.reduce((s, c) => s + c.total_avoirs, 0))} d'avoirs · ${A.filter((c) => c.couverture === 'totale').length} dont l'impayé est entièrement couvert</b>` : ''; })()}
      <span>Prochain créneau automatique</span><b>${dfr(R.creneau)} à 8 h · ${prochains.length} client(s)</b>
      ${parRetard.map(([n, k, m]) => `<span>Selon le retard : ${NIV(n)}</span><b>${k} facture(s) · ${eur(m)}</b>`).join('')}
      <span>Hors périmètre (échues avant le ${dfr(RL.DEBUT_PERIMETRE)})</span><b>${R.hors.factures} facture(s) · ${eur(R.hors.total)}</b>
      ${R.hors.sansEcheance ? `<span>Sans date d'échéance dans Archie (jamais relancées)</span><b>${R.hors.sansEcheance} facture(s) · ${eur(R.hors.totalSansEcheance)}</b>` : ''}
    </div></div>`;
  const q = Q.toLowerCase();
  const L = R.clients.filter((c) => (!c.parti || S.voirPartis) && (!Q || (c.client + ' ' + c.factures.map((f) => f.ref).join(' ')).toLowerCase().includes(q)));
  { const T = aCocher(); h += `<div class="tools" id="rel-sel">${barreSel()}</div>`;
  h += `<table><thead><tr><th style="width:28px"><input type="checkbox" class="cb" id="rel-tout" ${T.length && T.every((c) => selRel().has(c.group_uuid)) ? 'checked' : ''} ${T.length ? '' : 'disabled'} onchange="A.selTout(this.checked)" title="Cocher les clients à relancer aujourd'hui (avec un contact, impayé non couvert par un avoir)"></th><th>Client</th><th>Factures en retard</th><th class="num">Reste dû</th><th class="num">Retard max</th><th>Dernière relance</th><th>Relance proposée</th><th class="num">Action</th></tr></thead><tbody>`; }
  if (!L.length) h += `<tr><td colspan="8" class="empty">Aucune facture en retard.</td></tr>`;
  for (const c of L) {
    const facs = c.factures.slice(0, 6).map((f) => `<div><span class="ref">${esc(f.ref)}</span> · ${esc(f.site)} · éch. ${dfr(f.echeance)} · ${eur(f.reste)}</div>`).join('') + (c.factures.length > 6 ? `<div class="sub">+ ${c.factures.length - 6} autre(s)</div>` : '');
    h += `<tr class="${c.exclu || c.parti ? 'err' : ''}"><td>${caseRel(c)}</td><td><div class="strong">${esc(c.client)}</div>${c.particulier ? '<span class="badge b-part">Particulier : pas de frais de 40 €</span> ' : ''}${c.parti ? `<span class="badge b-refus">${esc(RL.MOTIF_PARTI)} : non relancé</span> ` : ''}${c.exclu ? `<span class="badge b-refus">Exclu${c.exclu.motif ? ' : ' + esc(c.exclu.motif) : ''}</span>` : ''}${avoirClient(c)}
        ${c.contacts?.length ? `<div class="sub" title="Contacts de facturation Archie : seuls destinataires des relances">✉ ${esc(c.contacts.join(', '))}</div>` : '<div class="sub">aucun contact de facturation dans Archie</div>'}</td>
      <td class="facs">${facs}</td><td class="num strong">${eur(c.total)}</td><td class="num">${c.retard_max} j</td>
      <td>${derniereRelance(c)}</td>
      <td>${c.parti ? '<span class="sub">aucune (plus d\'abonnement)</span>' : c.exclu ? '<span class="sub">aucune (exclu)</span>' : (() => { const p = relanceProposee(c, R.aujourdhui); return `<span class="badge b-niv">${esc(libModele(p.code))}</span><div class="sub">${p.aRelancer ? 'à relancer' : `pas avant le ${dfr(p.des)}`}</div>`; })()}</td>
      <td class="num" style="white-space:nowrap">${!c.group_uuid ? '' : `${!c.exclu && !c.parti ? `<button class="btn sm primary" onclick="A.relanceBox('${c.group_uuid}')">Relancer</button> ` : ''}<button class="btn sm" onclick="A.historiqueBox('${c.group_uuid}')">Historique</button> ${c.exclu ? `<button class="btn sm" onclick="A.reintegrer('${c.group_uuid}')">Réintégrer</button>` : `<button class="btn sm danger" onclick="A.exclureBox('${c.group_uuid}')">Exclure</button>`}`}</td></tr>`;
  }
  return h + `</tbody></table>`;
}
function exclureBox(g) {
  const c = S.relances.clients.find((x) => x.group_uuid === g);
  $('#modal').innerHTML = `<h3>Ne plus relancer ${esc(c.client)} ?</h3><p>Le client ne recevra aucune relance tant qu'il n'est pas réintégré.</p>
    <textarea id="motif" rows="2" placeholder="Motif : litige, accord de paiement…"></textarea>
    <div class="row"><button class="btn" onclick="A.fermer()">Annuler</button><button class="btn danger" id="mok">Exclure</button></div>`;
  $('#mok').onclick = async () => {
    const motif = $('#motif').value.trim(); closeM();
    const { error } = await sb.from('ne_pas_relancer').upsert({ group_uuid: g, client: c.client, motif, par: USER.id, par_email: USER.email, quand: new Date().toISOString() }, { onConflict: 'group_uuid' });
    if (error) { toast(`Exclusion impossible : ${error.message}`); return; }
    journal('exclusion relances', { resultat: `${c.client}${motif ? ' : ' + motif : ''}` });
    await calculerRelances(S.facturesOuvertes); render(); toast('Client exclu des relances');
  };
  $('#mbg').classList.add('show');
}
async function reintegrer(g) {
  const c = S.relances.clients.find((x) => x.group_uuid === g);
  const { error } = await sb.from('ne_pas_relancer').delete().eq('group_uuid', g);
  if (error) { toast(`Réintégration impossible : ${error.message}`); return; }
  journal('réintégration relances', { resultat: c?.client || g });
  await calculerRelances(S.facturesOuvertes); render(); toast('Client réintégré');
}

// ============================================================================ Excel (adresse protégée par jeton)
async function sha256hex(t) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(t));
  return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
}
async function excelBox(nouvelleAdresse) {
  const { data: jetons } = await sb.from('jetons_export').select('id,libelle,cree_par_email,cree_le,revoque_le,dernier_usage').order('cree_le', { ascending: false });
  const actifs = (jetons || []).filter((j) => !j.revoque_le);
  $('#modal').innerHTML = `<h3>Classeur Excel « Suivi The Bureau »</h3>
    <p>Excel lit les données en lecture seule grâce à une adresse personnelle. Elle donne accès aux données : ne la partagez pas.</p>
    <p class="sub">1. Excel : Données › À partir du Web, collez l'adresse, OK (accès « Anonyme » si demandé).<br>
    2. Dans le Navigateur, cochez « Sélectionner plusieurs éléments », puis les tableaux voulus, et Charger.<br>
    3. Enregistrez le classeur. Ensuite, Données › Actualiser tout met tout à jour.</p>
    ${nouvelleAdresse ? `<p><b>Nouvelle adresse (affichée une seule fois) :</b></p><code class="url" id="url-excel">${esc(nouvelleAdresse)}</code>` : ''}
    ${actifs.length ? `<div class="kv" style="grid-template-columns:1fr auto">${actifs.map((j) => `<span>${esc(j.libelle || 'Adresse')} · ${esc(j.cree_par_email)} · ${new Date(j.cree_le).toLocaleDateString('fr-FR')}${j.dernier_usage ? ' · utilisée le ' + new Date(j.dernier_usage).toLocaleDateString('fr-FR') : ''}</span><button class="link" onclick="A.revoquer('${j.id}')">Révoquer</button>`).join('')}</div>` : ''}
    <div class="row"><button class="btn" onclick="A.fermer()">Fermer</button>${nouvelleAdresse ? '<button class="btn" id="copier">Copier l\'adresse</button>' : ''}<button class="btn primary" id="mok">Créer une adresse</button></div>`;
  $('#mok').onclick = async () => {
    const octets = crypto.getRandomValues(new Uint8Array(32));
    const jeton = btoa(String.fromCharCode(...octets)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const { error } = await sb.from('jetons_export').insert({ empreinte: await sha256hex(jeton), libelle: `Excel de ${NOM || USER.email}`, cree_par: USER.id });
    if (error) { toast(`Création impossible : ${error.message}`); return; }
    journal('adresse Excel créée', { resultat: `par ${USER.email}` });
    excelBox(`${C.SUPABASE_URL}/functions/v1/export?jeton=${jeton}`);
  };
  $('#copier')?.addEventListener('click', async () => { try { await navigator.clipboard.writeText($('#url-excel').textContent); toast('Adresse copiée'); } catch { toast('Copie impossible : sélectionnez l\'adresse à la main'); } });
  $('#mbg').classList.add('show');
}
async function revoquer(id) {
  const { error } = await sb.from('jetons_export').update({ revoque_le: new Date().toISOString() }).eq('id', id);
  if (error) { toast(`Révocation impossible : ${error.message}`); return; }
  journal('adresse Excel révoquée', { resultat: id });
  toast('Adresse révoquée'); excelBox();
}

/** Lit toutes les lignes d'une requête (l'API limite à 1000 lignes par appel). */
async function toutLire(fabrique) {
  const out = [];
  for (let de = 0; ; de += 1000) {
    const { data, error } = await fabrique().range(de, de + 999);
    if (error) throw new Error(error.message);
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

// ============================================================================ connexion
function vueConfig() { montrerEcran(); vue(`<div class="center"><h2>Configuration en attente</h2><p>L'outil n'est pas encore relié à sa base.</p></div>`); }

function vueConnexion(msg) {
  USER = null; S = null; montrerEcran(); boutons(); $('#dock').classList.remove('show');
  vue(`<div class="center"><h2>Connexion</h2><p>Saisissez votre adresse @${esc(C.DOMAINE)} : un lien de connexion vous sera envoyé.</p>
    <form class="form" id="f-login">
      <input id="email" type="email" autocomplete="email" placeholder="prenom@${esc(C.DOMAINE)}" required>
      <button class="btn primary" id="b-login">Recevoir le lien de connexion</button>
      <div class="err" id="err">${esc(msg || '')}</div>
    </form></div>`);
  $('#f-login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('#email').value.trim().toLowerCase();
    if (!estMembre(email)) { $('#err').textContent = `Adresse @${C.DOMAINE} uniquement.`; return; }
    $('#b-login').disabled = true; $('#err').textContent = '';
    const { error } = await sb.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) { $('#b-login').disabled = false; $('#err').textContent = error.message; return; }
    vue(`<div class="center"><h2>Lien envoyé</h2><p>Ouvrez l'email reçu à <b>${esc(email)}</b> et cliquez sur le lien pour vous connecter.</p>
      <p><button class="btn" onclick="A.connexion()">Utiliser une autre adresse</button></p></div>`);
  });
}

async function afficher(session) {
  const user = session && session.user;
  if ((user ? user.id : null) === courant) return;
  courant = user ? user.id : null;
  if (!user) return vueConnexion();
  if (!estMembre(user.email)) { await sb.auth.signOut(); return vueConnexion(`Adresse @${C.DOMAINE} uniquement.`); }
  // Seules les personnes à qui Charles a ouvert un accès (liste d'autorisation en base) utilisent l'outil.
  // La base et les fonctions refusent de toute façon tout le reste : ici on évite seulement d'afficher un écran vide.
  const { data: acces, error: erreurAcces } = await sb.rpc('mon_acces');
  if (erreurAcces) { montrerEcran(); vue(`<div class="center"><h2>Connexion impossible pour le moment</h2><p>${esc(erreurAcces.message)}</p><p style="margin-top:22px"><button class="btn primary" onclick="location.reload()">Réessayer</button></p></div>`); return; }
  if (acces !== 'complet') {
    await sb.auth.signOut(); courant = null;
    return vueConnexion("Cette adresse n'est pas autorisée à utiliser l'outil. Demandez à Charles de vous ouvrir un accès.");
  }
  montrerEcran();
  USER = user;
  NOM = nomDepuisEmail(user.email);
  // nom affiché dans Archie (« validé par ») : toujours celui de l'adresse email
  sb.from('profils').upsert({ id: user.id, email: user.email, nom: NOM }, { onConflict: 'id' }).then(({ error }) => { if (error) console.warn('Profil :', error.message); });
  await chargerReleve();
}
/** Prénom (et nom) tirés de l'adresse : jean-pierre.dupont@… → « Jean-Pierre Dupont », charles@… → « Charles ». */
function nomDepuisEmail(email) {
  return String(email || '').split('@')[0].split(/[._]+/).filter(Boolean)
    .map((m) => m.split('-').map((x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase()).join('-')).join(' ').slice(0, 40);
}
/** L'en-tête de l'écran de pointage n'apparaît qu'une fois l'accès complet confirmé (ou pour la connexion). */
function montrerEcran() { $('header').hidden = false; document.title = 'Pointage & Relances — The Bureau'; }

// ============================================================================ relevé et analyse
let chargementEnCours = false;
async function chargerReleve(alerte = null) {
  if (chargementEnCours) return; // double clic sur « Réessayer »
  chargementEnCours = true;
  SEL = new Set(); OVR = {}; PICK = new Set();
  S = { status: 'loading', progress: 'Chargement du relevé…', lines: [], orphelins: [], invoices: [], actions: {}, avertissements: [], sending: false, releve: null, alerte };
  const etat = S;
  render();
  try {
    let ops = null;
    for (let essai = 0; essai < 3 && !ops; essai++) {
      // toujours le relevé le plus récent (hors dépôt en échec) ; s'il a été clôturé, il n'y a rien à traiter
      const { data: rel, error } = await sb.from('releves').select('*').neq('statut', 'erreur').order('depose_le', { ascending: false }).limit(1);
      if (error) throw new Error(error.message);
      if (!rel.length || rel[0].statut === 'clos') { S.status = 'empty'; return render(); }
      const lues = await toutLire(() => sb.from('operations').select('*').eq('releve_id', rel[0].id).order('ordre'));
      if (rel[0].nb_encaissements != null && lues.length !== rel[0].nb_encaissements) {
        // dépôt interrompu en cours de route : on l'écarte (jamais analysé comme s'il était complet) et on revient au précédent
        const { error: e2 } = await sb.from('releves').update({ statut: 'erreur' }).eq('id', rel[0].id);
        if (e2) throw new Error(`Le relevé « ${rel[0].fichier} » est incomplet (${lues.length} lignes sur ${rel[0].nb_encaissements}) : déposez-le à nouveau.`);
        S.alerte = `Le dépôt de « ${rel[0].fichier} » était incomplet (${lues.length} lignes enregistrées sur ${rel[0].nb_encaissements}) : il a été écarté. Déposez à nouveau ce fichier.`;
        continue;
      }
      S.releve = rel[0]; ops = lues;
    }
    if (!ops) throw new Error('Aucun relevé complet trouvé : déposez à nouveau le fichier.');
    if (S !== etat) return;
    chargerEmails(); // journal des emails : affiché sous les lignes « À vérifier » dès qu'il est lu
    S.bank = ops.map((o) => ({
      id: o.op_id, banque: o.banque, ligne: o.ligne, date: o.date_valeur, libelle: o.libelle || '', info: o.info || '',
      texte: ((o.libelle || '') + ' ' + (o.info || '')).trim(), credit: Number(o.credit), debit: Number(o.debit),
    }));
    // Analyse déjà enregistrée : affichage immédiat, puis relecture d'Archie en arrière-plan.
    if (S.releve.analyse_le && ops.length && ops.every((o) => o.categorie)) {
      await afficherAnalyseEnregistree(ops);
      chargementEnCours = false;
      analyser({ arrierePlan: true });
    } else { chargementEnCours = false; await analyser(); }
  } catch (e) {
    if (S === etat) { S.status = 'error'; S.message = e.message; render(); }
  } finally { chargementEnCours = false; }
}

/** Reconstruit l'écran à partir du dernier classement enregistré (sans lire Archie). */
async function afficherAnalyseEnregistree(ops) {
  const rid = S.releve.id;
  const [decs, orph, pts] = await Promise.all([
    toutLire(() => sb.from('decisions').select('op_id,refus,motif,annulation_demandee').order('op_id')),
    toutLire(() => sb.from('orphelins').select('*').eq('releve_id', rid).order('orphelin_id')),
    toutLire(() => sb.from('pointages').select('id,op_id,facture_ref,montant,resultat,quand,message').eq('releve_id', rid).in('resultat', ['ok', 'envoi']).order('id')),
  ]);
  const decisions = Object.fromEntries(decs.map((d) => [d.op_id, d]));
  S.lines = ops.map((o) => {
    const l = {
      id: o.op_id, banque: o.banque, ligne: o.ligne, date: o.date_valeur, libelle: o.libelle || '', info: o.info || '',
      texte: ((o.libelle || '') + ' ' + (o.info || '')).trim(), credit: Number(o.credit), debit: Number(o.debit),
      tab: o.categorie, props: o.propositions || [], detail: o.detail || '',
    };
    if (o.regle) l.regle = o.regle;
    if (o.probleme) l.probleme = o.probleme;
    if (o.ecart != null) l.ecart = Number(o.ecart);
    if (o.motif) l.motif = o.motif;
    if (o.origine) l.origine = o.origine;
    // les refus et remises à traiter décidés depuis l'enregistrement priment
    const d = decisions[l.id], avant = l.probleme ? 'verif' : 'pret';
    if (l.tab === 'cote' && (l.motif || '').startsWith('Refusé')) {
      if (d?.refus) { l.refuse = true; l.tab_origine = avant; } else { l.tab = avant; delete l.motif; }
    } else if (d?.refus && (l.tab === 'pret' || l.tab === 'verif')) {
      l.tab_origine = l.tab; l.tab = 'cote'; l.refuse = true; l.motif = 'Refusé' + (d.motif ? ` : ${d.motif}` : '');
    }
    if (d?.annulation_demandee && l.tab === 'deja') l.annulation = true;
    return l;
  });
  S.orphelins = orph.map((o) => ({
    id: o.orphelin_id, date: o.date_paiement, montant: Number(o.montant), facture: o.facture, client: o.client, site: o.site,
    saisi: o.saisi_le, detail: o.detail, vu: Boolean(decisions[o.orphelin_id]?.refus),
  })).sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  // lignes pointées par l'outil depuis : affichées « Pointé » comme dans la session d'origine ;
  // un envoi resté « en cours » (page rafraîchie pendant un pointage) : en cours s'il est récent, sinon interrompu et à relancer
  // (le serveur vérifie alors dans Archie s'il avait abouti avant de refaire quoi que ce soit)
  S.actions = {};
  const faits = new Map(); // paiements déjà enregistrés par virement (utile si un envoi à plusieurs factures est resté incomplet)
  for (const p of pts) {
    if (p.resultat !== 'ok') continue;
    if (!faits.has(p.op_id)) faits.set(p.op_id, []);
    faits.get(p.op_id).push({ ref: p.facture_ref, montant: Number(p.montant), quand: p.quand });
  }
  for (const [op, paiements] of faits) S.actions[op] = { resultat: 'ok', paiements, quand: paiements.map((x) => x.quand).sort().pop() };
  for (const p of pts) {
    if (p.resultat !== 'envoi') continue;
    const inconnu = String(p.message || '').startsWith('Résultat inconnu');
    S.actions[p.op_id] = !inconnu && Date.now() - Date.parse(p.quand) < 3 * 60 * 1000
      ? { resultat: 'envoi', paiements: faits.get(p.op_id) || [] }
      : { resultat: 'erreur', paiements: faits.get(p.op_id) || [], message: inconnu ? p.message : "Envoi interrompu (page fermée ou rafraîchie). Réessayez : l'outil vérifie d'abord dans Archie qu'il n'a pas déjà abouti." };
  }
  try { await chargerAvances(); } catch (e) { S.avances = []; }
  S.avertissements = [...(S.releve.avertissements || [])];
  S.invoices = []; S.relances = null;
  // dernier calendrier des relances : affiché tout de suite, recalculé à la fin de la relecture d'Archie
  try {
    const [ctx, enr] = await Promise.all([D.contexte(sb), D.lireEnregistre(sb)]);
    if (enr.factures.length) { S.relances = D.calculer(enr.factures, ctx, enr.calcule_le, enr.avoirs, enr.partis); S.facturesOuvertes = enr.factures; S.avoirs = enr.avoirs; S.partis = enr.partis; }
  } catch (e) { console.warn('Relances enregistrées illisibles :', e.message); }
  S.analyse_le = new Date(S.releve.analyse_le);
  S.enregistree = true;
  S.status = 'ready';
  render(); remplirFactures();
}

/**
 * Redessine l'écran sans effacer ce que l'utilisateur est en train de saisir (texte de relance, facture choisie, montant) :
 * si un champ de la zone de travail a le curseur, on attend qu'il le quitte.
 */
function renduSansCouperLaSaisie() {
  const champ = document.activeElement;
  const enSaisie = champ && ['TEXTAREA', 'INPUT', 'SELECT'].includes(champ.tagName) && champ.type !== 'checkbox' && champ.id !== 'q' && $('#body')?.contains(champ);
  if (!enSaisie) return render();
  const etat = S;
  boutons();
  const b = $('.file .maj'); if (b) b.outerHTML = '<span class="maj">Archie relu : l\'écran se mettra à jour dès la fin de votre saisie</span>';
  champ.addEventListener('blur', () => setTimeout(() => { if (S === etat) render(); }, 150), { once: true });
}

/** Indicateur de relecture d'Archie (sans redessiner l'écran). */
function majEtatArchie() {
  const e = $('#etat-archie');
  if (e) e.textContent = S.progress || '';
}

async function analyser({ arrierePlan = false } = {}) {
  const etat = S; // un rechargement ou un dépôt remplace S : le résultat de cette lecture est alors abandonné
  const perime = () => S !== etat;
  if (arrierePlan) {
    S.archieEnCours = true; S.archieErreur = null; S.progress = "Lecture d'Archie…"; render();
  } else {
    S.status = 'loading'; S.progress = "Lecture d'Archie…"; S.actions = {}; SEL = new Set(); OVR = {}; PICK = new Set();
    render();
  }
  const echec = (message) => {
    if (perime()) return;
    if (arrierePlan) { S.archieEnCours = false; S.archieErreur = message; render(); }
    else { S.status = 'error'; S.message = message; render(); }
  };
  const credits = S.bank.filter((l) => l.credit > 0);
  if (!credits.length) return echec('Aucun encaissement dans ce relevé.');
  const dmin = credits.map((l) => l.date).sort()[0];
  const recul = (n) => new Date(Date.parse(dmin + 'T00:00:00Z') - n * 86400000).toISOString().slice(0, 10);
  let nLots = 0, finis = 0;
  // nombre de lots et durée par lot de la lecture précédente, pour estimer le temps restant
  const debutLecture = Date.now(), attendus = D.memoire.lire('lots_archie', 30), parLot = D.memoire.lire('sec_par_lot', 1);
  const maj = () => {
    if (perime()) return;
    S.progress = `Lecture d'Archie : ${finis}/${SPACES.length} bâtiments · ${D.estimation(debutLecture, Math.min(nLots, attendus - 0.5), attendus, parLot)}`;
    if (S.status === 'loading') render(); else majEtatArchie();
  };
  maj();
  const tic = setInterval(maj, 1000); // le compte à rebours avance chaque seconde
  const lots = await Promise.all(SPACES.map(async (space) => {
    const r = await lireBatiment(space, recul(120), recul(20), () => { nLots++; maj(); });
    finis++; maj();
    return r;
  })).catch((e) => { echec(e.message); return null; }).finally(() => clearInterval(tic));
  if (!lots || perime()) return;
  D.memoire.ecrire('lots_archie', nLots);
  D.memoire.ecrire('sec_par_lot', ((Date.now() - debutLecture) / 1000 / Math.max(1, nLots)).toFixed(2));

  S.progress = 'Rapprochement…';
  if (arrierePlan) majEtatArchie(); else render();
  await new Promise((r) => setTimeout(r, 30));
  if (perime()) return;
  const inv = lots.flatMap((l) => l.inv), pay = lots.flatMap((l) => l.pay);
  const avert = [...(S.releve.avertissements || [])];
  for (const l of lots) if (!l.compte_virement) avert.push(`${l.site} : compte « Virement bancaire » introuvable dans Archie, les pointages y échoueront.`);
  for (const l of lots) if (!l.compte_trop_percu) avert.push(`${l.site} : compte « Trop-Perçu » introuvable dans Archie, les avances ne pourront pas y être imputées.`);
  let R, decisions;
  try {
    try { await chargerAvances(); } catch (e) { S.avances = []; avert.push(`Avances non chargées : ${e.message}`); }
    if (perime()) return;
    const sansAvoirs = lots.filter((l) => !l.avoirs).map((l) => l.site);
    if (sansAvoirs.length) avert.push(`Avoirs non lus dans Archie (${sansAvoirs.join(', ')}) : les avoirs disponibles indiqués dans les relances peuvent être incomplets.`);
    const avoirs = lots.flatMap((l) => l.avoirs || (S.avoirs || []).filter((a) => a.space === l.space));
    const ouvertes = inv.filter((i) => ['open', 'partially_paid', 'processing_payment'].includes(i.state));
    // abonnements lus dans les 4 bâtiments : sinon on garde les clients partis connus du dernier calcul
    const sansAbos = lots.filter((l) => !l.abonnements).map((l) => l.site);
    if (sansAbos.length) avert.push(`Abonnements non lus dans Archie (${sansAbos.join(', ')}) : les clients sans abonnement en cours ne sont peut-être pas tous retirés des relances.`);
    const partis = sansAbos.length ? S.partis || null : D.clientsPartis(ouvertes, lots.flatMap((l) => l.abonnements));
    try { await calculerRelances(ouvertes, avoirs, partis); } catch (e) { avert.push(`Relances non calculées : ${e.message}`); }
    if (perime()) return;
    const decs = await toutLire(() => sb.from('decisions').select('op_id,refus,motif,annulation_demandee').order('op_id'));
    if (perime()) return;
    decisions = Object.fromEntries(decs.map((d) => [d.op_id, d]));
    const t0 = performance.now();
    // virements déjà associés à la main (outil ou Archie) : le moteur reconnaît le même payeur le mois suivant
    const historique = await chargerHistorique().catch((e) => { avert.push(`Historique des pointages non lu : aucun libellé appris cette fois (${e.message}).`); return []; });
    if (perime()) return;
    R = E.run(S.bank, inv, pay, decisions, historique);
    console.info(`Moteur : ${Math.round(performance.now() - t0)} ms, ${inv.length} factures, ${pay.length} paiements`);
  } catch (e) { return echec(e.message); }

  // annulations demandées : effectives si la ligne n'est plus « déjà pointée »
  for (const l of R.lines) {
    const d = decisions[l.id];
    if (d?.annulation_demandee) {
      if (l.tab !== 'deja') sb.from('decisions').update({ annulation_demandee: false }).eq('op_id', l.id).then(() => {});
      else l.annulation = true;
    }
  }
  // Virement pointé par l'outil pour moins que son montant (envoi resté incomplet) : le moteur le classe « déjà pointé »,
  // on signale ce qui n'est affecté à aucune facture (hors petit écart et hors trop-perçu déjà enregistré comme avance).
  let avecAvance = new Set();
  try { const { data } = await sb.from('avances').select('op_id'); avecAvance = new Set((data || []).map((a) => a.op_id)); } catch { /* signalé sans cette exclusion */ }
  if (perime()) return;
  const partiels = [];
  for (const l of R.lines) {
    if (l.tab !== 'deja' || l.origine !== "Pointé par l'outil" || !Array.isArray(l.paiements_archie) || avecAvance.has(l.id)) continue;
    const reste = Math.round((l.credit - l.paiements_archie.reduce((s, p) => s + Number(p.montant || 0), 0)) * 100) / 100;
    if (reste >= SEUIL_ECART) { l.partiel = reste; l.detail = `${l.detail || ''} — ATTENTION : ${eur(reste)} de ce virement ne sont affectés à aucune facture`; partiels.push(l); }
  }
  if (partiels.length) avert.push(`${partiels.length} virement(s) pointé(s) seulement en partie : ${eur(partiels.reduce((s, l) => s + l.partiel, 0))} ne sont affectés à aucune facture. Ils sont en tête de l'onglet « Déjà pointé » ; le complément est à saisir dans Archie.`);
  // Ligne affichée « Pointé » mais que cette lecture d'Archie ne retrouve pas comme pointée : le paiement a été annulé dans Archie
  // (procédure « Annuler ce pointage »). Elle redevient une ligne à traiter. On ne touche pas aux pointages plus récents que la lecture.
  for (const l of R.lines) {
    const a = S.actions[l.id];
    if (a?.resultat === 'ok' && l.tab !== 'deja' && a.quand && Date.parse(a.quand) < debutLecture - 60000) delete S.actions[l.id];
  }
  S.lines = R.lines; S.orphelins = R.orphelins; S.avertissements = avert;
  S.invoices = R.invoices.filter((i) => i.reste > 0.005 && ['open', 'partially_paid'].includes(i.state))
    .map((i) => ({ uuid: i.uuid, space: i.space, ref: i.ref, client: i.client, site: i.site, reste: i.reste, date: i.date, group_uuid: i.group_uuid }))
    .sort((a, b) => (a.ref || '').localeCompare(b.ref || ''));
  // toutes les factures lues (y compris réglées), avec leurs adresses de facturation : pour préparer les emails aux clients
  S.toutesFactures = new Map(R.invoices.filter((i) => i.ref).map((i) => [i.ref, { uuid: i.uuid, space: i.space, ref: i.ref, client: i.client, group_uuid: i.group_uuid, reste: i.reste, contacts: i.contacts || [] }]));
  if (arrierePlan) {
    // les pointages faits pendant la relecture restent affichés ; la sélection ne garde que les lignes encore à pointer
    const pret = new Set(inTab('pret').filter((l) => !isOk(l)).map((l) => l.id));
    const verif = new Set(inTab('verif').map((l) => l.id));
    SEL = new Set([...SEL].filter((id) => pret.has(id)));
    for (const id of Object.keys(OVR)) if (!verif.has(id)) delete OVR[id];
    PICK = new Set([...PICK].filter((id) => verif.has(id)));
    // envoi resté « en cours » d'une session précédente et toujours pas visible dans Archie : à relancer
    if (!S.sending) for (const [id, a] of Object.entries(S.actions)) if (a.resultat === 'envoi') S.actions[id] = { resultat: 'erreur', message: "Envoi interrompu. Cochez la ligne pour réessayer : l'outil vérifie d'abord dans Archie qu'il n'a pas déjà abouti." };
    S.archieEnCours = false; S.archieErreur = null;
  }
  S.analyse_le = new Date();
  S.enregistree = false;
  S.status = 'ready';
  renduSansCouperLaSaisie(); remplirFactures();
  enregistrerAnalyse().catch((e) => { if (!perime()) { S.avertissements.push(`Analyse non enregistrée : ${e.message}`); render(); } });
  journal('analyse', { resultat: `${R.lines.length} encaissements analysés${arrierePlan ? ' (relecture en arrière-plan)' : ''}` });
}

/**
 * Historique des virements associés à la main, pour l'apprentissage du moteur (demande de Charles, 30/11/2026) :
 * pointages faits avec l'outil (facture choisie) et paiements saisis directement dans Archie (factures lues dans le détail),
 * sur les 13 derniers mois. Le moteur ne garde que ceux qu'il n'aurait pas trouvés seul.
 */
async function chargerHistorique() {
  const depuis = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  const [pts, ops] = await Promise.all([
    toutLire(() => sb.from('pointages').select('op_id,facture_ref,client,quand,par_email').eq('resultat', 'ok').gte('quand', depuis).order('id')),
    toutLire(() => sb.from('operations').select('op_id,libelle,info,categorie,origine,detail,date_valeur').gte('date_valeur', depuis).order('op_id')),
  ]);
  const texte = new Map();
  for (const o of ops) if (!texte.has(o.op_id)) texte.set(o.op_id, ((o.libelle || '') + ' ' + (o.info || '')).trim());
  const out = new Map();
  for (const p of pts) {
    if (!p.facture_ref || !texte.has(p.op_id)) continue;
    const h = out.get(p.op_id) || { texte: texte.get(p.op_id), refs: [], client: p.client || '', date: (p.quand || '').slice(0, 10), par: p.par_email || '' };
    h.refs.push(p.facture_ref); out.set(p.op_id, h);
  }
  for (const o of ops) {
    if (out.has(o.op_id) || o.categorie !== 'deja' || o.origine !== 'Saisi dans Archie' || !o.detail) continue;
    out.set(o.op_id, { texte: texte.get(o.op_id), refs: [o.detail], client: '', date: o.date_valeur, par: 'Archie' });
  }
  return [...out.values()];
}
/** Badge « Appris » : virement reconnu grâce à une association faite à la main auparavant. */
const badgeAppris = (l) => (/^Libellé appris/.test(l.regle || l.detail || '')
  ? `<span class="badge b-appris" title="Reconnu d'après un virement au libellé semblable, associé à la main auparavant">Appris</span> ` : '');

/** Mémorise le classement (rapport, Excel, réouverture) : opérations + paiements Archie sans virement, en une seule transaction. */
async function enregistrerAnalyse() {
  const etat = S;
  const operations = etat.lines.map((l) => ({
    op_id: l.id, categorie: l.tab, regle: l.regle || null, probleme: l.probleme || null, ecart: l.ecart ?? null,
    detail: l.detail || null, motif: l.motif || null, origine: l.origine || null, propositions: l.props || [],
  }));
  const orphelins = etat.orphelins.map((o) => ({
    orphelin_id: o.id, date_paiement: o.date || null, montant: o.montant, facture: o.facture, client: o.client, site: o.site,
    saisi_le: o.saisi || null, detail: o.detail,
  }));
  etat.enregistrement = true;
  try {
    const { error } = await sb.rpc('enregistrer_analyse', { releve: etat.releve.id, operations, orphelins });
    if (error) throw new Error(error.message);
  } finally { etat.enregistrement = false; }
}

// ============================================================================ dépôt d'un relevé
async function deposer(fichier) {
  if (!fichier) return;
  try {
    const { lignes, avertissements } = await lireReleve(XLSX, await fichier.arrayBuffer());
    const credits = lignes.filter((l) => l.credit > 0);
    if (!credits.length) { toast(`Aucun encaissement trouvé dans « ${fichier.name} ». Vérifiez qu'il s'agit bien de l'export bancaire habituel.`); return; }
    const dates = credits.map((l) => l.date).sort();
    const total = credits.reduce((a, l) => a + l.credit, 0);
    const comptes = [...new Set(lignes.map((l) => l.banque))];
    // comparaison avec le relevé en cours : mêmes opérations = mêmes identifiants (refus, « vu » et pointages conservés)
    const enCours = S?.releve ? S : null;
    const connus = new Set((enCours?.bank || []).map((l) => l.id));
    const dejaConnues = credits.filter((l) => connus.has(l.id)).length, nouvelles = credits.length - dejaConnues;
    const fin = dates[dates.length - 1];
    // lignes encore à traiter (prêtes ou à vérifier, non pointées) du relevé en cours qui ne sont PAS dans le nouveau fichier :
    // elles disparaîtraient de l'écran (le nouveau relevé remplace l'ancien) — à pointer avant, ou dans Archie
    const nouveauxIds = new Set(credits.map((l) => l.id));
    const perdues = (enCours?.lines || []).filter((l) => ['pret', 'verif'].includes(l.tab) && !isOk(l) && !nouveauxIds.has(l.id));
    let alerte = '';
    if (enCours && dejaConnues === credits.length && credits.length === connus.size) {
      alerte = `<div class="warn">Ce fichier contient exactement les mêmes encaissements que le relevé en cours (« ${esc(enCours.releve.fichier)} »). Le déposer ne change rien : pour relire Archie, utilisez plutôt « Actualiser ».</div>`;
    } else if (enCours?.releve.date_max && fin < enCours.releve.date_max) {
      alerte = `<div class="warn">Ce fichier s'arrête le <b>${dfr(fin)}</b>, avant le relevé en cours (« ${esc(enCours.releve.fichier)} », jusqu'au ${dfr(enCours.releve.date_max)}). Il deviendrait pourtant le relevé à traiter : les encaissements reçus après le ${dfr(fin)} n'apparaîtraient plus tant qu'un relevé plus récent n'est pas déposé.</div>`;
    }
    confirmBox('Déposer ce relevé ?',
      `<div class="kv"><span>Fichier</span><b>${esc(fichier.name)}</b><span>Comptes</span><b>${esc(comptes.join(', '))}</b><span>Encaissements</span><b>${credits.length}</b><span>Total</span><b>${eur(total)}</b><span>Période</span><b>du ${dfr(dates[0])} au ${dfr(fin)}</b>
       ${enCours ? `<span>Déjà dans le relevé en cours</span><b>${dejaConnues} (reconnues : refus, « vu » et pointages conservés)</b><span>Nouvelles</span><b>${nouvelles}</b>` : ''}</div>
       ${alerte}
       ${perdues.length ? `<div class="warn"><b>${perdues.length} encaissement(s) encore à traiter</b> dans le relevé en cours (${eur(perdues.reduce((s, l) => s + l.credit, 0))}, du ${dfr(perdues.map((l) => l.date).sort()[0])} au ${dfr(perdues.map((l) => l.date).sort().pop())}) ne figurent pas dans ce fichier : ils ne seront plus affichés après le dépôt. Pointez-les avant, ou déposez un export qui couvre aussi cette période.</div>` : ''}
       ${avertissements.map((w) => `<div class="warn">${esc(w)}</div>`).join('')}
       <p class="sub">Le relevé déposé devient le relevé à traiter. Rien n'est envoyé à Archie à cette étape.</p>`,
      'Déposer', async () => {
        if (S?.sending) { toast('Un envoi vers Archie est en cours : attendez sa fin avant de déposer un relevé.'); return; }
        S = { status: 'loading', progress: 'Enregistrement du relevé…', lines: [], orphelins: [], invoices: [], actions: {}, avertissements: [], sending: false, releve: null };
        render();
        let relId = null;
        try {
          const { data: rel, error } = await sb.from('releves').insert({
            fichier: fichier.name, date_min: dates[0], date_max: dates[dates.length - 1], nb_encaissements: credits.length,
            total_encaissements: Math.round(total * 100) / 100, avertissements, depose_par: USER.id,
          }).select().single();
          if (error) throw new Error(error.message);
          relId = rel.id;
          const ordre = new Map(lignes.map((l, k) => [l.id, k]));
          const rows = credits.map((l) => ({
            releve_id: rel.id, op_id: l.id, banque: l.banque, ligne: l.ligne, ordre: ordre.get(l.id), date_valeur: l.date,
            libelle: l.libelle, info: l.info, credit: l.credit, debit: l.debit,
          }));
          for (let k = 0; k < rows.length; k += 500) {
            const r = await sb.from('operations').insert(rows.slice(k, k + 500));
            if (r.error) throw new Error(r.error.message);
          }
          await sb.from('journal').insert({ action: 'dépôt', releve_id: rel.id, resultat: `${fichier.name} · ${credits.length} encaissements · ${eur(total)}` });
          await chargerReleve();
        } catch (e) {
          // dépôt interrompu : le relevé incomplet est écarté, on revient au précédent avec un message clair
          if (relId) await sb.from('releves').update({ statut: 'erreur' }).eq('id', relId).then(() => {}, () => {});
          await chargerReleve(`Le dépôt de « ${fichier.name} » a échoué (${e.message}) : rien n'a changé, déposez à nouveau le fichier.`);
        }
      });
  } catch (e) {
    toast(`Lecture impossible : ${e.message}`);
  } finally { $('#fichier').value = ''; }
}

// ============================================================================ helpers d'affichage
const act = (l) => (S.actions || {})[l.id];
const isOk = (l) => act(l) && act(l).resultat === 'ok';
const isBusy = (l) => act(l) && act(l).resultat === 'envoi';
const isErr = (l) => act(l) && act(l).resultat === 'erreur';
const inTab = (t) => S.lines.filter((l) => l.tab === t);
function match(l) {
  if (!Q) return true;
  const q = Q.toLowerCase();
  return (l.texte + ' ' + (l.props || []).map((p) => p.ref + ' ' + p.client).join(' ') + ' ' + (l.detail || '') + ' ' + l.credit).toLowerCase().includes(q);
}

// ============================================================================ rendu
function render() {
  boutons();
  const m = $('#main');
  if (!S) return;
  if (S.status === 'loading') { m.innerHTML = `<div class="center"><div class="big-spin"></div><h2>Analyse en cours</h2><p>${esc(S.progress || '')}</p><p class="sub">Lecture seule : vous pouvez rafraîchir la page sans risque, la lecture reprendra.</p></div>`; $('#dock').classList.remove('show'); return; }
  if (S.status === 'empty') { m.innerHTML = `<div class="center"><h2>Aucun relevé à traiter</h2>${S.alerte ? `<div class="warn">${esc(S.alerte)}</div>` : ''}<p>Déposez le relevé bancaire Excel le plus récent.</p><p style="margin-top:22px"><button class="btn primary" onclick="A.choisirFichier()">Déposer un relevé</button></p></div>`; $('#dock').classList.remove('show'); return; }
  if (S.status === 'error') { m.innerHTML = `<div class="center"><h2>L'analyse n'a pas abouti</h2><p>${esc(S.message)}</p><p style="margin-top:22px"><button class="btn primary" onclick="A.recharger()">Réessayer</button></p></div>`; $('#dock').classList.remove('show'); return; }

  const tot = S.lines.reduce((a, l) => a + l.credit, 0);
  const sums = {};
  Object.keys(TABS).forEach((t) => { const L = inTab(t); sums[t] = { n: L.length, a: L.reduce((x, l) => x + l.credit, 0) }; });
  const pretTodo = inTab('pret').filter((l) => !isOk(l)), pretDone = inTab('pret').filter(isOk);
  const verifTodo = inTab('verif').filter((l) => !isOk(l));
  const orphTodo = S.orphelins.filter((o) => !o.vu);
  const totTabs = Object.values(sums).reduce((x, s) => x + s.a, 0);
  const okCtl = Math.abs(tot - totTabs) < 0.01;
  const quand = `${S.analyse_le.toLocaleDateString('fr-FR')} à ${S.analyse_le.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`;
  const etatArchie = S.archieEnCours
    ? `<span class="maj"><span class="spin"></span> Mise à jour depuis Archie — <span id="etat-archie">${esc(S.progress || '')}</span>${S.enregistree ? ' · validation possible ensuite' : ''}</span>`
    : S.archieErreur ? `<span class="maj ko">Archie non relu : ${esc(S.archieErreur)} ${S.enregistree ? '· validation suspendue ' : ''}<button class="link" onclick="A.relire()">Réessayer</button></span>` : '';
  let h = `<div class="file"><b>${esc(S.releve.fichier)}</b><span>déposé le ${dfr(S.releve.depose_le.slice(0, 10))}</span><span>· ${S.enregistree ? 'dernière analyse enregistrée le' : 'analysé le'} ${quand}</span>${etatArchie}</div>`;
  if (S.alerte) h += `<div class="warn">${esc(S.alerte)}</div>`;
  (S.avertissements || []).forEach((w) => (h += `<div class="warn">${esc(w)}</div>`));
  h += `<div class="tiles">
    ${tile('pret', 'Prêt à pointer', pretTodo.length, pretTodo.reduce((x, l) => x + l.credit, 0), pretDone.length ? `${pretDone.length} pointée(s) dans cette session` : 'Facture identifiée, montant exact')}
    ${tile('verif', 'À vérifier', verifTodo.length + orphTodo.length + (S.avances || []).length, verifTodo.reduce((x, l) => x + l.credit, 0), 'Une décision est nécessaire')}
    ${tile('cote', 'Mis de côté', sums.cote.n, sums.cote.a, 'Carte, titres-resto, interne, refusés')}
    ${tile('deja', 'Déjà pointé', sums.deja.n, sums.deja.a, 'Pointé avant cette passe')}
    ${tile('relances', 'Relances', S.relances ? S.relances.clients.filter((c) => !c.exclu && !c.parti).length : '—', S.relances ? S.relances.clients.filter((c) => !c.exclu && !c.parti).reduce((s, c) => s + c.total, 0) : 0, 'Clients en retard')}
  </div>
  <div class="ctl ${okCtl ? 'ok' : 'ko'}">Contrôle : ${S.lines.length} encaissements · ${eur(tot)} · <b>${okCtl ? 'tous répartis dans les 4 onglets ✓' : 'écart ' + eur(tot - totTabs)}</b></div>`;
  h += `<div class="tools"><input class="search" id="q" placeholder="Rechercher un client, une facture, un montant…" value="${esc(Q)}">
        <span id="chips"></span>
        ${TAB === 'emails' ? '<button class="link" onclick="A.onglet(\'verif\')">← Retour à « À vérifier »</button>' : ''}
        ${TAB === 'pret' || TAB === 'verif' ? `<label class="toggle"><input type="checkbox" id="hide" ${HIDE ? 'checked' : ''}> Masquer les lignes pointées</label>` : ''}</div>
        <div id="body" class="tablewrap"></div><div class="pad-bottom"></div>`;
  m.innerHTML = h;
  $('#q').addEventListener('input', (e) => { Q = e.target.value; renderBody(); });
  $('#hide')?.addEventListener('change', (e) => { HIDE = e.target.checked; renderBody(); });
  renderBody();
}
function tile(k, t, n, a, s) {
  return `<button class="tile ${k} ${TAB === k ? 'on' : ''}" onclick="A.onglet('${k}')"><div class="t">${t}</div><div class="n">${n}</div><div class="a">${eur0(a)}</div><div class="s">${s}</div><div class="bar"></div></button>`;
}
function renderBody() {
  const b = $('#body'); if (!b) return;
  if (TAB === 'pret') b.innerHTML = pretView();
  if (TAB === 'verif') b.innerHTML = verifView();
  if (TAB === 'cote') b.innerHTML = coteView();
  if (TAB === 'deja') b.innerHTML = dejaView();
  if (TAB === 'relances') b.innerHTML = relancesView();
  if (TAB === 'emails') b.innerHTML = emailsView();
  chips(); dock();
}
function statusCell(l, selectable) {
  if (isOk(l)) return `<span class="done"><i></i>Pointé</span>`;
  if (isBusy(l)) return `<span class="spin"></span>`;
  if (isErr(l)) return `<span class="fail" title="${esc(act(l).message)}"><i>!</i>Échec</span>` + (selectable ? `<div style="margin-top:6px"><input type="checkbox" class="cb" ${SEL.has(l.id) ? 'checked' : ''} onchange="A.tog('${l.id}',this.checked)" title="Réessayer"></div>` : '');
  return selectable ? `<input type="checkbox" class="cb" ${SEL.has(l.id) ? 'checked' : ''} onchange="A.tog('${l.id}',this.checked)">` : '';
}
const propsCell = (l) => (l.props || []).map((p) => `<div><span class="ref">${esc(p.ref)}</span> <span class="sub">${esc(p.site)}</span></div>`).join('');
/**
 * Vrai tant que l'écran montre l'analyse ENREGISTRÉE (pas encore relue dans Archie, ou relecture en échec) : on peut tout
 * consulter, mais rien écrire dans Archie — une facture a pu être réglée à la main entre-temps.
 */
const lectureSeule = () => Boolean(S && (S.enregistree || S.archieEnCours));
const ecritureImpossible = () => Boolean(!S || S.sending || lectureSeule());
function refusLectureSeule() {
  if (!lectureSeule()) return false;
  toast(S.archieErreur ? "Archie n'a pas pu être relu : cliquez sur « Réessayer » avant de valider." : 'Validation possible dès la fin de la mise à jour depuis Archie (quelques secondes).');
  return true;
}
/** Montant saisi : « 1 234,56 », « 1234.5 » ; tout autre format (« 1.234,56 ») est refusé plutôt que mal lu. */
function lireMontant(texte) {
  const t = String(texte ?? '').replace(/[\s  €]/g, '');
  return /^\d+([.,]\d{1,2})?$/.test(t) ? Math.round(parseFloat(t.replace(',', '.')) * 100) / 100 : NaN;
}

/* ---- Prêt à pointer */
function pretView() {
  const L = inTab('pret').filter(match).filter((l) => !(HIDE && isOk(l)));
  L.sort((a, b) => a.date.localeCompare(b.date) || a.banque.localeCompare(b.banque));
  if (!L.length) return `<div class="empty">Aucune ligne.</div>`;
  const sel = L.filter((l) => !isOk(l) && !isBusy(l));
  const all = sel.length && sel.every((l) => SEL.has(l.id));
  let h = `<table><thead><tr><th>Date</th><th>Client</th><th>Facture</th><th class="num">Montant</th><th>Virement</th>
    <th class="ck"><label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer">Tout <input type="checkbox" class="cb" ${all ? 'checked' : ''} onchange="A.togAll(this.checked)" ${ecritureImpossible() ? 'disabled' : ''}></label></th></tr></thead><tbody>`;
  for (const l of L) {
    const cli = [...new Set((l.props || []).map((p) => p.client))].join(', ');
    h += `<tr class="${isOk(l) ? 'ok' : isErr(l) ? 'err' : ''}"><td class="date">${dfr(l.date)}</td>
      <td><div class="strong">${esc(cli)}</div><div class="sub">${badgeAppris(l)}${esc(l.regle)}</div></td>
      <td class="prop">${propsCell(l)}</td>
      <td class="num strong">${eur(l.credit)}</td>
      <td><div class="lib" title="${esc(l.texte)}">${esc(l.texte)}</div><div class="sub">${esc(l.banque)}</div>${isErr(l) ? `<div class="errmsg">${esc(act(l).message)}</div>` : ''}</td>
      <td class="ck">${statusCell(l, !ecritureImpossible())}</td></tr>`;
  }
  return h + `</tbody></table>`;
}
function dock() {
  const d = $('#dock');
  const L = S.lines.filter((l) => SEL.has(l.id) && l.tab === 'pret' && !isOk(l) && !isBusy(l));
  if (TAB !== 'pret' || !L.length || ecritureImpossible()) { d.classList.remove('show'); return; }
  $('#dock-sum').innerHTML = `<b>${L.length}</b> ligne(s) sélectionnée(s) · <b>${eur(L.reduce((x, l) => x + l.credit, 0))}</b>`;
  d.classList.add('show');
}
function validerSel() {
  if (S.sending || refusLectureSeule()) return;
  const L = S.lines.filter((l) => SEL.has(l.id) && l.tab === 'pret' && !isOk(l) && !isBusy(l) && (l.props || []).length);
  if (!L.length) return;
  const items = L.map((l) => ({ id: l.id, props: l.props.map((p) => ({ uuid: p.uuid, space: p.space, montant: p.montant })) }));
  // une seule ligne cochée = pointage individuel : pas de fenêtre de confirmation (elle reste pour une liste)
  if (L.length === 1) { envoyer(items); return; }
  const nbp = L.reduce((x, l) => x + l.props.length, 0);
  confirmBox('Enregistrer dans Archie ?',
    `<div class="kv"><span>Virements</span><b>${L.length}</b><span>Paiements à créer</span><b>${nbp}</b><span>Montant total</span><b>${eur(L.reduce((x, l) => x + l.credit, 0))}</b><span>Date du paiement</span><b>date de valeur bancaire</b><span>Mode</span><b>Virement bancaire</b><span>Email au client</span><b>Non</b><span>Validé par</span><b>${esc(NOM)}</b></div>
     <p class="sub">Une fois enregistré, un paiement ne peut être annulé que dans Archie.</p>`,
    'Enregistrer', () => envoyer(items));
}
// ---- bandeau « écriture en cours » : ne pas fermer ni rafraîchir, avec le temps restant estimé
let TRAVAIL = null, minuteurTravail = null;
function travail(t) {
  TRAVAIL = t;
  clearInterval(minuteurTravail);
  if (t) minuteurTravail = setInterval(majTravail, 1000);
  majTravail();
}
function majTravail() {
  const e = $('#travail');
  if (!TRAVAIL) { e.hidden = true; return; }
  const t = TRAVAIL;
  const avance = t.total ? ` : <b>${t.fait}/${t.total}</b> ${t.unite}` : '';
  e.innerHTML = `<div class="wrap"><span class="spin"></span><span><b>${esc(t.titre)}</b>${avance} · ${esc(D.estimation(t.debut, t.fait, t.total || 1, t.parPas))}</span>
    <span>— ne fermez pas et ne rafraîchissez pas cette page.</span></div>`;
  e.hidden = false;
}

async function envoyer(items) {
  const etat = S; // l'envoi se termine sur l'état qui l'a lancé, même si l'écran change entre-temps
  if (!etat || etat.sending || refusLectureSeule()) return;
  // dernière vérification au moment du clic : la ligne existe toujours, est encore à traiter et n'est pas déjà pointée ou en cours
  items = items.filter((i) => {
    const l = etat.lines.find((x) => x.id === i.id), a = etat.actions[i.id];
    return l && ['pret', 'verif'].includes(l.tab) && !['ok', 'envoi'].includes(a?.resultat) && i.props.length;
  });
  if (!items.length) { toast('Rien à envoyer : ces lignes ont changé depuis la sélection.'); renderBody(); return; }
  items.forEach((i) => { etat.actions[i.id] = { resultat: 'envoi' }; SEL.delete(i.id); });
  etat.sending = true; renderBody(); boutons();
  const debut = Date.now();
  travail({ titre: 'Pointage en cours dans Archie', fait: 0, total: items.length, unite: 'lignes', debut, parPas: D.memoire.lire('sec_par_ligne', 1.5) });
  try {
    for (let k = 0; k < items.length; k += LOT_ENVOI) {
      const lot = items.slice(k, k + LOT_ENVOI);
      let data = null, msg = null;
      try {
        const r = await sb.functions.invoke('pointer', { body: { releve_id: etat.releve.id, items: lot.map((i) => ({ op_id: i.id, props: i.props })) } });
        if (r.error) msg = await erreurFonction(r.error); else data = r.data;
      } catch (e) { msg = e.message; }
      const recus = new Map((Array.isArray(data?.resultats) ? data.resultats : []).map((r) => [r.op_id, r]));
      // une ligne sans réponse lisible n'est jamais supposée réussie : le prochain essai vérifiera dans Archie
      for (const i of lot) etat.actions[i.id] = recus.get(i.id) || { resultat: 'erreur', message: msg || "Réponse illisible : réessayez, l'outil vérifiera d'abord dans Archie." };
      if (TRAVAIL) { TRAVAIL.fait = Math.min(items.length, k + lot.length); majTravail(); }
      if (S === etat) renderBody();
    }
    D.memoire.ecrire('sec_par_ligne', ((Date.now() - debut) / 1000 / items.length).toFixed(2));
  } finally {
    travail(null);
    etat.sending = false;
  }
  await deduireDesRelances(etat, items.filter((i) => etat.actions[i.id]?.resultat === 'ok').flatMap((i) => i.props));
  const avances = items.filter((i) => etat.actions[i.id]?.avance).length;
  if (avances && S === etat) { try { await chargerAvances(); } catch { /* affichée au prochain chargement */ } }
  if (S === etat) { render(); boutons(); }
  const ko = items.filter((i) => etat.actions[i.id]?.resultat !== 'ok').length;
  toast((ko ? `Envoi terminé : ${ko} ligne(s) en échec` : 'Envoi terminé') + (avances ? ` · ${avances} avance(s) client enregistrée(s)` : ''));
}

/* ---- À vérifier */
function verifView() {
  let L = inTab('verif').filter(match).filter((l) => !(HIDE && isOk(l)));
  if (FILT.verif) L = L.filter((l) => l.probleme === FILT.verif);
  const order = Object.keys(PB);
  L.sort((a, b) => order.indexOf(a.probleme) - order.indexOf(b.probleme) || a.date.localeCompare(b.date));
  let h = '';
  const petitEcart = (l) => {
    if (!(Math.abs(l.ecart || 0) > 0.005 && Math.abs(l.ecart) < SEUIL_ECART)) return '';
    if (l.probleme === 'Montant insuffisant') return ` · écart < ${SEUIL_ECART} € : pas de relance, régularisation comptable`;
    if (l.probleme === 'Trop payé') return ` · écart < ${SEUIL_ECART} € : pas d'avance ni de message au client`;
    return '';
  };
  if (!SECTIONS.includes(FILT.verif)) {
    h += `<table><thead><tr><th>Problème</th><th>Date</th><th class="num">Reçu</th><th>Virement et explication</th><th>Proposition</th><th class="num" style="width:180px">Décision</th></tr></thead><tbody>`;
    if (!L.length) h += `<tr><td colspan="6" class="empty">Aucune ligne.</td></tr>`;
    for (const l of L) {
      const k = PB[l.probleme] || 'inconnu';
      h += `<tr class="${isOk(l) ? 'ok' : isErr(l) ? 'err' : ''}"><td><span class="badge b-${k}">${esc(l.probleme)}</span></td>
        <td class="date">${dfr(l.date)}</td><td class="num strong">${eur(l.credit)}</td>
        <td><div class="lib" title="${esc(l.texte)}">${esc(l.texte)}</div><div class="expl">${badgeAppris(l)}${esc(l.detail)}${esc(petitEcart(l))}</div><div class="sub">${esc(l.banque)}</div>${isErr(l) ? `<div class="errmsg">${esc(act(l).message)}</div>` : ''}${isOk(l) && act(l).avance ? `<div class="expl">Avance de ${eur(act(l).avance.montant)} enregistrée${act(l).avertissement ? ' — ' + esc(act(l).avertissement) : ''}</div>` : ''}${etatEmail(l.id)}</td>
        <td class="propcell">${proposition(l)}${noteEcart(l)}</td>
        <td class="num">${isOk(l) ? `<span class="done"><i></i>Pointé</span>` : isBusy(l) ? '<span class="spin"></span>' : `<div class="acts"><button class="btn sm danger" onclick="A.refuserBox(['${l.id}'],'cette ligne')" ${S.sending ? 'disabled' : ''}>Refuser</button><button class="btn sm primary" onclick="A.validerUne('${l.id}')" ${propsFor(l).length && !ecritureImpossible() ? '' : 'disabled'}>Valider</button></div>`}
          <div class="acts" style="margin-top:6px"><button class="btn sm" onclick="A.emailVirement('${l.id}')">✉ ${aEnvoye(l.id) ? 'Renvoyer un email' : 'Email au client'}</button></div></td></tr>`;
    }
    h += `</tbody></table>`;
  }
  if (!FILT.verif || FILT.verif === 'Saisi dans Archie sans virement') {
    const O = S.orphelins.filter((o) => !Q || (o.client + ' ' + o.facture + ' ' + o.montant).toLowerCase().includes(Q.toLowerCase()));
    h += `<div class="section">Saisis dans Archie sans virement<small>paiements présents dans Archie mais absents du relevé — à contrôler</small></div>
      <table><thead><tr><th>Problème</th><th>Date</th><th class="num">Montant</th><th>Facture</th><th>Observation</th><th class="num">Décision</th></tr></thead><tbody>`;
    if (!O.length) h += `<tr><td colspan="6" class="empty">Aucun.</td></tr>`;
    for (const o of O) {
      h += `<tr><td><span class="badge b-archie">Archie sans virement</span></td><td class="date">${dfr(o.date)}</td><td class="num strong">${eur(o.montant)}</td>
      <td><span class="ref">${esc(o.facture)}</span><div class="sub">${esc(o.client)} · ${esc(o.site)}</div></td><td><div class="expl">${esc(o.detail)}</div><div class="sub">saisi le ${dfr(o.saisi)}</div></td>
      <td class="num">${o.vu ? `<span class="sub">Vu</span> <button class="link" onclick="A.remettre('${o.id}')">annuler</button>` : `<button class="btn sm" onclick="A.vu('${o.id}')">Marquer comme vu</button>`}</td></tr>`;
    }
    h += `</tbody></table>`;
  }
  if (!FILT.verif || FILT.verif === 'Avance à imputer') h += avancesView();
  return h;
}

/* ---- Avances clients (trop-perçus) */
function avancesView() {
  const AV = (S.avances || []).filter((a) => !Q || (a.client + ' ' + a.factures_soldees + ' ' + a.restant).toLowerCase().includes(Q.toLowerCase()));
  let h = `<div class="section">Avances clients à imputer<small>trop-perçus enregistrés, à déduire d'une facture ouverte du même client</small></div>
    <table><thead><tr><th>Client</th><th>Virement</th><th class="num">Avance restante</th><th>Imputer sur</th><th class="num">Décision</th></tr></thead><tbody>`;
  if (!AV.length) h += `<tr><td colspan="5" class="empty">Aucune.</td></tr>`;
  for (const a of AV) {
    const F = facturesPour(a);
    const choix = F.length
      ? `<select id="imp-f-${a.id}" class="search" style="width:260px" onchange="A.impMontant('${a.id}')">${F.map((i) => `<option value="${i.uuid}">${esc(i.ref)} · ${esc(i.site)} · reste ${eur(i.reste)}</option>`).join('')}</select>
         <input id="imp-m-${a.id}" class="search" style="width:110px;text-align:right" value="${String(Math.min(a.restant, F[0].reste).toFixed(2)).replace('.', ',')}">`
      : `<span class="sub">${!a.group_uuid ? 'Client Archie non identifié : à imputer à la main' : S.archieEnCours ? 'Factures en cours de lecture dans Archie…' : 'Aucune facture ouverte pour ce client pour l\'instant'}</span>`;
    h += `<tr><td><div class="strong">${esc(a.client)}</div><div class="sub">${esc(a.factures_soldees || '')}</div>${etatEmail(a.id, 'avance_id')}</td>
      <td class="date">${dfr(a.date_virement)}<div class="sub">${esc(a.par_email || '')}</div></td>
      <td class="num strong">${eur(a.restant)}${a.montant_impute > 0 ? `<div class="sub">sur ${eur(a.montant)}</div>` : ''}</td>
      <td>${choix}</td>
      <td class="num"><div class="acts"><button class="btn sm" onclick="A.emailAvance('${a.id}')">${aEnvoye(a.id, 'avance_id') ? 'Renvoyer un email' : 'Email au client'}</button><button class="btn sm primary" onclick="A.imputerBox('${a.id}')" ${F.length && !ecritureImpossible() ? '' : 'disabled'}>Imputer</button></div></td></tr>`;
  }
  return h + `</tbody></table>`;
}
function impMontant(id) {
  const a = S.avances.find((x) => x.id === id);
  const i = S.invoices.find((x) => x.uuid === $(`#imp-f-${id}`).value);
  if (a && i) $(`#imp-m-${id}`).value = String(Math.min(a.restant, i.reste).toFixed(2)).replace('.', ',');
}
function imputerBox(id) {
  if (S.sending || refusLectureSeule()) return;
  const etat = S;
  const a = S.avances.find((x) => x.id === id);
  const i = S.invoices.find((x) => x.uuid === $(`#imp-f-${id}`)?.value);
  const m = lireMontant($(`#imp-m-${id}`)?.value);
  if (!a || !i) return;
  if (!(m > 0) || m > a.restant + 0.005 || m > i.reste + 0.005) { toast(`Montant invalide (au plus ${eur(Math.min(a.restant, i.reste))}, format 1234,56)`); return; }
  confirmBox('Imputer cette avance ?',
    `<div class="kv"><span>Client</span><b>${esc(a.client)}</b><span>Avance</span><b>${eur(a.restant)} (virement du ${dfr(a.date_virement)})</b><span>Facture</span><b>${esc(i.ref)} · ${esc(i.site)}</b><span>Montant imputé</span><b>${eur(m)}</b><span>Mode</span><b>Trop-Perçu</b><span>Date du paiement</span><b>aujourd'hui</b><span>Email au client</span><b>Non</b></div>
     <p class="sub">Une fois enregistré, un paiement ne peut être annulé que dans Archie.</p>`,
    'Imputer', async () => {
      if (S !== etat || etat.sending || refusLectureSeule()) return;
      etat.sending = true; renderBody(); boutons();
      travail({ titre: 'Imputation en cours dans Archie', fait: 0, total: 0, unite: '', debut: Date.now(), parPas: 5 });
      let data = null, message = null;
      try {
        const r = await sb.functions.invoke('imputer', { body: { avance_id: a.id, facture_uuid: i.uuid, space: i.space, montant: m } });
        if (r.error) message = await erreurFonction(r.error); else data = r.data;
      } catch (e) { message = e.message; } finally { travail(null); etat.sending = false; }
      if (data?.resultat === 'ok') { i.reste = Math.round((i.reste - m) * 100) / 100; await deduireDesRelances(etat, [{ uuid: i.uuid, montant: m }]); }
      // dans tous les cas on relit les avances : une imputation précédente a pu être retrouvée dans Archie
      if (S === etat) { try { await chargerAvances(); } catch (e) { console.warn('Avances non rechargées :', e.message); } render(); remplirFactures(); boutons(); }
      toast(data?.resultat === 'ok' ? `Avance imputée sur ${data.facture_ref} : ${eur(data.montant)}` : `Imputation non faite : ${data?.message || message || 'réponse illisible'}`);
    });
}
/** Email d'information d'une avance (trop-perçu) : même fenêtre d'envoi que pour les virements à vérifier. */
function emailAvance(id) {
  const a = S.avances.find((x) => x.id === id); if (!a) return;
  const e = a.email_prepare || {};
  const refs = String(a.factures_soldees || '').match(REF_RE) || [];
  emailBox({
    cle: 'av-' + a.id, type: 'avance', avance_id: a.id, op_id: a.op_id, motif: 'Avance (trop-perçu)', client: a.client, group_uuid: a.group_uuid,
    factures: refs, montant: Number(a.montant), date_virement: a.date_virement, destinataires: e.destinataires || [], aChercher: [],
    objet: e.objet || `Votre virement du ${dfr(a.date_virement)} // trop-perçu de ${eur(a.montant)}`,
    texte: String(e.texte || '').replace(/(Bien cordialement,)[\s\S]*$/, '$1'), // ancienne signature nominative → celle du service
    resume: `<span>Client</span><b>${esc(a.client || '—')}</b><span>Avance</span><b>${eur(a.montant)} · virement du ${dfr(a.date_virement)}</b>`,
  });
}

// ============================================================================ emails aux clients (onglet « À vérifier »)
// Un clic prépare l'email selon le motif de la ligne ; la personne le relit, le modifie si besoin et l'envoie.
// L'envoi passe par la fonction « email-client » (Resend) ; chaque envoi est conservé dans emails_envoyes (journal).
const REF_RE = /\b(?:FAC|FA0\d)-20\d{2}-\d+\b/g;
const EMAIL_RE = /^[^@\s<>,;"'*]+@[^@\s<>,;"'*]+\.[^@\s<>,;"'*]+$/;
const r2 = (x) => Math.round(x * 100) / 100;
const adresses = (t) => [...new Set(String(t || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
const BROUILLONS = {}; // email en cours de rédaction par ligne : fermer puis rouvrir la fenêtre le retrouve
let EMAIL_EN_COURS = false;

async function chargerEmails() {
  const etat = S;
  try {
    const rows = await toutLire(() => sb.from('emails_envoyes')
      .select('id,cree_le,envoye_le,type,motif,op_id,avance_id,client,factures,montant,date_virement,destinataires,copie,objet,statut,erreur,par_email').order('id'));
    if (S !== etat) return;
    S.emails = rows;
    if (S.status === 'ready' && (TAB === 'emails' || TAB === 'verif')) renduSansCouperLaSaisie();
  } catch (e) { console.warn('Emails non chargés :', e.message); }
}
const quandFr = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`; };
/** Dernier email de la ligne, affiché sous l'explication. */
function etatEmail(cle, champ = 'op_id') {
  const E = (S.emails || []).filter((e) => e[champ] === cle).sort((a, b) => b.id - a.id);
  const e = E[0]; if (!e) return '';
  const ok = E.filter((x) => x.statut === 'ok').length;
  if (e.statut === 'ok') return `<div class="mail ok">✉ Email envoyé le ${quandFr(e.envoye_le || e.cree_le)} à ${esc(e.destinataires.join(', '))} · ${esc(nomDepuisEmail(e.par_email))}${ok > 1 ? ` · ${ok} emails au total` : ''}</div>`;
  if (e.statut === 'erreur') return `<div class="mail ko">✉ Email non envoyé (${quandFr(e.cree_le)}) : ${esc(e.erreur || 'erreur')}</div>`;
  return `<div class="mail">✉ Envoi en cours…</div>`;
}
const aEnvoye = (cle, champ = 'op_id') => (S.emails || []).some((e) => e[champ] === cle && e.statut === 'ok');

/** Factures de la ligne : celles pointées (ou proposées), sinon celles citées dans l'explication (doublon, montant différent). */
function facturesDeLigne(l) {
  const parRef = S.toutesFactures || new Map((S.invoices || []).map((i) => [i.ref, i]));
  const parUuid = new Map([...parRef.values()].map((i) => [i.uuid, i]));
  const prop = (ref) => (l.props || []).find((x) => x.ref === ref);
  let aff;
  if (isOk(l)) aff = (act(l).paiements || []).map((p) => ({ ref: p.ref, montant: Number(p.montant), inv: parRef.get(p.ref), du: prop(p.ref)?.reste_avant }));
  else aff = propsFor(l).filter((p) => p.montant > 0).map((p) => ({ ref: p.ref, montant: p.montant, inv: parUuid.get(p.uuid) || parRef.get(p.ref), uuid: p.uuid, space: p.space, client: p.client, du: prop(p.ref)?.reste_avant }));
  const montantsCites = Object.fromEntries([...(l.detail || '').matchAll(/\b((?:FAC|FA0\d)-20\d{2}-\d+) ([\d\s  ]+,\d{2}) €/g)].map((m) => [m[1], Number(m[2].replace(/[^\d,]/g, '').replace(',', '.'))]));
  const citees = aff.length ? [] : [...new Set((l.detail || '').match(REF_RE) || [])].map((ref) => ({ ref, inv: parRef.get(ref), montant: parRef.get(ref)?.reste ?? montantsCites[ref] ?? null }));
  for (const x of aff) x.du ??= x.inv?.reste ?? null;
  return { aff, citees };
}

/** Texte proposé selon le motif « À vérifier » (modifiable dans la fenêtre avant l'envoi). */
function brouillonEmail(l) {
  const { aff, citees } = facturesDeLigne(l);
  const k = PB[l.probleme];
  const liste = (xs, f) => xs.map((x) => `- ${x.ref}${f(x) ? ' : ' + f(x) : ''}`).join('\n');
  const P = [`Nous avons bien reçu votre virement du ${dfr(l.date)} d'un montant de ${eur(l.credit)} et nous vous en remercions.`];
  let consigne = true;
  if (aff.length) {
    P[0] += aff.length === 1 ? ` Il a bien été pris en compte et affecté à la facture ${aff[0].ref}.`
      : ` Il a bien été pris en compte et affecté aux factures suivantes :\n${liste(aff, (x) => eur(x.montant))}`;
    if (k === 'partiel') {
      // un reste de moins de 5 € n'est pas réclamé (régularisation comptable)
      const restes = aff.map((x) => ({ ...x, reste: x.du != null ? r2(x.du - x.montant) : null })).filter((x) => x.reste >= SEUIL_ECART);
      if (restes.length === 1) P.push(`Le montant dû sur cette facture étant de ${eur(restes[0].du)}, il reste ${eur(restes[0].reste)} à régler. Merci d'effectuer ce complément en indiquant le numéro de facture ${restes[0].ref} dans le libellé du virement.`);
      if (restes.length > 1) P.push(`Il reste à régler :\n${liste(restes, (x) => eur(x.reste))}\nMerci d'effectuer ces compléments en indiquant les numéros de facture dans le libellé du virement.`);
      if (restes.length) consigne = false;
    }
    const surplus = r2(l.credit - aff.reduce((s, x) => s + x.montant, 0));
    if (k === 'trop' && surplus >= SEUIL_ECART) P.push( // moins de 5 € : pas d'avance, donc rien à annoncer
`Le montant reçu dépasse de ${eur(surplus)} le montant dû : cette somme est conservée à votre crédit et sera déduite de votre prochaine facture, sauf demande contraire de votre part.`);
    if (k === 'confirmer') P.push('Si ce virement concernait une autre facture, merci de nous le signaler en réponse à ce message.');
  } else if (k === 'doublon' && citees.length) {
    P.push(`Le libellé de ce virement mentionne ${citees.length > 1 ? `les factures ${citees.map((x) => x.ref).join(', ')}, qui sont déjà réglées` : `la facture ${citees[0].ref}, qui est déjà réglée`} dans nos comptes. Pourriez-vous nous indiquer à quelle facture ce paiement se rapporte ? Nous l'affecterons dès réception de votre réponse.`);
  } else if (k === 'different' && citees.length) {
    P.push(`Son montant ne correspond cependant pas à vos factures en attente de règlement :\n${liste(citees, (x) => (x.montant != null ? eur(x.montant) : ''))}\nPourriez-vous nous indiquer à quelle(s) facture(s) ce virement se rapporte ? Nous l'affecterons dès réception de votre réponse.`);
  } else {
    // le libellé du virement n'est jamais cité (il peut venir d'un autre payeur) : on demande au client ses propres informations
    P.push("Nous ne parvenons pas à l'associer à une facture. Pourriez-vous nous indiquer à quelle(s) facture(s) il se rapporte ? Nous l'affecterons dès réception de votre réponse.");
  }
  const exemple = (aff[0] || citees[0])?.ref;
  if (consigne) P.push(`Afin que vos règlements soient traités correctement par notre comptabilité, merci d'indiquer à l'avenir le numéro de chaque facture réglée dans le libellé de vos virements${exemple ? ` (par exemple : ${exemple})` : ''}.`);
  const refs = (aff.length ? aff : citees).map((x) => x.ref);
  return {
    objet: `Votre virement du ${dfr(l.date)} de ${eur(l.credit)}${refs.length ? ' // ' + refs.slice(0, 3).join(', ') + (refs.length > 3 ? '…' : '') : ''}`,
    // la signature (service + logo The Bureau) est ajoutée par la fonction d'envoi
    texte: ['Bonjour,', ...P, 'Je reste bien entendu à votre écoute pour toute question.', 'Bien cordialement,'].join('\n\n'),
    refs, aff, citees,
  };
}

/**
 * Autres modèles d'email (demandes de Charles, 30/11/2026), proposés dans un menu au-dessus du message :
 *   confirmation : virement non associé, demander au client s'il l'a fait pour cette facture et ce montant ;
 *   complement   : le virement ne couvre pas tout, demander le complément ;
 *   trop         : le virement dépasse le montant dû, annoncer le trop-perçu gardé au crédit du client.
 * Chacun rappelle de mettre le numéro de facture en référence des virements. Sans facture identifiée, des [crochets] sont à compléter.
 */
function modelesEmail(l, b) {
  const { aff, citees } = facturesDeLigne(l);
  const fx = (aff.length ? aff : citees).filter((x) => x.ref);
  const du = (x) => x.du ?? x.inv?.reste ?? x.montant ?? null;
  const totalDu = fx.length && fx.every((x) => du(x) != null) ? r2(fx.reduce((s, x) => s + du(x), 0)) : null;
  const recu = `Nous avons bien reçu votre virement du ${dfr(l.date)} d'un montant de ${eur(l.credit)} et nous vous en remercions.`;
  const listeDu = fx.map((x) => `- ${x.ref}${du(x) != null ? ' : ' + eur(du(x)) : ''}`).join('\n');
  const refTxt = fx.length === 1 ? fx[0].ref : fx.length ? fx.map((x) => x.ref).join(', ') : '[numéro de facture]';
  const reference = `Pour faciliter le traitement de vos paiements, nous vous remercions d'indiquer à l'avenir le numéro de la facture en référence de vos virements${fx[0] ? ` (par exemple : ${fx[0].ref})` : ''} : cela nous permet d'associer chaque règlement à la bonne facture sans délai.`;
  const texte = (P) => ['Bonjour,', ...P, 'Je reste bien entendu à votre écoute pour toute question.', 'Bien cordialement,'].join('\n\n');

  // virement non identifié (demande de Charles, 30/11/2026) : ne jamais citer le libellé ni la date du virement reçu (il peut
  // venir d'un autre payeur) ; dire que plusieurs virements de ce montant pourraient correspondre et demander au client les
  // informations de SON virement, avec une capture d'écran
  const C = [];
  if (fx.length === 1) C.push(`Nous avons reçu plusieurs virements de ${eur(l.credit)} qui pourraient correspondre au règlement de votre facture ${fx[0].ref}, et nous ne parvenons pas à identifier celui qui provient de vous.`);
  else if (fx.length > 1) C.push(`Nous avons reçu plusieurs virements de ${eur(l.credit)} qui pourraient correspondre au règlement de vos factures suivantes, et nous ne parvenons pas à identifier celui qui provient de vous :\n${listeDu}`);
  else C.push(`Nous avons reçu plusieurs virements de ${eur(l.credit)} et nous ne parvenons pas à identifier celui qui provient de vous, ni la facture qu'il règle.`);
  C.push("Pourriez-vous nous communiquer la date et le libellé de votre virement, le nom du titulaire du compte émetteur ou toute autre information utile, accompagnés si possible d'une capture d'écran de l'ordre de virement ? Nous l'affecterons dès réception de votre réponse.");
  C.push(`Afin d'éviter cette situation, nous vous remercions de préciser à l'avenir le numéro de facture dans le libellé de vos virements${fx[0] ? ` (par exemple : ${fx[0].ref})` : ''}.`);

  // complément de virement requis
  const reste = totalDu != null ? r2(totalDu - l.credit) : null;
  const resteTxt = reste != null && reste > 0 ? eur(reste) : '[montant restant]';
  const K = [recu];
  if (fx.length === 1) K.push(`Il concerne la facture ${fx[0].ref}, dont le montant dû est de ${du(fx[0]) != null ? eur(du(fx[0])) : '[montant dû]'} : il reste donc ${resteTxt} à régler.`);
  else if (fx.length > 1) K.push(`Il concerne les factures suivantes :\n${listeDu}\nsoit ${totalDu != null ? eur(totalDu) : '[montant dû]'} au total : il reste donc ${resteTxt} à régler.`);
  else K.push(`Il ne couvre cependant pas la totalité du montant dû : il reste ${resteTxt} à régler sur la facture [numéro de facture].`);
  K.push(`Merci d'effectuer ce complément de virement en indiquant le numéro de facture (${refTxt}) en référence : cela nous permettra de l'associer immédiatement à votre règlement.`);

  // trop-perçu
  const surplus = totalDu != null ? r2(l.credit - totalDu) : null;
  const surplusTxt = surplus != null && surplus > 0 ? eur(surplus) : '[montant du trop-perçu]';
  const T = [recu];
  if (fx.length === 1) T.push(`Il a été affecté à la facture ${fx[0].ref}, dont le montant dû était de ${du(fx[0]) != null ? eur(du(fx[0])) : '[montant dû]'}.`);
  else if (fx.length > 1) T.push(`Il a été affecté aux factures suivantes :\n${listeDu}`);
  T.push(`Le montant reçu dépasse de ${surplusTxt} le montant dû : cette somme est conservée à votre crédit et sera déduite de votre prochaine facture, sauf demande contraire de votre part.`);
  T.push(reference);

  return [
    { id: 'motif', libelle: `Selon le motif (${l.probleme})`, objet: b.objet, texte: b.texte, motif: l.probleme, factures: b.refs },
    { id: 'confirmation', libelle: 'Virement non identifié : demander le libellé et une capture', motif: 'Demande d’identification du virement', factures: fx.map((x) => x.ref),
      objet: fx.length === 1 ? `Votre règlement de la facture ${fx[0].ref} : merci de nous aider à l'identifier` : `Votre virement de ${eur(l.credit)} : merci de nous aider à l'identifier`, texte: texte(C) },
    { id: 'complement', libelle: 'Complément de virement requis', motif: 'Complément de virement demandé', factures: fx.map((x) => x.ref),
      objet: `Votre virement du ${dfr(l.date)} de ${eur(l.credit)} : complément${reste > 0 ? ` de ${eur(reste)}` : ''} à régler`, texte: texte(K) },
    { id: 'trop', libelle: 'Trop-perçu', motif: 'Trop-perçu signalé', factures: fx.map((x) => x.ref),
      objet: `Votre virement du ${dfr(l.date)} de ${eur(l.credit)} : trop-perçu${surplus > 0 ? ` de ${eur(surplus)}` : ''}`, texte: texte(T) },
  ];
}

function emailVirement(id) {
  const l = S.lines.find((x) => x.id === id); if (!l) return;
  const b = brouillonEmail(l);
  const invs = [...b.aff, ...b.citees].map((x) => x.inv).filter(Boolean);
  const aChercher = [...b.aff, ...b.citees].map((x) => (x.uuid && x.space ? { uuid: x.uuid, space: x.space } : x.inv ? { uuid: x.inv.uuid, space: x.inv.space } : null)).filter(Boolean);
  const client = b.aff[0]?.client || invs[0]?.client || (l.props || [])[0]?.client || '';
  emailBox({
    cle: l.id, type: 'virement', op_id: l.id, motif: l.probleme, client, group_uuid: invs[0]?.group_uuid || null,
    factures: b.refs, montant: l.credit, date_virement: l.date, destinataires: [...new Set(invs.flatMap((i) => i.contacts || []))], aChercher,
    objet: b.objet, texte: b.texte,
    modeles: modelesEmail(l, b),
    resume: `<span>Virement</span><b>${eur(l.credit)} du ${dfr(l.date)}</b><span>Motif</span><b>${esc(l.probleme)}${isOk(l) ? ' · pointé' : ''}</b>${client ? `<span>Client</span><b>${esc(client)}</b>` : ''}`,
  });
}

/** Fenêtre d'email : destinataires, objet et texte modifiables, puis « Envoyer ». */
function emailBox(ctx) {
  const d = BROUILLONS[ctx.cle] || (BROUILLONS[ctx.cle] = { a: ctx.destinataires.join(', '), objet: ctx.objet, texte: ctx.texte, copie: true, service: ctx.service || RL.SERVICE_DEFAUT, modifieA: false, nouveau: true, modele: ctx.modeles?.[0]?.id || null, parModele: {} });
  const modeles = ctx.modeles || [];
  const repris = !d.nouveau; d.nouveau = false;
  const m = $('#modal');
  m.className = 'modal large'; m.dataset.cle = ctx.cle;
  m.innerHTML = `<h3>Email au client</h3>
    <div class="kv">${ctx.resume}</div>
    ${dejaEnvoye(ctx, d) ? `<div class="warn">${esc(dejaEnvoyeTexte(ctx))} Un second email n'est envoyé que si vous cochez la case ci-dessous.
      <label class="check" style="margin-top:6px"><input type="checkbox" id="em-renvoi" ${d.renvoi ? 'checked' : ''}> Envoyer quand même un nouvel email</label></div>` : ''}
    <div class="emailform">
      ${modeles.length > 1 ? `<label for="em-modele">Modèle</label><select class="t" id="em-modele">${modeles.map((x) => `<option value="${x.id}" ${x.id === d.modele ? 'selected' : ''}>${esc(x.libelle)}</option>`).join('')}</select>` : ''}
      <label for="em-a">À <span class="sub" id="em-a-info"></span></label>
      <input class="t" id="em-a" value="${esc(d.a)}" placeholder="adresse@client.fr, autre@client.fr" autocomplete="off">
      <label for="em-objet">Objet</label><input class="t" id="em-objet" value="${esc(d.objet)}" maxlength="200">
      <label for="em-texte">Message</label><textarea id="em-texte" rows="15">${esc(d.texte)}</textarea>
      <label for="em-service">Signature</label>
      <div class="signature"><input class="t" id="em-service" list="em-services" value="${esc(d.service)}" maxlength="60" placeholder="${esc(RL.SERVICE_DEFAUT)}">
        <datalist id="em-services">${RL.SERVICES.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
        <div class="sig"><b id="em-sig">${esc(d.service || RL.SERVICE_DEFAUT)}</b><img src="img/the-bureau.png" width="160" height="37" alt="The Bureau"></div>
        <div class="sub">Ajoutée sous « Bien cordialement, » à l'envoi.</div></div>
      <label class="check"><input type="checkbox" id="em-rib" ${d.rib ? 'checked' : ''}> Joindre le nouveau RIB (Themis Banque, PDF)</label>
      <label class="check"><input type="checkbox" id="em-copie" ${d.copie ? 'checked' : ''}> M'envoyer une copie (${esc(USER.email)})</label>
      <p class="sub">Expéditeur : The Bureau &lt;comptabilite@notifications.thebureau.paris&gt; · les réponses arrivent à patrick.bellaiche@thebureau.paris</p>
      <div class="errmsg" id="em-err"></div>
    </div>
    <div class="row">${repris ? '<button class="link" id="em-reset">Revenir au texte proposé</button><span class="spacer"></span>' : ''}<button class="btn" onclick="A.fermer()">Annuler</button><button class="btn primary" id="em-ok">Envoyer</button></div>`;
  const sauver = () => {
    d.a = $('#em-a').value; d.objet = $('#em-objet').value; d.texte = $('#em-texte').value; d.copie = $('#em-copie').checked;
    d.service = $('#em-service').value; $('#em-sig').textContent = d.service.trim() || RL.SERVICE_DEFAUT;
  };
  $('#em-service').addEventListener('input', sauver);
  for (const s of ['#em-a', '#em-objet', '#em-texte']) $(s).addEventListener('input', sauver);
  $('#em-copie').addEventListener('change', sauver);
  $('#em-rib').addEventListener('change', () => { d.rib = $('#em-rib').checked; });
  $('#em-a').addEventListener('input', () => { d.modifieA = true; });
  $('#em-reset')?.addEventListener('click', () => { delete BROUILLONS[ctx.cle]; emailBox(ctx); });
  // changer de modèle : le texte en cours est gardé pour ce modèle, l'autre reprend là où on l'avait laissé (ou le texte proposé)
  $('#em-modele')?.addEventListener('change', (e) => {
    sauver(); d.parModele[d.modele] = { objet: d.objet, texte: d.texte };
    d.modele = e.target.value;
    const mo = modeles.find((x) => x.id === d.modele), deja = d.parModele[d.modele];
    d.objet = deja?.objet ?? mo.objet; d.texte = deja?.texte ?? mo.texte;
    $('#em-objet').value = d.objet; $('#em-texte').value = d.texte;
  });
  $('#em-ok').onclick = () => envoyerEmail(ctx, d);
  // email déjà envoyé pour cette ligne : « Envoyer » reste grisé tant que « Envoyer quand même » n'est pas coché
  const bloque = () => { $('#em-ok').disabled = dejaEnvoye(ctx, d) && !d.renvoi; };
  $('#em-renvoi')?.addEventListener('change', (e) => { d.renvoi = e.target.checked; bloque(); });
  bloque();
  $('#mbg').classList.add('show');
  const info = (t) => { if (m.dataset.cle === ctx.cle && $('#em-a-info')) $('#em-a-info').textContent = t; };
  if (d.adressesArchie) info(d.adressesArchie);
  else if (!ctx.aChercher.length) info(d.a ? '' : '— aucune facture identifiée : saisissez l\'adresse du client');
  else {
    info('— recherche des adresses de facturation dans Archie…');
    sb.functions.invoke('email-client', { body: { quoi: 'destinataires', factures: ctx.aChercher } }).then(async ({ data, error }) => {
      if (error) { info(`— ${await erreurFonction(error)}`); return; }
      if (!ctx.client && data.client) ctx.client = data.client;
      if (!ctx.group_uuid && data.group_uuid) ctx.group_uuid = data.group_uuid;
      if (!d.modifieA) {
        d.a = [...new Set([...adresses(d.a), ...(data.destinataires || [])])].join(', ');
        if (m.dataset.cle === ctx.cle && $('#em-a')) $('#em-a').value = d.a;
      }
      d.adressesArchie = data.destinataires?.length ? '— adresses de facturation lues dans Archie' : "— aucune adresse de facturation dans Archie : saisissez-la";
      info(d.adressesArchie);
    }).catch((e) => info(`— ${e.message}`));
  }
  setTimeout(() => (d.a ? $('#em-texte') : $('#em-a'))?.focus(), 50);
}

/** Email déjà envoyé pour la ligne (journal chargé, ou refus de la fonction pour un envoi fait depuis un autre onglet). */
const dejaEnvoye = (ctx, d) => !!d?.dejaServeur || (ctx.type === 'avance' ? aEnvoye(ctx.avance_id, 'avance_id') : aEnvoye(ctx.op_id));
function dejaEnvoyeTexte(ctx) {
  const champ = ctx.type === 'avance' ? 'avance_id' : 'op_id', cle = ctx.type === 'avance' ? ctx.avance_id : ctx.op_id;
  const e = (S.emails || []).filter((x) => x[champ] === cle && x.statut === 'ok').sort((a, b) => String(b.envoye_le || '').localeCompare(String(a.envoye_le || '')))[0];
  return e ? `Un email a déjà été envoyé pour cette ligne le ${quandFr(e.envoye_le || e.cree_le)}${e.par_email ? ` par ${e.par_email}` : ''}.` : 'Un email a déjà été envoyé pour cette ligne.';
}

async function envoyerEmail(ctx, d) {
  if (EMAIL_EN_COURS) return;
  const err = (t) => { const e = $('#em-err'); if (e) e.textContent = t; };
  if (dejaEnvoye(ctx, d) && !d.renvoi) return err('Un email a déjà été envoyé pour cette ligne : cochez « Envoyer quand même » pour en envoyer un autre.');
  const dest = adresses(d.a);
  if (!dest.length) return err('Indiquez au moins une adresse email.');
  const fausse = dest.find((x) => !EMAIL_RE.test(x));
  if (fausse) return err(`Adresse non valide : ${fausse}`);
  if (!d.objet.trim()) return err("Indiquez l'objet de l'email.");
  if (d.texte.trim().length < 10) return err('Le message est vide.');
  const b = $('#em-ok');
  EMAIL_EN_COURS = true; b.disabled = true; b.textContent = 'Envoi…'; err('');
  let data = null, msg = null;
  try {
    const r = await sb.functions.invoke('email-client', { body: {
      quoi: 'envoyer', type: ctx.type, op_id: ctx.op_id, avance_id: ctx.avance_id, releve_id: S?.releve?.id,
      motif: (ctx.modeles || []).find((x) => x.id === d.modele)?.motif ?? ctx.motif,
      client: ctx.client, group_uuid: ctx.group_uuid, factures: (ctx.modeles || []).find((x) => x.id === d.modele)?.factures ?? ctx.factures, montant: ctx.montant, date_virement: ctx.date_virement,
      destinataires: dest, copie_moi: d.copie, objet: d.objet.trim(), texte: d.texte, service: (d.service || '').trim() || RL.SERVICE_DEFAUT,
      joindre_rib: !!d.rib, confirme_renvoi: !!d.renvoi,
    } });
    if (r.error) {
      const j = await r.error.context?.json?.().catch(() => null);
      msg = j?.error || r.error.message; data = j;
    } else data = r.data;
  } catch (e) { msg = e.message; } finally { EMAIL_EN_COURS = false; }
  if (data?.email && S) S.emails = [...(S.emails || []).filter((e) => e.id !== data.email.id), data.email];
  if (!msg && data?.email?.statut === 'ok') {
    delete BROUILLONS[ctx.cle];
    closeM(); renderBody();
    toast(`Email envoyé à ${dest.join(', ')}`);
    return;
  }
  if (data?.deja_envoye && $('#modal').dataset.cle === ctx.cle) { // envoyé entre-temps (autre onglet) : la case à cocher apparaît
    d.dejaServeur = true; emailBox(ctx); // le brouillon (d) est déjà à jour : il est enregistré à chaque frappe
    err(`Email non envoyé : ${msg}`);
    renderBody();
    return;
  }
  if (b.isConnected) { b.disabled = false; b.textContent = 'Envoyer'; }
  err(`Email non envoyé : ${msg || 'réponse illisible'}`);
  renderBody();
}

// ---- journal des emails envoyés : période, tri par date, recherche
const JE = { periode: '30j', du: '', au: '', tri: 'desc' };
const jourParis = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
function bornesPeriode() {
  const auj = jourParis(new Date().toISOString());
  const decale = (n) => jourParis(new Date(Date.now() - n * 86400000).toISOString());
  const [a, m] = [Number(auj.slice(0, 4)), Number(auj.slice(5, 7))];
  const moisPrec = m === 1 ? `${a - 1}-12` : `${a}-${String(m - 1).padStart(2, '0')}`;
  const finMois = (ym) => { const [y, mm] = ym.split('-').map(Number); return `${ym}-${String(new Date(Date.UTC(y, mm, 0)).getUTCDate()).padStart(2, '0')}`; };
  switch (JE.periode) {
    case 'jour': return [auj, auj];
    case '7j': return [decale(6), auj];
    case '30j': return [decale(29), auj];
    case 'mois': return [auj.slice(0, 8) + '01', auj];
    case 'moisprec': return [moisPrec + '-01', finMois(moisPrec)];
    case 'tout': return ['', ''];
    default: return [JE.du, JE.au];
  }
}
function emailsView() {
  const [du, au] = bornesPeriode();
  const q = Q.toLowerCase();
  const L = (S.emails || []).filter((e) => {
    const j = jourParis(e.envoye_le || e.cree_le);
    if ((du && j < du) || (au && j > au)) return false;
    return !q || [e.client, e.objet, e.motif, e.par_email, ...(e.destinataires || []), ...(e.factures || []), e.montant].join(' ').toLowerCase().includes(q);
  }).sort((a, b) => (JE.tri === 'asc' ? 1 : -1) * ((a.envoye_le || a.cree_le).localeCompare(b.envoye_le || b.cree_le) || a.id - b.id));
  const P = [['jour', "Aujourd'hui"], ['7j', '7 derniers jours'], ['30j', '30 derniers jours'], ['mois', 'Ce mois-ci'], ['moisprec', 'Mois précédent'], ['tout', 'Tout']];
  const nOk = L.filter((e) => e.statut === 'ok').length;
  let h = `<div class="section">Emails envoyés<small>${nOk} email(s) envoyé(s)${L.length > nOk ? ` · ${L.length - nOk} non envoyé(s)` : ''} sur la période</small></div>
    <div class="periode">${P.map(([k, t]) => `<button class="chip ${JE.periode === k ? 'on' : ''}" onclick="A.periode('${k}')">${t}</button>`).join(' ')}
      <span class="sub">ou du</span><input type="date" id="je-du" value="${esc(du)}" onchange="A.periodeLibre()"><span class="sub">au</span><input type="date" id="je-au" value="${esc(au)}" onchange="A.periodeLibre()"></div>
    <table><thead><tr><th style="width:150px"><button class="link tri" onclick="A.triEmails()">Date ${JE.tri === 'asc' ? '▲' : '▼'}</button></th><th>Client</th><th>Destinataires</th><th>Objet</th><th>Motif</th><th>Envoyé par</th><th class="num">Statut</th></tr></thead><tbody>`;
  if (!L.length) h += `<tr><td colspan="7" class="empty">${S.emails ? 'Aucun email sur cette période.' : 'Chargement…'}</td></tr>`;
  for (const e of L) {
    h += `<tr class="clic" onclick="A.voirEmail(${e.id})"><td class="date">${quandFr(e.envoye_le || e.cree_le)}</td>
      <td><div class="strong">${esc(e.client || '—')}</div>${e.montant ? `<div class="sub">${eur(e.montant)}${e.date_virement ? ' · virement du ' + dfr(e.date_virement) : ''}</div>` : ''}</td>
      <td class="sub">${esc((e.destinataires || []).join(', '))}</td><td>${esc(e.objet)}</td><td class="sub">${esc(e.motif || '')}</td>
      <td class="sub">${esc(nomDepuisEmail(e.par_email))}</td>
      <td class="num">${e.statut === 'ok' ? '<span class="badge b-ok">Envoyé</span>' : e.statut === 'erreur' ? `<span class="badge b-partiel" title="${esc(e.erreur || '')}">Échec</span>` : '<span class="badge b-inconnu">En cours</span>'}</td></tr>`;
  }
  return h + `</tbody></table>`;
}
async function voirEmail(id) {
  const e = (S.emails || []).find((x) => x.id === id); if (!e) return;
  const m = $('#modal');
  m.className = 'modal large'; m.dataset.cle = '';
  m.innerHTML = `<h3>${esc(e.objet)}</h3><div class="kv"><span>${e.statut === 'ok' ? 'Envoyé le' : 'Tenté le'}</span><b>${quandFr(e.envoye_le || e.cree_le)} par ${esc(e.par_email)}</b>
    <span>À</span><b>${esc((e.destinataires || []).join(', '))}</b>${(e.copie || []).length ? `<span>Copie cachée</span><b>${esc(e.copie.join(', '))}</b>` : ''}
    <span>Client</span><b>${esc(e.client || '—')}</b>${e.factures?.length ? `<span>Factures</span><b>${esc(e.factures.join(', '))}</b>` : ''}<span>Motif</span><b>${esc(e.motif || '—')}</b>
    ${e.statut === 'erreur' ? `<span>Erreur</span><b class="errmsg">${esc(e.erreur || '')}</b>` : ''}</div>
    <pre class="mailtexte" id="em-voir">Chargement…</pre><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`;
  $('#mbg').classList.add('show');
  const { data, error } = await sb.from('emails_envoyes').select('texte').eq('id', id).single();
  const p = $('#em-voir'); if (p) p.textContent = error ? `Texte illisible : ${error.message}` : data.texte;
}
function propsFor(l) {
  const o = OVR[l.id];
  if (o) return o.uuid ? [o] : [];
  if (PICK.has(l.id)) return []; // « Choisir une autre facture » ouvert sans choix : la proposition écartée ne part pas
  return (l.props || []).map((p) => ({ uuid: p.uuid, space: p.space, montant: p.montant, ref: p.ref, client: p.client }));
}
/**
 * Une facture proposée : son montant TTC (demande de Charles, 30/11/2026), puis, seulement s'il y a lieu, ce qui était déjà réglé,
 * la part de ce virement quand elle diffère du dû, et ce qui restera à régler.
 */
function ligneProposition(p) {
  const ttc = p.ttc != null && Number(p.ttc) > 0 ? Number(p.ttc) : null;
  const deja = ttc != null ? r2(ttc - p.reste_avant) : 0;
  const details = [];
  if (deja > 0.005) details.push(`déjà réglé ${eur(deja)}`);
  if (Math.abs(p.montant - p.reste_avant) > 0.005) details.push(`ce virement : ${eur(p.montant)}`);
  if (p.reste_apres > 0.005) details.push(`reste ${eur(p.reste_apres)}`);
  return `<div><span class="ref">${esc(p.ref)}</span> · <span class="cli" title="${esc(p.client)}">${esc(p.client)}</span> · <b>${eur(ttc ?? p.reste_avant)}</b>${details.length ? ` <span class="sub">(${details.join(' · ')})</span>` : ''}</div>`;
}
/** Avoirs Archie encore disponibles pour le client des factures proposées : signalés dans la proposition (demande de Charles). */
function avoirsProposition(l) {
  const groupes = new Set((l.props || []).map((p) => S.toutesFactures?.get(p.ref)?.group_uuid).filter(Boolean));
  const A = (S.avoirs || []).filter((a) => a.group_uuid && groupes.has(a.group_uuid) && a.reste > 0.005);
  if (!A.length) return '';
  const total = r2(A.reduce((s, a) => s + a.reste, 0));
  return `<div class="avoir">Avoir disponible : <b>${eur(total)}</b><div class="sub">${A.map((a) => `${esc(a.ref || 'sans numéro')}${a.site ? ` (${esc(a.site)})` : ''} · ${eur(a.reste)}`).join(', ')}</div></div>`;
}
/** Ce qui reste à affecter sur un virement : son montant moins les paiements déjà enregistrés pour lui (pointage incomplet). */
const resteAAffecter = (l) => Math.round((l.credit - (act(l)?.paiements || []).reduce((s, p) => s + Number(p.montant || 0), 0)) * 100) / 100;
function proposition(l) {
  if (isOk(l)) return (act(l).paiements || []).map((p) => `<div class="prop"><span class="ref">${esc(p.ref)}</span> · ${eur(p.montant)}</div>`).join('');
  const o = OVR[l.id];
  if (!PICK.has(l.id) && (l.props || []).length) {
    return `<div class="prop">${l.props.map(ligneProposition).join('')}</div>${avoirsProposition(l)}
      <button class="link" onclick="A.pick('${l.id}',true)">Choisir une autre facture</button>`;
  }
  const v = o && o.label ? o.label : '';
  const mt = o && o.montant != null ? o.montant : '';
  return `<div class="pick"><input class="f" list="invlist" placeholder="${S.archieEnCours ? 'Lecture d\'Archie en cours…' : 'N° de facture ou client…'}" value="${esc(v)}" onchange="A.choisir('${l.id}',this.value)">
    <input class="m" placeholder="Montant" value="${mt === '' ? '' : String(mt).replace('.', ',')}" onchange="A.montant('${l.id}',this.value)"></div>
    ${(l.props || []).length ? `<button class="link" onclick="A.pick('${l.id}',false)">Revenir à la proposition</button>` : ''}`;
}
const invLabel = (i) => `${i.ref} · ${i.client} · ${eur(i.reste)}`;
function choisir(id, val) {
  const ref = (val || '').split(' · ')[0].trim();
  const i = S.invoices.find((x) => x.ref === ref);
  const l = S.lines.find((x) => x.id === id);
  if (!i) { delete OVR[id]; toast('Facture introuvable parmi les factures ouvertes'); renderBody(); return; }
  OVR[id] = { uuid: i.uuid, space: i.space, ref: i.ref, client: i.client, label: invLabel(i), montant: Math.max(0, Math.min(resteAAffecter(l), i.reste)) };
  renderBody();
}
function montant(id, val) {
  const o = OVR[id]; if (!o) return;
  const v = lireMontant(val);
  if (v > 0) o.montant = v; else toast('Montant non compris : écrivez-le sous la forme 1234,56');
  renderBody();
}
/**
 * Pointage d'UNE ligne : le clic sur « Valider » suffit, sans fenêtre de confirmation (demande de Charles, 27/11/2026).
 * La fenêtre reste pour une sélection de plusieurs lignes (validerSel). Ce que le pointage va faire d'un écart est
 * indiqué sur la ligne elle-même, avant le clic (noteEcart).
 */
function validerUne(id) {
  if (S.sending || refusLectureSeule()) return;
  const l = S.lines.find((x) => x.id === id); if (!l) return;
  const P = propsFor(l).filter((p) => p.montant > 0);
  if (!P.length) return;
  envoyer([{ id, props: P.map((p) => ({ uuid: p.uuid, space: p.space, montant: p.montant })) }]);
}
/** Ce qu'il adviendra de la différence entre le virement et le montant proposé (affiché sous la proposition). */
function noteEcart(l) {
  const P = propsFor(l).filter((p) => p.montant > 0);
  if (!P.length || isOk(l) || isBusy(l)) return '';
  const d = Math.round((resteAAffecter(l) - P.reduce((x, p) => x + p.montant, 0)) * 100) / 100;
  if (d < -0.05) return `<div class="errmsg">Dépasse le virement de ${eur(-d)} : le pointage sera refusé.</div>`;
  if (d >= SEUIL_ECART) return `<div class="sub">Trop-perçu de <b>${eur(d)}</b> : sera enregistré comme avance du client.</div>`;
  if (Math.abs(d) >= 0.01) return `<div class="sub">Écart de ${eur(d)} : régularisation comptable, aucun message au client.</div>`;
  return '';
}

/* ---- Mis de côté */
function coteView() {
  let L = inTab('cote').filter(match);
  const mot = (l) => (l.refuse ? 'Refusé' : l.motif);
  if (FILT.cote) L = L.filter((l) => mot(l) === FILT.cote);
  L.sort((a, b) => (b.refuse ? 1 : 0) - (a.refuse ? 1 : 0) || a.date.localeCompare(b.date));
  if (!L.length) return `<div class="empty">Aucune ligne.</div>`;
  let h = `<table><thead><tr><th>Motif</th><th>Date</th><th class="num">Montant</th><th>Libellé</th><th>Banque</th><th class="num">Action</th></tr></thead><tbody>`;
  for (const l of L) {
    h += `<tr><td><span class="badge ${l.refuse ? 'b-refus' : 'b-cote'}">${esc(l.motif)}</span></td><td class="date">${dfr(l.date)}</td><td class="num strong">${eur(l.credit)}</td>
     <td><div class="lib" title="${esc(l.texte)}">${esc(l.texte)}</div></td><td class="sub">${esc(l.banque)}</td>
     <td class="num">${l.refuse ? `<button class="btn sm" onclick="A.remettre('${l.id}')">Remettre à traiter</button>` : ''}</td></tr>`;
  }
  return h + `</tbody></table>`;
}

/* ---- Déjà pointé */
function dejaView() {
  const L = inTab('deja').filter(match);
  // les virements pointés seulement en partie d'abord (repérés aussi après réouverture, grâce au texte enregistré)
  const partiel = (l) => (l.partiel || (l.detail || '').includes('ATTENTION :') ? 1 : 0);
  L.sort((a, b) => partiel(b) - partiel(a) || a.date.localeCompare(b.date));
  if (!L.length) return `<div class="empty">Aucune ligne.</div>`;
  let h = `<table><thead><tr><th>Origine</th><th>Date</th><th class="num">Montant</th><th>Virement</th><th>Pointé sur</th><th class="num"></th></tr></thead><tbody>`;
  for (const l of L) {
    const outil = l.origine === "Pointé par l'outil";
    h += `<tr><td><span class="badge ${outil ? 'b-outil' : 'b-archiem'}">${esc(l.origine)}</span>${partiel(l) ? '<div style="margin-top:4px"><span class="badge b-refus">Partiel</span></div>' : ''}</td><td class="date">${dfr(l.date)}</td><td class="num strong">${eur(l.credit)}</td>
      <td><div class="lib" title="${esc(l.texte)}">${esc(l.texte)}</div><div class="sub">${esc(l.banque)}</div></td><td class="prop">${esc(l.detail)}</td>
      <td class="num"><button class="link" onclick="A.annulerBox('${l.id}')" title="L'annulation d'un paiement se fait uniquement dans Archie">Comment annuler dans Archie ?</button></td></tr>`;
  }
  return h + `</tbody></table>`;
}

/* ---- filtres */
function chips() {
  const c = $('#chips'); if (!c) return;
  let opts = [], key = null;
  if (TAB === 'verif') {
    key = 'verif';
    const n = (p) => (p === 'Saisi dans Archie sans virement' ? S.orphelins.filter((o) => !o.vu).length
      : p === 'Avance à imputer' ? (S.avances || []).length : inTab('verif').filter((l) => l.probleme === p && !isOk(l)).length);
    opts = Object.keys(PB).map((p) => [p, n(p)]).filter((x) => x[1] > 0);
  }
  if (TAB === 'cote') { key = 'cote'; const m = {}; inTab('cote').forEach((l) => { const k = l.refuse ? 'Refusé' : l.motif; m[k] = (m[k] || 0) + 1; }); opts = Object.entries(m); }
  if (!key) { c.innerHTML = ''; return; }
  c.innerHTML = `<button class="chip ${!FILT[key] ? 'on' : ''}" onclick="A.filtre('${key}','')">Tout</button> ` +
    opts.map(([k, n]) => `<button class="chip ${FILT[key] === k ? 'on' : ''}" onclick="A.filtre('${key}',${jsq(k)})">${esc(k)} · ${n}</button>`).join(' ');
}

// ============================================================================ décisions (refus, vu, remise à traiter, annulation)
async function refuser(ids, motif) {
  const quand = new Date().toISOString();
  const rows = [];
  for (const id of ids) {
    if (id.startsWith('A')) { rows.push({ op_id: id, refus: true, motif: 'Vu', annulation_demandee: false, par: USER.id, par_email: USER.email, quand }); continue; }
    const l = S.lines.find((x) => x.id === id);
    if (!l || !['pret', 'verif'].includes(l.tab) || ['ok', 'envoi'].includes(act(l)?.resultat)) continue;
    rows.push({ op_id: id, refus: true, motif: motif || '', annulation_demandee: false, par: USER.id, par_email: USER.email, quand });
  }
  if (!rows.length) return false;
  const { error } = await sb.from('decisions').upsert(rows, { onConflict: 'op_id' });
  if (error) { toast(`Refus non enregistré : ${error.message}`); return false; }
  for (const r of rows) {
    if (r.op_id.startsWith('A')) {
      const o = S.orphelins.find((x) => x.id === r.op_id); if (o) o.vu = true;
      journal('vu', { op_id: r.op_id, facture: o?.facture, montant: o?.montant, resultat: 'Paiement Archie marqué comme vu' });
      continue;
    }
    const l = S.lines.find((x) => x.id === r.op_id);
    if (!l) continue;
    l.tab_origine = l.tab; l.tab = 'cote'; l.refuse = true; l.motif = 'Refusé' + (motif ? ` : ${motif}` : '');
    SEL.delete(l.id);
    journal('refus', { op_id: l.id, montant: l.credit, resultat: l.motif });
  }
  render();
  return true;
}
async function remettre(id) {
  const { error } = await sb.from('decisions').delete().eq('op_id', id);
  if (error) { toast(`Action impossible : ${error.message}`); return; }
  if (id.startsWith('A')) { const o = S.orphelins.find((x) => x.id === id); if (o) o.vu = false; render(); return; }
  const l = S.lines.find((x) => x.id === id);
  if (l && l.refuse) {
    l.tab = l.tab_origine || 'verif'; delete l.tab_origine; delete l.refuse; delete l.motif;
    journal('remise à traiter', { op_id: id, montant: l.credit, resultat: 'Ligne remise à traiter' });
  }
  render(); toast('Ligne remise à traiter');
}

// ============================================================================ fenêtres
function confirmBox(title, html, okLabel, fn) {
  $('#modal').innerHTML = `<h3>${title}</h3>${html}<div class="row"><button class="btn" onclick="A.fermer()">Annuler</button><button class="btn primary" id="mok">${okLabel}</button></div>`;
  $('#mok').onclick = () => { closeM(); fn(); };
  $('#mbg').classList.add('show');
}
function refuserBox(ids, what) {
  $('#modal').innerHTML = `<h3>Refuser ${esc(what)} ?</h3><p>La ligne part dans « Mis de côté ». Vous pourrez la remettre à traiter à tout moment.</p>
    <textarea id="motif" rows="2" placeholder="Motif (facultatif) : ex. remboursement, client à relancer…"></textarea>
    <div class="row"><button class="btn" onclick="A.fermer()">Annuler</button><button class="btn danger" id="mok">Refuser</button></div>`;
  $('#mok').onclick = async () => { const m = $('#motif').value.trim(); closeM(); if (await refuser(ids, m)) toast('Ligne(s) mise(s) de côté'); };
  $('#mbg').classList.add('show');
}
/**
 * Aide seulement : Archie ne permet pas d'annuler un paiement par l'API, donc l'outil ne propose aucune action d'annulation
 * (demande de Charles, 30/11/2026 : un bouton « Annuler » laissait croire à une action dans Archie).
 */
function annulerBox(id) {
  const l = S.lines.find((x) => x.id === id);
  $('#modal').innerHTML = `<h3>Annuler un pointage : à faire dans Archie</h3>
    <p>L'outil ne peut pas annuler un paiement : Archie ne le permet pas automatiquement. Pour l'annuler, dans Archie :</p>
    <div class="kv"><span>Virement</span><b>${eur(l.credit)} du ${dfr(l.date)}</b><span>Pointé sur</span><b>${esc(l.detail)}</b></div>
    <p>1. Ouvrez la facture, menu « Historique ».<br>2. Sur la ligne « Paiement », cliquez sur « … » puis annulez le paiement.<br>3. Revenez ici et cliquez sur « Actualiser » : la ligne reviendra dans « Prêt à pointer » ou « À vérifier ».</p>
    <div class="row"><button class="btn primary" onclick="A.fermer()">Fermer</button></div>`;
  $('#mbg').classList.add('show');
}
function closeM() {
  if (EMAIL_EN_COURS) return; // pas de fermeture pendant l'envoi d'un email (le résultat s'affiche dans la fenêtre)
  $('#mbg').classList.remove('show');
  const m = $('#modal'); m.className = 'modal'; m.dataset.cle = '';
}
// (Le bouton « Clôturer le relevé » a été retiré le 27/11/2026 à la demande de Charles : déposer un nouveau relevé
//  remplace déjà l'ancien. Le statut « clos » reste reconnu au chargement, au cas où un relevé le porterait.)
function remplirFactures() { $('#invlist').innerHTML = (S?.invoices || []).map((i) => `<option value="${esc(invLabel(i))}">`).join(''); }

// ============================================================================ actions exposées à l'écran
window.A = {
  connexion: () => vueConnexion(),
  choisirFichier: () => $('#fichier').click(),
  recharger: () => chargerReleve(),
  relire: () => { if (S?.status === 'ready' && !S.archieEnCours) analyser({ arrierePlan: true }); },
  onglet: (k) => { TAB = k; SEL = new Set(); render(); },
  tog: (id, on) => { on ? SEL.add(id) : SEL.delete(id); dock(); },
  togAll: (on) => { inTab('pret').filter(match).filter((l) => !isOk(l) && !isBusy(l)).forEach((l) => (on ? SEL.add(l.id) : SEL.delete(l.id))); renderBody(); },
  filtre: (k, v) => { FILT[k] = v; renderBody(); },
  pick: (id, on) => { if (on) PICK.add(id); else { PICK.delete(id); delete OVR[id]; } renderBody(); },
  relanceBox, historiqueBox, relanceMasse, envoyerMasse, envoiAuto,
  selRel: (g, on) => { if (on) selRel().add(g); else selRel().delete(g); majSel(); },
  selTout: (on) => { for (const c of aCocher()) if (on) selRel().add(c.group_uuid); else selRel().delete(c.group_uuid); renderBody(); },
  selAucun: () => { selRel().clear(); renderBody(); },
  masseCoche: (i, on) => { const x = S.masse?.L[i]; if (x) { x.coche = on; S.masse.confirmer = false; dessinMasse(); } },
  masseModele: (i, v) => { const x = S.masse?.L[i]; if (x) { x.code = v; S.masse.confirmer = false; dessinMasse(); } },
  masseOpt: (k, v) => { if (!S.masse) return; S.masse.opt[k] = v; S.masse.confirmer = false; if (typeof v === 'boolean') dessinMasse(); },
  voirPartis: () => { if (S) { S.voirPartis = !S.voirPartis; renderBody(); } },
  choisir, montant, validerUne, refuserBox, annulerBox, impMontant, imputerBox, emailAvance, emailVirement, voirEmail,
  emails: () => { TAB = 'emails'; SEL = new Set(); render(); chargerEmails(); },
  periode: (k) => { JE.periode = k; renderBody(); },
  periodeLibre: () => {
    JE.periode = 'libre'; JE.du = $('#je-du').value; JE.au = $('#je-au').value;
    if (JE.du && JE.au && JE.du > JE.au) [JE.du, JE.au] = [JE.au, JE.du]; // dates saisies à l'envers
    renderBody();
  },
  triEmails: () => { JE.tri = JE.tri === 'asc' ? 'desc' : 'asc'; renderBody(); },
  actualiserRelances, exclureBox, reintegrer, revoquer, enregistrerModele, validerModele,
  vueRelances: async (v) => {
    S.vueRelances = v; renderBody();
    if (v === 'textes') { try { await chargerModeles(); } catch (e) { toast(`Textes non chargés : ${e.message}`); } renderBody(); }
  },
  apercuClient: (cle) => { S.apercuClient = cle; for (const m of S.modeles || []) $(`#ap-${m.code}`).innerHTML = apercu(m); },
  apercuMaj: (code) => { const m = S.modeles.find((x) => x.code === code); $(`#ap-${code}`).innerHTML = apercu(m); },
  vu: (id) => refuser([id], ''),
  remettre,
  fermer: closeM,
};
$('#d-clear').addEventListener('click', () => { SEL = new Set(); renderBody(); });
$('#d-refuser').addEventListener('click', () => { const ids = [...SEL]; refuserBox(ids, `${ids.length} ligne(s)`); });
$('#d-valider').addEventListener('click', validerSel);
$('#b-deposer').addEventListener('click', () => $('#fichier').click());
$('#fichier').addEventListener('change', (e) => deposer(e.target.files[0]));
$('#b-reload').addEventListener('click', () => A.relire());
$('#b-excel').addEventListener('click', () => excelBox());
$('#b-emails').addEventListener('click', () => A.emails());
$('#b-out').addEventListener('click', async () => { await sb.auth.signOut(); courant = null; vueConnexion(); });
$('#mbg').addEventListener('click', (e) => { if (e.target.id === 'mbg') closeM(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeM(); });
// écriture en cours (pointage, imputation, enregistrement de l'analyse) : le navigateur demande confirmation avant de quitter
window.addEventListener('beforeunload', (e) => { if (S?.sending || S?.enregistrement) { e.preventDefault(); e.returnValue = ''; } });

// ============================================================================ démarrage
(async function demarrer() {
  if (!C.SUPABASE_URL || !C.SUPABASE_ANON_KEY || !window.supabase || !XLSX) return vueConfig();
  sb = window.supabase.createClient(C.SUPABASE_URL, C.SUPABASE_ANON_KEY, { auth: { persistSession: true, detectSessionInUrl: true } });
  window.sb = sb; // diagnostic depuis la console
  const { data } = await sb.auth.getSession();
  await afficher(data.session);
  sb.auth.onAuthStateChange((evt, session) => { if (evt === 'SIGNED_IN' || evt === 'SIGNED_OUT') afficher(session); });
})();
