// Onglet CA du tableau de bord (demande de Caroline, 14/12/2026) : le réel au jour le jour et l'estimé des mois à venir,
// tirés d'Archie. Fonctions pures, sans accès réseau.
//   Réel : factures moins avoirs, HT, dépôts de garantie exclus, chaque ligne rangée dans le(s) mois qu'elle couvre (au prorata des jours).
//   Facturé du mois : factures datées du mois moins avoirs datés du mois (la vue comptable de Patrick).
//   Reste à facturer / estimé : abonnements en cours et à venir (prix de la grille, remise et sa date de fin), moins ce qui est déjà
//   facturé pour ce client et ce mois (les loyers facturés à la main, sans lien avec l'abonnement, sont ainsi comptés une seule fois).
//   CA additionnel : jamais estimé (seulement le facturé) ; la moyenne des 3 derniers mois reste calculée mais n'est plus affichée.
import { BATIMENTS, categorie, prixNetAu } from './occupation.js?v=20261214-1';

export const REGLE_CA = 5; // version du calcul : un instantané plus ancien est recalculé (5 : reste à facturer du mois en cours rangé dans les natures qui manquent ; 4 : catégorie EVENT des produits Archie, CA payé ; 3 : événements reconnus au libellé ; 2 : « De … à … », espaces dans les dates, avoirs par type de ligne, frais d'installation en ligne libre)
export const DEBUT_LECTURE = '2025-09-01'; // factures lues depuis cette date : certains loyers de 2026 sont facturés des mois à l'avance (CAPGEMINI : janvier facturé le 31/10/2025)
export const PREMIER_MOIS = '2026-01';
export const HORIZON_MOIS = 12;
export const NATURES = [
  ['bureaux', 'Bureaux', 'abo'], ['coresidents', 'Co-résidents', 'abo'], ['itinerants', 'Itinérants', 'abo'],
  ['parking', 'Parking', 'abo'], ['domiciliation', 'Domiciliation', 'abo'], ['autres', 'Autres abonnements', 'abo'],
  ['salles', 'Salles de réunion', 'add'], ['evenements', 'Événements', 'add'], ['services', 'Services et fournitures', 'add'],
  ['impressions', 'Impressions', 'add'], ['frais', "Frais d'installation", 'add'], ['autres_fact', 'Autres facturations', 'add'],
];
const ABO = new Set(NATURES.filter((n) => n[2] === 'abo').map((n) => n[0]));
const RE_LOYER = /r[ée]sident|plateau|itin[ée]rant|domicil|parking/i;
// Les événements sont facturés en « achat » : la catégorie du produit Archie fait foi (« EVENT », comme le classeur de Caroline ; demande de Charles, 14/12/2026).
// Sans produit connu (ligne libre, ancienne lecture), on les reconnaît au libellé ; les travaux restent en « Services et fournitures ».
export const LECTURE_CA = 2; // version de la lecture d'Archie : une lecture plus ancienne est refaite en entier (2 : produit de chaque ligne)
const RE_EVENEMENT = /privatisation|conf[ée]rence\s*room|cocktail|traiteur|d[ée]jeuner|d[iî]ner|after[\s-]*work|personnel\s+(?:à|a)\s+disposition|vestiaire|soir[ée]e|[ée]v[ée]nement|brunch|buffet|open\s*bar|boissons?|champagne|fromages|the\s+caf[ée]|the\s+comptoir/i;
const RE_PAS_EVENEMENT = /travaux|peinture|remise\s+en\s+[ée]tat|nettoyage/i;
const TYPE_NATURE = { booking: 'salles', event: 'evenements', purchase: 'services', printing: 'impressions', charge: 'frais' };
const SEUIL_SANS_FACTURE = { euros: 100, part: 0.1 }; // contrat sans facture : écart d'au moins 100 € et 10 % de l'estimé

const arrondi = (x) => Math.round(x * 100) / 100;
const codeBat = (space) => BATIMENTS.find((b) => b.space === space)?.code || space;

