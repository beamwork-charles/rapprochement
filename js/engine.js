// Rapprochement relevé bancaire <-> factures Archie — portage fidèle de src_reference/engine.py.
// Pur calcul : aucune écriture. Les dates sont des chaînes AAAA-MM-JJ.
import { unidecode } from './releve.js?v=20261222-12';

export const TOL = 0.05;
const TAG_RE = /\[RAPPRO:([0-9a-f]{10})\]/;

export const PROBLEMES = {
  confirmer: 'Facture à confirmer',
  partiel: 'Montant insuffisant',
  trop: 'Trop payé',
  doublon: 'Doublon possible',
  different: 'Montant différent',
  inconnu: 'Payeur inconnu',
  archie: 'Saisi dans Archie sans virement',
};
const MOTIFS_COTE = {
  'Remise CB': 'Remise carte bancaire', 'Titres-restaurant': 'Titres-restaurant',
  'Virement interne': 'Virement interne', 'Opération bancaire': 'Opération bancaire',
};

const S = (x) => (x === null || x === undefined ? '' : String(x));
export const norm = (t) => unidecode(S(t)).toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
const split = (s) => s.split(' ').filter(Boolean); // équivalent de str.split() sur une chaîne normalisée
const dn = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
const days = (a, b) => dn(a) - dn(b);
const addDays = (iso, n) => new Date((dn(iso) + n) * 86400000).toISOString().slice(0, 10);
const r2 = (x) => Math.round(x * 100) / 100;
/** Un virement ne paie pas une facture émise longtemps APRÈS lui (relevés historiques déposés le 12/12/2026 : un virement de
 *  juillet était proposé sur une facture du 29/11). Tolérance : facture émise au plus 7 jours après le virement (paiement
 *  d'avance d'une facture datée de fin de mois). Ne s'applique pas quand le libellé cite le n° de la facture. */
export const AVANCE_MAX_J = 7;
const emiseAvant = (i, l) => !i.date || days(i.date, l.date) <= AVANCE_MAX_J;

/** '2026-11-12T23:00:00' (UTC) -> date locale Paris '2026-11-13' */
const FMT_PARIS = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' });
export function parisDate(utc) {
  if (!utc) return null;
  const d = new Date(utc.slice(0, 19) + 'Z');
  return Number.isNaN(d.getTime()) ? null : FMT_PARIS.format(d);
}

export function categ(l) {
  const t = l.texte.toUpperCase();
  if (l.credit <= 0) return 'Débit';
  if (/CREDIT CARTE|REMISE CB/.test(t)) return 'Remise CB';
  if (/EDENRED|PLUXEE|UP COOP|BIMPL|SOD-TRD|NIT-TRD|CDJ-TRD|ERF-TRD|SWILE|CONECS/.test(t)) return 'Titres-restaurant';
  if (/THE BUREAU THEMIS|TRESORERIE INTERNE|REGUL SOLDE COMPTE|VIR SEPA THE BUREAU/.test(t)) return 'Virement interne';
  if (/^RETOUR |EUROPREL|ANN\.ECH|^GAB |IMPAYE|ANNUL COTIS|REMBOURSEMENT COTISATION|^FACTURE NUM/.test(t)) return 'Opération bancaire';
  if (/IPID EUROPE/.test(t) && l.credit < 1) return 'Opération bancaire';
  return 'Client';
}

/**
 * Références de factures dans un libellé : [préfixe ('FAC', 'FA02'… ou '?'), numéro sur 6 chiffres, année].
 * Écart volontaire avec engine.py (qui ne connaît que « 2026 ») : l'année est lue (2020-2039) et fait partie de la clé,
 * sinon plus aucune référence ne serait reconnue à partir des factures 2027, et FAC-2026-000123 se confondrait avec
 * FAC-2027-000123. Pour les factures 2026, le résultat est identique.
 */
export function refs(text) {
  const c = unidecode(text).toUpperCase().replace(/[\s\-_/.:]/g, '');
  const res = [];
  for (const m of c.matchAll(/(FAC|FACT(?:URE)?0([234])|FA0?([234])|0([234]))(20[23]\d)(\d{6}|\d{4}(?!\d))/g)) {
    const p = m[1] === 'FAC' ? 'FAC' : 'FA0' + (m[2] || m[3] || m[4]);
    res.push([p, m[6].padStart(6, '0'), m[5]]);
  }
  for (const m of c.matchAll(/(?<!\d)(20[23]\d)(\d{6})(?!\d)/g)) {
    if (!res.some((r) => r[1] === m[2] && r[2] === m[1])) res.push(['?', m[2], m[1]]);
  }
  const vus = new Set();
  return res.filter((r) => { const k = r.join('|'); if (vus.has(k)) return false; vus.add(k); return true; });
}

const STOP = new Set('SAS SARL SA SASU SCI EURL SC SELARL SELAS SNC LLC LTD LIMITED GMBH BV NV INC SPV SL SLP EI THE BUREAU FRANCE PARIS GROUPE GROUP CAPITAL PARTNERS INVEST INVESTMENT CONSEIL CONSULTING HOLDING FINANCE INTERNATIONAL EUROPE SOCIETE COMPAGNIE ET DE DU DES LA LE LES AND OF MONSIEUR MADAME MME M MR'.split(' '));
const FORMES = new Set(['SAS', 'SARL', 'SA', 'SASU', 'SCI', 'EURL', 'THE']);
/** Mots de métier ou de secteur partagés par des clients distincts (12/12/2026 : « EVI SJA AVOCATS » était proposé à
 *  REVEABILITY AVOCATS sur le seul mot AVOCATS). Ils restent dans le nom, mais ne suffisent plus seuls à reconnaître un client. */
