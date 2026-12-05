'use strict';
/*
 * 文桥 Literary Bridge · v0.5.3 核心模块（知乎直答适配 · 完整性强化版）
 * v0.5.3 变更：
 *  1) 提示词嵌入一份"所有字段填满"的完整示例（few-shot），引导模型模仿完整度；
 *  2) "每个字段必填"写入 system 与 user 双重约束；去掉鼓励偷懒的措辞；
 *  3) 其余逻辑与 v0.5.2 完全一致（宽松解析 + 诊断日志保留）。
 */

/* ---------- 配置 ---------- */

function intEnv(env, name, def, min) {
  const n = Number(env[name]);
  if (!isFinite(n) || n < min) return def;
  return Math.floor(n);
}

function loadConfig(env) {
  const cfg = {
    port: intEnv(env, 'PORT', 3000, 1),
    host: env.HOST || '127.0.0.1',
    apiBase: (env.LLM_API_BASE || '').trim(),
    apiKey: (env.LLM_API_KEY || '').trim(),
    model: (env.LLM_MODEL || '').trim(),
    zhihuSecret: (env.ZHIHU_ACCESS_SECRET || '').trim(),
    zhihuModel: (env.ZHIHU_MODEL || 'zhida-fast-1p5').trim(),
    rateWindowMs: intEnv(env, 'RATE_WINDOW_MS', 60000, 5000),
    rateMax: intEnv(env, 'RATE_MAX', 10, 1),
    maxConcurrent: intEnv(env, 'MAX_CONCURRENT', 2, 1),
    bodyLimit: 200000,
    requestTimeoutMs: intEnv(env, 'LLM_TIMEOUT_MS', 50000, 5000)
  };

  let provider = (env.LLM_PROVIDER || '').trim().toLowerCase();
  if (!provider) {
    if (cfg.zhihuSecret) provider = 'zhihu-zhida';
    else provider = 'openai-compatible';
  }
  cfg.provider = provider;

  if (provider === 'zhihu-zhida') {
    cfg.live = Boolean(cfg.zhihuSecret);
    if (!cfg.model) cfg.model = cfg.zhihuModel;
  } else {
    cfg.live = Boolean(cfg.apiBase && cfg.apiKey && cfg.model);
  }
  return cfg;
}

/* ---------- 语言检测 ---------- */

const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff]/g;
const LAT_RE = /[A-Za-z]/g;

function analyzeScript(text) {
  return {
    cjk: (text.match(CJK_RE) || []).length,
    lat: (text.match(LAT_RE) || []).length
  };
}

function detectLang(text) {
  const sc = analyzeScript(text);
  if (sc.cjk === 0 && sc.lat === 0) return { lang: null, confident: false };
  if (sc.cjk === 0) return { lang: 'en', confident: true };
  if (sc.lat === 0) return { lang: 'zh', confident: true };
  if (sc.cjk >= sc.lat * 2) return { lang: 'zh', confident: true };
  if (sc.lat >= sc.cjk * 2) return { lang: 'en', confident: true };
  return { lang: sc.cjk >= sc.lat ? 'zh' : 'en', confident: false };
}

function normLang(v, fallback) {
  v = String(v == null ? '' : v).trim().toLowerCase();
  if (v === 'zh' || v === 'zh-cn' || v === 'chinese' || v === '中文') return 'zh';
  if (v === 'en' || v === 'en-us' || v === 'english' || v === '英语' || v === '英文') return 'en';
  return fallback;
}

function translationLooksOff(translation, target) {
  const t = translation || '';
  if (!t) return false;
  const cjk = (t.match(CJK_RE) || []).length;
  const lat = (t.match(LAT_RE) || []).length;
  if (target === 'en') return cjk > t.length * 0.25 && cjk > 4;
  if (target === 'zh') return lat > cjk * 2 && lat > 8;
  return false;
}

/* ---------- 提示词（v0.5.3：完整示例驱动） ---------- */

