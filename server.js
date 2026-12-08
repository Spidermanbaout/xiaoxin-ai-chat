// AI 聊天助手站后端 —— 只用 Node.js 标准库，无 npm 依赖
// 部署到 Altare（Node 24），监听 $PORT
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');
const BODY_LIMIT = 100 * 1024; // 请求体上限 100KB
const RATE_LIMIT = 20; // 同一 IP 每分钟最多 20 次 API 请求
const TIMEOUT_MS = 20000; // 每个模型 20 秒超时

// OpenRouter 免费模型轮换清单（2026-12-08 查 openrouter.ai/api/v1/models，
// pricing.prompt 为 "0" 的模型中挑的通用聊天模型；deepseek-chat-v3.1:free 已下架）
const OPENROUTER_FREE_MODELS = [
  'recursive/flint-v1.1:free',
  'nvidia/nemotron-3-ultra-550b-a55b:free',
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3.5-super-vl:free',
  'google/gemma-4-31b-it:free',
  'google/gemma-4-26b-a4b-it:free',
  'particle-ai/particle-1:free',
  '~recursive/flint-latest:free',
  'openrouter/free',
];

// ---------- 限流 ----------
const rateMap = new Map(); // ip -> { count, resetAt }
function rateLimited(ip) {
  const now = Date.now();
  const rec = rateMap.get(ip);
  if (!rec || now > rec.resetAt) {
    rateMap.set(ip, { count: 1, resetAt: now + 60000 });
    return false;
  }
  rec.count += 1;
  return rec.count > RATE_LIMIT;
}

// ---------- 带超时的 fetch ----------
async function fetchWithTimeout(url, options, ms = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// ---------- OpenAI 兼容接口调用（key 为空时不带 Authorization，用于 Pollinations） ----------
async function callOpenAICompatible({ baseUrl, key, model, messages, extraHeaders = {} }) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (key) headers.Authorization = `Bearer ${key}`;
  const res = await fetchWithTimeout(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, messages, temperature: 0.7 }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const content = data && data.choices && data.choices[0] && data.choices[0].message
    && data.choices[0].message.content;
  if (!content || typeof content !== 'string') throw new Error('模型返回为空');
  return content;
}

// ---------- Gemini generateContent（单独格式） ----------
async function callGemini({ key, model, messages }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const contents = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }));
  const body = { contents };
  if (system) body.system_instruction = { parts: [{ text: system }] };
  const res = await fetchWithTimeout(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
    }
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const parts = data && data.candidates && data.candidates[0]
    && data.candidates[0].content && data.candidates[0].content.parts;
  const text = Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : '';
  if (!text) throw new Error('模型返回为空');
  return text;
}

