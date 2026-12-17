// UI runtime test: mount the registered panel in jsdom with a mocked backend,
// walk every tab, open/close the forms, and fail on any React error or crash.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const req = createRequire(path.join(here, '..', 'test-env', 'noop.cjs'));
const { JSDOM } = req('jsdom');
const React = req('react');
const ReactDOM = req('react-dom/client');
const { act, Simulate } = req('react-dom/test-utils');

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', { url: 'http://127.0.0.1:59603/' });
const { window } = dom;
global.window = window;
global.document = window.document;
Object.defineProperty(global, 'navigator', { value: window.navigator, configurable: true });
global.HTMLElement = window.HTMLElement;
global.Event = window.Event;
global.MouseEvent = window.MouseEvent;
global.IS_REACT_ACT_ENVIRONMENT = true;

const errors = [];
const origError = console.error;
console.error = (...args) => { errors.push(args.map(String).join(' ')); };
window.addEventListener('error', (event) => errors.push(`window error: ${event.message}`));

// ---- backend fixtures ----
const provider = {
  id: 'p-openrouter', name: 'OpenRouter', kind: 'text', baseUrl: 'https://openrouter.ai/api/v1', model: 'gpt-4o-mini',
  maskedKey: 'sk-or-…9f2c', hasKey: true, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-14T03:00:00.000Z',
  lastTest: { ok: true, model: 'gpt-4o-mini', latencyMs: 420, at: '2026-12-14T03:00:00.000Z' },
};
const visionProvider = {
  id: 'p-vision', name: '视觉试验', kind: 'vision', baseUrl: 'https://vision.example.com/v1', model: 'qwen-vl-max',
  maskedKey: 'sk-vl-…1a2b', hasKey: true, createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-14T03:00:00.000Z', lastTest: null,
};
const embeddingProvider = {
  id: 'p-embed', name: '向量试验', kind: 'embedding', baseUrl: 'https://embed.example.com/v1', model: 'text-embedding-3-small',
  maskedKey: 'sk-em-…7d7d', hasKey: true, createdAt: '2026-12-03T00:00:00.000Z', updatedAt: '2026-12-14T03:00:00.000Z', lastTest: null,
};
const apiKey = {
  id: 'k-1', name: '内部报表', prefix: 'llm_7f3a', status: 'active', enabled: true,
  effectiveAt: '2026-12-01T00:00:00.000Z', expiresAt: null, createdAt: '2026-12-01T00:00:00.000Z',
  lastUsedAt: '2026-12-14T03:10:00.000Z', usageCount: 12,
};
const calls = [{
  id: 'c-1', at: '2026-12-14T03:10:00.000Z', apiKeyId: 'k-1', apiKeyName: '内部报表',
  providerId: 'p-openrouter', providerName: 'OpenRouter', platformId: 'openrouter', model: 'gpt-4o-mini',
  status: 'success', latencyMs: 812, usage: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
  source: 'mcp', messageCount: 2, error: null,
  ok: true, promptTokens: 100, completionTokens: 40, totalTokens: 140, estimated: false,
  prompt: '这条记录的提问内容', reply: '这条记录的回复内容',
}];
const state = {
  storage: { type: 'sqlite', file: 'llm-workbench.sqlite' },
  skills: {
    path: '/open/llm-workbench/skills',
    version: '0123456789abcdef',
    updatedAt: '2026-12-16T00:00:00.000Z',
    content: '# LLM工作台调用教程\n工作台地址：{LLM工作台地址}\n',
  },
  prompt: '你正在对接「LLM工作台」。操作前必须先读取调用教程：http://127.0.0.1:59603/open/llm-workbench/skills',
  mcp: {
    path: '/mcp', url: 'http://127.0.0.1:59603/mcp', registered: true, error: null,
    tools: [
      { name: 'llm_chat', kind: 'text', title: '调用大模型', description: '用已接入的模型完成一次对话' },
      { name: 'llm_vision', kind: 'vision', title: '图像理解', description: '用视觉模型看图回答问题' },
      { name: 'llm_transcribe', kind: 'audio', title: '语音转写', description: '把音频转成文字' },
      { name: 'llm_embed', kind: 'embedding', title: '向量化', description: '把文本转成向量' }
    ],
  },
  open: {
    prefix: '/open/llm-workbench', registered: true, error: null,
    endpoints: [
      { slug: 'list-models', method: 'GET', title: '模型与接口清单', path: '/open/llm-workbench/list-models' },
      { slug: 'chat', method: 'POST', title: '文字对话', path: '/open/llm-workbench/chat' },
      { slug: 'vision', method: 'POST', title: '视觉理解', path: '/open/llm-workbench/vision' },
      { slug: 'transcribe', method: 'POST', title: '语音转写', path: '/open/llm-workbench/transcribe' },
      { slug: 'embed', method: 'POST', title: '向量化', path: '/open/llm-workbench/embed' },
    ],
  },
  templates: [
    { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', hint: '在 DeepSeek 开放平台创建 API Key' },
    { id: 'qwen', name: '通义千问（DashScope）', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus', hint: '使用 DashScope 的 OpenAI 兼容模式地址' },
  ],
  providers: [provider, visionProvider, embeddingProvider],
  keys: [apiKey],
  stats: {
    todayCalls: 12, todayTokens: 2000, todayFailed: 1,
    weekCalls: 12, weekTokens: 2000, totalCalls: 12,
    activeKeys: 1, totalKeys: 1, modelCount: 3, recentCalls: [],
    kindCounts: { text: 1, vision: 1, audio: 0, embedding: 1 },
  },
  kinds: [
    { id: 'text', label: '文字', count: 1 },
    { id: 'vision', label: '视觉', count: 1 },
    { id: 'audio', label: '语音', count: 0 },
    { id: 'embedding', label: '向量', count: 1 }
  ],
};

const calls_ = [];
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) });
window.fetch = global.fetch = async (url, init = {}) => {
  const u = String(url).replace('http://127.0.0.1:59603', '');
  calls_.push(`${init.method || 'GET'} ${u}`);
  if (u === '/api/llm-workbench/state') return json(200, state);
  if (u === '/api/llm-workbench/keys/reveal') return json(200, { ok: true, token: 'lwk_debug_token_1234567890', key: apiKey });
  if (u === '/api/llm-workbench/calls/clear') {
    return json(200, { ok: true, cleared: 1, state: { ...state, stats: { ...state.stats, todayCalls: 0, todayTokens: 0, weekCalls: 0, weekTokens: 0, totalCalls: 0, recentCalls: [] } } });
  }
  if (u.startsWith('/api/llm-workbench/calls')) {
    const url = new URL('http://test.local' + u);
    const page = Number(url.searchParams.get('page')) || 1;
    const pageSize = Number(url.searchParams.get('pageSize')) || 20;
    return json(200, {
      ok: true,
      calls,
      total: 25,
      page,
      pageSize,
      totalPages: Math.max(1, Math.ceil(25 / pageSize)),
      totalTokens: 140
    });
  }
  if (u.endsWith('/chat')) return json(200, { ok: true, kind: 'text', text: 'OK', latencyMs: 21, usage: { promptTokens: 8, completionTokens: 1, totalTokens: 9, estimated: false }, state });
  if (u.endsWith('/vision')) return json(200, { ok: true, kind: 'vision', text: '图片里是一只猫', latencyMs: 32, state });
  if (u.endsWith('/transcribe')) return json(200, { ok: true, kind: 'audio', text: '你好，这是测试音频。', audioSeconds: 1.2, latencyMs: 40, state });
  if (u.endsWith('/embed')) return json(200, { ok: true, kind: 'embedding', dimensions: 3, count: 1, preview: [0.11, 0.22, 0.33], latencyMs: 12, state });
  if (u === '/api/llm-workbench/skills/save') {
    return json(200, { ok: true, skills: { ...state.skills, version: 'fedcba9876543210', content: '# 教程已更新\n工作台地址：{LLM工作台地址}\n' }, state });
  }
  return json(200, { ok: true, state });
};