const SYSTEM_PROMPT = [
  'You output ONE complete JSON object and NOTHING else. No markdown, no prose, no trailing commas. Your reply MUST start with { and end with }.',
  'Task: cross-cultural analysis of a text for translation into a target language ("zh" or "en").',
  'EVERY key listed below is REQUIRED in your answer. Never omit a key, never return an empty string for a content key. The only key allowed to be null is reply_suggestion (null unless the text is an email/chat message).',
  'Keep values concise: note ≤ 15 words; explanation / why_hard / cultural_background / loss / how_to_explain / reader views / quiz explanation ≤ 40 words; at most 4 components, 2 cultural_elements, 2 untranslatables — but ALWAYS include them.',
  'All values are written in the target language. "quote" keeps the original script. Never invent facts, allusions or sources; if unsure set evidence to "依据不足". evidence is exactly one of "可靠" / "部分可靠" / "依据不足".',
  'Here is a COMPLETE example of the required output shape and completeness (for input "It is raining cats and dogs", target "zh"):',
  '{"detected_language":"en","target_language":"zh","translation":"天上下猫下狗了（意为：倾盆大雨）","components":[{"name":"核心信息","survival":95,"note":"雨非常大的意思完整保留"},{"name":"诙谐意象","survival":30,"note":"猫狗的滑稽画面在中文里消失"}],"cultural_elements":[{"name":"英语天气夸张修辞","explanation":"英语常用夸张的天气意象表达情绪与强度","importance":"medium"}],"untranslatables":[{"quote":"raining cats and dogs","literal":"天上下猫下狗","why_hard":"意象荒诞但已约定俗成","cultural_background":"源自早期现代英语的夸张修辞传统","loss":"直译成动物雨会显得怪异可笑","how_to_explain":"告诉对方这对应中文的倾盆大雨","evidence":"部分可靠"}],"source_reader_view":"英语读者听到的是一个幽默夸张的下雨说法","reader_view":"中文读者看到成语式表达，但猫狗意象带来的幽默感不同","reply_suggestion":null,"quiz":{"question":"raining cats and dogs 的实际含义是？","options":["下倾盆大雨","宠物在雨中玩耍","天气转晴"],"correct_index":0,"explanation":"这是英语形容雨下得非常大的习语"}}',
  'Now produce the SAME completeness for the user text. RESPOND WITH ONLY THE JSON OBJECT.'
].join('\n');

function userPrompt(text, target) {
  return 'Target language: ' + target + '. Analyze the text below.\n' +
    'Remember: EVERY key is required, values in ' + target + ', reply starts with { and ends with }.\n' +
    'Text:\n"""\n' + text + '\n"""';
}

/* ---------- 输出校验 ---------- */

function errCode(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}

function tryParseLoose(t) {
  try { return JSON.parse(t); } catch (e) {}
  let s2 = t.replace(/,\s*([}\]])/g, '$1');
  try { return JSON.parse(s2); } catch (e) {}
  let out = '';
  let inStr = false;
  for (let i = 0; i < s2.length; i++) {
    const ch = s2[i];
    if (inStr) {
      if (ch === '\\') { out += ch + (s2[i + 1] || ''); i++; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      if (ch === '\n') { out += '\\n'; continue; }
      if (ch === '\r') { out += '\\r'; continue; }
      if (ch === '\t') { out += '\\t'; continue; }
      out += ch; continue;
    }
    if (ch === '"') { inStr = true; }
    out += ch;
  }
  try { return JSON.parse(out); } catch (e) {}
  return null;
}

function extractJSON(raw) {
  let t = String(raw).trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a !== -1 && b > a) t = t.slice(a, b + 1);

  const parsed = tryParseLoose(t);
  if (parsed !== null) return parsed;

  const snippet = t.slice(0, 300).replace(/\s+/g, ' ');
  throw errCode('AI_BAD_JSON', '解析失败·原文前300字符: ' + snippet);
}

function s(v) { return typeof v === 'string' ? v.trim() : ''; }

