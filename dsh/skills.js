/**
 * LLM工作台 · SKILLS 教程（API 调用说明）
 *
 * 教程内容存放在数据库中，可在工作台「SKILLS 教程」页签修改；对外地址：
 *   GET /open/llm-workbench/skills
 * 内容中的 {LLM工作台地址} 会在查询时替换为实际访问地址。
 */
import { createHash } from 'node:crypto';

export const SKILLS_PATH = '/open/llm-workbench/skills';
export const MCP_PATH = '/mcp/llm-workbench';
export const OPEN_PREFIX = '/open/llm-workbench';
export const SKILLS_TITLE = 'LLM工作台调用教程';

export const SKILLS_CONTENT = `# LLM工作台调用教程

LLM工作台统一管理已接入的大模型接入项与对外调用的 API Key，提供文字对话、看图说话、语音转文字、文本向量四类能力。本教程说明如何通过内置接口 MCP 或对外开放 HTTP 接口调用这些能力。

## 1. 访问地址与鉴权

工作台地址：{LLM工作台地址}

- 接口 MCP：POST {LLM工作台地址}/mcp/llm-workbench（HTTP JSON-RPC 2.0）
- 对外开放 HTTP：{LLM工作台地址}/open/llm-workbench/*（见第 3 节）
- 本教程（SKILLS）：GET {LLM工作台地址}/open/llm-workbench/skills

除查看教程外，所有调用都需要在请求头携带已经生效的 API Key：

    Authorization: Bearer lwk_xxxxxxxx

API Key 在 LLM工作台「密钥」页创建，可设置生效/失效时间与启停。常见鉴权错误：

- 401 missing_api_key：请求未携带 API Key
- 401 invalid_api_key：API Key 不存在或已被删除
- 401 key_not_effective：API Key 尚未到生效时间
- 401 key_expired：API Key 已过期
- 401 key_disabled：API Key 已停用

## 2. 内置接口 MCP

端点：{LLM工作台地址}/mcp/llm-workbench，JSON-RPC 2.0，GET 可查看服务说明。

标准调用流程：
1. 用 tools/list 查看可用工具（或直接按下面的工具名调用）。
2. 用 tools/call 调用工具，params 为 { "name": "<工具名>", "arguments": { ... } }。
3. 结果在 result.content 中（文本 JSON）。

代理不支持 MCP 协议时，也可以直接 POST 同一个地址，body 是 JSON-RPC 请求：

    curl -s -X POST {LLM工作台地址}/mcp/llm-workbench \\
      -H "Authorization: Bearer lwk_你的APIKey" \\
      -H "Content-Type: application/json" \\
      -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'

调用对话工具的示例：

    curl -s -X POST {LLM工作台地址}/mcp/llm-workbench \\
      -H "Authorization: Bearer lwk_你的APIKey" \\
      -H "Content-Type: application/json" \\
      -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"llm_chat","arguments":{"prompt":"你好"}}}'

### 可用工具

- llm_list_models：列出已接入的模型（不返回平台密钥）。
- llm_chat：文字 / 视觉模型对话。
  - messages：OpenAI 格式消息数组，元素形如 { "role": "user", "content": "你好" }（role 为 system / user / assistant）
  - prompt：单轮提问简写，等价于 messages 中一条 user 消息
  - provider：指定接入项名称或 id（可选；同类模型有多个时必填）
  - model：指定模型名（可选）
  - temperature：采样温度 0-2（可选）
  - max_tokens：回复 token 上限（可选）
- llm_vision：看图说话。
  - image_url：图片 URL（http/https/data URL），与 image_base64 二选一
  - image_base64：图片 base64 内容（不含 data: 前缀）
  - mime_type：base64 图片 MIME，默认 image/png（可选）
  - prompt：对图片的提问，默认「请描述这张图片。」（可选）
  - provider：指定视觉接入项名称或 id（可选）
  - max_tokens：回复 token 上限（可选）
- llm_transcribe：语音转文字。
  - audio_url：音频 URL，与 audio_base64 二选一
  - audio_base64：音频 base64 内容（音频不超过 20MB）
  - filename：文件名，用于推断格式，例如 meeting.mp3（可选）
  - language：语言代码，例如 zh、en（可选）
  - prompt：术语提示，例如人名、专有名词（可选）
  - provider：指定语音接入项名称或 id（可选）
- llm_embed：文本向量。
  - input：一段文本，或最多 64 段文本的数组（必填）
  - provider：指定向量接入项名称或 id（可选）

## 3. 对外开放 HTTP 接口

所有接口都需要 API Key，返回 JSON。成功响应包含 ok:true 与结果字段；失败返回 ok:false 与 error:{ code, message }。

| 能力 | 方法与地址 | 说明 |
| --- | --- | --- |
| 查看可用模型 | GET {LLM工作台地址}/open/llm-workbench/list-models | 列出平台、模型名与接入地址，不返回平台密钥 |
| 调用大模型 | POST {LLM工作台地址}/open/llm-workbench/chat | 文字 / 视觉模型对话 |
| 看图说话 | POST {LLM工作台地址}/open/llm-workbench/vision | 图片问答 / 描述 / OCR |
| 语音转文字 | POST {LLM工作台地址}/open/llm-workbench/transcribe | 音频转写 |
| 文本向量 | POST {LLM工作台地址}/open/llm-workbench/embed | 文本转向量 |

### list-models

    curl -s {LLM工作台地址}/open/llm-workbench/list-models \\
      -H "Authorization: Bearer lwk_你的APIKey"

返回 models 数组，每项包含 provider（接入项名称）、providerId、kind（text / vision / audio / embedding）、kindLabel、model、baseUrl。

### chat

请求体字段：
- messages（OpenAI 格式消息数组）或 prompt（单轮提问字符串），至少提供一项
- provider（接入项名称或 id，可选）、model（模型名，可选）
- temperature（0-2，可选）、max_tokens（回复 token 上限，可选）

    curl -s -X POST {LLM工作台地址}/open/llm-workbench/chat \\
      -H "Authorization: Bearer lwk_你的APIKey" \\
      -H "Content-Type: application/json" \\
      -d '{"prompt":"用一句话介绍你自己"}'

返回 { ok:true, text, provider, model, usage, latencyMs }。

### vision

请求体字段：image_url 或 image_base64 二选一，mime_type（base64 图片默认 image/png）、prompt（默认「请描述这张图片。」）、provider（可选）、max_tokens（可选）。

返回 { ok:true, text, provider, model, usage, latencyMs }。

### transcribe

请求体字段：audio_url 或 audio_base64 二选一（音频不超过 20MB）、mime_type、filename、language（可选）、prompt（可选）、provider（可选）。

返回 { ok:true, text, audioSeconds, language, usage, provider, model, latencyMs }。

### embed

请求体字段：input（一段文本或最多 64 段文本的数组，必填）、provider（可选）。

返回 { ok:true, dimensions, count, preview, usage, provider, model, latencyMs }（不返回完整向量）。

## 4. 选择模型与常见错误

- kind 为 text：文字对话（chat）；kind 为 vision：看图说话（vision / llm_vision）；kind 为 audio：语音转文字（transcribe / llm_transcribe）；kind 为 embedding：文本向量（embed / llm_embed）。
- provider 可以传接入项名称或 id；不传时，同类模型只有一个会自动使用它，有多个则必须指定。
- 400 no_provider：对应能力还没有接入模型
- 400 provider_required：同类模型有多个，需要指定 provider
- 400 kind_mismatch：指定的接入项不具备该能力
- 400 name_required / model_required 等：请求体缺少必填字段
- 400 messages_invalid / image_required / audio_required / input_required：参数缺失或格式错误
- 413 audio_too_large：音频超过 20MB
- 502 provider_error：上游模型调用失败（细节看 error.message）

## 5. 规则

- 调用前先阅读本教程，教程内容可能会更新；以 GET {LLM工作台地址}/open/llm-workbench/skills 返回的最新内容为准。
- 每次调用都要携带 Authorization: Bearer <API Key>，不要把密钥写进日志、代码仓库或输出内容。
- 只在本教程列出的接口与参数范围内调用，不要臆造不存在的接口。
- 每次调用都会记录到 LLM工作台「调用记录」，包含调用方、模型、token 用量、耗时与成功/失败。
`;

