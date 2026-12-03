// Cała tablica w jsdom: prawdziwy claude/index.html, udawane window.claude (baza artefaktu + arkusz Google)
// Uruchom: npm i jsdom@24 && node claude/tests/e2e.js
const fs = require('fs');
const assert = require('assert');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom'); // npm i jsdom@24
const { makeSheet } = require('./test_sdb.js');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

const sheet = makeSheet([['Zakupy', [['Kupione', 'Pozycja', 'Ilość', 'Notatka', 'Dodano', 'ID'], [false, 'Karta sim', '', '', '07.11.2026 13:35', 'z1']]]]);
const artifactWrites = [];
function fakeDb() {
  const snap = (docs) => ({ docs: docs.map(([id, d]) => ({ id, data: () => d })) });
  const coll = (name) => {
    const c = {
      orderBy: () => c, limit: () => c,
      onSnapshot: (cb) => { if (name === 'tasks' || name === 'checkpoints') throw new Error('tasks/checkpoints must not be read from artifact db'); setTimeout(() => cb(snap([])), 0); return () => {}; },
      add: async (d) => { if (name === 'tasks' || name === 'checkpoints') throw new Error('artifact add ' + name); artifactWrites.push(['add', name, d]); return { id: 'x' }; },
    };
    return c;
  };
  return {
    collection: coll,
    doc: (path) => ({
      onSnapshot: (cb) => {
        if (path === 'meta/groups') throw new Error('groups must not be read from artifact db');
        setTimeout(() => cb(path === 'meta/zakupy' ? { exists: true, data: () => ({ spreadsheetId: '1BFtOgQdQzOusLKoBgOLgsc3eAQhKKDZLutEGR9EZQqM' }) } : { exists: false, data: () => null }), 0);
        return () => {};
      },
      set: async (d) => { if (/^(tasks|checkpoints)\//.test(path) || path === 'meta/groups') throw new Error('artifact write ' + path); artifactWrites.push(['set', path, d]); },
      update: async (d) => { if (/^(tasks|checkpoints)\//.test(path)) throw new Error('artifact write ' + path); artifactWrites.push(['update', path, d]); },
      get: async () => ({ exists: false }),
      delete: async () => { artifactWrites.push(['delete', path]); },
    }),
  };
}
const errors = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + (e.stack || e.message)));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));
const dom = new JSDOM(html, {
  runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc, url: 'https://example.claudeusercontent.com/',
  beforeParse(window) {
    window.claude = {
      use: async (name) => {
        if (name === 'db') return fakeDb();
        if (name === 'user') return { can: async () => true };
        if (name === 'mcp') return sheet;
        return null;
      },
    };
    window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    window.HTMLElement.prototype.scrollIntoView = function () {};
  },
});
const { window } = dom;
const doc = window.document;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, what, ms = 4000) { const t = Date.now(); while (Date.now() - t < ms) { if (fn()) return; await wait(20); } throw new Error('timeout: ' + what + '\n' + doc.getElementById('board').textContent.slice(0, 300)); }
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const H = () => sheet.book.Tasks.rows[0];
const cell = (r, h) => (sheet.book.Tasks.rows[r - 1] || [])[H().indexOf(h)];

