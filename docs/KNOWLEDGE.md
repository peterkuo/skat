# 斯卡特 (`skat`) 專案知識庫

## 🎯 第一層：願景、憲法與真人原話（不可動區）
- 撲克牌類家族第 34 款作品，完整遵守 [POKER-GAME-SPEC.md](../../webapp-kit/docs/POKER-GAME-SPEC.md) 全部 10 項憲法核對清單（靈活混搭 AI 補位、悔棋電腦隨時同意／真人同意制、Mental Poker 257-bit SRA 加密、人類天花板 AI＋`◎ 評估`、變體全鏈路同步、桌機雙欄＋手機 4 輕分頁、純 SVG＋四色花色＋累計戰績、純休閒零賭博）。
- 語系分類：**(B) 文化／各國經典遊戲**，維持全 18 語系（預設 `en`），不標記 `data-region`。

## 💡 第二層：給人看的技術真相與決策依據
- **Augen 與雙重牌序反直覺陷阱**：Suit／Grand 中 4 張 J 永遠最大（`♣J > ♠J > ♥J > ♦J`）且 `10 > K > Q`；Null 無王牌且退回自然序 `A > K > Q > J > 10 > 9 > 8 > 7`。核心以 `effectiveSuit()` 統一收口（Grand/Ramsch 將 4 張 J 映射至獨立花色槽 `4`；Suit 映射至 `trumpSuit`；Null 回傳原花色），跟花判定零特例。
- **超叫罰分（Überreizt）**：ISPA 官方規定只要實際局值 `< bidValue`，就算拿到 61 分以上也算落敗，以涵蓋叫分的最小整數倍數雙倍倒扣（`-2 * base * Math.ceil(bidValue / base)`）。
- **Mental Poker 32 張 Skat 底牌隔離**：使用 `deckSize: 32, handSize: 10`，剩餘 `publicStock: [30, 31]` 保留為 2 張加密底牌；唯有莊家選擇「撿 Skat」時才由另外兩家單獨交出這 2 格金鑰給莊家一人；選 Hand 則全程保持加密直到局後驗牌。

## ⭐ 第三層：核心決策與踩坑解法
- **Grand 評估防自殺陷阱**：初版 AI 在只有 1 張 A（缺副花色控制）但持有 `♣J+♥J+單門長梅花` 時高估了 Grand 勝率（誤留 `27` 叫分）；補上 `aces <= 1 && jacks < 3` 強罰分並降低 Grand 的 `voids` 權重後（只有 4 張 J 能王吃），AI 精準避開自殺 Grand、Puzzle 1 一次命中 `pass`。
- **`makePuzzleState` 殘局牌張數 Bug**：殘局題庫傳入 `skat: []` 時，呼叫 `createGameState()` 因 `skat.length !== 2` 觸發自動重洗 32 張；明確於 `makePuzzleState()` 覆寫 `hands`、`skat`、`handCounts`、`initialDeal = null` 後全 10 題精確守恆 32 張且 120 Augen。
- **`offline.html` 掃描避坑**：`app.js` 動態更新手動更新文字時不可在 `querySelector` 寫出字面 `data-text="updates"`；改判斷 `note.dataset.text === 'updates'` 即可零誤報通過。
- **L1–L6 均勻分階校準**：將噪聲均勻分配在 L1(`340`)→L2(`190`)→L3(`85`)→L4(`0` 啟發式)→L5(`6×CRN`)→L6(`12×CRN + ≤4 墩 Alpha-Beta`)，Duplicate 輪換座位每一階淨勝分差皆超過 `+1100` 且 L6 P95 僅 `3.61ms`。
- **`p2p-net.js` 觀戰者手牌結構**：`filterForSpectator` 隱藏手牌時回傳 `[[], [], []]` 而非 `[null, null, null]`，維持前後一致的陣列契約。

## 📥 第四層：近期收件區
- 2026-12-25：完成 `v001` 首版開發、17/17 基礎驗證、`stability-lint` 0/0、全部 6 道品質驗收與本機 Git 初始提交；待冷卻期結束後統一補建倉 `peterkuo/skat` 並發布 Pages。