export function skillVersionOf(content) {
  return createHash('sha256').update(String(content ?? '')).digest('hex').slice(0, 16);
}

export function skillsPayload(content = SKILLS_CONTENT, baseUrl = '') {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const guarded = typeof content === 'string' && content.trim() ? content : SKILLS_CONTENT;
  const rendered = base ? guarded.replaceAll('{LLM工作台地址}', base) : guarded;
  return {
    name: SKILLS_TITLE,
    version: skillVersionOf(guarded),
    path: SKILLS_PATH,
    mcpPath: MCP_PATH,
    content: rendered
  };
}

export function devPrompt({ baseUrl = '{LLM工作台地址}', mcpUrl = '', skillsUrl = '' } = {}) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  const baseText = base || '{LLM工作台地址}';
  const mcp = mcpUrl || `${baseText}${MCP_PATH}`;
  const skills = skillsUrl || `${baseText}${SKILLS_PATH}`;
  return [
    `你正在调用「LLM 工作台」的大模型能力。操作前必须先读取接口教程（SKILLS），因为教程内容时常会变化：${skills}`,
    `接口 MCP 地址（HTTP JSON-RPC 2.0）：${mcp}`,
    `对外开放 HTTP 地址（同样使用 Bearer API Key）：${baseText}${OPEN_PREFIX}/*`,
    '请先在 LLM 工作台「密钥」页创建并启用 API Key，在请求头携带 Authorization: Bearer <API Key>；可用模型、工具参数与错误码以教程为准。不要在任何日志或输出中泄露密钥。'
  ].join('\n');
}
