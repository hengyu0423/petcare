如何clone下來
https://hackmd.io/ECOkDSZHS66FASorpQVsZg
網頁版
https://petcarer.me

## 環境變數（重要：每個人本地都要設定）

`.env` 不會進 git，clone / pull 後**每個人都要自己建立一次**：

```bash
cd pet-api
cp .env.example .env
```

再把 key 填進 `pet-api/.env`。這次新增／需要注意的變數：

| 變數 | 用途 | 必填 |
|---|---|---|
| `GEMINI_API_KEY` | Gemini 圖片／文字辨識 | 建議 |
| `OPENROUTER_API_KEY` | 免費視覺備援（OpenRouter） | 建議 |
| `GROQ_API_KEY` | 免費視覺備援（Groq）＋營養估算 | 建議 |
| `ZHIPU_API_KEY` | 免費視覺備援（智譜，選填） | 選填 |
| `VISION_PROVIDER` | `auto`／`free`／`openrouter`／`groq`／`gemini`／`zhipu` | 建議 `auto` |

注意事項：

- **`.env` 絕對不要 commit**，只 commit `.env.example`。
- `git pull` 後如果圖片辨識行為怪怪的，先檢查自己的 `.env` 有沒有補上新變數。
- 前端（`pet app/.env`）**不要放任何 API key**；`VITE_` 開頭的變數會被打包進網頁，等同公開。


