// Test bazy w arkuszu: prawdziwy kod z claude/index.html + udawany arkusz Google (zapis jak wpisany ręcznie, odczyt sformatowany)
// Uruchom: node claude/tests/test_sdb.js
const fs = require('fs');
const assert = require('assert');
const path = require('path');
// z prawdziwej tablicy bierzemy pomocnicze funkcje arkusza i cały moduł bazy (od komentarza do „boot”)
const page = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const grab = (start, end) => { const i = page.indexOf(start); const j = page.indexOf(end, i); if (i < 0 || j < 0) throw new Error('brak w index.html: ' + start); return page.slice(i, j); };
const code = [
  grab('  const tabRef = ', '\n') + '\n',
  grab('  const isTrue = ', '\n') + '\n',
  grab('  function payloadOf(r) {', '  async function readTab'),
  grab('  // ---------- Baza w arkuszu Google', '  // ---------- boot ----------'),
].join('');

// ---------- fake Google Sheet ----------
function makeSheet(tabs) {
  const book = {};
  let nextId = 500;
  for (const [title, rows, colCount] of tabs) book[title] = { sheetId: nextId++, rows: rows.map((r) => r.slice()), colCount: colCount || 26 };
  const colN = (L) => L.split('').reduce((n, c) => n * 26 + (c.charCodeAt(0) - 64), 0);
  function parseRange(range) {
    const m = /^'((?:[^']|'')+)'(?:!(.+))?$/.exec(range);
    if (!m) throw new Error('bad range ' + range);
    const title = m[1].replace(/''/g, "'"), tab = book[title];
    if (!tab) throw { code: 'tool_error', message: 'Unable to parse range: not found ' + title };
    let r1 = 1, c1 = 1, r2 = Infinity, c2 = Infinity;
    if (m[2]) {
      const [a, b] = m[2].split(':');
      const pa = /^([A-Z]*)(\d*)$/.exec(a), pb = b != null ? /^([A-Z]*)(\d*)$/.exec(b) : pa;
      if (pa[1]) c1 = colN(pa[1]); if (pa[2]) r1 = Number(pa[2]);
      if (pb[1]) c2 = colN(pb[1]); else if (!pa[1]) c2 = Infinity; else c2 = b == null ? c1 : Infinity;
      if (pb[2]) r2 = Number(pb[2]); else if (b == null) r2 = r1;
      if (b == null && pa[1] && pa[2]) { c2 = c1; r2 = r1; }
    }
    return { tab, title, r1, c1, r2, c2 };
  }
  const fmt = (v) => (v === true ? 'TRUE' : v === false ? 'FALSE' : v == null ? '' : String(v));
  function entered(v) {
    if (v === null || v === undefined) return undefined; // skip
    if (typeof v === 'boolean' || typeof v === 'number') return v;
    const s = String(v);
    if (s === '') return '';
    if (s[0] === "'") return s.slice(1);
    if (/^(TRUE|FALSE)$/i.test(s)) return /^TRUE$/i.test(s);
    if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) { const [y, m, d] = s.split('-'); return `${d}.${m}.${y}`; } // locale date display
    if (s[0] === '=') return '#FORMULA';
    return s;
  }
  function write(tab, r, c, v) {
    const e = entered(v);
    if (e === undefined) return;
    if (c > tab.colCount) throw { code: 'tool_error', message: `Range exceeds grid limits. Max columns: ${tab.colCount}` };
    while (tab.rows.length < r) tab.rows.push([]);
    const row = tab.rows[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = e;
  }
  const isEmptyRow = (row) => !row || !row.some((x) => x !== '' && x != null);
  const calls = [];
  const api = {
    book, calls,
    async callTool(server, tool, input) {
      return { payload: await this._call(server, tool, input) };
    },
    async _call(server, tool, input) {
      calls.push(tool);
      assert.strictEqual(server, 'Google Sheets');
      if (tool === 'get_spreadsheet') return { content: { sheets: Object.entries(book).map(([title, t]) => ({ properties: { sheetId: t.sheetId, title, gridProperties: { columnCount: t.colCount } } })) } };
      if (tool === 'get_values') {
        const { tab, r1, c1, r2, c2 } = parseRange(input.range);
        const out = [];
        for (let r = r1; r <= Math.min(r2, tab.rows.length); r++) {
          const row = tab.rows[r - 1] || [];
          const cells = [];
          for (let c = c1; c <= Math.min(c2, Math.max(row.length, 0)); c++) cells.push(fmt(row[c - 1]));
          while (cells.length && cells[cells.length - 1] === '') cells.pop();
          out.push(cells);
        }
        while (out.length && !out[out.length - 1].length) out.pop();
        return { content: { range: input.range, values: out } };
      }
      if (tool === 'update_values') {
        const { tab, r1, c1 } = parseRange(input.range);
        input.values.forEach((row, i) => row.forEach((v, j) => write(tab, r1 + i, c1 + j, v)));
        return { content: { status: 'success' } };
      }
      if (tool === 'append_values') {
        const { tab } = parseRange(input.range);
        // logical table from row 1 downwards; next row after it
        let r = 1; while (r <= tab.rows.length && !isEmptyRow(tab.rows[r - 1])) r++;
        input.values.forEach((row, i) => row.forEach((v, j) => write(tab, r + i, 1 + j, v)));
        return { content: { status: 'success' } };
      }
      if (tool === 'batch_clear_values') {
        for (const rg of input.ranges) {
          const { tab, r1, c1, r2, c2 } = parseRange(rg);
          for (let r = r1; r <= Math.min(r2, tab.rows.length); r++) { const row = tab.rows[r - 1]; if (!row) continue; for (let c = c1; c <= Math.min(c2, row.length); c++) row[c - 1] = ''; }
        }
        return { content: {} };
      }
      if (tool === 'update_spreadsheet') {
        for (const q of input.requests) {
          if (q.addSheet) { const p = q.addSheet.properties; book[p.title] = { sheetId: p.sheetId, rows: [], colCount: p.gridProperties.columnCount }; }
          else if (q.deleteDimension) { const rg = q.deleteDimension.range, t = Object.values(book).find((x) => x.sheetId === rg.sheetId); t.rows.splice(rg.startIndex, rg.endIndex - rg.startIndex); }
          else if (q.appendDimension) { const t = Object.values(book).find((x) => x.sheetId === q.appendDimension.sheetId); t.colCount += q.appendDimension.length; }
          else if (q.repeatCell) {}
          else throw new Error('unexpected request ' + Object.keys(q));
        }
        return { content: {} };
      }
      throw new Error('tool ' + tool);
    },
  };
  return api;
}

