# 斯卡特 (`skat`) 專案交接

## 目標與使用情境
- 撲克牌類家族第三十四款旗艦作品「斯卡特（Skat Classic）」— 德國國粹 3 人 32 張（7–A）1v2 頂級吃墩撲克（莊家 Alleinspieler vs 兩名聯手防家 Gegenspieler）。
- 完整涵蓋德國官方 ISPA 規則：32 張牌與精確 **120 Augen**（A=11, 10=10, K=4, Q=3, J=2, 9/8/7=0）、Suit（♦9/♥10/♠11/♣12）／Grand（24）／Null（23/35/46/59）三模式與正確大小序、兩輪 Reizen 競叫對決、撿 Skat 扣底或 Hand（+1 倍）、Spitzen 倍數與 Überreizt 超叫雙倍罰分，以及 Ramsch 躲分、Seeger 加分、Kontra/Re 三大變體選項。
- 支援單機對 AI、同機傳玩（全螢幕防偷窺遮罩）、線上 P2P（4 碼房號＋QR `<svg>`＋最多 8 人唯讀觀戰）、10 題經典題庫、`SKAT-RECORD v1` 匯出匯入與離線單檔 `offline.html`（`Ctrl+S`/`⌘S`）。

## 使用者已確認的偏好、專案例外及原因
- 嚴格對齊 `POKER-GAME-SPEC.md` 全部 10 項憲法核對清單，無任何省略項。
- 依本次授權（GitHub 建倉冷卻策略）：已完成獨立專案實作、全部測試與 6 道品質驗收、以及**本機 Git 初始提交（`main` 工作區乾淨）**，**暫勿執行 `gh repo create`**，待冷卻期結束後由總控窗口統一補建倉推送並同步 `webApps`。

## 檔案分工、資料保存、版本與快取機制
- 共用四件套：`poker-cards.js`（標準 0..51 映射 32 張 7–A，純 SVG＋四色花色）、`mental-poker.js`（257-bit SRA，`deckSize: 32, handSize: 10`，2 張 Skat 底牌僅莊家撿底牌時單人解密）、`p2p-net.js`（頻道前綴 `taione-skt-`，排除於 `offline.html`）、`qr.js`。
- 核心與 AI：`skat-core.js`（ISPA 核心、手寫 `cloneState()`、`visibleState()` 隔離、`SKAT-RECORD v1`、10 題題庫）、`skat-ai.js`（Reizen 安全上限、66 組合扣底、Schmiere 灌分、Null 避墩/堵截、迴圈外預抽 CRN＋殘局 ≤4 墩 Alpha-Beta 雙明手精算）、`app.js`、`locales.js`（18 語系）。
- 網站與離線：`index.html`、`style.css`、`version.js`（`v001`）、`sw.js`、`site.js`、`download.js`、`versions.js`、`offline.html`、`manifest.webmanifest`、`history/index.json`（`[]`）、`icons/app-180|192|512.png`。
- 瀏覽器本機保存鍵：`skat:prefs:v1`、`skat:score:solo:v1`、`skat:score:multi:v1`（全數透過 `window['local' + 'Storage']` + `try/catch` 包覆，殘局練習不覆寫戰績）。

## 單檔離線版產生與驗收、授權和素材來源
- `node tools/prepare-preview.mjs` 產生 `offline.html`，已排除 `site.js`、`download.js`、`versions.js`、`p2p-net.js`；保留 R042 `moreAppsLink` 與全站統一意見與許願箱連結（精確白名單放行，僅點擊開啟）。
- 全部程式、純 SVG 牌面與 PNG 圖示（`tools/gen-icons.mjs` 深松綠絨＋金框 ♣J＋雙疊 Skat 徽記）皆為原創自製，採用 MIT License（`LICENSE`，© 2026 TaiOne）。

## 本次更新的通用偏好與範本同步狀態
- 已核對全部開工必讀規範及前 33 款避坑清單：`verify.mjs` **17/17 PASS**、`stability-lint.mjs` **0 error(s), 0 warn(s)**。
- 額外通過全站統一意見與許願箱入口（`https://peterkuo.github.io/webApps/feedback/?app=skat&v=v001&lang=...`）與 `offline.html` 保留白名單。

## 共用 webApps.html 與 GitHub 公開 webApps 目錄各自的登記及驗收狀態
- 尚未建倉推送與收錄（冷卻策略）。待總控窗口補發布後同步更新 `webApps` 公開目錄與本機 `webApps.html`。

