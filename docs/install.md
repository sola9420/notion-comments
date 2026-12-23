# 安裝與驗收

準備 Node.js 24、npm、Cloudflare 帳號、已由該帳號管理的網域、可接收登入信的 Email 和一個測試用 Notion 頁面。此安裝流程使用專屬子網域，會建立兩個 D1 資料庫。Pro 還需要 Queue。請先確認服務方案、用量與可能費用。

## 1. 建立本機設定

在專案根目錄執行 `npm ci` 和 `npm test`。若 Windows 的 PowerShell 阻擋 npm 指令，可改用 `npm.cmd` 與 `npx.cmd`。

- Lite 執行 `npm run init`。
- Pro 執行 `npm run init -- --pro`，接著完成[進階設定](notion.md)。

程式會建立 `config.json` 與 `.local/secrets.json`。兩檔都已排除版本控制。請使用 UTF-8 純文字編輯器，保留 JSON 雙引號。設定檔已存在時會停止，避免蓋掉既有資料。

## 2. 帳號與網域

執行 `npx wrangler login` 並在瀏覽器登入，執行 `npx wrangler whoami` 核對目標。多帳號使用者請先在目前終端機設定環境變數 `CLOUDFLARE_ACCOUNT_ID`，避免選錯帳號。

1. 挑一個尚未被使用的 Worker 名稱與子網域。確認沒有同名服務、既有 DNS 記錄或衝突的路由。安裝程式會設定自訂網域，停用 workers.dev 及預覽網址。
2. 在 Cloudflare Zero Trust 建立 [Access 自架應用程式](https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/self-hosted-public-app/)。公開主機填留言子網域，路徑只保護 `/p2/access`。建立 Allow 規則，僅指定站主 Email，啟用該帳號能使用的登入方式。整個網域若都要求登入，讀者將無法留言。記下團隊網址與該應用程式的 AUD。
3. 在 Cloudflare Turnstile 建立 Managed 小工具，指定留言子網域。把 Site Key 放進 config.json。Secret Key 請自行填入 .local/secrets.json 的 TURNSTILE_SECRET。不能使用示範金鑰。

## 3. 填寫 config.json

| 欄位 | 內容 |
| --- | --- |
| worker | 自訂的專用名稱，3 到 41 個小寫英數或連字號，首字為英文字母 |
| origin | 留言子網域的完整 HTTPS 來源，例如 `https://chat.example.org`，結尾不加斜線 |
| publicOrigin | Notion 公開頁面實際使用的 HTTPS 來源，僅填主機部分，保留 https |
| additionalOrigin | 另允許內嵌的 HTTPS 來源，沒有就留空。Pro 的發布檢查只認 publicOrigin |
| ownerEmail | Access 允許的唯一站主信箱，全小寫 |
| issuer | 團隊完整網址，格式為 `https://團隊名稱.cloudflareaccess.com` |
| audience | Access 應用程式 AUD，64 位小寫十六進位 |
| turnstileSiteKey | Turnstile 公開金鑰 |
| ownerName | 站主暱稱，最多 30 字 |
| title、subtitle、chatTitle | 文章標題、文章副標、首頁標題，使用一般文字 |
| accent、button、background | 強調色、按鈕色、背景色，例如 `#80601d` |
| homeId | Lite 初始化時自動產生並固定。Pro 改填 Notion 首頁 ID |
| mainDatabaseId、backupDatabaseId | 新裝保持空字串，建立完成後自動寫回 |

## 4. 預演及部署

先執行下面兩行。檢查顯示的站點與綁定，預演不會登入或建立資源。部署前的空白 D1 ID 會顯示為佔位值。

```sh
npm run build
npx wrangler deploy --dry-run --no-bundle --config dist/wrangler.json --outdir build/preview
```

確認帳號、Worker 名稱及網域後，將下列 `my-chat` 換成實際 worker 值。第一行會建立並初始化專用的 `-main` 與 `-backup` [D1 資料庫](https://developers.cloudflare.com/workers/wrangler/commands/d1/)。Pro 另須在部署前建立同名前綴的 Queue。

```sh
npm run provision -- --confirm my-chat
npm run deploy -- --confirm my-chat
npm run check
```

部署會先讀取兩個資料庫的站點標記，再透過 [Wrangler](https://developers.cloudflare.com/workers/wrangler/commands/workers/) 發布 Worker 及金鑰。重複部署會更新同名 Worker，請勿指向別人的或既有的無關服務。保留本機兩份設定檔的安全備份。安裝腳本不會自動配置 Access、Turnstile 或 Notion 權限。

## 5. 用兩個視窗驗收

`npm run check` 只讀取首頁、留言 API、管理頁及 Access 的未登入轉址。網域剛建立時可稍後重試。另完成以下測試。

- 一般視窗開啟 `/reader/admin`，登入並建立兩個測試板。Pro 先完成測試文章同步，再解除全站暫停。
- 無痕視窗開啟已發布的 Notion 測試頁，檢查嵌入、手機捲動和 Turnstile。使用無個資的測試文字，確認投稿成功、另一板沒有這則留言。
- 一般視窗使用站主身分回覆，確認站主標記。刪除主留言，保留回覆並顯示移除提示。到垃圾桶復原。刪除沒有回覆的留言時，公開清單不應留下提示。
- Lite 關閉「公開顯示」後，用無痕視窗重新整理直接網址，確認看不到留言，重新開啟後原文仍在。關閉「開放投稿」只會暫停投稿。
- Pro 另做[進階驗收](notion.md)。隔日進後台查看備份紀錄並做還原演練。