// ---------- page stubs ----------
function boot(sheet) {
  const ctx = {
    STATUSES: ['backlog', 'todo', 'doing', 'paused', 'done', 'cancelled'],
    STATUS_LABEL: { backlog: 'Backlog', todo: 'Do zrobienia', doing: 'W toku', paused: 'Wstrzymane', done: 'Gotowe', cancelled: 'Anulowane' },
    renders: 0,
  };
  const src = `
    const pad = (n) => String(n).padStart(2, '0');
    const SHEETS = 'Google Sheets';
    const STATUSES = ctx.STATUSES, STATUS_LABEL = ctx.STATUS_LABEL;
    const state = { tasks: [], checkpoints: [], groups: {}, groupsShort: {}, phase: 'connecting', canWrite: true, mcp: sheet, view: 'board' };
    const shop = { cfgLoaded: true, sid: 'SID' };
    const $ = () => null;
    function renderAll() { ctx.renders++; }
    function renderGroups() {}
    function applyPrio() {}
    function subsHtml() { return ''; }
    const document = { hidden: false, addEventListener() {} };
    const setInterval = () => 0;
    const window = {};
    ${code}
    return { state, sdb, SDB, sdbStart, routedDb, sdbRefresh, sdbLoadAll, SDB_NOT_SHOP };
  `;
  return new Function('ctx', 'sheet', src)(ctx, sheet);
}
const idle = async (B) => { for (let i = 0; i < 50; i++) { await new Promise((r) => setTimeout(r, 5)); await B.sdb.queue.catch(() => {}); if (!B.sdb.pending) return; } };
const headerOf = (sheet, t) => sheet.book[t].rows[0];
const cell = (sheet, t, row, head) => sheet.book[t].rows[row - 1][headerOf(sheet, t).indexOf(head)];

