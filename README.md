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
| 健康检查 | `GET /api/health` | 返回已配置的模型列表（不扣额度、无需登录） |
| 注册 / 登录 / 退出 | `POST /api/auth/register`、`/api/auth/login`、`/api/auth/logout` | 用户名 + 密码，登录后返回 token |
| 当前状态 | `GET /api/auth/me` | 登录用户返回用户名/额度；访客只返回未登录状态 |
| 管理员 | `GET /api/admin/users`、`POST /api/admin/grant`、`POST /api/admin/disable` | 仅管理员 token 可调 |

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

## 账号与额度（参照 ChatGPT 免费额度模式）

- **注册登录**：用户名 + 密码注册（不用邮箱）。用户名 3-20 位字母、数字或下划线，唯一；密码至少 6 位，用 `crypto.scrypt` 加盐哈希存储，绝不存明文。登录后发随机 session token（有效期 30 天），前端存 localStorage，请求带 `Authorization: Bearer <token>`。
- **额度**：注册送 **10 点**免费额度。6 个 AI 功能每次**成功**调用扣 1 点，调用失败不扣。额度为 0 时接口返回 HTTP 402 和中文提示“额度已用完，请联系管理员增加额度”，只能等管理员发额度后继续用。
- **访客**（未登录）：**不能调用** 6 个 AI 功能，未带有效 token 直接返回 HTTP 401 和中文提示“请先登录后使用，注册即送 10 点免费额度”。前端侧边栏提示“登录后免费使用 10 次”，访客发消息或点功能会弹出登录/注册弹窗。
- **管理员**：环境变量 `ADMIN_USERNAME` 和 `ADMIN_PASSWORD` 都设了才启用。服务启动时确保该管理员账号存在，密码以环境变量为准、每次启动同步更新（改环境变量即可改密码）。管理员额度无限、不扣点。管理员登录后左侧边栏有“管理后台”入口，可看所有用户、给指定用户加额度（可填负数扣减，结果不低于 0）、禁用/启用账号。被禁用的用户登录和调用都会被拒绝。
- **数据存储**：用户和 session 存在 JSON 文件里，路径由 `DATA_DIR` 控制，默认 `./data/users.json`（相对应用目录）；写入是原子化的（先写临时文件再 rename）。**注意：部署平台重新部署时文件系统是否保留还不确定**——如果 Altare 重新部署会清空文件系统，用户数据会随之丢失，届时需要把 `DATA_DIR` 指到持久卷，或把存储层换成数据库/KV（存储已单独封装成几个函数，方便替换）。
- 每次 AI 调用成功后，接口响应带 `quota` 字段：登录用户为剩余额度，管理员为 `null`（无限），前端据此更新侧边栏显示。

### 管理员怎么发额度

1. 在 Altare 控制台的环境变量里设好 `ADMIN_USERNAME`（如 `magic`）和 `ADMIN_PASSWORD`（自己定的强密码），保存后应用重新部署即生效。
2. 打开站点，点左侧边栏底部“登录 / 注册”，用管理员用户名和密码登录。
3. 登录后侧边栏出现“管理后台”按钮，点开看到用户列表；在某用户那行输入要加的点数（如 `100`），点“加额度”即可（填负数是扣减）。同一行还能禁用/启用该账号。

## 环境变量

Key 全部从环境变量读，**绝不要把 Key 写进代码或提交到 GitHub**。Pollinations 免 Key，默认就是开启的，所以不配任何 Key 登录后也能聊天（只走 Pollinations）；配了其他 Key 会按兜底链优先用前面的：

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
| `ADMIN_USERNAME` | 否 | — | 管理员用户名（与 `ADMIN_PASSWORD` 都设了才启用管理员） | — |
| `ADMIN_PASSWORD` | 否 | — | 管理员密码（每次启动同步，改这里即可改密码） | — |
| `DATA_DIR` | 否 | `./data` | 用户数据目录，数据文件为 `$DATA_DIR/users.json` | — |
| `PORT` | 否 | `3000` | 监听端口（Altare 会自动注入 `$PORT`） | — |

## 本地运行

```bash
node server.js
# 打开 http://localhost:3000
```

不配置任何 Key 也可以启动，登录后聊天会走免 Key 的 Pollinations；如果把 `POLLINATIONS_ENABLED` 设为 `false` 且没配任何 Key，调用接口会返回中文提示“还没有配置任何模型 Key”。

## 部署到 Altare

1. 把本目录推到一个 GitHub 仓库（公开或私有均可，不要提交任何 Key）。
2. 打开 Altare 控制台 → Apps → New app → 选择 **GitHub repository** → Connect GitHub，安装 Altare GitHub App，选这个仓库。
3. 确认 Build and run：运行时 Node.js 24，启动命令 `node server.js`（或 `npm start`），应用监听 `$PORT`。
4. 选区域和大小，创建应用，首次部署自动开始。
5. 在应用的 **Deployments → Settings** 里添加环境变量（至少一个 Key，见上表），保存后应用会自动重新部署。
6. 打开应用给的 HTTPS 地址，确认首页能打开、聊天能正常回复。

## 安全与限制

- 有账号和额度系统：必须登录才能用，注册送 10 点免费额度，管理员可发额度/禁用账号（见上文“账号与额度”）。
- 密码用 `crypto.scrypt` 加盐哈希存储，绝不存明文；登录 token 为随机值，30 天过期。
- 同一 IP 每分钟最多 20 次 API 请求，超了返回 429。
- 请求体上限 100KB。
- 每个模型调用 20 秒超时，超时自动换下一个。
