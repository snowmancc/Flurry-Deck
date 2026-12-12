# FlurryDeck

*A flurry of agents, one calm deck.* 一群 agent 的忙亂，收在同一座指揮台。

個人用的桌面工作台（簡稱 Flurry）：把同時進行的專案、終端機與 AI agent 對話收在同一個視窗裡，用左側清單切換。

- **三層結構**：workspace → 專案區塊 → 工作區塊。專案區塊只是分組；資料夾綁在工作區塊上。
- **CLI 工作區塊**：一個在指定目錄啟動的終端機，可以設定啟動指令直接進 agent（例如 `claude`）。Flurry 不限制程式的存取範圍。
- **目錄工作區塊**：一個資料夾的檔案樹，點檔案就在右邊預覽（Markdown、文字、圖片），也可以新增、改名、拖曳搬移、刪除（進資源回收筒）。唯讀，編輯交給外部程式；其他程式改了檔案，畫面會跟著更新。碰不到資料夾以外的東西。
- **白板工作區塊**：內嵌 Excalidraw 的畫布，存成你指定資料夾裡的 `.excalidraw` 檔，畫了就自動儲存。「複製圖片」可以把白板（或選取的部分）貼給 agent；「送給 agent」直接把圖片和一句話放到執行中的 Claude Code 的輸入列，不必離開白板；預設不替你按 Enter，也可以勾選直接送出。其他程式改了這個檔案會跟著更新；兩邊都有變更時由你決定留哪一份。字型隨程式打包，不連網。
- **多視窗工作區塊**：一張沒有邊界的桌面，把同一個 workspace 裡的其他工作區塊擺成視窗，同時看、同時操作。視窗可以拖曳、調整大小；它們只是檢視，關掉視窗不會結束程式。
- **外觀**：深色、淺色或跟隨系統，左下角切換。
- **背景執行**：切到別的區塊時程式繼續跑，切回來畫面與捲動紀錄都在。
- **狀態標記**：不在畫面上的區塊有新輸出並靜止下來（或響鈴、程式結束）時，左側會標亮。Flurry 啟動的 Claude Code 會回報真實狀態：工作中、等你回答、完成、出錯。
- **「需要你」的收件匣**：等你回答、以及完成或出錯但還沒看過的區塊，左下角顯示數量，`Ctrl+Shift+A` 跳到下一個。只有等你回答時才發系統通知。
- **拖曳排序**：專案區塊與工作區塊都可以拖曳，工作區塊可以拖到另一個專案區塊。

完全在本機運作，不需要網路或帳號。目前只在 Windows 11 上測過。


## 編譯

需要 Node.js、Rust（stable）與 WebView2（Windows 11 內建）。第一次先安裝相依套件：

```
npm install
```

### 開發時

```
npm run tauri dev
```

開一個會隨原始碼更新的視窗。前端由 Vite 提供（連接埠 1430）。

### 自己用的版本

```
npm run tauri build
```

產生：

- `src-tauri/target/release/flurry.exe`：單一執行檔，可以直接執行。
- `src-tauri/target/release/bundle/msi/` 與 `bundle/nsis/`：兩種安裝檔，擇一即可。

FlurryDeck 開著的時候執行檔被鎖住，會編譯失敗（`存取被拒`）；先關掉再編譯。

### 給別人用的版本

```
npm run release
```

和上面一樣產生執行檔與兩種安裝檔，另外多一個免安裝的 `bundle/portable/FlurryDeck_<版本>_x64-portable.zip`（解壓縮後執行 `FlurryDeck.exe`）。

要發給別人時請用這個指令，不要用 `npm run tauri build`：一般的編譯會把這台電腦的資料夾路徑（含 Windows 帳號名稱）寫進程式，`release` 會把它們換掉，並在打包前檢查一次，找得到帳號名稱就中止。第一次執行，或和 `tauri build` 交替使用時，所有元件都要重編，會比較久。

發出去的檔案不含你的設定（見「資料放在哪裡」）。沒有數位簽章，別人執行時 Windows 可能顯示「不明發行者」的警告。

### 更換圖示

圖示的來源是 `src-tauri/app-icon.png`（1024×1024，圓角、透明邊）。換掉它之後重新產生各種尺寸：

```
npx tauri icon src-tauri/app-icon.png
```

## 測試

```
cargo test --manifest-path src-tauri/Cargo.toml   # 設定、啟動指令、終端機工作階段、檔案操作、監看、白板檔
npm test                                          # 狀態標記、拖曳落點、檔案樹、白板檔的讀取
cargo build --manifest-path src-tauri/Cargo.toml
npm run e2e                                       # 操作真正的應用程式
```

端對端測試把設定放在 `e2e/tmp`，並以 `e2e/fake-agent.mjs` 代替 agent，不會動到你自己的設定與剪貼簿，也不會用到任何帳號；你自己的 Flurry 開著時也可以跑。目錄區塊的測試只操作 `e2e/tmp/files`；其中一步會把一個名為 `flurry-e2e-刪除測試.ts` 的空檔案送進資源回收筒。

## 資料放在哪裡

設定只有一個檔案：`%APPDATA%\dev.flurry.app\flurry.json`（workspace、專案區塊、工作區塊的清單與上次的位置）。除了你自己建立的白板檔（`.excalidraw`，放在你指定的資料夾），Flurry 不會在你的專案資料夾裡留下任何檔案，也不保存終端機的輸出。目錄區塊只會做你在畫面上要求的檔案操作。