const GENERIQUES = new Set(('AVOCAT AVOCATS NOTAIRE NOTAIRES CABINET ASSOCIES ASSOCIATES ADVISORY ADVISORS ADVISERS MANAGEMENT SERVICES '
  + 'SOLUTIONS PATRIMOINE IMMOBILIER IMMOBILIERE CORPORATION COMPANY EXECUTIVE CONSEILS CONSULTANTS FINANCIERE HOLDINGS '
  + 'TECHNOLOGIES TECHNOLOGY PRODUCTION PRODUCTIONS CONSTRUCTION COACHING PROPERTIES INVESTMENTS INVESTISSEMENT INVESTISSEMENTS '
  + 'STRATEGIE COMMERCIAL ECOMMERCE AGENCY AGENCE STUDIO STUDIOS VENTURES VENTURE SYSTEMES SYSTEMS PARTENAIRES GESTION').split(' '));
const distinctif = (t) => !STOP.has(t) && !GENERIQUES.has(t);
/** Test des mots qui peuvent reconnaître un nom : ses mots distinctifs ; à défaut (nom fait seulement de mots de métier,
 *  ex. IMMOBILIER COMMERCIAL CONSEIL), tous ses mots hors STOP comme avant. */
const motsUtiles = (toks) => (toks.some(distinctif) ? distinctif : (t) => !STOP.has(t));

export function core(name) {
  const allt = split(norm(name));
  let c = allt.filter((t) => !STOP.has(t) && t.length > 1).join(' ');
  if (c.length < 4) c = allt.filter((t) => !FORMES.has(t)).join(' ');
  return c;
}

export function variants(name) {
  if (!name) return [];
  const parts = [name, ...[...name.matchAll(/\(([^()]*)\)/g)].map((m) => m[1]), name.replace(/\([^()]*\)/g, ' ')];
  const out = [];
  for (const p of parts) {
    if (!split(norm(p)).some((t) => !STOP.has(t) && t.length > 1)) continue;
    const c = core(p);
    if (c.length >= 3 && !out.includes(c)) out.push(c);
  }
  return out;
}

function tokScore(c, btoks) {
  const toks = split(c).filter((t) => t.length >= 2).slice(0, 4);
  if (!toks.length) return 0;
  const bset = new Set(btoks);
  const found = (t) => {
    if (bset.has(t)) return 'exact';
    if (t.length < 4) return null;
    for (const b of btoks) {
      const n = Math.min(t.length, b.length);
      if (n >= 4 && t.slice(0, n) === b.slice(0, n)) return 'prefix' + n;
    }
    return null;
  };
  const res = new Map(toks.map((t) => [t, found(t)]));
  const f = toks.filter((t) => res.get(t));
  const strong = f.filter((t) => res.get(t) === 'exact' || +res.get(t).slice(6) >= 5);
  const utile = toks.length > 1 ? motsUtiles(toks) : distinctif; // un nom réduit à « CONSEILS » ne reconnaît rien
  if (f.length === toks.length) {
    if (toks.length > 1 && strong.some(utile)) return 100;
    if (toks.length === 1 && toks[0].length >= 5 && strong.length && distinctif(toks[0])) return 100;
  }
  const strong2 = strong.filter(utile);
  if (strong2.length && Math.max(...strong2.map((t) => t.length)) >= 7 && f.length * 2 >= toks.length) return 90;
  return 0;
}

// ---- fuzz.partial_ratio (sémantique rapidfuzz) : on n'a besoin que du test « >= 95 ».
function lcs(a, b) {
  const m = b.length; let prev = new Array(m + 1).fill(0), cur = new Array(m + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= m; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    [prev, cur] = [cur, prev];
  }
  return prev[m];
}
function partialAtLeast95Dir(s1, s2) { // s1 = aiguille (la plus courte)
  const n = s1.length, L = s2.length;
  if (!n || !L) return false;
  // Filtre exact : au plus E = floor(0.1 n) modifications ⇒ un des E+1 morceaux de s1 figure tel quel dans s2.
  const k = Math.floor(0.1 * n) + 1;
  let ok = false;
  for (let i = 0; i < k && !ok; i++) if (s2.includes(s1.slice(Math.floor(i * n / k), Math.floor((i + 1) * n / k)))) ok = true;
  if (!ok) return false;
  const win = [];
  for (let i = 1; i < n; i++) win.push(s2.slice(0, i));
  for (let i = 0; i + n <= L; i++) win.push(s2.slice(i, i + n));
  for (let i = Math.max(L - n + 1, 1); i < L; i++) win.push(s2.slice(i));
  for (const w of win) if (200 * lcs(s1, w) / (n + w.length) >= 95) return true;
  return false;
}
function partialAtLeast95(a, b) {
  if (a.length > b.length) [a, b] = [b, a];
  if (partialAtLeast95Dir(a, b)) return true;
  return a.length === b.length && partialAtLeast95Dir(b, a);
}

