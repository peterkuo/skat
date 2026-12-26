# 產品評審團審查意見：`skat`

> 修繕進度：已於 v002 完成 Top 3 與關鍵 Bug 修繕
> 審閱日期：2026-12-26｜審閱模式：多觀點產品評審團（唯讀審閱，未修改任何程式碼）
> 綜合評分：**79 / 100**（🟡 75-89 堪用待打磨）｜美學 84 · 介面合理性 72 · 極簡 74 · 傳播 80 · 護城河 88
> 一句總評：核心規則引擎與殘局精算 AI 堪稱教科書級，但手機底部三排過小按鈕、無確認清局與主機單機模擬的「零信任 SRA」拖累了整體完成度。

---

## 1. 一句總評與五維短評

**總評（79 / 100 · 🟡 75-89 堪用待打磨）**：擁有極為硬核、經得起德式 Skat 規則放大鏡檢驗的規則與殘局 AI 引擎，但把「桌機工程師戰情室」直接塞進手機首屏，導致手機觸控偏小且危險鍵無防護，且 P2P 連線與零信任 SRA 加密仍停留在半實作狀態。

| 評分維度 | 分數 | 一句短評 |
| --- | :---: | --- |
| 🎨 美學與視覺氣質 | **84** | 無印米白底＋深松綠牌桌與純 SVG 牌面質感極佳，但叫牌與功能面板同時混用藍／雙綠／金多色按鈕，且手機底部按鈕過密。 |
| 🖐️ 互動與介面合理性 | **72** | 點兩下出牌與 10 題題庫流暢，但手機互動鍵全數小於 44px、`↺ New` 誤觸即清局無確認、叫牌選單重複且被截斷在 46，P2P 悔棋會不同步。 |
| ✂️ 80/20 極簡克制 | **74** | 首屏免登入直接開局符合直覺，但手機底部連疊 3 排 12 顆小按鈕、`Hint` 與 `◎ Eval` 重疊、外觀設定在 Mode 與 Help 重複出現。 |
| 🚀 病毒傳播與分享 | **80** | 獨立分享鍵＋QR SVG＋`#puzzle=`／`#rules=`／`?room=` 帶參數連結很到位，若補強「戰報／殘局卡分享」與 P2P 等人流會更利傳播。 |
| 🛡️ 差異化護城河 | **88** | 正統 ISPA 32 張 120 Augen、雙重牌序、Reizen、Spitzen、Ramsch/Seeger/Kontra 與 ≤4 墩精算 AI 護城河極深，唯 P2P SRA 目前是主機單機模擬。 |

---

## 2. 七問直擊

### 賣點是什麼？
- **核心定位**：給**想在網頁免註冊、零廣告、離線練功或對戰的 Skat 愛好者與吃墩撲克進階玩家**，一套「完整符合德國 ISPA 官方規則、內建 4J 置頂記牌器＋即時 `◎ Eval` 參謀＋10 道經典教學題庫」的桌面級單機／傳玩撲克工具。
- **點評**：差異化其實非常明確——坊間多數免費 Skat 網頁版不是規則殘缺（沒處理 Überreizt 超叫雙倍罰分、Null 退回自然序或 Hand 連乘）、就是塞滿廣告或教學牆；這款把「練 Reizen 上限計算」與「殘局 4 墩精算」做成了學習護城河。但它把「零信任 Mental Poker SRA 連線」也擺上門面當賣點，反而拖累了整體可信度（見下題核實）。

