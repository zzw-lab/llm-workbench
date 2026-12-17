/**
 * LLM工作台 · 数据库持久化（SQLite）
 *
 * 数据保存在 dshHomePath('llm-workbench') 目录下的 llm-workbench.sqlite 内：
 *   - providers：各平台模型接入配置（平台密钥只在服务端保存，接口不回传）
 *   - keys：对外调用的 API Key（保存 sha256 哈希与明文，明文供调试时反复复制）
 *   - calls：调用记录（token 用量、耗时、成功/失败、问答内容）
 *   - skill：SKILLS 调用教程（可编辑，内容可能会变）
 *
 * 首次启动时如果数据库为空且存在旧版 state.json，会自动迁移其中的数据。
 * 写盘使用事务，并用串行队列保证并发请求不会互相覆盖。
 */
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { KINDS, normalizeKind } from './providers.js';
import { SKILLS_CONTENT } from './skills.js';

export const WORKBENCH_ID = 'llm-workbench';
export const KEY_TOKEN_PREFIX = 'lwk_';
export const MAX_CALLS = 2000;
export const CALL_LIMIT_MAX = 200;
export const CALL_PAGE_SIZE_DEFAULT = 20;
export const CALL_PAGE_SIZE_MAX = 100;
export const CALL_SOURCES = ['test', 'ui', 'mcp', 'http'];
/** 单条调用记录中提问 / 回复最多保存的字符数，避免大段内容把数据库撑爆。 */
export const MAX_CALL_TEXT_CHARS = 20000;

export const STORAGE = {
  type: 'sqlite',
  file: 'llm-workbench.sqlite'
};

const DB_FILE = STORAGE.file;
const LEGACY_STATE_FILE = 'state.json';
const STATE_VERSION = 1;

function nowIso() {
  return new Date().toISOString();
}

function fail(status, code, message) {
  throw Object.assign(new Error(message), { status, code });
}