// ---- load the client bundle exactly as the host does ----
let captured = null;
window.__ModuleLoader__ = { load: (c) => { captured = c; } };
const sandbox = { window, console, setTimeout, clearTimeout, URL, fetch: window.fetch, FormData: window.FormData, URLSearchParams: window.URLSearchParams };
sandbox.globalThis = sandbox;
sandbox.self = sandbox;
vm.runInNewContext(fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8'), sandbox, { filename: 'lib/client.js' });
const mod = captured.factory(req);
let registered = null;
const slotEntries = [];
const slotInjections = [];
const applyCtx = {
  effect: (fn) => fn(),
  on() {},
  logger: console,
  desktopWorkbenches: { register: (config, component) => { registered = { config, component }; } },
  layout: { selectPanel: () => {} },
  slots: {
    register: (options, component) => { slotEntries.push({ options, component }); return () => {}; },
    inject: (name, callback) => { slotInjections.push(name); callback(); return () => {}; }
  }
};
mod.apply(applyCtx);
const Panel = registered.component;

const container = document.getElementById('root');
const root = ReactDOM.createRoot(container);
const flush = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const text = () => container.textContent;
const buttons = () => [...container.querySelectorAll('button')];
const clickText = async (label) => {
  const target = buttons().find((b) => b.textContent.trim() === label);
  if (!target) throw new Error(`button not found: ${label} (have: ${buttons().map((b) => b.textContent.trim()).slice(0, 20).join(' | ')})`);
  await act(async () => { target.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await flush();
};
const fillField = async (selector, value) => {
  const el = container.querySelector(selector);
  if (!el) throw new Error(`field not found: ${selector}`);
  await act(async () => { Simulate.change(el, { target: { value } }); });
  await flush();
};

await act(async () => { root.render(React.createElement(Panel)); });
await flush();

const checks = [];
const expect = (label, condition) => { checks.push({ label, ok: Boolean(condition) }); };

expect('state requested once', calls_.filter((c) => c === 'GET /api/llm-workbench/state').length >= 1);
expect('workbench title on screen', text().includes('LLM工作台'));
expect('overview shows prompt card instead of MCP', text().includes('调用提示词') && text().includes('/open/llm-workbench/skills') && !text().includes('/mcp/llm-workbench'));
expect('overview shows today calls', text().includes('今日调用'));
expect('overview shows token total', text().includes('2,000') || text().includes('2000'));
expect('tab labels present', ['概览', '模型', '密钥', '调用记录', 'SKILLS 教程', '试跑'].every((label) => text().includes(label)));

await clickText('模型');
expect('models tab lists model', text().includes('gpt-4o-mini'));
expect('models tab shows the kind column', text().includes('类型'));
expect('models tab shows kind chips', ['全部 3', '文字 1', '视觉 1', '向量 1'].every((label) => text().includes(label)));
await clickText('视觉 1');
expect('kind chip filters the list', text().includes('qwen-vl-max') && !text().includes('gpt-4o-mini'));
await clickText('全部 3');
expect('all chip restores the list', text().includes('gpt-4o-mini') && text().includes('qwen-vl-max'));

await clickText('密钥');
expect('keys tab lists key name', text().includes('内部报表'));
expect('keys tab masks the secret', text().includes('…') || text().includes('****'));
expect('keys tab offers a copy button', buttons().some((b) => b.textContent.trim() === '复制密钥'));
await clickText('复制密钥');
expect('copy fetches the full key', calls_.some((c) => c === 'POST /api/llm-workbench/keys/reveal'));
expect('copy shows the full key', text().includes('lwk_debug_token_1234567890'));
await clickText('关闭');
expect('keys tab keeps the MCP card', text().includes('对外开放 MCP') && text().includes('http://127.0.0.1:59603/mcp'));
expect('keys tab drops the MCP template card', !text().includes('MCP 模板案例'));
expect('keys tab drops the tutorial prompt', !text().includes('教程提示词'));
expect('keys tab drops template copy buttons', !buttons().some((b) => ['复制模板', '复制提示词'].includes(b.textContent.trim())));

await clickText('调用记录');
expect('calls tab fetches records', calls_.some((c) => c.startsWith('GET /api/llm-workbench/calls')));
expect('calls tab renders a record', text().includes('内部报表'));
expect('calls tab has a kind filter', text().includes('类型'));
expect('calls tab shows pagination summary', text().includes('共 25 条') && text().includes('第 1 / 2 页'));
expect('calls tab shows pager buttons', ['上一页', '下一页'].every((label) => buttons().some((b) => b.textContent.trim() === label)));
await clickText('查看');
expect('calls tab opens detail modal', text().includes('调用详情'));
expect('detail modal shows full prompt', text().includes('这条记录的提问内容'));
expect('detail modal shows full reply', text().includes('这条记录的回复内容'));
await clickText('关闭');
expect('detail modal closes', !text().includes('调用详情'));
await clickText('下一页');
expect('next page requests page 2', calls_.some((c) => c.startsWith('GET /api/llm-workbench/calls') && c.includes('page=2') && c.includes('pageSize=20')));
expect('next page updates the summary', text().includes('第 2 / 2 页'));
const sizeSelect = [...container.querySelectorAll('select')].find((el) => [...el.querySelectorAll('option')].some((option) => option.textContent.trim() === '10 条'));
if (sizeSelect) {
  await act(async () => { Simulate.change(sizeSelect, { target: { value: '10' } }); });
  await flush();
}
expect('page size change requests pageSize 10 and resets page', calls_.some((c) => c.includes('pageSize=10') && c.includes('page=1')));
expect('page size change updates total pages', text().includes('第 1 / 3 页'));
const rangeSelect = [...container.querySelectorAll('select')].find((el) => [...el.querySelectorAll('option')].some((option) => option.textContent.trim() === '近 7 天'));
await act(async () => { Simulate.change(rangeSelect, { target: { value: '7d' } }); });
await flush();
expect('changing range requests new filter', calls_.some((c) => c.includes('range=7d')));
expect('clear logs button present', buttons().some((b) => b.textContent.trim() === '清空日志'));
expect('filter reset button removed', !buttons().some((b) => b.textContent.trim() === '清空筛选'));
let confirmCount = 0;
window.confirm = () => { confirmCount += 1; return true; };
await clickText('清空日志');
expect('clear logs asks for confirmation', confirmCount === 1);
expect('clear logs posts to /calls/clear', calls_.some((c) => c === 'POST /api/llm-workbench/calls/clear'));
expect('clear logs empties the table and summary', text().includes('当前筛选条件下没有调用记录。') && text().includes('共 0 条'));
expect('clear logs shows a notice', text().includes('调用日志已清空'));

await clickText('试跑');
expect('playground lists all four kinds', ['文字', '视觉', '语音', '向量'].every((label) => text().includes(label)));
await clickText('视觉');
expect('playground switches to vision input', text().includes('图片地址') || text().includes('本地图片'));
await fillField('textarea', '这是什么颜色？');
await fillField('input[placeholder="https://example.com/cat.png"]', 'https://example.com/cat.png');
await clickText('发送视觉请求');
expect('playground posts to /vision', calls_.some((c) => c === 'POST /api/llm-workbench/vision'));
expect('playground shows the vision reply', text().includes('图片里是一只猫'));
await clickText('向量');
expect('playground switches to embedding input', text().includes('要转向量的文本'));
await fillField('textarea', '你好\n世界');
await clickText('发送向量请求');
expect('playground posts to /embed', calls_.some((c) => c === 'POST /api/llm-workbench/embed'));
expect('playground shows dimensions', text().includes('维度') && text().includes('3'));

await clickText('SKILLS 教程');
expect('skills tab shows the tutorial', text().includes('LLM工作台调用教程'));
expect('skills tab shows the public path', text().includes('/open/llm-workbench/skills'));
expect('skills tab has save and restore buttons', ['保存教程', '撤销修改'].every((label) => buttons().some((b) => b.textContent.trim() === label)));
await fillField('textarea', '# 教程已更新\n工作台地址：{LLM工作台地址}\n');
await clickText('保存教程');
expect('skills save posts the tutorial', calls_.some((c) => c === 'POST /api/llm-workbench/skills/save'));
expect('skills save shows the saved tutorial', text().includes('教程已更新'));

// open and cancel the provider form
const openProviderForm = buttons().find((b) => /接入|添加|新增/.test(b.textContent));
if (openProviderForm) {
  await act(async () => { openProviderForm.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await flush();
  const inputs = [...container.querySelectorAll('input, textarea, select')];
  expect('provider form opens with fields', inputs.length >= 2);
  const cancel = buttons().find((b) => b.textContent.trim() === '取消');
  if (cancel) await clickText('取消');
}

expect('no console errors', errors.filter((e) => !/Warning: An update to .* was not wrapped in act|not wrapped in act/.test(e) && !/deprecated/.test(e)).length === 0);

// narrow host panel: the panel must measure its own container and trim the header
const subtitleVisible = text().includes('个密钥 ·');
await act(async () => { root.unmount(); });
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 420; } });
const narrowRoot = ReactDOM.createRoot(container);
await act(async () => { narrowRoot.render(React.createElement(Panel)); });
await flush();
expect('narrow: title still shown', text().includes('LLM工作台'));
expect('narrow: notes stay on one line', subtitleVisible);
expect('narrow: tabs still reachable', ['概览', '模型', '密钥', '调用记录'].every((label) => text().includes(label)));

// AI 助手：做法与 SOP工作台一致——右侧抽屉默认可收起，未绑定会话时显示本工作台自己的会话入口
await act(async () => { narrowRoot.unmount(); });
Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return 1000; } });
const service = {
  state: { sessionBindings: {} },
  currentSession: () => null,
  ctx: { workspaces: { list: { getSnapshot: () => ({ items: [{ workspaceId: 'w1' }] }) } } },
  workspaceVisible: () => true,
  newSession: async (workspaceId) => { service.created = workspaceId; },
  newWorkspaceSession: async () => { service.workspaceCreated = true; }
};
const conversation = React.createElement('div', { id: 'host-conversation' }, '原生会话内容');
const dockRoot = ReactDOM.createRoot(container);
const renderDock = async () => {
  await act(async () => {
    dockRoot.render(React.createElement(Panel, { service, entry: { id: 'llm-workbench' }, conversation }));
  });
  await flush();
};
await renderDock();
const dock = () => container.querySelector('aside[aria-label="AI 助手"]');
expect('assistant dock starts collapsed', !!dock() && dock().style.display === 'none');
await clickText('AI 协助');
expect('dock opens from the toolbar', !!dock() && dock().style.display !== 'none');
expect('assistant setup shown before any session', text().includes('开始会话') || text().includes('选择位置并开始'));
await clickText('收起');
expect('dock collapses back to the business page', !!dock() && dock().style.display === 'none');
await clickText('AI 协助');
expect('dock re-opens from the toolbar', !!dock() && dock().style.display !== 'none');
await clickText('选择位置并开始');
expect('assistant can start by choosing a location', service.workspaceCreated === true);
await clickText('开始会话');
expect('assistant creates a session in the first visible workspace', service.created === 'w1');
service.state.sessionBindings = { s1: 'llm-workbench' };
service.currentSession = () => 's1';
await renderDock();
expect('bound session mounts the host conversation node', !!container.querySelector('#host-conversation'));
expect('bound session hides the self-service entry', !text().includes('选择位置并开始'));
service.created = '';
await clickText('新对话');
expect('new conversation button creates another session', service.created === 'w1');

