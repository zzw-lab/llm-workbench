// UI smoke: evaluate lib/client.js against a stub module loader and render the
// registered panel with react-dom/server, to catch component crashes before install.
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const reactRequire = createRequire(path.join(here, '..', 'test-env', 'noop.cjs'));
const React = reactRequire('react');
const { renderToString } = reactRequire('react-dom/server');

const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');

let captured = null;
const sandbox = {
  window: { __ModuleLoader__: { load: (config) => { captured = config; } } },
  console,
  setTimeout,
  clearTimeout,
  URL,
};
sandbox.globalThis = sandbox;
vm.runInNewContext(source, sandbox, { filename: 'lib/client.js' });

if (!captured) throw new Error('client.js did not call window.__ModuleLoader__.load()');
console.log('module id:', captured.id);

const mod = captured.factory(reactRequire);
if (typeof mod.apply !== 'function') throw new Error('no apply export');

let registered = null;
const ctx = {
  effect(fn) { const out = fn(); return () => out; },
  on() {},
  logger: { info() {}, warn() {}, error() {} },
  desktopWorkbenches: {
    register(config, component) { registered = { config, component }; return () => {}; },
  },
  layout: { selectPanel() {} },
  slots: {
    register(options, component) { return () => {}; },
    inject(name, callback) { callback(); return () => {}; },
  },
};
mod.apply(ctx);
if (!registered) throw new Error('apply() did not register a panel');

console.log('title:', registered.config.title);
console.log('customFrame:', registered.config.customFrame);
console.log('description length:', registered.config.description.length);

const Panel = registered.component;
if (typeof Panel !== 'function' && typeof Panel !== 'object') {
  throw new Error('registered component is not a component');
}

const elements = [
  ['first-run (no session)', React.createElement(Panel, { host: {} })],
  ['narrow width', React.createElement(Panel, { host: {}, width: 380 })],
];
for (const [label, element] of elements) {
  const html = renderToString(element);
  console.log(label, '-> rendered', html.length, 'chars');
  if (!html.includes('LLM工作台')) throw new Error(`${label}: title missing from render`);
  if (/[\uFFFD]/.test(html)) throw new Error(`${label}: replacement char in render output`);
}
console.log('UI smoke: OK');
