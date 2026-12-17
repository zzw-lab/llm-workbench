/**
 * 上游平台适配层。
 *
 * 四类能力共用一套「接入项」（provider = baseUrl + model + 密钥 + kind），
 * 按 kind 分派到不同的 OpenAI 兼容端点：
 *
 *   text      → POST {baseUrl}/chat/completions        （messages 的 content 原样透传）
 *   vision    → POST {baseUrl}/chat/completions        （content 数组里的 image_url 不再被压平）
 *   audio     → POST {baseUrl}/audio/transcriptions    （multipart，返回转写文字与时長）
 *   embedding → POST {baseUrl}/embeddings              （返回向量与 token 用量）
 *
 * 这里不保存任何数据，只负责把平台的返回翻译成统一结构：
 *   { kind, text?, vectors?, usage, audioSeconds?, raw }
 */

export const KINDS = ['text', 'vision', 'audio', 'embedding'];

export const KIND_META = {
  text: {
    id: 'text',
    label: '文字',
    endpoint: '/chat/completions',
    description: 'OpenAI 兼容对话接口，用于聊天、摘要、改写、分类。',
    modelHint: '例如 deepseek-chat、qwen-plus、glm-4-flash、gpt-4o-mini'
  },
  vision: {
    id: 'vision',
    label: '视觉',
    endpoint: '/chat/completions（image_url）',
    description: '带图片的对话接口，用于看图说话、OCR、画面描述。',
    modelHint: '例如 gpt-4o、qwen-vl-max、glm-4v-plus'
  },
  audio: {
    id: 'audio',
    label: '语音',
    endpoint: '/audio/transcriptions',
    description: 'OpenAI 兼容语音转写接口，上传音频返回文字，并记录音频时长。',
    modelHint: '例如 whisper-1、gpt-4o-transcribe、paraformer-v2'
  },
  embedding: {
    id: 'embedding',
    label: '向量',
    endpoint: '/embeddings',
    description: 'OpenAI 兼容向量接口，用于检索、聚类、去重；只返回向量与 token 用量。',
    modelHint: '例如 text-embedding-3-small、text-embedding-v3、embedding-3'
  }
};

export function normalizeKind(value) {
  return KINDS.includes(value) ? value : 'text';
}

export function kindMeta(value) {
  return KIND_META[normalizeKind(value)];
}

export function templatesOf(kind) {
  const target = normalizeKind(kind);
  return TEMPLATES.filter((item) => item.kind === target);
}

const OPENAI = {
  id: 'openai',
  name: 'OpenAI',
  baseUrl: 'https://api.openai.com/v1'
};
const DASHSCOPE = {
  id: 'qwen',
  name: '通义千问（DashScope 兼容模式）',
  baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
};
const ZHIPU = {
  id: 'zhipu',
  name: '智谱 GLM',
  baseUrl: 'https://open.bigmodel.cn/api/paas/v4'
};
const DEEPSEEK = {
  id: 'deepseek',
  name: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com/v1'
};
const MOONSHOT = {
  id: 'moonshot',
  name: 'Kimi（Moonshot）',
  baseUrl: 'https://api.moonshot.cn/v1'
};

/**
 * 接入模板：同一厂牌在不同能力下是不同的接入项（端点、模型名都不同）。
 * id 在同类能力内唯一即可，UI 用 `${kind}:${id}` 做 key。
 */
