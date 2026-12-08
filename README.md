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

后端按以下顺序自动切换，前一个失败或 20 秒超时就换下一个，全部失败返回中文友好错误：

1. **OpenRouter** — `https://openrouter.ai/api/v1/chat/completions`
2. **Gemini** — `generateContent` 接口（单独格式处理）
3. **FreeModel** — `https://freemodel.in/v1/chat/completions`
4. **InferAll** — `https://api.inferall.ai/v1/chat/completions`
5. **MindsHub** — OpenAI 兼容接口

## 环境变量

Key 全部从环境变量读，**绝不要把 Key 写进代码或提交到 GitHub**。至少配置一个即可：

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `OPENROUTER_KEY` | 至少一个 | — | OpenRouter API key |
| `OPENROUTER_MODEL` | 否 | `deepseek/deepseek-chat-v3.1:free` | OpenRouter 模型 |
| `GEMINI_KEY` | 至少一个 | — | Gemini API key |
| `GEMINI_MODEL` | 否 | `gemini-2.0-flash` | Gemini 模型 |
| `FREEMODEL_KEY` | 至少一个 | — | FreeModel API key |
| `FREEMODEL_MODEL` | 否 | `deepseek-v4.1-flash` | FreeModel 模型 |
| `INFERALL_KEY` | 至少一个 | — | InferAll API key |
| `INFERALL_MODEL` | 否 | `gpt-oss-20b` | InferAll 模型 |
| `MINDSHUB_KEY` | 至少一个 | — | MindsHub API key |
| `MINDSHUB_BASE_URL` | 否 | `https://api.mindshub.ai/v1` | MindsHub 接口地址 |
| `MINDSHUB_MODEL` | 否 | `mindshub_air` | MindsHub 模型 |
| `SITE_URL` | 否 | — | OpenRouter 的 HTTP-Referer |
| `PORT` | 否 | `3000` | 监听端口（Altare 会自动注入 `$PORT`） |

## 本地运行

```bash
node server.js
# 打开 http://localhost:3000
```

不配置任何 Key 也可以启动，调用接口会返回中文提示“还没有配置任何模型 Key”。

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
