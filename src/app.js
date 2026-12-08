import { initializeApp } from 'firebase/app';
import { getAuth, onAuthStateChanged, signInAnonymously, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, signOut } from 'firebase/auth';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, collection, getDoc, setDoc, deleteDoc, query, where, onSnapshot, writeBatch } from 'firebase/firestore';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
let db;
try { db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) }); }
catch (e) { db = initializeFirestore(app, {}); }

/* ---------- helpers ---------- */
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => ymd(new Date());
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return ymd(d); };
const nowT = () => { const d = new Date(); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const mins = (a, b) => { if (!a || !b) return null; const [h1, m1] = a.split(':').map(Number), [h2, m2] = b.split(':').map(Number); let m = (h2 * 60 + m2) - (h1 * 60 + m1); if (m < 0) m += 1440; return m; };
const hm = m => m == null ? '—' : Math.floor(m / 60) + ':' + pad(m % 60);
const itD = s => { const [y, m, d] = String(s).split('-'); return d ? d + '/' + m + '/' + y : s; };
const ls = { get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }, del(k) { try { localStorage.removeItem(k); } catch (e) { } } };
const newId = () => 'v' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const status = t => { $('st').textContent = t; };
const errText = e => e?.code === 'permission-denied' ? 'permesso negato' : (e?.message || 'errore');

const ADMIN_EMAILS = ['hangar.albrizio@gmail.com'];

let user = null, isAdmin = false, code = ls.get('rv_codice'), editId = null, editOrig = null;
let pilotFlights = [], adminFlights = [], unsubP = null, unsubD = null, campoCode = null;

/* ---------- views ---------- */
let view = location.hash === '#direttore' ? 'D' : 'P';
function render() {
  const needCode = view === 'P' && !isAdmin && !code;
  $('vCode').classList.toggle('hide', !needCode);
  $('vP').classList.toggle('hide', view !== 'P' || needCode);
  $('vD').classList.toggle('hide', view !== 'D');
  $('tP').setAttribute('aria-selected', view === 'P');
  $('tD').setAttribute('aria-selected', view === 'D');
  $('dLogin').classList.toggle('hide', isAdmin);
  $('dCont').classList.toggle('hide', !isAdmin);
}
function show(v) { view = v; const h = v === 'D' ? '#direttore' : '#pilota'; if (location.hash !== h) history.replaceState(null, '', h); render(); }
$('tP').onclick = () => show('P');
$('tD').onclick = () => show('D');
addEventListener('hashchange', () => show(location.hash === '#direttore' ? 'D' : 'P'));

const netUI = () => $('net').classList.toggle('hide', navigator.onLine);
addEventListener('online', netUI); addEventListener('offline', netUI); netUI();

const ask = (t, p) => new Promise(res => { $('dlgT').textContent = t; $('dlgP').textContent = p; const d = $('dlg'); $('dlgOk').onclick = () => { d.close(); res(true); }; $('dlgNo').onclick = () => { d.close(); res(false); }; d.showModal(); });

/* ---------- codice del campo ---------- */
async function joinWithCode(c) {
  await setDoc(doc(db, 'piloti', user.uid), { codice: c, quando: new Date().toISOString() });
}
$('cf').addEventListener('submit', async e => {
  e.preventDefault();
  const c = $('cIn').value.trim().toUpperCase();
  $('cMsg').textContent = '';
  if (!/^[A-Z0-9]{4,20}$/.test(c)) { $('cMsg').textContent = 'Il codice è fatto di 4–20 lettere o cifre.'; return; }
  if (!user) { $('cMsg').textContent = 'Connessione in corso, riprova tra un attimo.'; return; }
  $('cBtn').disabled = true;
  try {
    const s = await getDoc(doc(db, 'codici', c));
    if (!s.exists()) { $('cMsg').textContent = 'Codice non valido.'; return; }
    await joinWithCode(c);
    code = c; ls.set('rv_codice', c); render(); startPilot();
  } catch (err) {
    $('cMsg').textContent = navigator.onLine ? 'Codice non valido o non verificabile (' + errText(err) + ').' : 'Serve la connessione per verificare il codice la prima volta.';
  } finally { $('cBtn').disabled = false; }
});
// Un "permesso negato" può essere solo un ritardo nella registrazione del dispositivo:
// prima di chiedere un nuovo codice controlla che quello salvato non esista più.
let verifying = false;
async function verifyCode() {
  if (verifying || !code || isAdmin) return; verifying = true;
  try {
    const s = await getDoc(doc(db, 'codici', code));
    if (!s.exists()) codeRevoked();
    else { await joinWithCode(code); setTimeout(startPilot, 1500); }
  } catch (e) { setTimeout(startPilot, 5000); }
  finally { verifying = false; }
}
function codeRevoked() {
  code = null; ls.del('rv_codice');
  if (unsubP) { unsubP(); unsubP = null; }
  render();
  $('cMsg').textContent = 'Il codice del campo è cambiato: inserisci quello nuovo.';
}