// ---------- Cohere v2 chat ----------
// 官方文档：POST https://api.cohere.com/v2/chat，Bearer 鉴权；
// 请求体 { model, messages: [{ role, content: [{ type: 'text', text }] }] }；
// 返回 message.content 数组，每项带 text 字段。
async function callCohere({ key, model, messages }) {
  const msgs = messages.map((m) => ({
    role: m.role,
    content: [{ type: 'text', text: m.content }],
  }));
  const res = await fetchWithTimeout('https://api.cohere.com/v2/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages: msgs, temperature: 0.7 }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const parts = data && data.message && data.message.content;
  const text = Array.isArray(parts) ? parts.map((p) => p.text || '').join('') : '';
  if (!text) throw new Error('模型返回为空');
  return text;
}

// ---------- 模型兜底链（按顺序，前一个失败就换下一个） ----------
// 每个 provider：{ id, name, models: [可切换的模型 id], call(messages, preferredModel) -> { content, model } }
function buildProviders() {
  const providers = [];

  if (process.env.OPENROUTER_KEY) {
    providers.push({
      id: 'openrouter',
      name: 'OpenRouter',
      models: [...new Set([
        ...(process.env.OPENROUTER_MODEL ? [process.env.OPENROUTER_MODEL] : []),
        ...OPENROUTER_FREE_MODELS,
      ])],
      call: async (messages, preferredModel) => {
        const order = [...new Set([
          ...(preferredModel ? [preferredModel] : []),
          ...(process.env.OPENROUTER_MODEL ? [process.env.OPENROUTER_MODEL] : []),
          ...OPENROUTER_FREE_MODELS,
        ])];
        const errors = [];
        for (const model of order) {
          try {
            const content = await callOpenAICompatible({
              baseUrl: 'https://openrouter.ai/api/v1',
              key: process.env.OPENROUTER_KEY,
              model,
              messages,
              extraHeaders: { 'HTTP-Referer': process.env.SITE_URL || '', 'X-Title': 'Altare AI Chat' },
            });
            return { content, model };
          } catch (e) {
            errors.push(`${model}: ${e.message}`);
          }
        }
        throw new Error(errors.join('; '));
      },
    });
  }

  if (process.env.GEMINI_KEY) {
    providers.push({
      id: 'gemini',
      name: 'Gemini',
      models: [process.env.GEMINI_MODEL || 'gemini-2.0-flash'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.GEMINI_MODEL || 'gemini-2.0-flash';
        const content = await callGemini({ key: process.env.GEMINI_KEY, model, messages });
        return { content, model };
      },
    });
  }

  if (process.env.FREEMODEL_KEY) {
    providers.push({
      id: 'freemodel',
      name: 'FreeModel',
      models: [process.env.FREEMODEL_MODEL || 'deepseek-v4.1-flash'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.FREEMODEL_MODEL || 'deepseek-v4.1-flash';
        const content = await callOpenAICompatible({
          baseUrl: 'https://freemodel.in/v1',
          key: process.env.FREEMODEL_KEY,
          model,
          messages,
        });
        return { content, model };
      },
    });
  }

  if (process.env.INFERALL_KEY) {
    providers.push({
      id: 'inferall',
      name: 'InferAll',
      models: [process.env.INFERALL_MODEL || 'gpt-oss-20b'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.INFERALL_MODEL || 'gpt-oss-20b';
        const content = await callOpenAICompatible({
          baseUrl: 'https://api.inferall.ai/v1',
          key: process.env.INFERALL_KEY,
          model,
          messages,
        });
        return { content, model };
      },
    });
  }

  if (process.env.MINDSHUB_KEY) {
    providers.push({
      id: 'mindshub',
      name: 'MindsHub',
      models: [process.env.MINDSHUB_MODEL || 'mindshub_air'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.MINDSHUB_MODEL || 'mindshub_air';
        const content = await callOpenAICompatible({
          baseUrl: process.env.MINDSHUB_BASE_URL || 'https://api.mindshub.ai/v1',
          key: process.env.MINDSHUB_KEY,
          model,
          messages,
        });
        return { content, model };
      },
    });
  }

  // Pollinations：免费、无需 Key（匿名档）。模型列表见 https://text.pollinations.ai/models，
  // 默认模型是 openai（openai-fast 的别名）。
  // 注意（2026-12-08 实测）：匿名档每天每 IP 限 100 条新回复（超了返回 402 FREE_LIMIT，
  // 每天 00:00 UTC 重置；已缓存过的相同提问不计入）；本机共享出口 IP 当天额度已用完，
  // 因此本地端到端测试暂时跑不通，部署到 Altare 后换出口 IP 可能恢复。
  // 系统提示词合并进第一条用户消息再发：目前只验证过纯 user 消息能通，合并写法更稳妥。
  if (process.env.POLLINATIONS_ENABLED !== 'false') {
    providers.push({
      id: 'pollinations',
      name: 'Pollinations',
      models: [process.env.POLLINATIONS_MODEL || 'openai'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.POLLINATIONS_MODEL || 'openai';
        const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
        const rest = messages.filter((m) => m.role !== 'system');
        const merged = rest.map((m, i) => (i === 0 && system
          ? { ...m, content: `【系统设定】${system}\n\n【用户】${m.content}` }
          : m));
        const content = await callOpenAICompatible({
          baseUrl: 'https://text.pollinations.ai/v1',
          key: null,
          model,
          messages: merged,
        });
        return { content, model };
      },
    });
  }

  // Cloudflare Workers AI：OpenAI 兼容端点（官方文档）：
  // POST https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1/chat/completions，
  // 模型用 @cf/... 格式，Bearer token 需 Account > Workers AI > Read 权限。
  if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_API_TOKEN) {
    providers.push({
      id: 'cloudflare',
      name: 'Cloudflare',
      models: [process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.CLOUDFLARE_MODEL || '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
        const content = await callOpenAICompatible({
          baseUrl: `https://api.cloudflare.com/client/v4/accounts/${process.env.CLOUDFLARE_ACCOUNT_ID}/ai/v1`,
          key: process.env.CLOUDFLARE_API_TOKEN,
          model,
          messages,
        });
        return { content, model };
      },
    });
  }

  // Cohere：v2 chat，试用 Key 免费（每月 1,000 次调用、无需绑卡），模型默认 command-r-plus-08-2024。
  if (process.env.COHERE_KEY) {
    providers.push({
      id: 'cohere',
      name: 'Cohere',
      models: [process.env.COHERE_MODEL || 'command-r-plus-08-2024'],
      call: async (messages, preferredModel) => {
        const model = preferredModel || process.env.COHERE_MODEL || 'command-r-plus-08-2024';
        const content = await callCohere({ key: process.env.COHERE_KEY, model, messages });
        return { content, model };
      },
    });
  }

  return providers;
}