function emptyState() {
  return {
    version: STATE_VERSION,
    providers: [],
    keys: [],
    calls: [],
    skill: { content: SKILLS_CONTENT, updatedAt: null },
    updatedAt: null
  };
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

/** 把问答内容裁剪成可入库的字符串。 */
function callText(value) {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > MAX_CALL_TEXT_CHARS ? `${text.slice(0, MAX_CALL_TEXT_CHARS)}…` : text;
}

function timeOrNull(value) {
  if (typeof value !== 'string' || !value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : time;
}

export function isIsoTime(value) {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(Date.parse(value));
}

export function hashKeyToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function createKeyToken() {
  return KEY_TOKEN_PREFIX + randomBytes(16).toString('hex');
}

export function keyPrefixOf(token) {
  const tail = String(token).slice(KEY_TOKEN_PREFIX.length);
  return KEY_TOKEN_PREFIX + tail.slice(0, 6);
}

export function newId(prefix) {
  return `${prefix}_${randomBytes(5).toString('hex')}`;
}

/** API Key 当前状态：active / pending（未生效）/ expired（已过期）/ disabled（已停用）。 */
export function keyStatusOf(key, now = Date.now()) {
  if (!key || key.enabled === false) return 'disabled';
  const start = timeOrNull(key.effectiveAt);
  if (start !== null && now < start) return 'pending';
  const end = timeOrNull(key.expiresAt);
  if (end !== null && now >= end) return 'expired';
  return 'active';
}

/** 平台密钥脱敏：只保留末四位，接口层绝不回传明文。 */
export function maskSecret(secret) {
  const text = String(secret ?? '');
  if (!text) return '';
  if (text.length <= 4) return '****';
  return `****${text.slice(-4)}`;
}

export function providerView(provider) {
  return {
    id: provider.id,
    name: provider.name,
    kind: normalizeKind(provider.kind),
    baseUrl: provider.baseUrl,
    model: provider.model,
    maskedKey: maskSecret(provider.apiKey),
    hasKey: Boolean(provider.apiKey),
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt,
    lastTest: provider.lastTest
  };
}

export function keyView(key, now = Date.now()) {
  return {
    id: key.id,
    name: key.name,
    prefix: key.prefix,
    status: keyStatusOf(key, now),
    createdAt: key.createdAt,
    effectiveAt: key.effectiveAt,
    expiresAt: key.expiresAt,
    enabled: key.enabled,
    lastUsedAt: key.lastUsedAt,
    usageCount: key.usageCount
  };
}

function normalizeLastTest(value) {
  return value && typeof value === 'object'
    ? {
        at: value.at ?? null,
        ok: value.ok === true,
        latencyMs: Number(value.latencyMs) || 0,
        message: typeof value.message === 'string' ? value.message : ''
      }
    : null;
}

function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== 'object') return state;
  state.updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : null;
  state.providers = asArray(raw.providers)
    .filter((item) => item && typeof item === 'object' && item.id)
    .map((item) => ({
      id: String(item.id),
      name: String(item.name ?? '未命名模型'),
      kind: normalizeKind(item.kind),
      baseUrl: String(item.baseUrl ?? ''),
      model: String(item.model ?? ''),
      apiKey: typeof item.apiKey === 'string' ? item.apiKey : '',
      createdAt: isIsoTime(item.createdAt) ? item.createdAt : nowIso(),
      updatedAt: isIsoTime(item.updatedAt) ? item.updatedAt : isIsoTime(item.createdAt) ? item.createdAt : nowIso(),
      lastTest: normalizeLastTest(item.lastTest)
    }));
  state.keys = asArray(raw.keys)
    .filter((item) => item && typeof item === 'object' && item.id && item.hash)
    .map((item) => ({
      id: String(item.id),
      name: String(item.name ?? '未命名密钥'),
      prefix: String(item.prefix ?? 'lwk_??????'),
      hash: String(item.hash),
      token: typeof item.token === 'string' ? item.token : '',
      createdAt: isIsoTime(item.createdAt) ? item.createdAt : nowIso(),
      effectiveAt: isIsoTime(item.effectiveAt) ? item.effectiveAt : isIsoTime(item.createdAt) ? item.createdAt : nowIso(),
      expiresAt: isIsoTime(item.expiresAt) ? item.expiresAt : null,
      enabled: item.enabled !== false,
      lastUsedAt: isIsoTime(item.lastUsedAt) ? item.lastUsedAt : null,
      usageCount: Number(item.usageCount) || 0
    }));
  state.calls = asArray(raw.calls)
    .filter((item) => item && typeof item === 'object' && item.id)
    .map((item) => ({
      id: String(item.id),
      at: isIsoTime(item.at) ? item.at : nowIso(),
      source: CALL_SOURCES.includes(item.source) ? item.source : 'mcp',
      kind: normalizeKind(item.kind),
      keyId: item.keyId ? String(item.keyId) : null,
      keyName: typeof item.keyName === 'string' ? item.keyName : null,
      providerId: item.providerId ? String(item.providerId) : null,
      providerName: typeof item.providerName === 'string' ? item.providerName : null,
      model: typeof item.model === 'string' ? item.model : null,
      promptTokens: Number(item.promptTokens) || 0,
      completionTokens: Number(item.completionTokens) || 0,
      totalTokens: Number(item.totalTokens) || 0,
      audioSeconds: Number(item.audioSeconds) || 0,
      estimated: item.estimated === true,
      latencyMs: Number(item.latencyMs) || 0,
      ok: item.ok === true,
      prompt: callText(item.prompt),
      reply: callText(item.reply),
      errorCode: item.errorCode ? String(item.errorCode) : null,
      errorMessage: item.errorMessage ? String(item.errorMessage) : null
    }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, MAX_CALLS);
  const rawSkill = raw.skill && typeof raw.skill === 'object' ? raw.skill : null;
  state.skill = {
    content:
      rawSkill && typeof rawSkill.content === 'string' && rawSkill.content.trim()
        ? rawSkill.content
        : SKILLS_CONTENT,
    updatedAt: rawSkill && isIsoTime(rawSkill.updatedAt) ? rawSkill.updatedAt : null
  };
  return state;
}

export class Store {
  constructor(root) {
    this.root = root;
    this.file = join(root, DB_FILE);
    this.state = emptyState();
    this.queue = Promise.resolve();
  }

  /** 每次操作短暂打开数据库，避免在 Windows 上长期占用文件句柄。 */
  withDb(fn) {
    const db = new DatabaseSync(this.file);
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      return fn(db);
    } finally {
      try {
        db.close();
      } catch {
        /* 关闭失败不影响本次结果 */
      }
    }
  }

  ensureSchema(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS providers (
        position INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS keys (
        position INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        data TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS calls (
        position INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        data TEXT NOT NULL
      );
    `);
  }

  readState() {
    if (!existsSync(this.file)) return null;
    return this.withDb((db) => {
      this.ensureSchema(db);
      const meta = Object.fromEntries(
        db.prepare('SELECT key, value FROM meta').all().map((row) => [row.key, row.value])
      );
      const readRows = (table) =>
        db
          .prepare(`SELECT data FROM ${table} ORDER BY position ASC`)
          .all()
          .map((row) => JSON.parse(row.data));
      const providers = readRows('providers');
      const keys = readRows('keys');
      const calls = readRows('calls');
      if (!providers.length && !keys.length && !calls.length && !meta.skill) return null;
      let skill = null;
      if (meta.skill) {
        try {
          skill = JSON.parse(meta.skill);
        } catch {
          skill = null;
        }
      }
      return normalizeState({
        version: STATE_VERSION,
        providers,
        keys,
        calls,
        skill,
        updatedAt: meta.updatedAt || null
      });
    });
  }

  writeState() {
    this.withDb((db) => {
      this.ensureSchema(db);
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec('DELETE FROM providers; DELETE FROM keys; DELETE FROM calls;');
        const saveRows = (table, rows) => {
          const stmt = db.prepare(`INSERT INTO ${table} (position, id, data) VALUES (?, ?, ?)`);
          rows.forEach((item, index) => stmt.run(index, item.id, JSON.stringify(item)));
        };
        saveRows('providers', this.state.providers);
        saveRows('keys', this.state.keys);
        saveRows('calls', this.state.calls);
        const metaStmt = db.prepare(
          'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
        );
        metaStmt.run('version', String(STATE_VERSION));
        metaStmt.run('updatedAt', String(this.state.updatedAt ?? ''));
        metaStmt.run('skill', JSON.stringify(this.state.skill));
        db.exec('COMMIT');
      } catch (error) {
        try {
          db.exec('ROLLBACK');
        } catch {
          /* 回滚失败保留原始错误 */
        }
        throw error;
      }
    });
  }

  static async open(root) {
    const store = new Store(root);
    mkdirSync(root, { recursive: true });
    const loaded = store.readState();
    if (loaded) {
      store.state = loaded;
      return store;
    }
    // 从旧版 state.json 迁移一次
    try {
      const text = readFileSync(join(root, LEGACY_STATE_FILE), 'utf8');
      store.state = normalizeState(JSON.parse(text));
      store.state.updatedAt = nowIso();
      store.writeState();
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        console.warn(`[${WORKBENCH_ID}] 旧状态文件读取失败，跳过迁移：`, error?.message ?? error);
      }
    }
    return store;
  }

  async persist() {
    this.writeState();
  }

  /** 串行写：mutate 内同步修改 this.state，随后原子落盘。 */
  async mutate(fn) {
    const run = this.queue.then(async () => {
      this.state.updatedAt = nowIso();
      const result = fn(this.state);
      await this.persist();
      return result;
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }

  providers() {
    return this.state.providers;
  }

  provider(id) {
    return this.state.providers.find((item) => item.id === id) ?? null;
  }

  keys() {
    return this.state.keys;
  }

  keyById(id) {
    return this.state.keys.find((item) => item.id === id) ?? null;
  }

  keyByToken(token) {
    const hash = hashKeyToken(token);
    return this.state.keys.find((item) => item.hash === hash) ?? null;
  }

  calls() {
    return this.state.calls;
  }

  skill() {
    return this.state.skill;
  }

  async saveSkill(content) {
    const text = String(content ?? '');
    if (!text.trim()) fail(400, 'skill_content_required', '请填写 SKILLS 教程内容');
    if (text.length > 200000) fail(400, 'skill_content_too_long', 'SKILLS 教程内容不能超过 200000 个字符');
    return this.mutate((state) => {
      state.skill = { content: text, updatedAt: nowIso() };
      return state.skill;
    });
  }

  async saveProvider(input) {
    const name = String(input.name ?? '').trim();
    if (!name) fail(400, 'name_required', '请填写模型显示名称');
    if (name.length > 80) fail(400, 'name_too_long', '模型名称不能超过 80 个字符');
    if (input.kind != null && !KINDS.includes(String(input.kind))) {
      fail(400, 'kind_invalid', `能力类型只能是 ${KINDS.join(' / ')}`);
    }
    const kind = normalizeKind(input.kind);
    const baseUrl = String(input.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!/^https?:\/\/[^\s]+$/i.test(baseUrl)) {
      fail(400, 'base_url_invalid', '接入地址需要以 http:// 或 https:// 开头');
    }
    const model = String(input.model ?? '').trim();
    if (!model) fail(400, 'model_required', '请填写模型名，例如 deepseek-chat');
    const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : '';

    return this.mutate((state) => {
      const existing = input.id ? state.providers.find((item) => item.id === input.id) : null;
      if (input.id && !existing) fail(404, 'not_found', '该模型已不存在，请刷新后重试');
      if (!existing && !apiKey) fail(400, 'api_key_required', '请填写平台密钥');
      const duplicated = state.providers.find((item) => item.name === name && item.id !== (existing?.id ?? null));
      if (duplicated) fail(409, 'name_conflict', `已存在同名模型「${name}」`);
      const at = nowIso();
      if (existing) {
        existing.name = name;
        existing.kind = kind;
        existing.baseUrl = baseUrl;
        existing.model = model;
        if (apiKey) existing.apiKey = apiKey;
        existing.updatedAt = at;
        return providerView(existing);
      }
      const created = {
        id: newId('mdl'),
        name,
        kind,
        baseUrl,
        model,
        apiKey,
        createdAt: at,
        updatedAt: at,
        lastTest: null
      };
      state.providers.push(created);
      return providerView(created);
    });
  }

  async deleteProvider(id) {
    return this.mutate((state) => {
      const index = state.providers.findIndex((item) => item.id === id);
      if (index < 0) fail(404, 'not_found', '该模型已不存在');
      const [removed] = state.providers.splice(index, 1);
      return providerView(removed);
    });
  }

  async markProviderTest(id, result) {
    return this.mutate((state) => {
      const provider = state.providers.find((item) => item.id === id);
      if (!provider) return null;
      provider.lastTest = {
        at: nowIso(),
        ok: result.ok === true,
        latencyMs: Number(result.latencyMs) || 0,
        message: String(result.message ?? '').slice(0, 300)
      };
      return providerView(provider);
    });
  }

  async createKey(input) {
    const name = String(input.name ?? '').trim();
    if (!name) fail(400, 'name_required', '请填写密钥名称，便于区分是谁在用');
    if (name.length > 80) fail(400, 'name_too_long', '密钥名称不能超过 80 个字符');
    const effectiveAt = input.effectiveAt ? String(input.effectiveAt) : nowIso();
    if (!isIsoTime(effectiveAt)) fail(400, 'effective_at_invalid', '生效时间格式不正确');
    const expiresAt = input.expiresAt ? String(input.expiresAt) : null;
    if (expiresAt && !isIsoTime(expiresAt)) fail(400, 'expires_at_invalid', '失效时间格式不正确');
    if (expiresAt && Date.parse(expiresAt) <= Date.parse(effectiveAt)) {
      fail(400, 'expires_at_invalid', '失效时间需要晚于生效时间');
    }

    const token = createKeyToken();
    const record = await this.mutate((state) => {
      const duplicated = state.keys.find((item) => item.name === name);
      if (duplicated) fail(409, 'name_conflict', `已存在同名密钥「${name}」`);
      const created = {
        id: newId('key'),
        name,
        prefix: keyPrefixOf(token),
        hash: hashKeyToken(token),
        token,
        createdAt: nowIso(),
        effectiveAt,
        expiresAt,
        enabled: true,
        lastUsedAt: null,
        usageCount: 0
      };
      state.keys.push(created);
      return keyView(created);
    });
    return { token, key: record };
  }

  async updateKey(input) {
    const id = String(input.id ?? '');
    const name = String(input.name ?? '').trim();
    if (!name) fail(400, 'name_required', '请填写密钥名称');
    const effectiveAt = input.effectiveAt ? String(input.effectiveAt) : null;
    if (effectiveAt && !isIsoTime(effectiveAt)) fail(400, 'effective_at_invalid', '生效时间格式不正确');
    const expiresAt = input.expiresAt ? String(input.expiresAt) : null;
    if (expiresAt && !isIsoTime(expiresAt)) fail(400, 'expires_at_invalid', '失效时间格式不正确');
    return this.mutate((state) => {
      const key = state.keys.find((item) => item.id === id);
      if (!key) fail(404, 'not_found', '该密钥已不存在，请刷新后重试');
      const duplicated = state.keys.find((item) => item.name === name && item.id !== id);
      if (duplicated) fail(409, 'name_conflict', `已存在同名密钥「${name}」`);
      const nextEffective = effectiveAt ?? key.effectiveAt;
      if (expiresAt && Date.parse(expiresAt) <= Date.parse(nextEffective)) {
        fail(400, 'expires_at_invalid', '失效时间需要晚于生效时间');
      }
      key.name = name;
      key.effectiveAt = nextEffective;
      key.expiresAt = expiresAt;
      return keyView(key);
    });
  }

  async setKeyEnabled(id, enabled) {
    return this.mutate((state) => {
      const key = state.keys.find((item) => item.id === id);
      if (!key) fail(404, 'not_found', '该密钥已不存在');
      key.enabled = enabled === true;
      return keyView(key);
    });
  }

  async deleteKey(id) {
    return this.mutate((state) => {
      const index = state.keys.findIndex((item) => item.id === id);
      if (index < 0) fail(404, 'not_found', '该密钥已不存在');
      const [removed] = state.keys.splice(index, 1);
      return keyView(removed);
    });
  }

  /** 再次获取完整密钥（调试需要反复复制）。旧版本创建的密钥没有保存明文，只能重新创建。 */
  async revealKey(id) {
    const key = this.keyById(id);
    if (!key) fail(404, 'not_found', '该密钥已不存在，请刷新后重试');
    if (!key.token) {
      fail(409, 'token_unavailable', '该密钥创建于旧版本，未保存完整值；请新建一个密钥后再复制');
    }
    return { token: key.token, key: keyView(key) };
  }

  async touchKey(id) {
    return this.mutate((state) => {
      const key = state.keys.find((item) => item.id === id);
      if (!key) return null;
      key.lastUsedAt = nowIso();
      key.usageCount = (Number(key.usageCount) || 0) + 1;
      return null;
    });
  }

  async pruneCalls() {
    return this.mutate((state) => {
      if (state.calls.length > MAX_CALLS) state.calls.length = MAX_CALLS;
      return null;
    });
  }

  /** 清空全部调用记录（提问与回复一并删除），密钥和模型配置保持不变。 */
  async clearCalls() {
    return this.mutate((state) => {
      const cleared = state.calls.length;
      state.calls = [];
      return cleared;
    });
  }

  async recordCall(entry) {
    const source = CALL_SOURCES.includes(entry.source) ? entry.source : 'mcp';
    const kind = normalizeKind(entry.kind);
    const record = {
      id: newId('call'),
      at: nowIso(),
      source,
      kind,
      keyId: entry.keyId ?? null,
      keyName: entry.keyName ?? null,
      providerId: entry.providerId ?? null,
      providerName: entry.providerName ?? null,
      model: entry.model ?? null,
      promptTokens: Number(entry.promptTokens) || 0,
      completionTokens: Number(entry.completionTokens) || 0,
      totalTokens: Number(entry.totalTokens) || 0,
      audioSeconds: Number(entry.audioSeconds) || 0,
      estimated: entry.estimated === true,
      latencyMs: Number(entry.latencyMs) || 0,
      ok: entry.ok === true,
      prompt: callText(entry.prompt),
      reply: callText(entry.reply),
      errorCode: entry.errorCode ?? null,
      errorMessage: entry.errorMessage ? String(entry.errorMessage).slice(0, 500) : null
    };
    await this.mutate((state) => {
      state.calls.unshift(record);
      if (state.calls.length > MAX_CALLS) state.calls.length = MAX_CALLS;
      return null;
    });
    return record;
  }

  /** 调用记录分页查询：先按筛选条件过滤本地记录，再返回当前页与分页信息。 */
  async queryCalls({
    range = 'today',
    keyId = '',
    status = '',
    kind = '',
    page = 1,
    pageSize = CALL_PAGE_SIZE_DEFAULT
  } = {}) {
    const now = Date.now();
    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const todayStart = localMidnight.getTime();
    const limits = {
      today: todayStart,
      '7d': now - 7 * 24 * 60 * 60 * 1000,
      '30d': now - 30 * 24 * 60 * 60 * 1000,
      all: 0
    };
    const from = limits[range] ?? todayStart;
    const calls = this.state.calls
      .filter((call) => (from > 0 ? Date.parse(call.at) >= from : true))
      .filter((call) => (keyId ? call.keyId === String(keyId) : true))
      .filter((call) => (kind ? normalizeKind(call.kind) === String(kind) : true))
      .filter((call) => (status === 'ok' ? call.ok : status === 'failed' ? !call.ok : true))
      .slice(0, MAX_CALLS);
    const size = Math.min(
      Math.max(Math.trunc(Number(pageSize)) || CALL_PAGE_SIZE_DEFAULT, 1),
      CALL_PAGE_SIZE_MAX
    );
    const total = calls.length;
    const totalPages = Math.max(1, Math.ceil(total / size));
    const current = Math.min(Math.max(Math.trunc(Number(page)) || 1, 1), totalPages);
    const start = (current - 1) * size;
    return {
      calls: calls.slice(start, start + size),
      total,
      page: current,
      pageSize: size,
      totalPages,
      totalTokens: calls.reduce((sum, call) => sum + (Number(call.totalTokens) || 0), 0)
    };
  }

  async stats(preloaded) {
    const now = Date.now();
    const localMidnight = new Date();
    localMidnight.setHours(0, 0, 0, 0);
    const todayStart = localMidnight.getTime();
    const weekStart = now - 7 * 24 * 60 * 60 * 1000;
    const providers = preloaded?.providers ?? this.state.providers;
    const keys = preloaded?.keys ?? this.state.keys;
    const calls = preloaded?.calls ?? this.state.calls;
    const todayCalls = calls.filter((call) => Date.parse(call.at) >= todayStart);
    const weekCalls = calls.filter((call) => Date.parse(call.at) >= weekStart);
    const sum = (list) => list.reduce((total, call) => total + (Number(call.totalTokens) || 0), 0);
    const activeKeys = keys.filter((key) => keyStatusOf(key, now) === 'active').length;
    const kindCounts = { text: 0, vision: 0, audio: 0, embedding: 0 };
    for (const provider of providers) {
      const kind = normalizeKind(provider.kind);
      kindCounts[kind] = (kindCounts[kind] || 0) + 1;
    }
    return {
      todayCalls: todayCalls.length,
      todayTokens: sum(todayCalls),
      todayFailed: todayCalls.filter((call) => !call.ok).length,
      weekCalls: weekCalls.length,
      weekTokens: sum(weekCalls),
      totalCalls: calls.length,
      activeKeys,
      totalKeys: keys.length,
      modelCount: providers.length,
      kindCounts,
      // 概览状态里不带问答正文，避免每次 /state 响应被大段内容撑大；全文在 /calls 里按需查看。
      recentCalls: calls.slice(0, 8).map(({ prompt, reply, ...rest }) => rest)
    };
  }
}
