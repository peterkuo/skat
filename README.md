# Skat Classic

**Live Site (pending initial GitHub Pages publish):** `https://peterkuo.github.io/skat/`

**Skat Classic** is Germany’s classic 3-player, 32-card (7–A) 1v2 trick-taking card game — built as a zero-dependency, offline-ready static web app with official ISPA rules, Reizen bidding, Suit/Grand/Null games, Spitzen multiplier scoring, Lv.1–6 AI with exact `<=4`-trick double-dummy endgame solver, 4×8 card tracker, 10 classic puzzles, and host-side SRA-verified peer-to-peer play.

## Features

- **Official ISPA 32-Card Skat Engine**:
  - 32 cards (`7, 8, 9, 10, J, Q, K, A` × 4 suits) totaling exactly **120 Augen** (`A=11, 10=10, K=4, Q=3, J=2, 9/8/7=0`).
  - Three game modes: **Suit** (`♦=9, ♥=10, ♠=11, ♣=12`), **Grand** (`24`), and **Null** (`23 / 35 Hand / 46 Ouvert / 59 Ouvert Hand`).
  - Correct rank order: `♣J > ♠J > ♥J > ♦J`, then `A > 10 > K > Q > 9 > 8 > 7` in Suit/Grand; natural `A > K > Q > J > 10 > 9 > 8 > 7` with no trumps in Null.
  - Authentic two-stage **Reizen** bidding (Middlehand → Forehand, then Rearhand → Winner), Skat 2-card pick-up & discard or **Hand (+1 mult)**, Schneider/Schwarz/Ouvert declarations, exact **Spitzen (Mit/Ohne)** calculation, and **Überreizt (overbid)** double penalty.
- **Configurable Rule Variants** (synced across records, share links, P2P, and AI):
  - **ISPA Official** (default: all-pass redeals)
  - **Ramsch** (all-pass triggers individual dodge-points round with Durchmarsch & Jungfrau rules)
  - **Tournament** (Seeger bonus `+50/-50/+40` and Kontra/Re `×2/×4`)
- **Flexible 1–3 Human + AI Seating**: Solo vs AI, Pass & Play (with fullscreen anti-peek hand curtain), or Online P2P (`taione-skt-` WebRTC/BroadcastChannel, 4-char room code, QR `<svg>`, up to 8 read-only spectators).
- **Host-Side SRA Shuffle & Verification (257-bit SRA, `deckSize: 32`)**: The room host runs the 32-card SRA shuffle protocol (10×3 hands plus 2 Skat cards), syncs strictly filtered private views to each seat, and attaches post-round SRA key verification.
- **Human-Ceiling AI (Lv.1–6) & “◎ Eval”**: Strict information-set isolation, safe Reizen limit calculator, exhaustive `C(12,2)=66` discard optimizer, defender Schmiere coordination, Null escape/breaking, pre-sampled CRN rollout, and `<=4`-trick Alpha-Beta endgame solver.
- **4×8 Card Tracker & 10 Classic Puzzles**: Top-pinned 4 Jacks, live remaining Augen counter (`X/120`), detected voids, Reizen history, `SKAT-RECORD v1` import/export, and 10 curated puzzles.
- **18 Languages & Offline Single File**: Muji minimalist desktop dual-pane + mobile 4-tab layout (`Table / Tracker / Record / Eval`), 4 table felt themes, 4-color suit option, and standalone `offline.html` (`Ctrl+S` / `⌘S`).

## Install to Home Screen

- **iPhone / iPad (Safari)**: Tap **Share** → **Add to Home Screen** → **Add**.
- **Android (Chrome)**: Open the `⋮` menu and select **Install app** or **Add to Home screen**.

## Offline & Privacy

- Works fully offline via Service Worker cache or standalone `offline.html` (excludes online-only `p2p-net.js`, `site.js`, `download.js`, and `versions.js`).
- Zero external CDN dependencies, zero accounts, zero real-money wagering.
- Online page views only (official GitHub Pages origin, excluding localhost/offline): counted via GoatCounter (`https://taione.goatcounter.com/count`) without URL parameters, room codes, or personal data.

## Development & Verification

```bash
node tools/gen-icons.mjs
node tools/prepare-preview.mjs
node tools/preview.mjs
node --test tools/verify.mjs
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/calibrate-levels.mjs
node tools/test-mutation.mjs
node tools/test-crypto-p2p.mjs
node tools/test-e2e-edge.mjs
```

## License & Author

I write under the pen name **TaiOne**, which sounds like Taiwan. Released under the [MIT License](./LICENSE) (© 2026 TaiOne).
