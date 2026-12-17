/**
 * LLM工作台 · 客户端界面
 *
 * 首次进入就有完整业务内容（无需先创建会话）：概览 → 模型 → 密钥 → 调用记录。
 * 全部数据来自服务端 /api/llm-workbench，不在浏览器里保存任何密钥。
 */
window.__ModuleLoader__.load({
  id: 'llm-workbench',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const API = '/api/llm-workbench';
    const STATUS_TEXT = {
      active: '生效中',
      pending: '未生效',
      expired: '已过期',
      disabled: '已停用'
    };
    const STATUS_TONE = {
      active: 'ok',
      pending: 'warn',
      expired: 'danger',
      disabled: 'muted'
    };
    const TABS = [
      { id: 'overview', label: '概览' },
      { id: 'models', label: '模型' },
      { id: 'keys', label: '密钥' },
      { id: 'calls', label: '调用记录' },
      { id: 'playground', label: '试跑' },
      { id: 'skills', label: 'SKILLS 教程' }
    ];

    // 四类模型能力；服务端 dsh/providers.js 是同一语义，这里只做展示分组与端点提示。
    const KIND_LIST = ['text', 'vision', 'audio', 'embedding'];
    const KIND_META = {
      text: { label: '文字', endpoint: '/chat/completions', hint: '对话、总结、改写', modelHint: 'deepseek-chat' },
      vision: { label: '视觉', endpoint: '/chat/completions（image_url）', hint: '图片理解、读图、OCR', modelHint: 'qwen-vl-max' },
      audio: { label: '语音', endpoint: '/audio/transcriptions', hint: '音频转文字', modelHint: 'whisper-1' },
      embedding: { label: '向量', endpoint: '/embeddings', hint: '文本向量化，供检索/聚类', modelHint: 'text-embedding-3-small' }
    };

    function kindOf(provider) {
      const kind = provider?.kind;
      return KIND_META[kind] ? kind : 'text';
    }

    function kindLabel(provider) {
      return KIND_META[kindOf(provider)].label;
    }

    // 深色（黑色）主题：业务区自己上色，不继承宿主 token，避免宿主换主题后白卡叠白字。
    // 层次由深到浅：bg → surface → card → surfaceSoft，靠 1px 边框分隔而不是阴影。
    const COLORS = {
      text: '#eef2f9',
      textSoft: '#c4cddb',
      bg: '#090b0f',
      card: '#111419',
      border: '#262e3a',
      borderStrong: '#465162',
      accent: '#7ba7ff',
      accentSoft: 'rgba(123,167,255,0.18)',
      onAccent: '#07101f',
      surface: '#0d1014',
      surfaceSoft: '#161b22',
      ok: '#45e0a0',
      warn: '#e8b866',
      danger: '#ff7f79',
      muted: '#93a0b4',
      overlay: 'rgba(0,0,0,0.6)',
      shadow: '0 18px 60px rgba(0,0,0,0.6)'
    };

    // 只作用于本工作台根节点的样式：滚动条、选区、原生控件（日期/下拉/占位符）跟着深色走。
    const THEME_CLASS = 'llmwb-dark';
    const THEME_CSS = `
.${THEME_CLASS},
.${THEME_CLASS} * { color-scheme: dark; }
.${THEME_CLASS} ::-webkit-scrollbar { width: 10px; height: 10px; }
.${THEME_CLASS} ::-webkit-scrollbar-track { background: transparent; }
.${THEME_CLASS} ::-webkit-scrollbar-thumb {
  background: ${COLORS.borderStrong};
  border: 2px solid transparent;
  background-clip: content-box;
  border-radius: 999px;
}
.${THEME_CLASS} ::-webkit-scrollbar-thumb:hover {
  background: ${COLORS.muted};
  border: 2px solid transparent;
  background-clip: content-box;
}
.${THEME_CLASS} ::-webkit-scrollbar-corner { background: transparent; }
.${THEME_CLASS} ::selection { background: ${COLORS.accentSoft}; }
.${THEME_CLASS} input::placeholder,
.${THEME_CLASS} textarea::placeholder { color: ${COLORS.muted}; }
.${THEME_CLASS} input:focus-visible,
.${THEME_CLASS} select:focus-visible,
.${THEME_CLASS} textarea:focus-visible,
.${THEME_CLASS} button:focus-visible {
  outline: 2px solid ${COLORS.accent};
  outline-offset: 2px;
}
.${THEME_CLASS} button { font-family: inherit; }
.${THEME_CLASS} input:hover,
.${THEME_CLASS} select:hover,
.${THEME_CLASS} textarea:hover { border-color: ${COLORS.muted}; }
.${THEME_CLASS} .llmwb-btn { transition: filter 120ms ease, background 120ms ease, border-color 120ms ease; }
.${THEME_CLASS} .llmwb-btn-ghost:hover:not(:disabled) { background: rgba(255,255,255,0.06); border-color: ${COLORS.muted}; }
.${THEME_CLASS} .llmwb-btn-quiet:hover:not(:disabled) { background: rgba(255,255,255,0.07); }
.${THEME_CLASS} .llmwb-btn-primary:hover:not(:disabled) { filter: brightness(1.1); }
.${THEME_CLASS} .llmwb-tool:hover:not(:disabled) { background: rgba(255,255,255,0.06); border-color: ${COLORS.muted}; }
.${THEME_CLASS} .llmwb-tab:hover { opacity: 1 !important; }
.${THEME_CLASS} .llmwb-table tbody tr:hover td { background: rgba(255,255,255,0.03); }
.${THEME_CLASS} code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
`;

    const inputStyle = {
      width: '100%',
      boxSizing: 'border-box',
      padding: '9px 12px',
      borderRadius: 9,
      border: `1px solid ${COLORS.border}`,
      background: COLORS.surface,
      color: COLORS.text,
      fontSize: 13.5,
      lineHeight: 1.5,
      fontFamily: 'inherit',
      outline: 'none'
    };

    const labelStyle = { fontSize: 12.5, fontWeight: 600, opacity: 0.88, marginBottom: 7, display: 'block' };
    const hintStyle = { fontSize: 12, opacity: 0.72, marginTop: 7, lineHeight: 1.6 };

    function formatNumber(value) {
      const number = Number(value) || 0;
      return number.toLocaleString('zh-CN');
    }

    function pad(value) {
      return String(value).padStart(2, '0');
    }

    function formatDateTime(iso) {
      if (!iso) return '—';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return '—';
      const now = new Date();
      const sameYear = date.getFullYear() === now.getFullYear();
      const datePart = `${sameYear ? '' : `${date.getFullYear()}-`}${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
      return `${datePart} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
    }

    function formatDuration(ms) {
      const value = Number(ms) || 0;
      if (value < 1000) return `${value} ms`;
      return `${(value / 1000).toFixed(1)} s`;
    }

    function toLocalInputValue(iso) {
      const date = iso ? new Date(iso) : new Date();
      const safe = Number.isNaN(date.getTime()) ? new Date() : date;
      return `${safe.getFullYear()}-${pad(safe.getMonth() + 1)}-${pad(safe.getDate())}T${pad(safe.getHours())}:${pad(safe.getMinutes())}`;
    }

    function toIso(value) {
      if (!value) return null;
      const date = new Date(value);
      return Number.isNaN(date.getTime()) ? null : date.toISOString();
    }

    async function request(path, options) {
      const init = {
        credentials: 'same-origin',
        cache: 'no-store',
        ...options
      };
      if (init.body && typeof init.body !== 'string') {
        init.headers = { 'content-type': 'application/json', ...(init.headers || {}) };
        init.body = JSON.stringify(init.body);
      }
      let response;
      try {
        response = await fetch(`${API}${path}`, init);
      } catch (error) {
        throw new Error(`无法连接工作台服务：${error?.message ?? error}`);
      }
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok || payload?.ok === false) {
        const message = payload?.error?.message || `请求失败（HTTP ${response.status}）`;
        throw new Error(message);
      }
      return payload ?? {};
    }

    function Badge({ tone = 'muted', children }) {
      const color = COLORS[tone] || COLORS.muted;
      return h(
        'span',
        {
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            padding: '2px 10px',
            borderRadius: 999,
            fontSize: 12,
            fontWeight: 600,
            color,
            background: `${color}1a`,
            border: `1px solid ${color}55`,
            whiteSpace: 'nowrap'
          }
        },
        children
      );
    }

    function Button({ children, onClick, variant = 'ghost', disabled, title, style }) {
      const base = {
        padding: '8px 15px',
        borderRadius: 9,
        fontSize: 13.5,
        fontWeight: 600,
        fontFamily: 'inherit',
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.5 : 1,
        whiteSpace: 'nowrap',
        border: `1px solid ${COLORS.borderStrong}`,
        background: 'transparent',
        color: 'inherit'
      };
      if (variant === 'primary') {
        base.border = `1px solid ${COLORS.accent}`;
        base.background = COLORS.accent;
        base.color = COLORS.onAccent;
      } else if (variant === 'danger') {
        base.border = `1px solid ${COLORS.danger}`;
        base.color = COLORS.danger;
      } else if (variant === 'quiet') {
        base.border = '1px solid transparent';
        base.padding = '4px 8px';
        base.fontSize = 12.5;
      }
      return h(
        'button',
        {
          type: 'button',
          className: `llmwb-btn llmwb-btn-${variant}`,
          onClick: disabled ? undefined : onClick,
          disabled,
          title,
          style: { ...base, ...style }
        },
        children
      );
    }

    function Card({ title, subtitle, extra, children, style }) {
      return h(
        'section',
        {
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 14,
            background: COLORS.surfaceSoft,
            padding: '16px 18px',
            minWidth: 0,
            ...style
          }
        },
        title
          ? h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 14, flexWrap: 'wrap' } },
              h('div', { style: { fontSize: 14.5, fontWeight: 700 } }, title),
              subtitle ? h('div', { style: { fontSize: 12.5, opacity: 0.72 } }, subtitle) : null,
              extra ? h('div', { style: { marginLeft: 'auto', display: 'flex', gap: 8 } }, extra) : null
            )
          : null,
        children
      );
    }

    function Stat({ label, value, unit, detail }) {
      return h(
        'div',
        {
          style: {
            border: `1px solid ${COLORS.border}`,
            borderRadius: 14,
            padding: '14px 16px',
            background: COLORS.surfaceSoft,
            display: 'flex',
            flexDirection: 'column',
            gap: 6,
            minWidth: 0
          }
        },
        h('div', { style: { fontSize: 12.5, opacity: 0.74 } }, label),
        h(
          'div',
          { style: { display: 'flex', alignItems: 'baseline', gap: 4, minWidth: 0 } },
          h('span', { style: { fontSize: 26, fontWeight: 700, lineHeight: 1.15 } }, value),
          unit ? h('span', { style: { fontSize: 12.5, opacity: 0.66 } }, unit) : null
        ),
        detail ? h('div', { style: { fontSize: 12, opacity: 0.68, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } }, detail) : null
      );
    }

    function Field({ label, hint, children }) {
      return h(
        'label',
        { style: { display: 'block', minWidth: 0 } },
        h('span', { style: labelStyle }, label),
        children,
        hint ? h('span', { style: hintStyle }, hint) : null
      );
    }

    function Modal({ title, subtitle, onClose, children, footer, width = 580 }) {
      return h(
        'div',
        {
          style: {
            position: 'fixed',
            inset: 0,
            zIndex: 60,
            background: COLORS.overlay,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            backdropFilter: 'blur(2px)'
          },
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) onClose();
          }
        },
        h(
          'div',
          {
            style: {
              width: `min(94vw, ${width}px)`,
              maxHeight: '88vh',
              overflow: 'auto',
              borderRadius: 16,
              border: `1px solid ${COLORS.border}`,
              background: COLORS.card,
              color: COLORS.text,
              boxShadow: COLORS.shadow
            }
          },
          h(
            'div',
            {
              style: {
                padding: '16px 20px',
                borderBottom: `1px solid ${COLORS.border}`,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 12
              }
            },
            h(
              'div',
              { style: { minWidth: 0 } },
              h('div', { style: { fontSize: 15.5, fontWeight: 700 } }, title),
              subtitle ? h('div', { style: { fontSize: 12.5, opacity: 0.72, marginTop: 4, lineHeight: 1.6 } }, subtitle) : null
            ),
            h('div', { style: { marginLeft: 'auto' } }, h(Button, { variant: 'quiet', onClick: onClose, title: '关闭' }, '✕'))
          ),
          h('div', { style: { padding: '18px 20px' } }, children),
          footer
            ? h(
                'div',
                {
                  style: {
                    padding: '14px 20px',
                    borderTop: `1px solid ${COLORS.border}`,
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: 10,
                    flexWrap: 'wrap'
                  }
                },
                footer
              )
            : null
        )
      );
    }

    function EmptyState({ title, description, actionLabel, onAction }) {
      return h(
        'div',
        {
          style: {
            border: `1px dashed ${COLORS.borderStrong}`,
            borderRadius: 14,
            padding: '32px 20px',
            textAlign: 'center',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 10
          }
        },
        h('div', { style: { fontSize: 14.5, fontWeight: 700 } }, title),
        h('div', { style: { fontSize: 13, opacity: 0.75, lineHeight: 1.7, maxWidth: 480 } }, description),
        actionLabel
          ? h(Button, { variant: 'primary', onClick: onAction, style: { marginTop: 6 } }, actionLabel)
          : null
      );
    }

    function CopyButton({ text, label = '复制' }) {
      const [done, setDone] = useState(false);
      return h(
        Button,
        {
          variant: 'quiet',
          onClick: async () => {
            try {
              if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
              else {
                const area = document.createElement('textarea');
                area.value = text;
                document.body.appendChild(area);
                area.select();
                document.execCommand('copy');
                area.remove();
              }
              setDone(true);
              setTimeout(() => setDone(false), 1600);
            } catch {
              setDone(false);
            }
          }
        },
        done ? '已复制' : label
      );
    }

    function StatusPill({ status }) {
      return h(Badge, { tone: STATUS_TONE[status] || 'muted' }, STATUS_TEXT[status] || status);
    }

    function PageHead({ title, description, extra }) {
      return h(
        'div',
        { style: { display: 'flex', alignItems: 'flex-end', gap: 14, flexWrap: 'wrap' } },
        h(
          'div',
          { style: { minWidth: 0, flex: '1 1 320px' } },
          h('div', { style: { fontSize: 18, fontWeight: 700, marginBottom: 5 } }, title),
          description ? h('div', { style: { fontSize: 13, opacity: 0.74, lineHeight: 1.65, maxWidth: 780 } }, description) : null
        ),
        extra ? h('div', { style: { marginLeft: 'auto' } }, extra) : null
      );
    }

    function CallTable({ calls, compact }) {
      if (!calls.length) {
        return h('div', { style: { fontSize: 12.5, opacity: 0.6, padding: '10px 0' } }, '还没有调用记录。');
      }
      const columns = compact
        ? ['时间', '调用方', '模型', 'token（提示 + 回复）', '结果']
        : ['时间', '调用方', '模型', 'token（提示 + 回复）', '耗时', '结果'];
      const cellStyle = {
        padding: '10px 12px',
        borderBottom: `1px solid ${COLORS.border}`,
        fontSize: 13,
        textAlign: 'left',
        verticalAlign: 'top',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap'
      };
      return h(
        'div',
        { style: { overflowX: 'auto', margin: '0 -4px' } },
        h(
          'table',
          { className: 'llmwb-table', style: { width: '100%', borderCollapse: 'collapse', minWidth: compact ? 480 : 560 } },
          h(
            'thead',
            null,
            h(
              'tr',
              null,
              columns.map((column) =>
                h(
                  'th',
                  {
                    key: column,
                    style: {
                      ...cellStyle,
                      fontSize: 12,
                      fontWeight: 600,
                      opacity: 0.74,
                      whiteSpace: 'nowrap',
                      borderBottom: `1px solid ${COLORS.borderStrong}`
                    }
                  },
                  column
                )
              )
            )
          ),
          h(
            'tbody',
            null,
            calls.map((call) =>
              h(
                'tr',
                { key: call.id },
                h('td', { style: { ...cellStyle, whiteSpace: 'nowrap', opacity: 0.8 } }, formatDateTime(call.at)),
                h(
                  'td',
                  { style: { ...cellStyle, whiteSpace: 'nowrap' } },
                  call.source === 'test' ? '测试' : call.keyName || '未命名密钥'
                ),
                h(
                  'td',
                  { style: { ...cellStyle, maxWidth: 220 } },
                  h('div', { style: { overflow: 'hidden', textOverflow: 'ellipsis' } }, call.model || '—'),
                  call.providerName
                    ? h('div', { style: { fontSize: 11, opacity: 0.5, overflow: 'hidden', textOverflow: 'ellipsis' } }, call.providerName)
                    : null
                ),
                h(
                  'td',
                  { style: { ...cellStyle, whiteSpace: 'nowrap' } },
                  call.ok
                    ? `${formatNumber(call.promptTokens)} + ${formatNumber(call.completionTokens)} = ${formatNumber(call.totalTokens)}`
                    : '—',
                  call.ok && call.estimated
                    ? h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 4 } }, '估算')
                    : null
                ),
                compact
                  ? null
                  : h('td', { style: { ...cellStyle, whiteSpace: 'nowrap', opacity: 0.8 } }, formatDuration(call.latencyMs)),
                h(
                  'td',
                  { style: { ...cellStyle, whiteSpace: 'nowrap', maxWidth: 260 } },
                  call.ok
                    ? h(Badge, { tone: 'ok' }, '成功')
                    : h(Badge, { tone: 'danger' }, '失败'),
                  !call.ok && call.errorMessage
                    ? h(
                        'div',
                        {
                          style: {
                            fontSize: 11,
                            opacity: 0.6,
                            marginTop: 3,
                            maxWidth: 240,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis'
                          },
                          title: call.errorMessage
                        },
                        call.errorMessage
                      )
                    : null
                )
              )
            )
          )
        )
      );
    }

    function ProviderForm({ initial, templates, onClose, onSubmit, busy }) {
      const [form, setForm] = useState(() => ({
        id: initial?.id || '',
        kind: kindOf(initial),
        name: initial?.name || '',
        baseUrl: initial?.baseUrl || '',
        model: initial?.model || '',
        apiKey: '',
        templateId: initial ? '' : 'deepseek'
      }));
      const [error, setError] = useState('');
      const update = (patch) => setForm((current) => ({ ...current, ...patch }));

      const kindTemplates = templates.filter((item) => (item.kind || 'text') === form.kind);

      const changeKind = (kind) => {
        if (kind === form.kind) return;
        const first = templates.find((item) => (item.kind || 'text') === kind) || null;
        update({
          kind,
          templateId: first?.id || '',
          baseUrl: initial ? form.baseUrl : first?.baseUrl || '',
          model: initial ? form.model : first?.model || '',
          name: initial ? form.name : ''
        });
      };

      const applyTemplate = (templateId) => {
        const template = kindTemplates.find((item) => item.id === templateId);
        if (!template) {
          update({ templateId });
          return;
        }
        update({
          templateId,
          baseUrl: template.baseUrl || form.baseUrl,
          model: template.model || form.model,
          name: form.name || template.name
        });
      };

      const submit = async () => {
        setError('');
        if (!form.name.trim()) return setError('请填写模型显示名称');
        if (!/^https?:\/\//i.test(form.baseUrl.trim())) return setError('接入地址需要以 http:// 或 https:// 开头');
        if (!form.model.trim()) return setError('请填写模型名');
        if (!form.id && !form.apiKey.trim()) return setError('请填写平台密钥');
        try {
          await onSubmit({
            id: form.id || undefined,
            kind: form.kind,
            name: form.name.trim(),
            baseUrl: form.baseUrl.trim(),
            model: form.model.trim(),
            apiKey: form.apiKey.trim()
          });
        } catch (submitError) {
          setError(submitError.message);
        }
      };

      const template = kindTemplates.find((item) => item.id === form.templateId) || null;
      const meta = KIND_META[form.kind];

      return h(
        Modal,
        {
          title: initial ? '修改模型接入' : '接入新模型',
        subtitle: '先选能力类型，再填平台地址与密钥；密钥保存在本机 SQLite 数据库（llm-workbench.sqlite）中，界面上只显示末四位。',
          onClose,
          footer: [
            h(Button, { key: 'cancel', onClick: onClose }, '取消'),
            h(Button, { key: 'ok', variant: 'primary', onClick: submit, disabled: busy }, busy ? '保存中…' : '保存')
          ].filter(Boolean)
        },
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 } },
          h(
            'div',
            { style: { gridColumn: '1 / -1' } },
            h('div', { style: labelStyle }, '能力类型'),
            h(
              'div',
              { style: { display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 2 } },
              KIND_LIST.map((kind) =>
                h(
                  'button',
                  {
                    key: kind,
                    type: 'button',
                    onClick: () => changeKind(kind),
                    style: {
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-start',
                      gap: 2,
                      padding: '8px 12px',
                      borderRadius: 10,
                      border: `1px solid ${form.kind === kind ? COLORS.accent : COLORS.borderStrong}`,
                      background: form.kind === kind ? COLORS.accentSoft : 'transparent',
                      color: form.kind === kind ? COLORS.accent : 'inherit',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                      textAlign: 'left'
                    }
                  },
                  h('span', { style: { fontSize: 12.5, fontWeight: 600 } }, KIND_META[kind].label),
                  h('span', { style: { fontSize: 11, opacity: 0.66, whiteSpace: 'nowrap' } }, KIND_META[kind].endpoint)
                )
              )
            ),
            h('div', { style: hintStyle }, `${meta.label}能力：${meta.hint}。常见模型名如 ${meta.modelHint}。`)
          ),
          initial
            ? null
            : h(
                Field,
                { label: '平台模板', hint: template?.hint || '选择模板会自动带出接入地址和常用模型名，仍可手动修改。' },
                h(
                  'select',
                  {
                    style: inputStyle,
                    value: form.templateId,
                    onChange: (event) => applyTemplate(event.target.value)
                  },
                  kindTemplates.map((item) => h('option', { key: item.id, value: item.id }, item.name))
                )
              ),
          h(
            Field,
            { label: '模型显示名称', hint: '用于在密钥与调用记录里区分，例如「DeepSeek 主力」「通义 备用」。' },
            h('input', {
              style: inputStyle,
              value: form.name,
              placeholder: '例如 DeepSeek 主力',
              onChange: (event) => update({ name: event.target.value })
            })
          ),
          h(
            Field,
            { label: '接入地址', hint: `OpenAI 兼容地址，通常以 /v1 结尾；${meta.label}会请求 ${meta.endpoint}。` },
            h('input', {
              style: inputStyle,
              value: form.baseUrl,
              placeholder: 'https://api.example.com/v1',
              onChange: (event) => update({ baseUrl: event.target.value })
            })
          ),
          h(
            Field,
            {
              label: '平台密钥',
              hint: initial ? '留空表示不修改已保存的密钥。' : '平台控制台创建的 API Key。'
            },
            h('input', {
              style: inputStyle,
              type: 'password',
              autoComplete: 'off',
              value: form.apiKey,
              placeholder: initial ? '留空则不修改' : 'sk-...',
              onChange: (event) => update({ apiKey: event.target.value })
            })
          ),
          h(
            Field,
            { label: '模型名', hint: `平台接口里的模型标识，例如 ${meta.modelHint}。` },
            h('input', {
              style: inputStyle,
              value: form.model,
              placeholder: meta.modelHint,
              onChange: (event) => update({ model: event.target.value })
            })
          ),
          error ? h('div', { style: { gridColumn: '1 / -1', color: COLORS.danger, fontSize: 12.5 } }, error) : null
        )
      );
    }

    function KeyForm({ initial, onClose, onSubmit, busy }) {
      const [form, setForm] = useState(() => ({
        id: initial?.id || '',
        name: initial?.name || '',
        effectiveAt: toLocalInputValue(initial?.effectiveAt),
        hasExpiry: Boolean(initial?.expiresAt),
        expiresAt: toLocalInputValue(initial?.expiresAt || null)
      }));
      const [error, setError] = useState('');
      const update = (patch) => setForm((current) => ({ ...current, ...patch }));

      const submit = async () => {
        setError('');
        if (!form.name.trim()) return setError('请填写密钥名称');
        const effectiveAt = toIso(form.effectiveAt);
        if (!effectiveAt) return setError('请选择有效的生效时间');
        const expiresAt = form.hasExpiry ? toIso(form.expiresAt) : null;
        if (form.hasExpiry && !expiresAt) return setError('请选择有效的失效时间');
        if (expiresAt && Date.parse(expiresAt) <= Date.parse(effectiveAt)) return setError('失效时间需要晚于生效时间');
        try {
          await onSubmit({ id: form.id || undefined, name: form.name.trim(), effectiveAt, expiresAt });
        } catch (submitError) {
          setError(submitError.message);
        }
      };

      return h(
        Modal,
        {
          title: initial ? '修改密钥' : '创建 API Key',
          subtitle: '对方调用 MCP 时需要带上这个密钥；只有处于生效时间区间内才会放行，停用后立即失效。',
          onClose,
          footer: [h(Button, { key: 'cancel', onClick: onClose }, '取消'), h(Button, { key: 'ok', variant: 'primary', onClick: submit, disabled: busy }, busy ? '提交中…' : '确定')]
        },
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 14 } },
          h(
            Field,
            { label: '密钥名称', hint: '按使用人、团队或用途命名，便于在调用记录里区分。' },
            h('input', {
              style: inputStyle,
              value: form.name,
              placeholder: '例如 张三 · 客服机器人',
              onChange: (event) => update({ name: event.target.value })
            })
          ),
          h(
            Field,
            { label: '生效时间', hint: '到达该时间后才会放行；填入当前时间表示立即生效。' },
            h('input', {
              style: inputStyle,
              type: 'datetime-local',
              value: form.effectiveAt,
              onChange: (event) => update({ effectiveAt: event.target.value })
            })
          ),
          h(
            'div',
            { style: { gridColumn: '1 / -1', display: 'flex', flexDirection: 'column', gap: 10 } },
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' } },
              h('input', {
                type: 'checkbox',
                checked: form.hasExpiry,
                onChange: (event) => update({ hasExpiry: event.target.checked, expiresAt: toLocalInputValue(null) })
              }),
              '设置失效时间（到期后自动拒绝调用）'
            ),
            form.hasExpiry
              ? h(
                  Field,
                  { label: '失效时间' },
                  h('input', {
                    style: { ...inputStyle, maxWidth: 260 },
                    type: 'datetime-local',
                    value: form.expiresAt,
                    onChange: (event) => update({ expiresAt: event.target.value })
                  })
                )
              : null
          ),
          error ? h('div', { style: { gridColumn: '1 / -1', color: COLORS.danger, fontSize: 12.5 } }, error) : null
        )
      );
    }

    function RevealKeyModal({ token, keyName, title = '完整密钥', onClose }) {
      return h(
        Modal,
        {
          title,
          subtitle: `「${keyName}」的完整密钥，可点「复制密钥」复制；关闭后仍可在密钥列表里点「复制密钥」再次查看。`,
          onClose,
          width: 620,
          footer: [h(Button, { key: 'ok', variant: 'primary', onClick: onClose }, '关闭')]
        },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          h(
            'div',
            {
              style: {
                border: `1px solid ${COLORS.borderStrong}`,
                borderRadius: 10,
                padding: '10px 12px',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 13,
                wordBreak: 'break-all',
                background: COLORS.surface
              }
            },
            token
          ),
          h('div', { style: { display: 'flex', gap: 10, flexWrap: 'wrap' } }, h(CopyButton, { text: token, label: '复制密钥' })),
          h(
            'div',
            { style: { fontSize: 12, opacity: 0.66, lineHeight: 1.6 } },
            '调用方式：在请求头里加 ',
            h('code', null, 'Authorization: Bearer '),
            '加这个密钥。列表里只显示前缀，点「复制密钥」可随时再次查看完整值。'
          )
        )
      );
    }

    const MCP_FALLBACK_URL =
      typeof location !== 'undefined' ? `${location.origin}/mcp/llm-workbench` : '/mcp/llm-workbench';

    function McpCard({ mcp, fallbackUrl }) {
      const url = mcp?.url || fallbackUrl;
      const registered = mcp?.registered === true;
      return h(
        Card,
        { title: '对外开放 MCP', subtitle: '本机客户端可用，需带 API Key' },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
          registered
            ? null
            : h(
                'div',
                { style: { fontSize: 12.5, color: COLORS.warn, lineHeight: 1.6 } },
                'MCP 入口暂未就绪',
                mcp?.error ? `：${mcp.error}` : '（宿主暂未提供 WebServer 入口，可稍后重试或重启 Harness）'
              ),
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', { style: { fontSize: 11.5, opacity: 0.6 } }, 'MCP 地址（HTTP JSON-RPC）'),
            h(
              'div',
              {
                style: {
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  flexWrap: 'wrap',
                  border: `1px solid ${COLORS.border}`,
                  borderRadius: 9,
                  padding: '6px 10px',
                  background: COLORS.surface
                }
              },
              h(
                'code',
                { style: { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, wordBreak: 'break-all' } },
                url
              ),
              h('div', { style: { marginLeft: 'auto' } }, h(CopyButton, { text: url }))
            )
          ),
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
            h('div', { style: { fontSize: 11.5, opacity: 0.6 } }, '鉴权请求头'),
            h(
              'div',
              {
                style: {
                  border: `1px solid ${COLORS.border}`,
                  borderRadius: 9,
                  padding: '6px 10px',
                  background: COLORS.surface,
                  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                  fontSize: 12.5,
                  wordBreak: 'break-all'
                }
              },
              'Authorization: Bearer lwk_…'
            )
          ),
          h(
            'div',
            { style: { fontSize: 12, opacity: 0.7, lineHeight: 1.7 } },
            '可用工具：',
            h('code', null, 'llm_list_models'),
            ' 查看已接入模型；',
            h('code', null, 'llm_chat'),
            ' 文字对话、',
            h('code', null, 'llm_vision'),
            ' 图像理解、',
            h('code', null, 'llm_transcribe'),
            ' 语音转写、',
            h('code', null, 'llm_embed'),
            ' 文本向量化。没有携带密钥、密钥停用、未到生效时间或已过期时一律拒绝，并记录下来。'
          )
        )
      );
    }

    function PromptCard({ data }) {
      const prompt = data?.prompt || '';
      const skills = data?.skills || {};
      const origin = typeof location !== 'undefined' ? location.origin : '';
      const skillsUrl = skills.path ? `${origin}${skills.path}` : '';
      return h(
        Card,
        {
          title: '调用提示词',
          subtitle: '发给其他 AI，让它先读取 SKILLS 教程再调用本工作台',
          extra: [
            skills.version ? h(Badge, { key: 'v', tone: 'muted' }, `教程 ${skills.version}`) : null,
            h(CopyButton, { key: 'copy', text: prompt, label: '复制提示词' })
          ]
        },
        h(
          'pre',
          {
            style: {
              margin: '0 0 10px',
              padding: '12px 14px',
              border: `1px solid ${COLORS.border}`,
              borderRadius: 9,
              background: COLORS.surface,
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 12.5,
              lineHeight: 1.7
            }
          },
          prompt || '提示词暂不可用，请刷新后重试。'
        ),
        h(
          'div',
          { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.7 } },
          '教程地址（内容可能会更新）：',
          h('code', null, skillsUrl || skills.path || '/open/llm-workbench/skills'),
          '，可在「SKILLS 教程」页签查看和编辑。'
        )
      );
    }

    function Overview({ data, goTab }) {
      const { stats, providers, keys } = data;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 18 } },
        h(PageHead, {
          title: '概览',
          description: '统一接入多个平台的大模型（文字、视觉、语音、向量），并在这里查看调用量、token 用量与调用提示词。'
        }),
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12 } },
          h(Stat, { label: '今日调用', value: formatNumber(stats.todayCalls), unit: '次', detail: `失败 ${formatNumber(stats.todayFailed)} 次` }),
          h(Stat, { label: '今日 token', value: formatNumber(stats.todayTokens), unit: 'tokens', detail: '按平台返回用量累计' }),
          h(Stat, { label: '近 7 天调用', value: formatNumber(stats.weekCalls), unit: '次', detail: `${formatNumber(stats.weekTokens)} tokens` }),
          h(Stat, {
            label: '可用模型 / 有效密钥',
            value: `${formatNumber(stats.modelCount)} / ${formatNumber(stats.activeKeys)}`,
            detail: keys.length ? `共 ${formatNumber(keys.length)} 个密钥` : '还没创建密钥'
          })
        ),
        h(
          'div',
          { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: 10 } },
          KIND_LIST.map((kind) => {
            const count = (data.kinds || []).find((item) => item.id === kind)?.count ?? providers.filter((provider) => kindOf(provider) === kind).length;
            return h(Stat, {
              key: kind,
              label: `${KIND_META[kind].label}模型`,
              value: formatNumber(count),
              detail: KIND_META[kind].endpoint
            });
          })
        ),
        providers.length === 0
          ? h(EmptyState, {
              title: '先接入第一个模型',
              description: '支持文字、视觉、语音、向量四类能力：选模板、填平台密钥和模型名即可接入；接入后就能在「密钥」里发 API Key 走 MCP，也能直接在「试跑」里验证效果。',
              actionLabel: '去接入模型',
              onAction: () => goTab('models')
            })
          : null,
        h(PromptCard, { data })
      );
    }

    function ModelsTab({ data, onOpenCreate, onEdit, onTest, onDelete, testingId }) {
      const { providers, templates } = data;
      const [kindFilter, setKindFilter] = useState('');
      const cellStyle = {
        padding: '11px 12px',
        borderBottom: `1px solid ${COLORS.border}`,
        fontSize: 13,
        textAlign: 'left',
        verticalAlign: 'middle'
      };
      const counts = KIND_LIST.map((kind) => ({
        kind,
        count: providers.filter((provider) => kindOf(provider) === kind).length
      }));
      const visible = kindFilter ? providers.filter((provider) => kindOf(provider) === kindFilter) : providers;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
        h(PageHead, {
          title: '模型',
          description: `已接入 ${formatNumber(providers.length)} 个模型，按能力分四类：文字（/chat/completions）、视觉（chat + image_url）、语音（/audio/transcriptions）、向量（/embeddings）。平台密钥只保存在本机，界面只显示末四位。`,
          extra: h(Button, { variant: 'primary', onClick: onOpenCreate }, '接入新模型')
        }),
        h(
          'div',
          { style: { display: 'flex', gap: 8, flexWrap: 'wrap' } },
          h(
            Button,
            { variant: kindFilter === '' ? 'primary' : 'quiet', onClick: () => setKindFilter('') },
            `全部 ${formatNumber(providers.length)}`
          ),
          counts.map((item) =>
            h(
              Button,
              {
                key: item.kind,
                variant: kindFilter === item.kind ? 'primary' : 'quiet',
                onClick: () => setKindFilter(item.kind)
              },
              `${KIND_META[item.kind].label} ${formatNumber(item.count)}`
            )
          )
        ),
        visible.length === 0
          ? h(EmptyState, {
              title: kindFilter ? `还没有接入「${KIND_META[kindFilter].label}」模型` : '还没有接入模型',
              description: kindFilter
                ? `${KIND_META[kindFilter].hint}；常见模型名如 ${KIND_META[kindFilter].modelHint}，填入兼容 ${KIND_META[kindFilter].endpoint} 的平台地址即可。`
                : '支持文字、视觉、语音、向量四类能力，每类都有常见平台模板，也可以填写任意 OpenAI 兼容地址。',
              actionLabel: '接入模型',
              onAction: onOpenCreate
            })
          : h(
              'div',
              { style: { overflowX: 'auto', border: `1px solid ${COLORS.border}`, borderRadius: 14 } },
              h(
                'table',
                { className: 'llmwb-table', style: { width: '100%', borderCollapse: 'collapse', minWidth: 720 } },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    ['名称', '类型', '接入地址', '模型名', '最近测试', '操作'].map((column) =>
                      h(
                        'th',
                        {
                          key: column,
                          style: {
                            ...cellStyle,
                            fontSize: 12,
                            opacity: 0.74,
                            fontWeight: 600,
                            borderBottom: `1px solid ${COLORS.borderStrong}`,
                            whiteSpace: 'nowrap'
                          }
                        },
                        column
                      )
                    )
                  )
                ),
                h(
                  'tbody',
                  null,
                  visible.map((provider) =>
                    h(
                      'tr',
                      { key: provider.id },
                      h('td', { style: { ...cellStyle, fontWeight: 600, whiteSpace: 'nowrap' } }, provider.name),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'nowrap' } },
                        h(
                          'span',
                          {
                            style: {
                              display: 'inline-block',
                              padding: '1px 8px',
                              borderRadius: 999,
                              border: `1px solid ${COLORS.borderStrong}`,
                              fontSize: 11,
                              color: COLORS.accent
                            }
                          },
                          kindLabel(provider)
                        )
                      ),
                      h(
                        'td',
                        { style: { ...cellStyle, maxWidth: 260 } },
                        h(
                          'div',
                          { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', opacity: 0.8 } },
                          provider.baseUrl
                        ),
                        h('div', { style: { fontSize: 11, opacity: 0.5 } }, `密钥 ${provider.maskedKey || '未保存'}`)
                      ),
                      h('td', { style: { ...cellStyle, whiteSpace: 'nowrap' } }, h('code', null, provider.model)),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'nowrap' } },
                        provider.lastTest
                          ? h(
                              'span',
                              { style: { display: 'inline-flex', alignItems: 'center', gap: 6 } },
                              h(Badge, { tone: provider.lastTest.ok ? 'ok' : 'danger' }, provider.lastTest.ok ? '正常' : '异常'),
                              h('span', { style: { fontSize: 11, opacity: 0.6 } }, formatDateTime(provider.lastTest.at))
                            )
                          : h('span', { style: { fontSize: 11.5, opacity: 0.5 } }, '尚未测试')
                      ),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'nowrap' } },
                        h(
                          'div',
                          { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                          h(
                            Button,
                            { variant: 'quiet', onClick: () => onTest(provider), disabled: testingId === provider.id },
                            testingId === provider.id ? '测试中…' : '测试连接'
                          ),
                          h(Button, { variant: 'quiet', onClick: () => onEdit(provider) }, '编辑'),
                          h(Button, { variant: 'quiet', onClick: () => onDelete(provider) }, h('span', { style: { color: COLORS.danger } }, '删除'))
                        )
                      )
                    )
                  )
                )
              )
            ),
        h(
          'div',
          { style: { fontSize: 11.5, opacity: 0.55, lineHeight: 1.7 } },
          KIND_LIST.map((kind) => {
            const names = templates.filter((item) => (item.kind || 'text') === kind).map((item) => item.name);
            return names.length ? `${KIND_META[kind].label}模板：${names.join('、')}。` : '';
          }).filter(Boolean).join(' ')
        )
      );
    }

    function KeysTab({ data, onOpenCreate, onEdit, onToggle, onDelete, onReveal }) {
      const { keys, mcp } = data;
      const cellStyle = {
        padding: '11px 12px',
        borderBottom: `1px solid ${COLORS.border}`,
        fontSize: 13,
        textAlign: 'left',
        verticalAlign: 'middle'
      };
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
        h(PageHead, {
          title: '密钥',
          description: '密钥用于对外开放 MCP 调用：列表只显示前缀，点「复制密钥」可随时查看完整值（方便调试）。可以设置生效时间与失效时间，也可以随时停用。',
          extra: h(Button, { variant: 'primary', onClick: onOpenCreate }, '创建密钥')
        }),
        keys.length === 0
          ? h(EmptyState, {
              title: '还没有 API Key',
              description: '创建密钥后，把「MCP 地址 + Authorization: Bearer 密钥」交给调用方即可；未生效或已过期会被拒绝并记录。',
              actionLabel: '创建第一个密钥',
              onAction: onOpenCreate
            })
          : h(
              'div',
              { style: { overflowX: 'auto', border: `1px solid ${COLORS.border}`, borderRadius: 14 } },
              h(
                'table',
                { className: 'llmwb-table', style: { width: '100%', borderCollapse: 'collapse', minWidth: 840 } },
                h(
                  'thead',
                  null,
                  h(
                    'tr',
                    null,
                    ['名称', '密钥', '生效时间', '失效时间', '状态', '最近使用', '操作'].map((column) =>
                      h(
                        'th',
                        {
                          key: column,
                          style: {
                            ...cellStyle,
                            fontSize: 12,
                            opacity: 0.74,
                            fontWeight: 600,
                            borderBottom: `1px solid ${COLORS.borderStrong}`,
                            whiteSpace: 'nowrap'
                          }
                        },
                        column
                      )
                    )
                  )
                ),
                h(
                  'tbody',
                  null,
                  keys.map((key) =>
                    h(
                      'tr',
                      { key: key.id },
                      h('td', { style: { ...cellStyle, fontWeight: 600, whiteSpace: 'nowrap' } }, key.name),
                      h('td', { style: { ...cellStyle, whiteSpace: 'nowrap' } }, h('code', null, `${key.prefix}…`)),
                      h('td', { style: { ...cellStyle, whiteSpace: 'nowrap', opacity: 0.82 } }, formatDateTime(key.effectiveAt)),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'nowrap', opacity: 0.82 } },
                        key.expiresAt ? formatDateTime(key.expiresAt) : '长期有效'
                      ),
                      h('td', { style: { ...cellStyle, whiteSpace: 'nowrap' } }, h(StatusPill, { status: key.status })),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'nowrap', opacity: 0.82 } },
                        key.lastUsedAt ? formatDateTime(key.lastUsedAt) : '—',
                        h('div', { style: { fontSize: 11, opacity: 0.55 } }, `调用 ${formatNumber(key.usageCount)} 次`)
                      ),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'nowrap' } },
                          h(
                            'div',
                            { style: { display: 'flex', gap: 6, flexWrap: 'wrap' } },
                            h(Button, { variant: 'quiet', onClick: () => onReveal(key) }, '复制密钥'),
                            h(
                              Button,
                              { variant: 'quiet', onClick: () => onToggle(key) },
                            key.enabled ? '停用' : '启用'
                          ),
                          h(Button, { variant: 'quiet', onClick: () => onEdit(key) }, '编辑'),
                          h(Button, { variant: 'quiet', onClick: () => onDelete(key) }, h('span', { style: { color: COLORS.danger } }, '删除'))
                        )
                      )
                    )
                  )
                )
              )
            ),
        h(McpCard, { mcp, fallbackUrl: MCP_FALLBACK_URL })
      );
    }

    function CallsTab({ data, calls, filters, setFilters, onReload, onClear, clearing, loading, paging, onPageChange, onPageSizeChange }) {
      const [detail, setDetail] = useState(null);
      const cellStyle = { fontSize: 12.5, padding: '9px 11px', border: `1px solid ${COLORS.border}`, textAlign: 'left', whiteSpace: 'nowrap' };
      const pageTokens = calls.reduce((sum, call) => sum + (Number(call.totalTokens) || 0), 0);
      const totalTokens = paging && paging.totalTokens != null ? paging.totalTokens : pageTokens;
      const totalCount = paging ? paging.total : calls.length;
      const currentPage = paging ? paging.page : 1;
      const totalPages = paging ? paging.totalPages : 1;
      const pageSize = paging ? paging.pageSize : 20;
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
        h(PageHead, {
          title: '调用记录',
          description: '按时间、密钥、结果和类型筛选调用记录；token 用量按平台返回统计，平台未返回时按字符估算并标注「估算」。点「查看」可看提问与回复全文（单条最多保存 2 万字符）。'
        }),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: 12,
              flexWrap: 'wrap',
              alignItems: 'flex-end',
              padding: '12px 14px',
              border: `1px solid ${COLORS.border}`,
              borderRadius: 14,
              background: COLORS.surfaceSoft
            }
          },
          h(
            Field,
            { label: '时间范围' },
            h(
              'select',
              {
                style: { ...inputStyle, width: 140 },
                value: filters.range,
                onChange: (event) => setFilters({ ...filters, range: event.target.value })
              },
              h('option', { value: 'today' }, '今天'),
              h('option', { value: '7d' }, '近 7 天'),
              h('option', { value: '30d' }, '近 30 天'),
              h('option', { value: 'all' }, '全部')
            )
          ),
          h(
            Field,
            { label: '密钥' },
            h(
              'select',
              {
                style: { ...inputStyle, width: 190 },
                value: filters.keyId,
                onChange: (event) => setFilters({ ...filters, keyId: event.target.value })
              },
              h('option', { value: '' }, '全部密钥'),
              data.keys.map((key) => h('option', { key: key.id, value: key.id }, key.name))
            )
          ),
          h(
            Field,
            { label: '结果' },
            h(
              'select',
              {
                style: { ...inputStyle, width: 130 },
                value: filters.status,
                onChange: (event) => setFilters({ ...filters, status: event.target.value })
              },
              h('option', { value: '' }, '全部'),
              h('option', { value: 'ok' }, '成功'),
              h('option', { value: 'failed' }, '失败')
            )
          ),
          h(
            Field,
            { label: '类型' },
            h(
              'select',
              {
                style: { ...inputStyle, width: 130 },
                value: filters.kind || '',
                onChange: (event) => setFilters({ ...filters, kind: event.target.value })
              },
              h('option', { value: '' }, '全部'),
              KIND_LIST.map((kind) => h('option', { key: kind, value: kind }, KIND_META[kind].label))
            )
          ),
          h(
            'div',
            { style: { marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 } },
          h(
              'div',
              { style: { fontSize: 12, opacity: 0.62 } },
              `共 ${formatNumber(totalCount)} 条 · 合计 ${formatNumber(totalTokens)} tokens · 第 ${currentPage}/${totalPages} 页`
            ),
            h(Button, { variant: 'ghost', onClick: onReload, disabled: loading }, loading ? '加载中…' : '刷新'),
            h(Button, { variant: 'danger', onClick: onClear, disabled: loading || clearing }, clearing ? '清空中…' : '清空日志')
          )
        ),
        h(
          'div',
          { style: { overflowX: 'auto', border: `1px solid ${COLORS.border}`, borderRadius: 14 } },
          h(
            'table',
            { className: 'llmwb-table', style: { width: '100%', borderCollapse: 'collapse', minWidth: 980 } },
            h(
              'thead',
              null,
              h(
                'tr',
                { style: { background: COLORS.surface } },
                ['时间', '调用方', '类型', '模型', '问答', '提示 token', '回复 token', '合计', '耗时', '结果'].map((column) =>
                  h('th', { key: column, style: { ...cellStyle, fontWeight: 600, opacity: 0.74, borderColor: COLORS.border } }, column)
                )
              )
            ),
            h(
              'tbody',
              null,
              calls.length === 0
                ? h(
                    'tr',
                    null,
                    h('td', { colSpan: 10, style: { ...cellStyle, textAlign: 'center', opacity: 0.7, padding: '22px 12px' } }, '当前筛选条件下没有调用记录。')
                  )
                : calls.map((call) =>
                    h(
                      'tr',
                      { key: call.id },
                      h('td', { style: cellStyle }, formatDateTime(call.at)),
                      h(
                        'td',
                        { style: cellStyle },
                        call.source === 'test' ? '测试' : call.source === 'ui' ? '界面试跑' : call.keyName || '未命名密钥',
                        call.source === 'test'
                          ? h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 4 } }, '模型测试')
                          : call.source === 'ui'
                            ? h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 4 } }, '试跑页')
                            : null
                      ),
                      h('td', { style: cellStyle }, KIND_META[call.kind]?.label || KIND_META.text.label),
                      h(
                        'td',
                        { style: { ...cellStyle, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis' } },
                        call.model || '—'
                      ),
                      h(
                        'td',
                        { style: { ...cellStyle, maxWidth: 240, whiteSpace: 'normal' } },
                        h(
                          'div',
                          { style: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 } },
                          h(
                            'span',
                            {
                              style: {
                                flex: '1 1 auto',
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                whiteSpace: 'nowrap',
                                opacity: typeof call.prompt === 'string' && call.prompt ? 0.78 : 0.5
                              },
                              title: typeof call.prompt === 'string' ? call.prompt.slice(0, 300) : ''
                            },
                            typeof call.prompt === 'string' && call.prompt
                              ? call.prompt.replace(/\s+/g, ' ').slice(0, 40)
                              : '查看'
                          ),
                          h(Button, { variant: 'ghost', onClick: () => setDetail(call) }, '查看')
                        )
                      ),
                      h('td', { style: cellStyle }, call.ok ? formatNumber(call.promptTokens) : '—'),
                      h('td', { style: cellStyle }, call.ok ? formatNumber(call.completionTokens) : '—'),
                      h(
                        'td',
                        { style: cellStyle },
                        call.ok ? formatNumber(call.totalTokens) : '—',
                        call.ok && call.estimated ? h('span', { style: { fontSize: 10.5, opacity: 0.55, marginLeft: 4 } }, '估算') : null
                      ),
                      h('td', { style: cellStyle }, formatDuration(call.latencyMs)),
                      h(
                        'td',
                        { style: { ...cellStyle, whiteSpace: 'normal', maxWidth: 300 } },
                        call.ok ? h(Badge, { tone: 'ok' }, '成功') : h(Badge, { tone: 'danger' }, '失败'),
                        !call.ok && call.errorMessage
                          ? h('div', { style: { fontSize: 11, opacity: 0.62, marginTop: 3, whiteSpace: 'normal' } }, call.errorMessage)
                          : null
                      )
                    )
                  )
            )
          )
        ),
        h(
          'div',
          {
            style: {
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
              padding: '0 2px'
            }
          },
          h('div', { style: { fontSize: 12.5, opacity: 0.65 } }, `共 ${formatNumber(totalCount)} 条记录，第 ${currentPage} / ${totalPages} 页`),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
            h('span', { style: { fontSize: 12.5, opacity: 0.65 } }, '每页'),
            h(
              'select',
              {
                style: { ...inputStyle, width: 92 },
                value: String(pageSize),
                disabled: loading,
                onChange: (event) => onPageSizeChange(Number(event.target.value))
              },
              [10, 20, 50, 100].map((size) => h('option', { key: size, value: String(size) }, `${size} 条`))
            ),
            h(
              Button,
              { variant: 'ghost', disabled: loading || currentPage <= 1, onClick: () => onPageChange(currentPage - 1) },
              '上一页'
            ),
            h(
              Button,
              { variant: 'ghost', disabled: loading || currentPage >= totalPages, onClick: () => onPageChange(currentPage + 1) },
              '下一页'
            )
          )
        ),
        detail ? h(CallDetailModal, { call: detail, onClose: () => setDetail(null) }) : null
      );
    }

    function CallDetailModal({ call, onClose }) {
      const sourceLabel =
        call.source === 'test'
          ? '测试（模型测试）'
          : call.source === 'ui'
            ? '界面试跑'
            : call.source === 'mcp'
              ? `${call.keyName || '未命名密钥'} · MCP 调用`
              : call.source === 'http'
                ? `${call.keyName || '未命名密钥'} · 开放接口`
                : call.keyName || '未知调用方';
      const kindLabel = KIND_META[call.kind]?.label || KIND_META.text.label;
      const meta = [
        ['时间', formatDateTime(call.at)],
        ['调用方', sourceLabel],
        ['类型', kindLabel],
        ['模型', call.model || '—'],
        ['提供方', call.providerName || '—'],
        [
          'token',
          call.ok
            ? `${formatNumber(call.promptTokens)} + ${formatNumber(call.completionTokens)} = ${formatNumber(call.totalTokens)}${call.estimated ? '（估算）' : ''}`
            : '—'
        ],
        ['耗时', formatDuration(call.latencyMs)],
        ['结果', call.ok ? '成功' : `失败：${call.errorMessage || '调用失败'}`]
      ];
      const textBlock = (label, text, fallback) =>
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 8 } },
            h('span', { style: { fontSize: 12.5, fontWeight: 600, opacity: 0.78 } }, label),
            text ? h(CopyButton, { text, label: '复制' }) : null
          ),
          h(
            'pre',
            {
              style: {
                margin: 0,
                padding: '12px 14px',
                border: `1px solid ${COLORS.border}`,
                borderRadius: 10,
                background: COLORS.surface,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                fontSize: 12.5,
                lineHeight: 1.7,
                maxHeight: 280,
                overflowY: 'auto'
              }
            },
            text || fallback
          )
        );
      return h(
        Modal,
        {
          title: '调用详情',
          subtitle: `${formatDateTime(call.at)} · ${kindLabel} · ${sourceLabel}`,
          onClose,
          width: 760,
          footer: [h(Button, { key: 'ok', variant: 'primary', onClick: onClose }, '关闭')]
        },
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
          h(
            'div',
            { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 } },
            meta.map(([label, value]) =>
              h(
                'div',
                { key: label, style: { fontSize: 12.5, opacity: 0.82, lineHeight: 1.6 } },
                h('span', { style: { opacity: 0.6, marginRight: 6 } }, label),
                value
              )
            )
          ),
          textBlock('提问', typeof call.prompt === 'string' ? call.prompt : '', '这条记录没有保存提问内容（旧版本记录，或调用在发出前就失败了）。'),
          textBlock(
            '回复',
            typeof call.reply === 'string' ? call.reply : '',
            call.ok ? '这条记录没有保存回复内容（旧版本记录，或该类型没有文本回复）。' : '调用失败，没有回复。'
          )
        )
      );
    }

    // 试跑：直接在界面里验证四类能力，不用先发密钥、也不用去 MCP 客户端里绕一圈。
    function PlaygroundTab({ data, mode, setMode, state, onRun, onClear, goTab }) {
      const [text, setText] = useState('用三句话说明什么是 OpenAI 兼容接口。');
      const [prompt, setPrompt] = useState('请描述这张图片里有什么。');
      const [imageUrl, setImageUrl] = useState('');
      const [imageBase64, setImageBase64] = useState('');
      const [imageName, setImageName] = useState('');
      const [audioUrl, setAudioUrl] = useState('');
      const [audioBase64, setAudioBase64] = useState('');
      const [audioName, setAudioName] = useState('');
      const [embedInput, setEmbedInput] = useState('向量可以把文本映射成可以比较的数字。');
      const [language, setLanguage] = useState('');
      const [providerId, setProviderId] = useState('');

      const meta = KIND_META[mode];
      const pool = data.providers.filter((provider) => kindOf(provider) === mode);
      const result = state.result;
      const textResult = result && (mode === 'embedding' ? JSON.stringify(result.payload, null, 2) : result.payload?.text || '');
      const busy = state.busy;

      const pickFile = (file, kind) => {
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          const value = String(reader.result || '');
          const base64 = value.includes(',') ? value.slice(value.indexOf(',') + 1) : value;
          if (kind === 'image') {
            setImageBase64(base64);
            setImageName(file.name);
            setImageUrl('');
          } else {
            setAudioBase64(base64);
            setAudioName(file.name);
            setAudioUrl('');
          }
        };
        reader.readAsDataURL(file);
      };

      const mimeOf = (name, fallback) => {
        if (!name) return undefined;
        if (/\.(jpe?g)$/i.test(name)) return 'image/jpeg';
        if (/\.png$/i.test(name)) return 'image/png';
        if (/\.webp$/i.test(name)) return 'image/webp';
        if (/\.(mp3)$/i.test(name)) return 'audio/mpeg';
        if (/\.(wav)$/i.test(name)) return 'audio/wav';
        if (/\.(m4a)$/i.test(name)) return 'audio/mp4';
        if (/\.(webm)$/i.test(name)) return 'audio/webm';
        return fallback;
      };

      const run = () =>
        onRun({
          mode,
          provider: providerId || undefined,
          prompt: mode === 'vision' ? prompt : text,
          imageUrl: imageUrl || undefined,
          imageBase64: imageBase64 || undefined,
          mimeType: mode === 'vision' ? mimeOf(imageName, 'image/png') : mimeOf(audioName, 'audio/mpeg'),
          audioUrl: audioUrl || undefined,
          audioBase64: audioBase64 || undefined,
          filename: audioName || undefined,
          language: language || undefined,
          input: embedInput
        });

      const canRun =
        mode === 'text'
          ? !!text.trim()
          : mode === 'vision'
            ? !!prompt.trim() && (!!imageUrl.trim() || !!imageBase64)
            : mode === 'audio'
              ? !!audioUrl.trim() || !!audioBase64
              : !!embedInput.trim();

      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
        h(PageHead, {
          title: '试跑',
          description: '直接在面板里对已接入的模型发一次请求，结果会写入「调用记录」，调用方记为「界面试跑」。'
        }),
        h(
          'div',
          { style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } },
          KIND_LIST.map((kind) =>
            h(
              Button,
              { key: kind, variant: mode === kind ? 'primary' : 'quiet', onClick: () => { setMode(kind); setProviderId(''); onClear(); } },
              KIND_META[kind].label
            )
          ),
          h('div', { style: { marginLeft: 'auto', fontSize: 12, opacity: 0.62 } }, `${meta.endpoint} · ${meta.hint}`)
        ),
        h(
          Card,
          { title: `${meta.label}试跑`, subtitle: '用已接入的模型直接发一次请求，结果会写入「调用记录」，调用方记为「界面试跑」。' },
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: 12 } },
            pool.length === 0
              ? h(
                  'div',
                  { style: { display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' } },
                  h('span', { style: { fontSize: 12.5, opacity: 0.7 } }, `还没有接入「${meta.label}」模型；常见模型名如 ${meta.modelHint}。`),
                  h(Button, { variant: 'primary', onClick: () => goTab('models') }, '去接入')
                )
              : h(
                  Field,
                  { label: '使用模型', hint: '留空时，这类模型只有一个就直接用，有多个按最近添加的顺序取第一个。' },
                  h(
                    'select',
                    { style: inputStyle, value: providerId, onChange: (event) => setProviderId(event.target.value) },
                    h('option', { value: '' }, pool.length === 1 ? `${pool[0].name}（${pool[0].model}）` : `自动选择（${formatNumber(pool.length)} 个可用）`),
                    pool.map((provider) => h('option', { key: provider.id, value: provider.id }, `${provider.name} · ${provider.model}`))
                  )
                ),
            mode === 'text'
              ? h(
                  Field,
                  { label: '提示词', hint: '按 chat 消息发送；返回内容与 token 用量都会记录。' },
                  h('textarea', {
                    style: { ...inputStyle, minHeight: 96, resize: 'vertical', lineHeight: 1.6 },
                    value: text,
                    onChange: (event) => setText(event.target.value)
                  })
                )
              : null,
            mode === 'vision'
              ? h(
                  'div',
                  { style: { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' } },
                  h(
                    Field,
                    { label: '问题', hint: '会同时发送图片与这段文字。' },
                    h('textarea', {
                      style: { ...inputStyle, minHeight: 72, resize: 'vertical', lineHeight: 1.6 },
                      value: prompt,
                      onChange: (event) => setPrompt(event.target.value)
                    })
                  ),
                  h(
                    Field,
                    { label: '图片地址或本地图片', hint: '支持 https 图片地址，或选择本地图片（base64 发送，不超过 8MB）。' },
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
                      h('input', {
                        key: 'url',
                        style: inputStyle,
                        value: imageUrl,
                        placeholder: 'https://example.com/cat.png',
                        onChange: (event) => {
                          setImageUrl(event.target.value);
                          if (event.target.value) {
                            setImageBase64('');
                            setImageName('');
                          }
                        }
                      }),
                      h(
                        'div',
                        { key: 'file', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('input', {
                          type: 'file',
                          accept: 'image/png,image/jpeg,image/webp',
                          style: { fontSize: 12 },
                          onChange: (event) => pickFile(event.target.files?.[0], 'image')
                        }),
                        imageName ? h('span', { style: { fontSize: 11.5, opacity: 0.66 } }, `已选 ${imageName}`) : null
                      )
                    ])
                  )
                )
              : null,
            mode === 'audio'
              ? h(
                  'div',
                  { style: { display: 'grid', gap: 12, gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))' } },
                  h(
                    Field,
                    { label: '音频地址或本地音频', hint: '支持 https 音频地址，或选择本地音频（base64 发送，不超过 20MB）。' },
                    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 8 } }, [
                      h('input', {
                        key: 'url',
                        style: inputStyle,
                        value: audioUrl,
                        placeholder: 'https://example.com/meeting.mp3',
                        onChange: (event) => {
                          setAudioUrl(event.target.value);
                          if (event.target.value) {
                            setAudioBase64('');
                            setAudioName('');
                          }
                        }
                      }),
                      h(
                        'div',
                        { key: 'file', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                        h('input', {
                          type: 'file',
                          accept: 'audio/mpeg,audio/wav,audio/mp4,audio/webm',
                          style: { fontSize: 12 },
                          onChange: (event) => pickFile(event.target.files?.[0], 'audio')
                        }),
                        audioName ? h('span', { style: { fontSize: 11.5, opacity: 0.66 } }, `已选 ${audioName}`) : null
                      )
                    ])
                  ),
                  h(
                    Field,
                    { label: '语言（可选）', hint: 'ISO-639-1，例如 zh、en；留空由平台自动识别。' },
                    h('input', {
                      style: inputStyle,
                      value: language,
                      placeholder: 'zh',
                      onChange: (event) => setLanguage(event.target.value)
                    })
                  )
                )
              : null,
            mode === 'embedding'
              ? h(
                  Field,
                  { label: '要转向量的文本', hint: '一行一条，最多 64 条；返回维度、条数和前 8 维预览。' },
                  h('textarea', {
                    style: { ...inputStyle, minHeight: 86, resize: 'vertical', lineHeight: 1.6 },
                    value: embedInput,
                    onChange: (event) => setEmbedInput(event.target.value)
                  })
                )
              : null,
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: 10 } },
              h(Button, { variant: 'primary', onClick: run, disabled: busy || !canRun || pool.length === 0 }, busy ? '请求中…' : `发送${meta.label}请求`),
              h(Button, { variant: 'quiet', onClick: onClear, disabled: busy }, '清空结果')
            )
          )
        ),
        state.error
          ? h(
              Card,
              { title: '请求失败' },
              h('div', { style: { fontSize: 12.5, color: COLORS.danger, whiteSpace: 'pre-wrap', lineHeight: 1.7 } }, state.error)
            )
          : result
            ? h(
                Card,
                {
                  title: '返回结果',
                  subtitle: `${result.payload?.provider?.name || ''}${result.payload?.provider?.model ? ` · ${result.payload.provider.model}` : ''}${
                    result.payload?.latencyMs != null ? ` · ${formatDuration(result.payload.latencyMs)}` : ''
                  }${result.payload?.usage ? ` · ${formatNumber(result.payload.usage.totalTokens || 0)} tokens` : ''}`
                },
                h(
                  'div',
                  { style: { display: 'flex', flexDirection: 'column', gap: 10 } },
                  h('div', { style: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' } }, [
                    textResult ? h(CopyButton, { key: 'copy', text: textResult, label: '复制结果' }) : null,
                    result.payload?.audioSeconds
                      ? h('span', { key: 'dur', style: { fontSize: 11.5, opacity: 0.66 } }, `音频时长 ${result.payload.audioSeconds}s`)
                      : null,
                    result.payload?.language
                      ? h('span', { key: 'lang', style: { fontSize: 11.5, opacity: 0.66 } }, `识别语言 ${result.payload.language}`)
                      : null
                  ]),
                  h(
                    'pre',
                    {
                      style: {
                        margin: 0,
                        padding: 12,
                        borderRadius: 10,
                        border: `1px solid ${COLORS.border}`,
                        background: COLORS.surfaceSoft,
                        color: 'inherit',
                        fontSize: 12.5,
                        lineHeight: 1.7,
                        whiteSpace: 'pre-wrap',
                        wordBreak: 'break-word',
                        maxHeight: 420,
                        overflow: 'auto'
                      }
                    },
                    textResult || '（平台没有返回文本）'
                  )
                )
              )
            : h(
                'div',
                { style: { fontSize: 12, opacity: 0.55, lineHeight: 1.7 } },
                '结果会出现在这里；也可以打开「调用记录」按类型筛选，确认成功/失败和耗时。'
              )
      );
    }

    // 业务区按自身容器宽度排版：宿主侧栏较窄时收紧留白并让标题退让，避免内容被挤压。
    function useContainerWidth() {
      const ref = useRef(null);
      const [width, setWidth] = useState(0);
      useEffect(() => {
        const node = ref.current;
        if (!node) return undefined;
        const measure = () => setWidth(node.clientWidth || 0);
        measure();
        if (typeof ResizeObserver === 'function') {
          const observer = new ResizeObserver(measure);
          observer.observe(node);
          return () => observer.disconnect();
        }
        window.addEventListener('resize', measure);
        return () => window.removeEventListener('resize', measure);
      }, []);
      return [ref, width];
    }

    // —— AI 助手（宿主原生会话）——
    // 做法与 SOP工作台一致：顶部一条工具条，右侧是可收起的助手抽屉，抽屉里安放宿主传入的
    // conversation 节点，不自行实现聊天界面；没有绑定会话时显示本工作台自己的会话入口。
    const DOCK_PREF_KEY = 'llm-workbench:assistant-open:v2';

    const FONT = '13.5px/1.55 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif';

    const BAR_STYLE = {
      display: 'flex',
      alignItems: 'center',
      gap: '12px',
      flex: 'none',
      minHeight: '48px',
      padding: '0 18px',
      boxSizing: 'border-box',
      borderBottom: `1px solid ${COLORS.border}`,
      background: COLORS.card,
      color: COLORS.text,
      font: FONT
    };

    const TOOL_BUTTON_STYLE = {
      flex: 'none',
      height: '30px',
      padding: '0 12px',
      borderRadius: '8px',
      border: `1px solid ${COLORS.border}`,
      background: 'transparent',
      color: 'inherit',
      font: 'inherit',
      fontSize: '12.5px',
      cursor: 'pointer'
    };

    const DOCK_STYLE = {
      display: 'flex',
      flexDirection: 'column',
      flex: '0 0 clamp(300px, 36%, 420px)',
      minWidth: '0',
      minHeight: '0',
      overflow: 'hidden',
      borderLeft: `1px solid ${COLORS.border}`,
      background: COLORS.card,
      color: COLORS.text,
      font: FONT
    };

    const MUTED = COLORS.muted;

    const setupStyle = {
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      padding: '18px 16px',
      overflow: 'auto',
      color: COLORS.text
    };

    const primaryButtonStyle = {
      height: '30px',
      padding: '0 12px',
      borderRadius: '6px',
      border: `1px solid ${COLORS.accent}`,
      background: COLORS.accent,
      color: COLORS.onAccent,
      font: 'inherit',
      cursor: 'pointer'
    };

    const linkButtonStyle = {
      height: '30px',
      padding: '0 12px',
      borderRadius: '6px',
      border: `1px solid ${COLORS.border}`,
      background: 'transparent',
      color: 'inherit',
      font: 'inherit',
      cursor: 'pointer'
    };

    function readDockPreference() {
      try {
        const value = window.localStorage ? window.localStorage.getItem(DOCK_PREF_KEY) : null;
        return value === '1';
      } catch (error) {
        return true;
      }
    }

    function saveDockPreference(open) {
      try {
        window.localStorage && window.localStorage.setItem(DOCK_PREF_KEY, open ? '1' : '0');
      } catch (error) {
        /* 存储不可用只影响下次默认状态 */
      }
    }

    function readVisibleWorkspaces(service, entry) {
      try {
        const snapshot = service?.ctx?.workspaces?.list?.getSnapshot?.();
        let items = Array.isArray(snapshot?.items) ? snapshot.items : [];
        if (typeof service?.workspaceVisible === 'function' && entry) {
          items = items.filter((item) => service.workspaceVisible(item.workspaceId, entry.id));
        }
        return items;
      } catch (error) {
        return [];
      }
    }

    function hasBoundSession(service, entry) {
      try {
        const sessionId = typeof service?.currentSession === 'function' ? service.currentSession() : null;
        return !!sessionId && !!entry && service?.state?.sessionBindings?.[sessionId] === entry.id;
      } catch (error) {
        return false;
      }
    }

    function SkillsTab({ data, onSave, saving }) {
      const skills = data?.skills || {};
      const origin = typeof location !== 'undefined' ? location.origin : '';
      const [text, setText] = useState(skills.content || '');
      const [error, setError] = useState('');
      useEffect(() => {
        setText(skills.content || '');
        setError('');
      }, [skills.version]);
      const dirty = text !== (skills.content || '');
      const save = async () => {
        if (saving) return;
        setError('');
        try {
          const content = origin ? text.replaceAll(origin, '{LLM工作台地址}') : text;
          await onSave(content);
        } catch (err) {
          setError(String(err?.message || err || '保存失败'));
        }
      };
      return h(
        'div',
        { style: { display: 'flex', flexDirection: 'column', gap: 16 } },
        h(PageHead, {
          title: 'SKILLS 教程',
          description: '其他 AI 调用 LLM 工作台的说明文档；内容保存在数据库中，保存后立即生效，内容可能会更新。'
        }),
        h(
          Card,
          {
            title: 'SKILLS 教程',
            subtitle: `对外查询地址：GET ${skills.path || '/open/llm-workbench/skills'}`,
            extra: [
              h(Badge, { key: 'v', tone: 'muted' }, `版本 ${skills.version || '-'}`),
              h(CopyButton, { key: 'copy', text: skills.content || '', label: '复制教程' })
            ]
          },
          h(
            'div',
            { style: { fontSize: 12, color: COLORS.muted, lineHeight: 1.7, marginBottom: 10 } },
            '文本中的 ',
            h('code', null, '{LLM工作台地址}'),
            ' 会在对外查询时自动替换为实际访问地址；修改保存后版本号会更新，调用方应重新读取教程。'
          ),
          h('textarea', {
            className: 'llmwb-input',
            value: text,
            onChange: (event) => setText(event.target.value),
            spellCheck: false,
            style: {
              width: '100%',
              minHeight: 460,
              resize: 'vertical',
              padding: '12px 14px',
              borderRadius: 9,
              border: `1px solid ${COLORS.border}`,
              background: COLORS.surface,
              color: 'inherit',
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
              fontSize: 12.5,
              lineHeight: 1.7,
              boxSizing: 'border-box'
            }
          }),
          error ? h('div', { style: { color: COLORS.danger, fontSize: 12.5, marginTop: 8 } }, error) : null,
          h(
            'div',
            { style: { display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, flexWrap: 'wrap' } },
            h(Button, { variant: 'primary', onClick: save, disabled: !dirty || saving || !text.trim() }, saving ? '保存中…' : '保存教程'),
            h(
              Button,
              {
                onClick: () => {
                  setText(skills.content || '');
                  setError('');
                },
                disabled: !dirty || saving
              },
              '撤销修改'
            ),
            h('div', { style: { fontSize: 12, color: COLORS.muted } }, dirty ? '有未保存的修改' : '内容已是最新')
          )
        )
      );
    }

    function Panel(props) {
      const service = props?.service;
      const entry = props?.entry;
      const conversation = props?.conversation;
      const [dockOpen, setDockOpen] = useState(readDockPreference);
      const [workspaceId, setWorkspaceId] = useState('');
      const [, setSessionTick] = useState(0);
      const [assistantBusy, setAssistantBusy] = useState(false);
      const [assistantError, setAssistantError] = useState('');
      const [data, setData] = useState(null);
      const [tab, setTab] = useState('overview');
      const [notice, setNotice] = useState(null);
      const [busy, setBusy] = useState('');
      const [loading, setLoading] = useState(true);
      const [testingId, setTestingId] = useState('');
      const [providerForm, setProviderForm] = useState(null);
      const [keyForm, setKeyForm] = useState(null);
      const [reveal, setReveal] = useState(null);
      const [calls, setCalls] = useState([]);
      const [callsLoading, setCallsLoading] = useState(false);
      const [callsPaging, setCallsPaging] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1, totalTokens: null });
      const [filters, setFilters] = useState({ range: 'today', keyId: '', status: '', kind: '' });
      const [playgroundMode, setPlaygroundMode] = useState('text');
      const [playground, setPlayground] = useState({ busy: false, result: null, error: '' });
      const noticeTimer = useRef(null);
      const [panelRef, panelWidth] = useContainerWidth();
      const narrow = panelWidth > 0 && panelWidth < 560;
      const workspaceList = readVisibleWorkspaces(service, entry);
      const hasSession = hasBoundSession(service, entry);

      // 默认选中第一个可见工作区，这样「开始会话」不用先手动选一次位置。
      useEffect(() => {
        if (workspaceId) return;
        const first = readVisibleWorkspaces(service, entry)[0]?.workspaceId || '';
        if (first) setWorkspaceId(first);
      }, [workspaceId, service, entry]);

      const toggleDock = () => {
        const next = !dockOpen;
        setDockOpen(next);
        saveDockPreference(next);
        if (next) setAssistantError('');
      };

      const startBoundSession = async () => {
        if (assistantBusy) return;
        setAssistantBusy(true);
        setAssistantError('');
        try {
          if (typeof service?.newSession === 'function') {
            await service.newSession(workspaceId);
          } else if (typeof service?.newWorkspaceSession === 'function') {
            await service.newWorkspaceSession();
          } else {
            throw new Error('当前宿主没有提供创建会话的能力');
          }
          setSessionTick((tick) => tick + 1);
        } catch (error) {
          setAssistantError(String(error?.message || error || '创建会话失败'));
        } finally {
          setAssistantBusy(false);
        }
      };

      const startWorkspaceSession = async () => {
        if (assistantBusy) return;
        setAssistantBusy(true);
        setAssistantError('');
        try {
          if (typeof service?.newWorkspaceSession !== 'function') {
            throw new Error('当前宿主没有提供选择位置并开始会话的能力');
          }
          await service.newWorkspaceSession();
          setSessionTick((tick) => tick + 1);
        } catch (error) {
          setAssistantError(String(error?.message || error || '创建会话失败'));
        } finally {
          setAssistantBusy(false);
        }
      };

      const startFreshSession = async () => {
        if (assistantBusy) return;
        setAssistantBusy(true);
        setAssistantError('');
        try {
          const targetWorkspace = workspaceId || readVisibleWorkspaces(service, entry)[0]?.workspaceId || '';
          if (typeof service?.newSession === 'function') {
            await service.newSession(targetWorkspace);
          } else if (typeof service?.newWorkspaceSession === 'function') {
            await service.newWorkspaceSession();
          } else {
            throw new Error('当前宿主没有提供创建会话的能力');
          }
          setSessionTick((tick) => tick + 1);
        } catch (error) {
          setAssistantError(String(error?.message || error || '创建会话失败'));
        } finally {
          setAssistantBusy(false);
        }
      };

      const flash = useCallback((tone, text) => {
        setNotice({ tone, text });
        if (noticeTimer.current) clearTimeout(noticeTimer.current);
        noticeTimer.current = setTimeout(() => setNotice(null), 5200);
      }, []);

      useEffect(() => () => {
        if (noticeTimer.current) clearTimeout(noticeTimer.current);
      }, []);

      const reloadState = useCallback(async () => {
        setLoading(true);
        try {
          const payload = await request('/state');
          setData(payload);
          return payload;
        } catch (error) {
          flash('danger', error.message);
          throw error;
        } finally {
          setLoading(false);
        }
      }, [flash]);

      const loadCalls = useCallback(async () => {
        setCallsLoading(true);
        try {
          const params = new URLSearchParams({
            range: filters.range,
            keyId: filters.keyId,
            status: filters.status,
            kind: filters.kind || '',
            page: String(callsPaging.page),
            pageSize: String(callsPaging.pageSize)
          });
          const payload = await request(`/calls?${params.toString()}`);
          setCalls(Array.isArray(payload.calls) ? payload.calls : []);
          const list = Array.isArray(payload.calls) ? payload.calls : [];
          const pageSize = Number(payload.pageSize) || callsPaging.pageSize;
          const totalCount = Number.isFinite(Number(payload.total)) ? Number(payload.total) : list.length;
          const totalPages = Math.max(1, Number(payload.totalPages) || Math.ceil(totalCount / pageSize) || 1);
          const page = Math.min(Math.max(Number(payload.page) || callsPaging.page, 1), totalPages);
          setCallsPaging({
            page,
            pageSize,
            total: totalCount,
            totalPages,
            totalTokens: payload.totalTokens == null ? null : Number(payload.totalTokens) || 0
          });
        } catch (error) {
          flash('danger', error.message);
        } finally {
          setCallsLoading(false);
        }
      }, [filters, callsPaging.page, callsPaging.pageSize, flash]);

      const updateCallsFilters = useCallback((next) => {
        setFilters(next);
        setCallsPaging((prev) => (prev.page === 1 ? prev : { ...prev, page: 1 }));
      }, []);

      const changeCallsPage = useCallback((page) => {
        setCallsPaging((prev) => ({
          ...prev,
          page: Math.min(Math.max(Number(page) || 1, 1), prev.totalPages)
        }));
      }, []);

      const changeCallsPageSize = useCallback((pageSize) => {
        setCallsPaging((prev) => ({ ...prev, page: 1, pageSize: Number(pageSize) || 20 }));
      }, []);

      useEffect(() => {
        reloadState().catch(() => undefined);
      }, [reloadState]);

      useEffect(() => {
        if (tab === 'calls') loadCalls();
      }, [tab, loadCalls]);

      const handleProviderSubmit = async (input) => {
        setBusy('provider');
        try {
          const payload = await request('/providers/upsert', { method: 'POST', body: input });
          if (payload.state) setData(payload.state);
          setProviderForm(null);
          flash('ok', input.id ? '模型接入已更新' : '模型已接入，可以点「测试连接」确认能调通');
        } finally {
          setBusy('');
        }
      };

      const handleTest = async (provider) => {
        setTestingId(provider.id);
        try {
          const payload = await request('/providers/test', { method: 'POST', body: { id: provider.id } });
          if (payload.state) setData(payload.state);
          if (payload.ok) {
            flash('ok', `连接正常：${payload.model}，${formatDuration(payload.latencyMs)}，回复「${String(payload.reply || '').slice(0, 24)}」`);
          } else {
            flash('danger', `连接失败：${payload.error?.message || '未知错误'}`);
          }
        } catch (error) {
          flash('danger', error.message);
        } finally {
          setTestingId('');
        }
      };

      const handleDeleteProvider = async (provider) => {
        if (!window.confirm(`确定要移除模型「${provider.name}」吗？历史调用记录会保留。`)) return;
        try {
          const payload = await request('/providers/delete', { method: 'POST', body: { id: provider.id } });
          if (payload.state) setData(payload.state);
          flash('ok', '模型已移除');
        } catch (error) {
          flash('danger', error.message);
        }
      };

      const handleKeySubmit = async (input) => {
        setBusy('key');
        try {
          if (input.id) {
            const payload = await request('/keys/update', { method: 'POST', body: input });
            if (payload.state) setData(payload.state);
            setKeyForm(null);
            flash('ok', '密钥信息已更新');
          } else {
            const payload = await request('/keys/create', { method: 'POST', body: input });
            if (payload.state) setData(payload.state);
            setKeyForm(null);
            setReveal({ token: payload.token, name: payload.key?.name || input.name, title: '密钥已创建' });
            flash('ok', '密钥已创建，请复制并妥善保存');
          }
        } finally {
          setBusy('');
        }
      };

      const handleToggleKey = async (key) => {
        try {
          const payload = await request('/keys/toggle', { method: 'POST', body: { id: key.id, enabled: !key.enabled } });
          if (payload.state) setData(payload.state);
          flash('ok', key.enabled ? `「${key.name}」已停用` : `「${key.name}」已启用`);
        } catch (error) {
          flash('danger', error.message);
        }
      };

      const handleRevealKey = async (key) => {
        try {
          const payload = await request('/keys/reveal', { method: 'POST', body: { id: key.id } });
          setReveal({ token: payload.token, name: payload.key?.name || key.name, title: '完整密钥' });
        } catch (error) {
          flash('danger', error.message);
        }
      };

      const handleDeleteKey = async (key) => {
        if (!window.confirm(`确定删除密钥「${key.name}」吗？删除后调用方会立即无法使用。`)) return;
        try {
          const payload = await request('/keys/delete', { method: 'POST', body: { id: key.id } });
          if (payload.state) setData(payload.state);
          flash('ok', '密钥已删除');
        } catch (error) {
          flash('danger', error.message);
        }
      };

      const handleClearCalls = async () => {
        if (!window.confirm('确定清空全部调用日志吗？所有调用记录及提问、回复内容都会被删除，且不可恢复。')) return;
        setBusy('calls-clear');
        try {
          const payload = await request('/calls/clear', { method: 'POST' });
          if (payload.state) setData(payload.state);
          setCalls([]);
          setCallsPaging((prev) => ({ ...prev, page: 1, total: 0, totalPages: 1, totalTokens: 0 }));
          flash('ok', `调用日志已清空（共 ${Number(payload.cleared) || 0} 条）`);
        } catch (error) {
          flash('danger', error.message);
        } finally {
          setBusy('');
        }
      };

      const handleSaveSkills = async (content) => {
        setBusy('skills');
        try {
          const payload = await request('/skills/save', { method: 'POST', body: { content } });
          if (payload.state) setData(payload.state);
          flash('ok', 'SKILLS 教程已保存，版本号已更新');
          return payload;
        } catch (error) {
          flash('danger', error.message);
          throw error;
        } finally {
          setBusy('');
        }
      };

      const noticeColor = notice ? (notice.tone === 'danger' ? COLORS.danger : notice.tone === 'ok' ? COLORS.ok : COLORS.warn) : COLORS.muted;

      const runPlayground = async (payload) => {
        setPlayground({ busy: true, result: null, error: '' });
        try {
          const routes = { text: '/chat', vision: '/vision', audio: '/transcribe', embedding: '/embed' };
          const body =
            payload.mode === 'text'
              ? { provider: payload.provider, prompt: payload.prompt }
              : payload.mode === 'vision'
                ? {
                    provider: payload.provider,
                    prompt: payload.prompt,
                    imageUrl: payload.imageUrl,
                    imageBase64: payload.imageBase64,
                    mimeType: payload.mimeType
                  }
                : payload.mode === 'audio'
                  ? {
                      provider: payload.provider,
                      audioUrl: payload.audioUrl,
                      audioBase64: payload.audioBase64,
                      mimeType: payload.mimeType,
                      filename: payload.filename,
                      language: payload.language
                    }
                  : { provider: payload.provider, input: payload.input };
          const result = await request(routes[payload.mode], { method: 'POST', body });
          if (result.state) setData(result.state);
          setPlayground({ busy: false, result: { mode: payload.mode, payload: result }, error: '' });
          flash('ok', `试跑成功 · ${result.provider?.name || ''} · ${formatDuration(result.latencyMs)}`);
        } catch (error) {
          setPlayground({ busy: false, result: null, error: error.message });
        }
      };

      // 与 SOP工作台一致：没有绑定会话时，抽屉里是自己的工作区选择与会话入口。
      const setup = hasSession
        ? null
        : h('div', { key: 'setup', style: setupStyle }, [
            h('div', { key: 'lead', style: { fontSize: '13px', lineHeight: 1.7, color: MUTED } },
              '模型接入、密钥和调用记录可以直接在这里操作。需要 AI 协助接入新平台、排查失败或写调用示例时，创建一个绑定本工作台的会话。'),
            workspaceList.length
              ? h(
                  'label',
                  { key: 'workspace', style: { display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '12px', color: MUTED } },
                  '工作区',
                  h(
                    'select',
                    {
                      key: 'select',
                      value: workspaceId,
                      onChange: (event) => setWorkspaceId(event.target.value),
                      style: {
                        height: '30px',
                        padding: '0 8px',
                        borderRadius: '6px',
                        border: `1px solid ${COLORS.border}`,
                        background: COLORS.card,
                        color: COLORS.text,
                        font: 'inherit'
                      }
                    },
                    workspaceList.map((item) =>
                      h('option', { key: item.workspaceId, value: item.workspaceId }, item.name || item.title || item.workspaceId)
                    )
                  )
                )
              : h('div', { key: 'noworkspace', style: { fontSize: '12px', lineHeight: 1.7, color: MUTED } },
                  '还没有可用工作区。可以直接选择位置并开始，从文件夹创建会话。'),
            h('div', { key: 'actions', style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } }, [
              workspaceList.length
                ? h(
                    'button',
                    {
                      key: 'start',
                      type: 'button',
                      style: { ...primaryButtonStyle, opacity: assistantBusy || !workspaceId ? 0.6 : 1 },
                      disabled: assistantBusy || !workspaceId,
                      onClick: startBoundSession
                    },
                    assistantBusy ? '正在创建…' : '开始会话'
                  )
                : null,
              h(
                'button',
                { key: 'choose', type: 'button', style: linkButtonStyle, disabled: assistantBusy, onClick: startWorkspaceSession },
                '选择位置并开始'
              )
            ]),
            assistantError
              ? h('div', { key: 'error', style: { fontSize: '12px', color: COLORS.danger, lineHeight: 1.6 } }, assistantError)
              : null,
            h('div', { key: 'hint', style: { fontSize: '12px', color: MUTED, lineHeight: 1.6 } },
              '会话由 DSH 提供，只用于 AI 协助；关闭右侧抽屉不会影响模型、密钥和调用记录的使用。')
          ]);

      const dockHeader = h(
        'div',
        {
          key: 'dock-header',
          style: {
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            flex: '0 0 auto',
            padding: '0 10px',
            height: '38px',
            borderBottom: `1px solid ${COLORS.border}`,
            background: COLORS.card
          }
        },
        [
          h('span', { key: 'title', style: { fontWeight: 600, fontSize: '13px', flex: '1 1 auto', minWidth: '0' } }, 'AI 助手'),
          h(
            'button',
            {
              key: 'fresh',
              type: 'button',
              style: { ...TOOL_BUTTON_STYLE, padding: '0 8px', height: '24px', fontSize: '12px', opacity: assistantBusy ? 0.6 : 1 },
              disabled: assistantBusy,
              title: '新建一个对话（当前会话提示被占用时可用）',
              onClick: startFreshSession
            },
            assistantBusy ? '正在创建…' : '新对话'
          ),
          h('button', { key: 'collapse', type: 'button', style: { ...TOOL_BUTTON_STYLE, padding: '0 8px', height: '24px', fontSize: '12px' }, onClick: toggleDock }, '收起')
        ]
      );

      const dock = h(
        'aside',
        {
          key: 'dock',
          'aria-label': 'AI 助手',
          'data-dsh-no-drag': '',
          style: dockOpen ? DOCK_STYLE : { ...DOCK_STYLE, display: 'none' }
        },
        [
          dockHeader,
          h(
            'div',
            {
              key: 'dock-body',
              style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minHeight: '0', minWidth: '0', overflow: 'hidden' }
            },
            [
              setup,
              conversation
                ? h(
                    'div',
                    {
                      key: 'conversation',
                      hidden: !hasSession,
                      style: { display: hasSession ? 'flex' : 'none', flex: '1 1 auto', minHeight: '0', minWidth: '0', overflow: 'hidden' }
                    },
                    conversation
                  )
                : null
            ]
          )
        ]
      );

      return h(
        'div',
        {
          ref: panelRef,
          className: THEME_CLASS,
          style: {
            position: 'relative',
            display: 'flex',
            flexDirection: 'column',
            width: '100%',
            height: '100%',
            minWidth: 0,
            minHeight: 0,
            overflow: 'hidden',
            colorScheme: 'dark',
            color: COLORS.text,
            background: COLORS.bg
          }
        },
        h('style', { key: 'theme' }, THEME_CSS),
        h(
          'div',
          {
            key: 'bar',
            style: BAR_STYLE
          },
          [
            h(
              'div',
              {
                key: 'brand',
                style: { display: 'flex', alignItems: 'baseline', gap: '10px', minWidth: '0', flex: '1 1 auto' }
              },
              [
                h('span', { key: 'name', style: { fontSize: '14.5px', fontWeight: 700, whiteSpace: 'nowrap' } }, 'LLM工作台'),
                h(
                  'span',
                  {
                    key: 'note',
                    style: {
                      color: MUTED,
                      fontSize: '12.5px',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis'
                    }
                  },
                  data
                    ? `${formatNumber(data.providers.length)} 个模型 · ${formatNumber(data.keys.length)} 个密钥 · 今日 ${formatNumber(data.stats?.todayCalls ?? 0)} 次调用`
                    : '统一接入各平台大模型 · 密钥鉴权 · 调用统计'
                )
              ]
            ),
            notice
              ? h(
                  'span',
                  {
                    key: 'notice',
                    title: notice.text,
                    style: {
                      fontSize: '12px',
                      color: noticeColor,
                      maxWidth: '320px',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                      flex: 'none'
                    }
                  },
                  notice.text
                )
              : null,
            h(
              'button',
              {
                key: 'assistant',
                type: 'button',
                className: 'llmwb-tool',
                'aria-expanded': dockOpen,
                title: dockOpen ? '收起 AI 协助' : '打开 AI 协助',
                style: {
                  ...TOOL_BUTTON_STYLE,
                  borderColor: dockOpen ? COLORS.accent : COLORS.border,
                  color: dockOpen ? COLORS.accent : 'inherit'
                },
                onClick: toggleDock
              },
              dockOpen ? '收起 AI 协助' : 'AI 协助'
            ),
            h('button', { key: 'home', type: 'button', className: 'llmwb-tool', style: TOOL_BUTTON_STYLE, onClick: () => setTab('overview') }, '首页'),
            h(
              'button',
              {
                key: 'reload',
                type: 'button',
                className: 'llmwb-tool',
                style: TOOL_BUTTON_STYLE,
                disabled: loading,
                onClick: () => reloadState().catch(() => undefined)
              },
              loading ? '刷新中…' : '刷新'
            )
          ]
        ),
        h(
          'div',
          { key: 'body', style: { display: 'flex', flex: '1 1 auto', minHeight: 0, minWidth: 0, overflow: 'hidden' } },
          [
          h(
          'div',
          { key: 'stage', style: { position: 'relative', display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0, minHeight: 0 } },
        h(
          'nav',
          {
            style: {
              display: 'flex',
              gap: 6,
              padding: narrow ? '10px 12px 0' : '12px 22px 0',
              borderBottom: `1px solid ${COLORS.border}`,
              overflowX: 'auto'
            }
          },
          TABS.map((item) =>
            h(
              'button',
              {
                key: item.id,
                type: 'button',
                className: 'llmwb-tab',
                onClick: () => setTab(item.id),
                style: {
                  position: 'relative',
                  padding: '10px 16px 12px',
                  border: 'none',
                  background: 'transparent',
                  color: 'inherit',
                  fontFamily: 'inherit',
                  fontSize: 14,
                  fontWeight: tab === item.id ? 700 : 500,
                  opacity: tab === item.id ? 1 : 0.7,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  borderBottom: `2px solid ${tab === item.id ? COLORS.accent : 'transparent'}`,
                  borderRadius: '9px 9px 0 0',
                  marginBottom: -1
                }
              },
              item.label
            )
          )
        ),
        h(
          'div',
          { style: { flex: 1, minHeight: 0, overflow: 'auto', padding: narrow ? '14px 12px 24px' : '20px 24px 32px' } },
          h(
            'div',
            { style: { width: '100%', maxWidth: 1240, margin: '0 auto' } },
            !data
              ? h(
                  'div',
                  { style: { fontSize: 13.5, opacity: 0.72, padding: '32px 0' } },
                  loading ? '正在读取工作台数据…' : '数据加载失败，可点右上角「刷新」重试。'
                )
              : tab === 'overview'
                ? h(Overview, { data, goTab: setTab })
                : tab === 'models'
                  ? h(ModelsTab, {
                      data,
                      onOpenCreate: () => setProviderForm({ mode: 'create' }),
                      onEdit: (provider) => setProviderForm({ mode: 'edit', provider }),
                      onTest: handleTest,
                      onDelete: handleDeleteProvider,
                      testingId
                    })
                  : tab === 'keys'
                    ? h(KeysTab, {
                        data,
                        onOpenCreate: () => setKeyForm({ mode: 'create' }),
                        onEdit: (key) => setKeyForm({ mode: 'edit', key }),
                        onToggle: handleToggleKey,
                        onReveal: handleRevealKey,
                        onDelete: handleDeleteKey
                      })
                      : tab === 'calls'
                        ? h(CallsTab, {
                          data,
                          calls,
                          filters,
                          setFilters: updateCallsFilters,
                          onReload: loadCalls,
                          onClear: handleClearCalls,
                          clearing: busy === 'calls-clear',
                          loading: callsLoading,
                          paging: callsPaging,
                          onPageChange: changeCallsPage,
                          onPageSizeChange: changeCallsPageSize
                        })
                        : tab === 'skills'
                          ? h(SkillsTab, { data, onSave: handleSaveSkills, saving: busy === 'skills' })
                          : h(PlaygroundTab, {
                              data,
                              mode: playgroundMode,
                              setMode: setPlaygroundMode,
                              state: playground,
                              onRun: runPlayground,
                              onClear: () => setPlayground({ busy: false, result: null, error: '' }),
                              goTab: setTab
                            })
          )
        )
          ),
          dock
        ]
        ),
        providerForm
          ? h(ProviderForm, {
              initial: providerForm.provider || null,
              templates: data?.templates || [],
              busy: busy === 'provider',
              onClose: () => setProviderForm(null),
              onSubmit: handleProviderSubmit
            })
          : null,
        keyForm
          ? h(KeyForm, {
              initial: keyForm.key || null,
              busy: busy === 'key',
              onClose: () => setKeyForm(null),
              onSubmit: handleKeySubmit
            })
          : null,
        reveal ? h(RevealKeyModal, { token: reveal.token, keyName: reveal.name, title: reveal.title, onClose: () => setReveal(null) }) : null
      );
    }

    function apply(ctx) {
      ctx.effect(
        () =>
          ctx.desktopWorkbenches.register(
            {
              title: 'LLM工作台',
              titleEn: 'LLM Workbench',
              panelTitle: 'LLM工作台',
        description: '统一接入各平台大模型、统计 token 用量、提供调用提示词与 SKILLS 教程，并可通过带生效时间的 API Key 对外开放 MCP 调用。',
              customFrame: true
            },
            Panel
          ),
        'llm-workbench: registration'
      );
    }

    return { name: 'llm-workbench', apply, inject: ['desktopWorkbenches'] };
  }
});