/* ---------- pilota: form ---------- */
function resetForm() {
  $('f').reset(); editId = null; editOrig = null; $('fSave').textContent = 'Registra volo';
  $('fData').value = today(); $('fPil').value = ls.get('rv_pil') || ''; $('fMar').value = ls.get('rv_mar') || '';
  $('fPob').value = 1; $('fLdg').value = 1; updDur();
}
const updDur = () => { const m = mins($('fDec').value, $('fAtt').value); $('fDur').textContent = m == null ? '' : 'Durata ' + hm(m); };
document.querySelectorAll('[data-now]').forEach(b => b.onclick = () => { $(b.dataset.now).value = nowT(); updDur(); });
$('fDec').oninput = $('fAtt').oninput = updDur;
$('fReset').onclick = () => { resetForm(); msg(''); };
const msg = (t, k) => { $('fMsg').textContent = t; $('fMsg').className = 'msg ' + (k || ''); };

function writeFlight(rec) {
  // Con la cache offline la scrittura compare subito; la promessa si risolve quando il server conferma.
  const p = setDoc(doc(db, 'voli', rec.id), rec);
  p.catch(err => {
    if (err?.code === 'permission-denied' && !isAdmin) { msg('Il registro non ha accettato il volo: controllo il codice del campo…', 'err'); verifyCode(); }
    else msg('Il volo non è stato accettato dal registro: ' + errText(err), 'err');
  });
  return p;
}

$('f').addEventListener('submit', e => {
  e.preventDefault();
  if (!user) { msg('Connessione in corso, riprova tra un attimo.', 'err'); return; }
  const rec = {
    data: $('fData').value, pilota: $('fPil').value.trim(), marche: $('fMar').value.trim().toUpperCase(), tipo: $('fTipo').value,
    decollo: $('fDec').value, atterraggio: $('fAtt').value, dest: $('fDest').value.trim(),
    pob: Math.max(1, Math.min(4, +$('fPob').value || 1)), ldg: Math.max(0, Math.min(50, +$('fLdg').value || 0)), note: $('fNote').value.trim()
  };
  if (!rec.data || !rec.pilota || !rec.marche || !rec.decollo) { msg('Servono data, pilota, marche e orario di decollo.', 'err'); return; }
  const id = editId || newId();
  const base = editOrig || { uid: user.uid, codice: code || campoCode || '', creato: new Date().toISOString() };
  Object.assign(rec, { id, uid: base.uid, codice: base.codice, creato: base.creato, modificato: new Date().toISOString() });
  if (isAdmin) rec.modificatoDa = user.email;
  writeFlight(rec);
  if (!isAdmin) { ls.set('rv_pil', rec.pilota); ls.set('rv_mar', rec.marche); }
  const wasEdit = !!editId;
  msg(wasEdit ? 'Modifiche salvate.' : rec.atterraggio ? 'Volo registrato. Buon rientro!' : 'Decollo registrato: chiudi il volo da «In volo ora» quando atterri.', 'ok');
  resetForm();
  if (wasEdit && isAdmin) show('D');
});

