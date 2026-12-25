// Gate 4: Isolated Targeted Mutation Testing (12 P0/P1 Mutants -> 100% KILLED)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const require = createRequire(import.meta.url);
const PC = require('../poker-cards.js');
const baseSrc = readFileSync(new URL('../skat-core.js', import.meta.url), 'utf8');

function loadMutated(source) {
  const mod = { exports: {} };
  runInNewContext(source, {
    module: mod,
    exports: mod.exports,
    require: id => (id === './poker-cards.js' ? PC : require(id)),
    PokerCards: PC,
    console
  });
  return mod.exports;
}

function oracleCheck(SC) {
  // 1. Augen sum == 120
  assert.equal(SC.sumPoints(SC.buildDeck()), 120);
  // 2. Card points exact
  assert.equal(SC.cardPoints(PC.parseCard('CA')), 11);
  assert.equal(SC.cardPoints(PC.parseCard('C10')), 10);
  assert.equal(SC.cardPoints(PC.parseCard('CK')), 4);
  assert.equal(SC.cardPoints(PC.parseCard('CQ')), 3);
  assert.equal(SC.cardPoints(PC.parseCard('CJ')), 2);
  // 3. Trump power (CJ > SJ > HJ > DJ > CA > C10 > CK)
  const cSuit = { gameType: 'suit', trumpSuit: 0 };
  assert.ok(SC.trickPower(PC.parseCard('CJ'), cSuit, 0) > SC.trickPower(PC.parseCard('SJ'), cSuit, 0));
  assert.ok(SC.trickPower(PC.parseCard('DJ'), cSuit, 0) > SC.trickPower(PC.parseCard('CA'), cSuit, 0));
  assert.ok(SC.trickPower(PC.parseCard('C10'), cSuit, 0) > SC.trickPower(PC.parseCard('CK'), cSuit, 0));
  // 4. Null order (A > K > Q > J > 10) & no Jack trump
  const nGame = { gameType: 'null', trumpSuit: null };
  assert.ok(SC.trickPower(PC.parseCard('CK'), nGame, 0) > SC.trickPower(PC.parseCard('CJ'), nGame, 0));
  assert.equal(SC.trickPower(PC.parseCard('DJ'), nGame, 0), 0);
  assert.equal(SC.isTrumpCard(PC.parseCard('CJ'), nGame), false);
  // 5. Suit bases
  assert.deepEqual(Array.from(SC.SUIT_BASE_VALUE), [12, 9, 10, 11]);
  assert.equal(SC.GRAND_BASE, 24);
  // 6. Spitzen Mit 2
  const sp = SC.computeSpitzen([PC.parseCard('CJ'), PC.parseCard('SJ'), PC.parseCard('DJ')], cSuit);
  assert.equal(sp.kind, 'mit');
  assert.equal(sp.count, 2);
  assert.equal(sp.baseMult, 3);
  // 7. Win >= 61 & loss at 60 & overbid double penalty
  const stWin = SC.createGameState({ seed: 11 });
  stWin.declarer = 0; stWin.bidValue = 24; stWin.isHand = false; stWin.contract = { gameType: 'suit', trumpSuit: 0, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false };
  stWin.initialDeal.hands[0] = [PC.parseCard('CJ'), PC.parseCard('CA'), PC.parseCard('C10'), PC.parseCard('CK'), PC.parseCard('CQ'), PC.parseCard('C9'), PC.parseCard('C8'), PC.parseCard('C7'), PC.parseCard('SA'), PC.parseCard('HA')];
  stWin.initialDeal.skat = [PC.parseCard('D7'), PC.parseCard('D8')];
  stWin.discardedSkat = [PC.parseCard('D7'), PC.parseCard('D8')];
  stWin.augensBySeat = [61, 59, 0]; stWin.tricksWonBySeat = [5, 5, 0];
  assert.equal(SC.computeRoundScore(stWin).won, true);
  stWin.augensBySeat = [60, 60, 0];
  assert.equal(SC.computeRoundScore(stWin).won, false);
  assert.equal(SC.computeRoundScore(stWin).seatDeltas[0], -48);
  // 8. Overbid loses double at min covering mult
  stWin.augensBySeat = [65, 55, 0]; stWin.bidValue = 30; // base 12 * mult 2 = 24 < 30 -> minMult 3 -> -72
  const ovRes = SC.computeRoundScore(stWin);
  assert.equal(ovRes.overbid, true);
  assert.equal(ovRes.won, false);
  assert.equal(ovRes.seatDeltas[0], -72);
  // 9. Schneider >= 90 adds +1 mult
  stWin.bidValue = 24; stWin.augensBySeat = [90, 30, 0];
  const snRes = SC.computeRoundScore(stWin);
  assert.equal(snRes.schneider, true);
  assert.equal(snRes.mult, 3);
  // 10. Null Hand = 35
  assert.equal(SC.nullContractValue({ isHand: true, isOuvert: false }), 35);
  // 11. Follow suit enforced
  const stPlay = SC.createGameState({ seed: 12 });
  stPlay.phase = 'playing'; stPlay.turn = 0; stPlay.contract = cSuit;
  stPlay.hands[0] = [PC.parseCard('CA'), PC.parseCard('SA')];
  stPlay.currentTrick = [{ seat: 2, card: PC.parseCard('CJ') }]; // CJ is Clubs effective suit!
  assert.deepEqual(Array.from(SC.legalMoves(stPlay, 0)), [PC.parseCard('CA')]);
  // 12. Strict visibleState hides opponent hand
  assert.equal(SC.visibleState(stPlay, 0).hands[1].length, 0);
}