function clamp(n, lo, hi) {
  n = Math.round(Number(n));
  if (!isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

const IMP_MAP = { 'high': 'high', 'medium': 'medium', 'low': 'low', '高': 'high', '中': 'medium', '低': 'low' };

function normalizeAnalysis(a, detected, target) {
  if (!a || typeof a !== 'object') throw errCode('AI_BAD_JSON', '模型输出不是 JSON 对象');
  let translation = s(a.translation);
  if (!translation) {
    const zhMap = { '译文': 'translation', '翻译': 'translation' };
    for (const k in zhMap) {
      if (a[k] !== undefined) { translation = s(a[k]); break; }
    }
  }
  if (!translation) throw errCode('AI_BAD_JSON', '模型未返回译文·顶层字段: ' + Object.keys(a).join(',').slice(0, 200));

  const components = (Array.isArray(a.components) ? a.components : []).map(function (c) {
    return { name: s(c && c.name) || '—', survival: clamp(c && c.survival, 0, 100), note: s(c && c.note) };
  }).slice(0, 6);

  const cultural_elements = (Array.isArray(a.cultural_elements) ? a.cultural_elements : []).map(function (c) {
    if (!s(c && c.name) || !s(c && c.explanation)) return null;
    return { name: s(c.name), explanation: s(c.explanation), importance: IMP_MAP[s(c.importance).toLowerCase()] || 'medium' };
  }).filter(Boolean).slice(0, 3);

  const untranslatables = (Array.isArray(a.untranslatables) ? a.untranslatables : []).map(function (u) {
    return {
      quote: s(u && u.quote), literal: s(u && u.literal), why_hard: s(u && u.why_hard),
      cultural_background: s(u && u.cultural_background), loss: s(u && u.loss),
      how_to_explain: s(u && u.how_to_explain),
      evidence: (s(u && u.evidence) === '可靠' || s(u && u.evidence) === '部分可靠') ? s(u && u.evidence) : '依据不足'
    };
  }).filter(function (u) { return u.quote; }).slice(0, 6);

  let quiz = null;
  if (a.quiz && typeof a.quiz === 'object' && s(a.quiz.question)) {
    const opts = (Array.isArray(a.quiz.options) ? a.quiz.options : []).map(s).filter(Boolean).slice(0, 3);
    if (opts.length >= 2) {
      quiz = {
        question: s(a.quiz.question),
        options: opts,
        correct_index: clamp(a.quiz.correct_index, 0, opts.length - 1),
        explanation: s(a.quiz.explanation)
      };
    }
  }

  return {
    detected_language: normLang(a.detected_language, detected || 'zh'),
    target_language: target,
    translation: translation,
    translation_language_warning: translationLooksOff(translation, target),
    source_attribution: s(a.source_attribution) || null,
    components: components,
    cultural_elements: cultural_elements,
    untranslatables: untranslatables,
    source_reader_view: s(a.source_reader_view) || null,
    reader_view: s(a.reader_view) || null,
    reply_suggestion: s(a.reply_suggestion) || null,
    quiz: quiz
  };
}

/* ---------- Provider 抽象 ---------- */

function extractContent(data) {
  if (!data || typeof data !== 'object') return '';
  if (Array.isArray(data.choices) && data.choices[0]) {
    const c = data.choices[0];
    if (c && c.message && typeof c.message.content === 'string') return c.message.content;
    if (c && typeof c.text === 'string') return c.text;
  }
  if (typeof data.content === 'string') return data.content;
  if (data.data && typeof data.data.content === 'string') return data.data.content;
  if (data.output && typeof data.output.content === 'string') return data.output.content;
  if (typeof data.output_text === 'string') return data.output_text;
  return '';
}

async function callZhihuZhida(cfg, text, target, detectedFallback) {
  const url = 'https://developer.zhihu.com/v1/chat/completions';
  const payload = {
    model: cfg.model || cfg.zhihuModel || 'zhida-fast-1p5',
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt(text, target) }
    ],
    stream: false
  };
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + cfg.zhihuSecret,
        'X-Request-Timestamp': String(Math.floor(Date.now() / 1000))
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(cfg.requestTimeoutMs)
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw errCode('AI_TIMEOUT', 'AI 请求超时');
    throw errCode('AI_FAILED', 'AI 接口连接失败: ' + (e && e.message ? e.message : 'unknown'));
  }
  if (!res.ok) {
    const t = await res.text().catch(function () { return ''; });
    throw errCode('AI_FAILED', '知乎直答返回 ' + res.status + (t ? '：' + t.slice(0, 300) : ''));
  }
  const data = await res.json();
  const content = extractContent(data);
  if (!content) {
    const keys = data && typeof data === 'object' ? Object.keys(data).join(',') : typeof data;
    throw errCode('AI_BAD_JSON', '响应结构未识别·顶层字段[' + keys + ']·片段: ' + JSON.stringify(data).slice(0, 300));
  }
  return normalizeAnalysis(extractJSON(content), detectedFallback, target);
}

async function callOpenAICompatible(cfg, text, target, detectedFallback) {
  const url = cfg.apiBase.replace(/\/+$/, '') + '/chat/completions';
  const payload = {
    model: cfg.model,
    temperature: 0.3,
    max_tokens: 3000,
    messages: [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt(text, target) }
    ]
  };
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + cfg.apiKey },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(cfg.requestTimeoutMs)
    });
  } catch (e) {
    if (e && e.name === 'AbortError') throw errCode('AI_TIMEOUT', 'AI 请求超时');
    throw errCode('AI_FAILED', 'AI 接口连接失败: ' + (e && e.message ? e.message : 'unknown'));
  }
  if (!res.ok) {
    const t = await res.text().catch(function () { return ''; });
    throw errCode('AI_FAILED', '上游接口返回 ' + res.status + (t ? '：' + t.slice(0, 300) : ''));
  }
  const data = await res.json();
  const content = extractContent(data);
  if (!content) throw errCode('AI_BAD_JSON', '模型返回为空');
  return normalizeAnalysis(extractJSON(content), detectedFallback, target);
}