/* ---------- pilota: liste ---------- */
function startPilot() {
  if (unsubP) unsubP();
  const q = query(collection(db, 'voli'), where('data', 'in', [daysAgo(2), daysAgo(1), today()]));
  unsubP = onSnapshot(q, { includeMetadataChanges: true }, snap => {
    pilotFlights = snap.docs.map(d => ({ ...d.data(), id: d.id, _pending: d.metadata.hasPendingWrites }));
    renderPilot();
    status(snap.metadata.fromCache ? 'Dati dal telefono (in attesa di rete)' : 'Collegato al registro LO04');
  }, err => {
    if (err?.code === 'permission-denied' && !isAdmin) verifyCode();
    else status('Errore di lettura: ' + errText(err));
  });
}
function renderPilot() {
  const sorted = [...pilotFlights].sort((a, b) => (b.data + b.decollo).localeCompare(a.data + a.decollo));
  const open = sorted.filter(x => !x.atterraggio);
  $('openList').innerHTML = open.length ? open.map(x => `<div class="open"><div><b class="mono">${esc(x.marche)}</b> · ${esc(x.pilota)}<br><span>Decollato alle ${esc(x.decollo)} del ${esc(itD(x.data))} · ${esc(x.tipo)}</span></div>${(x.uid === user?.uid || isAdmin) ? `<button class="pri" data-land="${esc(x.id)}">Atterrato ora</button>` : ''}</div>`).join('') : '<p class="empty">Nessun aereo in volo.</p>';
  const mine = sorted.filter(x => x.uid === user?.uid);
  $('mine').innerHTML = mine.length ? mine.map(x => `<div class="row"><div><b class="mono">${esc(x.marche)}</b> · ${esc(itD(x.data))} ${esc(x.decollo)}–${esc(x.atterraggio || '…')}<br><span>${esc(x.pilota)} · ${esc(x.tipo)}${x._pending ? ' · in attesa di invio' : ''}</span></div><button data-myed="${esc(x.id)}">Modifica</button></div>`).join('') : '<p class="empty">Nessun volo registrato da questo telefono negli ultimi giorni.</p>';
}
$('openList').addEventListener('click', e => {
  const b = e.target.closest('[data-land]'); if (!b) return;
  const x = pilotFlights.find(f => f.id === b.dataset.land) || adminFlights.find(f => f.id === b.dataset.land); if (!x) return;
  const { _pending, ...clean } = x;
  writeFlight({ ...clean, atterraggio: nowT(), modificato: new Date().toISOString() });
});
function loadIntoForm(x) {
  const { _pending, ...clean } = x;
  editId = x.id; editOrig = clean;
  $('fData').value = x.data; $('fPil').value = x.pilota; $('fMar').value = x.marche; $('fTipo').value = x.tipo || 'Locale';
  $('fDec').value = x.decollo; $('fAtt').value = x.atterraggio || ''; $('fDest').value = x.dest || '';
  $('fPob').value = x.pob || 1; $('fLdg').value = x.ldg ?? 1; $('fNote').value = x.note || '';
  $('fSave').textContent = 'Salva modifiche'; updDur(); msg('Stai modificando un volo già registrato.');
  show('P'); scrollTo(0, 0);
}
$('mine').addEventListener('click', e => { const b = e.target.closest('[data-myed]'); if (!b) return; const x = pilotFlights.find(f => f.id === b.dataset.myed); if (x) loadIntoForm(x); });

/* ---------- direttore ---------- */
$('dGo').onclick = async () => {
  $('dLMsg').textContent = '';
  const prov = new GoogleAuthProvider(); prov.setCustomParameters({ prompt: 'select_account' });
  try { await signInWithPopup(auth, prov); }
  catch (err) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported'].includes(err?.code)) { await signInWithRedirect(auth, prov); return; }
    if (err?.code !== 'auth/popup-closed-by-user' && err?.code !== 'auth/cancelled-popup-request') $('dLMsg').textContent = 'Accesso non riuscito: ' + errText(err);
  }
};
getRedirectResult(auth).catch(err => { $('dLMsg').textContent = 'Accesso non riuscito: ' + errText(err); });
$('dOut').onclick = async () => { await signOut(auth); };

$('dDa').value = ls.get('rv_dDa') || ymd(new Date(new Date().getFullYear(), new Date().getMonth(), 1));
$('dA').value = ls.get('rv_dA') || today();
['dDa', 'dA'].forEach(i => $(i).onchange = () => { ls.set('rv_' + i, $(i).value); startAdmin(); });
['dPil', 'dMar'].forEach(i => $(i).oninput = renderAdmin);

