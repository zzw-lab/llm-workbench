#!/usr/bin/env node
/**
 * 开发期热更新：把工作台源码同步进「当前正在被加载的那一份」安装副本。
 *
 * 为什么需要它：DSH Desktop 的 profile 把 llm-workbench 以 junction 指到
 *   profiles\.generations\live\llm-workbench+<ver>+<hash>\node_modules\llm-workbench
 * 运行时加载的是那一边的文件，改工作区源码不会影响已安装副本。
 * 而前端 bundle 由 @deepseek-ai/dsh-client-hmr 每 500ms 轮询 stat，
 * 覆盖 lib/client.js 之后约半秒内浏览器会自动换上新代码——不刷新、不重装、不重启。
 *
 * 用法：
 *   node scripts/dev-sync.mjs                 同步一次
 *   node scripts/dev-sync.mjs --watch         持续监听源码，改动后自动同步
 *   node scripts/dev-sync.mjs --dry-run       只列出会改动哪些文件
 *   node scripts/dev-sync.mjs --package-dir <已安装包目录>
 *
 * 说明：
 *  - 目标在 workspace 之外，DSH 沙箱下要在「完全访问」模式里运行；本次以外只做读取与提示。
 *  - lib/ 下是浏览器界面代码，覆盖即热更；dsh/ 下是服务端插件代码，改了仍需重启 DSH。
 *  - 新增文件同样会写入，但新增（而不是覆盖）时宿主可能要到下次重启才会纳入。
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, watch } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_NAME = 'llm-workbench';

/** 需要同步的顶层条目；scripts/、*.tgz、node_modules 这些开发文件不进安装副本。 */
const SYNC_ENTRIES = ['lib', 'dsh', 'cordis.patch.yml', 'package.json', 'README.md'];

/** 界面资源：改动后由 client-hmr 自动热更。其余属于服务端，改动需要重启。 */
const HOT_ENTRIES = new Set(['lib']);

function parseArgs(argv) {
  const args = { watch: false, dryRun: false, packageDir: '', json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--watch' || arg === '-w') args.watch = true;
    else if (arg === '--dry-run') args.dryRun = true;
    else if (arg === '--json') args.json = true;
    else if (arg === '--package-dir') {
      args.packageDir = argv[index + 1] ?? '';
      index += 1;
    } else if (arg.startsWith('--package-dir=')) {
      args.packageDir = arg.slice('--package-dir='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log('node scripts/dev-sync.mjs [--watch] [--dry-run] [--json] [--package-dir <已安装包目录>]');
      process.exit(0);
    } else {
      console.error(`无法识别的参数：${arg}`);
      process.exit(2);
    }
  }
  return args;
}

function profileNodeModules() {
  const candidates = [];
  if (process.env.DSH_PROFILE_NODE_MODULES) candidates.push(process.env.DSH_PROFILE_NODE_MODULES);
  if (process.env.APPDATA) candidates.push(join(process.env.APPDATA, 'dsh-desktop', 'harness', 'profiles', 'desktop', 'node_modules'));
  candidates.push(join(homedir(), 'AppData', 'Roaming', 'dsh-desktop', 'harness', 'profiles', 'desktop', 'node_modules'));
  candidates.push(join(homedir(), '.dsh', 'profiles', 'desktop', 'node_modules'));
  return candidates;
}

/** 找到当前 profile 真正加载的那一份包目录（junction 会被解析成实际路径）。 */
function locateInstalledPackage(explicit) {
  if (explicit) {
    if (!existsSync(explicit)) throw new Error(`--package-dir 不存在：${explicit}`);
    return realpathSync(explicit);
  }
  const tried = [];
  for (const nodeModules of profileNodeModules()) {
    const candidate = join(nodeModules, PACKAGE_NAME);
    tried.push(candidate);
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  throw new Error(
    [
      `没有在 profile 里找到已安装的 ${PACKAGE_NAME}。查找过：`,
      ...tried.map((path) => `  - ${path}`),
      '如果装在别处，用 --package-dir 指定，或先安装一次：plugin_manager install_bundle / install_local_workbench。'
    ].join('\n')
  );
}

function hashOf(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function walkFiles(root) {
  const output = [];
  const stack = [root];
  while (stack.length) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) output.push(full);
    }
  }
  return output;
}

/** 同步一次；返回本次的结果明细。 */
function syncOnce({ target, dryRun }) {
  const changes = [];
  const skipped = [];
  for (const entry of SYNC_ENTRIES) {
    const source = join(SOURCE_ROOT, entry);
    if (!existsSync(source)) {
      skipped.push({ entry, reason: '源码里没有这一项' });
      continue;
    }
    const files = statSync(source).isDirectory() ? walkFiles(source) : [source];
    for (const file of files) {
      const rel = relative(SOURCE_ROOT, file);
      const destination = join(target, rel);
      const exists = existsSync(destination);
      if (exists && statSync(destination).size === statSync(file).size && hashOf(file) === hashOf(destination)) continue;
      changes.push({ rel, exists, hot: HOT_ENTRIES.has(entry) });
      if (!dryRun) {
        mkdirSync(dirname(destination), { recursive: true });
        copyFileSync(file, destination);
      }
    }
  }
  return { changes, skipped, target };
}

function report(result, { dryRun }) {
  const { changes, skipped, target } = result;
  console.log(`已安装副本：${target}`);
  if (changes.length === 0) {
    console.log('没有需要同步的改动，已安装副本与源码一致。');
  } else {
    console.log(`${dryRun ? '将要更新' : '已更新'} ${changes.length} 个文件：`);
    for (const change of changes) {
      const tag = change.exists ? '更新' : '新增';
      const mode = change.hot ? '界面·热更' : '服务端·需重启';
      console.log(`  ${tag} ${change.rel}  [${mode}]`);
    }
    if (changes.some((change) => change.hot) && !dryRun) {
      console.log('界面资源已覆盖：client-hmr 约 500ms 内轮询到变化并推送新 bundle，窗口里不用刷新。');
    }
    if (changes.some((change) => !change.hot) && !dryRun) {
      console.log('服务端文件（dsh/、cordis.patch.yml、package.json）已覆盖，需要重启 DSH 才会用新代码。');
    }
  }
  for (const item of skipped) console.log(`跳过 ${item.entry}：${item.reason}`);
}

function watchLoop(target) {
  let timer = null;
  let running = false;
  const run = () => {
    if (running) return;
    running = true;
    try {
      const result = syncOnce({ target, dryRun: false });
      if (result.changes.length) report(result, { dryRun: false });
    } catch (error) {
      console.error(`同步失败：${error?.message ?? error}`);
    } finally {
      running = false;
    }
  };
  for (const entry of SYNC_ENTRIES) {
    const source = join(SOURCE_ROOT, entry);
    if (!existsSync(source) || !statSync(source).isDirectory()) continue;
    watch(source, { recursive: true }, () => {
      clearTimeout(timer);
      timer = setTimeout(run, 120);
    });
  }
  console.log('监听中：改 lib/ 或 dsh/ 下文件会自动同步，Ctrl+C 退出。');
}

const args = parseArgs(process.argv.slice(2));
const target = locateInstalledPackage(args.packageDir);
if (args.json) {
  const result = syncOnce({ target, dryRun: args.dryRun });
  console.log(JSON.stringify(result, null, 2));
} else {
  report(syncOnce({ target, dryRun: args.dryRun }), { dryRun: args.dryRun });
}
if (args.watch) watchLoop(target);