### 功能有達到宣稱嗎？（功能核實）
- **單機 ISPA 核心與 AI（✅ 實至名歸）**：`skat-core.js` 與 `skat-ai.js` 的實作非常紮實。`effectiveSuit()` 統一處理 Suit／Grand／Null 雙重牌序，`computeRoundScore()` 精確算出 Mit／Ohne Spitzen、Hand／Schneider／Schwarz／Ouvert 與 Überreizt 雙倍罰分，`makePuzzleState()` 10 道題庫與 `SKAT-RECORD v1` 匯出匯入皆可完整還原。
- **P2P 零信任 Mental Poker（⚠️ 名不副實／半成品）**：
  1. `README.md`、`docs/HANDOFF.md` 與介面 `#cryptoBadge`（「SRA 公平發牌驗證通過」）宣稱零信任 32 張 SRA Mode A 加密發牌；但實際看 `app.js` 的 `startP2PRound()`（第 380–399 行），主機是在**自己瀏覽器內單機跑完** `MP.runFullProtocol(['s0', 's1', 's2'])`，開局瞬間就把 3 家手牌與 2 張 Skat 全部解回明文放進 `state`。
  2. `commitSkatChoice()`（第 540–544 行）呼叫 `transport.sendTo(pid, { type: 'mp_skat_key', ... })`，但遠端玩家端 `onMessage`（第 715–742 行）**根本沒有監聽 `mp_skat_key`**，實際只靠主機廣播 `state_sync` 過濾畫面。換言之，目前是「主機全知＋SRA 單機洗牌驗算」，並非真正防止主機偷看暗牌的多方分散式 SRA。
- **P2P 悔棋與開房流程（❌ 邏輯漏接）**：
  1. `performUndo()` 與 `performRedo()`（`app.js` 第 285–309 行）執行完畢後**完全沒有呼叫 `broadcastStateSync()`**，導致 P2P 模式下主機同意悔棋後，只有主機退回上一手，遠端玩家畫面仍卡在未來狀態。
  2. `requestUndo()` 在 P2P 模式下廣播 `undo_request`，但 `onMessage` 只有 `if (msg.type === 'undo_request' && p2pIsHost)` 會彈窗——若**房主**按悔棋，遠端玩家完全收不到同意視窗。
  3. 房主點擊 `#createRoomBtn` 後，PeerJS 連線 `ready` 時會立刻執行 `startP2PRound()`，在還沒有朋友加入前就用 AI 對手開局；且點擊開房／入房後 `#modeDialog` 不會自動關閉或切換成等待席次狀態。
- **叫牌面板與提示邊界條件（⚠️ 實作瑕疵）**：
  1. `app.js` 第 1041 行 `legal.bidOptions.slice(0, 14)` 硬截斷了下拉選單選項——從 `18` 起跳時第 14 個值只到 `46`，玩家拿到四條 J＋梅花長門想直接跳叫 `60`、`72` 或 `96` 會發現選單裡根本沒有！
  2. `#hintBtn` 在 `bidding` 階段（第 1837 行）直接把未翻譯的內部字元 `d.action + ' ' + d.value` 丟進 Toast，會顯示出中英夾雜的 `建議合約: hold 18` 或 `bid 20`。
  3. `#declarePanel` 在莊家勾選 `#decOuvert`（Suit/Grand Hand Ouvert）時，`SC.normalizeContract()` 已自動將 Schneider 與 Schwarz 強制設為 `true`（預覽顯示 `Sw`/`O`），但未回寫 `declareDraft`，導致 `#decSchneider` 與 `#decSchwarz` 核取方塊視覺上仍呈現未勾選。

### 操作方式、任務流程與介面配置合理且最佳化了嗎？
- **桌機主流程（雙欄配置，整體順暢但有誤觸風險）**：
  - 打開首屏即可在 `#bidPanel` 叫牌、選 Skat／Hand、點牌扣 2 張、宣告合約並「點一下選取＋再點一下出牌（或按 Play）」，無需切換頁面即可看右側記牌器與計分板。
  - **缺點**：`.side-toolbar` 把 `↶ Undo | ↷ Forward`、`◎ Eval`、`↺ New`、`☰ Mode` 排成一列，其中 `#newRoundBtn`（`↺ New`）按下後**零確認**直接開新局並清空 `undoStack`；`.panel-score` 的 `#resetScoreBtn`（`Reset`）同樣一鍵直接歸零累計戰績。
