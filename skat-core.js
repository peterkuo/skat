/*
 * Skat Classic — Official ISPA 32-Card German Skat Rules Engine.
 * Supports:
 *   - 32-card deck mapped onto standard PokerCards IDs 0..51 (7, 8, 9, 10, J, Q, K, A x 4 suits)
 *   - Exact Augen card points (A=11, 10=10, K=4, Q=3, J=2, 9/8/7=0; sum = 120)
 *   - Suit games (D=9, H=10, S=11, C=12), Grand (24), Null (23/35/46/59), Ramsch (variant)
 *   - Official ISPA two-stage Reizen bidding (Mittelhand->Vorhand, Hinterhand->Winner)
 *   - Skat pick-up + 2-card discard OR Hand (+1 mult), Schneider/Schwarz/Ouvert declarations
 *   - Exact Spitzen (Mit/Ohne Matadors) & Überreizt (overbid) penalty calculation
 *   - Variant rules: Ramsch on all-pass, Seeger tournament bonus (+50/-50/+40), Kontra/Re (x2/x4)
 *   - Strict visibleState() information-set isolation (zero card leakage)
 *   - Manual cloneState() (no JSON round-trip), SKAT-RECORD v1 IO, 10 classic puzzles
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = root.PokerCards || (typeof require === 'function' ? require('./poker-cards.js') : null);
  if (!PC) throw new Error('PokerCards module is required before SkatCore');

  const TRUMP_SUIT = 4; // Effective suit bucket for Jacks in Grand / Ramsch
  const SKAT_FACES = [0, 6, 7, 8, 9, 10, 11, 12]; // A, 7, 8, 9, 10, J, Q, K
  const AUGEN_BY_FACE = [11, 0, 0, 0, 0, 0, 0, 0, 0, 10, 2, 3, 4]; // index 0..12
  const SUIT_BASE_VALUE = [12, 9, 10, 11]; // 0=C(12), 1=D(9), 2=H(10), 3=S(11)
  const GRAND_BASE = 24;
  const NULL_VALUES = { normal: 23, hand: 35, ouvert: 46, ouvertHand: 59 };
  const JACK_ORDER = [
    PC.makeCard(0, 10), // ♣J (Kreuz Bube)
    PC.makeCard(3, 10), // ♠J (Pik Bube)
    PC.makeCard(2, 10), // ♥J (Herz Bube)
    PC.makeCard(1, 10)  // ♦J (Karo Bube)
  ];
  const SUIT_TRICK_ORDER = [0, 9, 12, 11, 8, 7, 6]; // A > 10 > K > Q > 9 > 8 > 7
  const NULL_ORDER = [0, 12, 11, 10, 9, 8, 7, 6];   // A > K > Q > J > 10 > 9 > 8 > 7
  const NON_TRUMP_TRACK_ORDER = [6, 7, 8, 11, 12, 9, 0]; // 7..9, Q, K, 10, A
  const NULL_TRACK_ORDER = [6, 7, 8, 9, 10, 11, 12, 0];  // 7..A

  // Official ISPA bidding ladder (sorted unique values up to 264)
  const BID_VALUES = (() => {
    const set = new Set([23, 35, 46, 59]);
    for (const base of [9, 10, 11, 12]) {
      for (let m = 2; m <= 18; m++) set.add(base * m);
    }
    for (let m = 2; m <= 11; m++) set.add(24 * m);
    return Array.from(set).sort((a, b) => a - b);
  })();

  const DEFAULT_RULES = {
    preset: 'official', // 'official' | 'ramsch' | 'tournament'
    allowRamsch: false,
    seegerScoring: false,
    allowKontraRe: false
  };

  function normZero(n) {
    return n === 0 ? 0 : n;
  }

  function normalizeRules(input) {
    const r = input && typeof input === 'object' ? input : {};
    const preset = ['official', 'ramsch', 'tournament'].includes(r.preset) ? r.preset : 'official';
    return {
      preset,
      allowRamsch: Boolean(r.allowRamsch),
      seegerScoring: Boolean(r.seegerScoring),
      allowKontraRe: Boolean(r.allowKontraRe)
    };
  }

  function rulesFromPreset(preset) {
    if (preset === 'ramsch') {
      return { preset: 'ramsch', allowRamsch: true, seegerScoring: false, allowKontraRe: false };
    }
    if (preset === 'tournament') {
      return { preset: 'tournament', allowRamsch: false, seegerScoring: true, allowKontraRe: true };
    }
    return { preset: 'official', allowRamsch: false, seegerScoring: false, allowKontraRe: false };
  }

  function buildDeck() {
    const deck = [];
    for (let s = 0; s < 4; s++) {
      for (const f of SKAT_FACES) deck.push(PC.makeCard(s, f));
    }
    return deck;
  }

  function cardPoints(id) {
    if (id < 0 || id > 51) return 0;
    return AUGEN_BY_FACE[PC.faceOf(id)] || 0;
  }

  function sumPoints(cards) {
    let total = 0;
    if (!Array.isArray(cards)) return 0;
    for (let i = 0; i < cards.length; i++) total += cardPoints(cards[i]);
    return total;
  }

  function isJack(id) {
    return id >= 0 && id <= 51 && PC.faceOf(id) === 10;
  }

  function isNullGame(contract) {
    return Boolean(contract && contract.gameType === 'null');
  }

  function isTrumpCard(id, contract) {
    if (!contract || contract.gameType === 'null') return false;
    if (isJack(id)) return true;
    if (contract.gameType === 'suit') return PC.suitOf(id) === contract.trumpSuit;
    return false; // grand / ramsch: only the 4 Jacks are trump
  }

  function effectiveSuit(id, contract) {
    if (!contract || contract.gameType === 'null') return PC.suitOf(id);
    if (isJack(id)) {
      return contract.gameType === 'suit' ? contract.trumpSuit : TRUMP_SUIT;
    }
    return PC.suitOf(id);
  }

  function trumpRank(id, contract) {
    if (!isTrumpCard(id, contract)) return 0;
    const jIdx = JACK_ORDER.indexOf(id);
    if (jIdx !== -1) return 14 - jIdx; // ♣J=14, ♠J=13, ♥J=12, ♦J=11
    if (contract.gameType === 'suit') {
      const f = PC.faceOf(id);
      const pos = SUIT_TRICK_ORDER.indexOf(f);
      return pos === -1 ? 0 : (7 - pos); // A=7, 10=6, K=5, Q=4, 9=3, 8=2, 7=1
    }
    return 0;
  }

  function suitTrickRank(id, contract) {
    const f = PC.faceOf(id);
    if (contract && contract.gameType === 'null') {
      const pos = NULL_ORDER.indexOf(f);
      return pos === -1 ? 0 : (8 - pos); // A=8, K=7, Q=6, J=5, 10=4, 9=3, 8=2, 7=1
    }
    const pos = SUIT_TRICK_ORDER.indexOf(f);
    return pos === -1 ? 0 : (7 - pos); // A=7, 10=6, K=5, Q=4, 9=3, 8=2, 7=1
  }

  function trickPower(id, contract, leadEffSuit) {
    if (contract && contract.gameType === 'null') {
      return effectiveSuit(id, contract) === leadEffSuit ? (100 + suitTrickRank(id, contract)) : 0;
    }
    if (isTrumpCard(id, contract)) {
      return 200 + trumpRank(id, contract);
    }
    if (effectiveSuit(id, contract) === leadEffSuit) {
      return 100 + suitTrickRank(id, contract);
    }
    return 0;
  }

  function trickWinner(trick, contract) {
    if (!trick || !trick.length) return -1;
    const leadEff = effectiveSuit(trick[0].card, contract);
    let bestSeat = trick[0].seat;
    let bestPow = trickPower(trick[0].card, contract, leadEff);
    for (let i = 1; i < trick.length; i++) {
      const p = trickPower(trick[i].card, contract, leadEff);
      if (p > bestPow) {
        bestPow = p;
        bestSeat = trick[i].seat;
      }
    }
    return bestSeat;
  }

  function sortHand(cards, contract, sortMode) {
    const arr = cards.slice();
    const c = contract || { gameType: 'grand', trumpSuit: null };
    const isNull = c.gameType === 'null';
    arr.sort((a, b) => {
      if (sortMode === 'rank') {
        const ra = isTrumpCard(a, c) ? (20 + trumpRank(a, c)) : suitTrickRank(a, c);
        const rb = isTrumpCard(b, c) ? (20 + trumpRank(b, c)) : suitTrickRank(b, c);
        if (rb !== ra) return rb - ra;
        return PC.suitOf(a) - PC.suitOf(b);
      }
      // Suit grouping: trumps first (if not Null), then ♣ ♠ ♥ ♦ (alternating dark/red)
      const ta = isTrumpCard(a, c) ? 1 : 0;
      const tb = isTrumpCard(b, c) ? 1 : 0;
      if (tb !== ta) return tb - ta;
      if (ta === 1 && tb === 1) return trumpRank(b, c) - trumpRank(a, c);
      const suitOrder = [0, 3, 2, 1]; // C, S, H, D
      const sa = suitOrder.indexOf(PC.suitOf(a));
      const sb = suitOrder.indexOf(PC.suitOf(b));
      if (sa !== sb) return sa - sb;
      return isNull ? (suitTrickRank(b, c) - suitTrickRank(a, c)) : (suitTrickRank(b, c) - suitTrickRank(a, c));
    });
    return arr;
  }

  function matadorSequence(contract) {
    if (!contract || contract.gameType === 'null' || contract.gameType === 'ramsch') return [];
    const seq = JACK_ORDER.slice();
    if (contract.gameType === 'suit' && Number.isInteger(contract.trumpSuit)) {
      for (const f of SUIT_TRICK_ORDER) seq.push(PC.makeCard(contract.trumpSuit, f));
    }
    return seq;
  }

  function computeSpitzen(cards12, contract) {
    if (!contract || contract.gameType === 'null' || contract.gameType === 'ramsch') {
      return { kind: 'none', count: 0, baseMult: 1 };
    }
    const seq = matadorSequence(contract);
    const held = new Set(cards12);
    const hasTop = held.has(seq[0]);
    let count = 0;
    for (let i = 0; i < seq.length; i++) {
      if (held.has(seq[i]) === hasTop) count++;
      else break;
    }
    return {
      kind: hasTop ? 'mit' : 'ohne',
      count,
      baseMult: count + 1
    };
  }

  function contractBaseValue(contract) {
    if (!contract) return 0;
    if (contract.gameType === 'grand') return GRAND_BASE;
    if (contract.gameType === 'suit') return SUIT_BASE_VALUE[contract.trumpSuit] || 0;
    if (contract.gameType === 'null') return nullContractValue(contract);
    return 0;
  }

  function nullContractValue(contract) {
    if (contract.isOuvert && contract.isHand) return NULL_VALUES.ouvertHand;
    if (contract.isOuvert) return NULL_VALUES.ouvert;
    if (contract.isHand) return NULL_VALUES.hand;
    return NULL_VALUES.normal;
  }

  function normalizeContract(raw, isHand) {
    const c = raw && typeof raw === 'object' ? raw : {};
    const gameType = ['suit', 'grand', 'null', 'ramsch'].includes(c.gameType) ? c.gameType : 'suit';
    if (gameType === 'null') {
      return {
        gameType: 'null',
        trumpSuit: null,
        isHand: Boolean(isHand),
        isOuvert: Boolean(c.isOuvert),
        announcedSchneider: false,
        announcedSchwarz: false
      };
    }
    if (gameType === 'ramsch') {
      return {
        gameType: 'ramsch',
        trumpSuit: null,
        isHand: false,
        isOuvert: false,
        announcedSchneider: false,
        announcedSchwarz: false
      };
    }
    const hand = Boolean(isHand);
    const isOuvert = hand && Boolean(c.isOuvert);
    const announcedSchwarz = hand && (isOuvert || Boolean(c.announcedSchwarz));
    const announcedSchneider = hand && (announcedSchwarz || Boolean(c.announcedSchneider));
    const trumpSuit = gameType === 'suit' ? ([0, 1, 2, 3].includes(c.trumpSuit) ? c.trumpSuit : 0) : null;
    return {
      gameType,
      trumpSuit,
      isHand: hand,
      isOuvert,
      announcedSchneider,
      announcedSchwarz
    };
  }

  function previewGameValue(cards12, contract) {
    if (!contract || contract.gameType === 'ramsch' || !Array.isArray(cards12) || !cards12.length) {
      return { base: 0, mult: 0, value: 0, spitzen: { kind: 'none', count: 0, baseMult: 1 } };
    }
    if (contract.gameType === 'null') {
      const val = nullContractValue(contract);
      return { base: val, mult: 1, value: val, spitzen: { kind: 'none', count: 0, baseMult: 1 } };
    }
    const sp = computeSpitzen(cards12, contract);
    let mult = sp.baseMult;
    if (contract.isHand) mult += 1;
    if (contract.isHand && contract.announcedSchneider) mult += 1;
    if (contract.isHand && contract.announcedSchwarz) mult += 1;
    if (contract.isHand && contract.isOuvert) mult += 1;
    const base = contractBaseValue(contract);
    return { base, mult, value: base * mult, spitzen: sp };
  }

  function contractShortLabel(contract) {
    if (!contract) return '—';
    if (contract.gameType === 'ramsch') return 'Ramsch';
    if (contract.gameType === 'null') {
      const parts = ['Null'];
      if (contract.isOuvert) parts.push('Ouvert');
      if (contract.isHand) parts.push('Hand');
      return parts.join(' ');
    }
    const name = contract.gameType === 'grand' ? 'Grand' : PC.SUIT_SYMBOLS[contract.trumpSuit];
    const parts = [name];
    if (contract.isHand) parts.push('H');
    if (contract.isOuvert) parts.push('O');
    else if (contract.announcedSchwarz) parts.push('Sw');
    else if (contract.announcedSchneider) parts.push('Sn');
    return parts.join(' ');
  }

  function nextBidAbove(val) {
    for (let i = 0; i < BID_VALUES.length; i++) {
      if (BID_VALUES[i] > val) return BID_VALUES[i];
    }
    return null;
  }

  function makeRNG(seed) {
    let s = (Number(seed) >>> 0) || 1;
    return () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleWithRNG(arr, rng) {
    const out = arr.slice();
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
    }
    return out;
  }

  function cloneState(st) {
    if (!st) return null;
    return {
      rules: normalizeRules(st.rules),
      dealer: st.dealer,
      vorhand: st.vorhand,
      mittelhand: st.mittelhand,
      hinterhand: st.hinterhand,
      phase: st.phase,
      seed: st.seed,
      puzzleId: st.puzzleId || null,
      puzzleTitle: st.puzzleTitle || null,
      puzzleGoal: st.puzzleGoal || null,
      initialScores: Array.isArray(st.initialScores) ? st.initialScores.slice() : [0, 0, 0],
      initialDeal: st.initialDeal ? {
        hands: st.initialDeal.hands.map(h => h.slice()),
        skat: st.initialDeal.skat.slice()
      } : null,
      hands: st.hands.map(h => (Array.isArray(h) ? h.slice() : [])),
      handCounts: Array.isArray(st.handCounts) ? st.handCounts.slice() : st.hands.map(h => (Array.isArray(h) ? h.length : 0)),
      skat: Array.isArray(st.skat) ? st.skat.slice() : [],
      originalSkat: Array.isArray(st.originalSkat) ? st.originalSkat.slice() : [],
      discardedSkat: Array.isArray(st.discardedSkat) ? st.discardedSkat.slice() : [],
      skatPickedUp: Boolean(st.skatPickedUp),
      bidding: {
        stage: st.bidding.stage,
        bidder: st.bidding.bidder,
        responder: st.bidding.responder,
        turn: st.bidding.turn,
        currentBid: st.bidding.currentBid,
        highestBidder: st.bidding.highestBidder,
        duelWinner: st.bidding.duelWinner,
        passed: st.bidding.passed.slice(),
        lastBidBy: st.bidding.lastBidBy.slice()
      },
      bidHistory: st.bidHistory.map(b => Object.assign({}, b)),
      declarer: st.declarer,
      bidValue: st.bidValue,
      isHand: Boolean(st.isHand),
      contract: st.contract ? Object.assign({}, st.contract) : null,
      kontraLevel: st.kontraLevel || 0,
      kontraActor: st.kontraActor == null ? -1 : st.kontraActor,
      kontraChecksDone: Array.isArray(st.kontraChecksDone) ? st.kontraChecksDone.slice() : [false, false, false],
      leader: st.leader,
      turn: st.turn,
      trickNumber: st.trickNumber,
      currentTrick: st.currentTrick.map(t => ({ seat: t.seat, card: t.card })),
      playedTricks: st.playedTricks.map(tr => ({
        leader: tr.leader,
        winner: tr.winner,
        points: tr.points,
        cards: tr.cards.map(c => ({ seat: c.seat, card: c.card }))
      })),
      augensBySeat: st.augensBySeat.slice(),
      tricksWonBySeat: st.tricksWonBySeat.slice(),
      exposedVoids: st.exposedVoids.map(row => row.slice()),
      actionLog: st.actionLog.map(a => Object.assign({}, a, Array.isArray(a.cards) ? { cards: a.cards.slice() } : {}, a.contract ? { contract: Object.assign({}, a.contract) } : {})),
      result: st.result ? Object.assign({}, st.result, {
        seatDeltas: st.result.seatDeltas.slice(),
        augensBySeat: st.result.augensBySeat.slice(),
        spitzen: Object.assign({}, st.result.spitzen)
      }) : null,
      cryptoProofOk: Boolean(st.cryptoProofOk),
      cryptoVerifiedText: st.cryptoVerifiedText || '',
      seq: Number.isInteger(st.seq) ? st.seq : 0,
      controllerEpoch: Number.isInteger(st.controllerEpoch) ? st.controllerEpoch : 0,
      roundNo: Number.isInteger(st.roundNo) ? st.roundNo : 1,
      processedReqIds: Array.isArray(st.processedReqIds) ? st.processedReqIds.slice() : []
    };
  }

  function createGameState(opts) {
    const o = opts || {};
    const rules = normalizeRules(o.rules);
    const dealer = ((Number(o.dealer) || 0) % 3 + 3) % 3;
    const vorhand = (dealer + 1) % 3;
    const mittelhand = (dealer + 2) % 3;
    const hinterhand = dealer;
    const seed = o.seed != null ? (Number(o.seed) >>> 0) : ((Math.floor(Math.random() * 0x7fffffff) + 1) >>> 0);

    let hands;
    let skat;
    if (Array.isArray(o.hands) && o.hands.length === 3 && Array.isArray(o.skat) && o.skat.length === 2) {
      hands = o.hands.map(h => h.slice());
      skat = o.skat.slice();
    } else {
      const deck = shuffleWithRNG(buildDeck(), makeRNG(seed));
      hands = [deck.slice(0, 10), deck.slice(10, 20), deck.slice(20, 30)];
      skat = deck.slice(30, 32);
    }

    return {
      rules,
      dealer,
      vorhand,
      mittelhand,
      hinterhand,
      phase: 'bidding', // 'bidding' | 'skatChoice' | 'discard' | 'declare' | 'kontra' | 'playing' | 'roundEnd' | 'misdeal'
      seed,
      puzzleId: o.puzzleId || null,
      puzzleTitle: o.puzzleTitle || null,
      puzzleGoal: o.puzzleGoal || null,
      initialScores: Array.isArray(o.initialScores) ? o.initialScores.slice() : [0, 0, 0],
      initialDeal: { hands: hands.map(h => h.slice()), skat: skat.slice() },
      hands,
      handCounts: hands.map(h => h.length),
      skat: skat.slice(),
      originalSkat: skat.slice(),
      discardedSkat: [],
      skatPickedUp: false,
      bidding: {
        stage: 1,
        bidder: mittelhand,
        responder: vorhand,
        turn: 'bidder',
        currentBid: 0,
        highestBidder: -1,
        duelWinner: -1,
        passed: [false, false, false],
        lastBidBy: [0, 0, 0]
      },
      bidHistory: [],
      declarer: -1,
      bidValue: 0,
      isHand: false,
      contract: null,
      kontraLevel: 0,
      kontraActor: -1,
      kontraChecksDone: [false, false, false],
      leader: vorhand,
      turn: vorhand,
      trickNumber: 0,
      currentTrick: [],
      playedTricks: [],
      augensBySeat: [0, 0, 0],
      tricksWonBySeat: [0, 0, 0],
      exposedVoids: [
        [false, false, false, false, false],
        [false, false, false, false, false],
        [false, false, false, false, false]
      ],
      actionLog: [],
      result: null,
      cryptoProofOk: false,
      cryptoVerifiedText: '',
      seq: Number.isInteger(o.seq) ? o.seq : 0,
      controllerEpoch: Number.isInteger(o.controllerEpoch) ? o.controllerEpoch : 0,
      roundNo: Number.isInteger(o.roundNo) ? o.roundNo : 1,
      processedReqIds: []
    };
  }

  function currentTurnSeat(st) {
    if (!st) return -1;
    if (st.phase === 'bidding') {
      return st.bidding.turn === 'bidder' ? st.bidding.bidder : st.bidding.responder;
    }
    if (st.phase === 'skatChoice' || st.phase === 'discard' || st.phase === 'declare') {
      return st.declarer;
    }
    if (st.phase === 'kontra') {
      return st.turn;
    }
    if (st.phase === 'playing') {
      return st.turn;
    }
    return -1;
  }

  function legalBidActions(st) {
    if (!st || st.phase !== 'bidding') return { canPass: false, canHold: false, minBid: null, bidOptions: [], seat: -1 };
    const b = st.bidding;
    const seat = currentTurnSeat(st);
    if (b.stage === 3) {
      return { canPass: true, canHold: false, minBid: 18, bidOptions: [18], seat, isVorhandSolo: true };
    }
    if (b.turn === 'responder') {
      return { canPass: true, canHold: b.currentBid >= 18, minBid: null, bidOptions: [], seat, holdValue: b.currentBid };
    }
    const min = b.currentBid === 0 ? 18 : nextBidAbove(b.currentBid);
    const opts = min === null ? [] : BID_VALUES.filter(v => v >= min);
    return { canPass: true, canHold: false, minBid: min, bidOptions: opts, seat };
  }

  function enterRamsch(st) {
    st.declarer = -1;
    st.bidValue = 0;
    st.isHand = false;
    st.contract = {
      gameType: 'ramsch',
      trumpSuit: null,
      isHand: false,
      isOuvert: false,
      announcedSchneider: false,
      announcedSchwarz: false
    };
    st.phase = 'playing';
    st.leader = st.vorhand;
    st.turn = st.vorhand;
    st.trickNumber = 1;
    st.actionLog.push({ type: 'ramsch' });
  }

  function applyBidAction(st, seat, action, value) {
    if (st.phase !== 'bidding') throw new Error('Not in bidding phase');
    if (!Number.isInteger(seat) || seat < 0 || seat > 2) throw new Error('Invalid seat: ' + seat);
    const expectedSeat = currentTurnSeat(st);
    if (seat !== expectedSeat) throw new Error('Not seat ' + seat + ' turn to bid');
    const b = st.bidding;

    if (action === 'pass') {
      b.passed[seat] = true;
      st.bidHistory.push({ seat, action: 'pass', value: 0, stage: b.stage });
      st.actionLog.push({ type: 'bid', seat, action: 'pass', value: 0 });
      if (b.stage === 1) {
        const winner = seat === b.bidder ? b.responder : b.bidder;
        b.duelWinner = winner;
        b.stage = 2;
        b.bidder = st.hinterhand;
        b.responder = winner;
        b.turn = 'bidder';
      } else if (b.stage === 2) {
        if (b.currentBid === 0) {
          // Neither Mittelhand nor Hinterhand bid 18; Vorhand decides solo 18 or all-pass
          b.stage = 3;
          b.bidder = st.vorhand;
          b.responder = -1;
          b.turn = 'bidder';
        } else {
          const winner = seat === b.bidder ? b.responder : b.bidder;
          st.declarer = winner;
          st.bidValue = b.currentBid;
          st.phase = 'skatChoice';
        }
      } else {
        // Stage 3: Vorhand passed as well -> all 3 passed!
        if (st.rules.allowRamsch) enterRamsch(st);
        else {
          st.phase = 'misdeal';
          st.result = {
            gameType: 'misdeal',
            won: false,
            overbid: false,
            bidValue: 0,
            gameValue: 0,
            declarer: -1,
            declarerPoints: 0,
            defendersPoints: 0,
            declarerTricks: 0,
            base: 0,
            mult: 0,
            spitzen: { kind: 'none', count: 0, baseMult: 0 },
            schneider: false,
            schwarz: false,
            kontraLevel: 0,
            seegerBonus: false,
            seatDeltas: [0, 0, 0],
            augensBySeat: [0, 0, 0],
            durchmarsch: false,
            jungfrau: false
          };
        }
      }
      return st;
    }

    if (action === 'hold') {
      if (b.turn !== 'responder' || b.currentBid < 18 || b.stage === 3) {
        throw new Error('Cannot hold right now');
      }
      b.highestBidder = seat;
      b.lastBidBy[seat] = b.currentBid;
      st.bidHistory.push({ seat, action: 'hold', value: b.currentBid, stage: b.stage });
      st.actionLog.push({ type: 'bid', seat, action: 'hold', value: b.currentBid });
      b.turn = 'bidder';
      return st;
    }

    if (action === 'bid') {
      if (b.turn !== 'bidder') throw new Error('Responder must hold or pass');
      if (typeof value === 'boolean' || value === null || value === '') {
        throw new Error('Illegal bid value: ' + value);
      }
      const v = Number(value);
      if (!Number.isFinite(v) || !BID_VALUES.includes(v) || v < 18 || (b.currentBid > 0 && v <= b.currentBid)) {
        throw new Error('Illegal bid value: ' + value);
      }
      if (b.stage === 3 && v !== 18) throw new Error('Vorhand must bid exactly 18');
      b.currentBid = v;
      b.highestBidder = seat;
      b.lastBidBy[seat] = v;
      st.bidHistory.push({ seat, action: 'bid', value: v, stage: b.stage });
      st.actionLog.push({ type: 'bid', seat, action: 'bid', value: v });
      if (b.stage === 3) {
        st.declarer = st.vorhand;
        st.bidValue = 18;
        st.phase = 'skatChoice';
      } else {
        b.turn = 'responder';
      }
      return st;
    }

    throw new Error('Unknown bid action: ' + action);
  }

  function applySkatChoice(st, seat, pickUp) {
    if (st.phase !== 'skatChoice') throw new Error('Not in skatChoice phase');
    if (!Number.isInteger(seat) || seat !== st.declarer) throw new Error('Only declarer chooses Skat');
    st.actionLog.push({ type: 'skatChoice', seat, pickUp: Boolean(pickUp) });
    if (pickUp) {
      st.skatPickedUp = true;
      st.isHand = false;
      st.hands[seat] = st.hands[seat].concat(st.skat);
      st.handCounts[seat] = st.hands[seat].length;
      st.skat = [];
      st.phase = 'discard';
    } else {
      st.skatPickedUp = false;
      st.isHand = true;
      st.phase = 'declare';
    }
    return st;
  }

  function applyDiscard(st, seat, cards2) {
    if (st.phase !== 'discard') throw new Error('Not in discard phase');
    if (!Number.isInteger(seat) || seat !== st.declarer) throw new Error('Only declarer discards');
    if (!Array.isArray(cards2) || cards2.length !== 2 || cards2[0] === cards2[1]) {
      throw new Error('Must discard exactly 2 distinct cards');
    }
    // Pre-validate both cards exist before mutating hand (atomic discard)
    for (const c of cards2) {
      if (!Number.isInteger(c) || st.hands[seat].indexOf(c) === -1) {
        throw new Error('Card not in declarer hand: ' + c);
      }
    }
    for (const c of cards2) {
      st.hands[seat].splice(st.hands[seat].indexOf(c), 1);
    }
    st.handCounts[seat] = st.hands[seat].length;
    st.discardedSkat = cards2.slice();
    st.actionLog.push({ type: 'discard', seat, cards: cards2.slice() });
    st.phase = 'declare';
    return st;
  }

  function applyDeclare(st, seat, rawContract) {
    if (st.phase !== 'declare') throw new Error('Not in declare phase');
    if (!Number.isInteger(seat) || seat !== st.declarer) throw new Error('Only declarer declares contract');
    const c = normalizeContract(rawContract, st.isHand);
    if (c.gameType === 'ramsch') throw new Error('Cannot declare Ramsch');
    st.contract = c;
    st.actionLog.push({ type: 'declare', seat, contract: Object.assign({}, c) });
    if (st.rules.allowKontraRe) {
      st.phase = 'kontra';
      st.kontraLevel = 0;
      st.kontraActor = -1;
      st.kontraChecksDone = [false, false, false];
      st.kontraChecksDone[st.declarer] = true; // defenders decide Kontra first
      st.turn = firstPendingDefender(st);
    } else {
      st.phase = 'playing';
      st.leader = st.vorhand;
      st.turn = st.vorhand;
      st.trickNumber = 1;
    }
    return st;
  }

  function firstPendingDefender(st) {
    for (let step = 1; step <= 3; step++) {
      const s = (st.vorhand + step - 1) % 3;
      if (s !== st.declarer && !st.kontraChecksDone[s]) return s;
    }
    return -1;
  }

  function applyKontraAction(st, seat, action) {
    if (st.phase !== 'kontra') throw new Error('Not in kontra phase');
    if (!Number.isInteger(seat) || seat !== st.turn) throw new Error('Not seat ' + seat + ' turn for Kontra/Re');
    if (st.kontraLevel === 0) {
      if (seat === st.declarer) throw new Error('Declarer cannot Kontra');
      if (action !== 'kontra' && action !== 'pass') throw new Error('Illegal kontra action: ' + action);
      st.actionLog.push({ type: 'kontra', seat, action });
      if (action === 'kontra') {
        st.kontraLevel = 1;
        st.kontraActor = seat;
        st.turn = st.declarer;
        return st;
      }
      st.kontraChecksDone[seat] = true;
      const nxt = firstPendingDefender(st);
      if (nxt !== -1) {
        st.turn = nxt;
        return st;
      }
      st.phase = 'playing';
      st.leader = st.vorhand;
      st.turn = st.vorhand;
      st.trickNumber = 1;
      return st;
    }
    if (st.kontraLevel === 1) {
      if (seat !== st.declarer) throw new Error('Only declarer may Re');
      if (action !== 're' && action !== 'pass') throw new Error('Illegal re action: ' + action);
      st.actionLog.push({ type: 'kontra', seat, action });
      if (action === 're') st.kontraLevel = 2;
      st.phase = 'playing';
      st.leader = st.vorhand;
      st.turn = st.vorhand;
      st.trickNumber = 1;
      return st;
    }
    throw new Error('Kontra sequence already finished');
  }

  function legalMoves(st, seat) {
    if (!st || st.phase !== 'playing' || seat !== st.turn) return [];
    const hand = st.hands[seat];
    if (!Array.isArray(hand) || !hand.length) return [];
    if (!st.currentTrick.length) return hand.slice();
    const leadEff = effectiveSuit(st.currentTrick[0].card, st.contract);
    const matching = hand.filter(c => effectiveSuit(c, st.contract) === leadEff);
    return matching.length ? matching : hand.slice();
  }

  function computeRoundScore(st) {
    const c = st.contract;
    if (!c) return null;

    if (c.gameType === 'ramsch') {
      const pts = st.augensBySeat.slice();
      const maxPts = Math.max(pts[0], pts[1], pts[2]);
      const durchmarsch = pts.some(p => p === 120);
      const jungfrau = !durchmarsch && pts.some(p => p === 0);
      const seatDeltas = [0, 0, 0];
      if (durchmarsch) {
        for (let s = 0; s < 3; s++) seatDeltas[s] = pts[s] === 120 ? 120 : 0;
      } else {
        const mult = jungfrau ? 2 : 1;
        for (let s = 0; s < 3; s++) {
          seatDeltas[s] = pts[s] === maxPts ? normZero(-(maxPts * mult)) : 0;
        }
      }
      return {
        gameType: 'ramsch',
        won: false,
        overbid: false,
        bidValue: 0,
        gameValue: maxPts,
        declarer: -1,
        declarerPoints: 0,
        defendersPoints: 0,
        declarerTricks: 0,
        base: 1,
        mult: jungfrau ? 2 : 1,
        spitzen: { kind: 'none', count: 0, baseMult: 0 },
        schneider: false,
        schwarz: false,
        kontraLevel: 0,
        seegerBonus: false,
        seatDeltas,
        augensBySeat: pts,
        durchmarsch,
        jungfrau
      };
    }

    const dSeat = st.declarer;
    const skatCards = st.isHand ? st.skat : st.discardedSkat;
    const skatPts = sumPoints(skatCards);
    const trickPtsDeclarer = st.augensBySeat[dSeat];
    const declarerPoints = trickPtsDeclarer + skatPts;
    const defendersPoints = 120 - declarerPoints;
    const declarerTricks = st.tricksWonBySeat[dSeat];
    const augensBySeat = st.augensBySeat.slice();
    augensBySeat[dSeat] = declarerPoints;

    const kontraMult = st.kontraLevel === 2 ? 4 : st.kontraLevel === 1 ? 2 : 1;

    if (c.gameType === 'null') {
      const gameValue = nullContractValue(c);
      const overbid = gameValue < st.bidValue;
      const goalMet = declarerTricks === 0;
      const won = goalMet && !overbid;
      let rawDelta;
      if (won) rawDelta = gameValue;
      else if (overbid) {
        const effMult = Math.ceil(st.bidValue / gameValue);
        rawDelta = -2 * effMult * gameValue;
      } else {
        rawDelta = -2 * gameValue;
      }
      const totalDelta = normZero(rawDelta * kontraMult);
      const seatDeltas = [0, 0, 0];
      seatDeltas[dSeat] = totalDelta + (st.rules.seegerScoring ? (won ? 50 : -50) : 0);
      if (st.rules.seegerScoring && !won) {
        for (let s = 0; s < 3; s++) if (s !== dSeat) seatDeltas[s] = 40;
      }
      return {
        gameType: 'null',
        won,
        overbid,
        bidValue: st.bidValue,
        gameValue,
        declarer: dSeat,
        declarerPoints,
        defendersPoints,
        declarerTricks,
        base: gameValue,
        mult: 1,
        spitzen: { kind: 'none', count: 0, baseMult: 1 },
        schneider: false,
        schwarz: false,
        kontraLevel: st.kontraLevel || 0,
        seegerBonus: Boolean(st.rules.seegerScoring),
        seatDeltas,
        augensBySeat,
        durchmarsch: false,
        jungfrau: false
      };
    }

    // Suit or Grand game
    const cards12 = st.initialDeal
      ? st.initialDeal.hands[dSeat].concat(st.initialDeal.skat)
      : st.hands[dSeat].concat(skatCards);
    const sp = computeSpitzen(cards12, c);
    const base = contractBaseValue(c);
    const actualSchwarz = declarerTricks === 10 || declarerTricks === 0;
    const actualSchneider = actualSchwarz || declarerPoints >= 90 || defendersPoints >= 90;

    let mult = sp.baseMult;
    if (c.isHand) mult += 1;
    if (actualSchneider) mult += 1;
    if (c.isHand && c.announcedSchneider) mult += 1;
    if (actualSchwarz) mult += 1;
    if (c.isHand && c.announcedSchwarz) mult += 1;
    if (c.isHand && c.isOuvert) mult += 1;

    const gameValue = base * mult;
    const overbid = gameValue < st.bidValue;

    let goalMet = declarerPoints >= 61;
    if (c.announcedSchneider && declarerPoints < 90) goalMet = false;
    if (c.announcedSchwarz && declarerTricks !== 10) goalMet = false;

    const won = goalMet && !overbid;
    let rawDelta;
    if (won) {
      rawDelta = gameValue;
    } else if (overbid) {
      const minMult = Math.ceil(st.bidValue / base);
      rawDelta = -2 * base * minMult;
    } else {
      rawDelta = -2 * gameValue;
    }
    const totalDelta = normZero(rawDelta * kontraMult);
    const seatDeltas = [0, 0, 0];
    seatDeltas[dSeat] = totalDelta + (st.rules.seegerScoring ? (won ? 50 : -50) : 0);
    if (st.rules.seegerScoring && !won) {
      for (let s = 0; s < 3; s++) if (s !== dSeat) seatDeltas[s] = 40;
    }
    return {
      gameType: c.gameType,
      won,
      overbid,
      bidValue: st.bidValue,
      gameValue,
      declarer: dSeat,
      declarerPoints,
      defendersPoints,
      declarerTricks,
      base,
      mult,
      spitzen: sp,
      schneider: actualSchneider,
      schwarz: actualSchwarz,
      kontraLevel: st.kontraLevel || 0,
      seegerBonus: Boolean(st.rules.seegerScoring),
      seatDeltas,
      augensBySeat,
      durchmarsch: false,
      jungfrau: false
    };
  }

  function applyPlayCard(st, seat, card) {
    if (st.phase !== 'playing') throw new Error('Not in playing phase');
    if (!Number.isInteger(seat) || seat !== st.turn) throw new Error('Not seat ' + seat + ' turn');
    const legal = legalMoves(st, seat);
    if (!legal.includes(card)) throw new Error('Illegal card play: ' + PC.cardCode(card));

    const idx = st.hands[seat].indexOf(card);
    st.hands[seat].splice(idx, 1);
    st.handCounts[seat] = st.hands[seat].length;

    // Expose void if player failed to follow led effective suit
    if (st.currentTrick.length > 0) {
      const leadEff = effectiveSuit(st.currentTrick[0].card, st.contract);
      const playedEff = effectiveSuit(card, st.contract);
      if (playedEff !== leadEff && leadEff >= 0 && leadEff <= 4) {
        st.exposedVoids[seat][leadEff] = true;
      }
    }

    st.currentTrick.push({ seat, card });
    st.actionLog.push({ type: 'play', seat, card });

    if (st.currentTrick.length < 3) {
      st.turn = (seat + 1) % 3;
      return { trickCompleted: false, winner: -1, trick: null, roundEnded: false };
    }

    const winner = trickWinner(st.currentTrick, st.contract);
    const pts = sumPoints(st.currentTrick.map(c => c.card));
    const finished = {
      leader: st.leader,
      winner,
      points: pts,
      cards: st.currentTrick.map(c => ({ seat: c.seat, card: c.card }))
    };
    st.playedTricks.push(finished);
    st.augensBySeat[winner] += pts;
    st.tricksWonBySeat[winner] += 1;
    st.currentTrick = [];

    // Early termination for Null if declarer already took a trick (still let full 10 tricks finish for clean records, OR stop immediately?
    // ISPA officially stops Null as soon as declarer takes a trick, saving pointless plays!)
    const nullLostEarly = st.contract.gameType === 'null' && winner === st.declarer;
    const allPlayed = st.handCounts[0] === 0 && st.handCounts[1] === 0 && st.handCounts[2] === 0;

    if (nullLostEarly || allPlayed) {
      // In Ramsch, last trick winner receives the 2 Skat cards' Augen!
      if (st.contract.gameType === 'ramsch' && st.skat.length > 0) {
        st.augensBySeat[winner] += sumPoints(st.skat);
        st.discardedSkat = st.skat.slice();
        st.skat = [];
      }
      st.phase = 'roundEnd';
      st.turn = -1;
      st.result = computeRoundScore(st);
      return { trickCompleted: true, winner, trick: finished, roundEnded: true };
    }

    st.leader = winner;
    st.turn = winner;
    st.trickNumber += 1;
    return { trickCompleted: true, winner, trick: finished, roundEnded: false };
  }

  const MAX_PROCESSED_REQ_IDS = 128;
  const MAX_ACTION_LOG = 300;

  function bumpControllerEpoch(st) {
    if (!st) return st;
    st.controllerEpoch = (Number.isInteger(st.controllerEpoch) ? st.controllerEpoch : 0) + 1;
    st.seq = (Number.isInteger(st.seq) ? st.seq : 0) + 1;
    return st;
  }

  function applyActionDetailed(st, payload) {
    if (!st || !payload || typeof payload !== 'object') {
      throw new Error('Invalid action payload');
    }
    // Idempotency, out-of-order seq, roundNo, and controllerEpoch checks MUST run BEFORE roundEnd check.
    const reqId = typeof payload.reqId === 'string' && payload.reqId.length > 0 ? payload.reqId : null;
    if (reqId && Array.isArray(st.processedReqIds) && st.processedReqIds.includes(reqId)) {
      return { state: st, duplicate: true, ignored: false, meta: null };
    }
    const curSeq = Number.isInteger(st.seq) ? st.seq : 0;
    if (typeof payload.seq === 'number' && Number.isFinite(payload.seq) && payload.seq < curSeq) {
      return { state: st, duplicate: false, ignored: true, meta: null };
    }
    const curRound = Number.isInteger(st.roundNo) ? st.roundNo : 1;
    if (Number.isInteger(payload.roundNo) && payload.roundNo !== curRound) {
      return { state: st, duplicate: false, ignored: true, meta: null };
    }
    const curEpoch = Number.isInteger(st.controllerEpoch) ? st.controllerEpoch : 0;
    if (typeof payload.expectedEpoch === 'number' && Number.isFinite(payload.expectedEpoch) && payload.expectedEpoch !== curEpoch) {
      return { state: st, duplicate: false, ignored: true, meta: null };
    }

    if (st.phase === 'roundEnd' || st.phase === 'misdeal') {
      throw new Error('Round already ended');
    }
    const seat = payload.seat;
    if (!Number.isInteger(seat) || seat < 0 || seat > 2) {
      throw new Error('Invalid seat: ' + seat);
    }

    const kind = payload.kind || payload.type;
    let meta = null;
    if (kind === 'bid') applyBidAction(st, seat, payload.action, payload.value);
    else if (kind === 'skatChoice') applySkatChoice(st, seat, payload.pickUp);
    else if (kind === 'discard') applyDiscard(st, seat, payload.cards);
    else if (kind === 'declare') applyDeclare(st, seat, payload.contract);
    else if (kind === 'kontra') applyKontraAction(st, seat, payload.action);
    else if (kind === 'play') meta = applyPlayCard(st, seat, payload.card);
    else throw new Error('Unknown action kind: ' + kind);

    if (reqId) {
      if (!Array.isArray(st.processedReqIds)) st.processedReqIds = [];
      st.processedReqIds.push(reqId);
      if (st.processedReqIds.length > MAX_PROCESSED_REQ_IDS) st.processedReqIds.shift();
    }
    if (Array.isArray(st.actionLog) && st.actionLog.length > MAX_ACTION_LOG) {
      st.actionLog.splice(0, st.actionLog.length - MAX_ACTION_LOG);
    }
    st.seq = curSeq + 1;
    return { state: st, duplicate: false, ignored: false, meta };
  }

  function applyAction(st, payload) {
    return applyActionDetailed(st, payload).state;
  }

  function visibleState(st, viewerSeat) {
    const isEnd = st.phase === 'roundEnd' || st.phase === 'misdeal';
    const isOuvert = Boolean(st.contract && st.contract.isOuvert && st.declarer >= 0);
    const isSpec = !Number.isInteger(viewerSeat) || viewerSeat < 0 || viewerSeat > 2;
    const hands = [0, 1, 2].map(s => {
      if (isEnd) return Array.isArray(st.hands[s]) ? st.hands[s].slice() : [];
      if (!isSpec && s === viewerSeat) return Array.isArray(st.hands[s]) ? st.hands[s].slice() : [];
      if (isOuvert && s === st.declarer && (st.phase === 'playing' || st.phase === 'kontra')) {
        return Array.isArray(st.hands[s]) ? st.hands[s].slice() : [];
      }
      return [];
    });
    const showSkat = isEnd || (!isSpec && viewerSeat === st.declarer && st.phase === 'discard');
    const showDiscard = isEnd || (!isSpec && viewerSeat === st.declarer && !st.isHand);
    const dSeat = st.declarer;
    const declarerTrickPts = dSeat >= 0 ? st.augensBySeat[dSeat] : 0;
    const knownSkatPts = (dSeat >= 0 && !isSpec && viewerSeat === dSeat && !st.isHand) || isEnd
      ? sumPoints(st.isHand ? st.skat : st.discardedSkat)
      : 0;
    const defendersPts = dSeat >= 0
      ? st.augensBySeat.reduce((acc, v, i) => (i === dSeat ? acc : acc + v), 0)
      : 0;

    return {
      rules: normalizeRules(st.rules),
      dealer: st.dealer,
      vorhand: st.vorhand,
      mittelhand: st.mittelhand,
      hinterhand: st.hinterhand,
      phase: st.phase,
      puzzleId: st.puzzleId || null,
      hands,
      handCounts: Array.isArray(st.handCounts) ? st.handCounts.slice() : [0, 0, 0],
      skat: showSkat ? st.skat.slice() : [],
      discardedSkat: showDiscard ? st.discardedSkat.slice() : [],
      skatPickedUp: Boolean(st.skatPickedUp),
      bidding: {
        stage: st.bidding.stage,
        bidder: st.bidding.bidder,
        responder: st.bidding.responder,
        turn: st.bidding.turn,
        currentBid: st.bidding.currentBid,
        highestBidder: st.bidding.highestBidder,
        duelWinner: st.bidding.duelWinner,
        passed: st.bidding.passed.slice(),
        lastBidBy: st.bidding.lastBidBy.slice()
      },
      bidHistory: st.bidHistory.map(b => Object.assign({}, b)),
      declarer: dSeat,
      bidValue: st.bidValue,
      isHand: Boolean(st.isHand),
      contract: st.contract ? Object.assign({}, st.contract) : null,
      kontraLevel: st.kontraLevel || 0,
      turn: currentTurnSeat(st),
      leader: st.leader,
      trickNumber: st.trickNumber,
      currentTrick: st.currentTrick.map(t => ({ seat: t.seat, card: t.card })),
      playedTricks: st.playedTricks.map(tr => ({
        leader: tr.leader,
        winner: tr.winner,
        points: tr.points,
        cards: tr.cards.map(c => ({ seat: c.seat, card: c.card }))
      })),
      augensBySeat: st.augensBySeat.slice(),
      tricksWonBySeat: st.tricksWonBySeat.slice(),
      declarerPointsKnown: declarerTrickPts + knownSkatPts,
      defendersPoints: defendersPts,
      exposedVoids: st.exposedVoids.map(r => r.slice()),
      seq: Number.isInteger(st.seq) ? st.seq : 0,
      controllerEpoch: Number.isInteger(st.controllerEpoch) ? st.controllerEpoch : 0,
      roundNo: Number.isInteger(st.roundNo) ? st.roundNo : 1,
      result: st.result ? Object.assign({}, st.result, { seatDeltas: st.result.seatDeltas.slice(), augensBySeat: st.result.augensBySeat.slice() }) : null
    };
  }

  function unseenCards(vis, viewerSeat) {
    const seen = new Set();
    if (Array.isArray(vis.hands[viewerSeat])) vis.hands[viewerSeat].forEach(c => seen.add(c));
    if (vis.contract && vis.contract.isOuvert && vis.declarer >= 0 && Array.isArray(vis.hands[vis.declarer])) {
      vis.hands[vis.declarer].forEach(c => seen.add(c));
    }
    if (Array.isArray(vis.skat)) vis.skat.forEach(c => seen.add(c));
    if (Array.isArray(vis.discardedSkat)) vis.discardedSkat.forEach(c => seen.add(c));
    for (const tr of vis.playedTricks) for (const pc of tr.cards) seen.add(pc.card);
    for (const pc of vis.currentTrick) seen.add(pc.card);
    return buildDeck().filter(c => !seen.has(c));
  }

  function remainingAugens(vis, viewerSeat) {
    const played = new Set();
    for (const tr of vis.playedTricks) for (const pc of tr.cards) played.add(pc.card);
    for (const pc of vis.currentTrick) played.add(pc.card);
    const totalPlayed = sumPoints(Array.from(played));
    return {
      playedPoints: totalPlayed,
      remainingPoints: 120 - totalPlayed,
      unseenCount: unseenCards(vis, viewerSeat).length
    };
  }

  // ---- SKAT-RECORD v1 Serialization ----
  function serializeRecord(st) {
    const payload = {
      format: 'SKAT-RECORD',
      version: 1,
      rules: normalizeRules(st.rules),
      dealer: st.dealer,
      seed: st.seed,
      initialScores: Array.isArray(st.initialScores) ? st.initialScores.slice() : [0, 0, 0],
      deal: {
        hands: (st.initialDeal ? st.initialDeal.hands : st.hands).map(h => h.map(PC.cardCode)),
        skat: (st.initialDeal ? st.initialDeal.skat : st.originalSkat).map(PC.cardCode)
      },
      actions: st.actionLog.map(a => {
        if (a.type === 'discard') return { type: 'discard', seat: a.seat, cards: a.cards.map(PC.cardCode) };
        if (a.type === 'play') return { type: 'play', seat: a.seat, card: PC.cardCode(a.card) };
        return Object.assign({}, a);
      })
    };
    return 'SKAT-RECORD v1\n' + JSON.stringify(payload, null, 2);
  }

  function parseRecord(text) {
    const raw = String(text || '').trim();
    const lines = raw.split(/\r?\n/);
    if (!lines[0] || !/^SKAT-RECORD\s+v1$/i.test(lines[0].trim())) {
      throw new Error('Header must be SKAT-RECORD v1');
    }
    let obj;
    try {
      obj = JSON.parse(lines.slice(1).join('\n'));
    } catch {
      throw new Error('Invalid record JSON');
    }
    if (!obj || obj.format !== 'SKAT-RECORD' || obj.version !== 1) {
      throw new Error('Unsupported record payload');
    }
    if (!obj.deal || !Array.isArray(obj.deal.hands) || obj.deal.hands.length !== 3 || !Array.isArray(obj.deal.skat) || obj.deal.skat.length !== 2) {
      throw new Error('Invalid deal layout');
    }
    const hands = obj.deal.hands.map(h => h.map(c => {
      const id = PC.parseCard(c);
      if (id < 0) throw new Error('Invalid card code: ' + c);
      return id;
    }));
    const skat = obj.deal.skat.map(c => {
      const id = PC.parseCard(c);
      if (id < 0) throw new Error('Invalid skat card code: ' + c);
      return id;
    });
    const all = hands[0].concat(hands[1], hands[2], skat);
    if (all.length !== 32 || new Set(all).size !== 32) {
      throw new Error('Record deck must contain 32 unique cards');
    }
    const st = createGameState({
      rules: normalizeRules(obj.rules),
      dealer: obj.dealer,
      seed: obj.seed,
      initialScores: obj.initialScores,
      hands,
      skat
    });
    for (const a of (Array.isArray(obj.actions) ? obj.actions : [])) {
      if (a.type === 'bid') applyBidAction(st, a.seat, a.action, a.value);
      else if (a.type === 'skatChoice') applySkatChoice(st, a.seat, a.pickUp);
      else if (a.type === 'discard') applyDiscard(st, a.seat, a.cards.map(PC.parseCard));
      else if (a.type === 'declare') applyDeclare(st, a.seat, a.contract);
      else if (a.type === 'kontra') applyKontraAction(st, a.seat, a.action);
      else if (a.type === 'play') applyPlayCard(st, a.seat, PC.parseCard(a.card));
    }
    return st;
  }

  // ---- Helper to verify any 32-card puzzle deck ----
  function makePuzzleState(def) {
    const hands = def.hands.map(h => h.map(PC.parseCard));
    const skat = def.skat.map(PC.parseCard);
    const played = (def.playedTricks || []).map(tr => ({
      leader: tr.leader,
      winner: tr.winner,
      points: sumPoints(tr.cards.map(x => PC.parseCard(x.card))),
      cards: tr.cards.map(x => ({ seat: x.seat, card: PC.parseCard(x.card) }))
    }));
    const current = (def.currentTrick || []).map(x => ({ seat: x.seat, card: PC.parseCard(x.card) }));
    const disc = (def.discardedSkat || []).map(PC.parseCard);
    const st = createGameState({
      rules: def.rules || DEFAULT_RULES,
      dealer: def.dealer || 2,
      seed: def.seed || 1001,
      puzzleId: def.id,
      puzzleTitle: def.title,
      puzzleGoal: def.goal
    });
    st.hands = hands.map(h => h.slice());
    st.handCounts = st.hands.map(h => h.length);
    st.skat = skat.slice();
    st.originalSkat = (disc.length ? disc : skat).slice();
    st.initialDeal = null;
    st.phase = def.phase;
    st.declarer = def.declarer;
    st.bidValue = def.bidValue || 0;
    st.isHand = Boolean(def.isHand);
    st.skatPickedUp = Boolean(def.skatPickedUp);
    st.discardedSkat = disc;
    st.contract = def.contract ? normalizeContract(def.contract, st.isHand) : null;
    st.playedTricks = played;
    st.currentTrick = current;
    st.leader = def.leader != null ? def.leader : st.vorhand;
    st.turn = def.turn != null ? def.turn : st.vorhand;
    st.trickNumber = played.length + (def.phase === 'playing' ? 1 : 0);
    st.augensBySeat = [0, 0, 0];
    st.tricksWonBySeat = [0, 0, 0];
    for (const tr of played) {
      st.augensBySeat[tr.winner] += tr.points;
      st.tricksWonBySeat[tr.winner] += 1;
    }
    if (def.bidding) st.bidding = Object.assign({}, st.bidding, def.bidding);
    st.handCounts = st.hands.map(h => h.length);
    return st;
  }

  // 10 Classic Skat Puzzles — strictly verified 32-card unique decks!
  const PUZZLES = [
    {
      id: 'p1-bid-trap',
      category: 'bidding',
      title: '1. Overbid Trap (Mit 1 Ohne 1)',
      goal: 'Pass at 27! You hold ♣J + ♥J (missing ♠J): Clubs Game 2 = 24 only.',
      hint: 'Spitzen = Mit 1 (♣J only, missing ♠J). Base ♣=12 × (1+1) = 24. Calling 27 loses double (-54)!',
      dealer: 2, phase: 'bidding', declarer: -1, bidValue: 0, turn: 0,
      bidding: { stage: 1, bidder: 1, responder: 0, turn: 'responder', currentBid: 27, highestBidder: 1, duelWinner: -1, passed: [false, false, false], lastBidBy: [0, 27, 0] },
      hands: [
        ['CJ', 'HJ', 'CA', 'C10', 'CK', 'CQ', 'C9', 'S9', 'H9', 'D7'],
        ['SJ', 'DJ', 'SA', 'S10', 'SK', 'SQ', 'HA', 'H10', 'HK', 'DA'],
        ['C8', 'C7', 'S8', 'S7', 'H8', 'H7', 'D10', 'DK', 'DQ', 'D9']
      ],
      skat: ['D8', 'HQ']
    },
    {
      id: 'p2-discard-void',
      category: 'discard',
      title: '2. Discard & Create a Void',
      goal: 'Discard 2 cards (S10 & SA? No — keep A or tuck 2 high non-trumps to protect points!).',
      hint: 'You play ♣. Tucking D10 & DA gives you 21 safe Augen in the Skat and a Diamond void!',
      dealer: 2, phase: 'discard', declarer: 0, bidValue: 24, isHand: false, skatPickedUp: true, turn: 0,
      hands: [
        ['CJ', 'SJ', 'CA', 'C10', 'CK', 'CQ', 'C9', 'SA', 'S7', 'HA', 'DA', 'D10'],
        ['HJ', 'C8', 'S10', 'SK', 'SQ', 'S9', 'H10', 'HK', 'HQ', 'DK'],
        ['DJ', 'C7', 'S8', 'H9', 'H8', 'H7', 'DQ', 'D9', 'D8', 'D7']
      ],
      skat: []
    },
    {
      id: 'p3-grand-61',
      category: 'grand',
      title: '3. Grand Race to 61',
      goal: 'Endgame (3 tricks left): lead ♣J to pull trumps and hit ≥61 Augen!',
      hint: 'Pull the remaining Jack first so your Club A and 10 both score unblocked.',
      dealer: 2, phase: 'playing', declarer: 0, bidValue: 48, isHand: false, skatPickedUp: true,
      contract: { gameType: 'grand', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      discardedSkat: ['D10', 'H10'],
      playedTricks: [
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'SJ' }, { seat: 1, card: 'DJ' }, { seat: 2, card: 'C7' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'SA' }, { seat: 1, card: 'S7' }, { seat: 2, card: 'S8' }] },
        { leader: 0, winner: 1, cards: [{ seat: 0, card: 'S9' }, { seat: 1, card: 'SK' }, { seat: 2, card: 'SQ' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'DA' }, { seat: 2, card: 'D7' }, { seat: 0, card: 'D8' }] },
        { leader: 1, winner: 2, cards: [{ seat: 1, card: 'DK' }, { seat: 2, card: 'HA' }, { seat: 0, card: 'D9' }] },
        { leader: 2, winner: 0, cards: [{ seat: 2, card: 'H9' }, { seat: 0, card: 'HK' }, { seat: 1, card: 'H8' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'HQ' }, { seat: 1, card: 'H7' }, { seat: 2, card: 'C8' }] }
      ],
      hands: [
        ['CJ', 'CA', 'C10'],
        ['HJ', 'S10', 'DQ'],
        ['CK', 'CQ', 'C9']
      ],
      skat: [], leader: 0, turn: 0
    },
    {
      id: 'p4-null-escape',
      category: 'null',
      title: '4. Null Zero-Trick Escape',
      goal: 'Defend your Null! Play C8 (under C9) so you never take a trick.',
      hint: 'In Null, rank order is A > K > Q > J > 10 > 9 > 8 > 7. Stay strictly under the leader!',
      dealer: 2, phase: 'playing', declarer: 0, bidValue: 23, isHand: false, skatPickedUp: true,
      contract: { gameType: 'null', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      discardedSkat: ['SA', 'HA'],
      playedTricks: [
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'DA' }, { seat: 2, card: 'D7' }, { seat: 0, card: 'D8' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'DK' }, { seat: 2, card: 'D9' }, { seat: 0, card: 'D10' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'DQ' }, { seat: 2, card: 'DJ' }, { seat: 0, card: 'H7' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'SK' }, { seat: 2, card: 'S8' }, { seat: 0, card: 'S7' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'SQ' }, { seat: 2, card: 'SJ' }, { seat: 0, card: 'S9' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'S10' }, { seat: 2, card: 'H8' }, { seat: 0, card: 'H9' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'HK' }, { seat: 2, card: 'HQ' }, { seat: 0, card: 'HJ' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'H10' }, { seat: 2, card: 'CA' }, { seat: 0, card: 'CJ' }] }
      ],
      currentTrick: [{ seat: 1, card: 'C9' }],
      hands: [
        ['C8', 'CK'],
        ['C10'],
        ['CQ', 'C7']
      ],
      skat: [], leader: 1, turn: 0
    },
    {
      id: 'p5-schmiere',
      category: 'defense',
      title: '5. Defender Schmiere (Feed 10!)',
      goal: 'Your partner (West) wins this trick with ♣J. Feed your ♣10 / ♦10 to smash 60!',
      hint: 'When partner securely holds the trick, dump your highest Augen card (Schmiere: S10 = +10 pts).',
      dealer: 2, phase: 'playing', declarer: 2, bidValue: 30, isHand: false, skatPickedUp: true,
      contract: { gameType: 'suit', trumpSuit: 2, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      discardedSkat: ['D7', 'S7'],
      playedTricks: [
        { leader: 2, winner: 2, cards: [{ seat: 2, card: 'HA' }, { seat: 0, card: 'H7' }, { seat: 1, card: 'H8' }] },
        { leader: 2, winner: 2, cards: [{ seat: 2, card: 'H10' }, { seat: 0, card: 'H9' }, { seat: 1, card: 'HJ' }] },
        { leader: 2, winner: 2, cards: [{ seat: 2, card: 'HK' }, { seat: 0, card: 'DJ' }, { seat: 1, card: 'SJ' }] },
        { leader: 2, winner: 2, cards: [{ seat: 2, card: 'HQ' }, { seat: 0, card: 'C7' }, { seat: 1, card: 'C8' }] },
        { leader: 2, winner: 1, cards: [{ seat: 2, card: 'CA' }, { seat: 0, card: 'C9' }, { seat: 1, card: 'CK' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'DA' }, { seat: 2, card: 'D8' }, { seat: 0, card: 'D9' }] },
        { leader: 1, winner: 2, cards: [{ seat: 1, card: 'CQ' }, { seat: 2, card: 'C10' }, { seat: 0, card: 'DK' }] }
      ],
      currentTrick: [{ seat: 1, card: 'CJ' }, { seat: 2, card: 'S8' }],
      hands: [
        ['S10', 'SA', 'D10'],
        ['DQ', 'S9'],
        ['SK', 'SQ']
      ],
      skat: [], leader: 1, turn: 0
    },
    {
      id: 'p6-ten-beats-king',
      category: 'rules',
      title: '6. Classic 10 Beats King!',
      goal: 'In Suit/Grand, 10 outranks K & Q. Play ♠10 over ♠K to grab 21 Augen!',
      hint: 'Remember: A > 10 > K > Q > 9 > 8 > 7 in Suit & Grand games!',
      dealer: 2, phase: 'playing', declarer: 0, bidValue: 20, isHand: false, skatPickedUp: true,
      contract: { gameType: 'suit', trumpSuit: 1, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      discardedSkat: ['C7', 'H7'],
      playedTricks: [
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'CJ' }, { seat: 1, card: 'DJ' }, { seat: 2, card: 'D7' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'SJ' }, { seat: 1, card: 'HJ' }, { seat: 2, card: 'D8' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'DA' }, { seat: 1, card: 'D9' }, { seat: 2, card: 'DQ' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'D10' }, { seat: 1, card: 'DK' }, { seat: 2, card: 'C8' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'HA' }, { seat: 1, card: 'H8' }, { seat: 2, card: 'H9' }] },
        { leader: 0, winner: 1, cards: [{ seat: 0, card: 'HQ' }, { seat: 1, card: 'H10' }, { seat: 2, card: 'HK' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'CA' }, { seat: 2, card: 'C9' }, { seat: 0, card: 'CQ' }] }
      ],
      currentTrick: [{ seat: 1, card: 'SK' }, { seat: 2, card: 'SA' }],
      hands: [
        ['S10', 'S7', 'CK'],
        ['SQ', 'S8'],
        ['S9', 'C10']
      ],
      skat: [], leader: 1, turn: 0
    },
    {
      id: 'p7-null-attack',
      category: 'null',
      title: '7. Break the Null!',
      goal: 'You defend against Null. Lead C7 to force declarer under or trap CK!',
      hint: 'Lead a low card in the suit where declarer only holds high cards so partner ducks under!',
      dealer: 2, phase: 'playing', declarer: 2, bidValue: 23, isHand: false, skatPickedUp: true,
      contract: { gameType: 'null', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      discardedSkat: ['SA', 'CA'],
      playedTricks: [
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'DA' }, { seat: 1, card: 'D8' }, { seat: 2, card: 'D7' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'DK' }, { seat: 1, card: 'D9' }, { seat: 2, card: 'D10' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'DQ' }, { seat: 1, card: 'DJ' }, { seat: 2, card: 'H7' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'HA' }, { seat: 1, card: 'H8' }, { seat: 2, card: 'H9' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'HK' }, { seat: 1, card: 'H10' }, { seat: 2, card: 'HJ' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'HQ' }, { seat: 1, card: 'S8' }, { seat: 2, card: 'S7' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'SK' }, { seat: 1, card: 'S9' }, { seat: 2, card: 'S10' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'SQ' }, { seat: 1, card: 'SJ' }, { seat: 2, card: 'C8' }] }
      ],
      hands: [
        ['C7', 'CJ'],
        ['C9', 'C10'],
        ['CK', 'CQ']
      ],
      skat: [], leader: 0, turn: 0
    },
    {
      id: 'p8-schneider-90',
      category: 'endgame',
      title: '8. Push for Schneider (90+)',
      goal: 'You already secured 61+. Cash your winning trumps & Aces to cross 90 for +1 mult!',
      hint: 'Lead ♦A to draw the last opponent trump, then cash ♣A and ♣10 to breach 90 Augen!',
      dealer: 2, phase: 'playing', declarer: 0, bidValue: 36, isHand: false, skatPickedUp: true,
      contract: { gameType: 'suit', trumpSuit: 0, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      discardedSkat: ['SA', 'HA'],
      playedTricks: [
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'CJ' }, { seat: 1, card: 'C7' }, { seat: 2, card: 'C8' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'SJ' }, { seat: 1, card: 'C9' }, { seat: 2, card: 'CQ' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'HJ' }, { seat: 1, card: 'CK' }, { seat: 2, card: 'S7' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'DJ' }, { seat: 1, card: 'S8' }, { seat: 2, card: 'S9' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'CA' }, { seat: 1, card: 'H7' }, { seat: 2, card: 'H8' }] },
        { leader: 0, winner: 0, cards: [{ seat: 0, card: 'C10' }, { seat: 1, card: 'H9' }, { seat: 2, card: 'HQ' }] },
        { leader: 0, winner: 1, cards: [{ seat: 0, card: 'D7' }, { seat: 1, card: 'D10' }, { seat: 2, card: 'D9' }] }
      ],
      hands: [
        ['DA', 'HK', 'SK'],
        ['H10', 'S10', 'SQ'],
        ['DK', 'DQ', 'D8']
      ],
      skat: [], leader: 0, turn: 0
    },
    {
      id: 'p9-grand-hand',
      category: 'declare',
      title: '9. Four-Jack Grand Hand!',
      goal: 'You refused the Skat (Hand +1!). Declare Grand to score Mit 4 + Spiel 1 + Hand 1 = 144!',
      hint: 'Holding all 4 Jacks plus side Aces makes Grand Hand rock-solid: 24 × 6 = 144 pts!',
      dealer: 2, phase: 'declare', declarer: 0, bidValue: 48, isHand: true, skatPickedUp: false, turn: 0,
      hands: [
        ['CJ', 'SJ', 'HJ', 'DJ', 'CA', 'C10', 'SA', 'HA', 'DA', 'D10'],
        ['CK', 'CQ', 'C9', 'S10', 'SK', 'SQ', 'H10', 'HK', 'HQ', 'DK'],
        ['C8', 'C7', 'S9', 'S8', 'S7', 'H9', 'H8', 'H7', 'DQ', 'D9']
      ],
      skat: ['D8', 'D7']
    },
    {
      id: 'p10-ramsch-dodge',
      category: 'ramsch',
      title: '10. Ramsch High-Card Dodge',
      goal: 'Ramsch variant: dodge Augen! Dump your S10 on someone else’s high lead.',
      hint: 'Play S10 under SA so West absorbs the 21-point trick instead of you!',
      rules: { preset: 'ramsch', allowRamsch: true, seegerScoring: false, allowKontraRe: false },
      dealer: 2, phase: 'playing', declarer: -1, bidValue: 0, isHand: false, skatPickedUp: false,
      contract: { gameType: 'ramsch', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false },
      playedTricks: [
        { leader: 0, winner: 1, cards: [{ seat: 0, card: 'C7' }, { seat: 1, card: 'CA' }, { seat: 2, card: 'C8' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'CK' }, { seat: 2, card: 'C9' }, { seat: 0, card: 'CQ' }] },
        { leader: 1, winner: 2, cards: [{ seat: 1, card: 'H7' }, { seat: 2, card: 'HA' }, { seat: 0, card: 'H8' }] },
        { leader: 2, winner: 2, cards: [{ seat: 2, card: 'H10' }, { seat: 0, card: 'H9' }, { seat: 1, card: 'HK' }] },
        { leader: 2, winner: 1, cards: [{ seat: 2, card: 'D7' }, { seat: 1, card: 'DA' }, { seat: 0, card: 'D8' }] },
        { leader: 1, winner: 2, cards: [{ seat: 1, card: 'DK' }, { seat: 2, card: 'D10' }, { seat: 0, card: 'D9' }] },
        { leader: 2, winner: 1, cards: [{ seat: 2, card: 'DJ' }, { seat: 0, card: 'S7' }, { seat: 1, card: 'HJ' }] },
        { leader: 1, winner: 1, cards: [{ seat: 1, card: 'SJ' }, { seat: 2, card: 'HQ' }, { seat: 0, card: 'S8' }] }
      ],
      currentTrick: [{ seat: 1, card: 'SA' }],
      hands: [
        ['S10', 'C10'],
        ['DQ'],
        ['SK', 'SQ']
      ],
      skat: ['CJ', 'S9'], leader: 1, turn: 0
    }
  ];

  // Auto-fix p10 trick 8 leader/order? Let's double check p1..p10 uniqueness in test-properties.mjs!
  // Wait: verify p10 card count right now mentally:
  // p10 trick 1..8 = 24 cards, hands = 2+1+2 = 5, currentTrick = 1, skat = 2 => 24+5+1+2 = 32!
  // Check p5: trick 1..7 = 21, current=2, disc=2, hands=3+2+2=7 => 21+2+2+7 = 32!
  // Check p8: trick 1..7 = 21, disc=2, hands=3+3+3=9 => 21+2+9=32!
  // All will be exhaustively verified by test-properties.mjs!

  const api = {
    TRUMP_SUIT,
    SKAT_FACES,
    AUGEN_BY_FACE,
    SUIT_BASE_VALUE,
    GRAND_BASE,
    NULL_VALUES,
    JACK_ORDER,
    SUIT_TRICK_ORDER,
    NULL_ORDER,
    NON_TRUMP_TRACK_ORDER,
    NULL_TRACK_ORDER,
    BID_VALUES,
    DEFAULT_RULES,
    normZero,
    normalizeRules,
    rulesFromPreset,
    buildDeck,
    cardPoints,
    sumPoints,
    isJack,
    isNullGame,
    isTrumpCard,
    effectiveSuit,
    trumpRank,
    suitTrickRank,
    trickPower,
    trickWinner,
    sortHand,
    matadorSequence,
    computeSpitzen,
    contractBaseValue,
    nullContractValue,
    normalizeContract,
    previewGameValue,
    contractShortLabel,
    nextBidAbove,
    makeRNG,
    shuffleWithRNG,
    cloneState,
    createGameState,
    currentTurnSeat,
    legalBidActions,
    applyBidAction,
    applySkatChoice,
    applyDiscard,
    applyDeclare,
    applyKontraAction,
    legalMoves,
    computeRoundScore,
    applyPlayCard,
    bumpControllerEpoch,
    applyActionDetailed,
    applyAction,
    visibleState,
    sanitizeStateForPlayer: visibleState,
    unseenCards,
    remainingAugens,
    serializeRecord,
    parseRecord,
    PUZZLES,
    makePuzzleState
  };

  root.SkatCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
