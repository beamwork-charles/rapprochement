// Fenêtres de relance communes à l'outil de Patrick (app.js) et au Recouvrement du tableau de bord (tableau.js) :
// « Relancer » (un client), « Noter une relance » (téléphone ou vive voix), « Historique », « Relance groupée » (clients cochés), « voir l'email », textes des modèles.
// Demande de Charles du 04/12/2026 : mêmes boutons et mêmes fenêtres dans les deux écrans. Le code vient tel quel de app.js.
// L'envoi passe toujours par la fonction « relance » (compte autorisé ou relais du tableau de bord, verrou relances_manuelles_actives, factures relues
// dans Archie juste avant, un envoi par client et par jour sauf confirmation, 100 emails par 24 h).
//
// La page fournit (ctx) :
//   sb()          client Supabase de la page (session du compte connecté)
//   etat()        objet d'état où lire et ranger : relances (calendrier : clients, aujourdhui), modeles, rib,
//                 relancesManuelles, emails, masse, selRel
//   email()       adresse de la personne connectée
//   toast(t), fermer(), rendre()        message, fermeture de la fenêtre, redessin de la liste
//   occupe(v?)    drapeau « un email part » (lu sans argument, posé avec) : empêche de fermer la fenêtre pendant l'envoi
//   apresEnvoi()  recalcul de la liste après un envoi réussi
//   journal?(action, champs)            trace dans le journal de l'outil (facultatif)
//   visibles?()   clients affichés, pour « tout cocher » (sinon : tous)
//   apresExclusion?()  recalcul et redessin après « Exclure » / « Réintégrer » (sinon : apresEnvoi puis rendre)
//   api?()        accès relayé (tableau de bord ouvert avec le mot de passe, sans compte : demande de Charles du 07/12/2026,
//                 Oscar autonome) ; null ou absent : lecture et écriture directes avec la session du compte (sb()).
//                 Mêmes méthodes que « direct » ci-dessous. En relais, test et copie partent à l'adresse « Réponses à ».
// Les boutons des fenêtres appellent window.A.* : la page y range les actions renvoyées (actions) et A.fermer.
import * as RL from './relances.js?v=20261223-3';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (v) => (v == null ? '' : Number(v).toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €');
const dfr = (s) => (s ? s.slice(8, 10) + '/' + s.slice(5, 7) + '/' + s.slice(0, 4) : '');
const $ = (s) => document.querySelector(s);
export const EMAIL_RE = /^[^@\s<>,;"'*]+@[^@\s<>,;"'*]+\.[^@\s<>,;"'*]+$/;
export const adresses = (t) => [...new Set(String(t || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
export const quandFr = (iso) => { const d = new Date(iso); return `${d.toLocaleDateString('fr-FR')} à ${d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`; };
export const jourParis = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
const heure = (iso) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
const { relanceProposee, libModele, auteurDepuisEmail } = RL;
const NIV = RL.libNiveau;

export function installerRelances(ctx) {
  const S = () => ctx.etat(), sb = () => ctx.sb();
  const USER = { get email() { return ctx.email(); } };
  const toast = (t) => ctx.toast(t), closeM = () => ctx.fermer(), renderBody = () => ctx.rendre();
  const occupe = (v) => (v === undefined ? Boolean(ctx.occupe()) : ctx.occupe(v));
  // le journal ne doit jamais interrompre un envoi (erreur d'écriture : simple avertissement)
  const journal = (a, ch) => { try { Promise.resolve(ctx.journal?.(a, ch)).catch((e) => console.warn('Journal :', e?.message)); } catch (e) { console.warn('Journal :', e?.message); } };
  window.addEventListener('beforeunload', (e) => { if (S().masse?.enCours) { e.preventDefault(); e.returnValue = ''; } });
  const apresEnvoi = async () => { try { await ctx.apresEnvoi(); } catch (e) { console.warn('Relances non recalculées :', e.message); } };

  /** Lecture et écriture directes, avec la session du compte connecté (outil de Patrick, tableau de bord ouvert avec un compte). */
  const direct = {
    async historique(g) {
      const [em, rel] = await Promise.all([
        sb().from('emails_envoyes').select('id,cree_le,envoye_le,type,motif,niveau,objet,destinataires,copie,repondre_a,pieces_jointes,par_email,statut,erreur,factures,client,montant,date_virement')
          .eq('group_uuid', g).order('cree_le', { ascending: false }).limit(100),
        sb().from('relances').select('id,niveau,quand,statut,par_email,destinataires,email_id,mode,commentaire').eq('group_uuid', g).order('quand', { ascending: false }).limit(100),
      ]);
      if (em.error) throw new Error(em.error.message);
      return { emails: em.data || [], relances: rel.data || [] };
    },
    async historiqueMasse(groupes) {
      const { data, error } = await sb().from('relances').select('group_uuid,niveau,quand,par_email,mode').in('group_uuid', groupes).eq('statut', 'envoye').order('quand').limit(5000);
      if (error) throw new Error(error.message);
      return data || [];
    },
    async contexte() {
      const { data, error } = await sb().from('modeles_relances').select('*').order('ordre');
      if (error) throw new Error(error.message);
      const { data: rib } = await sb().from('parametres').select('valeur').eq('cle', 'relances_rib').maybeSingle();
      const { data: ouvert } = await sb().from('parametres').select('valeur').eq('cle', 'relances_manuelles_actives').maybeSingle();
      return { modeles: data, rib: rib?.valeur?.actif ? rib.valeur : null, manuelles: ouvert?.valeur === true };
    },
    async emailTexte(id) {
      const { data, error } = await sb().from('emails_envoyes').select('texte').eq('id', id).single();
      if (error) throw new Error(error.message);
      return data.texte;
    },
    /** → { data, statut, msg } ; msg null si la fonction a répondu sans erreur. */
    async envoyer(corps) {
      const r = await sb().functions.invoke('relance', { body: corps });
      if (!r.error) return { data: r.data, statut: 200, msg: null };
      const j = await r.error.context?.json?.().catch(() => null);
      return { data: j, statut: r.error.context?.status || 0, msg: j?.error || r.error.message };
    },
    async exclure(g, client, motif) {
      const u = (await sb().auth.getSession()).data.session?.user;
      if (!u) throw new Error('connectez-vous à l\'outil de pointage');
      const { error } = await sb().from('ne_pas_relancer').upsert({ group_uuid: g, client, motif, par: u.id, par_email: u.email, quand: new Date().toISOString() }, { onConflict: 'group_uuid' });
      if (error) throw new Error(error.message);
    },
    // relance orale ou téléphonique : toujours écrite par la fonction « tableau », même avec un compte (mêmes contrôles pour tous)
    async noter(champs) {
      const r = await sb().functions.invoke('tableau', { body: { quoi: 'rel_noter', ...champs } });
      if (r.error) throw new Error((await r.error.context?.json?.().catch(() => null))?.error || r.error.message);
      return r.data;
    },
    async retirer(id) {
      const r = await sb().functions.invoke('tableau', { body: { quoi: 'rel_retirer', id } });
      if (r.error) throw new Error((await r.error.context?.json?.().catch(() => null))?.error || r.error.message);
    },
    async reintegrer(g) {
      const { error } = await sb().from('ne_pas_relancer').delete().eq('group_uuid', g);
      if (error) throw new Error(error.message);
    },
  };
  const api = () => ctx.api?.() || direct;
  const relais = () => Boolean(ctx.api?.());
  /** Adresse qui reçoit le test et la copie : celle du compte, ou en relais l'adresse « Réponses à ». */
  const moi = (repondre) => (relais() ? repondre : USER.email);
  const libCopie = (quoi) => (relais() ? `M'envoyer une copie ${quoi}(à l'adresse « Réponses à »)` : `M'envoyer une copie ${quoi}(${esc(USER.email)})`);

  /** Historique d'un client : relances et emails envoyés par l'outil, rappels faits par Archie (du plus récent au plus ancien). */
  async function historiqueClient(c) {
    const out = [];
    if (c.group_uuid) {
      const lu = await api().historique(c.group_uuid);
      const em = { data: lu.emails }, rel = { data: lu.relances };
      for (const e of em.data || []) {
        if (!(S().emails || []).some((x) => x.id === e.id)) S().emails = [...(S().emails || []), e]; // pour « voir l'email »
        const test = /^Test/.test(e.motif || '');
        out.push({ quand: e.envoye_le || e.cree_le, type: e.type === 'relance' ? (test ? 'test' : 'relance') : 'email', niveau: e.type === 'relance' && !test && e.statut === 'ok' ? e.niveau : null,
          libelle: e.motif || e.objet, a: e.destinataires || [], par: e.par_email, statut: e.statut, email_id: e.id, rib: (e.pieces_jointes || []).length > 0, repondre: e.repondre_a });
      }
      for (const r of rel.data || []) if (!r.email_id && r.statut === 'envoye') {
        const note = Boolean(RL.MOYENS[r.mode]);
        out.push({ quand: r.quand, type: 'relance', niveau: r.niveau, libelle: `Relance ${note ? RL.MOYENS[r.mode] + ' · ' : ''}${RL.libNiveauClient(c, r.niveau)}`, a: r.destinataires || [], par: r.par_email, statut: 'ok',
          ...(note ? { mode: r.mode, commentaire: r.commentaire, relance_id: r.id, group: c.group_uuid } : {}) });
      }
    }
    for (const d of new Set(c.factures.flatMap((f) => f.rappels_archie || []))) out.push({ quand: d, type: 'archie', libelle: "Rappel automatique d'Archie", a: [], statut: 'archie' });
    return out.sort((a, b) => String(b.quand).localeCompare(String(a.quand)));
  }
  /** « 04/12/2026 · Niveau 2 · Relance simple · par email à 10:12 · Patrick », ou « aucune ». */
  function derniere(c) {
    const d = c.derniere;
    if (!c.niveau_atteint && !d) return 'aucune';
    if (!d) return `${esc(RL.libAtteint(c))} le ${dfr(c.date_atteint)}`;
    return `${dfr(d.date)} · ${esc(RL.libNiveauClient(c, d.niveau))} · ${esc(RL.moyenRelance(d))}${d.par ? ` · ${esc(auteurDepuisEmail(d.par))}` : ''}${d.commentaire ? `<div class="dr-com">« ${esc(d.commentaire)} »</div>` : ''}`;
  }
  function ligneHistorique(h) {
    const statut = h.mode ? `<span class="badge b-inconnu">${h.mode === 'oral' ? 'Vive voix' : 'Téléphone'}</span>` : h.statut === 'ok' ? (h.type === 'test' ? '<span class="badge b-inconnu">Test</span>' : '<span class="badge b-ok">Envoyé</span>')
      : h.statut === 'erreur' ? '<span class="badge b-partiel">Échec</span>' : h.statut === 'archie' ? '<span class="badge b-archiem">Archie</span>' : '<span class="badge b-inconnu">En cours</span>';
    const quand = h.mode ? dfr(jourParis(h.quand)) : /T/.test(String(h.quand)) ? quandFr(h.quand) : dfr(h.quand);
    return `<tr><td class="date">${quand}</td><td><div>${esc(h.libelle || '')}${h.par ? ` <span class="sub">par ${esc(auteurDepuisEmail(h.par))}</span>` : ''}</div>
      ${h.a.length || h.email_id ? `<div class="sub">${h.a.length ? `à ${esc(h.a.join(', '))}` : ''}${h.rib ? ' · RIB joint' : ''}${h.repondre ? ` · réponses à ${esc(h.repondre)}` : ''}${h.email_id ? ` · <button class="link" onclick="A.voirEmail(${h.email_id})">voir l'email</button>` : ''}</div>` : ''}${h.commentaire ? `<div class="dr-com">« ${esc(h.commentaire)} »</div>` : ''}${h.relance_id ? `<div class="sub"><button class="link" onclick="A.retirerNote(${h.relance_id},'${h.group}',this)" title="Notée par erreur : elle ne comptera plus comme une relance">Retirer</button></div>` : ''}</td>
      <td class="num">${statut}</td></tr>`;
  }
  async function historiqueBox(g) {
    const c = S().relances?.clients.find((x) => x.group_uuid === g); if (!c) return;
    const m = $('#modal'); m.className = 'modal large'; m.dataset.cle = '';
    m.innerHTML = `<h3>Historique · ${esc(c.client)}</h3><p class="sub">Chargement…</p>`;
    $('#mbg').classList.add('show');
    let H = [];
    try { H = await historiqueClient(c); } catch (e) { m.innerHTML = `<h3>Historique · ${esc(c.client)}</h3><div class="errmsg">Historique illisible : ${esc(e.message)}</div><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`; return; }
    m.innerHTML = `<h3>Historique · ${esc(c.client)}</h3>
      <div class="kv"><span>Reste dû</span><b>${eur(c.total)} · ${c.factures.length} facture(s) en retard</b><span>Dernière relance</span><b>${derniere(c)}</b></div>
      ${H.length ? `<table><tbody>${H.map(ligneHistorique).join('')}</tbody></table>` : '<p class="sub">Aucune relance, aucun email et aucun rappel Archie pour ce client.</p>'}
      <div class="row"><button class="btn" onclick="A.fermer()">Fermer</button>${c.group_uuid ? `<button class="btn" onclick="A.noterBox('${c.group_uuid}')">Noter une relance</button>` : ''}${!c.exclu && !c.parti && c.group_uuid ? `<button class="btn primary" onclick="A.relanceBox('${c.group_uuid}')">Relancer</button>` : ''}</div>`;
  }

  // ---- relance orale ou téléphonique notée à la main (demande de Charles, 23/12/2026) : date, niveau et commentaire interne.
  // Elle compte comme une relance envoyée (dernière relance, niveau atteint, délai avant la suivante) ; aucun email ne part.
  function noterBox(g) {
    const R = S().relances, c = R?.clients.find((x) => x.group_uuid === g); if (!c || occupe()) return;
    const auj = R.aujourdhui, p = relanceProposee(c, auj);
    // relance due : le niveau proposé ; appel fait entre deux relances : le niveau déjà atteint, pour ne pas brûler une étape
    const defaut = p.aRelancer || !c.niveau_atteint ? p.niveau : c.niveau_atteint;
    const min = c.factures.map((f) => f.echeance).filter(Boolean).sort()[0] || '';
    const m = $('#modal'); m.className = 'modal'; m.dataset.cle = 'noter:' + g;
    m.innerHTML = `<h3>Noter une relance · ${esc(c.client)}</h3>
      <div class="kv"><span>Reste dû</span><b>${eur(c.total)} · ${c.factures.length} facture${c.factures.length > 1 ? 's' : ''} en retard</b><span>Dernière relance</span><b>${derniere(c)}</b></div>
      <div class="emailform">
        <label>Relance faite</label><div class="choix-moyen"><label class="check"><input type="radio" name="rn-mode" value="telephone" checked> Par téléphone</label><label class="check"><input type="radio" name="rn-mode" value="oral"> De vive voix</label></div>
        <label for="rn-jour">Date</label><input class="t" type="date" id="rn-jour" value="${auj}" max="${auj}" ${min ? `min="${min}"` : ''}>
        <label for="rn-niveau">Niveau</label><select class="t" id="rn-niveau">${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${n === defaut ? 'selected' : ''}>${esc(RL.libNiveauClient(c, n))}${n === p.niveau && p.aRelancer ? ' (proposé)' : n === c.niveau_atteint ? ' (déjà atteint)' : ''}</option>`).join('')}</select>
        <label for="rn-com">Commentaire</label><textarea id="rn-com" rows="3" maxlength="1000" placeholder="Ex. : eu la comptabilité au téléphone, règlement promis pour le 28/12"></textarea>
        <p class="sub">Compte comme une relance, sans envoyer d'email. Le commentaire reste interne : il n'apparaît jamais dans un email au client.</p>
        <div class="errmsg" id="rn-err"></div>
      </div>
      <div class="row"><button class="btn" onclick="A.fermer()">Annuler</button><button class="btn primary" id="rn-ok">Enregistrer</button></div>`;
    $('#mbg').classList.add('show');
    $('#rn-ok').onclick = async () => {
      if (occupe()) return;
      const err = (t) => { const e = $('#rn-err'); if (e) e.textContent = t; };
      const jour = $('#rn-jour').value, niveau = Number($('#rn-niveau').value), mode = m.querySelector('[name="rn-mode"]:checked').value, commentaire = $('#rn-com').value.trim();
      if (!jour) return err('Indiquez la date de la relance.');
      if (jour > auj) return err('La date ne peut pas être dans le futur.');
      if (min && jour < min) return err(`Aucune facture n'était en retard avant le ${dfr(min)}.`);
      const b = $('#rn-ok'); occupe(true); b.disabled = true; b.textContent = 'Enregistrement…'; err('');
      let msg = null;
      try { await api().noter({ group_uuid: g, niveau, mode, jour, commentaire }); } catch (e) { msg = e.message; } finally { occupe(false); }
      if (msg) { if (b.isConnected) { b.disabled = false; b.textContent = 'Enregistrer'; } return err(`Relance non enregistrée : ${msg}`); }
      journal('relance notée', { resultat: `${c.client} · ${RL.MOYENS[mode]} le ${dfr(jour)} · ${RL.libNiveauClient(c, niveau)}` });
      closeM(); toast(`Relance ${RL.MOYENS[mode]} notée pour ${c.client}`);
      await apresEnvoi(); renderBody();
    };
    setTimeout(() => $('#rn-com')?.focus(), 50);
  }
  /** Relance notée par erreur : deux clics pour la retirer ; elle ne compte plus, l'historique se met à jour. */
  async function retirerNote(id, g, b) {
    if (occupe()) return;
    if (!b.dataset.sur) { b.dataset.sur = '1'; b.textContent = 'Confirmer le retrait'; return; }
    occupe(true); b.disabled = true;
    let msg = null;
    try { await api().retirer(id); } catch (e) { msg = e.message; } finally { occupe(false); }
    if (msg) { toast(`Relance non retirée : ${msg}`); if (b.isConnected) { b.disabled = false; b.textContent = 'Retirer'; delete b.dataset.sur; } return; }
    const c = S().relances?.clients.find((x) => x.group_uuid === g);
    journal('relance retirée', { resultat: c?.client || g });
    toast('Relance retirée');
    await apresEnvoi(); renderBody(); await historiqueBox(g);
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
    const p = S().rib?.mention; if (!p) return texte;
    if (!avec) return texte.replace(p, '').replace(/\n{3,}/g, '\n\n');
    if (texte.includes(p)) return texte;
    const i = texte.lastIndexOf('Bien cordialement');
    return i >= 0 ? `${texte.slice(0, i)}${p}\n\n${texte.slice(i)}` : `${texte}\n\n${p}`;
  }
  async function relanceBox(g) {
    const R = S().relances, c = R?.clients.find((x) => x.group_uuid === g); if (!c || !c.group_uuid || occupe()) return;
    const m = $('#modal'); m.className = 'modal large'; m.dataset.cle = 'relance:' + g;
    m.innerHTML = `<h3>Relancer ${esc(c.client)}</h3><p class="sub">Préparation…</p>`;
    $('#mbg').classList.add('show');
    let H = [];
    try { if (!S().modeles) await chargerModeles(); H = await historiqueClient(c); } catch (e) { m.innerHTML = `<h3>Relancer ${esc(c.client)}</h3><div class="errmsg">${esc(e.message)}</div><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`; return; }
    const auj = R.aujourdhui, p = relanceProposee(c, auj);
    const deja = H.find((h) => h.type === 'relance' && h.statut === 'ok' && /T/.test(String(h.quand)) && jourParis(h.quand) === auj);
    const dejaAujourdhui = Boolean(deja);
    const trame = (S().modeles.find((x) => x.code === 'ultime') || {}).corps || '';
    const histoNiveaux = H.filter((h) => h.niveau).map((h) => ({ niveau: h.niveau, date: jourParis(h.quand), mode: h.mode })).reverse();
    const d = { code: p.code, a: (c.contacts || []).join(', '), repondre: USER.email, factures: true, rib: Boolean(S().rib), copie: false, service: RL.SERVICE_DEFAUT, renvoi: false };
    const prenomA = () => RL.prenomClient({ ...c, contacts: String(d.a || '').toLowerCase().split(/[\s,;]+/).filter(Boolean) }); // prénom d'après le champ « À »
    const remplir = () => {
      const mo = S().modeles.find((x) => x.code === d.code) || {};
      const v = RL.variablesRelance(c, auj, histoNiveaux, trame, d.rib && S().rib ? S().rib.mention : '');
      v.signature = ''; // la fonction d'envoi pose la signature (service + logo)
      v.prenom = d.prenom = prenomA();
      d.objet = RL.rendreModele(mo.objet || '', v); d.texte = RL.rendreModele(mo.corps || '', v).replace(/\s+$/, '');
      if (d.factures === false) d.texte = phraseFactures(d.texte, false);
      d.statutModele = mo.statut;
    };
    remplir();
    const codes = ['niveau1', 'niveau2', 'niveau3', c.particulier ? 'niveau4_particulier' : 'niveau4', 'ultime'];
    const ferme = !S().relancesManuelles;
    m.innerHTML = `<h3>Relancer ${esc(c.client)}</h3>
      <div class="kv"><span>Reste dû</span><b>${eur(c.total)} · ${c.factures.length} facture(s) · retard ${c.retard_max} j</b>
        <span>Dernière relance</span><b>${derniere(c)}</b>
        <span>Proposé</span><b>${esc(libModele(p.code))}${p.aRelancer ? '' : ` · normalement pas avant le ${dfr(p.des)}`}</b></div>
      ${ferme ? `<div class="warn">L'envoi des relances aux clients n'est pas encore ouvert : seul « M'envoyer un test » est possible pour l'instant.</div>` : ''}
      ${c.couverture ? `<div class="warn">Un avoir disponible ${c.couverture === 'totale' ? 'couvre tout l\'impayé' : 'couvre une partie de l\'impayé'} : imputez-le dans Archie avant de relancer.</div>` : ''}
      ${dejaAujourdhui ? `<div class="warn">Ce client a déjà été relancé aujourd'hui${deja.mode ? ` ${RL.MOYENS[deja.mode]}` : ''}${deja.par ? ` par ${esc(auteurDepuisEmail(deja.par))}` : ''}${deja.mode ? '' : ` à ${heure(deja.quand)}`}. <label class="check" style="margin-top:6px"><input type="checkbox" id="rl-renvoi"> Envoyer quand même</label></div>` : ''}
      <div class="emailform">
        <label for="rl-modele">Modèle</label><select class="t" id="rl-modele">${codes.map((k) => `<option value="${k}" ${k === d.code ? 'selected' : ''}>${esc(libModele(k))}${k === p.code ? ' (proposé)' : ''}</option>`).join('')}</select>
        <label for="rl-a">À</label><input class="t" id="rl-a" value="${esc(d.a)}" placeholder="adresse@client.fr" autocomplete="off">
        <label for="rl-rep">Réponses à</label><input class="t" id="rl-rep" value="${esc(d.repondre)}" placeholder="prenom@thebureau.paris" autocomplete="off">
        <label for="rl-objet">Objet</label><input class="t" id="rl-objet" value="${esc(d.objet)}" maxlength="200">
        <label for="rl-texte">Message</label><textarea id="rl-texte" rows="16">${esc(d.texte)}</textarea>
        <label for="rl-service">Signature</label><input class="t" id="rl-service" list="em-services" value="${esc(d.service)}" maxlength="60">
        <datalist id="em-services">${RL.SERVICES.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
        <label class="check"><input type="checkbox" id="rl-factures" checked> Joindre les factures (PDF Archie : ${c.factures.map((f) => esc(f.ref)).join(', ')})</label>
        ${S().rib ? `<label class="check"><input type="checkbox" id="rl-rib" checked> Joindre le RIB Themis Banque (PDF)</label>` : '<p class="sub">Aucun RIB actif à joindre.</p>'}
        <label class="check"><input type="checkbox" id="rl-copie"> ${libCopie('')}</label>
        ${relais() ? '<p class="sub">Depuis le tableau de bord, la relance part aux contacts de facturation du client dans Archie ; le test et la copie partent à l\'adresse « Réponses à ».</p>' : ''}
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
    $('#rl-a').addEventListener('change', () => { lire(); const p = prenomA(); $('#rl-texte').value = d.texte = RL.changerPrenom(d.texte, d.prenom, p); d.prenom = p; });
    $('#rl-rib')?.addEventListener('change', (e) => { lire(); d.rib = e.target.checked; $('#rl-texte').value = d.texte = phraseRib(d.texte, d.rib); });
    $('#rl-factures').addEventListener('change', (e) => { lire(); d.factures = e.target.checked; $('#rl-texte').value = d.texte = phraseFactures(d.texte, d.factures); });
    $('#rl-test').onclick = () => { lire(); envoyerRelance(c, d, true); };
    $('#rl-ok').onclick = () => { lire(); envoyerRelance(c, d, false); };
  }
  async function envoyerRelance(c, d, test) {
    if (occupe()) return;
    const err = (t) => { const e = $('#rl-err'); if (e) e.textContent = t; };
    const dest = adresses(d.a);
    if (!test && !dest.length) return err('Indiquez au moins une adresse email.');
    const fausse = [...(test ? [] : dest), d.repondre].find((x) => !EMAIL_RE.test(x));
    if (fausse) return err(`Adresse non valide : ${fausse}`);
    if (!d.repondre.endsWith('@thebureau.paris')) return err('Les réponses doivent arriver à une adresse @thebureau.paris.');
    if (/\{[a-z_]+\}/.test(d.objet + d.texte)) return err('Le texte contient encore une variable entre accolades : complétez-la avant d\'envoyer.');
    const b = $(test ? '#rl-test' : '#rl-ok'), libelle = b.textContent;
    occupe(true); b.disabled = true; b.textContent = 'Envoi…'; err('');
    let data = null, msg = null;
    try {
      const r = await api().envoyer({
        quoi: 'envoyer', test, group_uuid: c.group_uuid, client: c.client, modele: d.code,
        factures: c.factures.map((f) => ({ uuid: f.uuid, space: f.space, ref: f.ref, reste: f.reste })),
        destinataires: dest, repondre_a: d.repondre, copie_moi: d.copie, joindre_factures: d.factures, joindre_rib: Boolean(d.rib && S().rib),
        objet: d.objet.trim(), texte: d.texte, service: d.service, confirme_renvoi: d.renvoi,
      });
      msg = r.msg; data = r.data;
    } catch (e) { msg = e.message; } finally { occupe(false); }
    if (data?.email) S().emails = [...(S().emails || []).filter((e) => e.id !== data.email.id), data.email];
    if (b.isConnected) { b.disabled = test ? false : !S().relancesManuelles; b.textContent = libelle; }
    if (!msg && data?.email?.statut === 'ok') {
      journal(test ? 'test de relance' : 'relance envoyée', { resultat: `${c.client} · ${libModele(d.code)} · ${test ? moi(d.repondre) : dest.join(', ')}` });
      if (test) { err(''); toast(`Test envoyé à ${moi(d.repondre)}`); return; }
      closeM(); toast(`Relance envoyée à ${dest.join(', ')}`);
      await apresEnvoi();
      renderBody();
      return;
    }
    err(`${test ? 'Test non envoyé' : 'Relance non envoyée'} : ${msg || 'réponse illisible'}`);
  }

  // ---- relance groupée (demande de Charles du 02/12/2026) : plusieurs clients cochés, relancés en une fois. Chaque client
  // reçoit le texte du modèle choisi, sans retouche ; les envois partent un par un par la fonction « relance », avec les mêmes
  // contrôles qu'un envoi seul (verrou d'ouverture, factures relues dans Archie, un envoi par client et par jour, 100 emails par 24 h).
  const MAX_EMAILS_24H = 100; // garde-fou de la fonction d'envoi (offre Resend : 100 emails par jour, tous emails confondus)
  const selRel = () => (S().selRel ||= new Set());
  const relancables = () => (S().relances?.clients || []).filter((c) => c.group_uuid && !c.exclu && !c.parti);
  /** Clients cochés par « tout cocher » : à relancer aujourd'hui, avec un contact, et dont l'impayé n'est pas couvert par un avoir. */
  const aCocher = () => relancables().filter((c) => (!ctx.visibles || ctx.visibles().has(c.group_uuid)) && c.contacts?.length && c.couverture !== 'totale' && relanceProposee(c, S().relances.aujourdhui).aRelancer);
  /** Avancement de la relance groupée (affiché dans la barre de sélection, fenêtre fermée ou non). */
  function avancementMasse() {
    const M = S().masse; if (!M || (!M.enCours && !M.fini) || !M.envoi) return '';
    const faits = M.L.filter((x) => x.etat === 'ok').length, rates = M.L.filter((x) => x.etat === 'erreur').length, total = M.envoi.length;
    return M.enCours
      ? `<span class="masse-av"><span class="spin"></span> Relance groupée en cours : <b>${faits + rates} / ${total}</b>${rates ? ` · ${rates} non envoyée${rates > 1 ? 's' : ''}` : ''}${M.arret ? ' · arrêt demandé' : ''} <button class="link" onclick="A.voirMasse()">voir</button></span>`
      : `<span class="masse-av fini">Relance groupée terminée : <b>${faits} envoyée${faits > 1 ? 's' : ''}</b>${rates ? ` · ${rates} non envoyée${rates > 1 ? 's' : ''}` : ''} <button class="link" onclick="A.voirMasse()">voir le détail</button></span>`;
  }
  function barreSel() {
    const n = selRel().size, av = avancementMasse();
    if (S().masse?.enCours) return av; // une seule relance groupée à la fois
    return av + `<span class="sub">${n ? `<b style="color:var(--ink)">${n} client${n > 1 ? 's' : ''} coché${n > 1 ? 's' : ''}</b>` : 'Cochez des clients pour les relancer en une fois'}</span>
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
    const R = S().relances; if (!R || occupe()) return;
    if (S().masse?.enCours) return voirMasse();
    const C = relancables().filter((c) => selRel().has(c.group_uuid));
    if (!C.length) return;
    const m = $('#modal'); m.className = 'modal large masse'; m.dataset.cle = 'relance-masse';
    m.innerHTML = `<h3>Relance groupée</h3><p class="sub">Préparation…</p>`;
    $('#mbg').classList.add('show');
    let hist = [];
    try {
      if (!S().modeles) await chargerModeles();
      hist = await api().historiqueMasse(C.map((c) => c.group_uuid));
    } catch (e) {
      m.innerHTML = `<h3>Relance groupée</h3><div class="errmsg">${esc(e.message)}</div><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`;
      return;
    }
    const auj = R.aujourdhui;
    const L = C.map((c) => {
      const p = relanceProposee(c, auj);
      const H = hist.filter((h) => h.group_uuid === c.group_uuid);
      const motif = !c.contacts?.length ? 'aucun contact de facturation dans Archie'
        : H.some((h) => jourParis(h.quand) === auj) ? (() => { const h = H.filter((x) => jourParis(x.quand) === auj).pop(); return `déjà relancé aujourd'hui${RL.MOYENS[h.mode] ? ` ${RL.MOYENS[h.mode]}` : ''}${h.par_email ? ` par ${auteurDepuisEmail(h.par_email)}` : ''}${RL.MOYENS[h.mode] ? '' : ` à ${heure(h.quand)}`}`; })()
          : c.couverture === 'totale' ? 'un avoir couvre tout l\'impayé : à imputer dans Archie' : null;
      const attention = c.couverture === 'partielle' ? 'un avoir couvre une partie de l\'impayé' : !p.aRelancer ? `normalement pas avant le ${dfr(p.des)}` : null;
      return { c, code: p.code, propose: p.code, H: H.map((h) => ({ niveau: h.niveau, date: jourParis(h.quand), mode: h.mode })), motif, attention, coche: !motif, etat: null, msg: '' };
    });
    S().masse = { L, opt: { factures: true, rib: Boolean(S().rib), copie: false, repondre: USER.email, service: RL.SERVICE_DEFAUT }, enCours: false, fini: false, confirmer: false };
    dessinMasse();
  }

  /** Rouvre la fenêtre de la relance groupée (en cours ou terminée). */
  function voirMasse() {
    if (!S().masse) return;
    const m = $('#modal'); m.className = 'modal large masse'; m.dataset.cle = 'relance-masse';
    $('#mbg').classList.add('show');
    dessinMasse();
  }
  const CHAMPS_MASSE = '.masse-liste tbody select, .masse-liste tbody input';
  function dessinMasse() {
    const M = S().masse, m = $('#modal');
    if (!M || m.dataset.cle !== 'relance-masse' || !$('#mbg').classList.contains('show')) return;
    const o = M.opt, ferme = !S().relancesManuelles;
    const choisis = M.L.filter((x) => x.coche && !x.motif && x.etat !== 'ok');
    const brouillons = [...new Set(choisis.map((x) => x.code))].filter((k) => (S().modeles.find((mo) => mo.code === k) || {}).statut !== 'valide');
    const faits = M.L.filter((x) => x.etat === 'ok').length, rates = M.L.filter((x) => x.etat === 'erreur').length;
    const etat = (x) => x.etat === 'ok' ? '<span class="badge b-ok">Envoyée</span>'
      : x.etat === 'envoi' ? '<span class="spin"></span> <span class="sub">envoi…</span>'
        : x.etat === 'erreur' ? `<span class="badge b-partiel">Non envoyée</span><div class="sub" style="color:var(--red)">${esc(x.msg)}</div>`
          : x.motif ? `<span class="sub">Écarté : ${esc(x.motif)}</span>` : x.attention ? `<span class="sub" style="color:#92400E">${esc(x.attention)}</span>` : '';
    const codes = (c) => ['niveau1', 'niveau2', 'niveau3', c.particulier ? 'niveau4_particulier' : 'niveau4', 'ultime'];
    const bloque = M.enCours || M.fini;
    // la fenêtre est redessinée à chaque changement (modèle, case, avancement) : on garde l'endroit où l'on était dans la liste
    const liste = m.querySelector('.masse-liste'), place = liste ? { liste: liste.scrollTop, fenetre: m.scrollTop, champ: [...m.querySelectorAll(CHAMPS_MASSE)].indexOf(document.activeElement) } : null;
    m.innerHTML = `<h3>Relance groupée · ${M.L.length} client${M.L.length > 1 ? 's' : ''}</h3>
      ${ferme ? `<div class="warn">L'envoi des relances aux clients n'est pas encore ouvert : seul « M'envoyer un test » est possible pour l'instant.</div>` : ''}
      ${brouillons.length ? `<div class="warn">Texte encore en brouillon : ${brouillons.map((k) => esc(libModele(k))).join(', ')}. Relisez-le dans « Textes des relances » avant d'envoyer.</div>` : ''}
      ${choisis.length > MAX_EMAILS_24H ? `<div class="warn">${choisis.length} relances cochées : au plus ${MAX_EMAILS_24H} emails partent sur 24 heures (tous emails confondus). Les suivantes seront refusées : relancez-les demain.</div>` : ''}
      ${M.enCours && !M.test ? `<div class="info-envoi">Envoi en cours : vous pouvez fermer cette fenêtre et continuer à travailler, les relances partent en arrière-plan (avancement au-dessus de la liste). <b>Ne fermez pas et ne rechargez pas la page</b> avant la fin, sinon les relances restantes ne partiront pas.</div>` : ''}
      <p class="sub">Chaque client reçoit le texte du modèle indiqué, sans retouche, avec ses factures. Juste avant chaque envoi, les factures sont relues dans Archie : une facture payée ou modifiée bloque l'envoi pour ce client. Pour adapter le texte d'un client, relancez-le seul.</p>
      <div class="masse-liste"><table><thead><tr><th style="width:28px"></th><th>Client</th><th style="width:130px">Dernière relance</th><th>Modèle</th><th class="num">Reste dû</th><th style="width:130px">État</th></tr></thead><tbody>
      ${M.L.map((x, i) => `<tr class="${x.motif ? 'err' : ''}"><td>${x.motif || x.etat === 'ok' ? '' : `<input type="checkbox" class="cb" ${x.coche ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseCoche(${i},this.checked)">`}</td>
        <td><div class="strong">${esc(x.c.client)}</div><div class="sub">${x.c.factures.length} facture(s) · retard ${x.c.retard_max} j</div>${x.c.contacts?.length ? `<div class="sub" style="overflow-wrap:anywhere">✉ ${esc(x.c.contacts.join(', '))} · « ${esc(RL.saluer('Bonjour,', RL.prenomClient(x.c)))} »</div>` : ''}</td>
        <td class="c-rel">${RL.derniereRelanceHtml(x.c, S().relances.aujourdhui, { rappels: false })}</td>
        <td>${x.motif ? '' : `<select class="search" style="width:auto;max-width:300px;padding:4px 8px;font-size:12.5px" ${bloque || x.etat === 'ok' ? 'disabled' : ''} onchange="A.masseModele(${i},this.value)">${codes(x.c).map((k) => `<option value="${k}" ${k === x.code ? 'selected' : ''}>${esc(libModele(k))}${k === x.propose ? ' (proposé)' : ''}</option>`).join('')}</select>`}</td>
        <td class="num strong" style="white-space:nowrap">${eur(x.c.total)}</td><td>${etat(x)}</td></tr>`).join('')}
      </tbody></table></div>
      <div class="emailform">
        <label for="rm-rep">Réponses à</label><input class="t" id="rm-rep" value="${esc(o.repondre)}" placeholder="prenom@thebureau.paris" autocomplete="off" ${bloque ? 'disabled' : ''} oninput="A.masseOpt('repondre',this.value)">
        <label for="rm-service">Signature</label><input class="t" id="rm-service" list="rm-services" value="${esc(o.service)}" maxlength="60" ${bloque ? 'disabled' : ''} oninput="A.masseOpt('service',this.value)">
        <datalist id="rm-services">${RL.SERVICES.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>
        <label class="check"><input type="checkbox" ${o.factures ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseOpt('factures',this.checked)"> Joindre les factures de chaque client (PDF Archie)</label>
        ${S().rib ? `<label class="check"><input type="checkbox" ${o.rib ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseOpt('rib',this.checked)"> Joindre le RIB Themis Banque (PDF)</label>` : '<p class="sub">Aucun RIB actif à joindre.</p>'}
        <label class="check"><input type="checkbox" ${o.copie ? 'checked' : ''} ${bloque ? 'disabled' : ''} onchange="A.masseOpt('copie',this.checked)"> ${libCopie('de chaque relance ')}</label>
        ${relais() ? '<p class="sub">Depuis le tableau de bord, chaque relance part aux contacts de facturation du client dans Archie ; le test et les copies partent à l\'adresse « Réponses à ».</p>' : ''}
        <div class="errmsg" id="rm-err">${esc(M.erreur || '')}</div>
      </div>
      <div class="row">${M.fini ? `<span class="sub">${faits} relance${faits > 1 ? 's' : ''} envoyée${faits > 1 ? 's' : ''}${rates ? ` · ${rates} non envoyée${rates > 1 ? 's' : ''}` : ''}</span>` : ''}<span class="spacer"></span>
        ${M.enCours && !M.test ? `<button class="btn" onclick="A.arreterMasse()" ${M.arret ? 'disabled' : ''} title="Les relances déjà parties restent envoyées ; celles qui restent ne partent pas">${M.arret ? 'Arrêt demandé…' : 'Arrêter les envois restants'}</button>` : ''}
        <button class="btn" onclick="A.fermer()" ${M.enCours && M.test ? 'disabled' : ''}>${M.fini || M.enCours ? 'Fermer' : 'Annuler'}</button>
        ${M.fini ? '' : `<button class="btn" id="rm-test" ${M.enCours || !choisis.length ? 'disabled' : ''} onclick="A.envoyerMasse(true)" title="Le premier client coché, envoyé à vous seul">M'envoyer un test</button>
        <button class="btn ${M.confirmer ? 'danger' : 'primary'}" ${ferme || !choisis.length || M.enCours ? 'disabled' : ''} ${ferme ? 'title="Envoi aux clients pas encore ouvert"' : ''} onclick="A.envoyerMasse(false)">${M.enCours ? 'Envoi en cours…' : M.confirmer ? `Confirmer : envoyer ${choisis.length} relance${choisis.length > 1 ? 's' : ''} aux clients` : `Envoyer ${choisis.length} relance${choisis.length > 1 ? 's' : ''}`}</button>`}</div>`;
    if (place) {
      const l = m.querySelector('.masse-liste'); if (l) l.scrollTop = place.liste;
      m.scrollTop = place.fenetre;
      if (place.champ >= 0) m.querySelectorAll(CHAMPS_MASSE)[place.champ]?.focus({ preventScroll: true });
    }
  }

  /** Objet et texte d'un client de la relance groupée : le modèle rendu tel quel, comme dans « Relancer » avant retouche. */
  function texteMasse(x, o) {
    const mo = S().modeles.find((k) => k.code === x.code) || {};
    const trame = (S().modeles.find((k) => k.code === 'ultime') || {}).corps || '';
    const v = RL.variablesRelance(x.c, S().relances.aujourdhui, x.H, trame, o.rib && S().rib ? S().rib.mention : '');
    v.signature = ''; // la fonction d'envoi pose la signature (service + logo)
    let texte = RL.rendreModele(mo.corps || '', v).replace(/\s+$/, '');
    if (!o.factures) texte = phraseFactures(texte, false);
    return { objet: RL.rendreModele(mo.objet || '', v).trim(), texte, valide: mo.statut === 'valide' };
  }

  async function appelMasse(x, o, test) {
    const c = x.c, t = texteMasse(x, o);
    try {
      const r = await api().envoyer({
        quoi: 'envoyer', test, group_uuid: c.group_uuid, client: c.client, modele: x.code,
        factures: c.factures.map((f) => ({ uuid: f.uuid, space: f.space, ref: f.ref, reste: f.reste })),
        destinataires: test ? [] : c.contacts, repondre_a: o.repondre, copie_moi: o.copie, joindre_factures: o.factures, joindre_rib: Boolean(o.rib && S().rib),
        objet: t.objet, texte: t.texte, service: o.service, confirme_renvoi: false,
      });
      if (r.data?.email) S().emails = [...(S().emails || []).filter((e) => e.id !== r.data.email.id), r.data.email];
      if (r.msg) return { ok: false, statut: r.statut, msg: r.msg };
      return r.data?.email?.statut === 'ok' ? { ok: true } : { ok: false, statut: 0, msg: 'réponse illisible' };
    } catch (e) { return { ok: false, statut: 0, msg: e.message }; }
  }

  async function envoyerMasse(test) {
    const M = S().masse; if (!M || M.enCours || M.fini || occupe()) return;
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
      M.enCours = true; M.test = true; occupe(true); dessinMasse();
      const r = await appelMasse(x, o, true);
      M.enCours = false; M.test = false; occupe(false);
      if (r.ok) { journal('test de relance groupée', { resultat: `${x.c.client} · ${libModele(x.code)} · ${moi(o.repondre)}` }); toast(`Test envoyé à ${moi(o.repondre)} (${x.c.client})`); }
      else M.erreur = `Test non envoyé : ${r.msg}`;
      return dessinMasse();
    }
    if (!S().relancesManuelles) { M.erreur = 'L\'envoi des relances aux clients n\'est pas encore ouvert.'; return dessinMasse(); }
    if (!M.confirmer) { M.confirmer = true; return dessinMasse(); } // deuxième clic pour confirmer
    // Envoi en arrière-plan (demande de Charles, 04/12/2026) : la fenêtre peut être fermée, l'avancement s'affiche au-dessus
    // de la liste et la page prévient avant d'être quittée. Une seule relance groupée à la fois.
    M.confirmer = false; M.enCours = true; M.arret = false; M.envoi = choisis;
    const maj = () => { try { dessinMasse(); majSel(); } catch (e) { console.warn('Affichage de la relance groupée :', e?.message); } };
    try {
    for (const x of choisis) {
      if (M.arret) { x.etat = 'erreur'; x.msg = 'non envoyée : envoi arrêté à votre demande'; continue; }
      x.etat = 'envoi'; maj();
      const r = await appelMasse(x, o, false);
      if (r.ok) { x.etat = 'ok'; selRel().delete(x.c.group_uuid); journal('relance envoyée', { resultat: `${x.c.client} · ${libModele(x.code)} · ${(x.c.contacts || []).join(', ')} (relance groupée)` }); maj(); continue; }
      x.etat = 'erreur'; x.msg = r.msg; maj();
      if (r.statut === 429 || r.statut === 403 || r.statut === 401) { // limite des 24 h atteinte, envoi refermé ou session terminée : on s'arrête là
        for (const y of choisis) if (!y.etat) { y.etat = 'erreur'; y.msg = 'non envoyée : envoi arrêté (voir plus haut)'; }
        break;
      }
    }
    } catch (e) { // incident imprévu dans la page : on arrête proprement, rien ne reste « en cours »
      for (const y of choisis) if (!y.etat || y.etat === 'envoi') { y.etat = 'erreur'; y.msg = `non envoyée : incident dans la page (${e?.message || e}), vérifiez l'historique du client`; }
    }
    M.enCours = false; M.fini = true;
    const n = M.L.filter((x) => x.etat === 'ok').length, k = M.L.filter((x) => x.etat === 'erreur').length;
    toast(`Relance groupée terminée : ${n} envoyée${n > 1 ? 's' : ''}${k ? ` · ${k} non envoyée${k > 1 ? 's' : ''}` : ''}`);
    dessinMasse();
    if (n) await apresEnvoi();
    renderBody();
  }

  async function chargerModeles() {
    // modèles ; RIB joint aux relances (parametres.relances_rib) ; envoi aux clients ouvert ou non (relances_manuelles_actives)
    const k = await api().contexte();
    S().modeles = k.modeles; S().rib = k.rib; S().relancesManuelles = k.manuelles;
  }

  async function voirEmail(id) {
    const e = (S().emails || []).find((x) => x.id === id); if (!e) return;
    const m = $('#modal');
    m.className = 'modal large'; m.dataset.cle = '';
    m.innerHTML = `<h3>${esc(e.objet)}</h3><div class="kv"><span>${e.statut === 'ok' ? 'Envoyé le' : 'Tenté le'}</span><b>${quandFr(e.envoye_le || e.cree_le)} par ${esc(e.par_email)}</b>
      <span>À</span><b>${esc((e.destinataires || []).join(', '))}</b>${(e.copie || []).length ? `<span>Copie cachée</span><b>${esc(e.copie.join(', '))}</b>` : ''}
      <span>Client</span><b>${esc(e.client || '—')}</b>${e.factures?.length ? `<span>Factures</span><b>${esc(e.factures.join(', '))}</b>` : ''}<span>Motif</span><b>${esc(e.motif || '—')}</b>
      ${e.statut === 'erreur' ? `<span>Erreur</span><b class="errmsg">${esc(e.erreur || '')}</b>` : ''}</div>
      <pre class="mailtexte" id="em-voir">Chargement…</pre><div class="row"><button class="btn" onclick="A.fermer()">Fermer</button></div>`;
    $('#mbg').classList.add('show');
    let texte; try { texte = await api().emailTexte(id); } catch (e) { texte = `Texte illisible : ${e.message}`; }
    const p = $('#em-voir'); if (p) p.textContent = texte;
  }

  /** « Ne pas relancer » : le client sort des relances jusqu'à sa réintégration (liste partagée par les deux écrans). */
  const apresExclusion = async () => { if (ctx.apresExclusion) return ctx.apresExclusion(); await apresEnvoi(); renderBody(); };
  function exclureBox(g) {
    const c = S().relances?.clients.find((x) => x.group_uuid === g); if (!c) return;
    $('#modal').className = 'modal'; $('#modal').dataset.cle = 'exclure';
    $('#modal').innerHTML = `<h3>Ne plus relancer ${esc(c.client)} ?</h3><p>Le client ne recevra aucune relance tant qu'il n'est pas réintégré.</p>
      <textarea id="motif" rows="2" placeholder="Motif : litige, accord de paiement…"></textarea>
      <div class="row"><button class="btn" onclick="A.fermer()">Annuler</button><button class="btn danger" id="mok">Exclure</button></div>`;
    $('#mok').onclick = async () => {
      const motif = $('#motif').value.trim(); closeM();
      try { await api().exclure(g, c.client, motif); } catch (e) { toast(`Exclusion impossible : ${e.message}`); return; }
      journal('exclusion relances', { resultat: `${c.client}${motif ? ' : ' + motif : ''}` });
      await apresExclusion(); toast('Client exclu des relances');
    };
    $('#mbg').classList.add('show');
  }
  async function reintegrer(g) {
    const c = S().relances?.clients.find((x) => x.group_uuid === g);
    try { await api().reintegrer(g); } catch (e) { toast(`Réintégration impossible : ${e.message}`); return; }
    journal('réintégration relances', { resultat: c?.client || g });
    await apresExclusion(); toast('Client réintégré');
  }

  return {
    chargerModeles, historiqueClient, barreSel, caseRel, aCocher, selRel, majSel, MAX_EMAILS_24H,
    actions: {
      relanceBox, historiqueBox, noterBox, retirerNote, relanceMasse, envoyerMasse, voirEmail, exclureBox, reintegrer, voirMasse,
      arreterMasse: () => { const M = S().masse; if (M?.enCours) { M.arret = true; dessinMasse(); majSel(); } },
      selRel: (g, on) => { if (on) selRel().add(g); else selRel().delete(g); majSel(); },
      selTout: (on) => { for (const c of aCocher()) if (on) selRel().add(c.group_uuid); else selRel().delete(c.group_uuid); renderBody(); },
      selAucun: () => { selRel().clear(); renderBody(); },
      masseCoche: (i, on) => { const x = S().masse?.L[i]; if (x) { x.coche = on; S().masse.confirmer = false; dessinMasse(); } },
      masseModele: (i, v) => { const x = S().masse?.L[i]; if (x) { x.code = v; S().masse.confirmer = false; dessinMasse(); } },
      masseOpt: (k, v) => { if (!S().masse) return; S().masse.opt[k] = v; S().masse.confirmer = false; if (typeof v === 'boolean') dessinMasse(); },
    },
  };
}