- **手機單手拇指熱區（❌ 嚴重擁擠與熱區過小）**：
  - `style.css` 的 `:root` 明明宣告了 `--tap-min: 44px`，但在 `@media (max-width: 959px)` 中幾乎沒用到：`.icon-btn`（`32×32px`）、`.call-btn`（`32px`）、`.act-btn`（`34px`）、`.mq-btn`（`30px`）、`.tab-btn`（`38px`）全數低於 44×44px 拇指舒適區。
  - 螢幕底部同時疊了**三層四等分按鈕列**：手牌下方 `.hand-actions`（`Play / Hint / By Suit / Clear`）→ `.mobile-quick-strip`（`↶ Undo / ◎ Eval / ↺ New / ☰ Mode`）→ `.mobile-tabs`（`Table / Tracker / Record / Eval`）。其中 `30px` 高的 `↺ New` 夾在 `◎ Eval` 與 `☰ Mode` 中間，單手操作極易誤觸清局。
- **叫牌（Reizen）認知與操作繞路**：
  - 輪到玩家叫牌時，`#bidPanel` 同時顯示 `#bidStepBtn`（`Bid 18`）與 `#bidCustomWrap`（預設值同樣是 `18` 的下拉選單＋`Bid` 按鈕），兩個相鄰按鈕預設都在做同一件事（叫 18），新手第一秒會困惑該按哪一顆。
  - 預設關閉 `◎ Eval` 時，叫牌面板完全不提示自己手牌能叫到幾分，對不熟德國 Skat 計算規則的玩家門檻偏高。

### KISS 了嗎？最簡了嗎？
- **未達最簡**：靜態統計 HTML 達 **75 顆按鈕、10 個 input、7 個 select**，對一個三人紙牌桌略顯沉重。
- **低頻／重複控件該整併**：
  1. **外觀設定重複**：`Table felt`（4 色桌布）與 `4-Color suits` 同時完整複製在 `#modeDialog` 與 `#helpDialog` 兩個視窗裡；應統一收進 `#helpDialog`（或只留一處設定入口），讓 `#modeDialog` 專注在「人數座位＋規則變體」。
  2. **輔助鍵重疊**：手牌列有 `#hintBtn`（Hint），工具列有 `#evalToggleBtn`（`◎ Eval`），分頁又有 `Eval`；事實上開了 `◎ Eval` 就能直接看候選牌評分，`Hint` 可降級為只在使用者未開 `◎ Eval` 時提示，或直接整合進 `◎ Eval` 推薦標記（`.recommended` 樣式其實已經寫在 `style.css` 第 281 行了！）。
  3. **工程師腔與術語曝露**：P2P 選單裡的 `WebRTC (PeerJS Cloud)`、`Same-Browser Tabs`（`#p2pTransportSelect`），以及 `SRA 公平發牌驗證通過`、`Mental Poker` 等名詞對一般牌友過度技術化；同瀏覽器雙分頁測試通道更不該和一般玩家預設選項平起平坐。

### 有更好的做法嗎？
1. **重整手機底部為「單一主動作列＋輕量分頁」**：將 `.hand-actions` 的 `Clear` 拿掉（再點一次已選牌即可取消，根本不需要獨立 Clear 鍵！），把 `Sort` 做成手牌區角落的小圖示鍵，騰出空間讓 `Play / Hint` 放大到 `44px` 高；把 `↺ New` 與 `☰ Mode` 移至頂部或收進防誤觸確認，別讓 `30px` 的 `↺ New` 躺在拇指熱區裡。
2. **叫牌面板「最小合法叫分＋常用跳階 Chips」**：拿掉會與 `Bid 18` 重複的下拉選單＋雙按鈕，改成 `[Pass]`、`[Bid 18 / Hold 18]`，旁邊僅在「還可往上跳叫」時提供一個精簡選單（只列 **大於最小叫分** 的完整合法值，不再用 `.slice(0, 14)` 截斷，且不再把 `18` 重複印兩次）。
3. **誠實化或補完 P2P SRA 協議**：若短期不改寫多方 WebRTC 輪流洗牌交換金鑰，請將 `README`／`#cryptoBadge` 文案精準改為「主機端 257-bit SRA 隨機洗牌與局後驗證」（或只在實際完成多方金鑰交換時亮起綠燈），並優先把 P2P `performUndo()` 廣播同步與等人開局流程修通。

---

## 3. 六大評審犀利點評