// Baseline must pass!
oracleCheck(loadMutated(baseSrc));

const MUTANTS = [
  ['M01_ten_point_value', 'const AUGEN_BY_FACE = [11, 0, 0, 0, 0, 0, 0, 0, 0, 10, 2, 3, 4];', 'const AUGEN_BY_FACE = [11, 0, 0, 0, 0, 0, 0, 0, 0, 9, 2, 3, 4];'],
  ['M02_suit_base_clubs', 'const SUIT_BASE_VALUE = [12, 9, 10, 11];', 'const SUIT_BASE_VALUE = [11, 9, 10, 11];'],
  ['M03_grand_base_24', 'const GRAND_BASE = 24;', 'const GRAND_BASE = 22;'],
  ['M04_ten_beats_king', 'const SUIT_TRICK_ORDER = [0, 9, 12, 11, 8, 7, 6];', 'const SUIT_TRICK_ORDER = [0, 12, 9, 11, 8, 7, 6];'],
  ['M05_null_order_J_10', 'const NULL_ORDER = [0, 12, 11, 10, 9, 8, 7, 6];', 'const NULL_ORDER = [0, 10, 12, 11, 9, 8, 7, 6];'],
  ['M06_jack_trump_in_null', "if (!contract || contract.gameType === 'null') return false;", "if (!contract) return false;"],
  ['M07_spitzen_baseMult', 'baseMult: count + 1', 'baseMult: count'],
  ['M08_win_threshold_61', 'let goalMet = declarerPoints >= 61;', 'let goalMet = declarerPoints >= 60;'],
  ['M09_schneider_90', 'declarerPoints >= 90 || defendersPoints >= 90', 'declarerPoints >= 91 || defendersPoints >= 91'],
  ['M10_overbid_check', 'const overbid = gameValue < st.bidValue;\n\n    let goalMet', 'const overbid = false;\n\n    let goalMet'],
  ['M11_null_hand_35', 'hand: 35,', 'hand: 34,'],
  ['M12_vision_isolation', 'if (!isSpec && s === viewerSeat) return Array.isArray(st.hands[s]) ? st.hands[s].slice() : [];', 'if (s >= 0) return Array.isArray(st.hands[s]) ? st.hands[s].slice() : [];']
];

let killed = 0;
for (const [name, target, repl] of MUTANTS) {
  assert.ok(baseSrc.includes(target), `Mutant anchor missing: ${name}`);
  const mutatedSrc = baseSrc.replace(target, repl);
  let died = false;
  try {
    oracleCheck(loadMutated(mutatedSrc));
  } catch {
    died = true;
  }
  assert.ok(died, `SURVIVED mutant: ${name}!`);
  killed++;
}

console.log(`PASS mutation: ${killed}/${MUTANTS.length} mutants KILLED (100%)`);
