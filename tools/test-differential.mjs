// Gate 1: Independent Reference Model Differential Testing for Skat Classic
// Does NOT reuse SkatCore scoring/ranking internals.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PC = require('../poker-cards.js');
const SC = require('../skat-core.js');
const AI = require('../skat-ai.js');

// ---- Independent Reference Model ----
const REF_AUGEN = { A: 11, '10': 10, K: 4, Q: 3, J: 2, '9': 0, '8': 0, '7': 0 };
const REF_BASE = { D: 9, H: 10, S: 11, C: 12, GRAND: 24 };
const REF_JACKS = ['CJ', 'SJ', 'HJ', 'DJ'];
const REF_TRICK_FACES = ['A', '10', 'K', 'Q', '9', '8', '7'];
const REF_NULL_FACES = ['A', 'K', 'Q', 'J', '10', '9', '8', '7'];
const SUIT_CHAR = ['C', 'D', 'H', 'S'];

function refCode(id) { return PC.cardCode(id); }
function refPts(id) {
  const c = refCode(id);
  return REF_AUGEN[c.slice(1)] ?? 0;
}
function refIsTrump(id, mode, trumpSuit) {
  const c = refCode(id);
  if (mode === 'null') return false;
  if (c.endsWith('J')) return true;
  if (mode === 'suit') return c[0] === SUIT_CHAR[trumpSuit];
  return false;
}
function refEffSuit(id, mode, trumpSuit) {
  const c = refCode(id);
  if (mode === 'null') return c[0];
  if (c.endsWith('J')) return mode === 'suit' ? SUIT_CHAR[trumpSuit] : 'T';
  return c[0];
}
function refPower(id, mode, trumpSuit, leadEff) {
  const c = refCode(id);
  const face = c.slice(1);
  if (mode === 'null') {
    if (c[0] !== leadEff) return 0;
    return 100 + (8 - REF_NULL_FACES.indexOf(face));
  }
  if (refIsTrump(id, mode, trumpSuit)) {
    const jPos = REF_JACKS.indexOf(c);
    if (jPos !== -1) return 214 - jPos;
    return 207 - REF_TRICK_FACES.indexOf(face);
  }
  if (refEffSuit(id, mode, trumpSuit) === leadEff) {
    return 107 - REF_TRICK_FACES.indexOf(face);
  }
  return 0;
}
function refSpitzen(codes12, mode, trumpSuit) {
  const seq = REF_JACKS.slice();
  if (mode === 'suit') {
    for (const f of REF_TRICK_FACES) seq.push(SUIT_CHAR[trumpSuit] + f);
  }
  const hasTop = codes12.includes(seq[0]);
  let m = 0;
  for (const s of seq) {
    if (codes12.includes(s) === hasTop) m++;
    else break;
  }
  return { kind: hasTop ? 'mit' : 'ohne', count: m, baseMult: m + 1 };
}
function refScore({ mode, trumpSuit, isHand, isOuvert, annSn, annSw, bidVal, declPts, declTricks, cards12, kontraLvl, seeger }) {
  const kMult = kontraLvl === 2 ? 4 : kontraLvl === 1 ? 2 : 1;
  if (mode === 'null') {
    const gVal = isOuvert && isHand ? 59 : isOuvert ? 46 : isHand ? 35 : 23;
    const over = gVal < bidVal;
    const won = declTricks === 0 && !over;
    const raw = won ? gVal : over ? -2 * Math.ceil(bidVal / gVal) * gVal : -2 * gVal;
    const d = raw * kMult + (seeger ? (won ? 50 : -50) : 0);
    return { won, over, gVal, declDelta: d === 0 ? 0 : d };
  }
  const base = mode === 'grand' ? REF_BASE.GRAND : REF_BASE[SUIT_CHAR[trumpSuit]];
  const sp = refSpitzen(cards12, mode, trumpSuit);
  const defPts = 120 - declPts;
  const schwarz = declTricks === 10 || declTricks === 0;
  const schneider = schwarz || declPts >= 90 || defPts >= 90;
  let mult = sp.baseMult;
  if (isHand) mult++;
  if (schneider) mult++;
  if (isHand && (annSn || annSw || isOuvert)) mult++;
  if (schwarz) mult++;
  if (isHand && (annSw || isOuvert)) mult++;
  if (isHand && isOuvert) mult++;
  const gVal = base * mult;
  const over = gVal < bidVal;
  let met = declPts >= 61;
  if ((annSn || annSw || isOuvert) && isHand && declPts < 90) met = false;
  if ((annSw || isOuvert) && isHand && declTricks !== 10) met = false;
  const won = met && !over;
  const raw = won ? gVal : over ? -2 * base * Math.ceil(bidVal / base) : -2 * gVal;
  const d = raw * kMult + (seeger ? (won ? 50 : -50) : 0);
  return { won, over, gVal, declDelta: d === 0 ? 0 : d };
}

