// Gate 5: Mental Poker 257-bit SRA (deckSize: 32 Mode A + Single-Player Skat Decryption) & P2P Adversarial Tests
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const MP = require('../mental-poker.js');
const P2P = require('../p2p-net.js');
const SC = require('../skat-core.js');

// 1. Check unique channel prefix
assert.equal(P2P.PEER_PREFIX, 'taione-skt-');

// 2. SRA Mode A with deckSize=32, handSize=10 (30 dealt + 2 encrypted Skat slots!)
const session = MP.runFullProtocol(['s0', 's1', 's2'], { deckSize: 32, handSize: 10 });
const hands = session.dealHands();
assert.equal(hands.s0.length, 10);
assert.equal(hands.s1.length, 10);
assert.equal(hands.s2.length, 10);
assert.equal(session.plan.publicStock.length, 2, '2 encrypted Skat slots must remain');

// Verify all 32 slots decrypt to a strict bijection 0..31
const lookup = MP.buildCardLookup(32);
const skatCards = session.plan.publicStock.map(slot =>
  MP.unsealSlotCard(session.relockedDeck, slot, session.participants.map(p => p.cardKeys[slot].d), lookup)
);
const allSlots = [...hands.s0, ...hands.s1, ...hands.s2, ...skatCards];
assert.equal(allSlots.length, 32);
assert.equal(new Set(allSlots).size, 32);

// Verify single-player Skat decryption does NOT leak without ALL 3 keys (peers release ONLY to declarer)
const slot30 = session.plan.publicStock[0];
assert.throws(() => MP.unsealSlotCard(session.relockedDeck, slot30, [
  session.participants[1].cardKeys[slot30].d,
  session.participants[2].cardKeys[slot30].d
], lookup), 'Missing declarer key must fail to unseal Skat');

// 3. Post-round proof verification succeeds on honest run
const proof = session.buildProofBundle();
assert.equal(MP.verifyProofBundle(proof).ok, true);

// 4. Adversarial tamper detection: mutate relock transcript -> MUST fail
const badProof1 = JSON.parse(JSON.stringify(proof));
badProof1.relockTranscript[1][0] = badProof1.relockTranscript[1][1];
assert.equal(MP.verifyProofBundle(badProof1).ok, false);

// 5. Adversarial tamper detection: mutate shuffle transcript -> MUST fail
const badProof2 = JSON.parse(JSON.stringify(proof));
badProof2.shuffleTranscript[1][0] = badProof2.shuffleTranscript[1][1];
assert.equal(MP.verifyProofBundle(badProof2).ok, false);

// 6. Adversarial tamper detection: wrong prime -> MUST fail
const badProof3 = JSON.parse(JSON.stringify(proof));
badProof3.primeHex = '0' + badProof3.primeHex.slice(1);
assert.equal(MP.verifyProofBundle(badProof3).ok, false);

// 7. Key handover bundle allows graceful AI takeover on voluntary leave
const unrevealed = session.plan.publicStock.slice();
const bundle = MP.exportRemainingKeys(session.participants[1], unrevealed);
assert.equal(Object.keys(bundle.keys).length, 2);

// 8. Spectator filtering strictly strips private hands, Skat & private key envelopes!
assert.equal(P2P.filterForSpectator({ type: 'mp_hand_private', cards: [1, 2] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_skat_key', skat: [3, 4] }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_key_handover', keys: {} }), null);
assert.equal(P2P.filterForSpectator({ type: 'mp_card_key', scope: 'private', d: 'abc' }), null);

const syncMsg = {
  type: 'state_sync',
  state: {
    phase: 'playing',
    declarer: 0,
    contract: { gameType: 'suit', trumpSuit: 0, isOuvert: false },
    hands: [[1, 2, 3], [4, 5, 6], [7, 8, 9]],
    skat: [10, 11],
    discardedSkat: [12, 13],
    handCounts: [3, 3, 3]
  }
};
const specSync = P2P.filterForSpectator(syncMsg);
assert.deepEqual(specSync.state.hands, [[], [], []]);
assert.deepEqual(specSync.state.skat, []);
assert.deepEqual(specSync.state.discardedSkat, []);
assert.deepEqual(specSync.state.handCounts, [3, 3, 3]);

// In Ouvert, spectators DO see declarer's open hand (and still NOT defenders' or Skat!)
const ouvertSync = JSON.parse(JSON.stringify(syncMsg));
ouvertSync.state.contract.isOuvert = true;
const specOv = P2P.filterForSpectator(ouvertSync);
assert.deepEqual(specOv.state.hands[0], [1, 2, 3]);
assert.deepEqual(specOv.state.hands[1], []);
assert.deepEqual(specOv.state.skat, []);

// 9. Verify 32-card deck mapping bijection via SkatCore
const skatDeck = SC.buildDeck();
assert.equal(skatDeck.length, 32);
assert.equal(new Set(allSlots.map(i => skatDeck[i])).size, 32);

console.log('PASS crypto-p2p: 32-card SRA Mode A + Skat seal + 3 tamper vectors + handover + spectator filtering');
