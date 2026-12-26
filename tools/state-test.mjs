/**
 * Skat Classic — 1,000-Game Headless Stability & Invariant Stress Test
 * Uses shared-invariants.mjs harness + SkatCore + SkatAI + SkatP2P.
 * Zero external dependencies (Node.js 18+).
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Invariants, runStressTest } from '../../webapp-kit/tools/shared-invariants.mjs';

const require = createRequire(import.meta.url);
const SC = require('../skat-core.js');
const AI = require('../skat-ai.js');
const P2P = require('../p2p-net.js');
const PC = require('../poker-cards.js');

const ALLOWED_PHASES = [
  'bidding',
  'skatChoice',
  'discard',
  'declare',
  'kontra',
  'playing',
  'roundEnd',
  'misdeal',
];

const SECRET_KEYS = [
  'hands',
  'hand',
  'seed',
  'initialDeal',
  'originalSkat',
  'skat',
  'discardedSkat',
  'processedReqIds',
  'actionLog',
  'undoStack',
  'redoStack',
  'proof',
];

function collectAllCards(state) {
  const all = [];
  for (const h of state.hands) all.push(...h);
  all.push(...state.skat, ...state.discardedSkat);
  for (const pc of state.currentTrick) all.push(pc.card);
  for (const tr of state.playedTricks) {
    for (const pc of tr.cards) all.push(pc.card);
  }
  return all;
}

function assertStrictIsolation(rawState, viewerSeat) {
  const vis = SC.sanitizeStateForPlayer(rawState, viewerSeat);
  const isEnd = rawState.phase === 'roundEnd' || rawState.phase === 'misdeal';
  const isOuvert = Boolean(rawState.contract && rawState.contract.isOuvert && rawState.declarer >= 0);

  // Forbidden internal keys must never appear on sanitized payload
  for (const key of ['seed', 'initialDeal', 'originalSkat', 'processedReqIds', 'actionLog', 'undoStack', 'redoStack', 'proof']) {
    assert.equal(key in vis, false, `[#8] sanitizeStateForPlayer leaked root.${key}`);
  }

  if (!isEnd) {
    for (let s = 0; s < 3; s++) {
      if (s === viewerSeat) continue;
      const isOpenDecl = isOuvert && s === rawState.declarer && (rawState.phase === 'playing' || rawState.phase === 'kontra');
      if (!isOpenDecl) {
        assert.equal(vis.hands[s].length, 0, `[#8] seat ${viewerSeat} leaked seat ${s} hand`);
      }
    }
    if (!(viewerSeat === rawState.declarer && rawState.phase === 'discard')) {
      assert.equal(vis.skat.length, 0, `[#8] seat ${viewerSeat} leaked hidden skat in phase ${rawState.phase}`);
    }
    if (!(viewerSeat === rawState.declarer && !rawState.isHand)) {
      assert.equal(vis.discardedSkat.length, 0, `[#8] seat ${viewerSeat} leaked hidden discardedSkat`);
    }
  }

  // Spectator filter must scrub raw internal state even if caller forgets to pre-sanitize!
  const specPayload = P2P.filterForSpectator({ type: 'state_sync', state: rawState, roomCode: 'TEST', roundNumber: rawState.roundNo });
  assert.ok(specPayload && specPayload.state, '[#8] filterForSpectator dropped valid state_sync');
  for (const key of ['seed', 'initialDeal', 'originalSkat', 'processedReqIds', 'actionLog', 'undoStack', 'redoStack', 'proof']) {
    assert.equal(key in specPayload.state, false, `[#8] filterForSpectator leaked raw state.${key}`);
  }
  if (!isEnd) {
    for (let s = 0; s < 3; s++) {
      const isOpenDecl = isOuvert && s === rawState.declarer && (rawState.phase === 'playing' || rawState.phase === 'kontra');
      if (!isOpenDecl) assert.equal(specPayload.state.hands[s].length, 0, `[#8] spectator leaked seat ${s} hand`);
    }
    assert.equal(specPayload.state.skat.length, 0, '[#8] spectator leaked skat');
    assert.equal(specPayload.state.discardedSkat.length, 0, '[#8] spectator leaked discardedSkat');
  }
  return vis;
}

const adapter = {
  createGame(seed) {
    const presetIdx = seed % 3;
    const preset = presetIdx === 0 ? 'official' : presetIdx === 1 ? 'ramsch' : 'tournament';
    return SC.createGameState({
      rules: SC.rulesFromPreset(preset),
      dealer: seed % 3,
      seed,
      roundNo: (seed % 50) + 1,
      initialScores: [0, 0, 0],
    });
  },

  isGameOver(state) {
    return state.phase === 'roundEnd' || state.phase === 'misdeal';
  },

  getCurrentActor(state) {
    return SC.currentTurnSeat(state);
  },

  getTotalResources(state) {
    return SC.sumPoints(collectAllCards(state));
  },

  generateRandomAction(state, actorId, rngSeed) {
    const vis = SC.visibleState(state, actorId);
    const level = (rngSeed % 4) + 1; // L1-L4: fast coverage across diverse lines

    if (state.phase === 'bidding') {
      const legal = SC.legalBidActions(vis);
      // Force occasional all-pass paths so Ramsch & misdeal branches get thoroughly exercised
      if (rngSeed % 5 === 0) return { kind: 'bid', seat: actorId, action: 'pass', value: 0 };
      const d = AI.chooseBid(vis, actorId, level, rngSeed);
      if (d.action === 'bid' && (!legal.bidOptions || !legal.bidOptions.includes(d.value))) {
        return { kind: 'bid', seat: actorId, action: 'pass', value: 0 };
      }
      return { kind: 'bid', seat: actorId, action: d.action, value: d.value };
    }
    if (state.phase === 'skatChoice') {
      // Cover both pick-up and Hand paths
      const pickUp = rngSeed % 4 !== 0;
      return { kind: 'skatChoice', seat: actorId, pickUp };
    }
    if (state.phase === 'discard') {
      const hand = vis.hands[actorId];
      // Deterministically pick 2 distinct cards via AI (or offset pair) for variety
      if (rngSeed % 3 === 0) {
        const pair = AI.chooseDiscard(vis, actorId, level, rngSeed);
        if (pair.length === 2) return { kind: 'discard', seat: actorId, cards: pair };
      }
      const i = rngSeed % hand.length;
      const j = (i + 1 + ((rngSeed >>> 3) % (hand.length - 1))) % hand.length;
      return { kind: 'discard', seat: actorId, cards: [hand[i], hand[j]] };
    }
    if (state.phase === 'declare') {
      const mod = rngSeed % 7;
      if (mod === 0) return { kind: 'declare', seat: actorId, contract: { gameType: 'null', isOuvert: state.isHand && (rngSeed % 2 === 0) } };
      if (mod === 1) return { kind: 'declare', seat: actorId, contract: { gameType: 'grand', isOuvert: false } };
      const c = AI.chooseDeclaration(vis, actorId, level);
      return { kind: 'declare', seat: actorId, contract: c };
    }
    if (state.phase === 'kontra') {
      if (state.kontraLevel === 0) {
        return { kind: 'kontra', seat: actorId, action: rngSeed % 4 === 0 ? 'kontra' : 'pass' };
      }
      return { kind: 'kontra', seat: actorId, action: rngSeed % 3 === 0 ? 're' : 'pass' };
    }
    if (state.phase === 'playing') {
      const legal = SC.legalMoves(state, actorId);
      assert.ok(legal.length > 0, `Seat ${actorId} has no legal moves while playing`);
      if (rngSeed % 4 === 0) {
        return { kind: 'play', seat: actorId, card: legal[rngSeed % legal.length] };
      }
      const card = AI.choosePlay(vis, actorId, Math.min(4, level), rngSeed);
      return { kind: 'play', seat: actorId, card: legal.includes(card) ? card : legal[0] };
    }
    throw new Error(`Unexpected phase: ${state.phase}`);
  },

  applyAction(state, action) {
    return SC.applyAction(state, action);
  },

  simulateReconnectTakeover(state) {
    const prevEpoch = state.controllerEpoch;
    const prevSeq = state.seq;
    SC.bumpControllerEpoch(state);
    assert.equal(state.controllerEpoch, prevEpoch + 1, '[#3] controllerEpoch did not increment');
    assert.equal(state.seq, prevSeq + 1, '[#9] seq did not increment on takeover');
    // Stale AI decision with old epoch must be silently ignored
    const before = JSON.stringify(state);
    const turnSeat = SC.currentTurnSeat(state);
    if (turnSeat >= 0) {
      SC.applyAction(state, { kind: 'bid', seat: turnSeat, action: 'pass', value: 0, expectedEpoch: prevEpoch });
      assert.equal(JSON.stringify(state), before, '[#3] Stale controllerEpoch action was not dropped');
    }
    return state;
  },

  serialize(state) {
    return JSON.stringify(state);
  },

  deserialize(raw) {
    return JSON.parse(raw);
  },

  sanitizeStateForPlayer(state, playerId) {
    return assertStrictIsolation(state, playerId);
  },

  deriveUIState(state, playerId) {
    const vis = SC.visibleState(state, playerId);
    SC.remainingAugens(vis, playerId);
    SC.currentTurnSeat(state);
    if (state.phase === 'playing' && playerId >= 0) SC.legalMoves(state, playerId);
  },

  checkCustomInvariants(state, expectedTotal) {
    assert.equal(expectedTotal, 120, 'Skat deck must always sum to 120 Augen');
    const cards = collectAllCards(state);
    assert.equal(cards.length, 32, `Card conservation broken: ${cards.length}`);
    assert.equal(new Set(cards).size, 32, 'Duplicate card detected');
    for (let s = 0; s < 3; s++) {
      assert.equal(state.handCounts[s], state.hands[s].length, `handCounts mismatch at seat ${s}`);
      assert.equal(Number.isInteger(state.augensBySeat[s]), true, 'Non-integer augens');
      assert.equal(Number.isInteger(state.tricksWonBySeat[s]), true, 'Non-integer tricksWon');
    }
    if (state.phase === 'roundEnd' || state.phase === 'misdeal') {
      assert.ok(state.result, 'Ended state missing result');
      assert.equal(SC.currentTurnSeat(state), -1, 'Ended state must have turn = -1');
      for (let s = 0; s < 3; s++) {
        assert.equal(Number.isInteger(state.result.seatDeltas[s]), true, 'Non-integer seatDelta');
        assert.equal(Object.is(state.result.seatDeltas[s], -0), false, '-0 delta detected');
      }
    }
  },

  cleanup() {
    // Pure engine state has no timers or sockets; ensure references are dropped cleanly.
    if (typeof global.gc === 'function') global.gc();
  },
};

// Focused regression checks for targeted KNOWN_BUGS fixes
{
  // Atomic discard: rejecting invalid second card must NOT remove first card
  const st = SC.createGameState({ dealer: 0, seed: 101 }); // vorhand=1, mittelhand=2, hinterhand=0
  SC.applyBidAction(st, SC.currentTurnSeat(st), 'pass', 0); // mittelhand (2)
  SC.applyBidAction(st, SC.currentTurnSeat(st), 'pass', 0); // hinterhand (0)
  SC.applyBidAction(st, SC.currentTurnSeat(st), 'bid', 18); // vorhand (1)
  SC.applySkatChoice(st, 1, true);
  const origHand = st.hands[1].slice();
  assert.throws(() => SC.applyDiscard(st, 1, [origHand[0], 99]));
  assert.deepEqual(st.hands[1], origHand, 'Failed discard mutated hand');

  // Boolean / null / '' / NaN penetration checks & invalid Kontra action
  assert.throws(() => SC.applyAction(st, { kind: 'bid', seat: false, action: 'pass' }));
  const bst = SC.createGameState({ dealer: 0, seed: 102 });
  const bSeat = SC.currentTurnSeat(bst);
  assert.throws(() => SC.applyBidAction(bst, bSeat, 'bid', null));
  assert.throws(() => SC.applyBidAction(bst, bSeat, 'bid', ''));
  assert.throws(() => SC.applyBidAction(bst, bSeat, 'bid', true));
  assert.throws(() => SC.applyBidAction(bst, bSeat, 'bid', NaN));

  // Built-in spectator blacklist without MentalPoker global
  assert.equal(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'private', d: 'secret' }), null);
  assert.equal(P2P.filterForSpectator({ type: 'undo_request', fromSeat: 1 }), null);
  assert.equal(P2P.filterForSpectator({ type: 'action', kind: 'play', card: PC.parseCard('CJ') }), null);

  // Round-end idempotency & stale-seq ordering (KNOWN_BUGS #15)
  const mst = SC.createGameState({ rules: SC.rulesFromPreset('official'), dealer: 0, seed: 103 });
  const s1 = SC.currentTurnSeat(mst);
  SC.applyAction(mst, { kind: 'bid', seat: s1, action: 'pass', reqId: 'b1' });
  const s2 = SC.currentTurnSeat(mst);
  SC.applyAction(mst, { kind: 'bid', seat: s2, action: 'pass', reqId: 'b2' });
  const s3 = SC.currentTurnSeat(mst);
  SC.applyAction(mst, { kind: 'bid', seat: s3, action: 'pass', reqId: 'b3' });
  assert.equal(mst.phase, 'misdeal');
  const snap = JSON.stringify(mst);
  assert.equal(JSON.stringify(SC.applyAction(mst, { kind: 'bid', seat: s3, action: 'pass', reqId: 'b3' })), snap);
  assert.equal(JSON.stringify(SC.applyAction(mst, { kind: 'bid', seat: s3, action: 'pass', seq: 0 })), snap);

  // Non-integer viewerSeat treated as spectator
  const specVis = SC.visibleState(bst, false);
  assert.deepEqual(specVis.hands, [[], [], []]);
}

runStressTest(adapter, {
  games: 1000,
  maxActionsPerGame: 200,
  baseSeed: 1000,
  allowedStates: ALLOWED_PHASES,
  allowNegativeChips: true,
  maxHeapGrowthMB: 50,
  secretKeys: SECRET_KEYS,
  label: 'skat',
});