(async () => {
  await until(() => sheet.book.Tasks && /Tablica jest pusta/.test(doc.getElementById('board').textContent), 'board ready + empty');
  console.log('A OK start: zakładki utworzone, pusta tablica');

  // nowe zadanie przez okno „Utwórz”
  click(doc.getElementById('btn-new'));
  await until(() => doc.querySelector('form[data-form="new"]'), 'new dialog');
  const f = doc.querySelector('form[data-form="new"]');
  f.querySelector('#f-title').value = 'Zadzwonić do PGE';
  f.querySelector('#f-donewhen').value = 'Mam numer zgłoszenia';
  f.querySelector('#f-due').value = '2026-12-05';
  f.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => sheet.book.Tasks.rows.length === 2 && cell(2, 'Tytuł') === 'Zadzwonić do PGE', 'row appended');
  assert.strictEqual(cell(2, 'Status'), 'backlog');
  assert.strictEqual(cell(2, 'Termin'), '2026-12-05');
  console.log('B OK zadanie z okna trafiło do arkusza:', cell(2, 'ID'));

  // Backlog → „Na tablicę”
  click(doc.getElementById('tab-backlog'));
  await until(() => doc.querySelector('[data-action="move"][data-to="todo"]'), 'backlog card');
  click(doc.querySelector('[data-action="move"][data-to="todo"]'));
  await until(() => cell(2, 'Status') === 'todo', 'status todo in sheet');
  console.log('C OK przeniesienie na tablicę zapisane w arkuszu');

  // inny model dopisuje zadanie w arkuszu → po odświeżeniu widać je na tablicy
  const row = H().map(() => '');
  row[H().indexOf('Tytuł')] = 'Od ChatGPT: wysłać CV'; row[H().indexOf('Status')] = 'todo';
  sheet.book.Tasks.rows.push(row);
  click(doc.getElementById('tab-board'));
  const realNow = window.Date.now.bind(window.Date);
  window.Date.now = () => realNow() + 20000; // jakby minęło 20 s od ostatniego odczytu
  doc.dispatchEvent(new window.Event('visibilitychange'));
  window.Date.now = realNow;
  await until(() => /Od ChatGPT: wysłać CV/.test(doc.getElementById('board').textContent), 'foreign row visible');
  await until(() => !!cell(3, 'ID'), 'id assigned to foreign row');
  console.log('D OK zadanie od innego modelu widoczne, dostało ID:', cell(3, 'ID'));

  // nowy epik
  click(doc.getElementById('tab-epics'));
  await until(() => doc.querySelector('[data-action="epic-new"]'), 'epic button');
  click(doc.querySelector('[data-action="epic-new"]'));
  await until(() => doc.querySelector('form[data-form="epic"]'), 'epic dialog');
  const ef = doc.querySelector('form[data-form="epic"]');
  ef.querySelector('#f-ename').value = 'Długi i Kasa';
  ef.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => (sheet.book.Epics.rows[1] || [])[1] === 'Długi i Kasa', 'epic row');
  console.log('E OK epik w zakładce Epics:', JSON.stringify(sheet.book.Epics.rows[1]));


  // Zacznij pierwsze, potem drugie → okno checkpointu → zapis w Checkpoints
  click(doc.getElementById('tab-board'));
  await until(() => doc.querySelectorAll('[data-action="move"][data-to="doing"]').length >= 2, 'start buttons');
  const t1 = cell(2, 'ID');
  click(doc.querySelector(`[data-action="move"][data-to="doing"][data-id="${t1}"]`));
  await until(() => cell(2, 'Status') === 'doing', 'doing in sheet');
  await until(() => doc.querySelector('[data-action="move"][data-to="doing"]'), 'second start');
  click(doc.querySelector('[data-action="move"][data-to="doing"]'));
  await until(() => doc.querySelector('form[data-form="checkpoint"]'), 'checkpoint dialog');
  const cf = doc.querySelector('form[data-form="checkpoint"]');
  cf.querySelector('#f-done').value = 'Znalazłem numer klienta';
  cf.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => (sheet.book.Checkpoints.rows[1] || []).includes('Znalazłem numer klienta'), 'checkpoint row');
  await until(() => cell(3, 'Status') === 'doing' && cell(2, 'Status') === 'todo', 'switch statuses');
  console.log('G OK checkpoint w arkuszu, przełączenie zadań zapisane');

  // Gotowe z dowodem
  click(doc.querySelector(`[data-action="move"][data-to="done"][data-id="${cell(3, 'ID')}"]`));
  await until(() => doc.querySelector('form[data-form="done"]'), 'done dialog');
  const df = doc.querySelector('form[data-form="done"]');
  df.querySelector('#f-proof').value = 'CV wysłane 3.12';
  df.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => cell(3, 'Status') === 'done' && cell(3, 'Dowód') === 'CV wysłane 3.12', 'done in sheet');
  console.log('H OK Gotowe z dowodem w arkuszu');

  // zakupy nie pokazują zakładek modułów jako list
  click(doc.getElementById('tab-shop'));
  await until(() => /Karta sim/.test(doc.getElementById('shop').textContent), 'shop list');
  const shopText = doc.getElementById('shop').textContent;
  assert.ok(!/Checkpoints|Epics/.test(shopText), 'module tabs not shown as shopping lists');
  console.log('F OK Zakupy bez zakładek modułów');

  assert.deepStrictEqual(artifactWrites.filter((w) => /tasks|checkpoints|groups/.test(w[1])), []);
  if (errors.length) { console.log('ERRORS:\n' + errors.join('\n')); process.exit(1); }
  console.log('E2E OK, błędów w konsoli: 0');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); console.log(errors.join('\n')); process.exit(1); });
