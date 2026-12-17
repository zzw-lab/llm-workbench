/**
 * LLM工作台 · 本地自测（不依赖 DSH 安装）
 *
 * 用假的 ctx 驱动真实插件代码，配合一个本机 OpenAI 兼容模拟平台，覆盖：
 * 模型接入 / 连接测试 / 密钥生效窗口 / 密钥反复复制 / MCP 鉴权 / 对外开放接口 /
 * 数据写入 SQLite 数据库、旧版 state.json 自动迁移、SKILLS 教程接口。
 *
 *   node scripts/selftest.mjs
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';

import { apply } from '../dsh/index.js';
import { estimateTokens } from '../dsh/providers.js';
import { KEY_TOKEN_PREFIX, keyStatusOf, Store } from '../dsh/store.js';

const API_BASE = 'http://127.0.0.1:59603';
const MCP_URL = `${API_BASE}/mcp/llm-workbench`;

const cases = [];
const failures = [];
let passed = 0;

function test(name, fn) {
  cases.push({ name, fn });
}

function makeHarness(baseOrigin = API_BASE) {
  const routes = new Map();
  const webResources = [];
  const ctx = {
    effect(fn) {
      return fn();
    },
    inject(_deps, callback) {
      callback(ctx);
    },
    connection: {
      fetch: {
        register(route) {
          const key = `${route.methods.join('|')} ${route.path}`;
          routes.set(key, route.fetch);
          return () => routes.delete(key);
        }
      }
    },
    webServer: {
      register(route) {
        webResources.push(route);
        return () => undefined;
      },
      getOrigin() {
        return baseOrigin;
      }
    }
  };
  return { ctx, routes, webResources };
}

async function callApi(routes, path, { method = 'GET', body, headers } = {}) {
  // Host 按 URL 路径精确匹配，查询串不参与；这里同样只用路径查路由。
  const pathname = path.split('?')[0];
  const key = `${method} /api/llm-workbench${pathname}`;
  const handler = routes.get(key);
  assert.ok(handler, `缺少接口路由：${key}`);
  const request = new Request(`${API_BASE}/api/llm-workbench${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(headers || {}) },
    body: body === undefined || method === 'GET' ? undefined : JSON.stringify(body)
  });
  const response = await handler(request);
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { status: response.status, payload, text, headers: response.headers };
}

async function callMcp(webResources, body, { token } = {}) {
  const route = webResources.find((item) => item.path === '/mcp/llm-workbench');
  assert.ok(route, '缺少 MCP 路由');
  assert.equal(typeof route.handler, 'function', 'MCP 必须注册为 handler 路由（resource 只吃 GET/HEAD）');
  const raw = body === undefined ? '' : JSON.stringify(body);
  const headers = { host: '127.0.0.1:59603', 'content-type': 'application/json' };
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const req = Readable.from(raw ? [Buffer.from(raw, 'utf8')] : []);
  req.method = 'POST';
  req.url = '/mcp/llm-workbench';
  req.headers = headers;
  let status = 0;
  let text = '';
  const res = {
    headersSent: false,
    writeHead(code, responseHeaders) {
      status = code;
      this.headers = responseHeaders;
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk) text += String(chunk);
    }
  };
  await route.handler(req, res);
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { status, payload, text, headers: res.headers };
}

async function callOpen(webResources, path, { method = 'POST', body, token } = {}) {
  const route = webResources.find((item) => item.path === '/open/llm-workbench');
  assert.ok(route, '缺少对外开放接口路由');
  assert.equal(typeof route.handler, 'function', '对外开放接口必须注册为 handler 路由');
  const raw = body === undefined ? '' : JSON.stringify(body);
  const headers = { host: '127.0.0.1:59603', 'content-type': 'application/json' };
  if (token !== undefined) headers.authorization = `Bearer ${token}`;
  const req = Readable.from(raw && method !== 'GET' ? [Buffer.from(raw, 'utf8')] : []);
  req.method = method;
  req.url = path;
  req.headers = headers;
  let status = 0;
  let text = '';
  const res = {
    headersSent: false,
    writeHead(code, responseHeaders) {
      status = code;
      this.headers = responseHeaders;
      this.headersSent = true;
    },
    end(chunk) {
      if (chunk) text += String(chunk);
    }
  };
  await route.handler(req, res);
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  return { status, payload, text, headers: res.headers };
}

async function startMockProvider() {
  const server = createServer(async (request, response) => {
    const path = (request.url || '').split('?')[0];
    if (request.method !== 'POST') {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    const auth = request.headers.authorization || '';
    if (!auth.startsWith('Bearer ') || auth === 'Bearer bad-key') {
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'invalid api key', code: 'invalid_api_key' } }));
      return;
    }
    if (path.endsWith('/audio/transcriptions')) {
      for await (const chunk of request) {
        void chunk;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ text: '你好，这是测试音频。', duration: 1.2, language: 'zh' }));
      return;
    }
    if (path.endsWith('/embeddings')) {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      let parsed = {};
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = {};
      }
      const count = Array.isArray(parsed.input) ? parsed.input.length : 1;
      const data = Array.from({ length: count }, (_, index) => ({ index, embedding: [0.11, 0.22, 0.33] }));
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ object: 'list', model: parsed.model || 'mock-embedding', data, usage: { prompt_tokens: 8, total_tokens: 8 } }));
      return;
    }
    if (!path.endsWith('/chat/completions')) {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let raw = '';
    for await (const chunk of request) raw += chunk;
    let parsed = {};
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = {};
    }
    const model = typeof parsed.model === 'string' ? parsed.model : 'mock-model';
    const payload = {
      id: 'chatcmpl-mock',
      object: 'chat.completion',
      model,
      choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }]
    };
    if (model !== 'no-usage-model') {
      payload.usage = { prompt_tokens: 17, completion_tokens: 9, total_tokens: 26 };
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(payload));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return { server, port, baseUrl: `http://127.0.0.1:${port}/v1` };
}

function minutesFromNow(offsetMinutes) {
  return new Date(Date.now() + offsetMinutes * 60000).toISOString();
}

async function main() {
  let mock;
  let root;
  let brokenDir;
  try {
    mock = await startMockProvider();
    root = await mkdtemp(join(tmpdir(), 'llm-workbench-selftest-'));
    const harness = makeHarness(API_BASE);
    apply(harness.ctx, { root });

    const { routes, webResources } = harness;
    let state = null;
    let activeToken = null;
    let pendingToken = null;
    let expiredToken = null;
    let providerId = null;
    let estimateProviderId = null;
    let kindIds = {};

    test('健康检查：MCP 入口已注册，统计为 0', async () => {
      const health = await callApi(routes, '/health');
      assert.equal(health.status, 200);
      assert.equal(health.payload.ok, true);
      assert.equal(health.payload.mcp.registered, true);
      assert.equal(health.payload.mcp.path, '/mcp/llm-workbench');
      assert.equal(health.payload.open.registered, true);
      assert.equal(health.payload.storage.type, 'sqlite');
      assert.equal(health.payload.storage.file, 'llm-workbench.sqlite');
      assert.equal(health.payload.counts.providers, 0);
      assert.equal(health.payload.counts.keys, 0);
    });

    test('初始状态：模板齐全、统计为 0', async () => {
      const response = await callApi(routes, '/state');
      assert.equal(response.status, 200);
      state = response.payload;
      assert.ok(Array.isArray(state.templates) && state.templates.length >= 5);
      assert.ok(state.templates.some((item) => item.id === 'deepseek'));
      assert.equal(state.stats.todayCalls, 0);
      assert.equal(state.providers.length, 0);
      assert.ok(typeof state.skills?.content === 'string' && state.skills.content.length > 100);
      assert.ok(typeof state.prompt === 'string' && state.prompt.includes('/open/llm-workbench/skills'));
    });

    test('SKILLS 教程：匿名可读，替换实际访问地址，保存后版本更新', async () => {
      const before = await callOpen(webResources, '/open/llm-workbench/skills', { method: 'GET' });
      assert.equal(before.status, 200);
      const payload = before.payload;
      assert.ok(payload.content.includes(API_BASE), '教程中的 {LLM工作台地址} 应替换为实际访问地址');
      assert.ok(!payload.content.includes('{LLM工作台地址}'));
      assert.match(payload.version, /^[0-9a-f]{16}$/);

      const saved = await callApi(routes, '/skills/save', {
        method: 'POST',
        body: { content: '# 自定义教程\n工作台：{LLM工作台地址}\n' }
      });
      assert.equal(saved.status, 200);
      assert.equal(saved.payload.ok, true);
      assert.notEqual(saved.payload.skills.version, payload.version);
      assert.equal(saved.payload.skills.content, `# 自定义教程\n工作台：${API_BASE}\n`);

      const afterResponse = await callOpen(webResources, '/open/llm-workbench/skills', { method: 'GET' });
      assert.equal(afterResponse.status, 200);
      const after = afterResponse.payload;
      assert.equal(after.version, saved.payload.skills.version);
      assert.equal(after.content, `# 自定义教程\n工作台：${API_BASE}\n`);
      assert.equal(saved.payload.state.skills.version, saved.payload.skills.version);

      const restored = await callApi(routes, '/skills/save', {
        method: 'POST',
        body: { content: payload.content.replaceAll(API_BASE, '{LLM工作台地址}') }
      });
      assert.equal(restored.status, 200);
      assert.equal(restored.payload.skills.version, payload.version);

      const empty = await callApi(routes, '/skills/save', { method: 'POST', body: { content: '   ' } });
      assert.equal(empty.status, 400);
    });

    test('创建密钥：返回明文，前缀与状态正确', async () => {
      const response = await callApi(routes, '/keys/create', {
        method: 'POST',
        body: { name: '测试密钥' }
      });
      assert.equal(response.status, 200);
      activeToken = response.payload.token;
      assert.ok(activeToken.startsWith(KEY_TOKEN_PREFIX), '密钥应以 lwk_ 开头');
      assert.ok(String(response.payload.key.prefix).startsWith(KEY_TOKEN_PREFIX));
      assert.equal(response.payload.key.status, 'active');
      assert.ok(!JSON.stringify(response.payload.key).includes(activeToken.slice(KEY_TOKEN_PREFIX.length)), '密钥对象不应包含明文');
      state = response.payload.state;
      assert.equal(state.keys.length, 1);
    });

    test('密钥可反复复制：reveal 接口始终返回同一完整密钥', async () => {
      const keyId = state.keys.find((item) => item.name === '测试密钥')?.id;
      assert.ok(keyId, '应能拿到刚创建的密钥');
      const first = await callApi(routes, '/keys/reveal', { method: 'POST', body: { id: keyId } });
      assert.equal(first.status, 200);
      assert.equal(first.payload.token, activeToken);
      const second = await callApi(routes, '/keys/reveal', { method: 'POST', body: { id: keyId } });
      assert.equal(second.status, 200);
      assert.equal(second.payload.token, activeToken);
      const missing = await callApi(routes, '/keys/reveal', { method: 'POST', body: { id: 'key_missing' } });
      assert.equal(missing.status, 404);
    });

    test('密钥重名被拒绝', async () => {
      const response = await callApi(routes, '/keys/create', {
        method: 'POST',
        body: { name: '测试密钥' }
      });
      assert.equal(response.status, 409);
      assert.match(response.payload.error.message, /同名/);
    });

    test('生效时间在未来的密钥：未生效且被 MCP 拒绝', async () => {
      const response = await callApi(routes, '/keys/create', {
        method: 'POST',
        body: { name: '待生效密钥', effectiveAt: minutesFromNow(30) }
      });
      assert.equal(response.status, 200);
      pendingToken = response.payload.token;
      assert.equal(response.payload.key.status, 'pending');

      const denied = await callMcp(webResources, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { token: pendingToken });
      assert.equal(denied.status, 401);
      assert.match(denied.payload.error.message, /尚未到生效时间/);
    });

    test('已过期的密钥：状态为已过期且被拒绝', async () => {
      const response = await callApi(routes, '/keys/create', {
        method: 'POST',
        body: {
          name: '过期密钥',
          effectiveAt: minutesFromNow(-120),
          expiresAt: minutesFromNow(-60)
        }
      });
      assert.equal(response.status, 200);
      expiredToken = response.payload.token;
      assert.equal(response.payload.key.status, 'expired');

      const denied = await callMcp(webResources, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, { token: expiredToken });
      assert.equal(denied.status, 401);
      assert.match(denied.payload.error.message, /已过期/);
    });

    test('没有密钥 / 错误密钥：MCP 一律拒绝', async () => {
      const missing = await callMcp(webResources, { jsonrpc: '2.0', id: 3, method: 'tools/list' });
      assert.equal(missing.status, 401);
      assert.match(missing.payload.error.message, /缺少 API Key/);

      const wrong = await callMcp(webResources, { jsonrpc: '2.0', id: 4, method: 'tools/list' }, { token: 'lwk_not-a-real-key' });
      assert.equal(wrong.status, 401);
      assert.match(wrong.payload.error.message, /无效/);
    });

    test('接入模型（本机模拟平台）并测试连接', async () => {
      const created = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: {
          name: '本地模拟平台',
          baseUrl: mock.baseUrl,
          model: 'mock-model',
          apiKey: 'sk-selftest'
        }
      });
      assert.equal(created.status, 200);
      providerId = created.payload.provider.id;
      assert.ok(providerId);
      assert.equal(created.payload.provider.maskedKey, '****test');

      const tested = await callApi(routes, '/providers/test', { method: 'POST', body: { id: providerId } });
      assert.equal(tested.status, 200);
      assert.equal(tested.payload.ok, true);
      assert.equal(tested.payload.reply, 'OK');
      assert.equal(tested.payload.usage.totalTokens, 26);
      assert.equal(tested.payload.usage.estimated, false);
      state = tested.payload.state;
      assert.equal(state.providers[0].lastTest.ok, true);
      assert.ok(state.stats.recentCalls.some((call) => call.source === 'test' && call.ok));
    });

    test('四类能力：视觉/语音/向量模型可接入，界面试跑接口可调用', async () => {
      const vision = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: { name: '模拟视觉', kind: 'vision', baseUrl: mock.baseUrl, model: 'mock-vl', apiKey: 'sk-selftest' }
      });
      const audio = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: { name: '模拟语音', kind: 'audio', baseUrl: mock.baseUrl, model: 'whisper-1', apiKey: 'sk-selftest' }
      });
      const embedding = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: { name: '模拟向量', kind: 'embedding', baseUrl: mock.baseUrl, model: 'mock-embedding', apiKey: 'sk-selftest' }
      });
      assert.equal(vision.status, 200);
      assert.equal(audio.status, 200);
      assert.equal(embedding.status, 200);
      assert.equal(vision.payload.provider.kind, 'vision');
      kindIds = {
        vision: vision.payload.provider.id,
        audio: audio.payload.provider.id,
        embedding: embedding.payload.provider.id
      };
      state = embedding.payload.state;
      assert.deepEqual(state.kinds.map((item) => item.id), ['text', 'vision', 'audio', 'embedding']);
      assert.equal(state.kinds.find((item) => item.id === 'vision').count, 1);

      const invalid = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: { name: '乱写类型', kind: 'video', baseUrl: mock.baseUrl, model: 'x', apiKey: 'sk-selftest' }
      });
      assert.equal(invalid.status, 400);
      assert.match(invalid.payload.error.message, /能力类型/);

      const visionRun = await callApi(routes, '/vision', {
        method: 'POST',
        body: { prompt: '这张图是什么颜色？', imageUrl: 'data:image/png;base64,AAAA' }
      });
      assert.equal(visionRun.status, 200);
      assert.equal(visionRun.payload.text, 'OK');
      assert.equal(visionRun.payload.kind ?? 'vision', 'vision');

      const audioRun = await callApi(routes, '/transcribe', {
        method: 'POST',
        body: { audioBase64: Buffer.from('RIFF').toString('base64'), filename: 'probe.wav' }
      });
      assert.equal(audioRun.status, 200);
      assert.match(audioRun.payload.text, /测试音频/);
      assert.equal(audioRun.payload.audioSeconds, 1.2);

      const embedRun = await callApi(routes, '/embed', { method: 'POST', body: { input: '你好' } });
      assert.equal(embedRun.status, 200);
      assert.equal(embedRun.payload.dimensions, 3);
      assert.equal(embedRun.payload.count, 1);
      assert.equal(embedRun.payload.preview.length, 3);

      const chatRun = await callApi(routes, '/chat', { method: 'POST', body: { prompt: '请回复 OK' } });
      assert.equal(chatRun.status, 200);
      assert.equal(chatRun.payload.text, 'OK');

      const calls = await callApi(routes, '/calls?range=all&kind=embedding&limit=10');
      assert.equal(calls.status, 200);
      assert.ok(calls.payload.calls.length > 0);
      assert.ok(calls.payload.calls.every((call) => call.kind === 'embedding'));
      assert.ok(calls.payload.calls.some((call) => call.source === 'ui' && call.ok));
    });

    test('MCP 握手与工具清单', async () => {
      const init = await callMcp(
        webResources,
        { jsonrpc: '2.0', id: 5, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'selftest', version: '1.0' } } },
        { token: activeToken }
      );
      assert.equal(init.status, 200);
      assert.equal(init.payload.result.protocolVersion, '2025-03-26');
      assert.equal(init.payload.result.serverInfo.name, 'llm-workbench');

      const list = await callMcp(webResources, { jsonrpc: '2.0', id: 6, method: 'tools/list' }, { token: activeToken });
      const names = list.payload.result.tools.map((tool) => tool.name).sort();
      assert.deepEqual(names, ['llm_chat', 'llm_embed', 'llm_list_models', 'llm_transcribe', 'llm_vision']);
    });

    test('MCP 调用模型：返回回复与真实 token 用量，并写入记录', async () => {
      const chat = await callMcp(
        webResources,
        {
          jsonrpc: '2.0',
          id: 7,
          method: 'tools/call',
          params: { name: 'llm_chat', arguments: { messages: [{ role: 'user', content: '请回复 OK' }] } }
        },
        { token: activeToken }
      );
      assert.equal(chat.status, 200, JSON.stringify(chat.payload));
      assert.equal(chat.payload.result.isError, false);
      assert.equal(chat.payload.result.content[0].text, 'OK');
      assert.equal(chat.payload.result.usage.totalTokens, 26);

      const stateResponse = await callApi(routes, '/state');
      state = stateResponse.payload;
      const mcpCalls = state.stats.recentCalls.filter((call) => call.source === 'mcp' && call.ok);
      assert.ok(mcpCalls.length >= 1, '应记录 MCP 成功调用');
      assert.equal(mcpCalls[0].keyName, '测试密钥');
      assert.equal(mcpCalls[0].promptTokens, 17);
      assert.equal(mcpCalls[0].totalTokens, 26);
      const usedKey = state.keys.find((key) => key.name === '测试密钥');
      assert.equal(usedKey.usageCount, 1);
      assert.ok(usedKey.lastUsedAt);
    });

    test('MCP 四类工具：视觉/语音/向量都能调用并记录', async () => {
      const vision = await callMcp(
        webResources,
        {
          jsonrpc: '2.0',
          id: 21,
          method: 'tools/call',
          params: {
            name: 'llm_vision',
            arguments: { provider: kindIds.vision, prompt: '这是什么颜色？', image_url: 'data:image/png;base64,AAAA' }
          }
        },
        { token: activeToken }
      );
      assert.equal(vision.payload.result.isError, false);
      assert.equal(vision.payload.result.content[0].text, 'OK');

      const transcribe = await callMcp(
        webResources,
        {
          jsonrpc: '2.0',
          id: 22,
          method: 'tools/call',
          params: {
            name: 'llm_transcribe',
            arguments: { provider: kindIds.audio, audio_base64: Buffer.from('RIFF').toString('base64') }
          }
        },
        { token: activeToken }
      );
      assert.equal(transcribe.payload.result.isError, false);
      assert.match(transcribe.payload.result.content[0].text, /测试音频/);

      const embed = await callMcp(
        webResources,
        {
          jsonrpc: '2.0',
          id: 23,
          method: 'tools/call',
          params: { name: 'llm_embed', arguments: { provider: kindIds.embedding, input: ['甲', '乙'] } }
        },
        { token: activeToken }
      );
      assert.equal(embed.payload.result.isError, false);
      const embedPayload = JSON.parse(embed.payload.result.content[0].text);
      assert.equal(embedPayload.dimensions, 3);
      assert.equal(embedPayload.count, 2);

      const models = await callMcp(
        webResources,
        { jsonrpc: '2.0', id: 24, method: 'tools/call', params: { name: 'llm_list_models', arguments: {} } },
        { token: activeToken }
      );
      const modelList = JSON.parse(models.payload.result.content[0].text);
      assert.ok(modelList.models.some((item) => item.kind === 'audio' && item.kindLabel === '语音'));
      assert.ok(modelList.models.some((item) => item.kind === 'vision' && item.kindLabel === '视觉'));
      assert.ok(modelList.models.some((item) => item.kind === 'embedding'));

      const stateResponse = await callApi(routes, '/state');
      state = stateResponse.payload;
      assert.ok(state.stats.recentCalls.some((call) => call.source === 'mcp' && call.kind === 'embedding' && call.ok));
      assert.ok(state.stats.kindCounts.vision >= 1);
    });

    test('平台未返回 usage 时按估算记录并标注', async () => {
      const created = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: { name: '估算模型', baseUrl: mock.baseUrl, model: 'no-usage-model', apiKey: 'sk-selftest' }
      });
      assert.equal(created.status, 200);
      estimateProviderId = created.payload.provider.id;

      const chat = await callMcp(
        webResources,
        { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'llm_chat', arguments: { provider: '估算模型', prompt: '你好，帮我估算 token' } } },
        { token: activeToken }
      );
      assert.equal(chat.payload.result.isError, false);
      assert.equal(chat.payload.result.usage.estimated, true);
      assert.ok(chat.payload.result.usage.totalTokens >= 1);
    });

    test('停用密钥后立即被拒绝，启用后恢复', async () => {
      const keyRow = state.keys.find((key) => key.name === '测试密钥');
      const toggled = await callApi(routes, '/keys/toggle', { method: 'POST', body: { id: keyRow.id, enabled: false } });
      assert.equal(toggled.status, 200);
      assert.equal(toggled.payload.key.status, 'disabled');

      const denied = await callMcp(webResources, { jsonrpc: '2.0', id: 9, method: 'tools/list' }, { token: activeToken });
      assert.equal(denied.status, 401);
      assert.match(denied.payload.error.message, /已停用/);

      const restored = await callApi(routes, '/keys/toggle', { method: 'POST', body: { id: keyRow.id, enabled: true } });
      assert.equal(restored.status, 200);
      assert.equal(restored.payload.key.status, 'active');
      const allowed = await callMcp(webResources, { jsonrpc: '2.0', id: 10, method: 'tools/list' }, { token: activeToken });
      assert.equal(allowed.status, 200);
    });

    test('平台不可达时失败被记录', async () => {
      const created = await callApi(routes, '/providers/upsert', {
        method: 'POST',
        body: { name: '不可达平台', baseUrl: 'http://127.0.0.1:1/v1', model: 'broken-model', apiKey: 'sk-x' }
      });
      assert.equal(created.status, 200);
      const tested = await callApi(routes, '/providers/test', { method: 'POST', body: { id: created.payload.provider.id } });
      assert.equal(tested.status, 200);
      assert.equal(tested.payload.ok, false);
      assert.match(tested.payload.error.message, /无法连接|超时/);

      const failed = await callApi(routes, '/calls?range=all&status=failed&limit=50');
      assert.equal(failed.status, 200);
      assert.ok(failed.payload.calls.some((call) => call.providerName === '不可达平台'));
      await callApi(routes, '/providers/delete', { method: 'POST', body: { id: created.payload.provider.id } });
    });

    test('调用记录可按范围、密钥与结果筛选', async () => {
      const all = await callApi(routes, '/calls?range=all&limit=100');
      assert.ok(all.payload.calls.length >= 4);

      const byKey = await callApi(routes, `/calls?range=all&keyId=${encodeURIComponent(state.keys[0].id)}&limit=100`);
      assert.ok(byKey.payload.calls.every((call) => call.keyId === state.keys[0].id));

      const failed = await callApi(routes, '/calls?range=all&status=failed&limit=100');
      assert.ok(failed.payload.calls.every((call) => call.ok === false));
      assert.ok(failed.payload.calls.some((call) => call.errorCode === 'key_not_effective'));
    });

    test('调用记录支持分页查询并返回总数与总页数', async () => {
      const all = await callApi(routes, '/calls?range=all&pageSize=100');
      assert.equal(all.status, 200);
      assert.ok(all.payload.total >= 4);
      assert.equal(all.payload.page, 1);
      assert.equal(all.payload.pageSize, 100);
      assert.ok(all.payload.totalTokens >= 0);

      const first = await callApi(routes, '/calls?range=all&pageSize=2&page=1');
      assert.equal(first.status, 200);
      assert.equal(first.payload.page, 1);
      assert.equal(first.payload.pageSize, 2);
      assert.equal(first.payload.calls.length, Math.min(2, first.payload.total));
      assert.equal(first.payload.totalPages, Math.ceil(first.payload.total / 2));
      assert.equal(first.payload.totalTokens, all.payload.totalTokens);

      if (first.payload.total > 2) {
        const second = await callApi(routes, '/calls?range=all&pageSize=2&page=2');
        assert.equal(second.payload.page, 2);
        assert.ok(second.payload.calls.length >= 1);
        const firstIds = first.payload.calls.map((call) => call.id);
        assert.ok(second.payload.calls.every((call) => !firstIds.includes(call.id)), '第二页记录应与第一页不重复');
      }

      const clamped = await callApi(routes, '/calls?range=all&pageSize=2&page=999');
      assert.equal(clamped.payload.page, clamped.payload.totalPages);
      assert.equal(clamped.payload.pageSize, 2);

      const failedPaged = await callApi(routes, '/calls?range=all&status=failed&pageSize=1&page=1');
      assert.equal(failedPaged.status, 200);
      assert.ok(failedPaged.payload.calls.every((call) => call.ok === false));
      assert.equal(failedPaged.payload.calls.length, Math.min(1, failedPaged.payload.total));
    });

    test('数据写入 SQLite：密钥保留明文，模型保留平台密钥', async () => {
      const readRows = (table) => {
        const db = new DatabaseSync(join(root, 'llm-workbench.sqlite'));
        try {
          return db
            .prepare(`SELECT data FROM ${table} ORDER BY position ASC`)
            .all()
            .map((row) => JSON.parse(row.data));
        } finally {
          db.close();
        }
      };
      const providers = readRows('providers');
      const keys = readRows('keys');
      const calls = readRows('calls');
      assert.ok(keys.some((row) => row.token === activeToken), '数据库应保存完整 API Key 以便再次复制');
      assert.ok(keys.some((row) => row.token === pendingToken));
      assert.ok(keys.some((row) => row.token === expiredToken));
      assert.ok(keys.every((row) => typeof row.hash === 'string' && row.hash.length === 64));
      assert.ok(providers.some((row) => row.apiKey === 'sk-selftest'));
      assert.ok(calls.length >= 4, '调用记录应写入 SQLite 数据库');
    });

    test('旧版 state.json 自动迁移到 SQLite', async () => {
      const legacyRoot = await mkdtemp(join(tmpdir(), 'llm-workbench-legacy-'));
      try {
        const legacy = {
          version: 1,
          providers: [
            {
              id: 'mdl_legacy',
              name: '旧版模型',
              kind: 'text',
              baseUrl: 'https://api.example.com/v1',
              model: 'deepseek-chat',
              apiKey: 'sk-legacy',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              lastTest: null
            }
          ],
          keys: [
            {
              id: 'key_legacy',
              name: '旧版密钥',
              prefix: 'lwk_abcdef',
              hash: '0'.repeat(64),
              token: 'lwk_legacy-token',
              createdAt: '2026-01-01T00:00:00.000Z',
              effectiveAt: '2026-01-01T00:00:00.000Z',
              expiresAt: null,
              enabled: true,
              lastUsedAt: null,
              usageCount: 3
            }
          ],
          calls: [],
          updatedAt: '2026-01-02T00:00:00.000Z'
        };
        await writeFile(join(legacyRoot, 'state.json'), JSON.stringify(legacy), 'utf8');
        const store = await Store.open(legacyRoot);
        assert.equal(store.providers()[0].name, '旧版模型');
        assert.equal(store.keyById('key_legacy').token, 'lwk_legacy-token');
        assert.ok(typeof store.skill().content === 'string' && store.skill().content.length > 100);

        const db = new DatabaseSync(join(legacyRoot, 'llm-workbench.sqlite'));
        try {
          const rows = db.prepare('SELECT data FROM providers ORDER BY position ASC').all().map((row) => JSON.parse(row.data));
          assert.equal(rows[0].name, '旧版模型');
        } finally {
          db.close();
        }
      } finally {
        await rm(legacyRoot, { recursive: true, force: true });
      }
    });

    test('密钥状态计算：待生效 / 已过期 / 停用', async () => {
      const now = Date.now();
      assert.equal(keyStatusOf({ enabled: true, effectiveAt: new Date(now + 60000).toISOString() }), 'pending');
      assert.equal(keyStatusOf({ enabled: true, effectiveAt: new Date(now - 120000).toISOString(), expiresAt: new Date(now - 60000).toISOString() }), 'expired');
      assert.equal(keyStatusOf({ enabled: true, effectiveAt: new Date(now - 60000).toISOString() }), 'active');
      assert.equal(keyStatusOf({ enabled: false, effectiveAt: new Date(now - 60000).toISOString() }), 'disabled');
    });

    test('token 估算：中文与英文都能给出合理结果', async () => {
      assert.ok(estimateTokens('你好，世界') >= 3);
      assert.ok(estimateTokens('hello world') >= 2);
      assert.equal(estimateTokens(''), 0);
      assert.ok(estimateTokens('你好') > estimateTokens('hi'));
    });

    test('模型参数校验：地址与密钥必填', async () => {
      const badUrl = await callApi(routes, '/providers/upsert', { method: 'POST', body: { name: '坏地址', baseUrl: 'ftp://x', model: 'm', apiKey: 'k' } });
      assert.equal(badUrl.status, 400);
      const noKey = await callApi(routes, '/providers/upsert', { method: 'POST', body: { name: '缺密钥', baseUrl: 'https://api.example.com/v1', model: 'm' } });
      assert.equal(noKey.status, 400);
      assert.match(noKey.payload.error.message, /平台密钥/);
    });

    test('数据目录不可用时返回 503，插件本身仍加载成功', async () => {
      brokenDir = await mkdtemp(join(tmpdir(), 'llm-workbench-broken-'));
      const blocked = join(brokenDir, 'not-a-dir');
      await writeFile(blocked, 'x', 'utf8');
      const broken = makeHarness(API_BASE);
      apply(broken.ctx, { root: blocked });

      const state = await callApi(broken.routes, '/state');
      assert.equal(state.status, 503);
      assert.match(state.payload.error.message, /数据目录不可用/);

      const mcp = await callMcp(broken.webResources, { jsonrpc: '2.0', id: 11, method: 'tools/list' });
      assert.equal(mcp.status, 503);
      assert.match(mcp.payload.error.message, /数据目录不可用/);
    });

    test('对外开放接口：/open/llm-workbench/* 使用 API Key 鉴权并记录为 http 调用', async () => {
      const denied = await callOpen(webResources, '/open/llm-workbench/list-models', { method: 'GET' });
      assert.equal(denied.status, 401);
      assert.match(denied.payload.error.message, /缺少 API Key/);

      const wrong = await callOpen(webResources, '/open/llm-workbench/list-models', { method: 'GET', token: 'lwk_wrong' });
      assert.equal(wrong.status, 401);
      assert.match(wrong.payload.error.message, /无效/);

      const models = await callOpen(webResources, '/open/llm-workbench/list-models', { method: 'GET', token: activeToken });
      assert.equal(models.status, 200);
      assert.equal(models.payload.ok, true);
      assert.ok(models.payload.models.some((item) => item.kind === 'vision'));
      assert.ok(models.payload.endpoints.some((item) => item.slug === 'chat'));

      const chat = await callOpen(webResources, '/open/llm-workbench/chat', {
        method: 'POST',
        token: activeToken,
        body: { provider: '本地模拟平台', prompt: '请回复 OK' }
      });
      assert.equal(chat.status, 200, JSON.stringify(chat.payload));
      assert.equal(chat.payload.ok, true);
      assert.equal(chat.payload.text, 'OK');
      assert.equal(chat.payload.usage.totalTokens, 26);

      const vision = await callOpen(webResources, '/open/llm-workbench/vision', {
        method: 'POST',
        token: activeToken,
        body: { image_url: 'data:image/png;base64,AAAA', prompt: '这是什么？' }
      });
      assert.equal(vision.status, 200);
      assert.equal(vision.payload.text, 'OK');

      const embed = await callOpen(webResources, '/open/llm-workbench/embed', {
        method: 'POST',
        token: activeToken,
        body: { input: ['甲', '乙'] }
      });
      assert.equal(embed.status, 200);
      assert.equal(embed.payload.count, 2);

      const stateResponse = await callApi(routes, '/state');
      state = stateResponse.payload;
      assert.ok(state.stats.recentCalls.some((call) => call.source === 'http' && call.kind === 'embedding' && call.ok));
    });

    test('调用记录保存提问与回复内容', async () => {
      const all = await callApi(routes, '/calls?range=all&pageSize=100');
      const list = all.payload.calls;
      const uiChat = list.find((call) => call.source === 'ui' && call.kind === 'text' && call.ok && call.prompt && call.reply);
      assert.ok(uiChat, '界面试跑调用应保存提问与回复');
      assert.ok(uiChat.prompt.includes('请回复 OK'), `提问应包含用户输入：${uiChat.prompt}`);
      assert.equal(uiChat.reply, 'OK');
      const uiVision = list.find((call) => call.source === 'ui' && call.kind === 'vision' && call.ok);
      assert.ok(uiVision && uiVision.prompt.includes('这张图是什么颜色？'), '视觉调用应保存提示词');
      assert.ok(!uiVision.prompt.includes('AAAA'), 'base64 图片不应原文入库');
      const uiEmbed = list.find((call) => call.source === 'ui' && call.kind === 'embedding' && call.ok);
      assert.ok(uiEmbed && uiEmbed.prompt.includes('你好'), '向量调用应保存输入文本');
      const mcpChat = list.find((call) => call.source === 'mcp' && call.kind === 'text' && call.ok && call.prompt.includes('请回复 OK'));
      assert.ok(mcpChat && mcpChat.reply === 'OK', 'MCP 调用应保存问答');
      const openChat = list.find((call) => call.source === 'http' && call.kind === 'text' && call.ok);
      assert.ok(openChat && openChat.prompt.includes('请回复 OK') && openChat.reply === 'OK', '开放接口调用应保存问答');
      const testCall = list.find((call) => call.source === 'test' && call.ok);
      assert.ok(testCall && testCall.prompt && testCall.reply, '模型测试应保存问答');
    });

    test('清空调用日志：删除全部记录但保留密钥与模型', async () => {
      const before = await callApi(routes, '/calls?range=all&pageSize=1');
      assert.ok(before.payload.total > 0, '清空前应有调用记录');
      const cleared = await callApi(routes, '/calls/clear', { method: 'POST' });
      assert.equal(cleared.status, 200);
      assert.ok(cleared.payload.cleared > 0);
      const after = await callApi(routes, '/calls?range=all&pageSize=100');
      assert.equal(after.payload.total, 0);
      assert.deepEqual(after.payload.calls, []);
      assert.equal(cleared.payload.state.stats.totalCalls, 0);
      assert.ok(cleared.payload.state.keys.length > 0, '清空日志不应删除密钥');
      assert.ok(cleared.payload.state.providers.length > 0, '清空日志不应删除模型接入');
      const again = await callApi(routes, '/calls/clear', { method: 'POST' });
      assert.equal(again.payload.cleared, 0);
    });

    test('删除模型与密钥后状态同步', async () => {
      const deleted = await callApi(routes, '/providers/delete', { method: 'POST', body: { id: estimateProviderId } });
      assert.equal(deleted.status, 200);
      assert.ok(deleted.payload.state.providers.every((provider) => provider.id !== estimateProviderId));

      const key = deleted.payload.state.keys.find((item) => item.name === '过期密钥');
      const removed = await callApi(routes, '/keys/delete', { method: 'POST', body: { id: key.id } });
      assert.equal(removed.status, 200);
      assert.ok(removed.payload.state.keys.every((item) => item.name !== '过期密钥'));
    });

    for (const entry of cases) {
      try {
        await entry.fn();
        passed += 1;
        console.log(`  PASS  ${entry.name}`);
      } catch (error) {
        failures.push({ name: entry.name, error });
        console.log(`  FAIL  ${entry.name}\n        ${error?.message ?? error}`);
      }
    }
  } finally {
    if (mock) await new Promise((resolve) => mock.server.close(resolve));
    if (root) await rm(root, { recursive: true, force: true });
    if (brokenDir) await rm(brokenDir, { recursive: true, force: true });
  }

  const total = passed + failures.length;
  console.log('');
  console.log(`自测结果：${passed}/${total} 通过`);
  if (failures.length) {
    process.exitCode = 1;
    for (const failure of failures) {
      console.error(`\n[失败] ${failure.name}\n${failure.error?.stack ?? failure.error}`);
    }
  }
}

main().catch((error) => {
  console.error('自测异常终止：', error);
  process.exitCode = 1;
});