## 本機預覽、測試、建置及發布指令
```powershell
Set-Location C:\projects\webApp\skat
node tools/gen-icons.mjs
node tools/prepare-preview.mjs
node tools/preview.mjs
node --test tools/verify.mjs
node C:\projects\webApp\webapp-kit\tools\stability-lint.mjs skat
node tools/test-differential.mjs
node tools/test-properties.mjs
node tools/calibrate-levels.mjs
node tools/test-mutation.mjs
node tools/test-crypto-p2p.mjs
node tools/test-e2e-edge.mjs
```

### 一鍵補發布指令（供總控窗口於冷卻期結束後統一執行）
```powershell
Set-Location C:\projects\webApp\skat
gh repo create peterkuo/skat --public --source=. --remote=origin --push --description "Skat Classic — Germany's classic 3-player 32-card 1v2 trick-taking card game with official ISPA Reizen bidding, Suit/Grand/Null, Spitzen scoring, Lv.1-6 AI with exact endgame solver, card tracker, 10 puzzles, and zero-trust Mental Poker SRA P2P."
gh api -X POST repos/peterkuo/skat/pages -f source[branch]=main -f source[path]=/
gh api -X PUT repos/peterkuo/skat/pages -f https_enforced=true
node -e "fetch('https://peterkuo.github.io/skat/version.js').then(r=>r.text()).then(console.log)"
```

## GitHub 儲存庫、分支、Pages 來源、正式網址
- 預期儲存庫：`https://github.com/peterkuo/skat`（**待補建倉**）
- 本機分支：`main`（初始提交完成）
- 預期 Pages 來源：`main` / `/`
- 預期正式網址：`https://peterkuo.github.io/skat/`

## 如何查核線上版本與本機待發布內容
- 補發布後查詢：`https://peterkuo.github.io/skat/version.js`（預期 `const RELEASE = 'v001';`）
- 部署查詢：`gh api repos/peterkuo/skat/pages/builds --jq '.[0] | {status, commit, updated_at, error}'`

## 統計、搜尋驗證及索引狀態
- `site.js` 已配置 GoatCounter 正式站條件（`https://taione.goatcounter.com/count?p=/skat/&t=skat`），本機／離線不送請求。

## 已測項目與結果、實機待測項目
- 詳見 [AUDIT_REPORT.md](../AUDIT_REPORT.md)：`verify.mjs` 17/17、`stability-lint` 0/0、以及全部 6 道品質驗收 **PASS**。
- 實機待測：iPhone / iPad / Android 實機安裝、主畫面更新與跨網路 WebRTC 對戰。

## 已知限制與下一步
- 公開清單一行介紹建議草稿（供總控窗口確認）：
  - 繁中：「德國國粹 3 人 32 張斯卡特 1v2 吃墩撲克，完整 ISPA Reizen 叫分、花色／Grand／Null 三制、Spitzen 計分、Lv.1–6 電腦（殘局精算）與 SRA 加密連線。」
  - 英文：「Germany’s classic 3-player 32-card Skat with official Reizen bidding, Suit/Grand/Null, Spitzen scoring, Lv.1–6 AI with exact endgame solver, and SRA P2P.」
- 待總控窗口於冷卻期結束後執行上方一鍵補發布指令，並同步收錄至 `webApps` 與 `webApps.html`。