// ------------------------------------------------------------------ compactage (le même que dans la fonction « tableau »)
/** Jour (heure de Paris) d'une date Archie ; reculer d'une seconde pour une fin de période (« 2027-01-01T00:00 » = 31/12). */
export function jourParis(iso, fin = false) {
  if (typeof iso !== 'string' || !iso) return null;
  const t = Date.parse(iso); if (!isFinite(t)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(new Date(fin ? t - 1000 : t));
}
const num = (x) => (typeof x === 'number' && isFinite(x) ? Math.round(x * 100) / 100 : 0);
// libellé + description de l'article : la période d'un loyer facturé à la main (« Du 01/01/2027 au 31/01/2027 ») est souvent dans la seconde
const lib = (l) => [l?.description, l?.item_description].filter(Boolean).join(' · ').replace(/\s+/g, ' ').trim().slice(0, 140);
// 7e élément : le produit Archie vendu (sa catégorie, « EVENT » par exemple, range la ligne dans le CA)
const ligneFacture = (l) => [String(l?.type || ''), num(l?.price_with_discount), jourParis(l?.period_start_date), jourParis(l?.period_end_date, true), l?.subscription?.uuid || null, lib(l), l?.purchase?.product?.slug || null];
/** Facture Archie réduite : { sp, r: référence, d: date, s: état, g: client (groupe), c: nom, l: [[type, HT, début, fin, abonnement, libellé]] } */
export function compacterFacture(f, space) {
  return {
    u: f?.uuid || null, sp: space, r: f?.reference || null, d: jourParis(f?.invoice_date), s: String(f?.state || ''),
    g: f?.group?.uuid || null, c: String(f?.billed_entity_name || f?.group?.name || '').slice(0, 60),
    l: (Array.isArray(f?.lines) ? f.lines : []).filter((l) => l && !l.deleted).map(ligneFacture),
  };
}
/** Avoir Archie réduit : même forme, plus o et od (référence et date de la facture d'origine) et ol (ses lignes, pour retrouver les périodes). */
export function compacterAvoir(a, space) {
  const o = a?.origin_invoice && typeof a.origin_invoice === 'object' ? a.origin_invoice : null;
  return {
    u: a?.uuid || null, sp: space, r: a?.reference || null, d: jourParis(a?.credit_note_date || a?.invoice_date), s: String(a?.state || ''),
    g: a?.group?.uuid || null, c: String(a?.billed_entity_name || a?.group?.name || '').slice(0, 60),
    o: o?.reference || null, od: jourParis(o?.invoice_date),
    l: (Array.isArray(a?.lines) ? a.lines : []).filter((l) => l && !l.deleted).map(ligneFacture),
    ol: (Array.isArray(o?.lines) ? o.lines : []).filter((l) => l && !l.deleted).map(ligneFacture),
  };
}

// ------------------------------------------------------------------ outils de dates
export const moisDe = (jour) => jour.slice(0, 7);
export function moisSuivant(m, n = 1) { const d = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7) - 1 + n, 1)); return d.toISOString().slice(0, 7); }
export function listeMois(de, a) { const out = []; for (let m = de; m <= a; m = moisSuivant(m)) out.push(m); return out; }
const joursDuMois = (m) => new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
const finDuMois = (m) => `${m}-${String(joursDuMois(m)).padStart(2, '0')}`;

/** Répartit un montant sur les mois de la période [début, fin] au prorata des jours. */
export function ventiler(debut, fin, montant) {
  if (!fin || fin < debut) fin = debut;
  const out = {};
  const A = Date.parse(debut + 'T12:00:00Z'), B = Date.parse(fin + 'T12:00:00Z');
  const total = Math.round((B - A) / 864e5) + 1;
  if (total > 800) { out[moisDe(debut)] = montant; return out; } // période aberrante : rangée au début
  for (let m = moisDe(debut); m <= moisDe(fin); m = moisSuivant(m)) {
    const a = Math.max(A, Date.parse(m + '-01T12:00:00Z')), b = Math.min(B, Date.parse(finDuMois(m) + 'T12:00:00Z'));
    const j = Math.round((b - a) / 864e5) + 1;
    if (j > 0) out[m] = (out[m] || 0) + montant * j / total;
  }
  return out;
}