// preferred 格式："providerId|modelId"，例如 "openrouter|recursive/flint-v1.1:free"
function parsePreferred(preferred) {
  if (typeof preferred !== 'string' || !preferred.includes('|')) return null;
  const idx = preferred.indexOf('|');
  const providerId = preferred.slice(0, idx);
  const model = preferred.slice(idx + 1);
  if (!providerId || !model) return null;
  return { providerId, model };
}

async function chat(messages, preferred) {
  const providers = buildProviders();
  if (providers.length === 0) {
    throw new Error('NO_KEY');
  }
  const pref = parsePreferred(preferred);
  let ordered = providers;
  if (pref) {
    const idx = providers.findIndex((p) => p.id === pref.providerId);
    if (idx > 0) {
      ordered = [providers[idx], ...providers.slice(0, idx), ...providers.slice(idx + 1)];
    }
  }
  const errors = [];
  for (const p of ordered) {
    try {
      const r = await p.call(messages, pref && pref.providerId === p.id ? pref.model : null);
      return { provider: p.name, model: r.model, content: r.content };
    } catch (e) {
      errors.push(`${p.name}: ${e.message}`);
    }
  }
  const err = new Error('ALL_FAILED');
  err.details = errors;
  throw err;
}

// ---------- 各功能系统提示词 ----------
const SYSTEM_PROMPTS = {
  chat: '你是一个友好、简洁的中文 AI 助手。用中文回答，回答直接干练，必要时给出步骤。',
  topics: '你是一位短视频选题策划，擅长 AI 资讯和科技话题。请根据用户给的方向，生成 8 条有吸引力的短视频选题，每条一句话标题，并用一句话说明它为什么值得拍。只输出选题清单，不要多余寒暄。',
  script: '你是一位短视频编导。请根据用户给的选题，输出一份视频脚本大纲：包含开场钩子（前 3 秒）、3-4 个段落要点、结尾引导。语言口语化，适合直接照着拍。',
  speech: '你是一位短视频口播稿写手。请根据用户给的主题，写一段 150-220 字的口播稿：口语化、有节奏感、第一句就要抓住人，结尾留一个互动问题。只输出口播稿正文，不要标题和解释。',
  search: '你是一个 AI 搜索助手。请根据用户的问题，给出准确、结构清晰的回答；如果涉及实时新闻、价格或最新动态，请在回答开头注明“以下内容基于模型已有知识，未联网实时搜索，请以官方页面为准”。',
  prompt: '你是一位提示词优化专家。请把用户给的原始提示词改写成更清晰、更具体、效果更好的版本，并简要说明改了哪几处、为什么这样改。先输出优化后的提示词，再输出修改说明。',
};