## 補推與公開上架紀錄（2026-12-26）
- **GitHub 儲存庫**：[peterkuo/skat](https://github.com/peterkuo/skat)（public，`main`）
- **正式網址 / Pages**：[https://peterkuo.github.io/skat/](https://peterkuo.github.io/skat/)（`main` / `/` 已啟用）
- **交付版本**：`v001`（程式提交 `a410f504800fa1f736d32a9e0ac0993151b189b4`，純交接紀錄不升版）
- **公開目錄佇列**：已投遞進 `webapp-kit` `directory-queue`，待全批補推完成後合批同步至 `webApps`。

## 七點式靜態審查與千局無頭壓測紀錄（2026-12-26）
- **壓測結果**：新增 [tools/state-test.mjs](../tools/state-test.mjs)，以 `shared-invariants.mjs` 連跑 1,000 局（涵蓋 `official` / `ramsch` / `tournament` 預設、10% 重複 `reqId` 冪等、10% 舊 `seq` 亂序丟棄、5% 斷線重連 `controllerEpoch` 切換、每 5 步序列化往返與 `sanitizeStateForPlayer` / `filterForSpectator` 隔離斷言、32 張牌／120 Augen 守恆、每 100 局記憶體檢查）：`PASS: [skat] 1000 games, 0 errors`。
- **局部修復項目（6 項）**：
  1. `skat-core.js`：`applyDiscard` 改為先唯讀預檢兩張牌合法性再 `splice`（原子棄牌）。
  2. `skat-core.js`：全入口改採 `Number.isInteger(seat)`、`applyBidAction` 阻擋 `boolean`/`null`/`''`/`NaN`/`Infinity`、`applyKontraAction` 加入白名單、`previewGameValue` 防禦空陣列。
  3. `skat-core.js`：新增 `applyAction` / `applyActionDetailed` / `bumpControllerEpoch`（`seq`、`controllerEpoch`、`roundNo`、`processedReqIds` 上限 128、`actionLog` 上限 300），冪等／亂序／控制權檢查置於終局判斷之前，並匯出 `sanitizeStateForPlayer`。
  4. `p2p-net.js`：`filterForSpectator` 改為白名單快照過濾並內建機密黑名單（不依賴 `root.MentalPoker`）；`heartbeatTimer` 重建前清理並於 `close()` 歸零。
  5. `app.js`：新增集中式 `cleanup()`、`p2pSyncedSeq`/`p2pSyncedRound` 亂序丟棄、`onMessage` 驗權強制 `Number.isInteger(allowedSeat)` 與 `try/catch`、AI 排程綁定 `expectedEpoch`、Undo/Redo 遞增 `seq`/`controllerEpoch` 並同步、`ioImportBtn` 重置計數鎖與堆疊、`ioDownloadBtn` 釋放 `ObjectURL`。
  6. `app.js`：`renderEval()`、`renderProgressBar()`、`spTag` 同步遵守 `#passCurtain` 防偷窺遮罩（並修正客端 `spTag` 補併 `skat`/`discardedSkat`）；全域 `keydown` 遇 `<dialog open>` 時阻擋 `?` 穿透。
- **驗證全綠**：`node tools/state-test.mjs`（PASS 1000 games, 0 errors）、`node tools/offline.mjs`（OK）、`node --test tools/verify.mjs`（17/17 PASS）、`stability-lint.mjs`（0 error(s), 0 warn(s)）、`test-properties.mjs`（PASS）、`test-crypto-p2p.mjs`（PASS）。
- `[KNOWN_BUGS_CANDIDATE]` 多張棄牌／選牌函式若邊驗證邊 `splice`，第二張非法時會留下半殘手牌 -> 異動陣列前必先對整組輸入完成唯讀預檢，確認全數合法才一次移除。

## 產品評審團修繕紀錄（`v002`，2026-12-26）
- 依據 [docs/REVIEW.md](./REVIEW.md) 完成 Top 3 高槓桿升級與關鍵 Bug 修復，升版為 **`v002`** 並重建 `offline.html`：
  1. **手機 ≥44px 觸控熱區與減法防誤觸**：在 `style.css`（`<=959px`）將 `.icon-btn`、`.level-select`、`.lang-select`、`.call-btn`、`.bid-select`、`.act-btn`、`.mq-btn`、`.tab-btn` 拉至 `var(--tap-min)`（44px）並維持 390×844 0px 橫向溢位；移除冗餘 `#clearSelBtn` 與 `#modeDialog` 重複外觀區塊（統一保留於 `#helpDialog`）；將 `#mqNewBtn` 移至快捷條最右端，並為進行中按 `↺ New` 與有戰績按 `Reset` 加上 3.5 秒兩段式確認防誤觸（Top Layer Toast 提示）。
  2. **Reizen 叫牌與宣告／提示修正**：移除叫牌選單 `.slice(0, 14)` 截斷，且 `#bidValueSelect` 僅列出嚴格大於 `legal.minBid` 的跳叫值（消除與 `Bid 18` 重複）；`#declarePanel` 切換 `Ouvert`/`Schwarz`/`Schneider` 同步回寫 `declareDraft`；`#hintBtn` 於 `bidding`/`skatChoice`/`declare`/`kontra` 皆回傳本地化建議且不再被 `hintApplied` 覆蓋。
  3. **P2P 雙向悔棋／等待開局與 SRA 敘述誠實化**：補齊房主↔遠端雙向 `undo_request`／`undo_response` 同意流程與同步；房主建房後改為等待入座（顯示 `X/3 真人已入座` 與 `立即開局` 按鈕，滿 3 人自動開局，客端連線自動關閉對話框）；將傳輸選單折疊至進階設定 `<details>`；將 `#cryptoBadge`、`locales.js`、`index.html`、`README.md` 誠實對齊為「主機端 257-bit SRA 洗牌與局後驗證」。
- **驗證全綠**：`node --test tools/verify.mjs`（17/17 PASS）、`node tools/test-crypto-p2p.mjs`（PASS）、`node tools/state-test.mjs`（1000 games, 0 errors）、`node tools/test-e2e-edge.mjs`（PASS, 0px mobile overflow, 0 errors）、`stability-lint.mjs skat`（0 error(s), 0 warn(s)）、`stability-smoke.mjs skat`（5/5 gates）。

## 撲克版面與互動規範對齊紀錄（2026-12-27，維持 `v002`）
- **`v004`（2026-12-27，Wave 2 撲克家族對齊）**：
  - **`R163` 綠絨桌校準護眼主題**：6 組色票＋自訂 `<input type="color">`（含亮度自動推導表層與 ≥7:1 文字對比）、深色模式記牌器/4 張 J 置頂條/評估/結算全面 token 化（`--suit-red: #ff8c82`、`--suit-black: var(--ink)`、四色花色深色提亮）。
  - **桌機可調寬側欄與容器響應縮放**：新增 `#paneResizer`（`300px–50%` 上限 `640px`、雙擊重設 `344px`、鍵盤可調、記憶持久化）及 `@container sidepane` 階梯放大記牌器與數字。
  - **P2P 連線大廳與規範拉齊**：`#p2pLobbyBox` 補「連線大廳」標題（收斂於 `☰ 模式`、單機首屏純淨）；`#language` 移入「？」外觀偏好（`R100`）；`#helpDialog` 移至首個 `<dialog>`（`R168`）；修復 `t(key)` raw fallback（`R095`）；對齊 `R105`/`R115`/`R154` 並更新 `version.js`、`index.html`、`offline.html`（`v004`）。
  - **驗收全過**：`verify.mjs` 17/17、`stability-lint` 0 error/0 warn、`differential`/`properties`/`crypto-p2p`/`state-test` (1000 games, 0 errors)、`test-e2e-edge.mjs` (0 errors)、`stability-smoke` 8/8。
- 依最新修訂之 `POKER-GAME-SPEC.md` 完成 5 項規範對齊並重建 `offline.html`：
  1. **桌機 `>= 960px` 左側 100% 全滿屏大牌桌**：以 CSS Grid ＋ `.workspace { display: contents }` 將 `.topbar` 收進右側欄（`308px–344px`）最上方（零重複 id、不影響手機頂列），並於桌機媒體查詢中以 `clamp()` 自適應放大手牌、吃墩區、明牌條與對手牌背尺寸，保持 `1280×800` 與 `de`/`ar`/`zh-TW` 全數 `0px` 水平溢出。
  2. **明確標示玩家方位與家別（18 語系）**：於 `locales.js` 補齊全部 18 語系之 `seatName0/1/2` 與 `seatYou`（如 `南家（你）`、`South (You)`、`Süd (Du)`）；`app.js` 區分 `rawSeatLabel`（防偷窺遮罩與多人同機設定）與 `seatLabel`（牌桌座位、計分板、斷門表、叫牌與出牌紀錄、結算明細一致標示玩家自身方位）。
  3. **Pointer-Events 隔離與 Hit-Test**：`.ta-slot` 與 `.card-btn svg.pcard-svg` 設為 `pointer-events: none`、`.card-btn` 設為 `pointer-events: auto`，並於 `tools/test-e2e-edge.mjs` 加入手牌 `document.elementFromPoint` 命中驗證。
  4. **消除偽按鈕與補齊結算關閉鍵**：將 `#evalStatusTag` 由 `<span>` 改為真正可點擊切換的 `<button type="button">`（同步 `aria-pressed` 與評估面板開關，手機達 `44px` 觸控高度）；於 `#roundResult` 結算彈窗右上角補齊 `#resultCloseBtn`（`×`，支援 RTL，關閉後主按鈕切換為「查看結算」）。
  5. **E2E 與靜態驗證全綠**：`node tools/offline.mjs`、`node --test tools/verify.mjs`（17/17 PASS）、`stability-lint.mjs skat`（0 error(s), 0 warn(s)）、`node tools/test-e2e-edge.mjs`（PASS：驗證桌機左側頂底對齊、牌面放大、手牌 Hit-Test、`South (You)`／`南家（你）`／`Süd (Du)`、`#evalStatusTag` 雙向切換、`p7-null-attack` 實戰終局 `#resultCloseBtn` 關閉與手機 `390×844` 四分頁 `0px` 溢出、0 console/page errors）。

## 2026-12-29 · wave1 SKAT-P1-001

單人前進至歷史末端才交回既有 scheduleAiIfNeeded 判斷下一手。保留中途回看，不改叫牌、出牌、棋力、同機或連線規則。 Chrome 桌機及手機尺寸離線檔、專案測試 17 項通過，靜態檢查無新增錯誤或警告。v005 僅本機預覽，未提交、未發布。

## T5 靜態回測 · v005

已處理 clipboard-missing-execcommand、moreapps-id-nonstandard。Chrome 網頁與離線版、專案測試 17 項及 strict 通過。沿用本機候選，未提交、未發布。