// « Du » ou « De », espaces tolérés autour des séparateurs : « Du 04-06-2026 à 30-06- 2026 » (BYOMA), « De 01/01/2026 à 31/01/2026 » (UMAN)
const RE_PERIODE = /d[ue]\s+(\d{1,2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*(\d{4})\s+(?:à|au|a|-)\s+(\d{1,2})\s*[\/.-]\s*(\d{1,2})\s*[\/.-]\s*(\d{4})/i;
// « du 1er février au 28 février », « du 01er janvier au 31 janvier 2026 » : mois en toutes lettres, année souvent absente
const MOIS_FR = '(janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)';
const RE_PERIODE_MOIS = new RegExp(`du\\s+(?:le\\s+)?(\\d{1,2})(?:er)?\\s+${MOIS_FR}(?:\\s+(\\d{4}))?\\s+(?:à|au|a|-)\\s+(?:le\\s+)?(\\d{1,2})(?:er)?\\s+${MOIS_FR}(?:\\s+(\\d{4}))?`, 'i');
const numMois = (nom) => ['jan', 'fe', 'mar', 'av', 'mai', 'juin', 'juil', 'ao', 'se', 'oc', 'no', 'de'].findIndex((p) => nom.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').startsWith(p)) + 1;
const p2 = (x) => String(x).padStart(2, '0');
/** Année d'un mois écrit sans année : celle du document, sauf si le mois est loin avant (facturé d'avance, année suivante) ou loin après (facturé après coup, année précédente). */
function anneeProbable(mois, jourDoc) {
  const a = +String(jourDoc || '').slice(0, 4), md = +String(jourDoc || '').slice(5, 7);
  if (!a || !md) return null;
  return mois < md - 3 ? a + 1 : mois > md + 8 ? a - 1 : a;
}
/** Période d'une ligne : dates d'Archie, sinon « Du 01/01/2027 au 31/01/2027 » ou « du 1er février au 28 février » dans le libellé, sinon le jour du document. */
export function periodeDe(ligne, jourDoc) {
  const [, , debut, fin, , libelle] = ligne;
  if (debut) return { debut, fin: fin || debut, lue: true };
  const m = RE_PERIODE.exec(libelle || '');
  if (m) return { debut: `${m[3]}-${p2(m[2])}-${p2(m[1])}`, fin: `${m[6]}-${p2(m[5])}-${p2(m[4])}`, lue: true };
  const t = RE_PERIODE_MOIS.exec(libelle || '');
  if (t) {
    const m1 = numMois(t[2]), m2 = numMois(t[5]);
    const a1 = t[3] ? +t[3] : t[6] && m2 >= m1 ? +t[6] : t[6] ? +t[6] - 1 : anneeProbable(m1, jourDoc);
    const a2 = t[6] ? +t[6] : m2 >= m1 ? a1 : a1 + 1;
    const d1 = `${a1}-${p2(m1)}-${p2(t[1])}`, d2 = `${a2}-${p2(m2)}-${p2(t[4])}`;
    if (a1 && m1 && m2 && +t[1] >= 1 && +t[1] <= 31 && +t[4] >= 1 && +t[4] <= 31 && d1 <= d2) return { debut: d1, fin: d2, lue: true };
  }
  return { debut: jourDoc, fin: jourDoc, lue: false };
}
/** Dépôt de garantie : ligne « deposit » d'Archie, ou libellé explicite (alors signalé). */
export const estDG = (ligne) => ligne[0] === 'deposit' || /d[ée]p[ôo]t\s+de\s+garantie|\bcaution\b/i.test(ligne[5] || '');
const ignoree = (f) => /draft|cancel|void/i.test(f.s || '');

// ------------------------------------------------------------------ estimé des abonnements
const finEffective = (a) => [a.fin, a.annulation].filter(Boolean).sort()[0] || null;
/** Prix de base à une date : dernière entrée de la grille d'Archie à cette date, sinon le prix de l'abonnement. */
function prixBaseAu(a, jour) {
  const g = (a.grille || []).filter((x) => x && x[0] && x[1] != null).sort((x, y) => x[0].localeCompare(y[0]));
  let p = null;
  for (const [d, v] of g) if (d <= jour) p = v;
  return p ?? g[0]?.[1] ?? a.prix ?? a.prix_remise ?? 0;
}
const PAR_MOIS = { month: 1, year: 1 / 12, quarter: 1 / 3, semester: 1 / 6, week: 52 / 12, day: 365 / 12 };
/** Montant HT attendu d'un abonnement pour un mois (prorata des jours d'activité dans le mois). */
export function estimeAbonnement(a, m) {
  const fin = finEffective(a);
  if (a.debut && fin && fin < a.debut) return 0; // annulé avant de commencer
  const debutMois = m + '-01', finMois = finDuMois(m);
  const de = a.debut && a.debut > debutMois ? a.debut : debutMois;
  const jusqua = fin && fin < finMois ? fin : finMois;
  if (jusqua < de) return 0;
  const jours = Math.round((Date.parse(jusqua + 'T12:00:00Z') - Date.parse(de + 'T12:00:00Z')) / 864e5) + 1;
  return prixMensuel(a, de) * jours / joursDuMois(m);
}
/** Prix d'un mois d'abonnement à une date : grille, remise en % ou en euros (Archie : discount / discount_amount) jusqu'à sa date de fin. */
export function prixMensuel(a, jour) {
  let net = prixNetAu(prixBaseAu(a, jour), jour, a.remise, a.fin_remise);
  if (a.remise_montant > 0 && (!a.fin_remise || jour <= a.fin_remise)) net = Math.max(0, net - a.remise_montant);
  return net * (PAR_MOIS[a.unite] ?? 1);
}

// ------------------------------------------------------------------ calcul
/**
 * @param D { factures, avoirs, abonnements } (compactés)
 * @param aujourdhui 'AAAA-MM-JJ'
 */
export function calculerCA(D, aujourdhui, { premier = PREMIER_MOIS, horizon = HORIZON_MOIS } = {}) {
  const courant = moisDe(aujourdhui);
  const MOIS = listeMois(premier, moisSuivant(courant, horizon));
  const dansFenetre = new Set(MOIS);
  const abos = (D.abonnements || []).map((a) => ({ ...a, cat: categorie(a, false), cle: (a.group_uuid || a.client || '?') + '|' + a.space }));
  const aboParUuid = new Map(abos.map((a) => [a.uuid, a]));
  // catégorie de chaque produit Archie, par bâtiment : « bâtiment|slug » → « EVENT », « Services conciergerie »…
  const produits = new Map((D.produits || []).filter((p) => p?.s).map((p) => [p.sp + '|' + p.s, p.c || '']));
  // catégorie principale d'un client (son plus gros abonnement), pour les loyers facturés à la main
  const catClient = new Map();
  for (const a of [...abos].sort((x, y) => (x.prix_remise ?? x.prix ?? 0) - (y.prix_remise ?? y.prix ?? 0))) catClient.set(a.cle, a.cat);

  const reel = {}, facture = {}, matrice = {}, facCli = {}, facNat = {}, clients = new Map();
  const ajouter = (T, m, bat, nat, v) => { ((T[m] ??= {})[bat] ??= {})[nat] = (T[m][bat][nat] || 0) + v; };
  const client = (cle, nom, bat) => { if (!clients.has(cle)) clients.set(cle, { nom, bat, m: {} }); return clients.get(cle); };

  function nature(ligne, cle, periode) {
    const [type, , , , sub, libelle] = ligne;
    if (type === 'subscription') return aboParUuid.get(sub)?.cat ?? categorie({ nom: libelle }, false);
    // loyer saisi à la main (ligne libre ou « achat ») : le libellé nomme le contrat et donne la période
    if (type !== 'booking' && periode.lue && RE_LOYER.test(libelle || '')) return categorie({ nom: libelle }, false);
    // bureau éphémère : location de salle, sur tous les sites, même si Archie classe le produit en EVENT (demande de Charles, 14/12/2026)
    if (type !== 'subscription' && /bureau\s+[ée]ph[ée]m[èeé]re/i.test(libelle || '')) return 'salles';
    const catProduit = ligne[6] ? produits.get(cle.slice(cle.lastIndexOf('|') + 1) + '|' + ligne[6]) : undefined;
    if (catProduit !== undefined) { if (catProduit === 'EVENT') return 'evenements'; }
    else if ((type === 'purchase' || !TYPE_NATURE[type]) && RE_EVENEMENT.test(libelle || '') && !RE_PAS_EVENEMENT.test(libelle || '')) return 'evenements';
    if (TYPE_NATURE[type]) return TYPE_NATURE[type];
    // frais d'installation saisis en ligne libre : du CA, rangé avec les autres frais d'installation (les dépôts de garantie sont exclus plus haut)
    if (/frais\s+d.\s*installation/i.test(libelle || '')) return 'frais';
    // ligne libre avec une période (« Du 01/03/2027 au 09/03/2027 »), pour un client qui a des abonnements : un loyer facturé à la main
    if (periode.lue && catClient.has(cle)) return catClient.get(cle);
    return 'autres_fact';
  }
  // CA payé : lignes des factures « payées » dans Archie, par mois de prestation ; un avoir suit l'état de la facture qu'il annule
  const paye = {};
  function compter(doc, ligne, periode, nat, signe, estPaye = false) {
    const bat = codeBat(doc.sp), cle = (doc.g || doc.c || '?') + '|' + doc.sp, montant = signe * ligne[1];
    if (!montant) return;
    const mDoc = moisDe(doc.d);
    ajouter(facture, mDoc, bat, nat, montant);
    const c = client(cle, doc.c, bat);
    for (const [m, v] of Object.entries(ventiler(periode.debut, periode.fin, montant))) {
      ajouter(reel, m, bat, nat, v);
      if (estPaye) ajouter(paye, m, bat, 'paye', v);
      (matrice[mDoc] ??= {})[m] = (matrice[mDoc]?.[m] || 0) + v;
      if (ABO.has(nat)) { ((facCli[cle] ??= {})[m] = (facCli[cle][m] || 0) + v); const fn = ((facNat[cle] ??= {})[m] ??= {}); fn[nat] = (fn[nat] || 0) + v; }
      if (dansFenetre.has(m)) (c.m[m] ??= [0, 0])[0] += v;
    }
  }

  const alertes = [], lignesAbo = {};
  const factures = (D.factures || []).filter((f) => f.d);
  for (const f of factures) {
    if (/draft/i.test(f.s)) {
      const ht = f.l.filter((l) => !estDG(l)).reduce((s, l) => s + l[1], 0);
      // brouillons signalés à partir du mois qui précède le premier mois affiché (les brouillons plus anciens, lus pour les loyers facturés d'avance, ne sont pas signalés)
      if (Math.abs(ht) >= 1 && f.d >= moisSuivant(premier, -1) + '-01') alertes.push({ type: 'brouillon', bat: codeBat(f.sp), client: f.c, date: f.d, ht: arrondi(ht) });
      continue;
    }
    if (ignoree(f)) continue;
    const cle = (f.g || f.c || '?') + '|' + f.sp;
    for (const l of f.l) {
      if (l[0] === 'subscription' && l[4] && l[2]) (lignesAbo[l[4]] ??= []).push(l);
      if (estDG(l)) { if (l[0] !== 'deposit') alertes.push({ type: 'dg_libelle', bat: codeBat(f.sp), client: f.c, ref: f.r, date: f.d, ht: l[1], libelle: l[5] }); continue; }
      const p = periodeDe(l, f.d);
      compter(f, l, p, nature(l, cle, p), 1, f.s === 'paid');
    }
  }
  // avoirs : chaque ligne reprend la période et la nature de la ligne de la facture d'origine qu'elle annule
  const credite = new Map(), etatFacture = new Map(factures.map((f) => [f.sp + '|' + f.r, f.s]));
  for (const a of (D.avoirs || []).filter((x) => x.d && !ignoree(x))) {
    const cle = (a.g || a.c || '?') + '|' + a.sp;
    const orig = (a.ol || []).filter((l) => !estDG(l));
    const avoirPaye = (etatFacture.get(a.sp + '|' + a.o) ?? a.s) === 'paid';
    for (const l of a.l) {
      if (estDG(l)) continue;
      if (a.o) credite.set(a.sp + '|' + a.o, (credite.get(a.sp + '|' + a.o) || 0) + l[1]);
      // même abonnement ET même type d'abord : des frais d'installation rattachés à l'abonnement ne doivent pas annuler le loyer (BYOMA, juin 2026)
      const meme = orig.find((o) => l[4] && o[4] === l[4] && o[0] === l[0]) || orig.find((o) => o[5] && o[5] === l[5] && o[0] === l[0]) || orig.find((o) => o[0] === l[0] && Math.abs(o[1] - l[1]) < 0.01) || orig.find((o) => l[4] && o[4] === l[4]);
      // sans période sur la ligne d'origine : le jour de la facture annulée (un avoir de décembre sur un événement de novembre)
      if (meme) { const p = periodeDe(meme, a.od || a.d); compter(a, [meme[0], l[1], meme[2], meme[3], meme[4], meme[5]], p, nature(meme, cle, p), -1, avoirPaye); continue; }
      const p = periodeDe(l, a.d);
      compter(a, l, p, nature(l, cle, p), -1, avoirPaye);
    }
  }

  // remise échue encore facturée : Archie arrête la remise à sa date de fin ; une facture d'un mois postérieur au prix remisé est à vérifier
  const explique = {};
  const sansRemise = (a) => ({ ...a, remise: null, remise_montant: null });
  for (const a of abos) {
    if (!a.fin_remise || !(a.remise_montant > 0 || a.remise > 0)) continue;
    const mois = [];
    let manque = 0;
    for (const l of (lignesAbo[a.uuid] || []).filter((x) => x[2] > a.fin_remise && x[3])) {
      const j = Math.round((Date.parse(l[3] + 'T12:00:00Z') - Date.parse(l[2] + 'T12:00:00Z')) / 864e5) + 1;
      if (j < 27 || j > 31) continue; // un mois entier
      const plein = prixMensuel(sansRemise(a), l[2]), remise = prixMensuel({ ...a, fin_remise: null }, l[2]);
      if (Math.abs(l[1] - remise) >= 1 || plein - l[1] < 1) continue;
      const k = a.cle + '|' + moisDe(l[2]);
      mois.push(moisDe(l[2])); manque += plein - l[1]; explique[k] = (explique[k] || 0) + plein - l[1];
    }
    if (mois.length && manque >= 50) alertes.push({ type: 'remise_echue', bat: codeBat(a.space), client: a.client, contrat: a.nom, fin_remise: a.fin_remise,
      mois: mois.sort(), manque: arrondi(manque), prix: arrondi(prixMensuel(sansRemise(a), moisSuivant(courant) + '-01')) });
  }

  // estimé des abonnements, par client et par mois ; reste à facturer = estimé − déjà facturé (jamais négatif)
  const estime = {}, restant = {};
  const estCli = {};
  for (const a of abos) {
    for (const m of MOIS) {
      const v = estimeAbonnement(a, m);
      if (v <= 0) continue;
      const e = ((estCli[a.cle] ??= {})[m] ??= { total: 0, parNat: {}, bat: codeBat(a.space), nom: a.client });
      e.total += v; e.parNat[a.cat] = (e.parNat[a.cat] || 0) + v;
    }
  }
  for (const [cle, parMois] of Object.entries(estCli)) {
    for (const [m, e] of Object.entries(parMois)) {
      ajouter(estime, m, e.bat, 'total', e.total);
      const fac = facCli[cle]?.[m] || 0, manque = e.total - fac;
      if (m < courant) {
        const reste = manque - (explique[cle + '|' + m] || 0); // la part due à une remise échue est signalée à part
        if (reste >= SEUIL_SANS_FACTURE.euros && reste >= SEUIL_SANS_FACTURE.part * e.total) {
          alertes.push({ type: 'sans_facture', bat: e.bat, client: e.nom, mois: m, estime: arrondi(e.total), facture: arrondi(fac) });
        }
        continue;
      }
      const aFacturer = manque - (explique[cle + '|' + m] || 0); // mois déjà facturé au prix remisé : rien à attendre de plus
      if (aFacturer <= 0.5) continue;
      // le reste à facturer va aux natures qui manquent (options facturées après coup, loyer déjà facturé d'avance) ; à défaut, au prorata de l'estimé
      const fn = facNat[cle]?.[m] || {}, manqueNat = Object.fromEntries(Object.entries(e.parNat).map(([nat, v]) => [nat, Math.max(0, v - (fn[nat] || 0))]));
      const totalManque = Object.values(manqueNat).reduce((a, x) => a + x, 0);
      for (const [nat, v] of Object.entries(e.parNat)) ajouter(restant, m, e.bat, nat, totalManque > 0.005 ? aFacturer * manqueNat[nat] / totalManque : aFacturer * v / e.total);
      const c = client(cle, e.nom, e.bat);
      if (dansFenetre.has(m)) (c.m[m] ??= [0, 0])[1] += aFacturer;
    }
  }

  // factures en double : même client, même montant, même période, aucune des deux annulée par un avoir
  const vus = new Map();
  for (const f of factures) {
    if (ignoree(f) || /draft/i.test(f.s)) continue;
    const lignes = f.l.filter((l) => !estDG(l));
    const ht = arrondi(lignes.reduce((s, l) => s + l[1], 0));
    if (ht < 50 || (credite.get(f.sp + '|' + f.r) || 0) >= ht - 0.01) continue;
    const p = lignes.length ? periodeDe(lignes[0], f.d) : { debut: f.d };
    const k = [f.sp, f.g || f.c, ht, p.debut, lignes.map((l) => l[5]).sort().join('|')].join('#');
    if (vus.has(k)) alertes.push({ type: 'doublon', bat: codeBat(f.sp), client: f.c, refs: [vus.get(k).r, f.r], dates: [vus.get(k).d, f.d], ht });
    else vus.set(k, f);
  }

  // facturé d'avance à la fin de chaque mois (produits constatés d'avance) : documents datés jusqu'au mois, pour les mois suivants
  const avance = {};
  for (const m of MOIS) {
    let s = 0;
    for (const [mDoc, ligne] of Object.entries(matrice)) if (mDoc <= m) for (const [mv, v] of Object.entries(ligne)) if (mv > m) s += v;
    avance[m] = arrondi(s);
  }
  // CA additionnel des mois à venir : moyenne des 3 derniers mois complets, par bâtiment et par nature
  const derniers = [1, 2, 3].map((k) => moisSuivant(courant, -k));
  const moyenne = {};
  for (const m of derniers) for (const [bat, n] of Object.entries(reel[m] || {})) for (const [nat, v] of Object.entries(n)) {
    if (!ABO.has(nat)) ((moyenne[bat] ??= {})[nat] = (moyenne[bat][nat] || 0) + v / 3);
  }

  const garder = (T) => Object.fromEntries(MOIS.filter((m) => T[m]).map((m) => [m, Object.fromEntries(Object.entries(T[m]).map(([b, n]) =>
    [b, Object.fromEntries(Object.entries(n).map(([k, v]) => [k, arrondi(v)]).filter(([, v]) => v))]))]));
  const listeClients = [...clients.values()].map((c) => ({ ...c, m: Object.fromEntries(Object.entries(c.m).map(([m, [r, e]]) => [m, [arrondi(r), arrondi(e)]]).filter(([, [r, e]]) => r || e)) }))
    .filter((c) => Object.keys(c.m).length);
  const ordre = { remise_echue: 0, sans_facture: 1, doublon: 2, brouillon: 3, dg_libelle: 4 };
  alertes.sort((x, y) => ordre[x.type] - ordre[y.type] || String(y.mois || y.date || '').localeCompare(String(x.mois || x.date || '')));
  return {
    regle: REGLE_CA, aujourdhui, courant, mois: MOIS, natures: NATURES,
    reel: garder(reel), paye: garder(paye), facture: garder(facture), restant: garder(restant), estime: garder(estime),
    avance, moyenne: Object.fromEntries(Object.entries(moyenne).map(([b, n]) => [b, Object.fromEntries(Object.entries(n).map(([k, v]) => [k, arrondi(v)]))])),
    alertes, clients: listeClients,
    lus: { factures: factures.length, avoirs: (D.avoirs || []).length, abonnements: abos.length, produits: produits.size },
  };
}

// ------------------------------------------------------------------ lecture des totaux (pour l'affichage)
const somme = (o, filtre) => Object.entries(o || {}).reduce((s, [k, v]) => s + (filtre(k) ? v : 0), 0);
/** Total d'une table { mois: { bat: { nature: v } } } pour un mois, un bâtiment ('' = tous) et un ensemble de natures (null = toutes). */
export function total(T, m, bat = '', natures = null) {
  const parBat = T?.[m] || {};
  return Object.entries(parBat).reduce((s, [b, n]) => s + (!bat || b === bat ? somme(n, (k) => !natures || natures.includes(k)) : 0), 0);
}
export const NATURES_ABO = NATURES.filter((n) => n[2] === 'abo').map((n) => n[0]);
export const NATURES_ADD = NATURES.filter((n) => n[2] === 'add').map((n) => n[0]);
/** Moyenne du CA additionnel (3 derniers mois) pour un bâtiment ('' = tous) et des natures. */
export function totalMoyenne(moy, bat = '', natures = null) {
  return Object.entries(moy || {}).reduce((s, [b, n]) => s + (!bat || b === bat ? somme(n, (k) => !natures || natures.includes(k)) : 0), 0);
}