export const TEMPLATES = [
  // ---- 文字 ----
  {
    id: 'deepseek',
    kind: 'text',
    name: 'DeepSeek',
    baseUrl: DEEPSEEK.baseUrl,
    model: 'deepseek-chat',
    note: '性价比高，适合日常对话与摘要。'
  },
  {
    id: 'qwen',
    kind: 'text',
    name: '通义千问',
    baseUrl: DASHSCOPE.baseUrl,
    model: 'qwen-plus',
    note: '阿里云 DashScope 的 OpenAI 兼容模式。'
  },
  {
    id: 'zhipu',
    kind: 'text',
    name: '智谱 GLM',
    baseUrl: ZHIPU.baseUrl,
    model: 'glm-4-flash',
    note: '免费额度较大，适合做默认模型。'
  },
  {
    id: 'moonshot',
    kind: 'text',
    name: 'Kimi',
    baseUrl: MOONSHOT.baseUrl,
    model: 'moonshot-v1-8k',
    note: '长文本场景友好。'
  },
  {
    id: 'openai',
    kind: 'text',
    name: 'OpenAI',
    baseUrl: OPENAI.baseUrl,
    model: 'gpt-4o-mini',
    note: '需要海外网络或可用中转地址。'
  },
  {
    id: 'custom',
    kind: 'text',
    name: '自定义（OpenAI 兼容）',
    baseUrl: '',
    model: '',
    note: '任何兼容 /chat/completions 的服务，例如本地 Ollama、vLLM、网关。'
  },

  // ---- 视觉 ----
  {
    id: 'openai-vision',
    kind: 'vision',
    name: 'OpenAI 视觉',
    baseUrl: OPENAI.baseUrl,
    model: 'gpt-4o',
    note: '支持 image_url，兼容性最好。'
  },
  {
    id: 'qwen-vl',
    kind: 'vision',
    name: '通义千问 VL',
    baseUrl: DASHSCOPE.baseUrl,
    model: 'qwen-vl-max',
    note: 'DashScope 兼容模式的图文理解。'
  },
  {
    id: 'zhipu-vision',
    kind: 'vision',
    name: '智谱 GLM-4V',
    baseUrl: ZHIPU.baseUrl,
    model: 'glm-4v-plus',
    note: '中文 OCR 与画面描述。'
  },
  {
    id: 'custom-vision',
    kind: 'vision',
    name: '自定义视觉模型',
    baseUrl: '',
    model: '',
    note: '兼容 /chat/completions 且 image_url 可用的服务。'
  },

  // ---- 语音 ----
  {
    id: 'openai-whisper',
    kind: 'audio',
    name: 'OpenAI Whisper',
    baseUrl: OPENAI.baseUrl,
    model: 'whisper-1',
    note: '老牌转写模型，多语言稳定。'
  },
  {
    id: 'openai-transcribe',
    kind: 'audio',
    name: 'OpenAI gpt-4o-transcribe',
    baseUrl: OPENAI.baseUrl,
    model: 'gpt-4o-transcribe',
    note: '更准、更快，按音频时长计费。'
  },
  {
    id: 'qwen-asr',
    kind: 'audio',
    name: '通义 Paraformer',
    baseUrl: DASHSCOPE.baseUrl,
    model: 'paraformer-v2',
    note: '需平台开放 /audio/transcriptions 兼容端点，以官方文档为准。'
  },
  {
    id: 'custom-audio',
    kind: 'audio',
    name: '自定义语音接口',
    baseUrl: '',
    model: '',
    note: '兼容 /audio/transcriptions（multipart：file + model）的服务，例如本地 faster-whisper。'
  },

  // ---- 向量 ----
  {
    id: 'openai-embedding',
    kind: 'embedding',
    name: 'OpenAI 向量',
    baseUrl: OPENAI.baseUrl,
    model: 'text-embedding-3-small',
    note: '1536 维，成本低。'
  },
  {
    id: 'qwen-embedding',
    kind: 'embedding',
    name: '通义向量',
    baseUrl: DASHSCOPE.baseUrl,
    model: 'text-embedding-v3',
    note: '中文检索效果好，支持多维度。'
  },
  {
    id: 'zhipu-embedding',
    kind: 'embedding',
    name: '智谱向量',
    baseUrl: ZHIPU.baseUrl,
    model: 'embedding-3',
    note: '2048 维，中文场景可用。'
  },
  {
    id: 'custom-embedding',
    kind: 'embedding',
    name: '自定义向量接口',
    baseUrl: '',
    model: '',
    note: '兼容 /embeddings（input + model）的服务，例如 bge-m3 自建。'
  }
];

export const TEST_MESSAGES = [{ role: 'user', content: '连通性测试：请只回复 OK。' }];
export const TEST_EMBED_INPUT = ['连通性测试', 'hello'];
export const TEST_IMAGE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/** 0.35 秒静音 WAV（16kHz / 16bit / 单声道），用于语音接口连通性测试。 */
export function buildTestWav() {
  const sampleRate = 16000;
  const samples = Math.floor(sampleRate * 0.35);
  const dataSize = samples * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}

export function normalizeBaseUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  return text.replace(/\/+$/, '');
}

/** 把一条 message 的 content（字符串或 part 数组）还原成纯文本，仅用于统计与展示。 */
export function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) => {
      if (typeof part === 'string') return part;
      if (part?.type === 'text') return part.text ?? '';
      if (part?.type === 'input_text') return part.text ?? '';
      if (part?.type === 'image_url') return '[图片]';
      if (part?.type === 'input_audio') return '[音频]';
      return '';
    })
    .filter(Boolean)
    .join('\n');
}

export function messageText(message) {
  return contentText(message?.content);
}

