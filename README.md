# AI 聊天助手站

一个部署在 Altare 上的 AI 聊天助手站：通用聊天（多轮对话）+ 选题生成 + 视频脚本大纲 + 口播稿 + AI 搜索 + 提示词优化。只用 Node.js 标准库，零 npm 依赖。

## 功能

| 功能 | 接口 | 说明 |
| --- | --- | --- |
| 通用聊天 | `POST /api/chat` | 多轮对话，前端保存历史发给后端 |
| 选题生成 | `POST /api/topics` | 给方向，生成 8 条短视频选题 |
| 视频脚本 | `POST /api/script` | 给选题，输出脚本大纲 |
| 口播稿 | `POST /api/speech` | 给主题，写 150–220 字口播稿 |
| AI 搜索 | `POST /api/search` | 基于模型知识回答（未联网实时搜索） |
| 提示词优化 | `POST /api/prompt` | 改写提示词并说明改了什么 |
| 健康检查 | `GET /api/health` | 返回已配置的模型列表 |

## 模型兜底

后端按以下顺序自动切换，前一个失败或 20 秒超时就换下一个，全部失败返回中文友好错误。顶部模型选择器可以指定优先用的模型，选了哪个就优先用哪个，失败再按兜底链换：

1. **OpenRouter** — `https://openrouter.ai/api/v1/chat/completions`，9 个免费模型轮换：`recursive/flint-v1.1:free` → `nvidia/nemotron-3-ultra-550b-a55b:free` → `nvidia/nemotron-3.5-lightning:free` → `nvidia/nemotron-3.5-super-vl:free` → `google/gemma-4-31b-it:free` → `google/gemma-4-26b-a4b-it:free` → `particle-ai/particle-1:free` → `~recursive/flint-latest:free` → `openrouter/free`（2026-12-08 查官方模型列表确认均为免费；`deepseek/deepseek-chat-v3.1:free` 已下架）
2. **Gemini** — `generateContent` 接口（单独格式处理）
3. **FreeModel** — `https://freemodel.in/v1/chat/completions`
4. **InferAll** — `https://api.inferall.ai/v1/chat/completions`
5. **MindsHub** — OpenAI 兼容接口
6. **Pollinations** — `https://text.pollinations.ai/v1/chat/completions`，免费、无需 Key，默认模型 `openai`
7. **Cloudflare Workers AI** — OpenAI 兼容端点 `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions`，模型 `@cf/meta/llama-3.3-70b-instruct-fp8-fast`，每天 10,000 Neurons 免费
8. **Cohere** — `POST https://api.cohere.com/v2/chat`，试用 Key 免费（每月 1,000 次调用、无需绑卡），模型 `command-r-plus-08-2024`

## 环境变量

Key 全部从环境变量读，**绝不要把 Key 写进代码或提交到 GitHub**。Pollinations 免 Key，默认就是开启的，所以不配任何 Key 也能聊天（只走 Pollinations）；配了其他 Key 会按兜底链优先用前面的：

| 变量 | 必填 | 默认值 | 说明 | Key 获取页面 |
| --- | --- | --- | --- | --- |
| `OPENROUTER_KEY` | 否 | — | OpenRouter API key | https://openrouter.ai/keys |
| `OPENROUTER_MODEL` | 否 | `recursive/flint-v1.1:free` | OpenRouter 优先模型（失败后按免费清单轮换） | — |
| `GEMINI_KEY` | 否 | — | Gemini API key | https://aistudio.google.com/apikey |
| `GEMINI_MODEL` | 否 | `gemini-2.0-flash` | Gemini 模型 | — |
| `FREEMODEL_KEY` | 否 | — | FreeModel API key | https://freemodel.in |
| `FREEMODEL_MODEL` | 否 | `deepseek-v4.1-flash` | FreeModel 模型 | — |
| `INFERALL_KEY` | 否 | — | InferAll API key | https://inferall.ai |
| `INFERALL_MODEL` | 否 | `gpt-oss-20b` | InferAll 模型 | — |
| `MINDSHUB_KEY` | 否 | — | MindsHub API key | https://mindshub.ai |
| `MINDSHUB_BASE_URL` | 否 | `https://api.mindshub.ai/v1` | MindsHub 接口地址 | — |
| `MINDSHUB_MODEL` | 否 | `mindshub_air` | MindsHub 模型 | — |
| `POLLINATIONS_ENABLED` | 否 | `true` | 设为 `false` 关闭免 Key 的 Pollinations | — |
| `POLLINATIONS_MODEL` | 否 | `openai` | Pollinations 模型（`openai` 是 `openai-fast` 的别名） | — |
| `CLOUDFLARE_ACCOUNT_ID` | 否 | — | Cloudflare 账号 ID（与 CLOUDFLARE_API_TOKEN 一起配才生效） | https://dash.cloudflare.com（右下角 Account ID） |
| `CLOUDFLARE_API_TOKEN` | 否 | — | 需 Account > Workers AI > Read 权限的 API Token | https://dash.cloudflare.com/profile/api-tokens |
| `CLOUDFLARE_MODEL` | 否 | `@cf/meta/llama-3.3-70b-instruct-fp8-fast` | Cloudflare Workers AI 模型 | — |
| `COHERE_KEY` | 否 | — | Cohere 试用 Key（每月 1,000 次调用） | https://dashboard.cohere.com/api-keys |
| `COHERE_MODEL` | 否 | `command-r-plus-08-2024` | Cohere 模型 | — |
| `SITE_URL` | 否 | — | OpenRouter 的 HTTP-Referer | — |
| `PORT` | 否 | `3000` | 监听端口（Altare 会自动注入 `$PORT`） | — |

## 本地运行

```bash
node server.js
# 打开 http://localhost:3000
```

不配置任何 Key 也可以启动，聊天会走免 Key 的 Pollinations；如果把 `POLLINATIONS_ENABLED` 设为 `false` 且没配任何 Key，调用接口会返回中文提示“还没有配置任何模型 Key”。

## 部署到 Altare

1. 把本目录推到一个 GitHub 仓库（公开或私有均可，不要提交任何 Key）。
2. 打开 Altare 控制台 → Apps → New app → 选择 **GitHub repository** → Connect GitHub，安装 Altare GitHub App，选这个仓库。
3. 确认 Build and run：运行时 Node.js 24，启动命令 `node server.js`（或 `npm start`），应用监听 `$PORT`。
4. 选区域和大小，创建应用，首次部署自动开始。
5. 在应用的 **Deployments → Settings** 里添加环境变量（至少一个 Key，见上表），保存后应用会自动重新部署。
6. 打开应用给的 HTTPS 地址，确认首页能打开、聊天能正常回复。

## 安全与限制

- 公开版，无登录系统（后续再加）。
- 同一 IP 每分钟最多 20 次 API 请求，超了返回 429。
- 请求体上限 100KB。
- 每个模型调用 20 秒超时，超时自动换下一个。
