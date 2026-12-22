# 隨身書閣

可離線使用的 iPhone 閱讀器，支援 MD、TXT 與 PDF。書、進度和書籤只存在使用者自己的手機，不會上傳。

- `src/`：原始碼（純 HTML、CSS、JavaScript，沒有打包步驟）
- `docs/`：GitHub Pages 使用的成品，由 `python3 build.py src docs` 產生。改完 `src/` 後要重新產生，離線快取才會更新
- PDF 由 [pdf.js](https://github.com/mozilla/pdf.js) 3.11.174 處理（Apache-2.0，授權見 `src/pdfjs-LICENSE.txt`）

## 安裝到 iPhone

用 Safari 打開網址，點分享按鈕，選「加入主畫面」，再從主畫面的圖示打開並匯入書。