function startAdmin() {
  if (unsubD) unsubD();
  const da = $('dDa').value || '2000-01-01', a = $('dA').value || '2999-12-31';
  const q = query(collection(db, 'voli'), where('data', '>=', da), where('data', '<=', a));
  unsubD = onSnapshot(q, snap => { adminFlights = snap.docs.map(d => ({ ...d.data(), id: d.id })); renderAdmin(); },
    err => { $('dMsg').textContent = 'Errore di lettura: ' + errText(err); $('dMsg').className = 'msg err'; });
  getDoc(doc(db, 'config', 'campo')).then(s => { campoCode = s.exists() ? s.data().codice : null; $('cCur').textContent = campoCode || 'non impostato'; })
    .catch(err => { $('cCur').textContent = '—'; });
}
function filtered() {
  const p = $('dPil').value.trim().toLowerCase(), m = $('dMar').value.trim().toLowerCase();
  return adminFlights.filter(x => (!p || String(x.pilota).toLowerCase().includes(p)) && (!m || String(x.marche).toLowerCase().includes(m)))
    .sort((x, y) => (x.data + x.decollo).localeCompare(y.data + y.decollo));
}
function renderAdmin() {
  const r = filtered();
  $('kV').textContent = r.length; $('kH').textContent = hm(r.reduce((s, x) => s + (mins(x.decollo, x.atterraggio) || 0), 0)); $('kL').textContent = r.reduce((s, x) => s + (+x.ldg || 0), 0);
  $('dEmpty').classList.toggle('hide', r.length > 0);
  $('dBody').innerHTML = r.map(x => `<tr><td>${esc(itD(x.data))}</td><td>${esc(x.pilota)}</td><td class="mono">${esc(x.marche)}</td><td class="n">${esc(x.decollo)}</td><td class="n">${x.atterraggio ? esc(x.atterraggio) : '<b style="color:var(--acc)">in volo</b>'}</td><td class="n">${hm(mins(x.decollo, x.atterraggio))}</td><td>${esc(x.tipo)}${x.dest ? ' · ' + esc(x.dest) : ''}${x.note ? '<br><small style="color:var(--mut)">' + esc(x.note) + '</small>' : ''}</td><td class="n">${esc(x.pob)}</td><td class="n">${esc(x.ldg)}</td><td style="white-space:nowrap"><button class="ed" data-ed="${esc(x.id)}">Modifica</button> <button class="ed" data-del="${esc(x.id)}">Elimina</button></td></tr>`).join('');
}
$('dBody').addEventListener('click', async e => {
  const ed = e.target.closest('[data-ed]'), de = e.target.closest('[data-del]');
  if (ed) { const x = adminFlights.find(f => f.id === ed.dataset.ed); if (x) loadIntoForm(x); }
  if (de) {
    const x = adminFlights.find(f => f.id === de.dataset.del); if (!x) return;
    if (await ask('Eliminare questo volo?', `${x.marche} · ${x.pilota} · ${itD(x.data)} ${x.decollo}. L'operazione non si può annullare.`))
      deleteDoc(doc(db, 'voli', x.id)).catch(err => { $('dMsg').textContent = 'Eliminazione non riuscita: ' + errText(err); $('dMsg').className = 'msg err'; });
  }
});

