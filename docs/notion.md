# Pro 進階設定

請先用全新的測試資料庫驗收。這個模式會寫入已授權的 Notion 頁面，包含範本套用、文章狀態、管理資料與管理用嵌入區塊。請勿讓連線接觸無關資料。使用 [Notion API 版本](https://developers.notion.com/reference/versioning) `2026-12-01`，欄位名稱和類型必須相符。

## 1. 準備兩組連線

- 主連線須有讀取、插入和更新內容權限。只分享文章資料庫、私人管理父頁和私人範本所需頁面。把金鑰填入本機 `.local/secrets.json` 的 `NOTION_TOKEN`。
- 首頁使用另一個只讀連線，將金鑰填入 `HOME_NOTION_TOKEN`，限制在首頁所需範圍。Notion 授權可能延伸到子頁，請先檢查頁面層級。管理區與範本放在公開樹之外。
- 兩個金鑰都不要交給 AI。保留 Turnstile 密鑰。管理資料庫、管理父頁和範本都須保持私人。

## 2. 建立頁面和欄位

首頁須為已發布的工作區頂層頁面。首頁與公開文章的 public_url 都要符合 config.json 的 publicOrigin。請在文章資料庫新增下列欄位。

| 文章欄位 | 類型與內容 |
| --- | --- |
| 原有標題 | 標題，欄位名稱可自訂 |
| 開放留言 | 核取方塊，預設不勾選 |
| 留言區狀態 | 選取，選項為待建立、已建立、建立失敗、已停用 |

在另一個未公開的父頁建立全新的私人留言管理資料庫。

| 管理欄位 | 類型 |
| --- | --- |
| Name | 標題 |
| 留言ID、文章ID、讀者原文、暱稱、回覆對象、同步狀態 | 各自建立文字欄位 |
| 站主、已編輯、未讀、劇透 | 各自建立核取方塊 |
| 狀態 | 選取，選項為顯示、已刪除 |
| 留言時間 | 日期 |
| 同步版本 | 數字 |

另建名為「留言框高度範本」的私人子頁，不加圖示、封面或說明。只放一個 Embed，網址為留言站的 `/reader/layout-preview`，可先把高度設為 840 像素。部署前若預覽網址尚未生效，先保留該區塊，部署後再確認尺寸。

## 3. 填入設定

執行 `npm run init -- --pro` 產生欄位。頁面、資料庫和資料來源 ID 都使用小寫、含連字號的 UUID。可從 Notion 連線可存取的資料庫資訊確認 data_sources 清單。不要拿網址中的檢視 ID 當作資料來源 ID。

| 欄位 | 對應內容 |
| --- | --- |
| homeId | 首頁 Page ID |
| BOOK_DATABASE、BOOK_SOURCE | 文章資料庫及其資料來源 |
| ADMIN_DATABASE、ADMIN_SOURCE、ADMIN_PARENT | 私人留言管理資料庫、其資料來源及直接父頁 |
| LAYOUT_PAGE、LAYOUT_PARENT | 私人高度範本及直接父頁，可與管理區共用父頁 |
| PILOT_BOOK | 已發布的測試文章，在文章資料庫內，首次僅勾選此篇 |
| NEW_BOOKS_FROM | 首次留空，僅針對測試文章。驗收後再設定新文起點 |
| sender | 預設留空。要啟用異常通知，須另外設定寄信網域與驗證站主收件地址 |

依[安裝文件](install.md)完成 provision。部署前建立 Queue，以下以 worker 值 my-chat 為例。

```sh
npx wrangler queues create my-chat-sync
```

## 4. 驗收與開放

1. 部署後先維持全站暫停投稿。從 `/reader/admin` 確認測試篇完成巡查，且只有一個嵌入框。首頁的 `/home` 由站主自行放置。再解除暫停。
2. 以無痕視窗投稿。確認私人管理資料庫收到一筆未讀留言，檢查對應文章 ID。在管理頁回覆，再從 Notion 管理區的內嵌操作區編輯該站主回覆。檢查垃圾桶、復原、劇透及已讀同步。請勿直接修改讀者原文。
3. 排程每分鐘啟動，另有延遲佇列補查。請實測兩邊的時間差，限流、待處理數量和服務異常都可能讓同步超過一分鐘。明確操作以操作紀錄的順序處理。原生 Notion 欄位延遲送達且已有同欄位較新操作時，保留較新結果並顯示警告。此時請重新讀取再操作。
4. 取消勾選後仍能看見舊留言，但無法新增。取消發布後，重新整理文章留言網址，應停止顯示並拒絕投稿。再次發布後，檢查原文仍在。判斷依 Notion API 當下回傳狀態，無法收回已經送到瀏覽器的內容。
5. 確認完成後，將 NEW_BOOKS_FROM 設為選定的 UTC 分鐘，例如 `2027-01-01T00:00:00.000Z`，重新建置和部署。自該時間起建立、已公開且已勾選的文章才加入新文流程。**之後保持這個值固定**，已登記文章會依起點比對範圍。

## 5. 選用的舊文批次作業

舊文不會自動啟動批次。先備份，確認標記及範本，並在隔離資料庫試做。批次僅處理時間起點以前、已公開、勾選開放留言且尚未加入的文章。單次掃描上限為 999 筆舊文章。請在主 D1 主控台分階段執行，每次先檢查 `SELECT value FROM reader_management WHERE key='retro:v1'`。切勿一次貼上所有階段。

**掃描** 只記錄候選 ID，等待狀態變成 review。已有工作時請先查明狀態，勿覆蓋紀錄。

```sql
INSERT INTO reader_management(key,value) VALUES ('retro:v1','{"mode":"scan"}');
```

**抽樣寫入** 請逐筆核對候選 ID，取得站主確認後才執行。最多成功三篇就暫停。若候選不足可能直接完成。遇到 hold 請檢查 error 和頁面現況，避免重複套用範本。

```sql
UPDATE reader_management SET value=json_set(value,'$.mode','sample')
WHERE key='retro:v1' AND json_extract(value,'$.mode')='review';
```

**繼續其餘文章** 確認前三篇內容、位置、留言網址及原文都正常，且站主同意全部候選範圍後才執行。

```sql
UPDATE reader_management SET value=json_set(value,'$.mode','run','$.approved',json('true'))
WHERE key='retro:v1' AND json_extract(value,'$.mode')='check';
```

**核對結果** 等待 finished 後啟動唯讀的頁面檢查，查看 verified 和 skipped 數目。

```sql
UPDATE reader_management SET value=json_set(value,'$.mode','audit','$.at',0)
WHERE key='retro:v1' AND json_extract(value,'$.mode')='finished';
```