export function messagesToText(messages) {
  if (!Array.isArray(messages)) return '';
  return messages.map(messageText).filter(Boolean).join('\n');
}

export function estimateTokens(text) {
  const value = String(text ?? '');
  if (!value) return 0;
  const cjk = (value.match(/[\u4e00-\u9fff]/g) || []).length;
  return cjk + Math.ceil((value.length - cjk) / 4);
}

export function usageOf(payload, fallbackText = '') {
  const usage = payload?.usage;
  if (usage && Number.isFinite(Number(usage.total_tokens))) {
    return {
      promptTokens: Number(usage.prompt_tokens) || 0,
      completionTokens: Number(usage.completion_tokens) || 0,
      totalTokens: Number(usage.total_tokens) || 0,
      estimated: false
    };
  }
  const completion = estimateTokens(typeof fallbackText === 'string' ? fallbackText : '');
  return {
    promptTokens: 0,
    completionTokens: completion,
    totalTokens: completion,
    estimated: completion > 0
  };
}

export function replyTextOf(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return contentText(content);
  const legacy = payload?.choices?.[0]?.text;
  return typeof legacy === 'string' ? legacy : '';
}

export function errorTextOf(status, payload, rawText) {
  const message =
    payload?.error?.message ??
    payload?.message ??
    payload?.error ??
    (typeof rawText === 'string' ? rawText.slice(0, 400) : '');
  const text = typeof message === 'string' ? message : JSON.stringify(message ?? '');
  return `上游返回 ${status}${text ? `：${text.slice(0, 300)}` : ''}`;
}

function endpointOf(provider, path) {
  const base = normalizeBaseUrl(provider.baseUrl || provider.base_url);
  if (!base) throw new Error('接入地址不能为空');
  return `${base}${path}`;
}

async function readJsonSafe(response) {
  const rawText = await response.text();
  if (!rawText) return { payload: null, rawText: '' };
  try {
    return { payload: JSON.parse(rawText), rawText };
  } catch {
    return { payload: null, rawText };
  }
}

/**
 * 文字 / 视觉共用：/chat/completions。
 * 与旧版最大的区别是 messages 原样透传，content 数组不再被压成字符串，
 * 视觉类请求里的 image_url part 才能到达上游。
 */
export async function callChatCompletion({
  provider,
  messages,
  temperature,
  maxTokens,
  timeoutMs = 60000,
  fetchImpl = globalThis.fetch
}) {
  const url = endpointOf(provider, '/chat/completions');
  const body = {
    model: provider.model,
    messages: Array.isArray(messages) ? messages : [],
    stream: false
  };
  if (Number.isFinite(Number(temperature))) body.temperature = Number(temperature);
  if (Number.isFinite(Number(maxTokens))) body.max_tokens = Number(maxTokens);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const { payload, rawText } = await readJsonSafe(response);
    if (!response.ok) throw new Error(errorTextOf(response.status, payload, rawText));
    const text = replyTextOf(payload);
    return {
      kind: 'text',
      text,
      usage: usageOf(payload, text),
      raw: payload
    };
  } finally {
    clearTimeout(timer);
  }
}

function fileNameOf(url, mimeType) {
  const ext = (mimeType || '').split('/')[1] || 'bin';
  try {
    const path = new URL(url).pathname;
    const name = path.split('/').filter(Boolean).pop();
    if (name) return name;
  } catch {
    /* ignore */
  }
  return `audio.${ext}`;
}

