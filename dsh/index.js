/**
 * LLM工作台 · 服务端入口
 *
 * 职责：
 *   1. 管理接口：/api/llm-workbench/*（模型接入、API Key、调用记录、统计），
 *      由 Host 的 connection.fetch 精确路由提供，只对已登录的 DSH 界面上线。
 *   2. 对外 MCP：/mcp/llm-workbench（HTTP JSON-RPC），由 Host WebServer 以匿名入口挂载，
 *      必须携带 Authorization: Bearer <API Key>，并校验生效时间、失效时间与启停状态。
 *   3. 对外开放接口：/open/llm-workbench/*，供基座工作台登记并转发调用，
 *      同样使用 Authorization: Bearer <API Key> 鉴权。
 *   4. 数据存储：保存在本机 dshHomePath('llm-workbench') 目录下的 llm-workbench.sqlite（SQLite），
 *      首次启动会自动迁移旧版 state.json。
 *   5. SKILLS 教程：GET /open/llm-workbench/skills（匿名可读），内容存数据库、可在界面编辑。
 */
import Schema from '@deepseek-ai/schemastery';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Store, WORKBENCH_ID, STORAGE, CALL_PAGE_SIZE_DEFAULT, keyStatusOf, keyView, providerView } from './store.js';
import { SKILLS_PATH, skillsPayload, skillVersionOf, devPrompt } from './skills.js';
import {
  KINDS,
  KIND_META,
  TEMPLATES,
  TEST_EMBED_INPUT,
  TEST_MESSAGES,
  callProvider,
  contentText,
  normalizeBaseUrl,
  normalizeKind,
  testProvider
} from './providers.js';

export const name = WORKBENCH_ID;

/** connection 提供 fetch 路由注册能力；webServer 由 apply 内按需注入（缺失时不影响管理界面）。 */
export const inject = ['connection'];

export const Config = Schema.object({
  root: Schema.string().required()
});

const API = `/api/${WORKBENCH_ID}`;
const MCP_PATH = '/mcp/llm-workbench';
const OPEN_PREFIX = '/open/llm-workbench';
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_OPEN_BODY_BYTES = 32 * 1024 * 1024;
const JSONRPC_VERSION = '2.0';
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];

const OPEN_ENDPOINTS = [
  {
    slug: 'list-models',
    method: 'GET',
    title: '查看可用模型',
    description: '列出已接入的模型（只返回平台、模型名与接入地址，不返回平台密钥）。'
  },
  {
    slug: 'chat',
    method: 'POST',
    title: '调用大模型',
    description: '文字 / 视觉模型对话，返回回复文本与 token 用量。'
  },
  {
    slug: 'vision',
    method: 'POST',
    title: '看图说话',
    description: '把图片 URL 或 base64 交给视觉模型，返回描述 / OCR / 回答。'
  },
  {
    slug: 'transcribe',
    method: 'POST',
    title: '语音转文字',
    description: '把音频 URL 或 base64 交给语音模型转写。'
  },
  {
    slug: 'embed',
    method: 'POST',
    title: '文本向量',
    description: '把一段或多段文本转成向量，返回维度、条数、预览与 token 用量。'
  }
];

const originFromUrl = (value) => {
  try {
    const url = new URL(String(value || ''));
    return url.origin && url.origin !== 'null' ? url.origin : '';
  } catch {
    return '';
  }
};

/** 把 messages 渲染成可读的问答文本（保存到调用记录）。 */
const formatMessagesAsText = (messages) =>
  (Array.isArray(messages) ? messages : [])
    .map((message) => {
      const role =
        message?.role === 'assistant'
          ? '助手'
          : message?.role === 'system'
            ? '系统'
            : message?.role === 'tool'
              ? '工具'
              : '用户';
      const text = contentText(message?.content);
      return text ? `${role}：${text}` : '';
    })
    .filter(Boolean)
    .join('\n');

/** 视觉调用的提问文本：base64 图片只记占位符，URL 图片保留地址。 */
const imagePromptText = (prompt, imageUrl) => {
  const external = typeof imageUrl === 'string' && imageUrl && !/^data:/i.test(imageUrl) ? imageUrl : '';
  return `${prompt}\n[图片]${external ? ` ${external}` : ''}`;
};

/** 语音转写的提问文本：记录附加提示词与音频来源（base64 只记占位符）。 */
const audioPromptText = (prompt, audioUrl) => {
  const parts = [];
  if (typeof prompt === 'string' && prompt.trim()) parts.push(prompt.trim());
  parts.push(audioUrl ? `[音频] ${audioUrl}` : '[音频]');
  return parts.join('\n');
};

/** 模型连通性测试使用的固定提问文本。 */
const testPromptOf = (kind) => {
  switch (normalizeKind(kind)) {
    case 'embedding':
      return TEST_EMBED_INPUT.join('\n');
    case 'audio':
      return '连通性测试：转写 0.35 秒测试音频';
    case 'vision':
      return '连通性测试：这张图是什么颜色？只回复一个词。\n[图片]';
    default:
      return formatMessagesAsText(TEST_MESSAGES);
  }
};

const TOOLS = [
  {
    name: 'llm_list_models',
    title: '查看可用模型',
    description: '列出当前工作台已接入的模型（只返回平台、模型名与接入地址，不返回平台密钥）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'llm_chat',
    title: '调用大模型',
    description: '向已接入的文字 / 视觉模型发送一段或多轮对话，返回模型回复与本次 token 用量。',
    inputSchema: {
      type: 'object',
      properties: {
        model: { type: 'string', description: '指定模型名（可选，默认使用接入时的模型）' },
        provider: { type: 'string', description: '指定接入项名称或 id（可选，多平台时用于选择）' },
        messages: {
          type: 'array',
          description: 'OpenAI 格式消息数组，元素形如 { role: "user", content: "你好" }',
          items: {
            type: 'object',
            properties: {
              role: { type: 'string', enum: ['system', 'user', 'assistant'] },
              content: { type: 'string' }
            },
            required: ['role', 'content'],
            additionalProperties: false
          }
        },
        prompt: { type: 'string', description: '单轮提问的简写，等价于 messages 里一条 user 消息' },
        temperature: { type: 'number', description: '采样温度，0-2' },
        max_tokens: { type: 'number', description: '回复 token 上限' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'llm_vision',
    title: '看图说话',
    description: '把图片（URL 或 base64）交给已接入的视觉模型，返回描述 / OCR / 回答；未接入视觉模型时调用失败。',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: '指定视觉接入项名称或 id（可选）' },
        image_url: { type: 'string', description: '图片 URL（http/https/data URL），与 image_base64 二选一' },
        image_base64: { type: 'string', description: '图片 base64 内容（不含 data: 前缀）' },
        mime_type: { type: 'string', description: 'base64 图片的 MIME，默认 image/png' },
        prompt: { type: 'string', description: '对图片的提问，默认「请描述这张图片」' },
        max_tokens: { type: 'number', description: '回复 token 上限' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'llm_transcribe',
    title: '语音转文字',
    description: '把音频（URL 或 base64）交给已接入的语音模型转写，返回文字、音频时长与所用模型。',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: '指定语音接入项名称或 id（可选）' },
        audio_url: { type: 'string', description: '音频 URL，与 audio_base64 二选一' },
        audio_base64: { type: 'string', description: '音频 base64 内容' },
        filename: { type: 'string', description: '文件名（用于推断格式），例如 meeting.mp3' },
        language: { type: 'string', description: '语言代码，例如 zh、en（可选）' },
        prompt: { type: 'string', description: '术语提示，例如人名、专有名词（可选）' }
      },
      additionalProperties: false
    }
  },
  {
    name: 'llm_embed',
    title: '文本向量',
    description: '调用已接入的向量模型，把一段或多段文本转成向量，返回维度、条数与 token 用量（不返回完整向量）。',
    inputSchema: {
      type: 'object',
      properties: {
        provider: { type: 'string', description: '指定向量接入项名称或 id（可选）' },
        input: {
          anyOf: [
            { type: 'string' },
            { type: 'array', items: { type: 'string' }, maxItems: 64 }
          ],
          description: '要转向量的一段文本，或最多 64 段文本的数组'
        }
      },
      required: ['input'],
      additionalProperties: false
    }
  }
];