- **🎨 美學與視覺總監**：無印暖紙與深松綠牌桌氣質很穩，4 張 J 置頂記牌矩陣清晰耐看；但 `#bidPanel` 同時出現綠、深綠、藍、金四種飽和按鈕，手機端牌桌底下又連塞三排工具列，視覺呼吸感被壓扁了。
- **🖐️ 互動／流程與介面合理性審查員**：`style.css` 寫了 `--tap-min: 44px` 卻在手機媒體查詢裡全面失守（30–38px），還把無確認的 `↺ New` 放在 `30px` 快捷條正中央；加上 P2P 悔棋只改主機不廣播、叫牌下拉選單切在 46，這些都是實際一玩就會踩到的真傷。
- **✂️ 80/20 減法極簡師**：HTML 75 顆按鈕裡藏了不少重複品——`Clear` 鍵（點同一張牌就能取消選取）、重複的 `Bid 18` 與下拉 `18`、重複在 Mode 與 Help 各放一份的桌布設定、`WebRTC / Same-Browser Tabs` 傳輸選單，通通砍掉後首屏會清爽 30%。
- **🚀 病毒傳播與分享顧問**：有獨立分享按鈕、離線可用的純 SVG QR Code、還支援 `#puzzle=` 與 `#rules=` 直連很棒；但牌局結束後的「戰報分享」只複製純文字 `SKAT-RECORD v1` JSON（一般人貼在 LINE 看不懂），不如補一段精簡人話戰果摘要＋殘局挑戰連結更好傳。
- **😈 魔鬼代言人**：你確定要對一般玩家放「Zero-Trust Mental Poker」徽章嗎？主機瀏覽器在 `startP2PRound()` 一開局就把 32 張牌全解開存在記憶體裡，這在密碼學定義上就是「信任主機」，跟宣稱的「零信任防主機作弊」互相打臉，內行人一查程式碼會直接扣信用分。
- **🎯 領域／目標族群專家**：Skat 的 Reizen、Mit/Ohne Spitzen、10 > K > Q 與 Ramsch/Seeger/Kontra 全部做對而且 10 題經典題庫切中要害，德國老玩家會驚豔；但對剛入坑的新手，叫牌時沒開 `◎ Eval` 就完全看不到安全上限提示，建議叫牌面板旁邊至少可一鍵窺見「安全估值區間」或直接預設在 Solo 顯示提示標記。

> **🔥 評審團觀點交鋒**：領域專家肯定把 `Hint`、`◎ Eval`、4×8 記牌器與 `SKAT-RECORD` 全數保留的高完成度；但極簡師與互動審查員一致認為「功能完整 ≠ 全攤在手機首屏底部」，尤其手機端三排 12 鍵與多餘的 `Clear` / 重複外觀選單必須大刀精簡，才能同時兼顧專家深度與單手體驗。

---

## 4. 🏆 Top 3 最該改的高槓桿升級建議

1. **【投入小 × 爽度極高】放大手機觸控熱區至 ≥44px，並消除誤觸與冗餘按鈕**
   - **哪裡改**：`style.css` `@media (max-width: 959px)` 的 `.act-btn`／`.call-btn`／`.mq-btn`／`.tab-btn`、`index.html` 的 `#clearSelBtn` 與 `#newRoundBtn` / `#mqNewBtn` / `#resetScoreBtn`。
   - **怎麼改**：將手機主動作與分頁按鈕高度拉回 `var(--tap-min)`（44px）；移除手牌區的 `Clear` 鈕（改用點擊已選牌取消），把 `#mqNewBtn` 移離熱區並為 `↺ New`（牌局進行中）與 `#resetScoreBtn` 加上二次確認（或改為可 Undo 的快照）；將 `#modeDialog` 內重複的 Appearance 區塊移除，統一保留在 `#helpDialog`。

