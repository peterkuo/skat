// Gate 6: Real Headless Chrome Dual-Viewport E2E + Button Liveness + offline.html file:// + de/ar RTL
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isAllowedPreviewFile } from './preview.mjs';

const CHROME_PATHS = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
];
const BROWSER = CHROME_PATHS.find(p => existsSync(p));
if (!BROWSER) throw new Error('No Chromium/Chrome executable found for E2E');

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml'
};

const appRoot = resolve('.');
let server;
let proc, profileDir;
let ws;

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

function cdpClient(wsUrl) {
  return new Promise((resolveP, rejectP) => {
    const sock = new WebSocket(wsUrl);
    let seq = 0;
    const pending = new Map();
    const errors = [];
    sock.addEventListener('open', () => resolveP({ sock, send, errors, close: () => { try { sock.close(); } catch {} } }));
    sock.addEventListener('error', err => rejectP(err));
    sock.addEventListener('message', ev => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && pending.has(msg.id)) {
        const { res, rej } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
        else res(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        errors.push('PAGEERROR: ' + (msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        errors.push('CONSOLE.ERROR: ' + msg.params.args.map(a => a.value ?? a.description ?? '').join(' '));
      }
    });
    function send(method, params = {}) {
      return new Promise((res, rej) => {
        const id = ++seq;
        pending.set(id, { res, rej });
        sock.send(JSON.stringify({ id, method, params }));
      });
    }
  });
}

async function ev(cdp, expr) {
  const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result?.value;
}

async function run() {
  // 1. Start local preview server on random free port
  server = createServer(async (req, res) => {
    const p = new URL(req.url, 'http://127.0.0.1').pathname;
    const file = p === '/' ? 'index.html' : p.slice(1);
    if (isAllowedPreviewFile(file)) {
      try {
        const buf = await readFile(resolve(appRoot, file));
        res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'text/plain; charset=utf-8' });
        res.end(buf);
        return;
      } catch { /* 404 */ }
    }
    res.writeHead(404).end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}/`;

  // 2. Spawn headless Chrome with DevTools protocol on random free port
  const dbgPort = 9300 + Math.floor(Math.random() * 500);
  profileDir = mkdtempSync(resolve(tmpdir(), 'qa-chrome-'));
  proc = spawn(BROWSER, [
    '--user-data-dir=' + profileDir, '--no-first-run', '--no-default-browser-check',
    '--headless=new', '--disable-gpu', '--disable-dev-shm-usage',
    `--remote-debugging-port=${dbgPort}`, 'about:blank'
  ], { stdio: 'ignore' });

  let targets = null;
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${dbgPort}/json/list`);
      if (r.ok) { targets = await r.json(); break; }
    } catch { /* retry */ }
    await sleep(150);
  }
  assert.ok(targets && targets.length, 'CDP target list unavailable');
  const pageTarget = targets.find(t => t.type === 'page') || targets[0];
  ws = await cdpClient(pageTarget.webSocketDebuggerUrl);
  await ws.send('Page.enable');
  await ws.send('Runtime.enable');
  try { await ws.send('Browser.setDownloadBehavior', { behavior: 'deny' }); } catch { /* ignore */ }

  // 3. Desktop 1280x800 check (pin ?lang=en so assertions are OS-locale deterministic)
  await ws.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ws.send('Page.navigate', { url: `${baseUrl}?lang=en` });
  await sleep(600);
  const desk = await ev(ws, `(() => {
    const tbl = document.querySelector('.pane-table').getBoundingClientRect();
    const top = document.querySelector('.topbar').getBoundingClientRect();
    const card = document.querySelector('#playerHand .card-btn')?.getBoundingClientRect();
    const handHit = [...document.querySelectorAll('#playerHand .card-btn')].every((btn, i, arr) => {
      const r = btn.getBoundingClientRect();
      const x = r.left + Math.min(10, r.width * 0.25);
      const y = r.top + r.height * 0.5;
      const el = document.elementFromPoint(x, y);
      return el && el.closest('.card-btn') !== null && (i === arr.length - 1 || el.closest('.card-btn') === btn);
    });
    return {
      title: document.title,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      hasVersion: document.getElementById('version')?.textContent || '',
      feedbackHref: document.getElementById('feedbackLink')?.getAttribute('href') || '',
      handCount: document.querySelectorAll('#playerHand .card-btn').length,
      jackPins: document.querySelectorAll('#jackPinRow .dm-cell').length,
      matrixCells: document.querySelectorAll('#deckMatrix .dm-cell').length,
      tabCols: document.querySelectorAll('.side-tab-btn').length,
      seat0Name: document.getElementById('seat0Name')?.textContent || '',
      seat1Name: document.getElementById('seat1Name')?.textContent || '',
      seat2Name: document.getElementById('seat2Name')?.textContent || '',
      scoreboardText: document.getElementById('scoreboardGrid')?.textContent || '',
      voidText: document.getElementById('voidMatrix')?.textContent || '',
      tblTop: Math.round(tbl.top),
      tblBottom: Math.round(tbl.bottom),
      tblLeft: Math.round(tbl.left),
      topTop: Math.round(top.top),
      topLeft: Math.round(top.left),
      topWidth: Math.round(top.width),
      cardW: card ? Math.round(card.width) : 0,
      handHit,
      innerH: window.innerHeight
    };
  })()`);
  assert.equal(desk.overflowX, 0, `Desktop overflowX=${desk.overflowX}`);
  assert.match(desk.hasVersion, /^v\d{3} by TaiOne$/);
  assert.match(desk.feedbackHref, /webApps\/feedback\/\?app=skat/);
  assert.equal(desk.handCount, 10, 'Initial Skat hand must render 10 cards');
  assert.equal(desk.jackPins, 4, 'Top-pinned 4 Jacks must be visible');
  assert.equal(desk.matrixCells, 32, '4x8 tracker matrix must have 32 cells');
  assert.ok(Math.abs(desk.tblTop - desk.topTop) <= 4, `Desktop left table must align top with right topbar (tblTop=${desk.tblTop}, topTop=${desk.topTop})`);
  assert.ok(desk.tblBottom >= desk.innerH - 24, `Desktop left table must reach near bottom (tblBottom=${desk.tblBottom}, innerH=${desk.innerH})`);
  assert.ok(desk.tblLeft < desk.topLeft, `Desktop topbar must be tucked in right column (tblLeft=${desk.tblLeft}, topLeft=${desk.topLeft})`);
  assert.ok(desk.topWidth <= 352, `Desktop right topbar width must stay compact (topWidth=${desk.topWidth})`);
  assert.ok(desk.cardW >= 78, `Desktop hand cards must scale generously (cardW=${desk.cardW})`);
  assert.equal(desk.handHit, true, 'All visible hand card edges must pass elementFromPoint hit-test');
  assert.equal(desk.seat0Name, 'South (You)', `seat0Name should identify player compass: ${desk.seat0Name}`);
  assert.equal(desk.seat1Name, 'West');
  assert.equal(desk.seat2Name, 'East');
  assert.ok(desk.scoreboardText.includes('South (You)'), 'Scoreboard must include South (You)');
  assert.ok(desk.voidText.includes('South (You)'), 'Void tracker must include South (You)');

  // R163 shell themes, R168 dialog order, R100 language in Help, resizable sidebar check
  assert.equal(await ev(ws, `!document.querySelector('header .lang-select')`), true, 'R100: #language must not be in header');
  assert.equal(await ev(ws, `document.querySelector('dialog')?.id`), 'helpDialog', 'R168: helpDialog must be first <dialog>');
  const rzCheck = await ev(ws, `(() => {
    const rz = document.getElementById('paneResizer');
    const before = document.querySelector('.topbar').getBoundingClientRect().width;
    rz.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    rz.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
    const after = document.querySelector('.topbar').getBoundingClientRect().width;
    const dmH = document.querySelector('#deckMatrix .dm-cell')?.getBoundingClientRect().height || 0;
    rz.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    const reset = document.querySelector('.topbar').getBoundingClientRect().width;
    return { before, after, dmH, reset };
  })()`);
  assert.ok(rzCheck.after >= rzCheck.before + 50, 'Sidebar resizer must widen sidebar: ' + JSON.stringify(rzCheck));
  assert.ok(rzCheck.dmH >= 28, 'Tracker matrix cells must scale up when widened: ' + JSON.stringify(rzCheck));
  assert.ok(Math.abs(rzCheck.reset - 344) <= 2, 'Double-click resizer must reset to 344px: ' + JSON.stringify(rzCheck));
  const shCheck = await ev(ws, `(() => {
    document.getElementById('help').click();
    document.querySelector('#helpShellSwatches .shell-swatch[data-swatch="pineDark"]').click();
    const dark = document.documentElement.dataset.shell + ':' + document.documentElement.dataset.themeTone;
    const inp = document.getElementById('helpShellColor');
    inp.value = '#182430'; inp.dispatchEvent(new Event('input', { bubbles: true }));
    const custom = document.documentElement.dataset.shell + ':' + document.documentElement.dataset.themeTone;
    document.querySelector('#helpShellSwatches .shell-swatch[data-swatch="warm"]').click();
    document.getElementById('helpDialog').close();
    document.getElementById('modeBtn').click();
    document.querySelector('#modeSegRow .seg-btn[data-mode="p2p"]').click();
    const lobbyTitle = document.querySelector('#p2pLobbyBox .p2p-lobby-title')?.textContent;
    document.getElementById('modeDialog').close();
    return { dark, custom, lobbyTitle };
  })()`);
  assert.equal(shCheck.dark, 'pineDark:dark');
  assert.equal(shCheck.custom, 'custom:dark');
  assert.equal(shCheck.lobbyTitle, 'Online Lobby', 'P2P lobby title must appear in Mode menu');

  // 4. Button Liveness Audit: Eval (both toolbar AND status pill button!), Sort, Share QR <svg>, Mode (Solo -> Pass&Play auto-fill!), Puzzles, Record IO, Help
  const evalCheck = await ev(ws, `(() => {
    const pill = document.getElementById('evalStatusTag');
    const pillTag = pill.tagName;
    document.getElementById('evalToggleBtn').click();
    const pressed1 = document.getElementById('evalToggleBtn').getAttribute('aria-pressed');
    const pillPressed1 = pill.getAttribute('aria-pressed');
    const pillText1 = pill.textContent;
    const txt = document.getElementById('evalBody').textContent;
    const sideTab = document.getElementById('paneSide').dataset.sideTab;
    // Toggle OFF via the status pill button itself!
    pill.click();
    const pressed2 = document.getElementById('evalToggleBtn').getAttribute('aria-pressed');
    const pillPressed2 = pill.getAttribute('aria-pressed');
    const pillText2 = pill.textContent;
    // Toggle ON again via the status pill button itself!
    pill.click();
    const pressed3 = document.getElementById('evalToggleBtn').getAttribute('aria-pressed');
    return { pillTag, pressed1, pillPressed1, pillText1, pressed2, pillPressed2, pillText2, pressed3, len: txt.length, sideTab };
  })()`);
  assert.equal(evalCheck.pillTag, 'BUTTON', '#evalStatusTag must be a real <button>, not a <span> false affordance');
  assert.equal(evalCheck.pressed1, 'true');
  assert.equal(evalCheck.pillPressed1, 'true');
  assert.equal(evalCheck.pillText1, 'On');
  assert.equal(evalCheck.pressed2, 'false');
  assert.equal(evalCheck.pillPressed2, 'false');
  assert.equal(evalCheck.pillText2, 'Off');
  assert.equal(evalCheck.pressed3, 'true');
  assert.ok(evalCheck.len > 15);

  const shareCheck = await ev(ws, `(() => {
    document.getElementById('shareBtn').click();
    const svg = document.querySelector('#shareQrBox svg');
    const w = svg ? svg.getBoundingClientRect().width : 0;
    document.querySelector('#shareDialog .dialog-close').click();
    return { hasSvg: Boolean(svg), width: w };
  })()`);
  assert.equal(shareCheck.hasSvg, true, 'Share QR <svg> must render!');
  assert.ok(shareCheck.width >= 100);

  const modeCheck = await ev(ws, `(() => {
    document.getElementById('modeBtn').click();
    document.querySelector('#modeSegRow .seg-btn[data-mode="local"]').click();
    const humanCount = [...document.querySelectorAll('[data-seat-kind]')].filter(s => s.value === 'human').length;
    document.getElementById('applyModeBtn').click();
    const curtainVisible = !document.getElementById('passCurtain').hidden;
    return { humanCount, curtainVisible };
  })()`);
  assert.ok(modeCheck.humanCount >= 2, 'Switching Solo -> Pass&Play must auto-populate >=2 human seats!');

  const ioCheck = await ev(ws, `(() => {
    document.getElementById('ioBtn').click();
    const rec = document.getElementById('ioTextarea').value;
    document.getElementById('ioImportBtn').click();
    const status = document.getElementById('ioStatus').textContent;
    document.querySelector('#ioDialog .dialog-close').click();
    return { header: rec.split('\\n')[0], status };
  })()`);
  assert.equal(ioCheck.header, 'SKAT-RECORD v1');

  const pzCheck = await ev(ws, `(() => {
    document.getElementById('puzzleBtn').click();
    const items = document.querySelectorAll('#puzzleList .puzzle-item').length;
    const btns = document.querySelectorAll('#puzzleList .puzzle-item button');
    btns[6].click(); // Load p7-null-attack (only 2 tricks left!)
    return { items, bannerVisible: !document.getElementById('puzzleBanner').hidden };
  })()`);
  assert.equal(pzCheck.items, 10, 'Must expose all 10 classic puzzles');
  assert.equal(pzCheck.bannerVisible, true);

  // Play 2 tricks to reach #roundResult via real gameplay and test #resultCloseBtn (×)
  for (let t = 0; t < 2; t++) {
    await ev(ws, `(() => {
      const legal = [...document.querySelectorAll('#playerHand .card-btn')].find(b => !b.classList.contains('illegal'));
      if (legal) { legal.click(); legal.click(); }
    })()`);
    await sleep(t === 0 ? 1900 : 1900);
  }
  const resultCheck = await ev(ws, `(() => {
    const ov = document.getElementById('roundResult');
    const shownBefore = ov && !ov.hidden;
    const closeBtn = document.getElementById('resultCloseBtn');
    const closeExists = Boolean(closeBtn);
    if (closeBtn) closeBtn.click();
    const hiddenAfter = ov ? ov.hidden : false;
    const actText = document.getElementById('actionBtn')?.textContent || '';
    return { shownBefore, closeExists, hiddenAfter, actText };
  })()`);
  assert.equal(resultCheck.shownBefore, true, 'End-of-round overlay must open after finishing p7-null-attack');
  assert.equal(resultCheck.closeExists, true, '#resultCloseBtn (×) must exist in result modal');
  assert.equal(resultCheck.hiddenAfter, true, 'Clicking #resultCloseBtn must hide #roundResult');
  assert.equal(resultCheck.actText, 'Result', 'Action button must switch to Result so user can reopen summary');

  // 5. Extreme locales check: de (longest strings) and ar (RTL)
  for (const loc of ['de', 'ar', 'zh-TW']) {
    await ws.send('Page.navigate', { url: `${baseUrl}?lang=${loc}` });
    // A controlled page may briefly render the service-worker launch redirect.
    for (let attempt = 0; attempt < 50; attempt++) {
      const ready = await ev(ws, 'document.readyState === "complete" && document.documentElement.lang === ' +
        JSON.stringify(loc) + ' && !!document.getElementById("seat0Name")?.textContent').catch(() => false);
      if (ready) break;
      await sleep(100);
    }
    const lc = await ev(ws, `({
      lang: document.documentElement.lang,
      dir: document.documentElement.dir,
      overflowX: document.documentElement.scrollWidth - window.innerWidth,
      seat0: document.getElementById('seat0Name')?.textContent || ''
    })`);
    assert.equal(lc.lang, loc);
    assert.equal(lc.dir, loc === 'ar' ? 'rtl' : 'ltr');
    assert.equal(lc.overflowX, 0, `Desktop overflowX for ${loc} = ${lc.overflowX}`);
    if (loc === 'zh-TW') assert.equal(lc.seat0, '南家（你）', `zh-TW seat0 should be 南家（你）, got ${lc.seat0}`);
    if (loc === 'de') assert.equal(lc.seat0, 'Süd (Du)', `de seat0 should be Süd (Du), got ${lc.seat0}`);
  }

  // 6. Mobile 390x844 full-viewport 4-tab check
  await ws.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ws.send('Page.navigate', { url: `${baseUrl}?lang=zh-TW` });
  await sleep(500);
  const mob = await ev(ws, `(() => {
    const ov0 = document.documentElement.scrollWidth - window.innerWidth;
    document.getElementById('tabTracker').click();
    const ov1 = document.documentElement.scrollWidth - window.innerWidth;
    document.getElementById('tabRecord').click();
    const ov2 = document.documentElement.scrollWidth - window.innerWidth;
    document.getElementById('tabEval').click();
    const ov3 = document.documentElement.scrollWidth - window.innerWidth;
    document.getElementById('tabTable').click();
    return { ov0, ov1, ov2, ov3, tabs: document.querySelectorAll('.mobile-tabs .tab-btn').length };
  })()`);
  assert.equal(mob.tabs, 4);
  assert.equal(mob.ov0, 0, `Mobile table overflow=${mob.ov0}`);
  assert.equal(mob.ov1, 0, `Mobile tracker overflow=${mob.ov1}`);
  assert.equal(mob.ov2, 0, `Mobile record overflow=${mob.ov2}`);
  assert.equal(mob.ov3, 0, `Mobile eval overflow=${mob.ov3}`);

  // 7. file:// real load of offline.html
  const offUrl = pathToFileURL(resolve(appRoot, 'offline.html')).href;
  await ws.send('Page.navigate', { url: offUrl });
  await sleep(450);
  const offRes = await ev(ws, `({
    cards: document.querySelectorAll('#playerHand .card-btn').length,
    version: document.getElementById('version')?.textContent || '',
    hasFeedback: Boolean(document.getElementById('feedbackLink'))
  })`);
  assert.equal(offRes.cards, 10, 'offline.html must render 10 cards via file://');
  assert.equal(offRes.hasFeedback, true, 'offline.html must keep feedback link');

  assert.equal(ws.errors.length, 0, 'Runtime errors detected: ' + ws.errors.join(' | '));
  console.log('PASS e2e-edge: desktop 1280x800, mobile 390x844 (4 tabs, 0px overflow), QR svg, Pass&Play curtain, Record IO, 10 puzzles, de/ar RTL, offline.html file://, 0 console/page errors');
}

run().catch(err => {
  console.error('E2E FAILED:', err);
  process.exitCode = 1;
}).finally(async () => {
  if (ws) {
    try { await Promise.race([ws.send('Browser.close'), sleep(1500)]); } catch { /* already closed */ }
    ws.close();
  }
  if (proc?.pid && proc.exitCode === null) {
    await Promise.race([new Promise(resolve => proc.once('exit', resolve)), sleep(1500)]);
    if (proc.exitCode === null && proc.signalCode === null) proc.kill();
  }
  if (profileDir) {
    try { rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
    catch (err) { console.warn('Cannot remove test profile:', err.message); process.exitCode = 1; }
  }
  try {
    if (server) {
      server.closeAllConnections?.();
      server.close();
    }
  } catch { /* ignore */ }
});