class HttpError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function json(value, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...extraHeaders
    }
  });
}

function fail(status, code, message) {
  return json({ ok: false, error: { code, message } }, status);
}

async function readJsonBody(request, maxBytes = MAX_BODY_BYTES) {
  const text = await request.text();
  if (!text) return {};
  if (text.length > maxBytes) throw new HttpError(413, 'payload_too_large', '请求内容过大');
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'invalid_json', '请求内容不是合法 JSON');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(400, 'invalid_body', '请求内容需要是 JSON 对象');
  }
  return payload;
}

function errorOf(error) {
  if (error instanceof HttpError) return error;
  if (error && typeof error === 'object' && Number.isInteger(error.status) && typeof error.code === 'string') {
    return new HttpError(error.status, error.code, error.message ?? '请求处理失败');
  }
  return new HttpError(500, 'internal_error', `服务端处理失败：${error?.message ?? error}`);
}

function wrap(handler) {
  return async (request) => {
    try {
      return await handler(request);
    } catch (error) {
      const normalized = errorOf(error);
      if (normalized.status >= 500) {
        console.error(`[${WORKBENCH_ID}]`, normalized.message);
      }
      return fail(normalized.status, normalized.code, normalized.message);
    }
  };
}

function bearerTokenOf(request) {
  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (match) return match[1].trim();
  const apiKeyHeader = request.headers.get('x-api-key');
  return apiKeyHeader ? apiKeyHeader.trim() : '';
}

function statusLabel(status) {
  return {
    active: '生效中',
    pending: '未生效',
    expired: '已过期',
    disabled: '已停用'
  }[status] ?? status;
}

function authFailure(status) {
  const map = {
    pending: ['key_not_effective', '该 API Key 尚未到生效时间', statusLabel('pending')],
    expired: ['key_expired', '该 API Key 已过期', statusLabel('expired')],
    disabled: ['key_disabled', '该 API Key 已停用', statusLabel('disabled')]
  };
  return map[status] ?? ['invalid_api_key', '未提供有效的 API Key', ''];
}

/** 在 Provider 列表里选择本次调用的平台；kinds 限定可用能力（默认文字）。 */
function resolveProvider(providers, args, kinds = ['text']) {
  const allowed = Array.isArray(kinds) && kinds.length ? kinds : ['text'];
  const pool = providers.filter((item) => allowed.includes(normalizeKind(item.kind)));
  const wanted = typeof args.provider === 'string' ? args.provider.trim().toLowerCase() : '';
  let target = null;
  if (wanted) {
    target =
      pool.find((item) => item.id.toLowerCase() === wanted) ??
      pool.find((item) => item.name.toLowerCase() === wanted) ??
      null;
    if (!target) {
      throw new HttpError(400, 'provider_not_found', `没有找到名为「${args.provider}」的模型接入项`);
    }
  }
  const modelName = typeof args.model === 'string' ? args.model.trim() : '';
  if (!target && modelName) {
    target = pool.find((item) => item.model === modelName) ?? null;
  }
  if (!target) {
    const label = allowed.map((kind) => KIND_META[kind]?.label ?? kind).join(' / ');
    if (pool.length === 0) {
      throw new HttpError(400, 'no_provider', `工作台还没有接入${label}模型，请先在「模型」里添加`);
    }
    if (pool.length === 1) target = pool[0];
    else {
      throw new HttpError(400, 'provider_required', `接入了多个${label}模型，请用 model 或 provider 指定要调用哪一个`);
    }
  }
  const effectiveModel = modelName || target.model;
  return { provider: target, model: effectiveModel };
}

/** 文字优先，没有文字模型时退回视觉模型（与 MCP 的行为保持一致）。 */
function resolveChatProviders(providers, args) {
  try {
    return resolveProvider(providers, args, ['text']);
  } catch (error) {
    if (error?.code === 'no_provider') return resolveProvider(providers, args, ['vision']);
    throw error;
  }
}

