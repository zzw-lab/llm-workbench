# LLM工作台（llm-workbench）

在 DSH Desktop 里统一接入各平台大模型（文字、视觉、语音、向量），统计 token 用量，并通过带生效时间的 API Key 对外开放 MCP 与 HTTP 调用。数据统一保存在本机数据目录（`dshHomePath('llm-workbench')`）下的 SQLite 数据库 `llm-workbench.sqlite` 里，不依赖基座工作台或外部数据库；升级后首次启动会自动把旧的 `state.json` 迁移进数据库。

仓库地址：<https://github.com/zzw-lab/llm-workbench>（MIT 协议）。

## 安装

- 在 DSH Desktop 左侧打开「工作台」→「市场」，搜索「LLM 工作台」并点击安装，按提示重启 Harness 后生效。
- 也可以通过 DSH 插件管理器安装 npm 包 `llm-workbench`（包已发布到官方 npm 源 `https://registry.npmjs.org/`）。

## 界面截图

![LLM工作台概览](https://raw.githubusercontent.com/zzw-lab/llm-workbench/main/docs/screenshots/01-overview.png)

![调用记录](https://raw.githubusercontent.com/zzw-lab/llm-workbench/main/docs/screenshots/02-calls.png)

![试跑](https://raw.githubusercontent.com/zzw-lab/llm-workbench/main/docs/screenshots/03-try.png)

![SKILLS 教程](https://raw.githubusercontent.com/zzw-lab/llm-workbench/main/docs/screenshots/04-skills.png)

## 能做什么

- **四类模型接入**：文字对话、视觉理解、语音转写、向量化；每类内置 DeepSeek、通义千问、智谱 GLM、Kimi、OpenAI 等模板，也可填写任意兼容地址。平台密钥保存在本机 SQLite 数据库里，界面只显示末四位。
- **连通性测试**：保存后可直接测试，失败会显示平台返回的真实原因，并记入调用记录。
- **试跑页**：在「试跑」里选能力类型（文字 / 视觉 / 语音 / 向量），用已接入的模型直接发一次请求，看回复、音频时长或向量维度，不用写代码。
- **API Key 管理**：列表只显示前缀，创建后完整密钥保存在本机 SQLite 数据库的 `keys` 表，可随时点「复制密钥」再次查看并复制（方便调试）；可设置生效时间、失效时间，可随时停用/启用、删除。
- **调用记录与统计**：按今天 / 近 7 天 / 近 30 天 / 全部查看调用次数与 token 用量，支持按密钥、成功/失败筛选；点「清空日志」并确认后删除全部调用记录（提问与回复一并删除，不可恢复，密钥与模型配置不变）；调用记录表格分页查询（每页 10/20/50/100 条，显示总条数、总页数与合计 token）；每条记录保存提问与回复内容（图片 / 音频的 base64 只记占位符，单条字段最多 2 万字符，旧记录没有问答），点「查看」看全文；平台没有返回 usage 时按字符估算并标注「估算」。
- **调用提示词与 SKILLS 教程**：概览页提供「调用提示词」卡片，一键复制给其他 AI 即可读取教程并调用本工作台；「SKILLS 教程」页签可在线编辑教程内容，保存后版本号更新、对外立即生效。教程对外查询地址：`GET /open/llm-workbench/skills`（无需 API Key，内容中的 `{LLM工作台地址}` 会自动替换为实际访问地址）。
- **对外开放 MCP**：`/mcp/llm-workbench`（HTTP JSON-RPC），必须携带 `Authorization: Bearer <API Key>`；没带密钥、密钥停用、未到生效时间或已过期一律拒绝，并记录失败原因。
- **对外开放 HTTP**：`/open/llm-workbench/list-models`（GET）、`/open/llm-workbench/chat`、`/open/llm-workbench/vision`、`/open/llm-workbench/transcribe`、`/open/llm-workbench/embed`（POST），同样必须携带 `Authorization: Bearer <API Key>`。这组接口也登记到了基座工作台，对外可通过 `GET/POST /api/interface-workbench/invoke/llm/llm-<接口>` 调用（基座侧免密钥）。工作台自身的数据读写不再经过基座工作台。
- **AI 助手**：做法与 SOP工作台一致——顶栏「AI 协助」打开右侧抽屉，里面安放 DSH 原生会话节点；没有绑定会话时先显示工作区选择与「开始会话 / 选择位置并开始」，点「新对话」可另起一个，点「收起」回到业务整页。会话记录由 DSH 管理，出现在左侧会话列表。

## 使用流程

1. 打开工作台 → 「模型」→ 接入新模型（选模板、填平台密钥、保存）→ 测试连接。
2. 「密钥」→ 创建密钥（可设置生效/失效时间）→ 复制完整密钥交给调用方；之后在列表里点「复制密钥」可反复复制。
3. 「试跑」→ 选类型 → 发送一次请求，确认模型可用。
4. 把 MCP 地址和密钥交给调用方（参考下方「MCP 接入」的 curl 示例），即可调用 `llm_list_models`、`llm_chat`、`llm_vision`、`llm_transcribe`、`llm_embed`。
   也可以直接复制「概览」页的调用提示词发给其他 AI，让它先读取 SKILLS 教程再调用本工作台；教程需要调整时在「SKILLS 教程」页签里修改并保存。
5. 「概览」「调用记录」查看调用量与 token 消耗。
6. 需要解释配置、排查失败或写调用示例时，点顶栏「AI 协助」，在抽屉里选工作区后点「开始会话」，会话会出现在左侧会话列表。

## MCP 接入

```bash
# 握手（不带密钥会返回 401）
curl -sS http://127.0.0.1:59603/mcp/llm-workbench \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer lwk_xxxxxxxx' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

```bash
# 调用模型
curl -sS http://127.0.0.1:59603/mcp/llm-workbench \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer lwk_xxxxxxxx' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"llm_chat","arguments":{"prompt":"你好，用一句话介绍你自己"}}}'
```

> 工作台「密钥」页会显示当前 MCP 地址，可直接复制；把地址和 `Authorization: Bearer <API Key>` 交给支持 HTTP 传输的 MCP 客户端即可。

返回结果里的 `usage` 是本轮 token 用量（`{promptTokens, completionTokens, totalTokens, estimated}`）；`llm_vision` 返回识图文字，`llm_transcribe` 返回转写文字与音频秒数，`llm_embed` 返回维度、条数和向量预览。

MCP 客户端（支持 HTTP 传输）配置要点：

- 地址：`http://127.0.0.1:59603/mcp/llm-workbench`
- 传输：HTTP（JSON-RPC，streamable-http）
- 请求头：`Authorization: Bearer <API Key>`
- 工具：`llm_list_models`、`llm_chat`、`llm_vision`、`llm_transcribe`、`llm_embed`

> 端口以工作台「密钥」页显示的地址为准，上面 59603 只是常见默认值。

## 对外开放接口（已接入基座工作台）

LLM工作台自身提供以下接口（必须 `Authorization: Bearer <API Key>` 或 `X-API-Key: <API Key>`）：

| 方法 | 路径 | 请求体 | 说明 |
| --- | --- | --- | --- |
| GET | `/open/llm-workbench/list-models` | 无 | 已接入的模型与接口清单 |
| POST | `/open/llm-workbench/chat` | `prompt` 或 `messages`，可选 `provider`、`model`、`temperature`、`max_tokens` | 文字对话 |
| POST | `/open/llm-workbench/vision` | `image_url` 或 `image_base64`，可选 `prompt`、`provider`、`model` | 视觉理解 |
| POST | `/open/llm-workbench/transcribe` | `audio_url` 或 `audio_base64`，可选 `language`、`prompt` | 语音转写 |
| POST | `/open/llm-workbench/embed` | `input`（字符串或数组），可选 `provider`、`model` | 向量化 |

这些接口已在基座工作台「llm」分类下登记为对外接口（route 模式，基座自动附带 `Authorization` 头）：

- `GET/POST /api/interface-workbench/invoke/llm/llm-list-models`
- `POST /api/interface-workbench/invoke/llm/llm-chat`
- `POST /api/interface-workbench/invoke/llm/llm-vision`
- `POST /api/interface-workbench/invoke/llm/llm-transcribe`
- `POST /api/interface-workbench/invoke/llm/llm-embed`

## 数据与安全

- 数据保存在本机数据目录的 SQLite 文件 `llm-workbench.sqlite` 中：`meta`（版本与 SKILLS 教程）、`providers`（平台模型）、`keys`（API Key）、`calls`（调用记录，含提问与回复内容）；写库在 `BEGIN IMMEDIATE` 事务中完成，进程内串行写入。旧版 `state.json` 会在数据库为空时自动迁移，原文件保留不动。
- 为支持反复复制（调试需要），API Key 完整值以明文保存在数据库 `keys.token`（同时保留 SHA-256 哈希用于校验）；界面列表默认只显示前缀，需点「复制密钥」才会取回完整值。平台密钥以明文保存在 `providers.apiKey`，用于代替你调用平台接口。
- 管理接口在 `/api/llm-workbench/*`，只对已登录的 DSH 界面开放；调用提示词与 SKILLS 教程数据随 `/state` 返回，教程保存走 `POST /api/llm-workbench/skills/save`。对外调用走 MCP 入口或基座工作台登记的对外接口；教程查询接口 `GET /open/llm-workbench/skills` 匿名可读。

## 目录结构

```
package.json          # dsh.bundle.patch / dsh.client 声明
cordis.patch.yml      # 服务端插入 Harness 插件树
dsh/index.js          # 管理接口 + MCP / 开放 HTTP 入口 + 鉴权
dsh/store.js          # 状态存储（本机 SQLite 数据库 + 旧版 state.json 迁移）
dsh/skills.js         # 调用教程 SKILLS 内容、版本号与提示词生成
dsh/providers.js      # OpenAI 兼容调用、usage 映射、token 估算
lib/client.js         # 工作台界面（React，customFrame）+ 原生会话抽屉 + 左侧菜单入口
scripts/selftest.mjs  # 本地自测：服务端用例，含本机模拟平台
scripts/ui-test.mjs   # 界面用例（jsdom + 模拟宿主会话）
scripts/ui-smoke.mjs  # 首屏渲染冒烟测试
```

## 本地自测

```bash
node scripts/selftest.mjs
```

覆盖：四类模型接入与校验、连接测试、界面试跑接口（`/chat`、`/vision`、`/transcribe`、`/embed`）、密钥生效窗口、密钥反复复制（`/keys/reveal`）、MCP 鉴权（缺密钥/错密钥/停用/未生效/过期）、tools 清单（5 个）、`llm_chat` 用量统计、MCP 视觉/语音/向量调用、估算回退、失败记录、按类型筛选、调用记录分页查询、调用记录保存提问与回复内容、清空调用日志（保留密钥与模型）、数据写入 SQLite 数据库、旧版 `state.json` 自动迁移、SKILLS 教程匿名读取与保存、数据目录不可用时的 503、对外开放 HTTP 接口（29 项）。

界面自测见 `node scripts/ui-test.mjs`：jsdom 里挂载面板、走遍六个页签（含 SKILLS 教程编辑保存）、概览显示调用提示词、试跑四类请求、密钥反复复制、调用记录分页与问答详情弹窗、清空日志（确认、清空后空状态与提示）、开关表单、AI 抽屉与左侧菜单入口注册，共 72 项检查。

`node_modules/@deepseek-ai/schemastery` 只是自测用的占位实现，不会打包进安装包；真实运行时由 DSH 宿主提供。

## 主题与热更新（开发时用）

界面是深色（黑色）主题，配色集中在 `lib/client.js` 的 `COLORS`，另有一个只作用于本工作台根节点 `llmwb-dark` 的样式块负责滚动条、选区、原生日期控件的深色外观。改主题只需要动这两处，其它组件都引用 token。

DSH Desktop 加载的不是工作区里的这份源码，而是 profile 里 junction 指向的安装副本：

```
profiles\desktop\node_modules\llm-workbench
  -> profiles\.generations\live\llm-workbench+<版本>+<哈希>\node_modules\llm-workbench
```

所以改完源码要同步过去，`scripts/dev-sync.mjs` 就是做这件事的：

```bash
node scripts/dev-sync.mjs             # 同步一次
node scripts/dev-sync.mjs --watch     # 持续监听，改动即同步
node scripts/dev-sync.mjs --dry-run   # 只看会改哪些文件
```

同步后不需要重装、不需要重启：宿主的 `@deepseek-ai/dsh-client-hmr` 每 500ms 轮询每个客户端 bundle 的 `mtime/ctime/size`，发现变化就重新取包并推给浏览器，窗口里大约半秒自动换成新界面。

两条边界：

- 只有 `lib/`（浏览器界面）能这样热更；`dsh/`、`cordis.patch.yml`、`package.json` 属于服务端插件代码，覆盖后仍需重启 DSH。
- 目标目录在 workspace 之外，DSH 沙箱默认拦写入，需要在「完全访问」模式下运行同步脚本。

## 版本

0.1.11
