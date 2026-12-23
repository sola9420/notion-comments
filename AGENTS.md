# 給安裝與維護助手

請使用繁體中文，一次解決一項需要站主決定的設定。選擇題列出編號，讓使用者能直接回覆數字。

## 安裝順序

1. 讀取 README.md、docs/install.md。確認 Node.js 24 或以上，執行 npm ci、npm test、npm run test:worker、npm run preview 與 npm run build。這些操作不需要雲端密鑰。
2. 說明 Lite 的網址在 Notion 撤下後仍可直接存取。需要自動停顯或同步才選 Pro，另讀 docs/notion.md。不要替使用者重設現有設定。
3. 執行 npm run init 或 npm run init -- --pro。只協助填寫 config.json 的非秘密欄位。請站主在本機自行填入 .local/secrets.json 並完成互動登入。不得讀取、複製、顯示或提交密鑰、登入資料、瀏覽器 Cookie、備份內容或正式留言。不要把密鑰當成命令列參數。
4. 使用 npx wrangler whoami 核對帳號，確認專用 Worker、D1、網域及可選 Queue 沒有與既有服務衝突。列出可能的費用和將建立或更新的資源。取得相應授權後才執行遠端操作。禁止把示範設定直接部署。
5. 新裝執行 npm run provision，依文件加入確認參數。失敗時先查看遠端狀態。不要刪除資料庫、清空 ID 或對舊資料庫重播 SQL。更新只執行建置、檢查和已授權的部署。
6. 執行 npm run check。依安裝文件實測登入、投稿、站主回覆、刪除還原、隱藏及跨板隔離。Pro 另測試私人管理頁和取消發布。對使用者交付完整網址與仍待驗證項目。批次修改舊文章需要站主明確同意範圍。

## 開發注意事項

- 對外入口限定 src/worker.mjs。測試用路由及模擬通行憑證不得進入正式入口。
- 站主身分只依 Access 驗證與伺服器工作階段判斷。所有公開讀寫都要保留留言板範圍和可見性檢查。
- 用戶端函式會以 toString 嵌入頁面，避免引用外部變數或使用會改寫函式的壓縮。修改後測試建置成品和離線預覽。
- 變更資料表時，請同時處理初始化、升級、備份和還原驗證。無遷移程序時不可直接更新有資料的站點。
- 僅提交明確列出的程式和文件，執行 git diff --cached --check，逐一檢查待提交檔案。不要加入 config.json、.local、dist、build、HTML、SQL、日誌或匯出檔。