// 1. Verify Augen sum = 120 exactly
const deck = SC.buildDeck();
let refSum = 0;
for (const c of deck) {
  assert.equal(SC.cardPoints(c), refPts(c));
  refSum += refPts(c);
}
assert.equal(refSum, 120);

// 2. Verify exhaustive pairwise trickPower agreement across all 6 modes (Suit C/D/H/S, Grand, Null)
let powerChecks = 0;
const modes = [
  { gameType: 'suit', trumpSuit: 0 },
  { gameType: 'suit', trumpSuit: 1 },
  { gameType: 'suit', trumpSuit: 2 },
  { gameType: 'suit', trumpSuit: 3 },
  { gameType: 'grand', trumpSuit: null },
  { gameType: 'null', trumpSuit: null }
];
for (const m of modes) {
  for (const lead of deck) {
    const leadEffProd = SC.effectiveSuit(lead, m);
    const leadEffRef = refEffSuit(lead, m.gameType, m.trumpSuit);
    for (const c of deck) {
      const p1 = SC.trickPower(c, m, leadEffProd);
      const p2 = refPower(c, m.gameType, m.trumpSuit, leadEffRef);
      assert.equal(p1, p2, `Power mismatch ${m.gameType}/${m.trumpSuit} lead=${refCode(lead)} card=${refCode(c)}`);
      powerChecks++;
    }
  }
}

