// Test sekcji 📦 Paczki na prawdziwym kodzie z claude/index.html (bez zależności).
// Sprawdza recenzję Dot z 17.12.2026: kody odbioru ukryte, błąd Gmaila ≠ „brak paczek”.
'use strict';
const fs = require('fs');
const path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function grab(name) {
  const start = src.indexOf('  function ' + name + '(');
  if (start < 0) throw new Error('brak funkcji ' + name);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end + 4);
}
function line(re) { const m = src.match(re); if (!m) throw new Error('brak ' + re); return m[0]; }

const code = [
  'function pick(o){for(var i=1;i<arguments.length;i++){if(o&&o[arguments[i]]!=null)return o[arguments[i]];}return undefined;}',
  'function cut(s,n){s=String(s||"");return s.length>n?s.slice(0,n):s;}',
  'function senderName(s){return String(s||"");}',
  'function dateIso(d){return String(d||"");}',
  line(/var PARCELS_QUERY = [^\n]*/), line(/var PARCELS_MAX = [^\n]*/),
  grab('mailText'), grab('parcelsData'),
  'module.exports={mailText:mailText,parcelsData:parcelsData};'
].join('\n');
const m = { exports: {} };
let call;
new Function('module', 'call', code)(m, function () { return call.apply(null, arguments); });
const { mailText, parcelsData } = m.exports;

let fails = 0, n = 0;
function ok(cond, msg) { n++; console.log((cond ? 'OK ' : 'FAIL ') + msg); if (!cond) fails++; }

// 1. kody odbioru i PIN ukryte, numer przesyłki i kod pocztowy zostają
const t = mailText({ plaintextBody: 'Paczka czeka. Kod odbioru: 123456. PIN 4821. Numer 6200123456789012345678. Adres: ul. Długa 1, kod pocztowy 00-950.' });
ok(/Kod odbioru: \[ukryty\]/.test(t) && /PIN \[ukryty\]/.test(t), 'kod odbioru i PIN ukryte');
ok(/6200123456789012345678/.test(t), 'numer przesyłki zostaje');
ok(/kod pocztowy 00-950/.test(t), 'kod pocztowy zostaje');

// 2. prompt nie każe podawać kodu
ok(!/kod odbioru lub PIN/.test(src) && /Nigdy nie podawaj kodów odbioru/.test(src), 'prompt zabrania podawania kodów');
ok(/ok:false, nigdy nie pisz „brak paczek”/.test(src), 'prompt: ok:false ≠ „brak paczek”');

(async () => {
  // 3. Gmail padł na każdym wątku → błąd, nie pusta lista
  call = (ctx, srv, tool) => tool === 'search_threads'
    ? Promise.resolve({ payload: { threads: [{ id: 'a' }, { id: 'b' }] } })
    : Promise.reject(new Error('upstream_error'));
  let err = null;
  try { await parcelsData({}); } catch (e) { err = e; }
  ok(err && err.message === 'upstream_error', 'Gmail bez odpowiedzi → błąd sekcji');

  // 4. search_threads padł → błąd
  call = () => Promise.reject(new Error('timeout'));
  err = null;
  try { await parcelsData({}); } catch (e) { err = e; }
  ok(!!err, 'wyszukiwanie padło → błąd sekcji');

  // 5. naprawdę brak paczek → pusta lista
  call = () => Promise.resolve({ payload: { threads: [] } });
  const empty = await parcelsData({});
  ok(Array.isArray(empty) && empty.length === 0, 'brak maili → pusta lista');

  // 6. jeden wątek padł, drugi działa → paczka widoczna
  call = (ctx, srv, tool, args) => tool === 'search_threads'
    ? Promise.resolve({ payload: { threads: [{ id: 'a' }, { id: 'b' }] } })
    : args.threadId === 'a' ? Promise.reject(new Error('x'))
      : Promise.resolve({ payload: { messages: [{ sender: 'InPost', subject: 'Paczka w drodze', date: '2026-12-17', plaintextBody: 'w drodze' }] } });
  const part = await parcelsData({});
  ok(part.length === 1 && part[0].from === 'InPost', 'częściowy błąd → widać działające paczki');

  console.log(fails ? `BŁĘDY: ${fails}/${n}` : 'WSZYSTKO OK');
  process.exit(fails ? 1 : 0);
})();