async function fetchAudio(url, timeoutMs, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { signal: controller.signal });
    if (!response.ok) throw new Error(`音频下载失败：上游返回 ${response.status}`);
    const mimeType = (response.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
    const bytes = Buffer.from(await response.arrayBuffer());
    return { bytes, mimeType, filename: fileNameOf(url, mimeType) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 语音转写：/audio/transcriptions（multipart）。
 * audio 支持两种来源：{ bytes, mimeType, filename } 或 { url }（由服务端拉取）。
 */
export async function callTranscription({
  provider,
  audio,
  language,
  prompt,
  timeoutMs = 120000,
  fetchImpl = globalThis.fetch
}) {
  const url = endpointOf(provider, '/audio/transcriptions');
  let source = audio;
  if (!source?.bytes && source?.url) {
    source = await fetchAudio(source.url, timeoutMs, fetchImpl);
  }
  if (!source?.bytes?.length) throw new Error('没有可转写的音频内容');
  const bytes = Buffer.from(source.bytes);
  const mimeType = source.mimeType || 'audio/mpeg';
  const filename = source.filename || fileNameOf('', mimeType);

  const attempt = async (responseFormat) => {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: mimeType }), filename);
    form.append('model', provider.model);
    form.append('response_format', responseFormat);
    if (language) form.append('language', language);
    if (prompt) form.append('prompt', String(prompt).slice(0, 1000));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${provider.apiKey}` },
        body: form,
        signal: controller.signal
      });
      const { payload, rawText } = await readJsonSafe(response);
      return { response, payload, rawText };
    } finally {
      clearTimeout(timer);
    }
  };

  let { response, payload, rawText } = await attempt('verbose_json');
  if (!response.ok) {
    const detail = errorTextOf(response.status, payload, rawText);
    if (/response_format|verbose_json/i.test(detail)) {
      ({ response, payload, rawText } = await attempt('json'));
    }
    if (!response.ok) throw new Error(errorTextOf(response.status, payload, rawText));
  }
  const text = typeof payload?.text === 'string' ? payload.text : '';
  const duration = Number(payload?.duration);
  return {
    kind: 'audio',
    text,
    audioSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
    language: payload?.language ?? null,
    usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, estimated: false },
    raw: payload
  };
}

/** 向量：/embeddings。input 可以是字符串或字符串数组。 */
export async function callEmbedding({
  provider,
  input,
  timeoutMs = 60000,
  fetchImpl = globalThis.fetch
}) {
  const url = endpointOf(provider, '/embeddings');
  const body = { model: provider.model, input };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const { payload, rawText } = await readJsonSafe(response);
    if (!response.ok) throw new Error(errorTextOf(response.status, payload, rawText));
    const vectors = (payload?.data || []).map((item) => item?.embedding).filter(Array.isArray);
    if (!vectors.length) throw new Error('上游没有返回向量数据');
    return {
      kind: 'embedding',
      vectors,
      dimensions: vectors[0].length,
      usage: usageOf(payload, Array.isArray(input) ? input.join('\n') : String(input ?? '')),
      raw: payload
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 统一入口：按 kind 分派。 */
export async function callProvider({ kind, provider, request = {}, timeoutMs, fetchImpl }) {
  switch (normalizeKind(kind)) {
    case 'vision':
      return { ...(await callChatCompletion({ provider, ...request, timeoutMs, fetchImpl })), kind: 'vision' };
    case 'audio':
      return callTranscription({ provider, ...request, timeoutMs, fetchImpl });
    case 'embedding':
      return callEmbedding({ provider, ...request, timeoutMs, fetchImpl });
    case 'text':
    default:
      return callChatCompletion({ provider, ...request, timeoutMs, fetchImpl });
  }
}

/** 连通性测试：每类能力发一个最小请求，验证地址、密钥、模型名是否真的可用。 */
export async function testProvider({ kind, provider, timeoutMs, fetchImpl }) {
  const normalized = normalizeKind(kind);
  try {
    if (normalized === 'audio') {
      const wav = buildTestWav();
      const result = await callTranscription({
        provider,
        audio: { bytes: wav, mimeType: 'audio/wav', filename: 'probe.wav' },
        timeoutMs: timeoutMs ?? 90000,
        fetchImpl
      });
      return { ok: true, kind: normalized, text: result.text, audioSeconds: result.audioSeconds };
    }
    if (normalized === 'embedding') {
      const result = await callEmbedding({
        provider,
        input: TEST_EMBED_INPUT,
        timeoutMs: timeoutMs ?? 45000,
        fetchImpl
      });
      return { ok: true, kind: normalized, dimensions: result.dimensions };
    }
    if (normalized === 'vision') {
      const result = await callChatCompletion({
        provider,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '连通性测试：这张图是什么颜色？只回复一个词。' },
              { type: 'image_url', image_url: { url: TEST_IMAGE_DATA_URL } }
            ]
          }
        ],
        maxTokens: 32,
        timeoutMs: timeoutMs ?? 45000,
        fetchImpl
      });
      return { ok: true, kind: normalized, text: result.text };
    }
    const result = await callChatCompletion({
      provider,
      messages: TEST_MESSAGES,
      maxTokens: 32,
      timeoutMs: timeoutMs ?? 45000,
      fetchImpl
    });
    return { ok: true, kind: 'text', text: result.text, usage: result.usage };
  } catch (error) {
    const message = error?.message || String(error);
    return {
      ok: false,
      kind: normalized,
      error: /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|aborted|timeout/i.test(message)
        ? '无法连接平台接口（检查接入地址、网络或代理）'
        : message
    };
  }
}