// 3. Verify 4,000 synthetic scoring matrix cases (Spitzen, Hand, Schneider, Schwarz, Ouvert, Überreizt, Kontra/Re, Seeger)
let scoreChecks = 0;
const rng = SC.makeRNG(20261225);
for (let i = 0; i < 4000; i++) {
  const mode = ['suit', 'grand', 'null'][Math.floor(rng() * 3)];
  const trumpSuit = mode === 'suit' ? Math.floor(rng() * 4) : null;
  const isHand = rng() < 0.4;
  const isOuvert = (mode === 'null' || isHand) && rng() < 0.15;
  const annSw = mode !== 'null' && isHand && (isOuvert || rng() < 0.1);
  const annSn = mode !== 'null' && isHand && (annSw || rng() < 0.15);
  const shuffled = SC.shuffleWithRNG(deck, rng);
  const cards12 = shuffled.slice(0, 12);
  const declTricks = Math.floor(rng() * 11);
  const declPts = declTricks === 10 ? 120 : declTricks === 0 ? Math.floor(rng() * 31) : Math.floor(rng() * 121);
  const bidVal = SC.BID_VALUES[Math.floor(rng() * 20)];
  const kontraLvl = Math.floor(rng() * 3);
  const seeger = rng() < 0.5;

  const st = SC.createGameState({
    rules: { preset: seeger ? 'tournament' : 'official', allowRamsch: false, seegerScoring: seeger, allowKontraRe: kontraLvl > 0 },
    hands: [cards12.slice(0, 10), shuffled.slice(12, 22), shuffled.slice(22, 32)],
    skat: cards12.slice(10, 12)
  });
  st.declarer = 0;
  st.bidValue = bidVal;
  st.isHand = isHand;
  st.discardedSkat = isHand ? [] : cards12.slice(10, 12);
  st.contract = SC.normalizeContract({ gameType: mode, trumpSuit, isOuvert, announcedSchneider: annSn, announcedSchwarz: annSw }, isHand);
  st.kontraLevel = kontraLvl;
  const skatPts = SC.sumPoints(cards12.slice(10, 12));
  const safeDeclPts = Math.max(skatPts, declPts);
  st.augensBySeat = [safeDeclPts - skatPts, 120 - safeDeclPts, 0];
  st.tricksWonBySeat = [declTricks, Math.max(0, 10 - declTricks), 0];

  const prod = SC.computeRoundScore(st);
  const ref = refScore({
    mode, trumpSuit, isHand, isOuvert, annSn, annSw, bidVal,
    declPts: safeDeclPts, declTricks, cards12: cards12.map(refCode),
    kontraLvl, seeger
  });
  assert.equal(prod.won, ref.won, `won mismatch case ${i}`);
  assert.equal(prod.overbid, ref.over, `overbid mismatch case ${i}`);
  assert.equal(prod.gameValue, ref.gVal, `gameValue mismatch case ${i}`);
  assert.equal(prod.seatDeltas[0], ref.declDelta, `seatDelta mismatch case ${i}`);
  assert.equal(Object.is(prod.seatDeltas[0], -0), false, `no -0 allowed case ${i}`);
  scoreChecks++;
}

// 4. Simulate 2,000 full random games across official / ramsch / tournament variants
let games = 0;
for (let g = 0; g < 2000; g++) {
  const variant = g % 3 === 0 ? 'official' : g % 3 === 1 ? 'ramsch' : 'tournament';
  const st = SC.createGameState({ rules: SC.rulesFromPreset(variant), dealer: g % 3, seed: 5000 + g });
  let steps = 0;
  while (st.phase !== 'roundEnd' && st.phase !== 'misdeal') {
    assert.ok(++steps < 200, 'Infinite loop guard');
    const s = SC.currentTurnSeat(st);
    const vis = SC.visibleState(st, s);
    if (st.phase === 'bidding') {
      const d = AI.chooseBid(vis, s, 3, g * 31 + steps);
      SC.applyBidAction(st, s, d.action, d.value);
    } else if (st.phase === 'skatChoice') {
      const d = AI.chooseSkatChoice(vis, s, 3);
      SC.applySkatChoice(st, s, d.pickUp);
    } else if (st.phase === 'discard') {
      const pair = AI.chooseDiscard(vis, s, 3, g * 17 + steps);
      SC.applyDiscard(st, s, pair);
    } else if (st.phase === 'declare') {
      const c = AI.chooseDeclaration(vis, s, 3);
      SC.applyDeclare(st, s, c);
    } else if (st.phase === 'kontra') {
      const a = AI.chooseKontraAction(vis, s, 3);
      SC.applyKontraAction(st, s, a);
    } else if (st.phase === 'playing') {
      const card = AI.choosePlay(vis, s, 3, g * 13 + steps);
      SC.applyPlayCard(st, s, card);
    }
  }
  if (st.phase === 'roundEnd') {
    if (st.contract.gameType !== 'null') {
      const totalPts = st.result.augensBySeat[0] + st.result.augensBySeat[1] + st.result.augensBySeat[2];
      assert.equal(totalPts, 120, `Augen sum must equal 120 in game ${g}, got ${totalPts}`);
    }
    if (st.contract.gameType === 'ramsch') {
      assert.equal(st.rules.allowRamsch, true);
    }
  }
  games++;
}

console.log(`PASS differential: ${powerChecks} power pairs, ${scoreChecks} scoring cases, ${games} full games (0 mismatches)`);