const cacheScore = new Map();
export function nameScore(vs, textNorm) {
  vs = Array.isArray(vs) ? vs : [vs];
  const cle = vs.join('\u0002') + '\u0001' + textNorm;
  if (cacheScore.has(cle)) return cacheScore.get(cle);
  const btoks = split(textNorm);
  let best = 0;
  for (const c of vs) {
    if (!c || c.length < 3) continue;
    const strict = split(c).filter((t) => !STOP.has(t) && t.length > 1).join(' ');
    let s = strict.length >= 8 && partialAtLeast95(strict, textNorm) ? 95 : 0;
    if (c.length < 5 && new RegExp('\\b' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b').test(textNorm)) s = 95;
    best = Math.max(best, s, tokScore(c, btoks));
  }
  if (cacheScore.size > 500000) cacheScore.clear();
  cacheScore.set(cle, best);
  return best;
}

function subsetExact(items, target, maxn = 6) {
  items = items.slice(0, 14);
  const lim = Math.min(maxn, items.length);
  for (let n = 1; n <= lim; n++) {
    const idx = [];
    const rec = (start) => {
      if (idx.length === n) {
        let s = 0; for (const i of idx) s += items[i][0];
        return Math.abs(s - target) <= TOL ? idx.map((i) => items[i][1]) : null;
      }
      for (let i = start; i < items.length; i++) { idx.push(i); const r = rec(i + 1); idx.pop(); if (r) return r; }
      return null;
    };
    const r = rec(0);
    if (r) return r;
  }
  return null;
}

export const fr = (x) => {
  const [e, d] = Math.abs(x).toFixed(2).split('.');
  return (x < 0 ? '-' : '') + e.replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ',' + d + ' €';
};

const byKey = (keyFn) => (a, b) => { const ka = keyFn(a), kb = keyFn(b); for (let i = 0; i < ka.length; i++) { if (ka[i] < kb[i]) return -1; if (ka[i] > kb[i]) return 1; } return 0; };

// ============================================================================ apprentissage (demande de Charles, 30/11/2026)
// Un virement associé à la main à un client (dans l'outil depuis « À vérifier », ou directement dans Archie) alors que son
// libellé ne citait ni la facture ni un nom reconnaissable du client : le mois suivant, un virement au libellé semblable
// (même « signature ») est associé au même client, avec le badge « Appris ».
const MOTS_BANQUE = new Set(('VIR VIREMENT VIRT VRT SEPA RECU RECUS EMIS EMISE DE DU DES LA LE LES ORDRE PAR POUR REF REFERENCE '
  + 'REFERENCES MOTIF NOTPROVIDED NOT PROVIDED INST INSTANTANE INSTANT PAIEMENT REGLEMENT VERSEMENT TRANSFER TRANSFERT PAYMENT '
  + 'FACTURE FACTURES FACT FAC FA INVOICE INV LOYER LOYERS REDEVANCE ABONNEMENT EUR EURO EUROS DATE BENEF BENEFICIAIRE CLIENT '
  + 'JANVIER FEVRIER MARS AVRIL MAI JUIN JUILLET AOUT SEPTEMBRE OCTOBRE NOVEMBRE DECEMBRE JAN FEV FEB MAR AVR APR JUN JUIL JUL '
  + 'AOU AUG SEP SEPT OCT NOV DEC THE BUREAU SAS SARL SA SASU SCI EURL SELARL SELAS SNC LLC LLP LTD LIMITED GMBH BV NV INC').split(' '));
/** Signature d'un libellé : ses mots sans chiffres, ni mots bancaires, ni mois, ni formes juridiques (ex. « JUMP SOLUTIONS FRANCE »). */
export function signature(texte) {
  return [...new Set(split(norm(texte)).filter((t) => t.length > 1 && !/\d/.test(t) && !MOTS_BANQUE.has(t)))];
}
/** Deux signatures désignent le même payeur : mêmes mots à 80 %, ou l'ancienne entièrement contenue dans la nouvelle. */
function signaturesProches(a, b) {
  if (!a.length || !b.length) return false;
  const B = new Set(b), communs = a.filter((t) => B.has(t)).length;
  if (communs / new Set([...a, ...b]).size >= 0.8) return true;
  return communs === a.length && a.join('').length >= 8;
}
/**
 * Associations apprises à partir de l'historique : [{ texte, refs: ['FA03-2026-000736'…], client?, date, par }].
 * Seules comptent celles que le moteur n'aurait pas trouvées seul (ni numéro de la facture, ni nom du client dans le libellé).
 */
function apprendre(historique, byKeyMap) {
  const out = [];
  for (const h of historique || []) {
    const sig = signature(h.texte || '');
    if (!sig.length || sig.join('').length < 5) continue; // signature trop pauvre (« SCI », un prénom…) : rien à apprendre
    const factures = (h.refs || []).flatMap((r) => refs(r)).map(([p, n, a]) => byKeyMap.get(p + '|' + n + '|' + a)).filter(Boolean);
    const client = factures[0]?.client || h.client || '';
    const c = factures[0]?.core || core(client);
    if (!c) continue;
    const tn = norm(h.texte || '');
    if (nameScore(factures[0]?.vars || variants(client), tn) >= 88) continue; // le nom suffisait : rien d'appris
    const cles = new Set(refs(h.texte || '').map((r) => r.slice(1).join('|')));
    if (factures.some((i) => i.key && cles.has(i.key[1] + '|' + i.key[2]))) continue; // le numéro de facture suffisait
    out.push({ sig, core: c, client, date: h.date || null, par: h.par || null });
  }
  return out;
}

// ============================================================================ analyse
/**
 * Pointages de l'outil annulés dans Archie (constat du 22/12/2026) : l'API renvoie encore un paiement annulé, toujours
 * « succeeded ». On ne peut pas dire en général LEQUEL est annulé (Archie garde aussi d'anciens paiements annulés puis ressaisis),
 * donc on ne conclut que pour un paiement posé par l'outil (repère [RAPPRO:…]) et seulement si c'est sans ambiguïté :
 *  - la facture affiche encore au moins ce montant à régler (reste dû ≥ paiement),
 *  - et les autres paiements de la facture couvrent déjà tout ce qui est réglé (TTC − reste dû).
 * Le virement redevient alors à traiter.
 * @returns Set des uuid de paiements à ignorer
 */
export function paiementsAnnules(pay, inv) {
  const factures = new Map(inv.map((i) => [i.uuid, i]));
  const parFacture = new Map();
  for (const p of pay) {
    if (p.status !== 'succeeded' || !p.facture_uuid) continue;
    if (!parFacture.has(p.facture_uuid)) parFacture.set(p.facture_uuid, []);
    parFacture.get(p.facture_uuid).push(p);
  }
  const annules = new Set();
  for (const [uuid, ps] of parFacture) {
    const i = factures.get(uuid);
    if (!i || i.ttc == null || i.state === 'draft') continue;
    const reste = Number(i.reste || 0), regle = r2(Number(i.ttc) - reste);
    const outil = ps.filter((p) => /\[RAPPRO:/.test(p.note || ''));
    if (!outil.length) continue;
    const autres = r2(ps.filter((p) => !outil.includes(p)).reduce((s, p) => s + Number(p.montant || 0), 0));
    if (autres > regle + 0.01) continue; // ambigu : un autre paiement en trop pourrait être celui qui est annulé
    let total = r2(autres + outil.reduce((s, p) => s + Number(p.montant || 0), 0));
    for (const p of [...outil].sort((a, b) => (b.saisi || '').localeCompare(a.saisi || ''))) {
      if (total <= regle + 0.01) break;
      if (Number(p.montant || 0) > reste + 0.01) continue; // la facture n'affiche pas ce montant à régler : on ne conclut pas
      annules.add(p.uuid); total = r2(total - Number(p.montant || 0));
    }
  }
  return annules;
}

/**
 * @param bank       lignes du relevé (lireReleve)
 * @param inv        factures Archie (fonction archie-donnees)
 * @param pay        paiements Archie
 * @param decisions  { op_id: { refus, motif, annulation_demandee } }
 * @param historique virements déjà associés à la main (voir apprendre) : sert à reconnaître le même payeur le mois suivant
 * @returns { lines, orphelins, invoices }
 */
export function run(bank, inv, pay, decisions, historique = []) {
  for (const i of inv) {
    const m = (i.ref || '').match(/^(FAC|FA0\d)-(20\d{2})-(\d+)/);
    i.key = m ? [m[1], m[3].padStart(6, '0'), m[2]] : null; // préfixe, numéro, année
    i.reste_cur = i.reste;
    i.core = core(i.client);
    i.vars = variants(i.client);
    i.core_mgr = i.manager ? core(i.manager) : '';
  }
  const byKeyMap = new Map(), byNum = new Map();
  for (const i of inv) if (i.key) byKeyMap.set(i.key.join('|'), i);
  const cleNum = (num, annee) => annee + '|' + num;
  for (const i of inv) if (i.key) { const k = cleNum(i.key[1], i.key[2]); if (!byNum.has(k)) byNum.set(k, []); byNum.get(k).push(i); }
  const invByUuid = new Map(inv.map((i) => [i.uuid, i]));
  const appris = apprendre(historique, byKeyMap);
  const dateFr = (d) => (d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '');

  const lines = bank.filter((l) => l.credit > 0).map((l) => ({ ...l }));
  for (const l of lines) { l.cat = categ(l); l.norm = norm(l.texte); l.refs = refs(l.texte); l.props = []; l.tab = null; }
  const clients = lines.filter((l) => l.cat === 'Client');

  // ---- paiements Archie utilisables
  // (ajout étape 4 : les imputations d'avance [AVANCE:…] ne correspondent à aucun virement du relevé)
  const annules = paiementsAnnules(pay, inv);
  const ex = pay.filter((p) => p.status === 'succeeded' && !annules.has(p.uuid) && !['credit-note', 'invoice'].includes(p.compte) && !(p.note || '').includes('[AVANCE:'));
  for (const p of ex) { p.used = false; p.d = parisDate(p.date); const m = TAG_RE.exec(p.note || ''); p.tag = m ? m[1] : null; }

  // ---- 0. lignes déjà pointées par l'outil (repère dans la note du paiement)
  const tagged = new Map();
  for (const p of ex) if (p.tag) { if (!tagged.has(p.tag)) tagged.set(p.tag, []); tagged.get(p.tag).push(p); }
  for (const l of clients) {
    if (tagged.has(l.id)) {
      const ps = tagged.get(l.id);
      for (const p of ps) p.used = true;
      l.tab = 'deja'; l.origine = "Pointé par l'outil"; l.deja = ps;
    }
  }

  // ---- 1. lignes déjà pointées à la main dans Archie
  const payCore = (p) => (p._vars ??= variants(p.client));
  const linked = (p, l) => {
    if (p.facture) {
      const m = p.facture.match(/^(FAC|FA0\d)-(\d{4})-(\d+)/);
      if (m) {
        const num = m[3].padStart(6, '0');
        for (const [a, b, annee] of l.refs) if (b === num && annee === m[2] && (a === '?' || a === m[1])) return true;
      }
    }
    return nameScore(payCore(p), l.norm) >= 90;
  };
  // Passe « b » (ajout du 10/12/2026) : paiement saisi à la main que ni le numéro ni le nom ne relient au virement.
  // Elle ne passe qu'après la passe 1, pour ne jamais prendre un paiement qu'un autre virement cite directement.
  //  - sigle : « VIR DE 61,80EUR IICS » pour INVESTISSEMENT, IMMOBILIER, CONSEIL ET STRATEGIE ;
  //  - facture citée déjà soldée, paiement saisi sur une autre facture du même client, du même groupe ou du même
  //    représentant : « SERENITINE DOM HIV 2026 000927 » (FAC-927 = loyer SERENITINE, déjà payé) saisi sur FAC-928 HIVERNA.
  const SANS_SIGLE = new Set('ET DE DU DES D L LA LE LES AND OF EN A AU AUX'.split(' '));
  const sigleDe = (nom) => {
    const t = split(norm(nom)).filter((x) => !SANS_SIGLE.has(x) && !FORMES.has(x));
    const s = t.map((x) => x[0]).join('');
    return t.length >= 3 && t.length <= 6 && !STOP.has(s) && !MOTS_BANQUE.has(s) ? s : '';
  };
  const parSigle = (p, l) => { const s = (p._sigle ??= sigleDe(p.client)); return Boolean(s) && split(l.norm).includes(s); };
  // factures citées par le libellé, comme à l'étape 2 : un numéro sans préfixe (« 2026 000927 ») existe souvent dans
  // plusieurs bâtiments (FAC-, FA02-, FA03-…) ; on garde celle dont le client est nommé, sinon aucune
  const citees = (l) => l.refs.flatMap(([a, n, an]) => {
    if (a !== '?') return [byKeyMap.get([a, n, an].join('|'))].filter(Boolean);
    const c = byNum.get(cleNum(n, an)) || [];
    if (c.length <= 1) return c;
    const c2 = c.filter((i) => nameScore(i.vars, l.norm) >= 88);
    return c2.length === 1 ? c2 : [];
  });
  const parFactureCitee = (p, l) => {
    const cit = citees(l);
    if (!cit.length || cit.some((i) => i.reste > TOL)) return false; // une facture citée reste due : c'est elle qu'il faut pointer
    const fp = p.facture_uuid ? invByUuid.get(p.facture_uuid) : null;
    const pc = norm(p.client), pm = norm(fp?.manager || ''), pg = fp?.group_uuid || null;
    return cit.some((i) => norm(i.client) === pc || (pg && i.group_uuid === pg) || (pm.length >= 5 && norm(i.manager || '') === pm));
  };
  for (const passe of [1, 'b', 2]) {
    const ordre = [...clients].sort(byKey((x) => [x.refs.length ? 0 : 1, x.date]));
    for (const l of ordre) {
      if (l.tab) continue;
      const cand = ex.filter((p) => !p.used && p.d && Math.abs(days(p.d, l.date)) <= 12);
      if (!cand.length) continue;
      let hit = null;
      if (passe === 1) {
        const lk = cand.filter((p) => linked(p, l)).sort(byKey((p) => [Math.abs(days(p.d, l.date))]));
        for (const p of lk) if (Math.abs(p.montant - l.credit) <= TOL) { hit = [p]; break; }
        if (!hit && lk.length) hit = subsetExact(lk.map((p) => [p.montant, p]), l.credit);
        if (!hit) {
          const btok = new Set(split(l.norm));
          for (const p of [...cand].sort(byKey((p) => [Math.abs(days(p.d, l.date))]))) {
            if (Math.abs(p.montant - l.credit) > TOL || Math.abs(days(p.d, l.date)) > 7) continue;
            const ptoks = payCore(p).flatMap((v) => split(v)).filter((t) => t.length >= 3);
            const ptok = new Set(ptoks.filter(motsUtiles(ptoks)));
            if ([...ptok].some((t) => btok.has(t))) { hit = [p]; break; }
          }
        }
      } else if (passe === 'b') {
        const proches = cand.filter((p) => Math.abs(p.montant - l.credit) <= TOL && (parSigle(p, l) || parFactureCitee(p, l)))
          .sort(byKey((p) => [Math.abs(days(p.d, l.date))]));
        if (proches.length) hit = [proches[0]];
      } else {
        const win = l.credit >= 150 ? 5 : 2;
        const same = cand.filter((p) => Math.abs(p.montant - l.credit) <= TOL && Math.abs(days(p.d, l.date)) <= win);
        const twins = clients.filter((x) => !x.tab && Math.abs(x.credit - l.credit) <= TOL && Math.abs(days(x.date, l.date)) <= Math.max(win * 2, 6));
        if (same.length === 1 && twins.length === 1) hit = same;
      }
      if (hit) {
        for (const p of hit) p.used = true;
        l.tab = 'deja';
        l.origine = hit.some((p) => (p.note || '').includes('RAPPRO')) ? "Pointé par l'outil" : 'Saisi dans Archie';
        l.deja = hit;
      }
    }
  }
  for (const l of lines) {
    if (l.tab === 'deja') {
      l.detail = l.deja.map((p) => `${p.facture || 'paiement non affecté'} · ${fr(p.montant)} · le ${p.saisi.slice(8, 10)}/${p.saisi.slice(5, 7)}/${p.saisi.slice(0, 4)}`).join(' ; ');
      l.paiements_archie = l.deja.map((p) => ({ uuid: p.uuid, facture: p.facture, montant: p.montant }));
      delete l.deja;
    }
  }

  // ---- 2. rapprochement des virements restants
  const add = (l, i, montant, comment = '') => {
    montant = r2(montant);
    l.props.push({
      uuid: i.uuid, space: i.space, ref: i.ref, client: i.client, site: i.site, ttc: i.ttc,
      reste_avant: r2(i.reste_cur), montant, reste_apres: r2(i.reste_cur - montant), commentaire: comment,
    });
    i.reste_cur = r2(i.reste_cur - montant);
  };
  const allocate = (l, invs) => {
    invs = [...invs].sort(byKey((i) => [i.date, i.ref || '']));
    const tot = r2(invs.reduce((s, i) => s + i.reste_cur, 0));
    const A = l.credit;
    if (Math.abs(A - tot) <= TOL) { for (const i of invs) add(l, i, i.reste_cur); return ['ok', 0]; }
    if (A < tot) {
      let rest = A;
      for (const i of invs) { if (rest <= TOL) break; const m = Math.min(rest, i.reste_cur); add(l, i, m); rest -= m; }
      return ['partiel', r2(A - tot)];
    }
    const surplus = r2(A - tot);
    const cores = new Set(invs.map((i) => i.core));
    const dans = new Set(invs);
    const others = inv.filter((i) => i.reste_cur > TOL && !dans.has(i) && cores.has(i.core) && ['open', 'partially_paid'].includes(i.state));
    const sub = subsetExact([...others].sort(byKey((i) => [i.date])).map((i) => [i.reste_cur, i]), surplus);
    for (const i of invs) add(l, i, i.reste_cur);
    if (sub) { for (const i of sub) add(l, i, i.reste_cur, 'non citée dans le libellé'); return ['surplus', 0]; }
    return ['trop', surplus];
  };
  const setVerif = (l, kind, ecart, texte) => { l.tab = 'verif'; l.probleme = PROBLEMES[kind]; l.ecart = ecart; l.detail = texte; };
  // Client reconnu (nom ou libellé appris) mais montant sans correspondance exacte (demande de Charles, 10/12/2026 : des clients
  // paient régulièrement un peu moins ou un peu plus) : le virement est proposé sur les factures les plus anciennes. S'il manque
  // de l'argent, le reste sera réclamé au client ; s'il y en a trop, l'excédent deviendra une avance. Un excédent supérieur au
  // montant dû n'est pas proposé : le virement visait sans doute autre chose (« Montant différent », à regarder).
  const repartir = (l, cinv, origine) => {
    const A = l.credit, tot = r2(cinv.reduce((s, i) => s + i.reste_cur, 0));
    if (!cinv.length || (A > tot && A - tot > tot)) return false;
    const [res, gap] = allocate(l, cinv);
    if (res === 'partiel') setVerif(l, 'partiel', gap, `${origine} : virement de ${fr(A)} pour ${fr(tot)} dus, affecté aux factures les plus anciennes : il restera ${fr(-gap)} à réclamer`);
    else if (res === 'trop') setVerif(l, 'trop', gap, `${origine} : factures ouvertes (${fr(tot)}) soldées, ${fr(gap)} reçus en trop gardés en avance`);
    else if (res === 'surplus') setVerif(l, 'confirmer', 0, `${origine} : le surplus du virement solde exactement d'autres factures plus récentes du même client`);
    else { l.tab = 'pret'; l.regle = `${origine} : montant exact`; }
    return true;
  };

  // N° cité appartenant à un client que le libellé ne nomme pas, alors qu'il nomme un AUTRE client (constat du 22/12/2026) :
  // mauvais préfixe de bâtiment (« SAMUEL GAILLARD FAC 2026 001021 » pour FA02-2026-001021, proposé à FUTUR PARFAIT) ou n° tronqué
  // (« GEM CAPITAL … FAC20260010 »). Le virement n'est alors jamais « Prêt à pointer » : il passe en « Facture à confirmer ».
  // Un payeur d'une autre entité mais du même groupe ou du même représentant (SERENITINE / HIVERNA) n'est pas un conflit.
  const nomme = (i, l) => nameScore(i.vars, l.norm) >= 88 || (split(i.core_mgr).length >= 2 && nameScore(i.core_mgr, l.norm) >= 88);
  // nom tronqué par la banque (« HELIOS INVESTMENT PARTNE ») : un mot distinctif du client cité suffit à écarter le conflit
  const enPartie = (i, l) => { const mots = split(l.norm); return i.vars.some((v) => split(v).some((t) => t.length >= 4 && distinctif(t) && mots.includes(t))); };
  const clientNomme = (l, citeesL) => {
    if (citeesL.some((i) => nomme(i, l) || enPartie(i, l))) return null;
    const lie = (i) => citeesL.some((c) => c.core === i.core || (c.group_uuid && c.group_uuid === i.group_uuid) || (c.core_mgr && c.core_mgr === i.core_mgr));
    const L = inv.filter((i) => i.reste_cur > TOL && i.state !== 'draft' && emiseAvant(i, l) && !lie(i) && nameScore(i.vars, l.norm) >= 88);
    if (!L.length) return null;
    const cles = new Set(l.refs.map(([, n, an]) => cleNum(n, an)));
    const memeNumero = L.filter((i) => i.key && cles.has(cleNum(i.key[1], i.key[2])));
    const exact = L.filter((i) => Math.abs(i.reste_cur - l.credit) <= TOL).sort(byKey((i) => [memeNumero.includes(i) ? 0 : 1, i.date]));
    const seul = new Set(exact.map((i) => i.core)).size === 1 || memeNumero.includes(exact[0]); // deux clients possibles : on ne devine pas
    return { client: (exact[0] || memeNumero[0] || L[0]).client, facture: exact.length && seul ? exact[0] : null };
  };

  const aRepartir = []; // traités après tous les montants exacts, pour ne jamais leur prendre une facture
  const order = clients.filter((l) => !l.tab).sort(byKey((x) => [x.refs.length ? 0 : 1, x.date, -x.credit]));
  for (const l of order) {
    const A = l.credit;
    let found = [];
    for (const [p, n, annee] of l.refs) {
      if (p !== '?') {
        const i = byKeyMap.get(p + '|' + n + '|' + annee);
        if (i) found.push(i);
      } else {
        let c = byNum.get(cleNum(n, annee)) || [];
        if (c.length > 1) {
          let c2 = c.filter((i) => nameScore(i.vars, l.norm) >= 88);
          if (!c2.length) c2 = c.filter((i) => Math.abs(i.reste_cur - A) <= TOL);
          c = c2.length === 1 ? c2 : [];
        }
        if (c.length === 1) found.push(c[0]);
      }
    }
    found = [...new Set(found)];
    if (found.length) {
      const openf = found.filter((i) => i.reste_cur > TOL && i.state !== 'draft');
      const closed = found.filter((i) => !openf.includes(i));
      const autre = clientNomme(l, found);
      const alerte = autre ? `N° ${found.map((i) => i.ref).join(', ')} cité : facture de ${found[0].client}, mais le virement semble venir de ${autre.client}` : '';
      if (autre?.facture) {
        add(l, autre.facture, Math.min(A, autre.facture.reste_cur));
        setVerif(l, 'confirmer', 0, `${alerte}, qui doit exactement ce montant sur ${autre.facture.ref} : c'est elle qui est proposée`);
        continue;
      }
      if (openf.length) {
        const [res, gap] = allocate(l, openf);
        if (res === 'ok') { l.tab = 'pret'; l.regle = 'N° de facture dans le libellé'; }
        else if (res === 'partiel') setVerif(l, 'partiel', gap, `Virement de ${fr(A)} pour ${fr(A - gap)} dus : pointer le montant reçu, il restera ${fr(-gap)} à réclamer`);
        else if (res === 'trop') {
          const note = closed.length ? ' · déjà soldée : ' + closed.map((i) => i.ref).join(', ') : '';
          setVerif(l, 'trop', gap, `Facture soldée, ${fr(gap)} reçus en trop à affecter ou rembourser${note}`);
        } else setVerif(l, 'confirmer', 0, "Le surplus du virement solde exactement d'autres factures du même client, non citées dans le libellé");
      } else {
        setVerif(l, 'doublon', A, 'Facture déjà payée dans Archie : ' + closed.map((i) => `${i.ref}`).join(', ') + ' — vérifier le paiement saisi');
      }
      if (autre) { // montant sans correspondance exacte chez le client nommé : la proposition reste, mais jamais « prête »
        if (l.tab === 'pret') { delete l.regle; setVerif(l, 'confirmer', 0, `${alerte} : à vérifier avant de valider`); } else l.detail = `${alerte}. ${l.detail}`;
      }
      continue;
    }
    const scored = new Map();
    for (const i of inv) {
      if (i.reste_cur <= TOL || i.state === 'draft') continue;
      const s = Math.max(nameScore(i.vars, l.norm), split(i.core_mgr).length >= 2 ? nameScore(i.core_mgr, l.norm) - 5 : 0);
      if (s >= 88) { if (!scored.has(i.core)) scored.set(i.core, []); scored.get(i.core).push([s, i]); }
    }
    if (scored.size) {
      let best = null, bestS = -Infinity;
      for (const v of scored.values()) { const m = Math.max(...v.map(([s]) => s)); if (m > bestS) { bestS = m; best = v; } }
      let base = best.filter(([, i]) => i.date <= l.date).map(([, i]) => i);
      if (!base.length) base = best.map(([, i]) => i).filter((i) => emiseAvant(i, l));
      if (!base.length) {
        const plusAncienne = best.map(([, i]) => i).sort(byKey((i) => [i.date]))[0];
        setVerif(l, 'inconnu', A, `${plusAncienne.client} : aucune facture ouverte émise avant ce virement (la plus ancienne, ${plusAncienne.ref}, date du ${dateFr(plusAncienne.date)}) — sans doute une facture déjà réglée dans Archie`);
        continue;
      }
      const cinv = [...base].sort(byKey((i) => [i.date]));
      const exact = cinv.filter((i) => Math.abs(i.reste_cur - A) <= TOL);
      if (exact.length) {
        add(l, exact[0], A);
        if (exact.length === 1) { l.tab = 'pret'; l.regle = 'Nom du client et montant exact'; }
        else setVerif(l, 'confirmer', 0, `${exact.length} factures ouvertes du même montant pour ce client : la plus ancienne est proposée`);
        continue;
      }
      const sub = subsetExact(cinv.map((i) => [i.reste_cur, i]), A);
      if (sub) {
        for (const i of sub) add(l, i, i.reste_cur);
        l.tab = 'pret';
        l.regle = sub.length > 1 ? `Nom du client, ${sub.length} factures réglées par un seul virement` : 'Nom du client et montant exact';
        continue;
      }
      aRepartir.push([l, cinv, `${cinv[0].client} (nom reconnu)`]);
      const tot = r2(cinv.reduce((s, i) => s + i.reste_cur, 0));
      setVerif(l, 'different', r2(A - tot), `${cinv[0].client} : ${cinv.length} facture(s) ouverte(s) pour ${fr(tot)} (` + cinv.slice(0, 5).map((i) => `${i.ref} ${fr(i.reste_cur)}`).join(', ') + ')');
      continue;
    }
    // libellé déjà associé à la main à un client (un seul client possible, sinon on ne devine pas)
    const sigL = signature(l.texte);
    const vus = appris.filter((a) => signaturesProches(a.sig, sigL));
    const coresAppris = [...new Set(vus.map((a) => a.core))];
    if (coresAppris.length === 1) {
      const a = vus.sort((x, y) => String(y.date || '').localeCompare(String(x.date || '')))[0];
      const quand = a.date ? ` le ${dateFr(a.date)}` : '';
      l.appris = { client: a.client, date: a.date, par: a.par };
      const cinv = inv.filter((i) => i.core === a.core && i.reste_cur > TOL && i.state !== 'draft' && emiseAvant(i, l)).sort(byKey((i) => [i.date]));
      const exact = cinv.filter((i) => Math.abs(i.reste_cur - A) <= TOL);
      const sub = exact.length ? null : subsetExact(cinv.map((i) => [i.reste_cur, i]), A);
      if (exact.length === 1 || sub) {
        for (const i of exact.length ? exact : sub) add(l, i, i.reste_cur);
        l.tab = 'pret'; l.regle = `Libellé appris : associé à la main${quand} à ${a.client}`;
        continue;
      }
      if (exact.length > 1) {
        add(l, exact[0], A);
        setVerif(l, 'confirmer', 0, `Libellé appris (${a.client}${quand}) : ${exact.length} factures ouvertes du même montant, la plus ancienne est proposée`);
        continue;
      }
      if (cinv.length) {
        aRepartir.push([l, cinv, `Libellé appris (${a.client}${quand})`]);
        const tot = r2(cinv.reduce((s, i) => s + i.reste_cur, 0));
        setVerif(l, 'different', r2(A - tot), `Libellé appris (${a.client}${quand}) : ${cinv.length} facture(s) ouverte(s) pour ${fr(tot)} (` + cinv.slice(0, 5).map((i) => `${i.ref} ${fr(i.reste_cur)}`).join(', ') + ')');
        continue;
      }
    }
    const same = inv.filter((i) => i.reste_cur > TOL && i.state !== 'draft' && Math.abs(i.reste_cur - A) <= TOL && i.date <= l.date);
    if (same.length === 1) {
      add(l, same[0], A);
      setVerif(l, 'confirmer', 0, `Même montant que ${same[0].ref} (${same[0].client}), mais le nom du payeur ne correspond pas`);
      continue;
    }
    setVerif(l, 'inconnu', A, same.length ? `Aucune facture ouverte ne correspond (${same.length} facture(s) du même montant)` : 'Aucune facture ouverte ne correspond');
  }

  for (const [l, cinv, origine] of aRepartir) repartir(l, cinv.filter((i) => i.reste_cur > TOL), origine); // sinon « Montant différent » reste

  for (const l of lines) if (l.cat !== 'Client') { l.tab = 'cote'; l.motif = MOTIFS_COTE[l.cat]; l.detail = ''; }

  // ---- 3. refus des utilisateurs
  for (const l of lines) {
    const d = decisions[l.id];
    if (d && d.refus && (l.tab === 'pret' || l.tab === 'verif')) {
      for (const p of l.props) { const i = invByUuid.get(p.uuid); if (i) i.reste_cur += p.montant; }
      l.tab_origine = l.tab; l.tab = 'cote';
      l.motif = 'Refusé' + (d.motif ? ` : ${d.motif}` : '');
      l.refuse = true;
    }
  }

  // ---- 4. paiements Archie sans virement dans la période du relevé
  const cdates = clients.map((l) => l.date).sort();
  const orphelins = [];
  if (cdates.length) {
    const dmin = cdates[0], dmax = cdates[cdates.length - 1], dmin2 = addDays(dmin, 2);
    const cnt = new Map();
    for (const p of ex) if (p.facture) cnt.set(p.facture, (cnt.get(p.facture) || 0) + 1);
    for (const p of ex) {
      if (p.used || !p.d || p.d < dmin2 || p.d > dmax) continue;
      let obs = 'Aucun virement correspondant dans le relevé';
      if (p.facture && cnt.get(p.facture) > 1) obs = `Facture payée ${cnt.get(p.facture)} fois dans Archie : doublon probable`;
      const oid = 'A' + p.uuid.replace(/-/g, '').slice(0, 9);
      const d = decisions[oid];
      orphelins.push({ id: oid, date: p.d, montant: p.montant, facture: p.facture || '—', client: p.client, site: p.site, saisi: p.saisi, detail: obs, vu: Boolean(d && d.refus) });
    }
  }
  return { lines, orphelins, invoices: inv };
}
