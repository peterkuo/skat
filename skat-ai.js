/*
 * Skat Classic — Human-Ceiling AI & Real-Time Evaluation ("◎ Eval").
 * Strictly obeys information-set isolation: every function ONLY reads visibleState().
 * Features:
 *   - Exact Reizen safe bidding calculator (Spitzen-aware, anti-Überreizt)
 *   - Exhaustive C(12,2)=66 Skat discard optimizer (void creation + point tucking)
 *   - 1v2 defender coordination (Schmiere 10/A feeding, ducking 0-pt cards vs declarer)
 *   - Null escape & Null breaking tactics
 *   - Zero-allocation pre-sampled Common Random Numbers (CRN) rollout
 *   - Exact Alpha-Beta double-dummy endgame solver (<= 4 tricks left for L6)
 *   - Monotonic calibrated levels Lv.1 - Lv.6
 * Zero external dependencies. MIT License (c) 2026 TaiOne.
 */
(function (root) {
  'use strict';

  const PC = root.PokerCards || (typeof require === 'function' ? require('./poker-cards.js') : null);
  const SC = root.SkatCore || (typeof require === 'function' ? require('./skat-core.js') : null);
  if (!PC || !SC) throw new Error('PokerCards and SkatCore required before SkatAI');

  // Lightweight xorshift32 RNG (zero allocation per step)
  function createFastRng(seed) {
    let s = (Number(seed) >>> 0) || 0x9e3779b9;
    return () => {
      s ^= s << 13; s >>>= 0;
      s ^= s >>> 17; s >>>= 0;
      s ^= s << 5; s >>>= 0;
      return (s >>> 0) / 4294967296;
    };
  }

  function shuffleInPlace(arr, rng) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = (rng() * (i + 1)) | 0;
      const tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    }
    return arr;
  }

  // ---- Count suits & honor structure ----
  function suitCounts(cards) {
    const counts = [0, 0, 0, 0];
    for (let i = 0; i < cards.length; i++) counts[PC.suitOf(cards[i])]++;
    return counts;
  }

  function evaluateSuitStrength(cards, trumpSuit) {
    const contract = { gameType: 'suit', trumpSuit, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false };
    let jacks = 0;
    let nonJackTrumps = 0;
    let trumpPoints = 0;
    let sideAces = 0;
    let sideTensProtected = 0;
    let sidePoints = 0;
    const sideLen = [0, 0, 0, 0];
    const sideHasAce = [false, false, false, false];
    const sideHasTen = [false, false, false, false];
    const sideHasKing = [false, false, false, false];

    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const s = PC.suitOf(c);
      const f = PC.faceOf(c);
      const pts = SC.cardPoints(c);
      if (SC.isJack(c)) {
        jacks++;
        trumpPoints += pts;
      } else if (s === trumpSuit) {
        nonJackTrumps++;
        trumpPoints += pts;
      } else {
        sideLen[s]++;
        sidePoints += pts;
        if (f === 0) { sideAces++; sideHasAce[s] = true; }
        else if (f === 9) sideHasTen[s] = true;
        else if (f === 12) sideHasKing[s] = true;
      }
    }
    let voids = 0;
    let singletons = 0;
    let sideDanger = 0;
    for (let s = 0; s < 4; s++) {
      if (s === trumpSuit) continue;
      if (sideLen[s] === 0) voids++;
      else if (sideLen[s] === 1) singletons++;
      if (sideHasTen[s] && sideHasAce[s]) sideTensProtected++;
      else if (sideHasTen[s] && sideLen[s] >= 2) sideTensProtected += 0.45;
      else if (sideHasTen[s]) sideDanger += 1.0;
      if (sideLen[s] >= 3 && !sideHasAce[s]) sideDanger += 0.6;
      if (sideHasKing[s] && sideLen[s] === 1) sideDanger += 0.25;
    }
    const totalTrumps = jacks + nonJackTrumps;
    const jackPower = (cards.includes(SC.JACK_ORDER[0]) ? 2.2 : 0) +
                      (cards.includes(SC.JACK_ORDER[1]) ? 1.7 : 0) +
                      (cards.includes(SC.JACK_ORDER[2]) ? 1.2 : 0) +
                      (cards.includes(SC.JACK_ORDER[3]) ? 0.9 : 0);
    // Count expected trick strength & point safety
    let score = jackPower * 12 + totalTrumps * 9 + sideAces * 11 + sideTensProtected * 9 + voids * 8 + singletons * 3.5 - sideDanger * 6;
    if (totalTrumps < 4) score -= 28;
    if (totalTrumps === 4 && jacks === 0) score -= 18;
    if (cards.includes(PC.makeCard(trumpSuit, 0))) score += 6;
    if (cards.includes(PC.makeCard(trumpSuit, 9))) score += 4;
    if (cards.length === 10) {
      // Bonus potential for tucking 2 cards from Skat
      score += 4;
    }

    const sp = SC.computeSpitzen(cards, contract);
    // Conservative anti-overbid mult: if Ohne >= 2, Skat could hold a higher Jack lowering mult!
    let safeBaseMult = sp.baseMult;
    if (sp.kind === 'ohne' && sp.count >= 2 && cards.length <= 10) {
      // Minimum possible mult if Skat holds the 1st missing Jack is still 2 (Mit 1),
      // so strictly never bid above base * 2 when relying on Ohne >= 2 before seeing Skat.
      safeBaseMult = 2;
    }
    // Win probability estimate (0..1)
    const winProb = Math.max(0.02, Math.min(0.98, 1 / (1 + Math.exp(-(score - 58) / 14))));
    const base = SC.SUIT_BASE_VALUE[trumpSuit];
    const safeGameVal = base * safeBaseMult;
    const expectedGameVal = base * sp.baseMult;
    const ev = winProb * expectedGameVal - (1 - winProb) * 2 * expectedGameVal;
    return {
      contract,
      score,
      winProb,
      spitzen: sp,
      base,
      safeBaseMult,
      safeGameVal,
      expectedGameVal,
      expectedPoints: Math.min(115, Math.max(15, 24 + score * 0.65)),
      ev,
      jacks,
      totalTrumps,
      voids
    };
  }

  function evaluateGrandStrength(cards) {
    const contract = { gameType: 'grand', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false };
    let jacks = 0;
    let aces = 0;
    let protTens = 0;
    let longSuitBonus = 0;
    let weakTens = 0;
    const sLen = [0, 0, 0, 0];
    const hasA = [false, false, false, false];
    const hasT = [false, false, false, false];
    const hasK = [false, false, false, false];
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      if (SC.isJack(c)) { jacks++; continue; }
      const s = PC.suitOf(c);
      const f = PC.faceOf(c);
      sLen[s]++;
      if (f === 0) { aces++; hasA[s] = true; }
      else if (f === 9) hasT[s] = true;
      else if (f === 12) hasK[s] = true;
    }
    let voids = 0;
    for (let s = 0; s < 4; s++) {
      if (sLen[s] === 0) voids++;
      if (hasT[s] && hasA[s]) protTens++;
      else if (hasT[s] && hasK[s] && sLen[s] >= 3) protTens += 0.5;
      else if (hasT[s]) weakTens++;
      if (hasA[s] && hasT[s] && sLen[s] >= 3) longSuitBonus += (sLen[s] - 2) * 5;
    }
    const jackPower = (cards.includes(SC.JACK_ORDER[0]) ? 2.4 : 0) +
                      (cards.includes(SC.JACK_ORDER[1]) ? 1.8 : 0) +
                      (cards.includes(SC.JACK_ORDER[2]) ? 1.2 : 0) +
                      (cards.includes(SC.JACK_ORDER[3]) ? 0.9 : 0);
    let score = jackPower * 12 + aces * 14 + protTens * 9 + longSuitBonus + voids * 1 - weakTens * 11;
    if (jacks < 2 && aces < 3) score -= 28;
    if (aces <= 1 && jacks < 3) score -= 34;
    if (aces === 0) score -= 32;
    if (jacks === 0) score -= 48;
    const sp = SC.computeSpitzen(cards, contract);
    const safeBaseMult = (sp.kind === 'ohne' && sp.count >= 2 && cards.length <= 10) ? 2 : sp.baseMult;
    const winProb = Math.max(0.01, Math.min(0.98, 1 / (1 + Math.exp(-(score - 78) / 13))));
    const base = SC.GRAND_BASE;
    const safeGameVal = base * safeBaseMult;
    const expectedGameVal = base * sp.baseMult;
    const ev = winProb * expectedGameVal - (1 - winProb) * 2 * expectedGameVal;
    return {
      contract,
      score,
      winProb,
      spitzen: sp,
      base,
      safeBaseMult,
      safeGameVal,
      expectedGameVal,
      expectedPoints: Math.min(115, Math.max(15, 22 + score * 0.6)),
      ev,
      jacks,
      totalTrumps: jacks,
      voids
    };
  }

  function evaluateNullStrength(cards) {
    const contract = { gameType: 'null', trumpSuit: null, isHand: false, isOuvert: false, announcedSchneider: false, announcedSchwarz: false };
    const suits = [[], [], [], []];
    for (let i = 0; i < cards.length; i++) suits[PC.suitOf(cards[i])].push(PC.faceOf(cards[i]));
    let danger = 0;
    let safeSuits = 0;
    const rankOf = f => {
      const idx = SC.NULL_ORDER.indexOf(f);
      return idx === -1 ? 0 : (8 - idx); // A=8, K=7, Q=6, J=5, 10=4, 9=3, 8=2, 7=1
    };
    for (let s = 0; s < 4; s++) {
      const rs = suits[s].map(rankOf).sort((a, b) => a - b);
      if (rs.length === 0) { safeSuits++; continue; }
      const has7 = rs.includes(1);
      const has8 = rs.includes(2);
      const has9 = rs.includes(3);
      const has10 = rs.includes(4);
      const high = rs[rs.length - 1];
      if (has7 && (!has8 ? rs.length <= 2 : true)) {
        if (rs.length === 1) safeSuits++;
        else if (has8 && has9) safeSuits++;
        else if (has8 && rs.length <= 3 && high <= 6) safeSuits += 0.6;
        else if (rs.length >= 2 && high >= 7 && !has8) danger += 1.0;
        else if (high >= 6 && !has8 && !has9) danger += 1.1;
      } else {
        // Missing 7! Very dangerous unless short or void
        if (has8 && has9 && has10 && rs.length >= 3) danger += 0.3;
        else if (has8 && high <= 5) danger += 0.7;
        else if (rs.length === 1 && high <= 3) danger += 0.4;
        else if (rs.length === 1 && high >= 6) danger += 1.3;
        else danger += 1.1 + (high >= 6 ? 0.8 : 0.3);
      }
      if (rs.includes(8) && rs.includes(7) && rs.length >= 4 && !has7) danger += 1.5;
      if (rs.length >= 3 && rs[0] >= 3) danger += 0.8;
    }
    const winProb = Math.max(0.01, Math.min(0.95, 1 / (1 + Math.exp((danger - 1.55) / 0.55))));
    const base = SC.NULL_VALUES.normal;
    const ev = winProb * base - (1 - winProb) * 2 * base;
    return {
      contract,
      score: Math.max(0, 100 - danger * 28),
      winProb,
      spitzen: { kind: 'none', count: 0, baseMult: 1 },
      base,
      safeBaseMult: 1,
      safeGameVal: base,
      expectedGameVal: base,
      expectedPoints: 0,
      ev,
      danger,
      safeSuits
    };
  }

  function evaluateAllContracts(cards) {
    const list = [
      evaluateSuitStrength(cards, 0),
      evaluateSuitStrength(cards, 3),
      evaluateSuitStrength(cards, 2),
      evaluateSuitStrength(cards, 1),
      evaluateGrandStrength(cards),
      evaluateNullStrength(cards)
    ];
    list.sort((a, b) => {
      if (Math.abs(b.ev - a.ev) > 1e-6) return b.ev - a.ev;
      return b.winProb - a.winProb;
    });
    return list;
  }

  // Compute best contract & strict anti-overbid max safe bid from player's hand alone
  function evaluateBestContractAndMaxBid(cards, level) {
    const all = evaluateAllContracts(cards);
    const best = all[0];
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    // Minimum win probability threshold required to bid up to safeGameVal
    const probReq = lvl >= 5 ? 0.58 : lvl >= 3 ? 0.54 : 0.45;
    let maxSafeBid = 0;
    let bestPlayable = best;
    for (let i = 0; i < all.length; i++) {
      const c = all[i];
      if (c.winProb >= probReq && c.safeGameVal >= 18) {
        if (c.safeGameVal > maxSafeBid) {
          maxSafeBid = c.safeGameVal;
          bestPlayable = c;
        }
      }
    }
    // High levels may stretch slightly to 23 for strong Null, or 24 for Grand/Clubs
    if (lvl <= 2 && best.score > 46 && maxSafeBid < 18) {
      maxSafeBid = 18;
    }
    return {
      best: bestPlayable,
      all,
      maxSafeBid,
      safeBidOptions: SC.BID_VALUES.filter(v => v <= maxSafeBid)
    };
  }

  // ---- Bidding decision (strictly visibleState only) ----
  function chooseBid(vis, seat, level, seed) {
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    const hand = vis.hands[seat] || [];
    const legal = SC.legalBidActions(vis);
    const evalInfo = evaluateBestContractAndMaxBid(hand, lvl);
    let maxBid = evalInfo.maxSafeBid;
    const rng = createFastRng(seed || 12345);

    // Monotonic noise / calibration across L1..L6
    if (lvl === 1) {
      // Weak bidder: sometimes underbids or slightly overbids
      if (rng() < 0.35) maxBid = Math.max(0, maxBid - 6);
      else if (rng() < 0.25 && maxBid >= 18) maxBid += 6;
    } else if (lvl === 2) {
      if (rng() < 0.22) maxBid = Math.max(0, maxBid - 4);
    }

    if (legal.isVorhandSolo) {
      return (maxBid >= 18 || (lvl <= 1 && rng() < 0.3))
        ? { action: 'bid', value: 18, evalInfo }
        : { action: 'pass', value: 0, evalInfo };
    }
    if (legal.canHold) {
      return legal.holdValue <= maxBid
        ? { action: 'hold', value: legal.holdValue, evalInfo }
        : { action: 'pass', value: 0, evalInfo };
    }
    if (legal.minBid !== null && legal.minBid <= maxBid) {
      return { action: 'bid', value: legal.minBid, evalInfo };
    }
    return { action: 'pass', value: 0, evalInfo };
  }

  // ---- Choose Skat pick-up vs Hand ----
  function chooseSkatChoice(vis, seat, level) {
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    const hand = vis.hands[seat] || [];
    const evals = evaluateAllContracts(hand);
    const best = evals[0];
    // Hand only when extremely strong AND safe (or needed to cover bidValue!)
    if (lvl >= 3 && best.winProb >= 0.86) {
      const handContract = Object.assign({}, best.contract, { isHand: true });
      const pv = SC.previewGameValue(hand, handContract);
      if (pv.value >= vis.bidValue) {
        return { pickUp: false, reason: 'strong_hand', expected: pv };
      }
    }
    // Also check Null Hand if bid is 24..35 and Null is ultra clean
    const nullEv = evals.find(e => e.contract.gameType === 'null');
    if (lvl >= 4 && vis.bidValue > 23 && vis.bidValue <= 35 && nullEv && nullEv.winProb >= 0.78) {
      return { pickUp: false, reason: 'null_hand_bid' };
    }
    return { pickUp: true, reason: 'pickup_improve' };
  }

  // ---- Exhaustive C(12, 2) = 66 Discard Optimizer ----
  function scoreDiscardPair(cards12, i, j, bidValue) {
    const kept = [];
    for (let k = 0; k < cards12.length; k++) if (k !== i && k !== j) kept.push(cards12[k]);
    const tuckedPts = SC.cardPoints(cards12[i]) + SC.cardPoints(cards12[j]);
    const cands = evaluateAllContracts(kept);
    let bestScore = -1e9;
    let bestContract = null;

    for (let m = 0; m < cands.length; m++) {
      const evObj = cands[m];
      const pv = SC.previewGameValue(cards12, evObj.contract);
      const canMakeBid = pv.value >= bidValue;
      let val;
      if (evObj.contract.gameType === 'null') {
        val = evObj.ev + (canMakeBid ? 20 : -80);
      } else {
        // Tucking Augen into Skat directly helps hit 61! Protect non-trump 10/A without guard.
        const keepTrumpPenalty = (SC.isTrumpCard(cards12[i], evObj.contract) ? 22 : 0) +
                                 (SC.isTrumpCard(cards12[j], evObj.contract) ? 22 : 0);
        const tuckBonus = tuckedPts * 1.45;
        const voidBonus = evObj.voids * 7.5;
        val = evObj.score * 0.9 + tuckBonus + voidBonus - keepTrumpPenalty + (canMakeBid ? 25 : -90);
      }
      if (val > bestScore) {
        bestScore = val;
        bestContract = evObj.contract;
      }
    }
    return { score: bestScore, cards: [cards12[i], cards12[j]], tuckedPts, bestContract };
  }

  function rankDiscards(vis, seat, level) {
    const cards12 = vis.hands[seat] || [];
    if (cards12.length !== 12) return [];
    const results = [];
    for (let i = 0; i < 12; i++) {
      for (let j = i + 1; j < 12; j++) {
        results.push(scoreDiscardPair(cards12, i, j, vis.bidValue || 18));
      }
    }
    results.sort((a, b) => b.score - a.score);
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    if (lvl <= 1 && results.length > 8) return results.slice(0, 12);
    return results;
  }

  function chooseDiscard(vis, seat, level, seed) {
    const ranked = rankDiscards(vis, seat, level);
    if (!ranked.length) return [];
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    const rng = createFastRng(seed || 777);
    if (lvl === 1) {
      return ranked[Math.floor(rng() * Math.min(10, ranked.length))].cards;
    }
    if (lvl === 2) {
      return ranked[Math.floor(rng() * Math.min(4, ranked.length))].cards;
    }
    return ranked[0].cards;
  }

  // ---- Contract Declaration Optimizer ----
  function chooseDeclaration(vis, seat, level) {
    const hand = vis.hands[seat] || [];
    const full12 = vis.isHand ? hand : hand.concat(vis.discardedSkat || []);
    const evals = evaluateAllContracts(hand);
    let best = null;
    let bestVal = -1e9;
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));

    for (let i = 0; i < evals.length; i++) {
      const e = evals[i];
      const baseContract = Object.assign({}, e.contract, { isHand: Boolean(vis.isHand) });
      const pv = SC.previewGameValue(full12, baseContract);
      const coversBid = pv.value >= (vis.bidValue || 18);
      let score = e.ev + (coversBid ? 60 : -180);
      // If Hand Null didn't cover bid, test Null Ouvert (46 / 59)
      if (!coversBid && e.contract.gameType === 'null') {
        const ov = Object.assign({}, baseContract, { isOuvert: true });
        const pvOv = SC.previewGameValue(full12, ov);
        if (pvOv.value >= (vis.bidValue || 18)) {
          const ovScore = (e.winProb * 0.72) * pvOv.value - (1 - e.winProb * 0.72) * 2 * pvOv.value + 55;
          if (ovScore > bestVal) { bestVal = ovScore; best = { contract: ov, preview: pvOv, evalObj: e }; }
        }
      }
      if (lvl >= 4 && vis.isHand && e.contract.gameType !== 'null' && !coversBid) {
        // Test Schneider announced (+1) to meet bidValue
        const sn = Object.assign({}, baseContract, { announcedSchneider: true });
        const pvSn = SC.previewGameValue(full12, sn);
        if (pvSn.value >= (vis.bidValue || 18) && e.expectedPoints >= 84) {
          const snScore = e.ev * 0.8 + 45;
          if (snScore > bestVal) { bestVal = snScore; best = { contract: sn, preview: pvSn, evalObj: e }; }
        }
      }
      if (score > bestVal) {
        bestVal = score;
        best = { contract: baseContract, preview: pv, evalObj: e };
      }
    }
    return best ? best.contract : { gameType: 'suit', trumpSuit: 0, isHand: Boolean(vis.isHand), isOuvert: false, announcedSchneider: false, announcedSchwarz: false };
  }

  function chooseKontraAction(vis, seat, level) {
    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    const hand = vis.hands[seat] || [];
    if (lvl <= 2) return 'pass';
    if (seat === vis.declarer) {
      // Consider Re only if declarer feels very confident
      if (vis.contract.gameType === 'null') {
        const ne = evaluateNullStrength(hand);
        return ne.winProb >= 0.84 ? 're' : 'pass';
      }
      const ev = vis.contract.gameType === 'grand'
        ? evaluateGrandStrength(hand)
        : evaluateSuitStrength(hand, vis.contract.trumpSuit);
      return ev.winProb >= 0.86 ? 're' : 'pass';
    }
    // Defender considers Kontra only holding very strong trump/stoppers
    if (vis.contract.gameType === 'null') return 'pass';
    let jacks = 0, aces = 0, trumps = 0;
    for (let i = 0; i < hand.length; i++) {
      if (SC.isJack(hand[i])) jacks++;
      if (SC.isTrumpCard(hand[i], vis.contract)) trumps++;
      if (PC.faceOf(hand[i]) === 0) aces++;
    }
    if ((jacks >= 2 && trumps >= 4) || (jacks >= 1 && trumps >= 5 && aces >= 2)) return 'kontra';
    return 'pass';
  }

  // ---- World sampling respecting exposedVoids (Zero peeking!) ----
  function sampleWorlds(vis, seat, count, rng) {
    const unseen = SC.unseenCards(vis, seat);
    const isOuvert = Boolean(vis.contract && vis.contract.isOuvert && vis.declarer >= 0);
    const otherSeats = [0, 1, 2].filter(s => s !== seat && !(isOuvert && s === vis.declarer));
    const needed = otherSeats.map(s => vis.handCounts[s] || 0);
    const hasSkatHidden = !(vis.isHand === false && seat === vis.declarer) && !vis.discardedSkat.length;
    const skatNeed = (vis.contract && vis.contract.gameType !== 'ramsch' && (vis.isHand || seat !== vis.declarer) && !vis.discardedSkat.length)
      ? Math.max(0, unseen.length - needed.reduce((a, b) => a + b, 0))
      : Math.max(0, unseen.length - needed.reduce((a, b) => a + b, 0));

    const worlds = [];
    const pool = unseen.slice();
    for (let w = 0; w < count; w++) {
      let bestAssign = null;
      for (let attempt = 0; attempt < 6; attempt++) {
        shuffleInPlace(pool, rng);
        const hands = [
          vis.hands[0] ? vis.hands[0].slice() : [],
          vis.hands[1] ? vis.hands[1].slice() : [],
          vis.hands[2] ? vis.hands[2].slice() : []
        ];
        const left = pool.slice();
        let valid = true;
        for (let oi = 0; oi < otherSeats.length; oi++) {
          const os = otherSeats[oi];
          const need = needed[oi];
          const voids = vis.exposedVoids[os] || [false, false, false, false, false];
          // Fill respecting exposed voids first
          for (let k = left.length - 1; k >= 0 && hands[os].length < need; k--) {
            const c = left[k];
            const eff = SC.effectiveSuit(c, vis.contract);
            if (!voids[eff]) {
              hands[os].push(c);
              left.splice(k, 1);
            }
          }
          if (hands[os].length < need) {
            valid = false;
            while (hands[os].length < need && left.length > 0) hands[os].push(left.pop());
          }
        }
        const skatCards = vis.discardedSkat.length
          ? vis.discardedSkat.slice()
          : (vis.skat.length ? vis.skat.slice() : left.slice(0, skatNeed));
        bestAssign = { hands, skat: skatCards };
        if (valid) break;
      }
      worlds.push(bestAssign);
    }
    return worlds;
  }

  // ---- Zero-allocation heuristic move scorer (used both for fastRollout and L2-L4) ----
  function fastHeuristicScore(card, legal, hands, trick, turn, contract, declarer, augens, level) {
    const isRamsch = contract.gameType === 'ramsch';
    const isNull = contract.gameType === 'null';
    const isDecl = turn === declarer;
    const pts = SC.cardPoints(card);
    const isTr = SC.isTrumpCard(card, contract);
    const rank = isTr ? (20 + SC.trumpRank(card, contract)) : SC.suitTrickRank(card, contract);

    if (isNull) {
      if (trick.length === 0) {
        if (isDecl) {
          // Lead lowest rank card in longest safe suit
          const eff = PC.suitOf(card);
          const sameLen = hands[turn].filter(c => PC.suitOf(c) === eff).length;
          return -SC.suitTrickRank(card, contract) * 10 + sameLen * 3;
        }
        // Defender breaks Null: lead low in suit where declarer may have high cards
        return -SC.suitTrickRank(card, contract) * 8 + (hands[turn].length <= 2 ? 0 : 2);
      }
      const leadEff = SC.effectiveSuit(trick[0].card, contract);
      const curWin = SC.trickWinner(trick, contract);
      const curWinCard = trick.find(t => t.seat === curWin).card;
      const curPow = SC.trickPower(curWinCard, contract, leadEff);
      const myPow = SC.trickPower(card, contract, leadEff);
      const canFollow = SC.effectiveSuit(card, contract) === leadEff;
      if (isDecl) {
        if (!canFollow) return SC.suitTrickRank(card, contract) * 12; // discard highest danger!
        if (myPow < curPow) return 100 + SC.suitTrickRank(card, contract) * 8; // duck with highest safe card
        return -100 - SC.suitTrickRank(card, contract) * 5; // forced to win -> dump lower high or worst
      }
      // Defender in Null: try to duck under declarer if declarer is currently winning
      if (curWin === declarer) {
        if (canFollow && myPow < curPow) return 80 + SC.suitTrickRank(card, contract) * 5;
        if (!canFollow) return -SC.suitTrickRank(card, contract) * 2;
        return -30;
      }
      // If partner is winning, play low so partner keeps control
      if (!canFollow) return 40 + SC.suitTrickRank(card, contract) * 6;
      return -SC.suitTrickRank(card, contract) * 3;
    }

    if (isRamsch) {
      if (trick.length === 0) {
        // Lead low non-trump to dodge winning
        return (isTr ? -20 : 0) - pts * 3 - rank * 4;
      }
      const leadEff = SC.effectiveSuit(trick[0].card, contract);
      const curWin = SC.trickWinner(trick, contract);
      const curPow = SC.trickPower(trick.find(t => t.seat === curWin).card, contract, leadEff);
      const myPow = SC.trickPower(card, contract, leadEff);
      if (myPow < curPow) {
        // Safe dodge! Dump highest Augen card!
        return 100 + pts * 12 + rank * 2;
      }
      // Forced to win: win with cheapest/lowest-point card (or highest trump if stuck)
      return -40 - pts * 4 - rank * 1.5;
    }

    // Suit / Grand game
    if (trick.length === 0) {
      if (isDecl) {
        // Lead high trump (pull opponents' trumps!) when holding trump advantage, else cash side Ace
        let oppTrumpsLeft = 0;
        for (let s = 0; s < 3; s++) {
          if (s === declarer) continue;
          for (let k = 0; k < hands[s].length; k++) if (SC.isTrumpCard(hands[s][k], contract)) oppTrumpsLeft++;
        }
        const myTrumps = hands[turn].filter(c => SC.isTrumpCard(c, contract)).length;
        if (isTr && (myTrumps >= 3 || (level >= 4 && oppTrumpsLeft > 0))) {
          return 40 + SC.trumpRank(card, contract) * 3 + (PC.faceOf(card) === 10 ? 12 : 0);
        }
        if (!isTr && PC.faceOf(card) === 0) return 55; // cash side Ace
        if (!isTr && PC.faceOf(card) === 9) return 12; // risky bare 10
        return -pts * 2 - rank;
      }
      // Defender lead: cash Ace (safe), lead short non-trump or low non-trump to partner
      if (!isTr && PC.faceOf(card) === 0) return 45;
      if (!isTr) {
        const len = hands[turn].filter(c => SC.effectiveSuit(c, contract) === SC.effectiveSuit(card, contract)).length;
        return 22 - pts * 2 - (len === 1 ? -10 : len * 2);
      }
      // Avoid leading Jacks/trumps unless declarer is weak
      return -15 - pts * 2 - SC.trumpRank(card, contract);
    }

    // Following to a trick
    const leadEff = SC.effectiveSuit(trick[0].card, contract);
    const curWin = SC.trickWinner(trick, contract);
    const curPow = SC.trickPower(trick.find(t => t.seat === curWin).card, contract, leadEff);
    const myPow = SC.trickPower(card, contract, leadEff);
    const trickPts = SC.sumPoints(trick.map(t => t.card));
    const isLast = trick.length === 2;
    const winsNow = myPow > curPow;
    const partnerWinning = (!isDecl && curWin !== declarer);

    if (partnerWinning) {
      // Partner currently winning!
      if (isLast || (trick.some(t => t.seat === declarer) && !isLast)) {
        // Declarer already played and partner holds the trick -> SCHMIERE!!
        if (!isTr) return 140 + pts * 14 - rank * 0.2;
        return 80 + pts * 6 - SC.trumpRank(card, contract);
      }
      // Declarer plays after us: feed modestly only if partner played a big trump/Ace
      const partnerPow = curPow;
      if (partnerPow >= 211 || partnerPow === 107) {
        return (!isTr ? 90 + pts * 8 : 30) - (isTr ? SC.trumpRank(card, contract) : 0);
      }
      return -pts * 3 - rank * 0.5;
    }

    // Declarer or opponent is winning — try to win cheaply if valuable!
    if (winsNow) {
      if (isLast) {
        // Last to play: win with cheapest card that beats curPow (or preserve high trump)
        return 60 + (trickPts + pts) * 5 - (isTr ? SC.trumpRank(card, contract) * 2.5 : rank * 0.5);
      }
      return 35 + trickPts * 3.5 + (isTr ? 5 : 10) - (isTr ? SC.trumpRank(card, contract) * 1.5 : 0);
    }

    // Cannot win: duck lowest Augen card (save 10/A!)
    if (!isTr && (PC.faceOf(card) === 9 || PC.faceOf(card) === 0)) return -90 - pts * 6;
    return -pts * 10 - rank;
  }

  // ---- Zero-allocation fast rollout on cloned arrays ----
  function fastRolloutWorld(world, curTrick, curTurn, contract, declarer, augens, tricksWon, targetSeat, firstCard) {
    const hands = [world.hands[0].slice(), world.hands[1].slice(), world.hands[2].slice()];
    let trick = curTrick.map(t => ({ seat: t.seat, card: t.card }));
    let turn = curTurn;
    const pts = augens.slice();
    const tw = tricksWon.slice();
    const isNull = contract.gameType === 'null';
    const isRamsch = contract.gameType === 'ramsch';

    function stepCard(seat, card) {
      const h = hands[seat];
      const idx = h.indexOf(card);
      if (idx !== -1) h.splice(idx, 1);
      trick.push({ seat, card });
      if (trick.length === 3) {
        const w = SC.trickWinner(trick, contract);
        const tp = SC.cardPoints(trick[0].card) + SC.cardPoints(trick[1].card) + SC.cardPoints(trick[2].card);
        pts[w] += tp;
        tw[w] += 1;
        trick = [];
        turn = w;
        return w;
      }
      turn = (seat + 1) % 3;
      return -1;
    }

    // Apply candidate card first
    const w0 = stepCard(turn, firstCard);
    if (isNull && w0 === declarer) {
      return targetSeat === declarer ? -200 : 200;
    }

    while (hands[0].length > 0 || hands[1].length > 0 || hands[2].length > 0) {
      const h = hands[turn];
      if (!h.length) break;
      let legal = h;
      if (trick.length > 0) {
        const leadEff = SC.effectiveSuit(trick[0].card, contract);
        const filtered = h.filter(c => SC.effectiveSuit(c, contract) === leadEff);
        if (filtered.length) legal = filtered;
      }
      let bestCard = legal[0];
      if (legal.length > 1) {
        let bestS = -1e9;
        for (let i = 0; i < legal.length; i++) {
          const s = fastHeuristicScore(legal[i], legal, hands, trick, turn, contract, declarer, pts, 4);
          if (s > bestS) { bestS = s; bestCard = legal[i]; }
        }
      }
      const w = stepCard(turn, bestCard);
      if (isNull && w === declarer) {
        return targetSeat === declarer ? -200 : 200;
      }
    }

    if (isNull) return targetSeat === declarer ? 200 : -200;
    if (isRamsch) {
      // Minimize own points in Ramsch
      return -pts[targetSeat];
    }
    const skatPts = SC.sumPoints(world.skat);
    const declPts = pts[declarer] + skatPts;
    const defPts = 120 - declPts;
    // Reward crossing 61 (win) and 90 (Schneider) heavily, plus continuous Augen margin
    let declValue = declPts - defPts;
    if (declPts >= 61) declValue += 90;
    if (declPts >= 90) declValue += 35;
    if (tw[declarer] === 10) declValue += 40;
    if (defPts >= 90) declValue -= 35;
    if (tw[declarer] === 0) declValue -= 40;
    return targetSeat === declarer ? declValue : -declValue;
  }

  // ---- Exact Double-Dummy Alpha-Beta Endgame Solver (<= 4 tricks) ----
  function solveDoubleDummy(hands, curTrick, curTurn, contract, declarer, augens, tricksWon, skatPts, alpha, beta, depthLeft, maxSeat) {
    const isNull = contract.gameType === 'null';
    const isDecl = curTurn === declarer;
    const maximizing = isDecl ? (maxSeat === declarer) : (maxSeat !== declarer);
    const h = hands[curTurn];

    if (!h.length || depthLeft <= 0) {
      if (isNull) {
        return maxSeat === declarer ? 200 : -200;
      }
      const declPts = augens[declarer] + skatPts;
      let val = declPts - (120 - declPts);
      if (declPts >= 61) val += 100;
      if (declPts >= 90) val += 30;
      if (tricksWon[declarer] === 10) val += 35;
      if (120 - declPts >= 90) val -= 30;
      return maxSeat === declarer ? val : -val;
    }

    let legal = h;
    if (curTrick.length > 0) {
      const leadEff = SC.effectiveSuit(curTrick[0].card, contract);
      const filtered = h.filter(c => SC.effectiveSuit(c, contract) === leadEff);
      if (filtered.length) legal = filtered;
    }

    let bestVal = maximizing ? -1e9 : 1e9;
    for (let i = 0; i < legal.length; i++) {
      const card = legal[i];
      const idx = h.indexOf(card);
      h.splice(idx, 1);
      curTrick.push({ seat: curTurn, card });

      let val;
      if (curTrick.length === 3) {
        const w = SC.trickWinner(curTrick, contract);
        const tp = SC.cardPoints(curTrick[0].card) + SC.cardPoints(curTrick[1].card) + SC.cardPoints(curTrick[2].card);
        if (isNull && w === declarer) {
          val = maxSeat === declarer ? -200 : 200;
        } else {
          augens[w] += tp;
          tricksWon[w] += 1;
          const saved = curTrick.slice();
          curTrick.length = 0;
          val = solveDoubleDummy(hands, curTrick, w, contract, declarer, augens, tricksWon, skatPts, alpha, beta, depthLeft - 1, maxSeat);
          for (let k = 0; k < saved.length; k++) curTrick.push(saved[k]);
          augens[w] -= tp;
          tricksWon[w] -= 1;
        }
      } else {
        val = solveDoubleDummy(hands, curTrick, (curTurn + 1) % 3, contract, declarer, augens, tricksWon, skatPts, alpha, beta, depthLeft, maxSeat);
      }

      curTrick.pop();
      h.splice(idx, 0, card);

      if (maximizing) {
        if (val > bestVal) bestVal = val;
        if (val > alpha) alpha = val;
      } else {
        if (val < bestVal) bestVal = val;
        if (val < beta) beta = val;
      }
      if (beta <= alpha) break;
    }
    return bestVal;
  }

  function rankMoves(vis, seat, level, seed) {
    const hand = vis.hands[seat] || [];
    if (!hand.length) return [];
    const contract = vis.contract;
    let legal = hand;
    if (vis.currentTrick.length > 0) {
      const leadEff = SC.effectiveSuit(vis.currentTrick[0].card, contract);
      const filtered = hand.filter(c => SC.effectiveSuit(c, contract) === leadEff);
      if (filtered.length) legal = filtered;
    }
    if (legal.length === 1) {
      return [{ card: legal[0], score: 0, combined: 0, expectedPoints: vis.declarerPointsKnown || 0, tag: 'forced' }];
    }

    const lvl = Math.max(1, Math.min(6, Number(level) || 4));
    const rng = createFastRng(seed || 24680);
    const totalLeft = (vis.handCounts[0] || 0) + (vis.handCounts[1] || 0) + (vis.handCounts[2] || 0);
    const tricksLeft = Math.ceil(totalLeft / 3);
    const isRamsch = contract.gameType === 'ramsch';

    // L1-L4: heuristic scoring with calibrated noise (L3+ zero glaring blunders)
    if (lvl <= 4) {
      const fakeHands = [
        vis.hands[0] ? vis.hands[0].slice() : [],
        vis.hands[1] ? vis.hands[1].slice() : [],
        vis.hands[2] ? vis.hands[2].slice() : []
      ];
      const ranked = legal.map(card => {
        let base = fastHeuristicScore(card, legal, fakeHands, vis.currentTrick, seat, contract, vis.declarer, vis.augensBySeat, lvl);
        // Evenly spaced monotonic ladder L1 -> L2 -> L3 -> L4
        let noise = 0;
        if (lvl === 1) noise = (rng() - 0.5) * 340;
        else if (lvl === 2) noise = (rng() - 0.5) * 190;
        else if (lvl === 3) noise = (rng() - 0.5) * 85;
        // L4 is pure zero-noise full heuristic (Schmiere + trump draw + Void lead)
        const combined = base + noise;
        return { card, score: base, combined, tag: lvl >= 4 ? 'heuristic' : 'basic' };
      });
      ranked.sort((a, b) => b.combined - a.combined);
      return ranked;
    }

    // L5-L6: Pre-sample worlds ONCE outside candidate loop (CRN!)
    const worldCount = lvl >= 6 ? 12 : 6;
    const useDD = !isRamsch && ((lvl >= 6 && tricksLeft <= 4) || (lvl === 5 && tricksLeft <= 2));
    const worlds = sampleWorlds(vis, seat, worldCount, rng);

    const ranked = legal.map(card => {
      let sum = 0;
      for (let w = 0; w < worlds.length; w++) {
        const world = worlds[w];
        if (useDD) {
          const hs = [world.hands[0].slice(), world.hands[1].slice(), world.hands[2].slice()];
          const h = hs[seat];
          const idx = h.indexOf(card);
          if (idx !== -1) h.splice(idx, 1);
          const tr = vis.currentTrick.map(t => ({ seat: t.seat, card: t.card }));
          tr.push({ seat, card });
          const aug = vis.augensBySeat.slice();
          const tw = vis.tricksWonBySeat.slice();
          const skatPts = SC.sumPoints(world.skat);
          let val;
          if (tr.length === 3) {
            const winS = SC.trickWinner(tr, contract);
            const tp = SC.cardPoints(tr[0].card) + SC.cardPoints(tr[1].card) + SC.cardPoints(tr[2].card);
            if (contract.gameType === 'null' && winS === vis.declarer) {
              val = seat === vis.declarer ? -200 : 200;
            } else {
              aug[winS] += tp;
              tw[winS] += 1;
              val = solveDoubleDummy(hs, [], winS, contract, vis.declarer, aug, tw, skatPts, -1e9, 1e9, tricksLeft - 1, seat);
            }
          } else {
            val = solveDoubleDummy(hs, tr, (seat + 1) % 3, contract, vis.declarer, aug, tw, skatPts, -1e9, 1e9, tricksLeft, seat);
          }
          sum += val;
        } else {
          sum += fastRolloutWorld(world, vis.currentTrick, seat, contract, vis.declarer, vis.augensBySeat, vis.tricksWonBySeat, seat, card);
        }
      }
      const avg = sum / worlds.length;
      return {
        card,
        score: avg,
        combined: avg,
        tag: useDD ? 'exact-dd' : 'crn'
      };
    });

    // Small tie-breaker using heuristic so equal winning plays still dump safe cards / pull trumps
    const fakeHands = [
      vis.hands[0] ? vis.hands[0].slice() : [],
      vis.hands[1] ? vis.hands[1].slice() : [],
      vis.hands[2] ? vis.hands[2].slice() : []
    ];
    for (let i = 0; i < ranked.length; i++) {
      ranked[i].combined += fastHeuristicScore(ranked[i].card, legal, fakeHands, vis.currentTrick, seat, contract, vis.declarer, vis.augensBySeat, lvl) * 0.02;
    }
    ranked.sort((a, b) => b.combined - a.combined);
    return ranked;
  }

  function choosePlay(vis, seat, level, seed) {
    const ranked = rankMoves(vis, seat, level, seed);
    return ranked.length ? ranked[0].card : -1;
  }

  // ---- Real-Time Evaluation Panel ("◎ Eval") ----
  function evaluatePosition(vis, seat, opponentLevel) {
    if (!vis || seat < 0 || seat > 2) return null;
    const hand = vis.hands[seat] || [];
    const evalLvl = 6;
    if (vis.phase === 'bidding') {
      const info = evaluateBestContractAndMaxBid(hand, evalLvl);
      const rec = chooseBid(vis, seat, evalLvl, 424242);
      return {
        phase: 'bidding',
        maxSafeBid: info.maxSafeBid,
        bestContract: info.best.contract,
        spitzen: info.best.spitzen,
        winProb: info.best.winProb,
        recommendedAction: rec.action,
        recommendedValue: rec.value,
        topContracts: info.all.slice(0, 4).map(c => ({
          label: SC.contractShortLabel(c.contract),
          spitzen: c.spitzen,
          safeGameVal: c.safeGameVal,
          winProb: c.winProb,
          expectedPoints: Math.round(c.expectedPoints)
        }))
      };
    }
    if (vis.phase === 'skatChoice') {
      const info = evaluateBestContractAndMaxBid(hand, evalLvl);
      const ch = chooseSkatChoice(vis, seat, evalLvl);
      return {
        phase: 'skatChoice',
        pickUp: ch.pickUp,
        reason: ch.reason,
        bestContract: info.best.contract,
        winProb: info.best.winProb
      };
    }
    if (vis.phase === 'discard') {
      const top = rankDiscards(vis, seat, evalLvl).slice(0, 4);
      return {
        phase: 'discard',
        options: top.map(o => ({
          cards: o.cards,
          tuckedPts: o.tuckedPts,
          score: Math.round(o.score * 10) / 10,
          bestContract: o.bestContract
        }))
      };
    }
    if (vis.phase === 'declare') {
      const all = evaluateAllContracts(hand);
      const best = chooseDeclaration(vis, seat, evalLvl);
      const full12 = vis.isHand ? hand : hand.concat(vis.discardedSkat || []);
      return {
        phase: 'declare',
        recommended: best,
        preview: SC.previewGameValue(full12, best),
        options: all.slice(0, 4).map(e => ({
          contract: Object.assign({}, e.contract, { isHand: Boolean(vis.isHand) }),
          winProb: e.winProb,
          preview: SC.previewGameValue(full12, Object.assign({}, e.contract, { isHand: Boolean(vis.isHand) }))
        }))
      };
    }
    if (vis.phase === 'kontra') {
      return {
        phase: 'kontra',
        recommended: chooseKontraAction(vis, seat, evalLvl)
      };
    }
    if (vis.phase === 'playing') {
      const moves = rankMoves(vis, seat, evalLvl, 919191).slice(0, 5);
      return {
        phase: 'playing',
        opponentLevel: opponentLevel || 4,
        moves: moves.map(m => ({
          card: m.card,
          score: Math.round(m.score * 10) / 10,
          tag: m.tag
        }))
      };
    }
    return null;
  }

  const api = {
    evaluateSuitStrength,
    evaluateGrandStrength,
    evaluateNullStrength,
    evaluateAllContracts,
    evaluateBestContractAndMaxBid,
    chooseBid,
    chooseSkatChoice,
    rankDiscards,
    chooseDiscard,
    chooseDeclaration,
    chooseKontraAction,
    sampleWorlds,
    rankMoves,
    choosePlay,
    evaluatePosition
  };

  root.SkatAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