export function apply(ctx, config) {
  const root = config?.root
    ? String(config.root)
    : join(homedir(), '.dsh', 'workbenches', WORKBENCH_ID);
  let initError = '';
  const ready = Store.open(root).then(
    (store) => store,
    (error) => {
      initError = error?.message ?? String(error);
      console.error(`[${WORKBENCH_ID}] 数据目录不可用：`, initError);
      return null;
    }
  );
  const getStore = async () => {
    const store = await ready;
    if (!store) throw new HttpError(503, 'storage_unavailable', `数据目录不可用：${initError || root}`);
    return store;
  };

  const mcpState = {
    path: MCP_PATH,
    url: null,
    registered: false,
    error: null
  };

  const openState = {
    prefix: OPEN_PREFIX,
    registered: false,
    error: null
  };

  const openView = () => ({
    prefix: OPEN_PREFIX,
    registered: openState.registered,
    error: openState.error,
    endpoints: OPEN_ENDPOINTS.map((endpoint) => ({
      ...endpoint,
      path: `${OPEN_PREFIX}/${endpoint.slug}`
    }))
  });

  const originOf = (request) => {
    const fromRequest = originFromUrl(request?.url);
    if (fromRequest) return fromRequest;
    const host = request?.headers?.get?.('host');
    if (host) {
      const proto = String(request.headers.get('x-forwarded-proto') || 'http').split(',')[0].trim() || 'http';
      return `${proto}://${host}`;
    }
    return originFromUrl(mcpState.url) || '';
  };

  const snapshot = async (origin = '') => {
    const s = await getStore();
    const now = Date.now();
    const [providers, keys, calls, skill] = await Promise.all([s.providers(), s.keys(), s.calls(), s.skill()]);
    const stats = await s.stats({ providers, keys, calls });
    const base = origin || originFromUrl(mcpState.url) || '';
    return {
      root,
      storage: STORAGE,
      mcp: {
        path: MCP_PATH,
        url: mcpState.url,
        registered: mcpState.registered,
        error: mcpState.error,
        tools: TOOLS.map((tool) => ({ name: tool.name, title: tool.title, description: tool.description }))
      },
      open: openView(),
      skills: {
        path: SKILLS_PATH,
        version: skillVersionOf(skill.content),
        updatedAt: skill.updatedAt,
        content: skillsPayload(skill.content, base).content
      },
      prompt: devPrompt({
        baseUrl: base || undefined,
        mcpUrl: base ? `${base}${MCP_PATH}` : '',
        skillsUrl: base ? `${base}${SKILLS_PATH}` : ''
      }),
      templates: TEMPLATES,
      kinds: KINDS.map((id) => ({
        ...KIND_META[id],
        count: providers.filter((item) => normalizeKind(item.kind) === id).length
      })),
      providers: providers.map(providerView),
      keys: keys.map((key) => keyView(key, now)),
      stats
    };
  };

  /** 统一调用：按 kind 分派到对话 / 转写 / 向量，并返回 { ok, result, error, latencyMs }。 */
  const runTask = async ({ kind, provider, request, timeoutMs }) => {
    const startedAt = Date.now();
    try {
      const result = await callProvider({ kind, provider, request, timeoutMs });
      return { ok: true, result, latencyMs: Date.now() - startedAt };
    } catch (error) {
      return {
        ok: false,
        error,
        latencyMs: Number(error?.latencyMs) || Date.now() - startedAt
      };
    }
  };

  /** 写调用记录：四类能力共用。 */
  const recordTaskCall = async (
    store,
    { source = 'ui', kind, keyId = null, keyName = null, provider, outcome, audioSeconds = 0, prompt = '', reply = '' }
  ) => {
    const usage = outcome.result?.usage ?? {};
    const normalizedKind = normalizeKind(kind);
    let replyText = typeof reply === 'string' ? reply : '';
    if (!replyText && outcome.ok && outcome.result) {
      if (normalizedKind === 'embedding') {
        replyText = outcome.result.dimensions
          ? `向量 ${outcome.result.dimensions} 维，共 ${outcome.result.vectors?.length ?? 0} 条`
          : '';
      } else {
        replyText = outcome.result.text ?? '';
      }
    }
    await store.recordCall({
      source,
      kind,
      keyId,
      keyName,
      providerId: provider.id,
      providerName: provider.name,
      model: provider.model,
      promptTokens: usage.promptTokens ?? 0,
      completionTokens: usage.completionTokens ?? 0,
      totalTokens: usage.totalTokens ?? 0,
      estimated: usage.estimated === true,
      audioSeconds,
      latencyMs: outcome.latencyMs,
      ok: outcome.ok,
      prompt,
      reply: replyText,
      errorCode: outcome.ok ? null : outcome.error?.code ?? 'provider_error',
      errorMessage: outcome.ok ? null : outcome.error?.message ?? '调用失败'
    });
  };

  /** 管理接口里按能力挑选接入项：显式 id 优先，否则要求同类唯一。 */
  const pickProvider = async (store, body, kinds) => {
    const wanted = String(body.providerId ?? body.id ?? '').trim();
    const labels = kinds.map((kind) => KIND_META[kind]?.label ?? kind).join('/');
    if (wanted) {
      const found = await store.provider(wanted);
      if (!found) throw new HttpError(404, 'not_found', '该模型已不存在，请刷新后重试');
      if (!kinds.includes(normalizeKind(found.kind))) {
        throw new HttpError(400, 'kind_mismatch', `「${found.name}」不是${labels}接入项`);
      }
      return found;
    }
    const pool = (await store.providers()).filter((item) => kinds.includes(normalizeKind(item.kind)));
    if (!pool.length) throw new HttpError(400, 'no_provider', `还没有接入${labels}模型，请先在「模型」里添加`);
    if (pool.length > 1) throw new HttpError(400, 'provider_required', `接入了多个${labels}模型，请指定 providerId`);
    return pool[0];
  };

  ctx.effect(() => {
    const disposers = [];
    const register = (path, methods, handler) => {
      try {
        const dispose = ctx.connection.fetch.register({
          path,
          methods,
          requestBody: 'buffered',
          fetch: handler
        });
        if (typeof dispose === 'function') disposers.push(dispose);
      } catch (error) {
        console.error(`[${WORKBENCH_ID}] 接口路由 ${path} 登记失败：`, error?.message ?? error);
      }
    };

    register(`${API}/health`, ['GET'], wrap(async () => {
      const store = await getStore();
      const [providers, keys, calls] = await Promise.all([store.providers(), store.keys(), store.calls()]);
      return json({
        ok: true,
        id: WORKBENCH_ID,
        storage: STORAGE,
        mcp: { path: MCP_PATH, url: mcpState.url, registered: mcpState.registered, error: mcpState.error },
        open: openView(),
        counts: {
          providers: providers.length,
          keys: keys.length,
          calls: calls.length
        }
      });
    }));

    register(`${API}/state`, ['GET'], wrap(async (request) => json(await snapshot(originOf(request)))));

    register(`${API}/skills/save`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const saved = await store.saveSkill(body.content);
      const base = originOf(request);
      return json({
        ok: true,
        skills: { ...skillsPayload(saved.content, base), updatedAt: saved.updatedAt },
        state: await snapshot(base)
      });
    }));

    register(`${API}/providers/upsert`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const provider = await store.saveProvider({
        id: body.id ? String(body.id) : undefined,
        name: body.name,
        kind: body.kind,
        baseUrl: normalizeBaseUrl(body.baseUrl),
        model: body.model,
        apiKey: body.apiKey
      });
      return json({ ok: true, provider, state: await snapshot() });
    }));

    register(`${API}/providers/delete`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      await store.deleteProvider(String(body.id ?? ''));
      return json({ ok: true, state: await snapshot() });
    }));

    register(`${API}/providers/test`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const provider = await store.provider(String(body.id ?? ''));
      if (!provider) throw new HttpError(404, 'not_found', '该模型已不存在，请刷新后重试');
      const startedAt = Date.now();
      const outcome = await testProvider({ kind: provider.kind, provider, timeoutMs: 60000 });
      const latencyMs = Date.now() - startedAt;
      if (outcome.ok) {
        const detail =
          outcome.kind === 'audio'
            ? `连接正常，音频时长 ${outcome.audioSeconds ? `${outcome.audioSeconds.toFixed(1)} 秒` : '未知'}`
            : outcome.kind === 'embedding'
              ? `连接正常，返回 ${outcome.dimensions} 维向量`
              : `连接正常，回复：${String(outcome.text ?? '').slice(0, 80) || '（空）'}`;
        await store.markProviderTest(provider.id, { ok: true, latencyMs, message: detail });
        await recordTaskCall(store, {
          source: 'test',
          kind: outcome.kind,
          keyName: '模型测试',
          provider,
          outcome: { ok: true, result: { usage: {} }, latencyMs },
          audioSeconds: outcome.audioSeconds ?? 0,
          prompt: testPromptOf(outcome.kind),
          reply: outcome.kind === 'embedding' ? `向量 ${outcome.dimensions} 维` : outcome.text ?? ''
        });
        return json({
          ok: true,
          kind: outcome.kind,
          reply: String(outcome.text ?? '').slice(0, 200),
          audioSeconds: outcome.audioSeconds ?? null,
          dimensions: outcome.dimensions ?? null,
          usage: outcome.usage ?? null,
          provider: providerView(provider),
          latencyMs,
          state: await snapshot()
        });
      }
      const message = outcome.error ?? '连接失败';
      await store.markProviderTest(provider.id, { ok: false, latencyMs, message });
      await recordTaskCall(store, {
        source: 'test',
        kind: outcome.kind,
        keyName: '模型测试',
        provider,
        outcome: { ok: false, error: { code: 'provider_error', message }, latencyMs },
        prompt: testPromptOf(outcome.kind)
      });
      return json({
        ok: false,
        error: { code: 'provider_error', message },
        latencyMs,
        state: await snapshot()
      });
    }));

    // ---- 视觉：图片理解（/chat/completions + image_url） ----
    register(`${API}/vision`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const provider = await pickProvider(store, body, ['vision']);
      let imageUrl = typeof body.imageUrl === 'string' ? body.imageUrl.trim() : '';
      const base64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
      if (!imageUrl && base64) imageUrl = `data:${body.mimeType || 'image/png'};base64,${base64}`;
      if (!imageUrl) throw new HttpError(400, 'image_required', '请提供图片 URL 或 base64');
      const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : '请描述这张图片。';
      const outcome = await runTask({
        kind: 'vision',
        provider,
        request: {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: imageUrl } }
              ]
            }
          ],
          maxTokens: body.maxTokens
        },
        timeoutMs: 120000
      });
      await recordTaskCall(store, {
        source: 'ui',
        kind: 'vision',
        provider,
        outcome,
        prompt: imagePromptText(prompt, imageUrl)
      });
      if (!outcome.ok) {
        return json({ ok: false, error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' }, latencyMs: outcome.latencyMs });
      }
      return json({
        ok: true,
        text: outcome.result.text,
        usage: outcome.result.usage,
        provider: providerView(provider),
        latencyMs: outcome.latencyMs,
        state: await snapshot()
      });
    }));

    // ---- 语音：音频转写（/audio/transcriptions） ----
    register(`${API}/transcribe`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const provider = await pickProvider(store, body, ['audio']);
      const audioUrl = typeof body.audioUrl === 'string' ? body.audioUrl.trim() : '';
      const base64 = typeof body.audioBase64 === 'string' ? body.audioBase64.trim() : '';
      let audio;
      if (audioUrl) {
        audio = { url: audioUrl };
      } else if (base64) {
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.length > 20 * 1024 * 1024) throw new HttpError(413, 'audio_too_large', '音频不能超过 20MB');
        audio = { bytes, mimeType: body.mimeType || 'audio/mpeg', filename: body.filename || 'audio.mp3' };
      } else {
        throw new HttpError(400, 'audio_required', '请提供音频 URL 或 base64');
      }
      const outcome = await runTask({
        kind: 'audio',
        provider,
        request: { audio, language: body.language, prompt: body.prompt },
        timeoutMs: 180000
      });
      await recordTaskCall(store, {
        source: 'ui',
        kind: 'audio',
        provider,
        outcome,
        audioSeconds: outcome.result?.audioSeconds ?? 0,
        prompt: audioPromptText(body.prompt, audioUrl)
      });
      if (!outcome.ok) {
        return json({ ok: false, error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' }, latencyMs: outcome.latencyMs });
      }
      return json({
        ok: true,
        text: outcome.result.text,
        audioSeconds: outcome.result.audioSeconds,
        language: outcome.result.language,
        usage: outcome.result.usage,
        provider: providerView(provider),
        latencyMs: outcome.latencyMs,
        state: await snapshot()
      });
    }));

    // ---- 向量：文本转向量（/embeddings） ----
    register(`${API}/embed`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const provider = await pickProvider(store, body, ['embedding']);
      const rawInput = Array.isArray(body.input) ? body.input : typeof body.input === 'string' ? [body.input] : [];
      const list = rawInput.map((item) => String(item)).filter((item) => item.trim()).slice(0, 64);
      if (!list.length) throw new HttpError(400, 'input_required', '请提供要转向量的文本');
      const outcome = await runTask({
        kind: 'embedding',
        provider,
        request: { input: list.length === 1 ? list[0] : list },
        timeoutMs: 60000
      });
      await recordTaskCall(store, {
        source: 'ui',
        kind: 'embedding',
        provider,
        outcome,
        prompt: list.join('\n')
      });
      if (!outcome.ok) {
        return json({ ok: false, error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' }, latencyMs: outcome.latencyMs });
      }
      return json({
        ok: true,
        dimensions: outcome.result.dimensions,
        count: outcome.result.vectors.length,
        preview: outcome.result.vectors[0].slice(0, 8),
        usage: outcome.result.usage,
        provider: providerView(provider),
        latencyMs: outcome.latencyMs,
        state: await snapshot()
      });
    }));

    // ---- 文字：界面内试跑（/chat/completions） ----
    register(`${API}/chat`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const provider = await pickProvider(store, body, ['text']);
      let messages = Array.isArray(body.messages) ? body.messages : [];
      if (!messages.length && typeof body.prompt === 'string' && body.prompt.trim()) {
        messages = [{ role: 'user', content: body.prompt.trim() }];
      }
      if (!messages.length) throw new HttpError(400, 'prompt_required', '请提供 messages 或 prompt');
      const outcome = await runTask({
        kind: 'text',
        provider,
        request: { messages, temperature: body.temperature, maxTokens: body.maxTokens },
        timeoutMs: 120000
      });
      await recordTaskCall(store, {
        source: 'ui',
        kind: 'text',
        provider,
        outcome,
        prompt: formatMessagesAsText(messages)
      });
      if (!outcome.ok) {
        return json({ ok: false, error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' }, latencyMs: outcome.latencyMs });
      }
      return json({
        ok: true,
        text: outcome.result.text,
        usage: outcome.result.usage,
        provider: providerView(provider),
        latencyMs: outcome.latencyMs,
        state: await snapshot()
      });
    }));

    register(`${API}/keys/create`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const created = await store.createKey({
        name: body.name,
        effectiveAt: body.effectiveAt,
        expiresAt: body.expiresAt || null
      });
      return json({ ok: true, token: created.token, key: created.key, state: await snapshot() });
    }));

    register(`${API}/keys/reveal`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const revealed = await store.revealKey(String(body.id ?? ''));
      return json({ ok: true, token: revealed.token, key: revealed.key });
    }));

    register(`${API}/keys/update`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const key = await store.updateKey({
        id: String(body.id ?? ''),
        name: body.name,
        effectiveAt: body.effectiveAt,
        expiresAt: body.expiresAt || null
      });
      return json({ ok: true, key, state: await snapshot() });
    }));

    register(`${API}/keys/toggle`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      const key = await store.setKeyEnabled(String(body.id ?? ''), body.enabled === true);
      return json({ ok: true, key, state: await snapshot() });
    }));

    register(`${API}/keys/delete`, ['POST'], wrap(async (request) => {
      const store = await getStore();
      const body = await readJsonBody(request);
      await store.deleteKey(String(body.id ?? ''));
      return json({ ok: true, state: await snapshot() });
    }));

    register(`${API}/calls`, ['GET'], wrap(async (request) => {
      const store = await getStore();
      const url = new URL(request.url);
      const result = await store.queryCalls({
        range: url.searchParams.get('range') ?? 'today',
        keyId: url.searchParams.get('keyId') ?? '',
        kind: url.searchParams.get('kind') ?? '',
        status: url.searchParams.get('status') ?? '',
        page: url.searchParams.get('page') ?? '1',
        pageSize: url.searchParams.get('pageSize') ?? url.searchParams.get('limit') ?? String(CALL_PAGE_SIZE_DEFAULT)
      });
      return json({ ok: true, ...result });
    }));

    register(`${API}/calls/clear`, ['POST'], wrap(async () => {
      const store = await getStore();
      const cleared = await store.clearCalls();
      return json({ ok: true, cleared, state: await snapshot() });
    }));

    return () => {
      for (const dispose of disposers.splice(0)) {
        try {
          dispose();
        } catch (error) {
          console.warn(`[${WORKBENCH_ID}] 接口路由注销失败：`, error?.message ?? error);
        }
      }
    };
  }, `${WORKBENCH_ID} management routes`);

  // ---------- 对外 MCP：匿名入口 + Bearer API Key 校验 ----------

  const handleMcp = async (request) => {
    let store;
    try {
      store = await getStore();
    } catch (error) {
      return json(
        { jsonrpc: JSONRPC_VERSION, id: null, error: { code: -32603, message: error?.message ?? '服务端存储不可用' } },
        503
      );
    }

    if (request.method === 'GET' || request.method === 'HEAD') {
      return json({
        name: 'llm-workbench',
        transport: 'http-json-rpc',
        protocolVersion: SUPPORTED_PROTOCOLS[SUPPORTED_PROTOCOLS.length - 1],
        auth: 'Authorization: Bearer <API Key>',
        tools: TOOLS.map((tool) => tool.name)
      });
    }
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405, headers: { allow: 'GET, POST' } });
    }

    const token = bearerTokenOf(request);
    if (!token) {
      await store.recordCall({
        source: 'mcp',
        ok: false,
        errorCode: 'missing_api_key',
        errorMessage: '请求未携带 API Key'
      });
      return json(
        {
          jsonrpc: JSONRPC_VERSION,
          id: null,
          error: { code: -32001, message: '缺少 API Key：请在 Authorization 头里使用 Bearer <API Key>' }
        },
        401,
        { 'www-authenticate': 'Bearer realm="llm-workbench"' }
      );
    }

    const key = await store.keyByToken(token);
    if (!key) {
      await store.recordCall({
        source: 'mcp',
        ok: false,
        errorCode: 'invalid_api_key',
        errorMessage: 'API Key 不存在或已被删除'
      });
      return json(
        {
          jsonrpc: JSONRPC_VERSION,
          id: null,
          error: { code: -32001, message: 'API Key 无效' }
        },
        401,
        { 'www-authenticate': 'Bearer realm="llm-workbench", error="invalid_token"' }
      );
    }

    const status = keyStatusOf(key);
    if (status !== 'active') {
      const [code, message] = authFailure(status);
      await store.recordCall({
        source: 'mcp',
        keyId: key.id,
        keyName: key.name,
        ok: false,
        errorCode: code,
        errorMessage: message
      });
      return json(
        { jsonrpc: JSONRPC_VERSION, id: null, error: { code: -32001, message } },
        401,
        { 'www-authenticate': `Bearer realm="llm-workbench", error="invalid_token"` }
      );
    }

    let payload;
    try {
      const text = await request.text();
      payload = text ? JSON.parse(text) : null;
    } catch {
      return json({ jsonrpc: JSONRPC_VERSION, id: null, error: { code: -32700, message: 'Parse error' } }, 400);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return json({ jsonrpc: JSONRPC_VERSION, id: null, error: { code: -32600, message: 'Invalid Request' } }, 400);
    }

    const id = payload.id ?? null;
    const method = typeof payload.method === 'string' ? payload.method : '';
    const isNotification = payload.id === undefined || payload.id === null;

    if (method === 'initialize') {
      const wanted = typeof payload.params?.protocolVersion === 'string' ? payload.params.protocolVersion : '';
      return json({
        jsonrpc: JSONRPC_VERSION,
        id,
        result: {
          protocolVersion: SUPPORTED_PROTOCOLS.includes(wanted) ? wanted : SUPPORTED_PROTOCOLS[SUPPORTED_PROTOCOLS.length - 1],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'llm-workbench', title: 'LLM工作台', version: '0.1.4' }
        }
      });
    }

    if (method.startsWith('notifications/')) {
      return new Response(null, { status: 202 });
    }

    if (method === 'ping') {
      return json({ jsonrpc: JSONRPC_VERSION, id, result: {} });
    }

    if (method === 'tools/list') {
      return json({
        jsonrpc: JSONRPC_VERSION,
        id,
        result: { tools: TOOLS.map((tool) => ({ ...tool })) }
      });
    }

    if (method !== 'tools/call') {
      return json({
        jsonrpc: JSONRPC_VERSION,
        id,
        error: { code: -32601, message: `Method not found: ${method || '(empty)'}` }
      });
    }

    const toolName = typeof payload.params?.name === 'string' ? payload.params.name : '';
    const args = payload.params?.arguments && typeof payload.params.arguments === 'object' ? payload.params.arguments : {};

    const respond = (text, isError = false, extra = {}) =>
      json({
        jsonrpc: JSONRPC_VERSION,
        id,
        result: { content: [{ type: 'text', text }], isError, ...extra }
      });

    const touch = async () => {
      try {
        await store.touchKey(key.id);
      } catch {
        /* 使用计数失败不影响本次调用结果 */
      }
    };

    if (toolName === 'llm_list_models') {
      const providers = await store.providers();
      const models = providers.map((provider) => {
        const kind = normalizeKind(provider.kind);
        return {
          provider: provider.name,
          providerId: provider.id,
          kind,
          kindLabel: KIND_META[kind]?.label ?? kind,
          model: provider.model,
          baseUrl: provider.baseUrl
        };
      });
      return respond(JSON.stringify({ models }, null, 2));
    }

    if (toolName === 'llm_vision') {
      let provider;
      try {
        const providers = await store.providers();
        ({ provider } = resolveProvider(providers, args, ['vision']));
      } catch (error) {
        return respond(errorOf(error).message, true);
      }
      const base64 = typeof args.image_base64 === 'string' ? args.image_base64.trim() : '';
      const urlArg = typeof args.image_url === 'string' ? args.image_url.trim() : '';
      const imageUrl = urlArg || (base64 ? `data:${args.mime_type || 'image/png'};base64,${base64}` : '');
      if (!imageUrl) return respond('请提供 image_url 或 image_base64', true);
      const prompt = typeof args.prompt === 'string' && args.prompt.trim() ? args.prompt.trim() : '请描述这张图片。';
      const outcome = await runTask({
        kind: 'vision',
        provider,
        request: {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: imageUrl } }
              ]
            }
          ],
          maxTokens: args.max_tokens
        },
        timeoutMs: 120000
      });
      await recordTaskCall(store, {
        source: 'mcp',
        kind: 'vision',
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        prompt: imagePromptText(prompt, imageUrl)
      });
      if (!outcome.ok) return respond(outcome.error?.message ?? '调用失败', true, { provider: provider.name });
      await touch();
      return respond(outcome.result.text, false, {
        provider: provider.name,
        model: provider.model,
        usage: outcome.result.usage,
        latencyMs: outcome.latencyMs
      });
    }

    if (toolName === 'llm_transcribe') {
      let provider;
      try {
        const providers = await store.providers();
        ({ provider } = resolveProvider(providers, args, ['audio']));
      } catch (error) {
        return respond(errorOf(error).message, true);
      }
      const audioUrl = typeof args.audio_url === 'string' ? args.audio_url.trim() : '';
      const base64 = typeof args.audio_base64 === 'string' ? args.audio_base64.trim() : '';
      let audio;
      if (audioUrl) {
        audio = { url: audioUrl };
      } else if (base64) {
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.length > 20 * 1024 * 1024) return respond('音频不能超过 20MB', true);
        audio = { bytes, mimeType: 'audio/mpeg', filename: args.filename || 'audio.mp3' };
      } else {
        return respond('请提供 audio_url 或 audio_base64', true);
      }
      const outcome = await runTask({
        kind: 'audio',
        provider,
        request: { audio, language: args.language, prompt: args.prompt },
        timeoutMs: 180000
      });
      await recordTaskCall(store, {
        source: 'mcp',
        kind: 'audio',
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        audioSeconds: outcome.result?.audioSeconds ?? 0,
        prompt: audioPromptText(args.prompt, audioUrl)
      });
      if (!outcome.ok) return respond(outcome.error?.message ?? '调用失败', true, { provider: provider.name });
      await touch();
      return respond(outcome.result.text, false, {
        provider: provider.name,
        model: provider.model,
        audioSeconds: outcome.result.audioSeconds,
        language: outcome.result.language,
        latencyMs: outcome.latencyMs
      });
    }

    if (toolName === 'llm_embed') {
      let provider;
      try {
        const providers = await store.providers();
        ({ provider } = resolveProvider(providers, args, ['embedding']));
      } catch (error) {
        return respond(errorOf(error).message, true);
      }
      const raw = args.input;
      const list = Array.isArray(raw)
        ? raw.map((item) => String(item)).filter((item) => item.trim()).slice(0, 64)
        : typeof raw === 'string' && raw.trim()
          ? [raw]
          : [];
      if (!list.length) return respond('请提供 input 文本', true);
      const outcome = await runTask({
        kind: 'embedding',
        provider,
        request: { input: list.length === 1 ? list[0] : list },
        timeoutMs: 60000
      });
      await recordTaskCall(store, {
        source: 'mcp',
        kind: 'embedding',
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        prompt: list.join('\n')
      });
      if (!outcome.ok) return respond(outcome.error?.message ?? '调用失败', true, { provider: provider.name });
      await touch();
      return respond(
        JSON.stringify(
          {
            model: provider.model,
            dimensions: outcome.result.dimensions,
            count: outcome.result.vectors.length,
            preview: outcome.result.vectors[0].slice(0, 8),
            usage: outcome.result.usage
          },
          null,
          2
        ),
        false,
        { provider: provider.name }
      );
    }

    if (toolName !== 'llm_chat') {
      return respond(`未实现的工具：${toolName || '(空)'}`, true);
    }

    let messages = Array.isArray(args.messages) ? args.messages : [];
    if (!messages.length && typeof args.prompt === 'string' && args.prompt.trim()) {
      messages = [{ role: 'user', content: args.prompt }];
    }
    if (!messages.length) {
      return respond('请提供 messages 数组或 prompt 文本', true);
    }

    let provider;
    try {
      const providers = await store.providers();
      provider = resolveChatProviders(providers, args).provider;
    } catch (error) {
      return respond(errorOf(error).message, true);
    }

    const outcome = await runTask({
      kind: normalizeKind(provider.kind),
      provider,
      request: { messages, temperature: args.temperature, maxTokens: args.max_tokens },
      timeoutMs: 120000
    });

    await recordTaskCall(store, {
      source: 'mcp',
      kind: normalizeKind(provider.kind),
      keyId: key.id,
      keyName: key.name,
      provider,
      outcome,
      prompt: formatMessagesAsText(messages)
    });

    if (outcome.ok) {
      await touch();
      return respond(outcome.result.text, false, {
        provider: provider.name,
        model: provider.model,
        usage: outcome.result.usage,
        latencyMs: outcome.latencyMs
      });
    }

    return respond(outcome.error?.message ?? '调用失败', true, { provider: provider.name });
  };

  // ---------- 对外开放接口：/open/llm-workbench/*（供基座工作台登记转发） ----------

  const handleOpen = async (request) => {
    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const prefix = `${OPEN_PREFIX}/`;
    const slug = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length).replace(/\/+$/, '') : '';
    if (slug === 'skills') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return fail(405, 'method_not_allowed', '该接口只接受 GET');
      }
      let store;
      try {
        store = await getStore();
      } catch (error) {
        const normalized = errorOf(error);
        return fail(normalized.status, normalized.code, normalized.message);
      }
      return json(skillsPayload(store.skill().content, originOf(request)));
    }
    const endpoint = OPEN_ENDPOINTS.find((item) => item.slug === slug);
    if (!endpoint) return fail(404, 'not_found', `未找到对外接口：${url.pathname}`);
    if (request.method !== endpoint.method) {
      return fail(405, 'method_not_allowed', `该接口只接受 ${endpoint.method}`);
    }

    let store;
    try {
      store = await getStore();
    } catch (error) {
      const normalized = errorOf(error);
      return fail(normalized.status, normalized.code, normalized.message);
    }

    const token = bearerTokenOf(request);
    if (!token) {
      await store.recordCall({
        source: 'http',
        ok: false,
        errorCode: 'missing_api_key',
        errorMessage: '请求未携带 API Key'
      }).catch(() => {});
      return json(
        { ok: false, error: { code: 'missing_api_key', message: '缺少 API Key：请在 Authorization 头里使用 Bearer <API Key>' } },
        401,
        { 'www-authenticate': 'Bearer realm="llm-workbench"' }
      );
    }
    const key = await store.keyByToken(token);
    if (!key) {
      await store.recordCall({
        source: 'http',
        ok: false,
        errorCode: 'invalid_api_key',
        errorMessage: 'API Key 不存在或已被删除'
      }).catch(() => {});
      return json(
        { ok: false, error: { code: 'invalid_api_key', message: 'API Key 无效' } },
        401,
        { 'www-authenticate': 'Bearer realm="llm-workbench", error="invalid_token"' }
      );
    }
    const status = keyStatusOf(key);
    if (status !== 'active') {
      const [code, message] = authFailure(status);
      await store.recordCall({
        source: 'http',
        keyId: key.id,
        keyName: key.name,
        ok: false,
        errorCode: code,
        errorMessage: message
      }).catch(() => {});
      return json(
        { ok: false, error: { code, message } },
        401,
        { 'www-authenticate': 'Bearer realm="llm-workbench", error="invalid_token"' }
      );
    }

    let body = {};
    if (request.method === 'POST') {
      try {
        body = await readJsonBody(request, MAX_OPEN_BODY_BYTES);
      } catch (error) {
        const normalized = errorOf(error);
        return fail(normalized.status, normalized.code, normalized.message);
      }
    }

    try {
      const response = await dispatchOpen(store, key, endpoint.slug, body);
      if (response.ok) {
        try {
          await store.touchKey(key.id);
        } catch {
          /* 使用计数失败不影响本次调用结果 */
        }
      }
      return response;
    } catch (error) {
      const normalized = errorOf(error);
      if (normalized.status >= 500) {
        console.error(`[${WORKBENCH_ID}]`, normalized.message);
      }
      return fail(normalized.status, normalized.code, normalized.message);
    }
  };

  const dispatchOpen = async (store, key, slug, body) => {
    if (slug === 'list-models') {
      const providers = await store.providers();
      const models = providers.map((provider) => {
        const kind = normalizeKind(provider.kind);
        return {
          provider: provider.name,
          providerId: provider.id,
          kind,
          kindLabel: KIND_META[kind]?.label ?? kind,
          model: provider.model,
          baseUrl: provider.baseUrl
        };
      });
      await store.recordCall({
        source: 'http',
        kind: 'text',
        keyId: key.id,
        keyName: key.name,
        ok: true,
        prompt: '查看当前可用的模型列表',
        reply: models.map((item) => `${item.provider} / ${item.model}（${item.kindLabel}）`).join('\n')
      });
      return json({
        ok: true,
        storage: STORAGE,
        endpoints: OPEN_ENDPOINTS.map((endpoint) => ({ ...endpoint, path: `${OPEN_PREFIX}/${endpoint.slug}` })),
        models
      });
    }

    if (slug === 'chat') {
      let provider;
      let messages = [];
      try {
        const providers = await store.providers();
        provider = resolveChatProviders(providers, {
          provider: body.provider,
          model: body.model
        }).provider;
        if (typeof body.messages === 'string' && body.messages.trim()) {
          try {
            messages = JSON.parse(body.messages);
          } catch {
            throw new HttpError(400, 'messages_invalid', 'messages 需要是合法 JSON 数组');
          }
        } else if (Array.isArray(body.messages)) {
          messages = body.messages;
        }
        if (!Array.isArray(messages)) messages = [];
        if (!messages.length && typeof body.prompt === 'string' && body.prompt.trim()) {
          messages = [{ role: 'user', content: body.prompt.trim() }];
        }
        if (!messages.length) throw new HttpError(400, 'prompt_required', '请提供 messages 或 prompt');
      } catch (error) {
        const normalized = errorOf(error);
        return fail(normalized.status, normalized.code, normalized.message);
      }
      const outcome = await runTask({
        kind: normalizeKind(provider.kind),
        provider,
        request: {
          messages,
          temperature: body.temperature,
          maxTokens: body.max_tokens ?? body.maxTokens
        },
        timeoutMs: 120000
      });
      await recordTaskCall(store, {
        source: 'http',
        kind: normalizeKind(provider.kind),
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        prompt: formatMessagesAsText(messages)
      });
      if (!outcome.ok) {
        return json(
          {
            ok: false,
            error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' },
            provider: providerView(provider),
            latencyMs: outcome.latencyMs
          },
          502
        );
      }
      return json({
        ok: true,
        text: outcome.result.text,
        provider: providerView(provider),
        model: provider.model,
        usage: outcome.result.usage,
        latencyMs: outcome.latencyMs
      });
    }

    if (slug === 'vision') {
      let provider;
      try {
        const providers = await store.providers();
        provider = resolveProvider(providers, { provider: body.provider, model: body.model }, ['vision']).provider;
      } catch (error) {
        const normalized = errorOf(error);
        return fail(normalized.status, normalized.code, normalized.message);
      }
      const urlArg = String(body.image_url ?? body.imageUrl ?? '').trim();
      const base64 = String(body.image_base64 ?? body.imageBase64 ?? '').trim();
      const imageUrl = urlArg || (base64 ? `data:${body.mime_type || body.mimeType || 'image/png'};base64,${base64}` : '');
      if (!imageUrl) return fail(400, 'image_required', '请提供 image_url 或 image_base64');
      const prompt = typeof body.prompt === 'string' && body.prompt.trim() ? body.prompt.trim() : '请描述这张图片。';
      const outcome = await runTask({
        kind: 'vision',
        provider,
        request: {
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: imageUrl } }
              ]
            }
          ],
          maxTokens: body.max_tokens ?? body.maxTokens
        },
        timeoutMs: 120000
      });
      await recordTaskCall(store, {
        source: 'http',
        kind: 'vision',
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        prompt: imagePromptText(prompt, imageUrl)
      });
      if (!outcome.ok) {
        return json(
          {
            ok: false,
            error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' },
            provider: providerView(provider),
            latencyMs: outcome.latencyMs
          },
          502
        );
      }
      return json({
        ok: true,
        text: outcome.result.text,
        provider: providerView(provider),
        model: provider.model,
        usage: outcome.result.usage,
        latencyMs: outcome.latencyMs
      });
    }

    if (slug === 'transcribe') {
      let provider;
      try {
        const providers = await store.providers();
        provider = resolveProvider(providers, { provider: body.provider }, ['audio']).provider;
      } catch (error) {
        const normalized = errorOf(error);
        return fail(normalized.status, normalized.code, normalized.message);
      }
      const audioUrl = String(body.audio_url ?? body.audioUrl ?? '').trim();
      const base64 = String(body.audio_base64 ?? body.audioBase64 ?? '').trim();
      let audio;
      if (audioUrl) {
        audio = { url: audioUrl };
      } else if (base64) {
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.length > 20 * 1024 * 1024) return fail(413, 'audio_too_large', '音频不能超过 20MB');
        audio = {
          bytes,
          mimeType: body.mime_type || body.mimeType || 'audio/mpeg',
          filename: body.filename || 'audio.mp3'
        };
      } else {
        return fail(400, 'audio_required', '请提供 audio_url 或 audio_base64');
      }
      const outcome = await runTask({
        kind: 'audio',
        provider,
        request: { audio, language: body.language, prompt: body.prompt },
        timeoutMs: 180000
      });
      await recordTaskCall(store, {
        source: 'http',
        kind: 'audio',
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        audioSeconds: outcome.result?.audioSeconds ?? 0,
        prompt: audioPromptText(body.prompt, audioUrl)
      });
      if (!outcome.ok) {
        return json(
          {
            ok: false,
            error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' },
            provider: providerView(provider),
            latencyMs: outcome.latencyMs
          },
          502
        );
      }
      return json({
        ok: true,
        text: outcome.result.text,
        audioSeconds: outcome.result.audioSeconds,
        language: outcome.result.language,
        usage: outcome.result.usage,
        provider: providerView(provider),
        model: provider.model,
        latencyMs: outcome.latencyMs
      });
    }

    if (slug === 'embed') {
      let provider;
      try {
        const providers = await store.providers();
        provider = resolveProvider(providers, { provider: body.provider }, ['embedding']).provider;
      } catch (error) {
        const normalized = errorOf(error);
        return fail(normalized.status, normalized.code, normalized.message);
      }
      const raw = body.input;
      const list = Array.isArray(raw)
        ? raw.map((item) => String(item)).filter((item) => item.trim()).slice(0, 64)
        : typeof raw === 'string' && raw.trim()
          ? [raw]
          : [];
      if (!list.length) return fail(400, 'input_required', '请提供 input 文本');
      const outcome = await runTask({
        kind: 'embedding',
        provider,
        request: { input: list.length === 1 ? list[0] : list },
        timeoutMs: 60000
      });
      await recordTaskCall(store, {
        source: 'http',
        kind: 'embedding',
        keyId: key.id,
        keyName: key.name,
        provider,
        outcome,
        prompt: list.join('\n')
      });
      if (!outcome.ok) {
        return json(
          {
            ok: false,
            error: { code: 'provider_error', message: outcome.error?.message ?? '调用失败' },
            provider: providerView(provider),
            latencyMs: outcome.latencyMs
          },
          502
        );
      }
      return json({
        ok: true,
        dimensions: outcome.result.dimensions,
        count: outcome.result.vectors.length,
        preview: outcome.result.vectors[0].slice(0, 8),
        usage: outcome.result.usage,
        provider: providerView(provider),
        model: provider.model,
        latencyMs: outcome.latencyMs
      });
    }

    return fail(404, 'not_found', `未找到对外接口：${slug}`);
  };

  /**
   * Node HTTP 适配层：把 Node 的 IncomingMessage / ServerResponse 转成标准 Request / Response，
   * 供 MCP 入口与对外开放接口共用。
   */
  const nodeBridge = (handler, { maxBodyBytes = MAX_BODY_BYTES } = {}) => async (req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'authorization, content-type, x-api-key',
      'cache-control': 'no-store'
    };
    const method = String(req.method ?? 'GET').toUpperCase();
    if (method === 'OPTIONS') {
      res.writeHead(204, cors);
      res.end();
      return;
    }

    try {
      const chunks = [];
      let total = 0;
      if (method !== 'GET' && method !== 'HEAD') {
        for await (const chunk of req) {
          total += chunk.length;
          if (total > maxBodyBytes) {
            res.writeHead(413, { ...cors, 'content-type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ error: 'payload_too_large', message: '请求内容过大' }));
            return;
          }
          chunks.push(chunk);
        }
      }
      const host = req.headers.host ?? '127.0.0.1';
      const url = new URL(req.url ?? '/', `http://${host}`);
      const request = new Request(url.toString(), {
        method,
        headers: {
          authorization: req.headers.authorization ?? '',
          'x-api-key': req.headers['x-api-key'] ?? req.headers['X-Api-Key'] ?? '',
          'content-type': req.headers['content-type'] ?? 'application/json'
        },
        body: method === 'GET' || method === 'HEAD' ? undefined : Buffer.concat(chunks).toString('utf8')
      });
      const response = await handler(request);
      const body = await response.text();
      const headers = {
        ...cors,
        'content-type': response.headers.get('content-type') ?? 'application/json; charset=utf-8'
      };
      const challenge = response.headers.get('www-authenticate');
      if (challenge) headers['www-authenticate'] = challenge;
      res.writeHead(response.status, headers);
      res.end(body);
    } catch (error) {
      console.error(`[${WORKBENCH_ID}] 请求处理失败：`, error?.message ?? error);
      if (!res.headersSent) {
        res.writeHead(500, { ...cors, 'content-type': 'application/json; charset=utf-8' });
      }
      res.end(JSON.stringify({ error: 'internal_error', message: `请求处理失败：${error?.message ?? error}` }));
    }
  };

  const mcpHandler = nodeBridge(handleMcp);
  const openHandler = nodeBridge(handleOpen, { maxBodyBytes: MAX_OPEN_BODY_BYTES });

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => {
      const disposers = [];

      let disposeMcp = null;
      try {
        disposeMcp = scope.webServer.register({
          kind: 'prefix',
          path: MCP_PATH,
          auth: 'anonymous',
          handler: mcpHandler
        });
        mcpState.registered = true;
        mcpState.error = null;
        try {
          mcpState.url = `${scope.webServer.getOrigin()}${MCP_PATH}`;
        } catch {
          mcpState.url = `http://127.0.0.1:3080${MCP_PATH}`;
        }
        console.log(`[${WORKBENCH_ID}] MCP 入口已就绪：${mcpState.url}`);
      } catch (error) {
        mcpState.registered = false;
        mcpState.error = error?.message ?? String(error);
        console.warn(`[${WORKBENCH_ID}] MCP 入口注册失败：${mcpState.error}`);
      }
      if (typeof disposeMcp === 'function') disposers.push(disposeMcp);

      try {
        const disposeOpen = scope.webServer.register({
          kind: 'prefix',
          path: OPEN_PREFIX,
          auth: 'anonymous',
          handler: openHandler
        });
        if (typeof disposeOpen === 'function') disposers.push(disposeOpen);
        openState.registered = true;
        openState.error = null;
        console.log(`[${WORKBENCH_ID}] 对外开放接口已就绪：${OPEN_PREFIX}`);
      } catch (error) {
        openState.registered = false;
        openState.error = error?.message ?? String(error);
        console.warn(`[${WORKBENCH_ID}] 对外开放接口注册失败：${openState.error}`);
      }

      return () => {
        mcpState.registered = false;
        openState.registered = false;
        for (const dispose of disposers.splice(0)) {
          try {
            if (typeof dispose === 'function') dispose();
          } catch (error) {
            console.warn(`[${WORKBENCH_ID}] 入口注销失败：`, error?.message ?? error);
          }
        }
      };
    }, `${WORKBENCH_ID} webServer endpoints`);
  }, `${WORKBENCH_ID} webServer`);
}