if (require.main === module) (async () => {
  // 1. tylko Zakupy: tablica tworzy moduły
  const sheet = makeSheet([['Zakupy', [['Kupione', 'Pozycja', 'Ilość', 'Notatka', 'Dodano', 'ID'], [false, 'Karta sim', '', '', '07.11.2026 13:35', 'z1']]]]);
  const B = boot(sheet);
  await B.sdbStart(false);
  assert.strictEqual(B.state.phase, 'ready', 'phase ready: ' + B.state.phase + ' ' + B.state.sheetErr);
  for (const t of ['Tasks', 'Checkpoints', 'Epics']) assert.ok(sheet.book[t], 'tab ' + t);
  assert.strictEqual(headerOf(sheet, 'Tasks').length, 38);
  assert.deepStrictEqual(sheet.book.Zakupy.rows[1][1], 'Karta sim');
  console.log('1 OK tworzenie zakładek');

  // 2. dodanie zadania i pełny obieg wartości
  const db = B.routedDb({ doc: () => { throw new Error('artifact db not expected'); }, collection: () => { throw new Error('artifact db not expected'); } });
  const t0 = {
    title: '=SUMA? nie formuła', status: 'backlog', quadrant: 'Q1', priority: 'P1', group: 3, ctx: 'tel', estMin: 25, spentMin: 0,
    due: '2026-12-05', doneWhen: '-50 zł przelane', nextStep: '+48 600 100 200', notes: 'linia 1\nlinia 2',
    steps: [{ id: 's1', text: 'Zadzwonić', done: false, doneAt: null }], needsOffice: true, blocked: false, blocker: null, unblockStep: null,
    labels: ['dom', 'pilne'], parent: null, source: 'Dodane w ADHD board', sourceUrl: null, area: 'Kasa', impact: 'high',
    mailThreadId: null, attachments: [], createdAt: '2026-12-03T00:51:12.345Z', updatedAt: '2026-12-03T00:51:12.345Z',
    proof: null, completedAt: null, customFlag: { a: 1 },
  };
  const ref = await db.collection('tasks').add(t0);
  await idle(B);
  assert.strictEqual(sheet.book.Tasks.rows.length, 2);
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Tytuł'), '=SUMA? nie formuła');
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Termin'), '2026-12-05');
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Wymaga_urzędu'), true);
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Inne_JSON'), '{"customFlag":{"a":1}}');
  await B.sdbLoadAll(true);
  const r = B.state.tasks.find((x) => x.id === ref.id);
  for (const k of Object.keys(t0)) assert.deepStrictEqual(r[k], t0[k], 'round-trip ' + k);
  console.log('2 OK dodanie + obieg wszystkich typów');

  // 3. zmiana zadania: tylko zmienione komórki; cudza zmiana w innej kolumnie zostaje
  const c = headerOf(sheet, 'Tasks').indexOf('Notatki');
  sheet.book.Tasks.rows[1][c] = 'ChatGPT dopisał notatkę';
  await db.doc('tasks/' + ref.id).update({ status: 'done', completedAt: '2026-12-03T08:00:00.000Z', proof: 'PDF', steps: [{ id: 's1', text: 'Zadzwonić', done: true, doneAt: '2026-12-03T08:00:00.000Z' }] });
  await idle(B);
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Status'), 'done');
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Notatki'), 'ChatGPT dopisał notatkę');
  assert.strictEqual(B.state.tasks.find((x) => x.id === ref.id).status, 'done', 'optimistic local');
  console.log('3 OK zmiana bez nadpisywania cudzych pól');

  // 4. inny model dopisuje wiersz bez ID i po polsku
  const H = headerOf(sheet, 'Tasks');
  const row = H.map(() => '');
  row[H.indexOf('Tytuł')] = 'Zadanie od Gemini'; row[H.indexOf('Status')] = 'Do zrobienia'; row[H.indexOf('Termin')] = '10.12.2026'; row[H.indexOf('Ćwiartka')] = 'q3';
  sheet.book.Tasks.rows.push(row);
  await B.sdbLoadAll(true);
  await idle(B);
  const g = B.state.tasks.find((x) => x.title === 'Zadanie od Gemini');
  assert.ok(g && g.id, 'got id');
  assert.strictEqual(g.status, 'todo'); assert.strictEqual(g.quadrant, 'Q3'); assert.strictEqual(g.due, '2026-12-10'); assert.strictEqual(g.estMin, 15);
  assert.strictEqual(cell(sheet, 'Tasks', 3, 'ID'), g.id, 'id written back');
  await B.sdbLoadAll(true);
  assert.strictEqual(B.state.tasks.find((x) => x.title === 'Zadanie od Gemini').id, g.id, 'stable id');
  console.log('4 OK wiersz innego modelu dostaje ID');

  // 5. usunięcie
  await db.doc('tasks/' + ref.id).delete();
  await idle(B);
  assert.strictEqual(sheet.book.Tasks.rows.length, 2);
  assert.strictEqual(cell(sheet, 'Tasks', 2, 'Tytuł'), 'Zadanie od Gemini');
  assert.ok(!B.state.tasks.find((x) => x.id === ref.id));
  console.log('5 OK usunięcie');

  // 6. epiki: scalanie z wpisem innego modelu
  await db.doc('meta/groups').set({ names: { 1: 'Długi i Kasa', 2: 'BMW X3 dokumenty' }, short: { 1: 'Długi i Kasa', 2: 'BMW X3' } });
  await idle(B); await B.sdbLoadAll(true);
  assert.deepStrictEqual(B.state.groupsShort, { 1: 'Długi i Kasa', 2: 'BMW X3' });
  assert.strictEqual(B.state.groups[2], 'BMW X3 dokumenty');
  sheet.book.Epics.rows.push(['5', 'Od ChatGPT']);
  // tablica ma jeszcze stary stan (bez 5) i usuwa epik 1
  await db.doc('meta/groups').set({ names: { 2: 'BMW X3 dokumenty' }, short: { 2: 'BMW X3' } });
  await idle(B); await B.sdbLoadAll(true);
  assert.deepStrictEqual(Object.keys(B.state.groupsShort).sort(), ['2', '5']);
  console.log('6 OK epiki scalone');

  // 7. checkpoint
  await db.collection('checkpoints').add({ taskId: g.id, taskTitle: g.title, done: 'połowa', next: 'dzwonię', reason: '', createdAt: '2026-12-03T09:00:00.000Z' });
  await db.collection('checkpoints').add({ taskId: g.id, taskTitle: g.title, done: 'x', next: 'y', reason: 'z', createdAt: '2026-12-03T10:00:00.000Z' });
  await idle(B); await B.sdbLoadAll(true);
  assert.strictEqual(B.state.checkpoints.length, 2);
  assert.strictEqual(B.state.checkpoints[0].createdAt, '2026-12-03T10:00:00.000Z');
  console.log('7 OK checkpointy');

  // 8. istniejąca zakładka z przestawionymi kolumnami, brakami i małą siatką
  const s2 = makeSheet([
    ['Tasks', [['Tytuł', 'Moja_kolumna', 'ID', 'Status'], ['Stare zadanie', 'nie ruszać', 'abc', 'doing']], 4],
    ['Checkpoints', [['ID', 'Task_ID', 'Tytuł_zadania', 'Zrobione', 'Dalej', 'Powód', 'Utworzono']]],
    ['Epics', [['Klucz', 'Krótka_nazwa', 'Pełna_nazwa_opis']]],
  ]);
  const B2 = boot(s2);
  await B2.sdbStart(false);
  assert.strictEqual(B2.state.phase, 'ready', B2.state.sheetErr);
  assert.strictEqual(B2.state.tasks[0].id, 'abc'); assert.strictEqual(B2.state.tasks[0].status, 'doing');
  assert.ok(s2.book.Tasks.colCount >= 39);
  const db2 = B2.routedDb({});
  await db2.doc('tasks/abc').update({ status: 'done', proof: 'ok' });
  await idle(B2);
  assert.strictEqual(cell(s2, 'Tasks', 2, 'Moja_kolumna'), 'nie ruszać');
  assert.strictEqual(cell(s2, 'Tasks', 2, 'Status'), 'done');
  assert.strictEqual(cell(s2, 'Tasks', 2, 'Dowód'), 'ok');
  assert.ok(headerOf(s2, 'Checkpoints').includes('Inne_JSON'));
  console.log('8 OK nagłówki po nazwie, cudza kolumna nietknięta');

  // 9. nieistniejące zadanie: błąd, nie nowy wiersz
  let err = null;
  try { await db2.doc('tasks/nie-ma').update({ status: 'todo' }); } catch (e) { err = e; }
  assert.ok(err && err.code === 'not_found', 'not_found');
  console.log('9 OK brakujące zadanie');
  console.log('MCP calls in scenario 1-7:', sheet.calls.length);
  console.log('WSZYSTKO OK');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
module.exports = { makeSheet };