const PROVIDERS = {
  'openai-compatible': callOpenAICompatible,
  'zhihu-zhida': callZhihuZhida
};

function createProvider(cfg) {
  const fn = PROVIDERS[cfg.provider];
  if (!fn) throw new Error('未知的 LLM_PROVIDER：' + cfg.provider + '（可用：' + Object.keys(PROVIDERS).join(', ') + '）');
  return { name: cfg.provider, analyze: function (text, target, fallback) { return fn(cfg, text, target, fallback); } };
}

/* ---------- 请求保护 ---------- */

function createRateLimiter(cfg) {
  const hits = new Map();
  const timer = setInterval(function () {
    const now = Date.now();
    hits.forEach(function (arr, ip) {
      const alive = arr.filter(function (ts) { return now - ts < cfg.rateWindowMs; });
      if (alive.length === 0) hits.delete(ip); else hits.set(ip, alive);
    });
  }, 300000);
  if (timer.unref) timer.unref();
  return {
    check: function (ip) {
      const now = Date.now();
      let arr = hits.get(ip) || [];
      arr = arr.filter(function (ts) { return now - ts < cfg.rateWindowMs; });
      if (arr.length >= cfg.rateMax) {
        hits.set(ip, arr);
        return { ok: false, retryAfter: Math.max(1, Math.ceil((cfg.rateWindowMs - (now - arr[0])) / 1000)) };
      }
      arr.push(now);
      hits.set(ip, arr);
      return { ok: true, retryAfter: 0 };
    }
  };
}

/* ---------- 统一分析流程 ---------- */

async function handleAnalyze(cfg, runtime, ip, body) {
  const rl = runtime.limiter.check(ip || 'unknown');
  if (!rl.ok) {
    return { status: 429, retryAfter: rl.retryAfter, payload: { mode: 'error', code: 'RATE_LIMITED' } };
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  const targetSel = (body.target === 'zh' || body.target === 'en') ? body.target : 'auto';

  if (!text) return { status: 400, payload: { mode: 'error', code: 'EMPTY_INPUT' } };
  if (text.length > 2000) return { status: 400, payload: { mode: 'error', code: 'TOO_LONG' } };

  const sc = analyzeScript(text);
  const det = detectLang(text);
  const lean = sc.cjk >= sc.lat ? 'zh' : 'en';
  const src = det.lang || lean;
  const target = targetSel === 'auto' ? (src === 'zh' ? 'en' : 'zh') : targetSel;
  if (targetSel !== 'auto' && det.confident && targetSel === det.lang) {
    return { status: 400, payload: { mode: 'error', code: 'SAME_LANGUAGE' } };
  }

  if (!cfg.live) {
    return { status: 200, payload: { mode: 'demo', demoOnly: true, code: 'DEMO_ONLY' } };
  }

  if (runtime.inflight >= cfg.maxConcurrent) {
    return { status: 503, retryAfter: 5, payload: { mode: 'error', code: 'BUSY' } };
  }

  runtime.inflight++;
  try {
    const analysis = await runtime.provider.analyze(text, target, src);
    return { status: 200, payload: { mode: 'live', analysis: analysis } };
  } catch (err) {
    const code = err && err.code ? err.code : 'AI_FAILED';
    console.error('[analyze] ' + code + ': ' + (err && err.message ? err.message : 'unknown'));
    return { status: 502, payload: { mode: 'error', code: code } };
  } finally {
    runtime.inflight--;
  }
}

module.exports = {
  loadConfig: loadConfig,
  analyzeScript: analyzeScript,
  detectLang: detectLang,
  normLang: normLang,
  translationLooksOff: translationLooksOff,
  SYSTEM_PROMPT: SYSTEM_PROMPT,
  normalizeAnalysis: normalizeAnalysis,
  extractJSON: extractJSON,
  extractContent: extractContent,
  PROVIDERS: PROVIDERS,
  createProvider: createProvider,
  createRateLimiter: createRateLimiter,
  handleAnalyze: handleAnalyze
};