2. **【投入小 × 爽度高】修補叫牌（Reizen）面板 UX 與 3 處機能小 Bug**
   - **哪裡改**：`app.js` `renderActionPanels()`（第 1030–1065 行）與 `wireEvents()` `#hintBtn`（第 1837 行）。
   - **怎麼改**：移除 `.slice(0, 14)` 限制，並讓 `#bidValueSelect` 僅列出 **嚴格大於 `legal.minBid`** 的選項（避免旁邊已經有 `Bid 18` 按鈕時，下拉選單還預設 `18` 形成雙胞胎按鈕）；`#hintBtn` 叫牌提示改為翻譯後的本地化動作字串；`#declarePanel` 切換 `Ouvert` 時同步回寫並刷新 `#decSchneider` / `#decSchwarz` 勾選狀態。

3. **【投入中 × 誠信與體驗關鍵】修通 P2P 悔棋同步／開房等待流程，並誠實對齊 SRA 敘述**
   - **哪裡改**：`app.js` `performUndo()` / `performRedo()` / `requestUndo()` / `startP2PRound()` / `setupTransport()` 與 `README.md` / `#cryptoBadge`。
   - **怎麼改**：在 `performUndo()` 與 `performRedo()` 加入 `if (playMode === 'p2p' && p2pIsHost) broadcastStateSync()`，並讓遠端玩家也能接收與回應房主發起的 `undo_request`；開房後先進入待人加入（或點「立即對 AI 開局」）而不強制在無連線時直接發牌；在實作真正多方互動式 SRA 金鑰交換前，將介面徽章與文件誠實調整為「主機端 SRA 公平洗牌＋局後公開驗證」，或將預設 P2P 傳輸選項隱藏工程名詞 `WebRTC (PeerJS Cloud)` / `Same-Browser Tabs`。

---

## 5. 💎 最值得保留、千萬別改壞的原亮點

- **4 張 J 置頂的 4×8 記牌矩陣（`#jackPinRow` + `#deckMatrix`）與即時殘餘 Augen 計數**：在 Suit 與 Grand 局把 4 張永遠最大的 J 獨立置頂，並用底色區分未見／手牌／Skat 扣底／已出牌，同時在 `progress-strip` 標出 `61` 與 `90` 分刻度線，這套資訊視覺化是 Skat 玩家最愛的靈魂設計，千萬保留。
- **10 道精準守恆的經典殘局題庫（`SC.PUZZLES`）與 `◎ Eval` 雙明手精算**：涵蓋防超叫、造缺門、Null 逃生／破 Null、Schmiere 灌 10 分、Ramsch 躲分，且殘局練習不污染本地累計戰績（`state.puzzleId` 隔離），品質極高。
- **全手寫 `cloneState()`、`visibleState()` 視野隔離與 `SKAT-RECORD v1` 往返**：不靠 `JSON.parse(JSON.stringify(...))` 且每個階段邊界守恆（32 張／120 Augen），加上 `L1–L6` 經 Duplicate 輪換座位實測單調遞增的 AI 引擎，是整支 App 最堅實的底盤。

---

## 6. 📋 給開發窗口的討論起手式（精準改版指令）

> 我們剛完成 `skat` (`v001`) 的多觀點審查（總評 79/100），核心規則引擎、AI 強度與 10 題題庫表現非常亮眼，接下來請針對三個高槓桿項目排程收斂：(1) **手機熱區與減法**：在 `style.css` 落實 `--tap-min: 44px` 於手機端按鈕、移除手牌多餘的 `Clear` 鍵與 `#modeDialog` 重複的外觀設定、為進行中按 `↺ New` 與 `Reset` 加上確認防護；(2) **Reizen 與宣告細節修正**：拿掉 `app.js` 叫牌下拉選單 `.slice(0, 14)` 截斷與和 `Bid 18` 重複的預設值、補齊 `Ouvert` 勾選回寫與 `bidding` Hint 本地化字串；(3) **P2P 同步與誠實化**：補齊 P2P `performUndo/Redo` 的 `broadcastStateSync()` 與雙方悔棋同意流程，並檢視 `startP2PRound()` 單機跑 `MP.runFullProtocol` 的現況——請確認要改為「誠實標示為主機 SRA 洗牌＋局後驗證」，還是排程實作真正多方 P2P 金鑰交換。請先就以上三項回覆取捨方案與預估工時，確認後再動工。
