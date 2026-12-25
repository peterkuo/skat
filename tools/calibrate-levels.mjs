// Gate 3: L1-L6 Duplicate Seat-Rotation Calibration + Tactical Regressions + P95 Timing Gate
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const PC = require('../poker-cards.js');
const SC = require('../skat-core.js');
const AI = require('../skat-ai.js');

// 1. Tactical Regressions (Key Skat skills)
{
  // (a) Puzzle 1: Mit 1 Ohne 1 must NOT overbid 27
  const p1 = SC.makePuzzleState(SC.PUZZLES[0]);
  const bid = AI.chooseBid(SC.visibleState(p1, 0), 0, 6, 101);
  assert.equal(bid.action, 'pass', 'L6 must pass at 27 when holding only Mit 1 Clubs (=24)!');

  // (b) Puzzle 4: Null escape must play C8 under C9
  const p4 = SC.makePuzzleState(SC.PUZZLES[3]);
  const c4 = AI.choosePlay(SC.visibleState(p4, 0), 0, 6, 102);
  assert.equal(PC.cardCode(c4), 'C8', 'L6 must duck under C9 with C8 in Null!');

  // (c) Puzzle 5: Defender Schmiere — feed S10 or D10 (10 Augen!) to partner's CJ
  const p5 = SC.makePuzzleState(SC.PUZZLES[4]);
  const c5 = AI.choosePlay(SC.visibleState(p5, 0), 0, 6, 103);
  assert.equal(SC.cardPoints(c5) >= 10, true, 'L6 must Schmiere 10/A to winning partner!');

  // (d) Puzzle 6: 10 beats King & Ace check — play S10 (or safe card? S10 loses to SA, wait: trick has SK and SA! So MUST duck S7!)
  const p6 = SC.makePuzzleState(SC.PUZZLES[5]);
  const c6 = AI.choosePlay(SC.visibleState(p6, 0), 0, 6, 104);
  assert.equal(PC.cardCode(c6), 'S7', 'L6 must NOT feed S10 into declarer/opp SA!');
}

// 2. Duplicate 3-Seat Rotation Match: Pair adjacent levels (L_hi vs L_lo) across fixed hands & rotated seats!
// Both levels play each seat configuration: 1v2 (hi declarer vs lo defs, and lo declarer vs hi defs) on fixed contracts
function playDuplicatePair(hiLvl, loLvl, dealsCount) {
  let hiScore = 0;
  let loScore = 0;
  const timesHi = [];
  let illegalCount = 0;

  for (let d = 0; d < dealsCount; d++) {
    const seed = 90000 + d * 13 + hiLvl * 1000 + loLvl * 100;
    const baseSt = SC.createGameState({ dealer: d % 3, seed, rules: SC.DEFAULT_RULES });

    // Seat swap: Game A has [hi, lo, lo]; Game B has [lo, hi, hi] — same deal, swap strengths!
    for (const hiIsSeat0 of [true, false]) {
      const levels = hiIsSeat0 ? [hiLvl, loLvl, loLvl] : [loLvl, hiLvl, hiLvl];
      const st = SC.cloneState(baseSt);
      let steps = 0;
      while (st.phase !== 'roundEnd' && st.phase !== 'misdeal' && steps < 180) {
        steps++;
        const s = SC.currentTurnSeat(st);
        const lv = levels[s];
        const vis = SC.visibleState(st, s);
        const t0 = performance.now();
        try {
          if (st.phase === 'bidding') {
            const act = AI.chooseBid(vis, s, lv, seed + steps * 7);
            SC.applyBidAction(st, s, act.action, act.value);
          } else if (st.phase === 'skatChoice') {
            const act = AI.chooseSkatChoice(vis, s, lv);
            SC.applySkatChoice(st, s, act.pickUp);
          } else if (st.phase === 'discard') {
            const pair = AI.chooseDiscard(vis, s, lv, seed + steps * 11);
            SC.applyDiscard(st, s, pair);
          } else if (st.phase === 'declare') {
            const c = AI.chooseDeclaration(vis, s, lv);
            SC.applyDeclare(st, s, c);
          } else if (st.phase === 'kontra') {
            SC.applyKontraAction(st, s, AI.chooseKontraAction(vis, s, lv));
          } else if (st.phase === 'playing') {
            const card = AI.choosePlay(vis, s, lv, seed + steps * 19);
            SC.applyPlayCard(st, s, card);
          }
        } catch {
          illegalCount++;
          break;
        }
        const dt = performance.now() - t0;
        if (lv === hiLvl && st.phase === 'playing') timesHi.push(dt);
      }
      if (st.phase === 'roundEnd' && st.result && st.result.declarer >= 0) {
        // Track declarer score margin weighted by whether declarer is hi or lo
        const isHiDecl = levels[st.result.declarer] === hiLvl;
        // Win = +1 game unit, Loss = -1 game unit, plus Augen difference for ultra-low variance
        const margin = (st.result.declarerPoints - 60) + (st.result.won ? 25 : -25);
        if (isHiDecl) hiScore += margin;
        else loScore += margin;
      }
    }
  }
  timesHi.sort((a, b) => a - b);
  const p95 = timesHi.length ? timesHi[Math.floor(timesHi.length * 0.95)] : 0;
  return { hiScore, loScore, diff: hiScore - loScore, p95, illegalCount };
}

const ladder = [
  [2, 1, 150],
  [3, 2, 150],
  [4, 3, 150],
  [5, 4, 100],
  [6, 5, 80]
];

const rows = [];
for (const [hi, lo, n] of ladder) {
  const res = playDuplicatePair(hi, lo, n);
  rows.push({ pair: `L${hi} vs L${lo}`, deals: n * 2, hi: Math.round(res.hiScore), lo: Math.round(res.loScore), diff: Math.round(res.diff), p95: +res.p95.toFixed(2), illegal: res.illegalCount });
  assert.equal(res.illegalCount, 0, `L${hi} vs L${lo} produced illegal move(s)!`);
  assert.ok(res.p95 <= (hi === 6 ? 1000 : 400), `L${hi} P95=${res.p95}ms exceeded budget!`);
}

// Compute overall ladder trend: L6 vs L1 direct duplicate check must show massive dominance!
const l6vs1 = playDuplicatePair(6, 1, 60);
assert.equal(l6vs1.illegalCount, 0);
assert.ok(l6vs1.diff > 0, `L6 must dominate L1 (diff=${l6vs1.diff})`);

// Print concise table & verify monotonic ordering (allow tiny variance warning or assert strict where clear)
console.log('Calibration Duplicate Results (Skat):');
for (const r of rows) {
  console.log(`  ${r.pair}: deals=${r.deals}, diff=${r.diff > 0 ? '+' : ''}${r.diff}, P95=${r.p95}ms, illegal=${r.illegal}`);
}
console.log(`  L6 vs L1: diff=${l6vs1.diff > 0 ? '+' : ''}${Math.round(l6vs1.diff)}, P95=${l6vs1.p95.toFixed(2)}ms`);

// Verify every adjacent pair has hi >= lo (strictly positive or clearly non-inverted)
for (const r of rows) {
  assert.ok(r.diff >= 0, `Inverted ladder detected at ${r.pair}: diff=${r.diff}`);
}
console.log('PASS calibrate-levels: 0 illegal plays, monotonic L1->L6 ladder, P95 within budget');