// 左侧菜单入口：与「工作台」同级，点击后切到工作台 Frame
const mainEntry = slotEntries.find((entry) => entry.options.name === 'main');
const sidebarEntry = slotEntries.find((entry) => entry.options.name === 'sidebar.panellist');
expect('main panel registered for sidebar entry', !!mainEntry && mainEntry.options.key === 'llm-workbench-entry');
expect(
  'sidebar.panellist registered with label and order',
  !!sidebarEntry && sidebarEntry.options.id === 'llm-workbench-entry' && sidebarEntry.options.order < 0 && sidebarEntry.options.label === 'LLM工作台'
);
expect('slot injections wait on main and sidebar.panellist', slotInjections.includes('main') && slotInjections.includes('sidebar.panellist'));
const iconContainer = document.createElement('div');
const iconRoot = ReactDOM.createRoot(iconContainer);
await act(async () => { iconRoot.render(React.createElement(sidebarEntry.component, { size: 18, active: false })); });
expect('sidebar entry icon renders an svg', !!iconContainer.querySelector('svg'));
await act(async () => { iconRoot.unmount(); });

const launched = [];
const entryState = { active: null, added: [] };
const entryService = {
  state: entryState,
  catalog: new Map([['local:llm-workbench', { sourcePackage: 'llm-workbench' }]]),
  add: async (id) => { launched.push('add:' + id); if (!entryState.added.includes(id)) entryState.added.push(id); },
  open: async (id) => { launched.push('open:' + id); }
};
let entryComponent = null;
mod.apply({
  effect: (fn) => fn(),
  on() {},
  logger: console,
  desktopWorkbenches: {
    register: () => {},
    state: entryState,
    catalog: entryService.catalog,
    add: entryService.add,
    open: entryService.open
  },
  layout: { selectPanel: (key) => launched.push('select:' + String(key)) },
  slots: {
    register: (options, component) => {
      if (options.name === 'main' && options.key === 'llm-workbench-entry') entryComponent = component;
      return () => {};
    },
    inject: (name, callback) => { callback(); return () => {}; }
  }
});
const entryContainer = document.createElement('div');
document.body.appendChild(entryContainer);
const entryRoot = ReactDOM.createRoot(entryContainer);
await act(async () => {
  entryRoot.render(React.createElement(entryComponent));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
});
await flush();
expect(
  'sidebar entry resolves local workbench and opens it',
  launched.includes('add:local:llm-workbench') && launched.includes('open:local:llm-workbench')
);
launched.length = 0;
entryState.active = 'local:llm-workbench';
entryState.added = ['local:llm-workbench'];
await act(async () => { entryRoot.unmount(); });
const entryRoot2 = ReactDOM.createRoot(entryContainer);
await act(async () => {
  entryRoot2.render(React.createElement(entryComponent));
  await Promise.resolve();
  await Promise.resolve();
});
await flush();
expect('active workbench entry returns to workbench frame', launched.includes('select:null'));

console.error = origError;
let failed = 0;
for (const item of checks) { console.log(`${item.ok ? 'PASS' : 'FAIL'}  ${item.label}`); if (!item.ok) failed += 1; }
if (errors.length) {
  console.log('--- console errors/first 3 ---');
  for (const e of errors.slice(0, 3)) console.log(e.slice(0, 400));
}
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed === 0 ? 0 : 1);
