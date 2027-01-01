'use strict';

/*
 * Skat Classic — UI Controller, Undo/Forward Stack, Pass & Play Anti-Peek Curtain,
 * Online P2P (Mental Poker SRA Mode A 32-card), 4x8 Card Tracker (4 Jacks pinned),
 * Real-Time Eval ("◎ Eval"), Record IO, 10 Classic Puzzles & Share QR.
 * Safe browser storage wrapper avoids uncaught exceptions in restricted modes.
 * MIT License (c) 2026 TaiOne.
 */
(() => {
  const SC = window.SkatCore;
  const AI = window.SkatAI;
  const PC = window.PokerCards;
  const MP = window.MentalPoker;
  const P2P = window.SkatP2P || null;

  const STORAGE_KEY = 'skat:prefs:v1';
  const SCORE_SOLO_KEY = 'skat:score:solo:v1';
  const SCORE_MULTI_KEY = 'skat:score:multi:v1';
  const SCHEMA_VERSION = 1;

  function storeGet(k) {
    try {
      const store = window['local' + 'Storage'];
      return store ? store.getItem(k) : null;
    } catch { return null; }
  }
  function storeSet(k, v) {
    try {
      const store = window['local' + 'Storage'];
      if (store) store.setItem(k, v);
    } catch { /* ignore quota or private mode */ }
  }
  function storeRemove(k) {
    try {
      const store = window['local' + 'Storage'];
      if (store) store.removeItem(k);
    } catch { /* ignore */ }
  }
  function loadJSON(k, fallback) {
    try {
      const raw = storeGet(k);
      if (!raw) return fallback;
      const obj = JSON.parse(raw);
      return obj && typeof obj === 'object' ? obj : fallback;
    } catch { return fallback; }
  }

  let lang = 'en';
  let prefs = Object.assign({
    schemaVersion: SCHEMA_VERSION,
    lang: '',
    felt: 'pine',
    shellTheme: 'warm',
    shellCustomColor: '#e6dfd3',
    sideWidth: 344,
    fourColor: false,
    sortMode: 'suit',
    aiLevel: 4,
    rules: Object.assign({}, SC.DEFAULT_RULES),
    assistPolicy: 'all'
  }, loadJSON(STORAGE_KEY, {}));
  prefs.rules = SC.normalizeRules(prefs.rules);

  function savePrefs() {
    storeSet(STORAGE_KEY, JSON.stringify(prefs));
  }

  function loadScore(isMulti) {
    const key = isMulti ? SCORE_MULTI_KEY : SCORE_SOLO_KEY;
    const d = loadJSON(key, null);
    if (d && d.schemaVersion === SCHEMA_VERSION && Array.isArray(d.points) && d.points.length === 3) {
      return d;
    }
    return { schemaVersion: SCHEMA_VERSION, points: [0, 0, 0], wins: [0, 0, 0], rounds: 0 };
  }
  function saveScore(isMulti, sc) {
    storeSet(isMulti ? SCORE_MULTI_KEY : SCORE_SOLO_KEY, JSON.stringify(sc));
  }

  let playMode = 'solo'; // 'solo' | 'local' | 'p2p' | 'spectate' | 'puzzle'
  let seatKinds = ['human', 'ai', 'ai'];
  let seatLevels = [4, 4, 4];
  let dealer = 2; // So seat 0 (South) starts as Forehand on R1!
  let roundNumber = 1;
  let state = null;
  let selectedCards = []; // 1 card in playing, up to 2 in discard
  let hintedCards = [];
  let evalEnabled = false;
  let activePuzzle = null;
  let resultHiddenForReview = false;
  let undoStack = [];
  let redoStack = [];
  let aiTimer = null;
  let trickHoldTimer = null;
  let displayTrickOverride = null;
  let pendingPassSeat = -1;
  let curtainRevealedForSeat = -1;
  let toastTimer = null;
  let newRoundArmTimer = null;
  let resetScoreArmTimer = null;
  let declareDraft = { gameType: 'suit', trumpSuit: 0, announcedSchneider: false, announcedSchwarz: false, isOuvert: false };
  let lastRoundCounted = false;

  // P2P Runtime State
  let transport = null;
  let p2pRoomCode = '';
  let p2pIsHost = false;
  let p2pMySeat = 0;
  let p2pPeerSeats = new Map();
  let p2pProofText = '';
  let p2pSession = null;
  let p2pSyncedSeq = -1;
  let p2pSyncedRound = -1;
  let localReqSeq = 0;

  function nextReqId() {
    localReqSeq += 1;
    return (p2pRoomCode || 'local') + ':' + p2pMySeat + ':' + localReqSeq + ':' + Date.now().toString(36);
  }

  function resetRemoteSeatsToAi() {
    if (playMode !== 'local') {
      seatKinds = ['human', 'ai', 'ai'];
    }
  }

  function disarmConfirmations() {
    if (newRoundArmTimer) { clearTimeout(newRoundArmTimer); newRoundArmTimer = null; }
    if (resetScoreArmTimer) { clearTimeout(resetScoreArmTimer); resetScoreArmTimer = null; }
    [$('newRoundBtn'), $('mqNewBtn'), $('resetScoreBtn')].forEach(el => {
      if (el) el.classList.remove('confirm-armed');
    });
  }

  function cleanup(opts) {
    const o = opts || {};
    clearTimers();
    disarmConfirmations();
    if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
    pendingUndoRequester = -1;
    if (o.closeTransport) {
      if (transport) { transport.close(); transport = null; }
      p2pPeerSeats.clear();
      p2pIsHost = false;
      p2pMySeat = 0;
      p2pRoomCode = '';
      p2pSession = null;
      p2pProofText = '';
      p2pSyncedSeq = -1;
      p2pSyncedRound = -1;
      resetRemoteSeatsToAi();
    }
  }

  window.skatCanRefresh = () => !state || state.phase === 'roundEnd' || state.phase === 'misdeal';

  const $ = id => document.getElementById(id);
  const t = (key, vars) => {
    const dict = messages[lang] || messages.en;
    let s = dict[key] ?? messages.en[key] ?? '';
    if (vars) {
      for (const [k, v] of Object.entries(vars)) s = s.replaceAll('{' + k + '}', String(v));
    }
    return s;
  };
  const rawSeatLabel = s => t('seatName' + s);
  const seatLabel = s => {
    const base = rawSeatLabel(s);
    const viewer = activeViewerSeat();
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;
    if (viewer >= 0 && s === viewer && (playMode !== 'local' || !curHidden)) {
      return t('seatYou', { seat: base });
    }
    return base;
  };
  const fmtPts = n => (n > 0 ? '+' + n : String(SC.normZero(n)));

  function showToast(msg) {
    const el = $('appToast');
    if (!el) return;
    el.textContent = msg;
    if (toastTimer) clearTimeout(toastTimer);
    try { if (!el.matches(':popover-open')) el.showPopover(); } catch { el.hidden = false; }
    toastTimer = setTimeout(() => {
      try { if (el.matches(':popover-open')) el.hidePopover(); } catch { el.hidden = true; }
    }, 2000);
  }

  function clearTimers() {
    if (aiTimer) { clearTimeout(aiTimer); aiTimer = null; }
    if (trickHoldTimer) { clearTimeout(trickHoldTimer); trickHoldTimer = null; }
    displayTrickOverride = null;
  }

  function isMultiMode() {
    return playMode === 'local' || playMode === 'p2p' || playMode === 'spectate';
  }

  function isLocalHumanTurn() {
    if (!state || playMode === 'spectate') return false;
    const seat = SC.currentTurnSeat(state);
    if (seat < 0) return false;
    if (playMode === 'p2p') return seat === p2pMySeat;
    if (playMode === 'puzzle') return seat === 0;
    return seatKinds[seat] === 'human';
  }

  function humanSeats() {
    const out = [];
    for (let s = 0; s < 3; s++) if (seatKinds[s] === 'human') out.push(s);
    return out;
  }

  function activeViewerSeat() {
    if (playMode === 'spectate') return -1;
    if (playMode === 'p2p') return p2pMySeat;
    if (playMode === 'puzzle') return 0;
    if (playMode === 'local') {
      const turnS = SC.currentTurnSeat(state);
      if (turnS >= 0 && seatKinds[turnS] === 'human') return turnS;
      const hs = humanSeats();
      return hs.length ? hs[0] : 0;
    }
    return 0;
  }

  function evalAllowedForSeat(seat) {
    if (playMode === 'spectate') return false;
    if (!isMultiMode()) return true;
    if (prefs.assistPolicy === 'off') return false;
    if (prefs.assistPolicy === 'all') return true;
    return seat === 0;
  }

  function positionShort(seat) {
    if (!state) return '';
    if (seat === state.vorhand) return t('tagVorhand');
    if (seat === state.mittelhand) return t('tagMittel');
    return t('tagHinter');
  }

  function switchTab(target) {
    const ws = document.querySelector('.workspace');
    const side = $('paneSide');
    if (ws) ws.dataset.tab = target === 'table' ? 'table' : target;
    if (side && target !== 'table') side.dataset.sideTab = target;
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tabTarget === target));
    document.querySelectorAll('.side-tab-btn').forEach(b => {
      const on = b.dataset.sideTarget === (side ? side.dataset.sideTab : 'tracker');
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  }

  // ---- Language & Appearance ----
  function populateLanguages() {
    const sel = $('language');
    if (!sel) return;
    sel.replaceChildren();
    const autoOpt = document.createElement('option');
    autoOpt.value = '';
    autoOpt.textContent = t('auto');
    sel.append(autoOpt);
    for (const [code, dict] of Object.entries(messages)) {
      const opt = document.createElement('option');
      opt.value = code;
      opt.textContent = dict.name;
      sel.append(opt);
    }
    sel.value = prefs.lang || '';
  }

  function populateLevels() {
    const sel = $('levelSelect');
    if (!sel) return;
    sel.replaceChildren();
    for (let i = 1; i <= 6; i++) {
      const opt = document.createElement('option');
      opt.value = String(i);
      opt.textContent = t('aiLevel', { n: i });
      sel.append(opt);
    }
    sel.value = String(prefs.aiLevel);
  }

  function updateFeedbackLink() {
    const el = $('feedbackLink');
    if (!el) return;
    const ver = typeof RELEASE === 'string' ? RELEASE : 'v001';
    el.setAttribute('href', 'https://peterkuo.github.io/webApps/feedback/?app=skat&v=' + encodeURIComponent(ver) + '&lang=' + encodeURIComponent(lang));
  }

  function applyRichText(el, str) {
    el.replaceChildren();
    const parts = String(str || '').split(/(\*\*[^*]+\*\*)/g);
    for (const part of parts) {
      if (part.startsWith('**') && part.endsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = part.slice(2, -2);
        el.append(strong);
      } else if (part) {
        el.append(document.createTextNode(part));
      }
    }
  }

  function applyLanguage(newLang) {
    lang = messages[newLang] ? newLang : 'en';
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t('appTitle');
    populateLanguages();
    populateLevels();
    document.querySelectorAll('[data-text]').forEach(el => {
      const k = el.dataset.text;
      const val = t(k);
      if (k.startsWith('help') && k !== 'help') applyRichText(el, val);
      else el.textContent = val;
    });
    const verEl = $('version');
    if (verEl) verEl.textContent = (typeof RELEASE === 'string' ? RELEASE : 'v001') + ' by TaiOne';
    const swatchKeys = {
      warm: 'shellWarm', parchment: 'shellParchment', moss: 'shellMoss',
      stone: 'shellStone', pineDark: 'shellPineDark', walnut: 'shellWalnut'
    };
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const label = t(swatchKeys[btn.dataset.swatch] || 'shellWarm');
      if (label) { btn.setAttribute('aria-label', label); btn.title = label; }
    });
    $('helpShellSwatches')?.setAttribute('aria-label', t('shellTheme'));
    $('helpShellColor')?.setAttribute('aria-label', t('shellCustom'));
    const customWrap = $('helpShellColor')?.closest('.shell-swatch-custom');
    if (customWrap) customWrap.title = t('shellCustom');
    updateFeedbackLink();
    // Preserve installed manual-update wording if already toggled by site.js
    const updBtn = $('update');
    if (updBtn && !updBtn.hidden) {
      const note = document.querySelector('#helpDialog .install-block p');
      if (note && note.dataset && note.dataset.text === 'updates') note.textContent = t('updates');
    }
    if (state) renderAll();
  }

  const SHELL_PRESETS = {
    warm: { tone: 'light', bg: '#f4f1e8' },
    parchment: { tone: 'light', bg: '#ded8ca' },
    moss: { tone: 'light', bg: '#d1ddd5' },
    stone: { tone: 'light', bg: '#d7dcd9' },
    pineDark: { tone: 'dark', bg: '#17211d' },
    walnut: { tone: 'dark', bg: '#1e1b18' }
  };
  const SHELL_CUSTOM_VARS = ['--bg', '--surface', '--surface-2', '--line', '--ink', '--muted', '--accent', '--accent-ink', '--danger', '--suit-red'];
  function parseHexColor(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const v = parseInt(m[1], 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
  }
  function rgbToHex(rgb) {
    return '#' + rgb.map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
  }
  function mixRgb(a, b, r) {
    return [a[0] + (b[0] - a[0]) * r, a[1] + (b[1] - a[1]) * r, a[2] + (b[2] - a[2]) * r];
  }
  function relLum(rgb) {
    const f = c => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]);
  }
  function contrastRatio(a, b) {
    const l1 = relLum(a), l2 = relLum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function applyShellTheme() {
    const root = document.documentElement;
    const theme = prefs.shellTheme || 'warm';
    const customHex = parseHexColor(prefs.shellCustomColor) ? prefs.shellCustomColor : '#e6dfd3';
    for (const v of SHELL_CUSTOM_VARS) root.style.removeProperty(v);
    let metaBg = '#f4f1e8';
    if (theme === 'custom') {
      const bg = parseHexColor(customHex);
      const isDark = relLum(bg) < 0.25;
      const white = [255, 255, 255], black = [0, 0, 0];
      const surface = isDark ? mixRgb(bg, white, 0.065) : mixRgb(bg, white, relLum(bg) > 0.78 ? 0.55 : 0.28);
      const surface2 = isDark ? mixRgb(bg, white, 0.13) : mixRgb(bg, black, 0.075);
      const line = isDark ? mixRgb(bg, white, 0.26) : mixRgb(bg, black, 0.18);
      let ink = isDark ? [237, 244, 240] : [22, 24, 21];
      if (contrastRatio(ink, bg) < 7 || contrastRatio(ink, surface) < 7) {
        ink = contrastRatio(white, bg) >= contrastRatio(black, bg) ? white : black;
      }
      const tone = relLum(ink) > 0.5 ? 'dark' : 'light';
      let muted = mixRgb(ink, surface, 0.28);
      if (contrastRatio(muted, surface) < 4.8) muted = mixRgb(ink, surface, 0.16);
      root.dataset.shell = 'custom';
      root.dataset.themeTone = tone;
      root.style.setProperty('--bg', rgbToHex(bg));
      root.style.setProperty('--surface', rgbToHex(surface));
      root.style.setProperty('--surface-2', rgbToHex(surface2));
      root.style.setProperty('--line', rgbToHex(line));
      root.style.setProperty('--ink', rgbToHex(ink));
      root.style.setProperty('--muted', rgbToHex(muted));
      root.style.setProperty('--accent', tone === 'dark' ? '#83d4ad' : '#284a3b');
      root.style.setProperty('--accent-ink', tone === 'dark' ? '#102019' : '#f7f4ec');
      root.style.setProperty('--danger', tone === 'dark' ? '#ff8a80' : '#a8261c');
      root.style.setProperty('--suit-red', tone === 'dark' ? '#ff8c82' : '#a8261c');
      metaBg = rgbToHex(bg);
    } else {
      const preset = SHELL_PRESETS[theme] || SHELL_PRESETS.warm;
      root.dataset.shell = SHELL_PRESETS[theme] ? theme : 'warm';
      root.dataset.themeTone = preset.tone;
      metaBg = preset.bg;
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) metaTheme.setAttribute('content', metaBg);
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      const on = btn.dataset.swatch === (SHELL_PRESETS[theme] ? theme : (theme === 'custom' ? '' : 'warm'));
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', String(on));
    });
    const customInp = $('helpShellColor');
    if (customInp) customInp.value = customHex;
    const customWrap = customInp?.closest('.shell-swatch-custom');
    if (customWrap) customWrap.classList.toggle('active', theme === 'custom');
  }
  function clampSideWidth(w) {
    const maxW = Math.min(640, Math.max(300, Math.round(window.innerWidth * 0.5)));
    return Math.max(300, Math.min(maxW, Math.round(Number(w) || 344)));
  }
  function applySideWidth(w) {
    const clamped = clampSideWidth(w);
    document.documentElement.style.setProperty('--side-w', clamped + 'px');
    const rz = $('paneResizer');
    if (rz) {
      rz.setAttribute('aria-valuenow', String(clamped));
      rz.setAttribute('aria-valuemax', String(Math.min(640, Math.max(300, Math.round(window.innerWidth * 0.5)))));
    }
    return clamped;
  }
  function initPaneResizer() {
    applySideWidth(prefs.sideWidth || 344);
    const rz = $('paneResizer');
    if (!rz) return;
    let dragging = false, startX = 0, startW = 344;
    rz.addEventListener('pointerdown', ev => {
      if (window.innerWidth < 960) return;
      dragging = true; startX = ev.clientX; startW = clampSideWidth(prefs.sideWidth || 344);
      rz.classList.add('dragging'); rz.setPointerCapture?.(ev.pointerId); ev.preventDefault();
    });
    rz.addEventListener('pointermove', ev => {
      if (!dragging) return;
      const isRtl = document.documentElement.dir === 'rtl';
      prefs.sideWidth = applySideWidth(startW + (isRtl ? (ev.clientX - startX) : (startX - ev.clientX)));
    });
    const endDrag = () => { if (!dragging) return; dragging = false; rz.classList.remove('dragging'); savePrefs(); };
    rz.addEventListener('pointerup', endDrag);
    rz.addEventListener('pointercancel', endDrag);
    rz.addEventListener('dblclick', () => { prefs.sideWidth = applySideWidth(344); savePrefs(); });
    rz.addEventListener('keydown', ev => {
      const step = ev.shiftKey ? 32 : 16;
      const isRtl = document.documentElement.dir === 'rtl';
      let next = null;
      if (ev.key === 'ArrowLeft') next = (prefs.sideWidth || 344) + (isRtl ? -step : step);
      else if (ev.key === 'ArrowRight') next = (prefs.sideWidth || 344) + (isRtl ? step : -step);
      else if (ev.key === 'Home') next = 344;
      if (next != null) { ev.preventDefault(); prefs.sideWidth = applySideWidth(next); savePrefs(); }
    });
    window.addEventListener('resize', () => { if (window.innerWidth >= 960) applySideWidth(prefs.sideWidth || 344); });
  }

  function applyFeltAndColors() {
    document.documentElement.dataset.felt = prefs.felt || 'pine';
    if ($('helpFeltSelect')) $('helpFeltSelect').value = prefs.felt;
    if ($('helpAiSpeedSelect')) $('helpAiSpeedSelect').value = prefs.aiSpeed || 'normal';
    if ($('helpFourColor')) $('helpFourColor').checked = Boolean(prefs.fourColor);
    applyShellTheme();
  }

  // ---- Undo / Forward History ----
  function pushUndoSnapshot() {
    if (!state) return;
    undoStack.push(SC.cloneState(state));
    if (undoStack.length > 80) undoStack.shift();
    redoStack = [];
  }

  function performUndo() {
    if (undoStack.length === 0) { showToast(t('nothingToUndo')); return; }
    clearTimers();
    const prevSeq = state && Number.isInteger(state.seq) ? state.seq : 0;
    const prevEpoch = state && Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    redoStack.push(SC.cloneState(state));
    state = undoStack.pop();
    // Never let seq or controllerEpoch roll back on Undo/Redo (prevents P2P clients dropping sync)
    state.seq = prevSeq + 1;
    state.controllerEpoch = prevEpoch + 1;
    lastRoundCounted = state.phase === 'roundEnd' || state.phase === 'misdeal' ? lastRoundCounted : false;
    selectedCards = [];
    hintedCards = [];
    resultHiddenForReview = false;
    curtainRevealedForSeat = -1;
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    renderAll();
    showToast(t('undoDone'));
  }

  function performRedo() {
    if (redoStack.length === 0) { showToast(t('nothingToRedo')); return; }
    clearTimers();
    const prevSeq = state && Number.isInteger(state.seq) ? state.seq : 0;
    const prevEpoch = state && Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    undoStack.push(SC.cloneState(state));
    state = redoStack.pop();
    state.seq = prevSeq + 1;
    state.controllerEpoch = prevEpoch + 1;
    selectedCards = [];
    hintedCards = [];
    resultHiddenForReview = false;
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    renderAll();
    // Resume only at the live end of solo history. Earlier positions stay paused.
    if (playMode === 'solo' && !redoStack.length) scheduleAiIfNeeded();
    showToast(t('redoDone'));
  }

  let pendingUndoRequester = -1;
  let pendingUndoFromPeer = null;
  function requestUndo() {
    if (playMode === 'p2p' && transport && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'undo_request', fromSeat: p2pMySeat });
      showToast(t('waitTurn', { name: t('undoRequestTitle') }));
      return;
    }
    if (undoStack.length === 0) { showToast(t('nothingToUndo')); return; }
    if (playMode === 'solo' || playMode === 'puzzle') {
      // Constitution rule: AI ALWAYS unconditionally grants Undo!
      performUndo();
      return;
    }
    if (playMode === 'local') {
      pendingUndoRequester = activeViewerSeat();
      pendingUndoFromPeer = null;
      $('undoReqDesc').textContent = t('undoRequestDesc', { name: seatLabel(pendingUndoRequester) });
      $('undoReqDialog').showModal();
      return;
    }
    if (playMode === 'p2p' && p2pIsHost) {
      // If remote human players are seated, ask their consent before undoing
      const remotePeers = Array.from(p2pPeerSeats.keys());
      if (remotePeers.length === 0) {
        performUndo();
      } else {
        for (const pid of remotePeers) {
          transport.sendTo(pid, { type: 'undo_request', fromSeat: p2pMySeat });
        }
        showToast(t('waitTurn', { name: t('undoRequestTitle') }));
      }
    }
  }

  // ---- Round Lifecycle ----
  function startNewRound(opts) {
    const o = opts || {};
    clearTimers();
    activePuzzle = null;
    selectedCards = [];
    hintedCards = [];
    resultHiddenForReview = false;
    undoStack = [];
    redoStack = [];
    lastRoundCounted = false;
    pendingPassSeat = -1;
    curtainRevealedForSeat = -1;
    p2pProofText = '';

    const sb = loadScore(isMultiMode());
    let dealOverride = null;
    if (o.hands && o.skat) dealOverride = { hands: o.hands, skat: o.skat };

    state = SC.createGameState({
      rules: prefs.rules,
      dealer: o.dealer != null ? o.dealer : dealer,
      seed: o.seed,
      roundNo: roundNumber,
      initialScores: sb.points.slice(),
      hands: dealOverride ? dealOverride.hands : undefined,
      skat: dealOverride ? dealOverride.skat : undefined
    });

    if (o.cryptoVerifiedText) {
      state.cryptoProofOk = true;
      state.cryptoVerifiedText = o.cryptoVerifiedText;
    }

    declareDraft = { gameType: 'suit', trumpSuit: 0, announcedSchneider: false, announcedSchwarz: false, isOuvert: false };
    updatePassCurtain();
    renderAll();
    if (playMode !== 'p2p' || p2pIsHost) scheduleAiIfNeeded();
  }

  function startP2PRound() {
    if (!MP || !p2pIsHost) return;
    p2pSession = MP.runFullProtocol(['s0', 's1', 's2'], { deckSize: 32, handSize: 10 });
    const rawHands = p2pSession.dealHands();
    const deckMap = SC.buildDeck();
    const mappedHands = ['s0', 's1', 's2'].map(id => rawHands[id].map(slot => deckMap[slot]));
    // Slots 30 & 31 remain encrypted until declarer chooses Pick Up Skat (or post-round verify)
    const skatSlots = p2pSession.plan.publicStock.slice(0, 2);
    const lookup = MP.buildCardLookup(32);
    const mappedSkat = skatSlots.map(slot => {
      const allD = p2pSession.participants.map(p => p.cardKeys[slot].d);
      return deckMap[MP.unsealSlotCard(p2pSession.relockedDeck, slot, allD, lookup)];
    });
    const proof = p2pSession.buildProofBundle();
    const verified = MP.verifyProofBundle(proof);
    p2pProofText = verified.ok ? t('cryptoVerified') : '';
    startNewRound({ hands: mappedHands, skat: mappedSkat, dealer: (dealer + 1) % 3, cryptoVerifiedText: p2pProofText });
    broadcastStateSync();
  }

  function startPuzzle(puzzle) {
    clearTimers();
    playMode = 'puzzle';
    activePuzzle = puzzle;
    selectedCards = [];
    hintedCards = [];
    resultHiddenForReview = false;
    undoStack = [];
    redoStack = [];
    lastRoundCounted = false;
    curtainRevealedForSeat = 0;
    pendingPassSeat = -1;
    state = SC.makePuzzleState(puzzle);
    declareDraft = { gameType: 'grand', trumpSuit: 0, announcedSchneider: false, announcedSchwarz: false, isOuvert: false };
    renderAll();
    if ($('puzzleDialog')?.open) $('puzzleDialog').close();
    scheduleAiIfNeeded();
  }

  function finalizeRoundIfNeeded() {
    if (!state || (state.phase !== 'roundEnd' && state.phase !== 'misdeal')) return;
    if (lastRoundCounted || state.puzzleId) return; // Puzzles never overwrite local stats!
    lastRoundCounted = true;
    if (state.phase === 'roundEnd' && state.result) {
      const sb = loadScore(isMultiMode());
      for (let s = 0; s < 3; s++) {
        sb.points[s] = SC.normZero((sb.points[s] || 0) + state.result.seatDeltas[s]);
        if (state.result.gameType === 'ramsch') {
          if (state.result.seatDeltas[s] >= 0 && state.result.augensBySeat[s] === Math.min(...state.result.augensBySeat)) sb.wins[s] += 1;
        } else if (s === state.result.declarer && state.result.won) {
          sb.wins[s] += 1;
        } else if (s !== state.result.declarer && !state.result.won) {
          sb.wins[s] += 1;
        }
      }
      sb.rounds += 1;
      saveScore(isMultiMode(), sb);
    }
    if (playMode === 'p2p' && p2pIsHost && p2pSession) {
      const proof = p2pSession.buildProofBundle();
      const verified = MP.verifyProofBundle(proof);
      if (verified.ok) {
        state.cryptoProofOk = true;
        state.cryptoVerifiedText = t('cryptoVerified');
        broadcastStateSync();
      }
    }
  }

  // ---- Pass & Play Anti-Peek Curtain ----
  function updatePassCurtain() {
    const el = $('passCurtain');
    if (!el) return;
    if (playMode !== 'local' || !state || state.phase === 'roundEnd' || state.phase === 'misdeal') {
      el.hidden = true;
      pendingPassSeat = -1;
      return;
    }
    const turnS = SC.currentTurnSeat(state);
    if (humanSeats().length >= 2 && turnS >= 0 && seatKinds[turnS] === 'human' && curtainRevealedForSeat !== turnS) {
      pendingPassSeat = turnS;
      $('curtainTitle').textContent = t('curtainTitle', { name: rawSeatLabel(turnS) });
      $('curtainDesc').textContent = t('curtainDesc');
      el.hidden = false;
    } else {
      el.hidden = true;
      pendingPassSeat = -1;
    }
  }

  let aiPendingRun = null;
  let trickHoldRun = null;
  const AI_SPEED_MS = {
    slow:   { play: 1400, bid: 1000, hold: 1300 },
    normal: { play: 900,  bid: 700,  hold: 1000 },
    fast:   { play: 450,  bid: 350,  hold: 900  }
  };
  function currentSpeedTiming() {
    return AI_SPEED_MS[prefs.aiSpeed] || AI_SPEED_MS.normal;
  }
  function setAiWaitingFlag(waiting) {
    const felt = document.querySelector('.table-felt');
    if (!felt) return;
    if (waiting) felt.dataset.aiWaiting = '1';
    else delete felt.dataset.aiWaiting;
  }
  function flushPendingPacing() {
    if (trickHoldTimer && trickHoldRun) {
      const fn = trickHoldRun;
      clearTimeout(trickHoldTimer);
      trickHoldTimer = null;
      trickHoldRun = null;
      setAiWaitingFlag(false);
      fn();
      return true;
    }
    if (aiTimer && aiPendingRun) {
      const fn = aiPendingRun;
      clearTimeout(aiTimer);
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      fn();
      return true;
    }
    return false;
  }

  // ---- AI Scheduling ----
  function scheduleAiIfNeeded() {
    if (aiTimer || trickHoldTimer) return;
    if (!state || state.phase === 'roundEnd' || state.phase === 'misdeal') return;
    if (playMode === 'p2p' && !p2pIsHost) return;
    const seat = SC.currentTurnSeat(state);
    if (seat < 0) return;
    const isAi = (playMode === 'puzzle') ? (seat !== 0) : (seatKinds[seat] === 'ai');
    if (!isAi) return;

    const lvl = seatLevels[seat] || prefs.aiLevel || 4;
    const expectedEpoch = Number.isInteger(state.controllerEpoch) ? state.controllerEpoch : 0;
    const expectedRound = Number.isInteger(state.roundNo) ? state.roundNo : roundNumber;
    const expectedSeq = Number.isInteger(state.seq) ? state.seq : 0;
    const timing = currentSpeedTiming();
    const delay = state.phase === 'playing' ? timing.play : timing.bid;
    const runMove = () => {
      aiTimer = null;
      aiPendingRun = null;
      setAiWaitingFlag(false);
      if (!state || SC.currentTurnSeat(state) !== seat) return;
      if ((state.controllerEpoch || 0) !== expectedEpoch || (state.roundNo || 1) !== expectedRound || (state.seq || 0) !== expectedSeq) return;
      const vis = SC.visibleState(state, seat);
      const seed = (state.seed ^ (state.actionLog.length * 2654435761) ^ (seat * 97)) >>> 0;
      if (state.phase === 'bidding') {
        const d = AI.chooseBid(vis, seat, lvl, seed);
        commitBid(seat, d.action, d.value, { expectedEpoch });
      } else if (state.phase === 'skatChoice') {
        const d = AI.chooseSkatChoice(vis, seat, lvl);
        commitSkatChoice(seat, d.pickUp, { expectedEpoch });
      } else if (state.phase === 'discard') {
        const pair = AI.chooseDiscard(vis, seat, lvl, seed);
        commitDiscard(seat, pair, { expectedEpoch });
      } else if (state.phase === 'declare') {
        const c = AI.chooseDeclaration(vis, seat, lvl);
        commitDeclare(seat, c, { expectedEpoch });
      } else if (state.phase === 'kontra') {
        const a = AI.chooseKontraAction(vis, seat, lvl);
        commitKontra(seat, a, { expectedEpoch });
      } else if (state.phase === 'playing') {
        const card = AI.choosePlay(vis, seat, lvl, seed);
        if (card >= 0) commitPlay(seat, card, { expectedEpoch });
      }
    };
    aiPendingRun = runMove;
    setAiWaitingFlag(true);
    aiTimer = setTimeout(runMove, delay);
  }

  // ---- Action Commits ----
  function commitBid(seat, action, value, meta) {
    const reqId = (meta && meta.reqId) || nextReqId();
    if (playMode === 'p2p' && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'action', kind: 'bid', seat, action, value, reqId, seq: p2pSyncedSeq, roundNo: p2pSyncedRound });
      return;
    }
    const snap = SC.cloneState(state);
    const r = SC.applyActionDetailed(state, { kind: 'bid', seat, action, value, reqId, expectedEpoch: meta?.expectedEpoch, seq: meta?.seq, roundNo: meta?.roundNo });
    if (r.duplicate || r.ignored) return;
    undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack = [];
    selectedCards = [];
    hintedCards = [];
    if (state.phase === 'misdeal') finalizeRoundIfNeeded();
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    updatePassCurtain();
    renderAll();
    scheduleAiIfNeeded();
  }

  function commitSkatChoice(seat, pickUp, meta) {
    const reqId = (meta && meta.reqId) || nextReqId();
    if (playMode === 'p2p' && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'action', kind: 'skatChoice', seat, pickUp, reqId, seq: p2pSyncedSeq, roundNo: p2pSyncedRound });
      return;
    }
    const snap = SC.cloneState(state);
    const r = SC.applyActionDetailed(state, { kind: 'skatChoice', seat, pickUp, reqId, expectedEpoch: meta?.expectedEpoch, seq: meta?.seq, roundNo: meta?.roundNo });
    if (r.duplicate || r.ignored) return;
    undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack = [];
    selectedCards = [];
    hintedCards = [];
    if (playMode === 'p2p' && p2pIsHost) {
      broadcastStateSync();
    }
    renderAll();
    scheduleAiIfNeeded();
  }

  function commitDiscard(seat, cards2, meta) {
    const reqId = (meta && meta.reqId) || nextReqId();
    if (playMode === 'p2p' && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'action', kind: 'discard', seat, cards: cards2, reqId, seq: p2pSyncedSeq, roundNo: p2pSyncedRound });
      return;
    }
    if (!Array.isArray(cards2) || cards2.length !== 2) { showToast(t('selectTwoCards')); return; }
    const snap = SC.cloneState(state);
    const r = SC.applyActionDetailed(state, { kind: 'discard', seat, cards: cards2, reqId, expectedEpoch: meta?.expectedEpoch, seq: meta?.seq, roundNo: meta?.roundNo });
    if (r.duplicate || r.ignored) return;
    undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack = [];
    selectedCards = [];
    hintedCards = [];
    const vis = SC.visibleState(state, seat);
    const rec = AI.chooseDeclaration(vis, seat, prefs.aiLevel);
    declareDraft = {
      gameType: rec.gameType,
      trumpSuit: rec.trumpSuit == null ? 0 : rec.trumpSuit,
      announcedSchneider: false,
      announcedSchwarz: false,
      isOuvert: Boolean(rec.isOuvert)
    };
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    renderAll();
    scheduleAiIfNeeded();
  }

  function commitDeclare(seat, contract, meta) {
    const reqId = (meta && meta.reqId) || nextReqId();
    if (playMode === 'p2p' && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'action', kind: 'declare', seat, contract, reqId, seq: p2pSyncedSeq, roundNo: p2pSyncedRound });
      return;
    }
    const snap = SC.cloneState(state);
    const r = SC.applyActionDetailed(state, { kind: 'declare', seat, contract, reqId, expectedEpoch: meta?.expectedEpoch, seq: meta?.seq, roundNo: meta?.roundNo });
    if (r.duplicate || r.ignored) return;
    undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack = [];
    selectedCards = [];
    hintedCards = [];
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    updatePassCurtain();
    renderAll();
    scheduleAiIfNeeded();
  }

  function commitKontra(seat, action, meta) {
    const reqId = (meta && meta.reqId) || nextReqId();
    if (playMode === 'p2p' && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'action', kind: 'kontra', seat, action, reqId, seq: p2pSyncedSeq, roundNo: p2pSyncedRound });
      return;
    }
    const snap = SC.cloneState(state);
    const r = SC.applyActionDetailed(state, { kind: 'kontra', seat, action, reqId, expectedEpoch: meta?.expectedEpoch, seq: meta?.seq, roundNo: meta?.roundNo });
    if (r.duplicate || r.ignored) return;
    undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack = [];
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    updatePassCurtain();
    renderAll();
    scheduleAiIfNeeded();
  }

  function commitPlay(seat, card, meta) {
    const reqId = (meta && meta.reqId) || nextReqId();
    if (playMode === 'p2p' && !p2pIsHost) {
      transport.sendTo(transport.hostPeerId, { type: 'action', kind: 'play', seat, card, reqId, seq: p2pSyncedSeq, roundNo: p2pSyncedRound });
      return;
    }
    const legal = SC.legalMoves(state, seat);
    if (!legal.includes(card)) { showToast(t('mustFollowSuit')); return; }
    const snap = SC.cloneState(state);
    const r = SC.applyActionDetailed(state, { kind: 'play', seat, card, reqId, expectedEpoch: meta?.expectedEpoch, seq: meta?.seq, roundNo: meta?.roundNo });
    if (r.duplicate || r.ignored) return;
    const res = r.meta;
    undoStack.push(snap); if (undoStack.length > 80) undoStack.shift(); redoStack = [];
    if (seat === activeViewerSeat()) selectedCards = [];
    hintedCards = [];

    if (res && res.trickCompleted && res.trick) {
      displayTrickOverride = res.trick;
      renderAll();
      if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
      const finishHold = () => {
        trickHoldTimer = null;
        trickHoldRun = null;
        setAiWaitingFlag(false);
        displayTrickOverride = null;
        if (res.roundEnded) finalizeRoundIfNeeded();
        updatePassCurtain();
        renderAll();
        scheduleAiIfNeeded();
      };
      trickHoldRun = finishHold;
      setAiWaitingFlag(true);
      trickHoldTimer = setTimeout(finishHold, currentSpeedTiming().hold);
      return;
    }
    if (playMode === 'p2p' && p2pIsHost) broadcastStateSync();
    updatePassCurtain();
    renderAll();
    scheduleAiIfNeeded();
  }

  // ---- P2P Messaging ----
  function broadcastStateSync() {
    if (!transport || !p2pIsHost || !state) return;
    for (const [pid, entry] of transport.conns.entries()) {
      if (!entry.open) continue;
      if (entry.role === 'spectator') {
        const safe = P2P.filterForSpectator({ type: 'state_sync', state: SC.visibleState(state, -1), roomCode: p2pRoomCode, roundNumber, proofText: p2pProofText });
        if (safe) entry.send(safe);
      } else {
        const pSeat = p2pPeerSeats.get(pid);
        const vis = SC.visibleState(state, pSeat != null ? pSeat : -1);
        entry.send({ type: 'state_sync', state: vis, assignedSeat: pSeat, roomCode: p2pRoomCode, roundNumber, rules: state.rules, proofText: p2pProofText });
      }
    }
  }

  function applyRemoteSync(msg) {
    if (!msg || !msg.state) return;
    const st = msg.state;
    const nextRound = Number.isInteger(msg.roundNumber) ? msg.roundNumber : (Number.isInteger(st.roundNo) ? st.roundNo : roundNumber);
    const nextSeq = Number.isInteger(st.seq) ? st.seq : 0;
    if (nextRound < p2pSyncedRound || (nextRound === p2pSyncedRound && nextSeq < p2pSyncedSeq)) {
      return; // Drop out-of-order / stale sync packet
    }
    p2pSyncedRound = nextRound;
    p2pSyncedSeq = nextSeq;
    const safeHands = Array.isArray(st.hands) ? st.hands.map(h => (Array.isArray(h) ? h.slice() : [])) : [[], [], []];
    const safeCounts = Array.isArray(st.handCounts) ? st.handCounts.slice() : safeHands.map(h => h.length);
    state = Object.assign(SC.cloneState(state || SC.createGameState({ rules: msg.rules || prefs.rules })), st, {
      hands: safeHands,
      handCounts: safeCounts,
      skat: Array.isArray(st.skat) ? st.skat.slice() : [],
      discardedSkat: Array.isArray(st.discardedSkat) ? st.discardedSkat.slice() : [],
      seq: nextSeq,
      roundNo: nextRound
    });
    if (playMode === 'spectate') p2pMySeat = -1;
    else if (Number.isInteger(msg.assignedSeat)) p2pMySeat = msg.assignedSeat;
    roundNumber = nextRound;
    if (msg.proofText) { state.cryptoProofOk = true; state.cryptoVerifiedText = msg.proofText; }
    renderAll();
  }

  function setupTransport(opts) {
    if (!P2P) { showToast('P2P unavailable in offline HTML.'); return; }
    cleanup({ closeTransport: true });
    p2pIsHost = Boolean(opts.isHost);
    p2pRoomCode = opts.roomCode || P2P.genRoomCode();
    playMode = opts.role === 'spectator' ? 'spectate' : 'p2p';
    p2pMySeat = p2pIsHost ? 0 : -1;
    p2pSyncedSeq = -1;
    p2pSyncedRound = -1;

    transport = new P2P.PeerTransport({
      mode: opts.mode || $('p2pTransportSelect').value || 'webrtc',
      roomCode: p2pRoomCode,
      isHost: p2pIsHost,
      role: opts.role || 'player',
      onStatus: (status, info) => {
        if (status === 'ready') {
          showToast(p2pIsHost ? t('roomCreated', { n: info }) : t('roomJoined', { n: info }));
          updateP2PLobbyUI();
          if (!p2pIsHost && $('modeDialog')?.open) $('modeDialog').close();
        } else if (status === 'rejected') {
          showToast(t('spectatorFull'));
        }
      },
      onPeerJoin: (peerId, role) => {
        if (!p2pIsHost) return;
        if (role === 'player') {
          const freeSeat = [1, 2].find(s => !Array.from(p2pPeerSeats.values()).includes(s));
          if (freeSeat != null) {
            p2pPeerSeats.set(peerId, freeSeat);
            seatKinds[freeSeat] = 'human';
            if (state) SC.bumpControllerEpoch(state);
          }
        }
        if (p2pSession) {
          broadcastStateSync();
        } else if (p2pPeerSeats.size >= 2) {
          if ($('modeDialog')?.open) $('modeDialog').close();
          startP2PRound();
        }
        updateP2PLobbyUI();
      },
      onPeerLeave: (peerId) => {
        if (!p2pIsHost) return;
        const leftSeat = p2pPeerSeats.get(peerId);
        if (leftSeat != null) {
          p2pPeerSeats.delete(peerId);
          seatKinds[leftSeat] = 'ai';
          if (state) SC.bumpControllerEpoch(state);
          clearTimers();
          showToast(t('aiTookOver'));
          broadcastStateSync();
          scheduleAiIfNeeded();
        }
        updateP2PLobbyUI();
      },
      onMessage: (msg, fromPeer) => {
        if (!msg) return;
        if (msg.type === 'state_sync') {
          if ($('modeDialog')?.open) $('modeDialog').close();
          applyRemoteSync(msg);
          return;
        }
        if (msg.type === 'undo_request') {
          if (p2pIsHost) {
            const allowedSeat = p2pPeerSeats.get(fromPeer);
            if (!Number.isInteger(allowedSeat)) return;
            pendingUndoRequester = allowedSeat;
            pendingUndoFromPeer = fromPeer;
            $('undoReqDesc').textContent = t('undoRequestDesc', { name: seatLabel(allowedSeat) });
            $('undoReqDialog').showModal();
          } else if (playMode === 'p2p') {
            const reqSeat = Number.isInteger(msg.fromSeat) ? msg.fromSeat : 0;
            pendingUndoRequester = reqSeat;
            pendingUndoFromPeer = fromPeer;
            $('undoReqDesc').textContent = t('undoRequestDesc', { name: seatLabel(reqSeat) });
            $('undoReqDialog').showModal();
          }
          return;
        }
        if (msg.type === 'undo_response') {
          if (p2pIsHost) {
            const allowedSeat = p2pPeerSeats.get(fromPeer);
            if (!Number.isInteger(allowedSeat)) return;
            if (msg.accepted) performUndo();
            else showToast(t('undoDeclined'));
          } else if (!msg.accepted) {
            showToast(t('undoDeclined'));
          }
          return;
        }
        if (msg.type === 'action' && p2pIsHost) {
          const allowedSeat = p2pPeerSeats.get(fromPeer);
          if (!Number.isInteger(allowedSeat) || allowedSeat !== msg.seat) return;
          const meta = { reqId: msg.reqId, seq: msg.seq, roundNo: msg.roundNo };
          try {
            if (msg.kind === 'bid') commitBid(allowedSeat, msg.action, msg.value, meta);
            else if (msg.kind === 'skatChoice') commitSkatChoice(allowedSeat, msg.pickUp, meta);
            else if (msg.kind === 'discard') commitDiscard(allowedSeat, msg.cards, meta);
            else if (msg.kind === 'declare') commitDeclare(allowedSeat, msg.contract, meta);
            else if (msg.kind === 'kontra') commitKontra(allowedSeat, msg.action, meta);
            else if (msg.kind === 'play') commitPlay(allowedSeat, msg.card, meta);
          } catch {
            broadcastStateSync();
          }
        }
      }
    });
    transport.start();
    updateP2PLobbyUI();
  }

  function updateP2PLobbyUI() {
    const infoEl = $('p2pRoomInfo');
    const leaveRow = $('p2pLeaveRow');
    const startBtn = $('p2pStartNowBtn');
    if (!infoEl || !leaveRow) return;
    if (!transport) {
      infoEl.hidden = true;
      leaveRow.hidden = true;
      if (startBtn) startBtn.hidden = true;
      return;
    }
    infoEl.hidden = false;
    const seatedCount = p2pIsHost ? (1 + p2pPeerSeats.size) : 0;
    infoEl.textContent = t('p2pRoomLabel') + ': ' + p2pRoomCode + ' · ' + (p2pIsHost ? t('p2pWaitingSeats', { n: seatedCount }) : t('seatLabelShort') + ' ' + p2pMySeat);
    leaveRow.hidden = false;
    if (startBtn) startBtn.hidden = !(p2pIsHost && !p2pSession);
  }

  // ---- Rendering ----
  function renderHeader() {
    const badge = $('modeBadge');
    if (badge) {
      badge.textContent = playMode === 'puzzle' ? t('modePuzzle')
        : playMode === 'local' ? t('modeLocal')
        : playMode === 'p2p' ? t('modeP2P')
        : playMode === 'spectate' ? t('modeSpectate')
        : t('modeSolo');
    }
    const rTag = $('ruleTag');
    if (rTag && state) {
      const bits = ['ISPA 32'];
      if (state.rules.allowRamsch) bits.push('Ramsch');
      if (state.rules.seegerScoring) bits.push('Seeger');
      if (state.rules.allowKontraRe) bits.push('Kontra');
      rTag.textContent = bits.join(' · ');
    }
    const rndTag = $('roundTag');
    if (rndTag && state) {
      rndTag.textContent = t('roundLabel', { n: roundNumber }) + ' · ' + t('dealerShort', { s: seatLabel(state.dealer) });
    }
    const cTag = $('contractTag');
    const spTag = $('spitzenTag');
    if (cTag && state) {
      if (state.contract) {
        cTag.textContent = SC.contractShortLabel(state.contract) + (state.bidValue ? ' (' + state.bidValue + ')' : '') +
          (state.kontraLevel === 2 ? ' ×4' : state.kontraLevel === 1 ? ' ×2' : '');
        cTag.classList.add('active');
      } else {
        cTag.textContent = state.bidValue ? t('bidShort', { n: state.bidValue }) : t('biddingStatus');
        cTag.classList.remove('active');
      }
    }
    if (spTag && state) {
      const curHidden = $('passCurtain') && !$('passCurtain').hidden;
      if (state.contract && (state.contract.gameType === 'suit' || state.contract.gameType === 'grand') && state.declarer >= 0 && !curHidden) {
        const viewer = activeViewerSeat();
        const isEnd = state.phase === 'roundEnd';
        if (isEnd || viewer === state.declarer) {
          const full12 = state.initialDeal
            ? state.initialDeal.hands[state.declarer].concat(state.initialDeal.skat)
            : (state.hands[state.declarer] || []).concat(state.isHand ? state.skat : state.discardedSkat);
          const pv = SC.previewGameValue(full12, state.contract);
          const spLabel = pv.spitzen.kind === 'mit' ? t('spitzenMit', { n: pv.spitzen.count }) : t('spitzenOhne', { n: pv.spitzen.count });
          spTag.textContent = spLabel + ' · ×' + pv.mult + ' = ' + pv.value;
          spTag.hidden = false;
        } else {
          spTag.hidden = true;
        }
      } else {
        spTag.hidden = true;
      }
    }
    const cBadge = $('cryptoBadge');
    if (cBadge) {
      cBadge.hidden = !(state && state.cryptoProofOk);
      cBadge.textContent = state && state.cryptoVerifiedText ? state.cryptoVerifiedText : t('cryptoVerified');
    }
    const hBadge = $('hostAiBadge');
    if (hBadge) {
      const hasAi = seatKinds.some(k => k === 'ai');
      hBadge.hidden = !((playMode === 'p2p' || playMode === 'spectate') && hasAi);
      hBadge.textContent = t('hostAiLabel');
    }
  }

  function renderProgressBar() {
    if (!state) return;
    const lbl = $('progressLabel');
    const fill = $('progressFill');
    const ptsEl = $('progressPts');
    if (!lbl || !fill || !ptsEl) return;

    if (!state.contract) {
      lbl.textContent = state.bidding.currentBid > 0
        ? t('bidShort', { n: state.bidding.currentBid })
        : t('biddingStatus');
      fill.style.width = '0%';
      fill.classList.remove('danger');
      ptsEl.textContent = '0/61';
      return;
    }
    if (state.contract.gameType === 'null') {
      const tr = state.declarer >= 0 ? state.tricksWonBySeat[state.declarer] : 0;
      lbl.textContent = t('nullTarget', { t: tr });
      fill.style.width = tr > 0 ? '100%' : '0%';
      fill.classList.toggle('danger', tr > 0);
      ptsEl.textContent = tr + '/0';
      return;
    }
    if (state.contract.gameType === 'ramsch') {
      lbl.textContent = t('ramschTarget');
      const maxP = Math.max(...state.augensBySeat);
      fill.style.width = Math.min(100, (maxP / 120) * 100) + '%';
      fill.classList.toggle('danger', maxP >= 60);
      ptsEl.textContent = state.augensBySeat.join('·');
      return;
    }
    const viewer = activeViewerSeat();
    const dSeat = state.declarer;
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;
    const skatKnown = !curHidden && (state.phase === 'roundEnd' || (viewer === dSeat && !state.isHand))
      ? SC.sumPoints(state.isHand ? state.skat : state.discardedSkat) : 0;
    const dPts = dSeat >= 0 ? state.augensBySeat[dSeat] + skatKnown : 0;
    lbl.textContent = t('declarerProgress', { p: dPts });
    fill.style.width = Math.min(100, (dPts / 120) * 100) + '%';
    fill.classList.toggle('danger', state.defendersPoints >= 60);
    ptsEl.textContent = dPts + '/61';
  }

  function seatSlotMap() {
    const base = activeViewerSeat() >= 0 ? activeViewerSeat() : 0;
    return [base, (base + 1) % 3, (base + 2) % 3]; // bottom, left, right
  }

  function renderSeats() {
    if (!state) return;
    const map = seatSlotMap();
    const turnS = SC.currentTurnSeat(state);
    for (let ui = 0; ui < 3; ui++) {
      const s = map[ui];
      const box = $('seat' + ui);
      if (box) box.classList.toggle('active-turn', turnS === s && state.phase !== 'roundEnd');
      const nameEl = $('seat' + ui + 'Name');
      const roleEl = $('seat' + ui + 'Role');
      const tagEl = $('seat' + ui + 'Tag');
      const posEl = $('seat' + ui + 'Pos');
      const ptsEl = $('seat' + ui + 'Pts');
      const cntEl = $('seat' + ui + 'Count');
      const dotEl = $('seat' + ui + 'Dot');
      if (nameEl) nameEl.textContent = seatLabel(s);
      if (roleEl) roleEl.textContent = seatKinds[s] === 'human' ? t('roleHuman') : t('roleAI');
      if (posEl) posEl.textContent = positionShort(s);
      if (ptsEl) ptsEl.textContent = String(state.augensBySeat[s] || 0);
      const count = Array.isArray(state.handCounts) ? state.handCounts[s] : (Array.isArray(state.hands[s]) ? state.hands[s].length : 0);
      if (cntEl) cntEl.textContent = String(count);

      if (tagEl && dotEl) {
        dotEl.className = 'role-dot';
        if (state.declarer === s) {
          tagEl.textContent = t('tagDeclarer');
          tagEl.className = 'seat-tag';
          tagEl.hidden = false;
          dotEl.classList.add('declarer');
        } else if (state.declarer >= 0 && state.contract) {
          tagEl.textContent = t('tagDefender');
          tagEl.className = 'seat-tag def';
          tagEl.hidden = false;
          dotEl.classList.add('defender');
        } else if (s === state.dealer) {
          tagEl.textContent = t('tagDealer');
          tagEl.className = 'seat-tag def';
          tagEl.hidden = false;
        } else {
          tagEl.hidden = true;
        }
      }

      if (ui > 0) {
        const backs = $('seat' + ui + 'Backs');
        if (backs) {
          backs.innerHTML = '';
          const n = Math.min(10, Math.max(0, count));
          for (let k = 0; k < n; k++) backs.insertAdjacentHTML('beforeend', PC.renderMiniBack());
        }
      }
    }
  }

  function renderTrickArena() {
    const map = seatSlotMap();
    const curTrick = displayTrickOverride ? displayTrickOverride.cards : (state ? state.currentTrick : []);
    const winSeat = displayTrickOverride ? displayTrickOverride.winner : (state && curTrick.length ? SC.trickWinner(curTrick, state.contract) : -1);

    for (let ui = 0; ui < 3; ui++) {
      const slot = $('trickSlot' + ui);
      if (!slot) continue;
      slot.classList.remove('winner');
      const s = map[ui];
      const entry = curTrick.find(c => c.seat === s);
      if (entry) {
        slot.innerHTML = PC.renderCardSVG(entry.card, { fourColor: prefs.fourColor });
        if (state && SC.isJack(entry.card) && state.contract && state.contract.gameType !== 'null') {
          slot.insertAdjacentHTML('beforeend', '<span class="jack-badge">J</span>');
        }
        if (entry.seat === winSeat) slot.classList.add('winner');
      } else {
        slot.innerHTML = '';
      }
    }

    const skatBox = $('skatCenterBox');
    if (skatBox && state) {
      skatBox.hidden = !(state.phase === 'bidding' || state.phase === 'skatChoice' || state.isHand);
      const stTxt = $('skatCenterText');
      if (stTxt) stTxt.textContent = t('skatBadgeLabel') + ' (2)' + (state.isHand ? ' · ' + t('handBadgeLabel') : '');
    }

    const ov = $('ouvertStrip');
    const ovCards = $('ouvertCards');
    if (ov && ovCards && state) {
      const showOv = Boolean(state.contract && state.contract.isOuvert && state.declarer >= 0 && state.phase === 'playing' && activeViewerSeat() !== state.declarer);
      ov.hidden = !showOv;
      if (showOv) {
        const hand = SC.sortHand(state.hands[state.declarer] || [], state.contract, 'suit');
        ovCards.innerHTML = hand.map(c => PC.renderCardSVG(c, { fourColor: prefs.fourColor })).join('');
      }
    }

    const tb = $('turnBanner');
    if (tb && state) {
      if (state.phase === 'roundEnd') tb.textContent = state.result ? (state.result.gameType === 'ramsch' ? t('ramschTitle') : (state.result.won ? t('roundWon', { name: seatLabel(state.result.declarer) }) : t('roundLost', { name: seatLabel(state.result.declarer) }))) : '';
      else if (state.phase === 'misdeal') tb.textContent = t('misdealTitle');
      else if (isLocalHumanTurn()) tb.textContent = t('yourTurn');
      else {
        const s = SC.currentTurnSeat(state);
        tb.textContent = s >= 0 ? t('waitTurn', { name: seatLabel(s) }) : '';
      }
    }

    const meta = $('centerMeta');
    if (meta && state) {
      const trPts = curTrick.length ? SC.sumPoints(curTrick.map(c => c.card)) : 0;
      meta.textContent = state.trickNumber > 0
        ? ('T' + state.trickNumber + '/10' + (trPts ? ' · ' + t('ptsShort', { n: trPts }) : ''))
        : '';
    }
  }

  function renderActionPanels() {
    const bp = $('bidPanel');
    const sp = $('skatChoicePanel');
    const dp = $('declarePanel');
    const kp = $('kontraPanel');
    const pb = $('puzzleBanner');
    if (pb) {
      pb.hidden = !activePuzzle;
      if (activePuzzle) $('puzzleTitle').textContent = activePuzzle.title + ' — ' + activePuzzle.goal;
    }

    const myTurn = isLocalHumanTurn();
    const viewer = activeViewerSeat();
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;

    bp.hidden = !(state && state.phase === 'bidding' && myTurn && !curHidden);
    sp.hidden = !(state && state.phase === 'skatChoice' && myTurn && !curHidden);
    dp.hidden = !(state && state.phase === 'declare' && myTurn && !curHidden);
    kp.hidden = !(state && state.phase === 'kontra' && myTurn && !curHidden);

    if (!bp.hidden) {
      const legal = SC.legalBidActions(state);
      $('bidPanelTitle').textContent = legal.isVorhandSolo ? t('bidSoloTitle') : t('bidTitle');
      const evalInfo = AI.evaluateBestContractAndMaxBid(state.hands[viewer] || [], prefs.aiLevel);
      $('bidPanelNote').textContent = t('bidShort', { n: state.bidding.currentBid || 0 }) +
        (evalEnabled && evalAllowedForSeat(viewer) ? (' · ' + t('evalMaxBid') + ' ' + evalInfo.maxSafeBid) : '');

      const holdBtn = $('bidHoldBtn');
      const stepBtn = $('bidStepBtn');
      const customWrap = $('bidCustomWrap');
      holdBtn.hidden = !legal.canHold;
      if (legal.canHold) holdBtn.textContent = t('holdAction', { n: legal.holdValue });
      stepBtn.hidden = !(legal.minBid !== null && !legal.canHold);
      if (!stepBtn.hidden) stepBtn.textContent = t('bidAction', { n: legal.minBid });
      const jumpOptions = (legal.bidOptions || []).filter(v => legal.minBid === null || v > legal.minBid);
      customWrap.hidden = !(!legal.canHold && jumpOptions.length > 0);
      if (!customWrap.hidden) {
        const sel = $('bidValueSelect');
        sel.replaceChildren();
        for (const v of jumpOptions) {
          const opt = document.createElement('option');
          opt.value = String(v);
          opt.textContent = String(v);
          sel.append(opt);
        }
      }
    }

    if (!sp.hidden) {
      $('skatChoiceNote').textContent = t('bidShort', { n: state.bidValue });
    }

    if (!dp.hidden) {
      document.querySelectorAll('#declarePanel .type-btn').forEach(btn => {
        const ct = btn.dataset.ctype;
        const ts = btn.dataset.tsuit != null ? Number(btn.dataset.tsuit) : null;
        btn.classList.toggle('active', ct === declareDraft.gameType && (ct !== 'suit' || ts === declareDraft.trumpSuit));
      });
      const isNull = declareDraft.gameType === 'null';
      $('optSchneiderWrap').hidden = isNull || !state.isHand;
      $('optSchwarzWrap').hidden = isNull || !state.isHand;
      $('optOuvertWrap').hidden = !(isNull || state.isHand);
      $('decSchneider').checked = Boolean(declareDraft.announcedSchneider);
      $('decSchwarz').checked = Boolean(declareDraft.announcedSchwarz);
      $('decOuvert').checked = Boolean(declareDraft.isOuvert);
      const previewC = SC.normalizeContract(declareDraft, state.isHand);
      const full12 = state.isHand ? state.hands[viewer] : state.hands[viewer].concat(state.discardedSkat);
      const pv = SC.previewGameValue(full12, previewC);
      $('declarePreview').textContent = SC.contractShortLabel(previewC) + ' · ' + pv.value + (pv.value < state.bidValue ? ' ⚠ < ' + state.bidValue : ' ✓');
    }

    if (!kp.hidden) {
      const isRe = state.kontraLevel === 1;
      $('kontraDoubleBtn').textContent = isRe ? t('reBtn') : t('kontraBtn');
      $('kontraNote').textContent = SC.contractShortLabel(state.contract);
    }
  }

  function renderActionButtons() {
    // Always update shared toolbar buttons BEFORE any early return!
    const undoBtn = $('undoBtn');
    const redoBtn = $('redoBtn');
    const mqUndo = $('mqUndoBtn');
    const evalBtn = $('evalToggleBtn');
    if (undoBtn) undoBtn.disabled = undoStack.length === 0;
    if (mqUndo) mqUndo.disabled = undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = redoStack.length === 0;
    if (evalBtn) {
      evalBtn.setAttribute('aria-pressed', evalEnabled ? 'true' : 'false');
    }

    const actBtn = $('actionBtn');
    const hintBtn = $('hintBtn');
    const sortBtn = $('sortBtn');
    if (!state || !actBtn) return;

    sortBtn.textContent = prefs.sortMode === 'suit' ? t('sortRank') : t('sortSuit');
    const myTurn = isLocalHumanTurn();
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;

    if (state.phase === 'roundEnd' || state.phase === 'misdeal') {
      actBtn.textContent = resultHiddenForReview ? t('viewResult') : t('nextRound');
      actBtn.disabled = false;
      hintBtn.disabled = true;
      return;
    }

    if (curHidden || !myTurn) {
      actBtn.textContent = t('play');
      actBtn.disabled = true;
      hintBtn.disabled = true;
      return;
    }

    if (state.phase === 'discard') {
      actBtn.textContent = t('discardAction') + ' (' + selectedCards.length + '/2)';
      actBtn.disabled = selectedCards.length !== 2;
      hintBtn.disabled = false;
      return;
    }

    if (state.phase === 'playing') {
      actBtn.textContent = t('play');
      actBtn.disabled = selectedCards.length !== 1;
      hintBtn.disabled = false;
      return;
    }

    actBtn.textContent = t('play');
    actBtn.disabled = true;
    hintBtn.disabled = false;
  }

  function renderHand() {
    const handEl = $('playerHand');
    const phaseHint = $('phaseHint');
    if (!handEl) return;

    // ALWAYS sync anti-peek curtain and hide tracker BEFORE any early return!
    updatePassCurtain();
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;
    const trackerPanel = document.querySelector('.panel-tracker');
    if (trackerPanel) trackerPanel.classList.toggle('masked', Boolean(curHidden));

    if (!state || curHidden || playMode === 'spectate') {
      handEl.replaceChildren();
      if (phaseHint) phaseHint.textContent = '';
      return;
    }

    const viewer = activeViewerSeat();
    const rawHand = Array.isArray(state.hands[viewer]) ? state.hands[viewer] : [];
    const sorted = SC.sortHand(rawHand, state.contract, prefs.sortMode);
    const legalPlay = (state.phase === 'playing' && isLocalHumanTurn()) ? SC.legalMoves(state, viewer) : null;

    if (phaseHint) {
      phaseHint.textContent = state.phase === 'discard' ? t('discardPrompt')
        : state.phase === 'playing' && isLocalHumanTurn() ? t('pick1Card') : '';
    }

    const frag = document.createDocumentFragment();
    for (const card of sorted) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'card-btn';
      btn.dataset.card = String(card);
      btn.setAttribute('aria-label', PC.cardLabel(card) + ' (' + SC.cardPoints(card) + ')');
      const isSel = selectedCards.includes(card);
      const isHint = hintedCards.includes(card);
      const isLeg = !legalPlay || legalPlay.includes(card);
      if (isSel) btn.classList.add('selected');
      if (isHint) btn.classList.add('hinted');
      if (legalPlay && !isLeg) {
        btn.classList.add('illegal');
        btn.disabled = false; // Allow click to show helpful toast!
      }
      btn.innerHTML = PC.renderCardSVG(card, { fourColor: prefs.fourColor, selected: isSel, hinted: isHint });
      if (SC.isJack(card) && (!state.contract || state.contract.gameType !== 'null')) {
        btn.insertAdjacentHTML('beforeend', '<span class="jack-badge">J</span>');
      }
      const pts = SC.cardPoints(card);
      if (pts > 0) btn.insertAdjacentHTML('beforeend', '<span class="pts-badge">' + pts + '</span>');
      btn.addEventListener('click', () => onCardClick(card, viewer, legalPlay));
      frag.append(btn);
    }
    handEl.replaceChildren(frag);
  }

  function onCardClick(card, viewer, legalPlay) {
    if (!state || !isLocalHumanTurn()) return;
    if (state.phase === 'discard') {
      const idx = selectedCards.indexOf(card);
      if (idx !== -1) selectedCards.splice(idx, 1);
      else if (selectedCards.length < 2) selectedCards.push(card);
      else { selectedCards.shift(); selectedCards.push(card); }
      renderHand();
      renderActionButtons();
      return;
    }
    if (state.phase === 'playing') {
      if (legalPlay && !legalPlay.includes(card)) {
        showToast(t('mustFollowSuit'));
        return;
      }
      if (selectedCards.length === 1 && selectedCards[0] === card) {
        commitPlay(viewer, card);
        return;
      }
      selectedCards = [card];
      renderHand();
      renderActionButtons();
    }
  }

  function renderScoreboard() {
    const grid = $('scoreboardGrid');
    const note = $('scoreScopeNote');
    if (!grid) return;
    const sb = loadScore(isMultiMode());
    grid.replaceChildren();
    for (let s = 0; s < 3; s++) {
      const cell = document.createElement('div');
      cell.className = 'sb-cell' + (state && state.declarer === s ? ' decl' : '');
      const lbl = document.createElement('span');
      lbl.className = 'sb-label';
      lbl.textContent = seatLabel(s);
      const val = document.createElement('span');
      val.className = 'sb-score';
      val.dir = 'ltr';
      val.textContent = fmtPts(sb.points[s] || 0);
      const sub = document.createElement('span');
      sub.className = 'sb-sub';
      sub.textContent = t('winsShort', { n: sb.wins[s] || 0 });
      cell.append(lbl, val, sub);
      grid.append(cell);
    }
    if (note) note.textContent = (isMultiMode() ? t('scoreMulti') : t('scoreSolo')) + ' · ' + t('roundLabel', { n: sb.rounds || 0 });
  }

  function renderTracker() {
    if (!state) return;
    const pinEl = $('jackPinRow');
    const matEl = $('deckMatrix');
    const sumEl = $('trackerSummary');
    const voidEl = $('voidMatrix');
    const bhEl = $('bidHistoryWrap');
    if (!matEl || !pinEl) return;

    const viewer = activeViewerSeat();
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;
    const vis = SC.visibleState(state, curHidden ? -1 : viewer);
    const rem = SC.remainingAugens(vis, curHidden ? -1 : viewer);
    if (sumEl) sumEl.textContent = t('trackerRemain', { n: rem.remainingPoints });

    const playedSet = new Set();
    for (const tr of vis.playedTricks) for (const pc of tr.cards) playedSet.add(pc.card);
    for (const pc of vis.currentTrick) playedSet.add(pc.card);
    const mineSet = new Set(curHidden ? [] : (vis.hands[viewer] || []));
    const discSet = new Set(curHidden ? [] : (vis.discardedSkat || []));
    const isNull = vis.contract && vis.contract.gameType === 'null';

    // Top-pinned 4 Jacks bar (highlighted in Suit / Grand / Ramsch; dimmed reference in Null)
    pinEl.hidden = Boolean(isNull);
    pinEl.replaceChildren();
    for (const jc of SC.JACK_ORDER) {
      const cell = document.createElement('span');
      const s = PC.suitOf(jc);
      cell.className = 'dm-cell is-jack-top ' + (prefs.fourColor ? ('four-c' + s) : (s === 1 || s === 2 ? 'red' : ''));
      if (playedSet.has(jc)) cell.classList.add('played');
      else if (discSet.has(jc)) cell.classList.add('discard');
      else if (mineSet.has(jc)) cell.classList.add('mine');
      cell.textContent = PC.SUIT_SYMBOLS[s] + 'J';
      pinEl.append(cell);
    }

    // 4x8 Suit Matrix
    matEl.replaceChildren();
    const rankOrder = isNull ? SC.NULL_TRACK_ORDER : SC.NON_TRUMP_TRACK_ORDER.concat([10]);
    const displayOrder = isNull ? SC.NULL_TRACK_ORDER : [6, 7, 8, 11, 12, 9, 0, 10]; // 7,8,9,Q,K,10,A,J
    const suits = [0, 3, 2, 1]; // C, S, H, D
    for (const s of suits) {
      const row = document.createElement('div');
      row.className = 'dm-row';
      const sh = document.createElement('span');
      sh.className = 'dm-suit s' + s + (vis.contract && vis.contract.gameType === 'suit' && vis.contract.trumpSuit === s ? ' is-trump' : '');
      sh.textContent = PC.SUIT_SYMBOLS[s];
      row.append(sh);
      for (const f of (isNull ? rankOrder : displayOrder)) {
        const cid = PC.makeCard(s, f);
        const cell = document.createElement('span');
        cell.className = 'dm-cell ' + (prefs.fourColor ? ('four-c' + s) : (s === 1 || s === 2 ? 'red' : ''));
        if (f === 10 && !isNull) cell.classList.add('is-jack-top');
        if (playedSet.has(cid)) cell.classList.add('played');
        else if (discSet.has(cid)) cell.classList.add('discard');
        else if (mineSet.has(cid)) cell.classList.add('mine');
        cell.textContent = PC.FACE_LABELS[f];
        row.append(cell);
      }
      matEl.append(row);
    }

    // Void matrix
    if (voidEl) {
      voidEl.replaceChildren();
      for (let s = 0; s < 3; s++) {
        const div = document.createElement('div');
        div.className = 'vm-cell';
        const voids = vis.exposedVoids[s] || [];
        const badges = [];
        for (let k = 0; k < 4; k++) if (voids[k]) badges.push(PC.SUIT_SYMBOLS[k]);
        if (voids[4]) badges.push('J');
        const nameSpan = document.createElement('strong');
        nameSpan.textContent = seatLabel(s);
        const valSpan = document.createElement('span');
        valSpan.textContent = badges.length ? (t('voidLabel') + ': ' + badges.join(' ')) : t('noneLabel');
        div.append(nameSpan, valSpan);
        voidEl.append(div);
      }
    }

    // Bidding history
    if (bhEl) {
      bhEl.replaceChildren();
      if (!vis.bidHistory.length) {
        const d = document.createElement('div');
        d.className = 'bh-row';
        d.textContent = '—';
        bhEl.append(d);
      } else {
        for (const b of vis.bidHistory) {
          const d = document.createElement('div');
          d.className = 'bh-row';
          d.textContent = seatLabel(b.seat) + ': ' + (b.action === 'pass' ? t('passCall') : b.action === 'hold' ? t('holdAction', { n: b.value }) : t('bidAction', { n: b.value }));
          bhEl.append(d);
        }
      }
    }
  }

  function renderMoveLog() {
    const log = $('moveLog');
    if (!log || !state) return;
    log.replaceChildren();
    for (const a of state.actionLog) {
      const li = document.createElement('li');
      if (a.type === 'bid') li.textContent = seatLabel(a.seat) + ' · ' + (a.action === 'pass' ? t('passCall') : a.action === 'hold' ? t('holdAction', { n: a.value }) : t('bidAction', { n: a.value }));
      else if (a.type === 'skatChoice') li.textContent = seatLabel(a.seat) + ' · ' + (a.pickUp ? t('skatBadgeLabel') : t('handBadgeLabel'));
      else if (a.type === 'discard') li.textContent = seatLabel(a.seat) + ' · ' + t('discardAction');
      else if (a.type === 'declare') li.textContent = seatLabel(a.seat) + ' · ' + SC.contractShortLabel(a.contract);
      else if (a.type === 'kontra') li.textContent = seatLabel(a.seat) + ' · ' + a.action.toUpperCase();
      else if (a.type === 'ramsch') li.textContent = 'Ramsch!';
      else if (a.type === 'play') li.textContent = seatLabel(a.seat) + ' · ' + PC.cardLabel(a.card);
      log.append(li);
    }
  }

  function renderEval() {
    const body = $('evalBody');
    const pill = $('evalStatusTag');
    const mBar = $('mobileEvalBar');
    if (!body || !pill) return;
    const viewer = activeViewerSeat();
    const allowed = evalAllowedForSeat(viewer);
    const curHidden = $('passCurtain') && !$('passCurtain').hidden;

    if (!evalEnabled || !state || curHidden) {
      pill.textContent = t('evalOff');
      pill.classList.remove('on');
      pill.setAttribute('aria-pressed', 'false');
      body.innerHTML = '<p class="eval-empty">' + t('evalPrompt') + '</p>';
      if (mBar) mBar.hidden = true;
      return;
    }
    if (!allowed) {
      pill.textContent = t('evalOff');
      pill.classList.remove('on');
      pill.setAttribute('aria-pressed', 'false');
      body.innerHTML = '<p class="eval-empty">' + t('evalDisabledMulti') + '</p>';
      if (mBar) mBar.hidden = true;
      return;
    }
    pill.textContent = t('evalOn');
    pill.classList.add('on');
    pill.setAttribute('aria-pressed', 'true');
    const vis = SC.visibleState(state, viewer);
    const ev = AI.evaluatePosition(vis, viewer, prefs.aiLevel);
    body.replaceChildren();
    if (!ev) {
      body.innerHTML = '<p class="eval-empty">—</p>';
      if (mBar) mBar.hidden = true;
      return;
    }

    const sum = document.createElement('div');
    sum.className = 'eval-summary-box';
    let barText = '';
    if (ev.phase === 'bidding') {
      const spTxt = ev.spitzen.kind === 'mit' ? t('spitzenMit', { n: ev.spitzen.count }) : ev.spitzen.kind === 'ohne' ? t('spitzenOhne', { n: ev.spitzen.count }) : '—';
      barText = t('evalMaxBid') + ': ' + ev.maxSafeBid + ' · ' + SC.contractShortLabel(ev.bestContract) + ' (' + spTxt + ')';
      sum.textContent = barText;
      body.append(sum);
      for (const c of ev.topContracts) {
        const r = document.createElement('div');
        r.className = 'eval-row';
        const spS = c.spitzen.kind === 'mit' ? t('spitzenMit', { n: c.spitzen.count }) : c.spitzen.kind === 'ohne' ? t('spitzenOhne', { n: c.spitzen.count }) : 'Null';
        r.innerHTML = '<span>' + c.label + ' <small>(' + spS + ')</small></span><span class="eval-ev">' + c.safeGameVal + ' · ' + Math.round(c.winProb * 100) + '%</span>';
        body.append(r);
      }
    } else if (ev.phase === 'skatChoice') {
      barText = ev.pickUp ? t('evalPickupRec') : t('evalHandRec');
      sum.textContent = barText;
      body.append(sum);
    } else if (ev.phase === 'discard') {
      barText = ev.options.length ? (t('discardAction') + ': ' + ev.options[0].cards.map(PC.cardLabel).join(' ') + ' (+' + ev.options[0].tuckedPts + ')') : '—';
      sum.textContent = barText;
      body.append(sum);
      ev.options.forEach((o, i) => {
        const r = document.createElement('div');
        r.className = 'eval-row' + (i === 0 ? ' best' : '');
        r.innerHTML = '<span>' + o.cards.map(PC.cardLabel).join(' + ') + '</span><span class="eval-ev">+' + o.tuckedPts + ' Augen</span>';
        body.append(r);
      });
    } else if (ev.phase === 'declare') {
      barText = t('evalRecContract') + ': ' + SC.contractShortLabel(ev.recommended) + ' (' + ev.preview.value + ')';
      sum.textContent = barText;
      body.append(sum);
      ev.options.forEach((o, i) => {
        const r = document.createElement('div');
        r.className = 'eval-row' + (i === 0 ? ' best' : '');
        r.innerHTML = '<span>' + SC.contractShortLabel(o.contract) + '</span><span class="eval-ev">' + o.preview.value + ' · ' + Math.round(o.winProb * 100) + '%</span>';
        body.append(r);
      });
    } else if (ev.phase === 'playing') {
      barText = ev.moves.length ? ('◎ ' + PC.cardLabel(ev.moves[0].card) + ' (' + ev.moves[0].score + ')') : '—';
      sum.textContent = barText;
      body.append(sum);
      ev.moves.forEach((m, i) => {
        const r = document.createElement('div');
        r.className = 'eval-row' + (i === 0 ? ' best' : '');
        r.innerHTML = '<span>' + PC.cardLabel(m.card) + ' <span class="eval-tag">' + m.tag + '</span></span><span class="eval-ev">' + m.score + '</span>';
        body.append(r);
      });
    }
    if (mBar) {
      mBar.textContent = barText;
      mBar.hidden = !barText;
    }
  }

  function renderResultOverlay() {
    const ov = $('roundResult');
    if (!ov || !state) return;
    const show = (state.phase === 'roundEnd' || state.phase === 'misdeal') && !resultHiddenForReview;
    ov.hidden = !show;
    if (!show || !state.result) return;
    const r = state.result;
    if (r.gameType === 'misdeal') {
      $('resultHeadline').textContent = t('misdealTitle');
      $('resultSub').textContent = '';
      $('resultBreakdown').textContent = '—';
    } else if (r.gameType === 'ramsch') {
      $('resultHeadline').textContent = t('ramschTitle');
      $('resultSub').textContent = (r.durchmarsch ? 'Durchmarsch! ' : '') + (r.jungfrau ? 'Jungfrau ×2! ' : '');
      $('resultBreakdown').textContent = r.augensBySeat.map((p, s) => seatLabel(s) + ' ' + p).join(' · ');
    } else {
      $('resultHeadline').textContent = r.won ? t('roundWon', { name: seatLabel(r.declarer) }) : t('roundLost', { name: seatLabel(r.declarer) });
      $('resultSub').textContent = SC.contractShortLabel(state.contract) + ' · ' + t('bidShort', { n: r.bidValue }) + (r.overbid ? ' · ' + t('overbidTag') : '');
      const spTxt = r.spitzen.kind === 'mit' ? t('spitzenMit', { n: r.spitzen.count }) : r.spitzen.kind === 'ohne' ? t('spitzenOhne', { n: r.spitzen.count }) : 'Null';
      $('resultBreakdown').textContent = t('declarerLabel') + ' ' + r.declarerPoints + ' / ' + t('defendersLabel') + ' ' + r.defendersPoints +
        ' · ' + spTxt + ' · ' + t('baseLabel') + ' ' + r.base + ' × ' + r.mult + ' = ' + r.gameValue;
    }

    const rc = $('resultCrypto');
    if (rc) {
      rc.hidden = !state.cryptoProofOk;
      rc.textContent = state.cryptoVerifiedText || t('cryptoVerified');
    }

    const rs = $('resultScores');
    rs.replaceChildren();
    for (let s = 0; s < 3; s++) {
      const box = document.createElement('div');
      box.className = 'rs-box';
      box.innerHTML = '<span>' + seatLabel(s) + '</span><strong>' + fmtPts(r.seatDeltas[s] || 0) + '</strong><span>' + (r.augensBySeat[s] || 0) + ' Augen</span>';
      rs.append(box);
    }
    const sd = $('showdownDetails');
    sd.replaceChildren();
    const skatCards = state.isHand ? state.skat : state.discardedSkat;
    const skRow = document.createElement('div');
    skRow.className = 'sh-row';
    skRow.textContent = t('skatBadgeLabel') + ': ' + (skatCards.length ? skatCards.map(PC.cardLabel).join(' ') + ' (' + SC.sumPoints(skatCards) + ')' : '—');
    sd.append(skRow);
  }

  function renderAll() {
    renderHeader();
    renderProgressBar();
    renderSeats();
    renderTrickArena();
    renderActionPanels();
    renderHand();
    renderActionButtons();
    renderScoreboard();
    renderTracker();
    renderMoveLog();
    renderEval();
    renderResultOverlay();
  }

  // ---- Share, Puzzles, Mode Dialog & Record IO ----
  function currentShareUrl() {
    const u = new URL(location.href);
    u.searchParams.delete('room');
    u.hash = '';
    if (playMode === 'p2p' && p2pRoomCode) {
      u.searchParams.set('room', p2pRoomCode);
    } else if (activePuzzle) {
      u.hash = 'puzzle=' + encodeURIComponent(activePuzzle.id);
    } else {
      u.hash = 'rules=' + encodeURIComponent(prefs.rules.preset);
    }
    return u.toString();
  }

  function openShareDialog() {
    const url = currentShareUrl();
    $('shareUrlInput').value = url;
    $('shareDesc').textContent = t('shareDefaultDesc');
    const qrBox = $('shareQrBox');
    qrBox.replaceChildren();
    if (typeof window.QrEncode === 'function') {
      try {
        qrBox.innerHTML = window.QrEncode(url, 'M').toSvg({ pixelSize: 180, margin: 2 });
      } catch { qrBox.textContent = url; }
    }
    if ($('shareNativeBtn')) $('shareNativeBtn').hidden = !(navigator && typeof navigator.share === 'function');
    $('shareDialog').showModal();
  }

  function openModeDialog() {
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.mode === (playMode === 'local' ? 'local' : playMode === 'p2p' || playMode === 'spectate' ? 'p2p' : 'solo')));
    document.querySelectorAll('#presetSegRow .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.preset === prefs.rules.preset));
    $('rAllowRamsch').checked = Boolean(prefs.rules.allowRamsch);
    $('rSeegerScoring').checked = Boolean(prefs.rules.seegerScoring);
    $('rAllowKontra').checked = Boolean(prefs.rules.allowKontraRe);
    $('assistPolicySelect').value = prefs.assistPolicy;
    $('p2pLobbyBox').hidden = !(playMode === 'p2p' || playMode === 'spectate');
    renderSeatConfig();
    updateP2PLobbyUI();
    $('modeDialog').showModal();
  }

  function renderSeatConfig() {
    const box = $('seatConfigBox');
    if (!box) return;
    box.replaceChildren();
    for (let s = 0; s < 3; s++) {
      const row = document.createElement('div');
      row.className = 'seat-cfg-row';
      const lbl = document.createElement('span');
      lbl.textContent = playMode === 'local' ? rawSeatLabel(s) : seatLabel(s);
      const selKind = document.createElement('select');
      selKind.className = 'ctrl-select';
      selKind.dataset.seatKind = String(s);
      selKind.innerHTML = '<option value="human">' + t('roleHuman') + '</option><option value="ai">' + t('roleAI') + '</option>';
      selKind.value = seatKinds[s];
      selKind.onchange = () => { seatKinds[s] = selKind.value; };
      const selLvl = document.createElement('select');
      selLvl.className = 'ctrl-select';
      selLvl.dataset.seatLvl = String(s);
      for (let lv = 1; lv <= 6; lv++) {
        const o = document.createElement('option');
        o.value = String(lv);
        o.textContent = t('aiLevel', { n: lv });
        selLvl.append(o);
      }
      selLvl.value = String(seatLevels[s]);
      selLvl.onchange = () => { seatLevels[s] = Number(selLvl.value); };
      const right = document.createElement('span');
      right.style.display = 'inline-flex';
      right.style.gap = '4px';
      right.append(selKind, selLvl);
      row.append(lbl, right);
      box.append(row);
    }
  }

  function openIoDialog() {
    $('ioTextarea').value = state ? SC.serializeRecord(state) : '';
    $('ioStatus').textContent = '';
    $('ioDialog').showModal();
  }

  function openPuzzleDialog() {
    const list = $('puzzleList');
    list.replaceChildren();
    for (const p of SC.PUZZLES) {
      const item = document.createElement('div');
      item.className = 'puzzle-item';
      const left = document.createElement('div');
      left.innerHTML = '<strong>' + p.title + '</strong><small>' + p.goal + '</small>';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'act-btn primary';
      btn.textContent = t('solveBtn');
      btn.onclick = () => startPuzzle(p);
      item.append(left, btn);
      list.append(item);
    }
    $('puzzleDialog').showModal();
  }

  function safeCopy(text) {
    try {
      copyWithFallback(text).then(() => showToast(t('copied'))).catch(() => showToast(t('copyFailed')));
      return;
    } catch { /* fallback below */ }
    showToast(t('copyFailed'));
  }

  // ---- Wire Events ----
  function wireEvents() {
    $('language').onchange = e => {
      prefs.lang = e.target.value;
      savePrefs();
      const target = prefs.lang || detectLanguage(navigator.languages, navigator.language);
      applyLanguage(target);
    };
    $('levelSelect').onchange = e => {
      prefs.aiLevel = Number(e.target.value) || 4;
      seatLevels = [prefs.aiLevel, prefs.aiLevel, prefs.aiLevel];
      savePrefs();
      renderEval();
      showToast(t('aiLevel', { n: prefs.aiLevel }));
    };
    $('shareBtn').onclick = openShareDialog;
    $('resultShareBtn').onclick = openShareDialog;
    $('help').onclick = () => $('helpDialog').showModal();

    document.querySelectorAll('[data-close]').forEach(btn => {
      btn.onclick = () => { const dlg = $(btn.dataset.close); if (dlg && dlg.open) dlg.close(); };
    });

    $('helpFeltSelect').onchange = e => { prefs.felt = e.target.value; savePrefs(); applyFeltAndColors(); };
    if ($('helpAiSpeedSelect')) {
      $('helpAiSpeedSelect').onchange = e => { prefs.aiSpeed = e.target.value; savePrefs(); };
    }
    const feltArea = document.querySelector('.table-felt');
    if (feltArea) {
      feltArea.addEventListener('click', e => {
        if (e.target.closest('button, a, select, input, .player-hand, .round-result')) return;
        flushPendingPacing();
      });
    }
    $('helpFourColor').onchange = e => { prefs.fourColor = e.target.checked; savePrefs(); applyFeltAndColors(); renderAll(); };
    document.querySelectorAll('#helpShellSwatches .shell-swatch').forEach(btn => {
      btn.onclick = () => { prefs.shellTheme = btn.dataset.swatch || 'warm'; savePrefs(); applyShellTheme(); };
    });
    if ($('helpShellColor')) {
      $('helpShellColor').oninput = e => { prefs.shellCustomColor = e.target.value; prefs.shellTheme = 'custom'; savePrefs(); applyShellTheme(); };
    }

    // Bidding buttons
    $('bidPassBtn').onclick = () => commitBid(SC.currentTurnSeat(state), 'pass', 0);
    $('bidHoldBtn').onclick = () => commitBid(SC.currentTurnSeat(state), 'hold', state.bidding.currentBid);
    $('bidStepBtn').onclick = () => {
      const legal = SC.legalBidActions(state);
      if (legal.minBid != null) commitBid(SC.currentTurnSeat(state), 'bid', legal.minBid);
    };
    $('bidCustomBtn').onclick = () => {
      const v = Number($('bidValueSelect').value);
      if (v >= 18) commitBid(SC.currentTurnSeat(state), 'bid', v);
    };

    // Skat choice
    $('skatPickUpBtn').onclick = () => commitSkatChoice(SC.currentTurnSeat(state), true);
    $('skatHandBtn').onclick = () => commitSkatChoice(SC.currentTurnSeat(state), false);

    // Declare
    document.querySelectorAll('#declarePanel .type-btn').forEach(btn => {
      btn.onclick = () => {
        declareDraft.gameType = btn.dataset.ctype;
        if (btn.dataset.tsuit != null) declareDraft.trumpSuit = Number(btn.dataset.tsuit);
        renderActionPanels();
      };
    });
    $('decSchneider').onchange = e => {
      declareDraft.announcedSchneider = e.target.checked;
      if (!e.target.checked && declareDraft.gameType !== 'null') {
        declareDraft.announcedSchwarz = false;
        declareDraft.isOuvert = false;
      }
      renderActionPanels();
    };
    $('decSchwarz').onchange = e => {
      declareDraft.announcedSchwarz = e.target.checked;
      if (e.target.checked && declareDraft.gameType !== 'null') {
        declareDraft.announcedSchneider = true;
      } else if (!e.target.checked && declareDraft.gameType !== 'null') {
        declareDraft.isOuvert = false;
      }
      renderActionPanels();
    };
    $('decOuvert').onchange = e => {
      declareDraft.isOuvert = e.target.checked;
      if (e.target.checked && declareDraft.gameType !== 'null') {
        declareDraft.announcedSchneider = true;
        declareDraft.announcedSchwarz = true;
      }
      renderActionPanels();
    };
    $('declareConfirmBtn').onclick = () => commitDeclare(SC.currentTurnSeat(state), declareDraft);

    // Kontra / Re
    $('kontraSkipBtn').onclick = () => commitKontra(SC.currentTurnSeat(state), 'pass');
    $('kontraDoubleBtn').onclick = () => commitKontra(SC.currentTurnSeat(state), state.kontraLevel === 1 ? 're' : 'kontra');

    // Hand actions
    $('actionBtn').onclick = () => {
      if (!state) return;
      if (state.phase === 'roundEnd' || state.phase === 'misdeal') {
        if (resultHiddenForReview) { resultHiddenForReview = false; renderResultOverlay(); renderActionButtons(); }
        else { dealer = (dealer + 1) % 3; roundNumber += 1; if (playMode === 'p2p' && p2pIsHost) startP2PRound(); else startNewRound(); }
        return;
      }
      if (state.phase === 'discard') { commitDiscard(activeViewerSeat(), selectedCards.slice()); return; }
      if (state.phase === 'playing' && selectedCards.length === 1) commitPlay(activeViewerSeat(), selectedCards[0]);
    };
    $('hintBtn').onclick = () => {
      if (!state) return;
      const viewer = activeViewerSeat();
      if (!evalAllowedForSeat(viewer)) { showToast(t('evalDisabledMulti')); return; }
      const vis = SC.visibleState(state, viewer);
      if (state.phase === 'discard') {
        hintedCards = AI.chooseDiscard(vis, viewer, 6, 333);
        selectedCards = hintedCards.slice();
      } else if (state.phase === 'playing') {
        const c = AI.choosePlay(vis, viewer, 6, 444);
        hintedCards = c >= 0 ? [c] : [];
        selectedCards = hintedCards.slice();
      } else if (state.phase === 'bidding') {
        const d = AI.chooseBid(vis, viewer, 6, 555);
        const bidLabel = d.action === 'pass'
          ? t('passCall')
          : d.action === 'hold'
            ? t('holdAction', { n: d.value })
            : t('bidAction', { n: d.value });
        showToast(t('evalRecContract') + ': ' + bidLabel);
        return;
      } else if (state.phase === 'skatChoice') {
        const d = AI.chooseSkatChoice(vis, viewer, 6);
        showToast(d.pickUp ? t('evalPickupRec') : t('evalHandRec'));
        return;
      } else if (state.phase === 'declare') {
        const c = AI.chooseDeclaration(vis, viewer, 6);
        showToast(t('evalRecContract') + ': ' + SC.contractShortLabel(c));
        return;
      } else if (state.phase === 'kontra') {
        const a = AI.chooseKontraAction(vis, viewer, 6);
        showToast(a === 'pass' ? t('skipBtn') : (state.kontraLevel === 1 ? t('reBtn') : t('kontraBtn')));
        return;
      }
      renderHand();
      renderActionButtons();
      showToast(t('hintApplied'));
    };
    $('sortBtn').onclick = () => {
      prefs.sortMode = prefs.sortMode === 'suit' ? 'rank' : 'suit';
      savePrefs();
      renderHand();
      renderActionButtons();
    };

    // Result actions
    $('resultNextBtn').onclick = () => {
      dealer = (dealer + 1) % 3; roundNumber += 1;
      if (playMode === 'puzzle') { playMode = 'solo'; seatKinds = ['human', 'ai', 'ai']; }
      if (playMode === 'p2p' && p2pIsHost) startP2PRound();
      else startNewRound();
    };
    $('resultReplayBtn').onclick = () => { resultHiddenForReview = true; renderResultOverlay(); renderActionButtons(); };
    if ($('resultCloseBtn')) $('resultCloseBtn').onclick = () => { resultHiddenForReview = true; renderResultOverlay(); renderActionButtons(); };

    // Toolbar & Mobile quick strip
    $('undoBtn').onclick = requestUndo;
    $('mqUndoBtn').onclick = requestUndo;
    $('redoBtn').onclick = performRedo;
    const toggleEval = () => {
      evalEnabled = !evalEnabled;
      renderEval();
      renderActionButtons();
      renderActionPanels();
      if (evalEnabled && !evalAllowedForSeat(activeViewerSeat())) showToast(t('evalDisabledMulti'));
      if (evalEnabled) switchTab('eval');
    };
    $('evalToggleBtn').onclick = toggleEval;
    $('mqEvalBtn').onclick = toggleEval;
    if ($('evalStatusTag')) $('evalStatusTag').onclick = toggleEval;
    const startFresh = () => {
      const inProgress = Boolean(state && state.phase !== 'roundEnd' && state.phase !== 'misdeal' && state.actionLog.length > 0);
      if (inProgress && !newRoundArmTimer) {
        [$('newRoundBtn'), $('mqNewBtn')].forEach(el => { if (el) el.classList.add('confirm-armed'); });
        showToast(t('confirmNewRound'));
        newRoundArmTimer = setTimeout(() => {
          newRoundArmTimer = null;
          [$('newRoundBtn'), $('mqNewBtn')].forEach(el => { if (el) el.classList.remove('confirm-armed'); });
        }, 3500);
        return;
      }
      disarmConfirmations();
      dealer = (dealer + 1) % 3; roundNumber += 1;
      if (playMode === 'p2p' && p2pIsHost) startP2PRound();
      else { if (playMode === 'puzzle') playMode = 'solo'; startNewRound(); }
    };
    $('newRoundBtn').onclick = startFresh;
    $('mqNewBtn').onclick = startFresh;
    $('modeBtn').onclick = openModeDialog;
    $('mqModeBtn').onclick = openModeDialog;

    // Score reset (2-tap confirm when scores exist)
    $('resetScoreBtn').onclick = () => {
      const sb = loadScore(isMultiMode());
      const hasData = sb.rounds > 0 || sb.points.some(p => p !== 0);
      if (hasData && !resetScoreArmTimer) {
        $('resetScoreBtn').classList.add('confirm-armed');
        showToast(t('confirmResetScores'));
        resetScoreArmTimer = setTimeout(() => {
          resetScoreArmTimer = null;
          if ($('resetScoreBtn')) $('resetScoreBtn').classList.remove('confirm-armed');
        }, 3500);
        return;
      }
      disarmConfirmations();
      saveScore(isMultiMode(), { schemaVersion: SCHEMA_VERSION, points: [0, 0, 0], wins: [0, 0, 0], rounds: 0 });
      renderScoreboard();
      showToast(t('scoresReset'));
    };

    // Pass & Play curtain
    $('curtainRevealBtn').onclick = () => {
      curtainRevealedForSeat = pendingPassSeat;
      updatePassCurtain();
      renderAll();
    };

    // Undo consent modal
    $('undoAcceptBtn').onclick = () => {
      $('undoReqDialog').close();
      if (playMode === 'p2p' && transport && !p2pIsHost) {
        transport.sendTo(transport.hostPeerId, { type: 'undo_response', accepted: true, fromSeat: p2pMySeat });
      } else {
        performUndo();
      }
      pendingUndoFromPeer = null;
    };
    $('undoDeclineBtn').onclick = () => {
      $('undoReqDialog').close();
      if (playMode === 'p2p' && transport) {
        if (!p2pIsHost) {
          transport.sendTo(transport.hostPeerId, { type: 'undo_response', accepted: false, fromSeat: p2pMySeat });
        } else if (pendingUndoFromPeer) {
          transport.sendTo(pendingUndoFromPeer, { type: 'undo_response', accepted: false });
        }
      }
      pendingUndoFromPeer = null;
      showToast(t('undoDeclined'));
    };

    // Side tabs & mobile tabs
    document.querySelectorAll('.side-tab-btn').forEach(b => {
      b.onclick = () => {
        $('paneSide').dataset.sideTab = b.dataset.sideTarget;
        document.querySelectorAll('.side-tab-btn').forEach(x => {
          const on = x === b;
          x.classList.toggle('active', on);
          x.setAttribute('aria-selected', on ? 'true' : 'false');
        });
      };
    });
    document.querySelectorAll('.tab-btn').forEach(b => {
      b.onclick = () => switchTab(b.dataset.tabTarget);
    });

    // Mode dialog controls
    document.querySelectorAll('#modeSegRow .seg-btn').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#modeSegRow .seg-btn').forEach(x => x.classList.toggle('active', x === b));
        const m = b.dataset.mode;
        $('p2pLobbyBox').hidden = m !== 'p2p';
        // Auto-populate 2 human seats when switching from Solo to Pass & Play!
        if (m === 'local' && humanSeats().length < 2) {
          seatKinds = ['human', 'human', 'ai'];
          renderSeatConfig();
        } else if (m === 'solo') {
          seatKinds = ['human', 'ai', 'ai'];
          renderSeatConfig();
        }
      };
    });
    document.querySelectorAll('#presetSegRow .seg-btn').forEach(b => {
      b.onclick = () => {
        document.querySelectorAll('#presetSegRow .seg-btn').forEach(x => x.classList.toggle('active', x === b));
        const r = SC.rulesFromPreset(b.dataset.preset);
        $('rAllowRamsch').checked = r.allowRamsch;
        $('rSeegerScoring').checked = r.seegerScoring;
        $('rAllowKontra').checked = r.allowKontraRe;
      };
    });
    $('applyModeBtn').onclick = () => {
      const activeModeBtn = document.querySelector('#modeSegRow .seg-btn.active');
      const nextMode = activeModeBtn ? activeModeBtn.dataset.mode : 'solo';
      const activePresetBtn = document.querySelector('#presetSegRow .seg-btn.active');
      prefs.rules = SC.normalizeRules({
        preset: activePresetBtn ? activePresetBtn.dataset.preset : 'official',
        allowRamsch: $('rAllowRamsch').checked,
        seegerScoring: $('rSeegerScoring').checked,
        allowKontraRe: $('rAllowKontra').checked
      });
      prefs.assistPolicy = $('assistPolicySelect').value;
      savePrefs();
      if (nextMode === 'local' && humanSeats().length < 2) seatKinds = ['human', 'human', 'ai'];
      playMode = nextMode === 'p2p' ? 'p2p' : nextMode;
      $('modeDialog').close();
      if (playMode !== 'p2p') {
        cleanup({ closeTransport: true });
        if (nextMode === 'solo') seatKinds = ['human', 'ai', 'ai'];
        updateP2PLobbyUI();
        startNewRound();
      } else if (p2pIsHost && transport && !p2pSession) {
        startP2PRound();
        updateP2PLobbyUI();
      } else {
        renderAll();
      }
    };

    // P2P room actions
    $('createRoomBtn').onclick = () => setupTransport({ isHost: true, role: 'player' });
    if ($('p2pStartNowBtn')) {
      $('p2pStartNowBtn').onclick = () => {
        if (p2pIsHost && transport) {
          if ($('modeDialog')?.open) $('modeDialog').close();
          startP2PRound();
          updateP2PLobbyUI();
        }
      };
    }
    $('joinRoomBtn').onclick = () => {
      const code = P2P ? P2P.normalizeRoomCode($('joinRoomInput').value) : '';
      if (code.length !== 4) { showToast(t('roomCodeInvalid')); return; }
      setupTransport({ isHost: false, roomCode: code, role: 'player' });
    };
    $('spectateBtn').onclick = () => {
      const code = P2P ? P2P.normalizeRoomCode($('joinRoomInput').value) : '';
      if (code.length !== 4) { showToast(t('roomCodeInvalid')); return; }
      setupTransport({ isHost: false, roomCode: code, role: 'spectator' });
    };
    $('leaveToAiBtn').onclick = () => {
      if (transport) transport.leaveVoluntarily();
      cleanup({ closeTransport: true });
      playMode = 'solo';
      seatKinds = ['human', 'ai', 'ai'];
      updateP2PLobbyUI();
      startNewRound();
    };
    $('disconnectBtn').onclick = () => {
      cleanup({ closeTransport: true });
      playMode = 'solo';
      seatKinds = ['human', 'ai', 'ai'];
      updateP2PLobbyUI();
      renderAll();
    };

    // Record IO & Puzzles
    $('ioBtn').onclick = openIoDialog;
    $('ioCopyBtn').onclick = () => safeCopy($('ioTextarea').value);
    $('ioDownloadBtn').onclick = () => {
      try {
        const blob = new Blob([$('ioTextarea').value], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.setAttribute('href', url);
        a.download = 'skat-record.txt';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch { /* ignore */ }
    };
    $('ioImportBtn').onclick = () => {
      try {
        const restored = SC.parseRecord($('ioTextarea').value);
        cleanup({ closeTransport: true });
        playMode = 'solo';
        activePuzzle = null;
        undoStack = [];
        redoStack = [];
        lastRoundCounted = restored.phase === 'roundEnd' || restored.phase === 'misdeal';
        state = restored;
        prefs.rules = SC.normalizeRules(restored.rules);
        selectedCards = [];
        hintedCards = [];
        resultHiddenForReview = false;
        $('ioStatus').textContent = t('recordLoaded');
        renderAll();
        showToast(t('recordLoaded'));
      } catch (err) {
        $('ioStatus').textContent = t('recordInvalid') + ' (' + err.message + ')';
      }
    };
    $('puzzleBtn').onclick = openPuzzleDialog;
    $('puzzleHintBtn').onclick = () => { if (activePuzzle) showToast(activePuzzle.hint); };

    // Share dialog actions
    $('shareCopyLinkBtn').onclick = () => safeCopy($('shareUrlInput').value);
    $('shareCopyRecordBtn').onclick = () => safeCopy(state ? SC.serializeRecord(state) : '');
    $('shareNativeBtn').onclick = () => {
      try {
        if (navigator && typeof navigator.share === 'function') {
          navigator.share({ title: t('appTitle'), url: $('shareUrlInput').value }).catch(() => {});
        }
      } catch { /* ignore */ }
    };

    // Fatal recovery
    $('fatalResetBtn').onclick = () => {
      storeRemove(STORAGE_KEY);
      storeRemove(SCORE_SOLO_KEY);
      storeRemove(SCORE_MULTI_KEY);
      location.replace(location.href);
    };
    $('fatalReloadBtn').onclick = () => location.replace(location.href);

    // Global keyboard shortcuts
    document.addEventListener('keydown', e => {
      if (e.target && /^(?:INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.key === 'Escape') {
        document.querySelectorAll('dialog[open]').forEach(d => d.close());
        return;
      }
      if (document.querySelector('dialog[open]')) return;
      if (e.key === '?') {
        const d = $('helpDialog');
        if (d && !d.open) d.showModal();
      }
    });
  }

  // Global error escape hatch
  window.addEventListener('error', ev => {
    const ov = $('fatalOverlay');
    if (ov && ev && ev.message) {
      $('fatalMsg').textContent = ev.message;
      ov.hidden = false;
    }
  });
  window.addEventListener('unhandledrejection', ev => {
    const ov = $('fatalOverlay');
    if (ov && ev && ev.reason) {
      $('fatalMsg').textContent = String(ev.reason.message || ev.reason);
      ov.hidden = false;
    }
  });

  // ---- Init ----
  function init() {
    applyFeltAndColors();
    initPaneResizer();
    seatLevels = [prefs.aiLevel, prefs.aiLevel, prefs.aiLevel];
    const params = new URLSearchParams(location.search);
    const urlLang = params.get('lang');
    const chosen = (urlLang && messages[urlLang]) ? urlLang : (prefs.lang && messages[prefs.lang] ? prefs.lang : detectLanguage(navigator.languages, navigator.language));
    wireEvents();
    applyLanguage(chosen);

    const hashParams = new URLSearchParams(location.hash.replace(/^#/, ''));
    const puzzleId = hashParams.get('puzzle');
    const rulePreset = hashParams.get('rules');
    if (rulePreset && ['official', 'ramsch', 'tournament'].includes(rulePreset)) {
      prefs.rules = SC.rulesFromPreset(rulePreset);
    }
    if (puzzleId) {
      const pz = SC.PUZZLES.find(p => p.id === puzzleId);
      if (pz) { startPuzzle(pz); return; }
    }
    const roomParam = params.get('room');
    if (roomParam && P2P) {
      $('joinRoomInput').value = P2P.normalizeRoomCode(roomParam);
      setupTransport({ isHost: false, roomCode: roomParam, role: 'player' });
      return;
    }
    startNewRound({ dealer: 2 });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();

async function copyWithFallback(text) {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    // Clipboard access can be unavailable even on a secure origin.
  }
  const active = document.activeElement;
  const field = document.createElement('textarea');
  field.readOnly = true;
  field.value = text;
  field.style.cssText = 'position:fixed;inset:0 auto auto 0;opacity:0;font-size:16px';
  (active?.closest('dialog[open]') || document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    if (!document.execCommand('copy')) throw new Error('Copy unavailable');
  } finally {
    field.remove();
    active?.focus({ preventScroll: true });
  }
}
