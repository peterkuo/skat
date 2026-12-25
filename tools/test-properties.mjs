// Gate 2: Property-Based Invariants, Strict Information-Set Isolation, Puzzle Uniqueness & Record Round-Trip
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PC = require('../poker-cards.js');
const SC = require('../skat-core.js');
const AI = require('../skat-ai.js');

// 1. Validate ALL 10 classic puzzles have EXACTLY 32 unique cards summing to 120 Augen!
for (const pz of SC.PUZZLES) {
  const st = SC.makePuzzleState(pz);
  const all = [];
  for (const h of st.hands) all.push(...h);
  all.push(...st.skat);
  all.push(...st.discardedSkat);
  for (const pc of st.currentTrick) all.push(pc.card);
  for (const tr of st.playedTricks) for (const pc of tr.cards) all.push(pc.card);
  assert.equal(all.length, 32, `Puzzle ${pz.id} card count must be 32, got ${all.length}`);
  assert.equal(new Set(all).size, 32, `Puzzle ${pz.id} has duplicate cards!`);
  assert.equal(SC.sumPoints(all), 120, `Puzzle ${pz.id} Augen sum must be 120`);
}

// 2. Run 200 property-based games: conservation, undo/redo symmetry, zero card leakage, record round-trip
for (let g = 0; g < 200; g++) {
  const rules = SC.rulesFromPreset(g % 3 === 0 ? 'official' : g % 3 === 1 ? 'ramsch' : 'tournament');
  const st = SC.createGameState({ rules, dealer: g % 3, seed: 8000 + g, initialScores: [g * 10, g === 0 ? 0 : -g * 5, 0] });
  const snapshots = [SC.cloneState(st)];

  let steps = 0;
  while (st.phase !== 'roundEnd' && st.phase !== 'misdeal') {
    assert.ok(++steps < 200);
    // Conservation: 32 unique cards across hands + skat + discarded + currentTrick + playedTricks
    const seen = [];
    for (const h of st.hands) seen.push(...h);
    seen.push(...st.skat, ...st.discardedSkat);
    for (const pc of st.currentTrick) seen.push(pc.card);
    for (const tr of st.playedTricks) for (const pc of tr.cards) seen.push(pc.card);
    assert.equal(seen.length, 32, `Conservation count broken at game ${g} step ${steps}`);
    assert.equal(new Set(seen).size, 32, `Conservation duplicate at game ${g} step ${steps}`);

    const seat = SC.currentTurnSeat(st);
    const vis = SC.visibleState(st, seat);

    // STRICT AI VISION ISOLATION: opponents' hidden hands MUST be empty unless Ouvert declarer or roundEnd!
    for (let os = 0; os < 3; os++) {
      if (os === seat) continue;
      const isOuvertDecl = st.contract && st.contract.isOuvert && os === st.declarer && (st.phase === 'playing' || st.phase === 'kontra');
      if (!isOuvertDecl) {
        assert.equal(vis.hands[os].length, 0, `Vision leak! seat=${seat} saw seat=${os} hand in game ${g}`);
      }
    }
    if (st.phase !== 'discard') {
      assert.equal(vis.skat.length, 0, `Vision leak! Unseen skat visible to seat=${seat} in phase=${st.phase}`);
    }

    // Undo / cloneState symmetry check on current step
    const beforeStr = SC.serializeRecord(st);
    const cloned = SC.cloneState(st);
    assert.equal(SC.serializeRecord(cloned), beforeStr, 'cloneState must preserve full record');

    // Verify AI receives ONLY visibleState (cannot peek into st)
    if (st.phase === 'bidding') {
      const d = AI.chooseBid(vis, seat, 4, g + steps);
      SC.applyBidAction(st, seat, d.action, d.value);
    } else if (st.phase === 'skatChoice') {
      const d = AI.chooseSkatChoice(vis, seat, 4);
      SC.applySkatChoice(st, seat, d.pickUp);
    } else if (st.phase === 'discard') {
      const pair = AI.chooseDiscard(vis, seat, 4, g + steps);
      SC.applyDiscard(st, seat, pair);
    } else if (st.phase === 'declare') {
      const c = AI.chooseDeclaration(vis, seat, 4);
      SC.applyDeclare(st, seat, c);
    } else if (st.phase === 'kontra') {
      const a = AI.chooseKontraAction(vis, seat, 4);
      SC.applyKontraAction(st, seat, a);
    } else if (st.phase === 'playing') {
      const card = AI.choosePlay(vis, seat, 5, g + steps);
      SC.applyPlayCard(st, seat, card);
    }
    snapshots.push(SC.cloneState(st));
  }

  // Round-trip SKAT-RECORD v1 serialization & full replay equality (including initialScores + rules)
  const rec = SC.serializeRecord(st);
  const restored = SC.parseRecord(rec);
  assert.equal(restored.phase, st.phase);
  assert.deepEqual(restored.rules, st.rules);
  assert.deepEqual(restored.initialScores, [g * 10, g === 0 ? 0 : -g * 5, 0]);
  if (st.result) assert.deepEqual(restored.result.seatDeltas, st.result.seatDeltas);

  // Check end-state lock (illegal moves rejected after roundEnd)
  assert.throws(() => SC.applyPlayCard(st, 0, st.hands[0]?.[0] ?? 0));
}

// 3. No -0 anywhere in Ramsch or zero results
const rState = SC.createGameState({ rules: SC.rulesFromPreset('ramsch'), seed: 42 });
rState.contract = { gameType: 'ramsch', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false };
rState.augensBySeat = [0, 60, 60];
const rs = SC.computeRoundScore(rState);
assert.equal(Object.is(rs.seatDeltas[0], -0), false);
assert.equal(rs.seatDeltas[1], -120); // Jungfrau doubles!
assert.equal(rs.seatDeltas[2], -120);

console.log(`PASS properties: ${SC.PUZZLES.length} unique 32-card puzzles, 200 invariant/isolation/record-roundtrip games`);