const download = (name, data, type) => { const u = URL.createObjectURL(new Blob([data], { type })); const a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 3000); };
const period = () => { const a = $('dDa').value, b = $('dA').value; return `dal ${a ? itD(a) : 'inizio'} al ${b ? itD(b) : 'oggi'}`; };
$('dCsv').onclick = () => {
  const r = filtered(), q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
  const rows = [['Data', 'Pilota', 'Marche', 'Tipo', 'Destinazione', 'Decollo', 'Atterraggio', 'Durata', 'POB', 'Atterraggi', 'Note']]
    .concat(r.map(x => [itD(x.data), x.pilota, x.marche, x.tipo, x.dest, x.decollo, x.atterraggio, hm(mins(x.decollo, x.atterraggio)), x.pob, x.ldg, x.note]));
  download('registro-voli-LO04-' + today() + '.csv', '﻿' + rows.map(r => r.map(q).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
};
$('dPrint').onclick = () => {
  const r = filtered(), tot = r.reduce((s, x) => s + (mins(x.decollo, x.atterraggio) || 0), 0);
  const html = `<!DOCTYPE html><html lang="it"><head><meta charset="utf-8"><title>Registro voli LO04</title><style>body{font:11pt/1.35 Arial,sans-serif;margin:0;color:#000}h1{font-size:16pt;margin:0}p{margin:4px 0 12px}table{width:100%;border-collapse:collapse}th,td{border:1px solid #444;padding:4px 5px;font-size:9.5pt;text-align:left}th{background:#e8e8e8}.r{text-align:right}.f{margin-top:28px;display:flex;justify-content:space-between}@page{size:A4 landscape;margin:12mm}</style></head><body>
<h1>Registro dei voli – Aviosuperficie Massalengo (LO04)</h1><p>Periodo: ${esc(period())} · Voli: ${r.length} · Ore: ${hm(tot)} · Stampato il ${itD(today())}</p>
<table><thead><tr><th>#</th><th>Data</th><th>Pilota</th><th>Marche</th><th>Tipo</th><th>Destinazione</th><th>Decollo</th><th>Atterr.</th><th>Durata</th><th>POB</th><th>Ldg</th><th>Note</th></tr></thead><tbody>
${r.map((x, i) => `<tr><td class="r">${i + 1}</td><td>${esc(itD(x.data))}</td><td>${esc(x.pilota)}</td><td>${esc(x.marche)}</td><td>${esc(x.tipo)}</td><td>${esc(x.dest)}</td><td>${esc(x.decollo)}</td><td>${esc(x.atterraggio || 'in volo')}</td><td class="r">${hm(mins(x.decollo, x.atterraggio))}</td><td class="r">${esc(x.pob)}</td><td class="r">${esc(x.ldg)}</td><td>${esc(x.note)}</td></tr>`).join('')}
</tbody></table><div class="f"><span>Data ____________________</span><span>Firma del direttore ______________________________</span></div>
<script>addEventListener('load',()=>setTimeout(()=>print(),200))<\/script></body></html>`;
  const w = window.open('', '_blank');
  if (w) { w.document.open(); w.document.write(html); w.document.close(); return; }
  const fr = document.createElement('iframe'); fr.style.cssText = 'position:fixed;width:0;height:0;border:0'; document.body.appendChild(fr);
  const d = fr.contentWindow.document; d.open(); d.write(html); d.close(); setTimeout(() => fr.remove(), 60000);
};

/* codice del campo */
$('cGen').onclick = () => { const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const b = crypto.getRandomValues(new Uint8Array(6)); $('cNew').value = [...b].map(x => A[x % A.length]).join(''); };
$('cSet').onclick = async () => {
  const c = $('cNew').value.trim().toUpperCase(); const m = $('cSMsg');
  if (!/^[A-Z0-9]{4,20}$/.test(c)) { m.textContent = 'Usa 4–20 lettere o cifre, senza spazi.'; m.className = 'msg err'; return; }
  if (c === campoCode) { m.textContent = 'È già il codice attuale.'; m.className = 'msg err'; return; }
  if (campoCode && !await ask('Cambiare il codice del campo?', `Il nuovo codice sarà ${c}. Tutti i piloti dovranno inserirlo al prossimo uso; i voli registrati restano.`)) return;
  try {
    const b = writeBatch(db);
    b.set(doc(db, 'codici', c), { creato: new Date().toISOString(), da: user.email });
    if (campoCode) b.delete(doc(db, 'codici', campoCode));
    b.set(doc(db, 'config', 'campo'), { codice: c, aggiornato: new Date().toISOString() });
    await b.commit();
    campoCode = c; $('cCur').textContent = c; $('cNew').value = '';
    m.textContent = 'Codice impostato. Comunicalo ai piloti (per esempio appeso in hangar).'; m.className = 'msg ok';
  } catch (err) { m.textContent = 'Non riuscito: ' + errText(err); m.className = 'msg err'; }
};

/* ---------- auth ---------- */
onAuthStateChanged(auth, async u => {
  if (unsubD) { unsubD(); unsubD = null; }
  if (!u) {
    isAdmin = false; user = null; render();
    signInAnonymously(auth).catch(err => status(navigator.onLine ? 'Accesso non riuscito: ' + errText(err) : 'Senza rete: apri l\'app una prima volta con la connessione.'));
    return;
  }
  user = u;
  isAdmin = !u.isAnonymous && !!u.email && ADMIN_EMAILS.includes(u.email) && u.emailVerified;
  if (!u.isAnonymous && !isAdmin) {
    $('dLMsg').textContent = `L'account ${u.email} non è abilitato come direttore.`;
    await signOut(auth); return;
  }
  render();
  if (isAdmin) {
    $('dWho').textContent = 'Collegato come ' + u.email;
    startAdmin(); startPilot();
  } else if (code) {
    let started = false; const go = () => { if (!started) { started = true; startPilot(); } };
    joinWithCode(code).then(go).catch(err => { if (err?.code === 'permission-denied') verifyCode(); else go(); });
    setTimeout(go, navigator.onLine ? 4000 : 0); // senza rete: mostra subito i dati salvati sul telefono
  } else status('Inserisci il codice del campo');
});

resetForm(); render();

if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => { }));
