# 斯卡特 (`skat`) — 6 道品質驗收報告 (`AUDIT_REPORT.md`)

- **版本**：`v001`
- **日期**：2026-12-25
- **環境**：Windows 11 / Node.js `v24.20.0` / 無頭 Microsoft Edge（`1280×800` 桌機 ＋ `390×844` 手機 ＋ `file://` 離線單檔）

## 總覽結果

| 閘門 | 指令 | 結果 | 摘要 |
| --- | --- | --- | --- |
| 基礎與規範驗證 | `node --test tools/verify.mjs` | **PASS** | 17/17 全過（18 語系、無重複 ID、撲克憲法與靜態避坑、`offline.html` 與 R042/許願箱精確白名單、SW/preview 一致性、GoatCounter 隔離、32 張／120 分／王牌與 Null 序） |
| 共用庫靜態掃描 | `node ../webapp-kit/tools/stability-lint.mjs skat` | **PASS** | **0 error(s), 0 warn(s)** |
| 第 1 道｜獨立 Reference Model 差分 | `node tools/test-differential.mjs` | **PASS** | 6,144 組牌力比較、4,000 組 Spitzen／超叫／Hand／Schneider／Schwarz／Ouvert／Kontra／Seeger 計分矩陣、2,000 局三制完整對局（0 mismatch） |
| 第 2 道｜不變量與視野隔離 | `node tools/test-properties.mjs` | **PASS** | 10 題經典題庫全數 **32 張無重複且精確 120 Augen**；200 局牌堆守恆、手寫 `cloneState()` 對稱、AI 零暗牌/底牌外洩、`SKAT-RECORD v1` 序列化往返（含初始分與規則）與終局鎖定 |
| 第 3 道｜AI 強度、戰術回歸與分級校準 | `node tools/calibrate-levels.mjs` | **PASS** | 4/4 關鍵戰術回歸通過（Puzzle 1 Pass 27 防超叫、Puzzle 4 Null 避墩 `C8`、Puzzle 5 Schmiere 灌 10 分、Puzzle 6 保護 `♠10`）；Duplicate 輪換座位階梯單調遞增、0 非法出牌、思考 P95 遠低於預算 |
| 第 4 道｜隔離環境定向突變測試 | `node tools/test-mutation.mjs` | **PASS** | **12/12 mutants KILLED (100%)** |
| 第 5 道｜Mental Poker SRA 與 P2P 對抗 | `node tools/test-crypto-p2p.mjs` | **PASS** | `taione-skt-` 頻道前綴、32 張 SRA Mode A（10×3＋2 加密底牌、缺鑰無法單解）、3 組竄改偵測全擋、交棒金鑰束、觀戰過濾器（隱藏暗牌與 Skat；Ouvert 僅露莊家） |
| 第 6 道｜雙視窗無頭 Edge E2E 與按鈕檢查 | `node tools/test-e2e-edge.mjs` | **PASS** | 桌機 `1280×800` 0px 溢出、手機 `390×844` 4 分頁全 0px 溢出、4J 置頂與 4×8 記牌矩陣、◎ 評估切換、QR `<svg>` 實際渲染、Solo→Pass&Play 自動補真人與防偷窺遮罩、Record IO 還原、10 題題庫、`de`/`ar` RTL 不爆版、`file://` 實開 `offline.html`、**0 console/page errors** |

## 第 3 道 L1–L6 Duplicate 校準數據

| 對戰階級 | 對局數 | 淨勝分差 (`hi - lo`) | P95 思考時間 | 非法出牌 |
| --- | ---: | ---: | ---: | ---: |
| L2 vs L1 | 300 | **+1900** | 0.01 ms | 0 |
| L3 vs L2 | 300 | **+1124** | 0.01 ms | 0 |
| L4 vs L3 | 300 | **+1448** | 0.01 ms | 0 |
| L5 vs L4 | 200 | **+1425** | 1.73 ms | 0 |
| L6 vs L5 | 160 | **+1122** | 3.61 ms | 0 |
| L6 vs L1 | 120 | **+1654** | 3.76 ms | 0 |

## 第 4 道 12 組突變體（100% KILLED）

`M01_ten_point_value`、`M02_suit_base_clubs`、`M03_grand_base_24`、`M04_ten_beats_king`、`M05_null_order_J_10`、`M06_jack_trump_in_null`、`M07_spitzen_baseMult`、`M08_win_threshold_61`、`M09_schneider_90`、`M10_overbid_check`、`M11_null_hand_35`、`M12_vision_isolation`。

## 已知限制與實機待測

- 本輪為無頭 Edge 模擬驗證；**iPhone / iPad Safari 與 Android Chrome 實機安裝、主畫面更新與跨網路 WebRTC 對戰**待補發布上線後實測。
- 依 GitHub 建倉冷卻策略，本輪僅完成本機 `main` 初始提交，尚未建立遠端儲存庫與 GitHub Pages。