// ---------- 请求体读取（100KB 上限） ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (c) => {
      size += c.length;
      if (size > BODY_LIMIT) {
        tooBig = true;
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return reject(Object.assign(new Error('请求体超过 100KB'), { code: 'TOO_BIG' }));
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function friendlyError(err) {
  if (err.message === 'NO_KEY') {
    return '本站还没有配置任何模型 Key，请管理员在 Altare 控制台的环境变量里至少配置一个（OPENROUTER_KEY / GEMINI_KEY / FREEMODEL_KEY / INFERALL_KEY / MINDSHUB_KEY / CLOUDFLARE_API_TOKEN / COHERE_KEY），或开启免 Key 的 Pollinations（POLLINATIONS_ENABLED=true），配置后会自动生效。';
  }
  if (err.message === 'ALL_FAILED') {
    return '所有模型都暂时不可用，请稍后再试。';
  }
  return '服务暂时出问题了，请稍后再试。';
}

// ---------- API 处理 ----------
async function handleApi(req, res, pathname) {
  const ip = req.socket.remoteAddress || 'unknown';
  if (rateLimited(ip)) {
    return sendJson(res, 429, { ok: false, error: '请求太频繁了，请休息一分钟再试（每分钟最多 20 次）。' });
  }

  if (pathname === '/api/health') {
    const providers = buildProviders();
    const models = [];
    for (const p of providers) {
      for (const m of p.models) {
        models.push({ id: `${p.id}|${m}`, label: m, provider: p.name });
      }
    }
    return sendJson(res, 200, { ok: true, providers: providers.map((p) => p.name), models, rateLimitPerMinute: RATE_LIMIT });
  }

  if (req.method !== 'POST') {
    return sendJson(res, 405, { ok: false, error: '只支持 POST 请求。' });
  }

  let raw;
  try {
    raw = await readBody(req);
  } catch (e) {
    if (e.code === 'TOO_BIG') return sendJson(res, 413, { ok: false, error: '请求内容太大了（上限 100KB），请缩短后重试。' });
    return sendJson(res, 400, { ok: false, error: '请求读取失败，请重试。' });
  }

  let body = {};
  try {
    body = raw ? JSON.parse(raw) : {};
  } catch {
    return sendJson(res, 400, { ok: false, error: '请求格式不对，需要 JSON。' });
  }

  const textOf = (...keys) => {
    for (const k of keys) {
      if (typeof body[k] === 'string' && body[k].trim()) return body[k].trim();
    }
    return '';
  };
  const preferred = typeof body.preferred === 'string' ? body.preferred : '';

  try {
    if (pathname === '/api/chat') {
      const messages = Array.isArray(body.messages) ? body.messages : [];
      const clean = messages
        .filter((m) => m && typeof m.content === 'string' && m.content.trim())
        .slice(-20)
        .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
      if (clean.length === 0) return sendJson(res, 400, { ok: false, error: '消息内容不能为空。' });
      const hasSystem = messages.some((m) => m && m.role === 'system');
      const finalMessages = hasSystem ? clean : [{ role: 'system', content: SYSTEM_PROMPTS.chat }, ...clean];
      const r = await chat(finalMessages, preferred);
      return sendJson(res, 200, { ok: true, provider: r.provider, model: r.model, content: r.content });
    }

    const single = async (kind, keys) => {
      const input = textOf(...keys);
      if (!input) {
        sendJson(res, 400, { ok: false, error: '内容不能为空。' });
        return null;
      }
      return chat([{ role: 'system', content: SYSTEM_PROMPTS[kind] }, { role: 'user', content: input }], preferred);
    };

    if (pathname === '/api/topics') {
      const r = await single('topics', ['topic', 'keyword', 'prompt', 'text']);
      if (!r) return;
      return sendJson(res, 200, { ok: true, provider: r.provider, model: r.model, content: r.content });
    }
    if (pathname === '/api/script') {
      const r = await single('script', ['topic', 'title', 'prompt', 'text']);
      if (!r) return;
      return sendJson(res, 200, { ok: true, provider: r.provider, model: r.model, content: r.content });
    }
    if (pathname === '/api/speech') {
      const r = await single('speech', ['topic', 'title', 'prompt', 'text']);
      if (!r) return;
      return sendJson(res, 200, { ok: true, provider: r.provider, model: r.model, content: r.content });
    }
    if (pathname === '/api/search') {
      const r = await single('search', ['query', 'question', 'prompt', 'text']);
      if (!r) return;
      return sendJson(res, 200, { ok: true, provider: r.provider, model: r.model, content: r.content });
    }
    if (pathname === '/api/prompt') {
      const r = await single('prompt', ['prompt', 'text']);
      if (!r) return;
      return sendJson(res, 200, { ok: true, provider: r.provider, model: r.model, content: r.content });
    }

    return sendJson(res, 404, { ok: false, error: '接口不存在。' });
  } catch (err) {
    console.error(`[${new Date().toISOString()}] ${pathname} error:`, err.message, err.details || '');
    return sendJson(res, 500, { ok: false, error: friendlyError(err) });
  }
}

// ---------- 静态文件 ----------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(path.join(PUBLIC_DIR, filePath));
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('页面不存在');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
}

// ---------- 启动 ----------
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname);
  } else {
    serveStatic(req, res, pathname);
  }
});

server.listen(PORT, () => {
  console.log(`AI 聊天助手站已启动，端口 ${PORT}，已配置模型：${buildProviders().map((p) => p.name).join(', ') || '无（需配置 Key）'}`);
});
