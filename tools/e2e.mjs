#!/usr/bin/env node
/**
 * tools/e2e.mjs — 阅读器端到端测试（零依赖，真浏览器）
 *
 * 为什么不是 jsdom：这个阅读器的关键逻辑全在布局上 —— 位置锚点、进度百分比、
 * 页码、剩余时间、自动滚屏，都依赖真实的排版结果。假 DOM 里这些永远是 0，
 * 测试会绿得毫无意义。所以直接开一个无头 Chromium 内核，用 CDP 驱动。
 *
 * 依赖：Node 22+（自带 WebSocket）+ 本机装了 Chrome / Edge（任一）。
 * 没有浏览器时打印提示并 exit 0 —— 不让没有浏览器的机器卡住 push。
 *
 * 用法：
 *   node tools/e2e.mjs              # 跑全部
 *   node tools/e2e.mjs --verbose    # 打印断言明细
 *   node tools/e2e.mjs --port 8799  # 换端口（端口被占时）
 *
 * 超时（默认值已按 CI 的慢机器留足余量，本机不用管）：
 *   E2E_DEADLINE=420000     整体死线，超时打「卡在哪一节」后按失败退出
 *   E2E_CMD_TIMEOUT=20000   单条 CDP 命令的等待上限
 *   CI 上另有 workflow 的 timeout-minutes 兜底，不会再耗到 GitHub 的 6 小时上限。
 *
 * 退出码：0 全绿 / 1 有失败 / 0 跳过（无浏览器）
 *
 * 覆盖范围（每次改 reader.js 或 style.css 都应跑一遍）：
 *   init 与存储迁移 · 位置锚点的写入与恢复 · 改字号不跑位 · 目录/摘句/设置面板
 *   主题持久化 · 自动滚屏（启动、速度、手动接管）· 备份导出/导入 · 书架页指标
 *   全程无未捕获异常
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const verbose = argv.includes('--verbose');
const portIdx = argv.indexOf('--port');
const PORT = portIdx >= 0 ? parseInt(argv[portIdx + 1], 10) : 8765;
const CDP_PORT = PORT + 300;

/* ---------- 浏览器探测 ---------- */
const CANDIDATES = {
  win32: [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe'
  ],
  darwin: [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium'
  ],
  linux: [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge'
  ]
};
/* 显式指定优先：CI 用 setup-chrome 装下来的那份走环境变量，本机也可以用 CHROME_BIN 指自己那份。
   排在候选列表前面 —— 镜像自带的 Chrome 版本随时会变，显式路径才是可复现的。 */
const envBrowser = [process.env.CHROME_BIN, process.env.CHROME_PATH, process.env.PUPPETEER_EXECUTABLE_PATH]
  .find(p => p && fs.existsSync(p));
const browserPath = envBrowser || (CANDIDATES[process.platform] || []).find(p => fs.existsSync(p));

if (typeof WebSocket === 'undefined' || !browserPath) {
  const reason = typeof WebSocket === 'undefined'
    ? 'Node 版本低于 22（无内置 WebSocket）'
    : '未找到 Chrome/Edge';
  /* 本地没有浏览器就跳过，别卡住 push；但 CI 里"跳过"等于假绿，
     必须报错 —— 否则哪天镜像里没装浏览器，测试会一路绿灯放行。 */
  if (process.env.CI) {
    console.error('✗ CI 环境必须能跑端到端测试，但' + reason);
    process.exit(1);
  }
  console.log('↷ 跳过端到端测试：' + reason);
  process.exit(0);
}

/* ---------- 静态服务器 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.md': 'text/plain; charset=utf-8'
};

/* 「发版代数」：测试进程直接改这个变量来模拟发新版本（文件一个字节都不动）。
   为什么不用改文件模拟：测试中途被 kill 会留下脏工作区，还会污染 git status；
   内存变量随时可改、跑完自动消失。HTML 响应会把它注进 <meta name="e2e-gen">，
   测试据此判断「这次导航拿到的是哪一代 HTML」。 */
let htmlGen = 1;

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(ROOT, rel);
  /* path.join 之后统一成绝对路径再比，否则 Windows 上全是反斜杠、前缀永远对不上 */
  if (!path.resolve(file).startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
    return;
  }
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  if (path.extname(file).toLowerCase() === '.html') {
    /* 模拟 GitHub Pages：HTML 带 max-age=600 —— Bug「返回后页面变旧」的复现前提
       （线上 Pages 就是这么发的，本地无 Cache-Control 时 HTTP 缓存行为完全不同，
       那个 Bug 在本地永远复现不出来）。 */
    let html = fs.readFileSync(file, 'utf8');
    html = html.replace('</head>', '<meta name="e2e-gen" content="' + htmlGen + '"></head>');
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'max-age=600' });
    res.end(html);
    return;
  }
  res.writeHead(200, { 'Content-Type': type });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(PORT, '127.0.0.1', resolve);
});

/* ---------- 启动浏览器 ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
/* 当前所在的测试小节：卡住/超时时把它打出来，否则 CI 日志里只剩「job cancelled」。
   section() 每次进入新小节都会更新它，看门狗和 CDP 超时都会带上它。 */
let CURRENT_STEP = '启动浏览器';
const T0 = Date.now();
const elapsed = () => (Date.now() - T0) / 1000;
/* 单条 CDP 命令的等待上限。Runtime.evaluate 带 awaitPromise，页面里的 Promise
   要是一直不 settle，这里没超时就是无限等 —— CI 上挂死 6 小时就是这么来的。 */
const CMD_TIMEOUT = parseInt(process.env.E2E_CMD_TIMEOUT || '20000', 10);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'linyuan-e2e-'));
const BASE_ARGS = [
  '--remote-debugging-port=' + CDP_PORT,
  '--user-data-dir=' + profile,
  '--no-first-run', '--no-default-browser-check', '--no-proxy-server',
  '--disable-gpu', '--disable-features=Translate', '--hide-scrollbars',
  '--window-size=390,844',
  /* 关掉 bfcache：Bug「返回后页面变旧」的真实复现路径是「HTTP 缓存重取旧 HTML」
     （Android WebView 的 bfcache 会被逐出或未启用）。开着 bfcache 的话 history.back()
     会直接恢复内存里的旧 DOM、根本不发请求，缓存新鲜度的断言会假绿/假红。
     bfcache 恢复路径（pageshow.persisted）另用合成事件单独测。 */
  '--disable-back-forward-cache',
  /* GitHub Actions 的容器里没有 user namespace，沙箱起不来；这两个参数是 CI 标配 */
  ...(process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : []),
  'about:blank'
];
/* Chrome 131 之后 `--headless=new` 的写法被逐步收敛，个别版本会直接拒收；
   两条都试一遍，谁先起得来算谁 —— 比钉死一个版本稳。 */
const LAUNCH_VARIANTS = [
  ['--headless=new', ...BASE_ARGS],
  ['--headless', ...BASE_ARGS]
];

let browser = null;
let browserLog = '';

function launch(args) {
  browserLog = '';
  const child = spawn(browserPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  /* 以前用 stdio:'ignore'，浏览器挂掉时一个字都不剩，只能干看「端口没起来」。
     现在把输出留住 —— 下一次失败能直接告诉我们是哪一步不对。 */
  const collect = buf => { browserLog = (browserLog + buf.toString()).slice(-4000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  child.on('error', e => { browserLog += '\n[spawn error] ' + e.message; });
  return child;
}

async function waitForTarget(limitMs, child) {
  const deadline = Date.now() + limitMs;
  while (Date.now() < deadline) {
    /* 浏览器提前退出了就别再空等 —— 之前只能干耗满 15s 再报「端口没起来」，
       既慢又把「进程崩了」和「只是慢」混成一件事。 */
    if (child && child.exitCode !== null) return null;
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
      const t = Array.isArray(list) ? list.find(x => x.type === 'page') : null;
      if (t) return t;
    } catch (e) { /* 端口还没开 */ }
    await sleep(250);
  }
  return null;
}

async function cleanup(code) {
  try { browser.kill(); } catch (e) { /* 已退出 */ }
  try { server.close(); } catch (e) { /* 已关闭 */ }
  /* 浏览器进程退出前还握着 Crashpad 文件，删不掉就留给系统临时目录，
     不能因为清理失败把测试结果判成失败 */
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* EBUSY，忽略 */ }
  process.exit(code);
}

/* ---------- 全局看门狗 ---------- */
/* 历史上 CI 的 e2e 会挂死到 GitHub 的 6 小时上限才被 cancel，日志里什么都没有。
   死线到了就自己退出，并说明卡在哪一节、最后一条断言是什么。
   本机实测 148s（114 条断言），CI 常常慢一倍，所以留到 7 分钟；workflow 那边
   的 timeout-minutes 是 10 分钟，比它更晚才会触发。 */
const DEADLINE = parseInt(process.env.E2E_DEADLINE || '420000', 10);
setTimeout(async () => {
  console.error(`\n✗ 端到端超时：${Math.round(DEADLINE / 1000)}s 没跑完，卡在「${CURRENT_STEP}」`);
  console.error(`  已跑 ${results.length} 条断言，用时 ${elapsed().toFixed(1)}s`);
  if (browserLog.trim()) console.error('  浏览器输出尾部:\n' + browserLog.trim().slice(-1500));
  await cleanup(1);
}, DEADLINE);

let target = null;
let launchedWith = '';
for (let i = 0; i < LAUNCH_VARIANTS.length && !target; i++) {
  browser = launch(LAUNCH_VARIANTS[i]);
  target = await waitForTarget(15000, browser);
  if (target) { launchedWith = LAUNCH_VARIANTS[i][0]; break; }
  try { browser.kill('SIGKILL'); } catch (e) { /* 已退出 */ }
  await sleep(300);
  if (i === 0) console.log('↻ 首次启动没等到调试端口，改用 --headless 重试');
}
if (!target) {
  console.error('✗ 浏览器调试端口没起来，无法继续');
  console.error('  浏览器: ' + browserPath);
  console.error('  参数: ' + LAUNCH_VARIANTS.map(v => v[0]).join(' / '));
  if (browserLog.trim()) console.error('  浏览器输出:\n' + browserLog.trim());
  else console.error('  浏览器没有任何输出（可能被杀，或参数被静默拒绝）');
  /* 注意：cleanup 里是 process.exit，必须 await —— 否则会继续往下跑到
     target.webSocketDebuggerUrl 上抛 TypeError，把真正的错误盖掉。 */
  await cleanup(1);
}
/* 把「实际生效的启动参数」打出来：哪天 Chrome 不再认 --headless=new，
   日志里能直接看到它退到了第二条，而不是默默变慢。 */
console.log('浏览器就绪：' + launchedWith);
if (verbose) console.log('  可执行: ' + browserPath);

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('CDP WebSocket 15s 内没连上（' + target.webSocketDebuggerUrl + '）')), 15000);
  ws.onopen = () => { clearTimeout(t); resolve(); };
  ws.onerror = e => { clearTimeout(t); reject(e); };
});

let msgId = 0;
const pending = new Map();
const pageErrors = [];
ws.onmessage = ev => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { resolve, reject } = pending.get(m.id);
    pending.delete(m.id);
    if (m.error) reject(new Error(JSON.stringify(m.error)));
    else resolve(m.result);
    return;
  }
  if (m.method === 'Runtime.exceptionThrown') {
    const d = m.params.exceptionDetails;
    pageErrors.push((d.text || '') + ' ' + (d.exception && d.exception.description || ''));
  } else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
    pageErrors.push('console.error: ' + m.params.args.map(a => a.value || a.description).join(' '));
  }
};

const send = (method, params = {}, timeoutMs = CMD_TIMEOUT) => new Promise((resolve, reject) => {
  const id = ++msgId;
  /* 每条命令都带超时：页面里的 Promise 不 settle、或者浏览器假死时，
     不加超时就是无响应等到底，CI 上表现为「跑了几小时没动静」。 */
  const timer = setTimeout(() => {
    pending.delete(id);
    reject(new Error(`CDP ${method} 超过 ${timeoutMs}ms 无响应（卡在「${CURRENT_STEP}」）`));
  }, timeoutMs);
  pending.set(id, {
    resolve: v => { clearTimeout(timer); resolve(v); },
    reject: e => { clearTimeout(timer); reject(e); }
  });
  try {
    ws.send(JSON.stringify({ id, method, params }));
  } catch (e) {
    clearTimeout(timer);
    pending.delete(id);
    reject(e);
  }
});

await send('Page.enable');
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
/* 无头页不被当成「有焦点」时，输入派发要等渲染器回 ack，CI 上会等到天荒地老
   （实测 Input.dispatchTouchEvent 永不返回）。焦点模拟 + 前置页面，把这个前提补齐。 */
try { await send('Emulation.setFocusEmulationEnabled', { enabled: true }); } catch (e) { /* 老版本没有这个方法 */ }
try { await send('Page.bringToFront'); } catch (e) { /* 无头下可能不支持 */ }

async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) {
    throw new Error((r.exceptionDetails.text || '') + ' :: ' + ((r.exceptionDetails.exception || {}).description || ''));
  }
  return r.result.value;
}

/** 按视口坐标真点一下。elementFromPoint / el.click() 都会绕过覆盖层，
 *  只有真输入才复现「按钮被翻页层挡住」，所以默认走 CDP 触摸。
 *
 *  但 CI（headless + --no-sandbox）实测 `Input.dispatchTouchEvent` 会在「末章收束卡」
 *  那节**永远不回包** —— 历史上 e2e 挂到 GitHub 6 小时上限就是卡在这儿。
 *  降级只留一条路，而且必须换通道：
 *    · 退回鼠标事件在 CI 上不报错但**不生效**（输入管线已经堵住，事件被静默丢弃，
 *      断言会以「点了没反应」的形式失败，看不出真因）
 *    · 所以退到「CDP 里取坐标 → evaluate 里派发事件」：通道换成 Runtime，
 *      elementFromPoint 照样受覆盖层/pointer-events 约束，命中语义没变。
 *  E2E_CLICK_MODE=script 可强制走降级路径自测。 */
const TAP_TIMEOUT = Math.min(CMD_TIMEOUT, 8000);
async function tapByScript(x, y) {
  const hit = await evaluate(`(() => {
    const el = document.elementFromPoint(${x}, ${y});
    if (!el) return null;
    const o = { bubbles: true, cancelable: true, clientX: ${x}, clientY: ${y}, view: window, button: 0 };
    el.dispatchEvent(new PointerEvent('pointerdown', o));
    el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new MouseEvent('mouseup', o));
    /* 必须带坐标派发 click，不能用 el.click()：click() 造出来的事件 clientX/Y 是 0，
       阅读页的翻页感应区会拿着 0,0 去找「下面是谁」，直接翻页把断言打飞。 */
    el.dispatchEvent(new MouseEvent('click', o));
    return el.tagName.toLowerCase() + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/)[0] : '');
  })()`);
  return hit;
}
async function clickAt(x, y) {
  if (process.env.E2E_CLICK_MODE !== 'script') {
    try {
      /* 上一次点击留下的序列没被浏览器 ack 掉时，新 touch 会排队等——先取消一次 */
      await send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] }, 3000)
        .catch(() => { /* 没有可取消的序列是正常情况 */ });
      await send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, radiusX: 1, radiusY: 1, force: 1 }]
      }, TAP_TIMEOUT);
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, TAP_TIMEOUT);
      return;
    } catch (e) {
      console.log('  ↷ 触摸派发无响应，改用坐标命中的脚本点击：' + e.message);
    }
  }
  const hit = await tapByScript(x, y);
  console.log('  · 脚本点击命中：' + (hit || '⚠ 该坐标没有任何元素'));
}

const BASE = `http://127.0.0.1:${PORT}`;
const CHAPTER = BASE + '/novel/chapter-02.html';
const SHELF = BASE + '/novel/index.html';
const HOME = BASE + '/';
const CHAPTER_KEY = '--novel-chapter-02-html';
const POS_KEY = 'reader-pos' + CHAPTER_KEY;
const ANCHOR_KEY = 'reader-anchor' + CHAPTER_KEY;

async function goto(url, wait = 2200) {
  await send('Page.navigate', { url });
  await sleep(wait);
}

/* ---------- 断言 ---------- */
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  const line = (ok ? '  ✓ ' : '  ✗ ') + name + (!ok && detail ? '  → ' + detail : (verbose && detail ? '  (' + detail + ')' : ''));
  console.log(line);
}
function section(title) {
  CURRENT_STEP = title;
  console.log('\n' + title + '  +' + elapsed().toFixed(1) + 's');
}

/* ================= 阅读页 ================= */
section('阅读页 · 初始化');
await goto(CHAPTER);
const smoke = await evaluate(`({
  settings: !!document.getElementById('settingsOverlay'),
  status: !!document.getElementById('readerStatus'),
  paras: document.querySelectorAll('.chapter-content p').length,
  schema: localStorage.getItem('reader-schema')
})`);
check('阅读器初始化完成（设置面板、底部状态条已注入）', smoke.settings && smoke.status && smoke.paras > 10, JSON.stringify(smoke));
check('存储 schema 已写入 v3', smoke.schema === '3', 'schema=' + smoke.schema);

/* 文案规则（作者 2026-10-27 定）：「一章一句」卡的卡头必须是《章节标题》，
   不再是「这一章的蝉鸣」这种自拟词。这条钉住生成器模板，别哪天顺手改回去。 */
const kicker = await evaluate(`(() => {
  const k = document.querySelector('.chapter-afterglow .afterglow-kicker');
  if (!k) return null;
  const r = k.getBoundingClientRect();
  return { text: k.textContent.trim(), wrapped: k.scrollWidth > Math.ceil(r.width) + 1 };
})()`);
check('余韵卡卡头是《章节标题》格式（不是「这一章的XX」）',
  !!kicker && /^《第[一二三四五六七八九十百]+章·.+》$/.test(kicker.text) && kicker.text.indexOf('这一章') < 0,
  JSON.stringify(kicker));
check('卡头单行不换行（书名号 + 章节名放得下）', kicker && kicker.wrapped === false, JSON.stringify(kicker));

section('阅读页 · 位置锚点');
await evaluate(`localStorage.clear(); location.reload(); 1`);
await sleep(2000);
await evaluate(`window.scrollTo(0, (document.documentElement.scrollHeight - innerHeight) * 0.5); 1`);
/* 1200ms 而不是 700：headless 下 rAF 偶尔被节流，700ms 会读到还没落盘的旧值 */
await sleep(1200);
const saved = await evaluate(`({ pos: localStorage.getItem('${POS_KEY}'), anchor: localStorage.getItem('${ANCHOR_KEY}'), y: Math.round(scrollY) })`);
const savedPos = Number(saved.pos);
check('滚动后写入进度百分比（40–60）', savedPos > 40 && savedPos < 60, 'pos=' + saved.pos);
check('滚动后写入段落锚点', !!saved.anchor && JSON.parse(saved.anchor || '{}').i >= 0, saved.anchor);

await evaluate(`location.reload(); 1`);
await sleep(4000);
const restored = await evaluate(`(() => {
  const max = document.documentElement.scrollHeight - innerHeight;
  return { pct: Math.round(scrollY / max * 100), y: Math.round(scrollY) };
})()`);
check('重载后回到原位置（±6%）', Math.abs(restored.pct - 50) <= 6, JSON.stringify(restored));

const anchorBefore = await evaluate(`JSON.parse(localStorage.getItem('${ANCHOR_KEY}')).i`);
const fsBefore = await evaluate(`parseFloat(getComputedStyle(document.querySelector('.chapter-content')).fontSize)`);
await evaluate(`changeFontSize(-1); 1`);
await sleep(900);
const anchorAfter = await evaluate(`JSON.parse(localStorage.getItem('${ANCHOR_KEY}') || '{}').i`);
const fsAfter = await evaluate(`parseFloat(getComputedStyle(document.querySelector('.chapter-content')).fontSize)`);
check('改字号后仍停在同一段（视线不漂）', Math.abs(anchorAfter - anchorBefore) <= 1, `before=${anchorBefore} after=${anchorAfter}`);
/* 字号数值只在 CSS 的 [data-fontsize] 里定义一次；JS 只落属性。
   这条防止有人把内联 setProperty 加回来 —— 那样 CSS 又变成永不生效的死代码。 */
check('改字号真的生效（数值由 CSS 单一数据源给出）', fsAfter < fsBefore, `${fsBefore}px → ${fsAfter}px`);

section('阅读页 · 面板与主题');
await evaluate(`openDirectory(); 1`);
await sleep(400);
const dir = await evaluate(`({ visible: document.getElementById('dirOverlay').classList.contains('visible'), items: document.querySelectorAll('#dirList .dir-item').length, chapters: (window.CHAPTERS || []).length })`);
check('目录面板可打开且条目与章节数一致', dir.visible && dir.items === dir.chapters && dir.items > 0, JSON.stringify(dir));
await evaluate(`closeDirectory(); 1`);

await evaluate(`openQuotes(); 1`);
await sleep(300);
const quotes = await evaluate(`!!document.getElementById('quotesOverlay') && document.getElementById('quotesOverlay').classList.contains('visible')`);
check('摘句面板可打开', quotes === true);
await evaluate(`closeQuotes(); 1`);

/* -------- 自由选句（2026-11-25） --------
   整段收藏改成选区收藏。这一节盯五件事：
     ① 段尾引号按钮真的没了，但段落号与锚点 id 还在（「回到这一页」靠它）；
     ② 工具条贴在选区下方（Android 系统菜单在上面，放下面才不打架）；
     ③ 收藏写入的是「段号 + 段内偏移」，摘句簿显示的是那一句而不是整段；
     ④ 同章可以跨段（保存时按两段分开），跨章会被拦下；
     ⑤ 旧记录（只有 index）仍能读成整段区间，不迁移、不改写。 */
section('阅读页 · 自由选句');
await evaluate(`localStorage.removeItem('reader-quotes'); location.reload(); 1`);
await sleep(2400);

const quoteInit = await evaluate(`(() => {
  const ps = document.querySelectorAll('.chapter-content p[data-quote-index]');
  return {
    marks: document.querySelectorAll('.quote-mark').length,
    paras: ps.length,
    anchor: ps[2] ? ps[2].id : ''
  };
})()`);
check('段尾引号按钮已移除，段落标记仍在',
  quoteInit.marks === 0 && quoteInit.paras > 3 && /^quote-chapter-[0-9]+-[0-9]+$/.test(quoteInit.anchor),
  JSON.stringify(quoteInit));

const barState = await evaluate(`(async () => {
  window.scrollTo(0, 0);
  await new Promise(res => setTimeout(res, 160));
  const ps = document.querySelectorAll('.chapter-content p[data-quote-index]');
  const t = ps[2].firstChild;
  const s = getSelection(); s.removeAllRanges();
  const r = document.createRange(); r.setStart(t, 2); r.setEnd(t, 10);
  s.addRange(r);
  await new Promise(res => setTimeout(res, 280));
  const bar = document.getElementById('quoteBar');
  const rects = s.getRangeAt(0).getClientRects();
  const last = rects[rects.length - 1];
  const br = bar.getBoundingClientRect();
  return {
    visible: !bar.hidden,
    label: bar.querySelector('[data-quote-act="save"]').textContent,
    gap: Math.round(br.top - last.bottom),
    inView: br.bottom <= innerHeight + 1
  };
})()`);
check('选中一句后浮层工具条出现', barState.visible === true && barState.label.indexOf('收藏') === 0, JSON.stringify(barState));
check('工具条贴在选区下方（让开系统菜单）', barState.gap >= 8 && barState.gap <= 16 && barState.inView, JSON.stringify(barState));

const oneSaved = await evaluate(`(async () => {
  document.querySelector('#quoteBar [data-quote-act="save"]').click();
  await new Promise(res => setTimeout(res, 240));
  const list = JSON.parse(localStorage.getItem('reader-quotes') || '[]');
  const q = list[list.length - 1] || {};
  return { n: list.length, id: q.id, file: q.chapterFile, range: q.range || null, index: q.index, text: q.text, sel: getSelection().rangeCount };
})()`);
check('收藏写入段号与段内偏移',
  oneSaved.n === 1 && oneSaved.id === oneSaved.file + '::3@2-3@10' &&
  oneSaved.range && oneSaved.range.so === 2 && oneSaved.range.eo === 10 && oneSaved.index === 3,
  JSON.stringify(oneSaved));
check('收藏后选区与工具条收起', oneSaved.sel === 0, JSON.stringify({ sel: oneSaved.sel }));

const painted = await evaluate(`(() => ({
  ranges: CSS.highlights && CSS.highlights.get('ly-quote') ? CSS.highlights.get('ly-quote').size : 0,
  spans: document.querySelectorAll('span.quote-hl').length
}))()`);
check('收藏后底纹已绘制', painted.ranges === 1 || painted.spans === 1, JSON.stringify(painted));

await evaluate(`openQuotes(); 1`);
await sleep(300);
const listed = await evaluate(`(() => {
  const el = document.querySelector('#quotesList .quote-entry-text');
  return { text: el ? el.textContent : '', n: document.querySelectorAll('#quotesList .quote-entry').length };
})()`);
check('摘句簿显示选中的那一句（不是整段）', listed.n === 1 && listed.text.length === 8, JSON.stringify(listed));
await evaluate(`closeQuotes(); 1`);
await sleep(200);

const multiSel = await evaluate(`(async () => {
  const ps = document.querySelectorAll('.chapter-content p[data-quote-index]');
  const a = ps[3], b = ps[4];
  const s = getSelection(); s.removeAllRanges();
  const r = document.createRange();
  r.setStart(a.firstChild, 0);
  r.setEnd(b.firstChild, (b.textContent || '').length);
  s.addRange(r);
  await new Promise(res => setTimeout(res, 280));
  return { visible: !document.getElementById('quoteBar').hidden };
})()`);
check('同章跨段选取得以成立', multiSel.visible === true, JSON.stringify(multiSel));

const multiSaved = await evaluate(`(async () => {
  document.querySelector('#quoteBar [data-quote-act="save"]').click();
  await new Promise(res => setTimeout(res, 240));
  const list = JSON.parse(localStorage.getItem('reader-quotes') || '[]');
  const q = list[list.length - 1] || {};
  return { n: list.length, text: q.text || '', range: q.range || null };
})()`);
check('跨段摘句按两段保存',
  multiSaved.n === 2 && multiSaved.text.indexOf('\n\n') > 0 && multiSaved.range && multiSaved.range.e === 5,
  JSON.stringify({ n: multiSaved.n, range: multiSaved.range }));

const crossSel = await evaluate(`(async () => {
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise(res => setTimeout(res, 1500));
  const blocks = document.querySelectorAll('.chapter-block');
  if (blocks.length < 2) return { skipped: true };
  const a = blocks[0].querySelector('p[data-quote-index]');
  const b = blocks[1].querySelector('p[data-quote-index]');
  if (!a || !b || !a.firstChild || !b.firstChild) return { skipped: true };
  const s = getSelection(); s.removeAllRanges();
  const r = document.createRange();
  r.setStart(a.firstChild, 0);
  r.setEnd(b.firstChild, Math.min(5, b.firstChild.nodeValue.length));
  s.addRange(r);
  await new Promise(res => setTimeout(res, 320));
  const bar = document.getElementById('quoteBar');
  const hint = bar.querySelector('.quote-bar-hint');
  return {
    skipped: false,
    hint: hint.textContent,
    hintShown: !hint.hidden,
    saveHidden: bar.querySelector('[data-quote-act="save"]').hidden
  };
})()`);
check('跨章选择被拦下（提示且无收藏按钮）',
  crossSel.skipped === true || (crossSel.hint === '跨章不可摘' && crossSel.hintShown === true && crossSel.saveHidden === true),
  JSON.stringify(crossSel));

const legacy = await evaluate(`(() => {
  const old = [{ id: 'chapter-01.html::2', text: '旧记录', chapterFile: 'chapter-01.html', chapterTitle: '第一章·临渊羡鱼', index: 2 }];
  const r = LY.store.quoteRange(old[0]);
  return { s: r.s, e: r.e, so: r.so, eo: r.eo };
})()`);
check('旧摘句记录读成整段区间', legacy.s === 2 && legacy.e === 2 && legacy.so === 0 && legacy.eo === null, JSON.stringify(legacy));

/* -------- 长按整段（2026-12-02） --------
   摘句改成两段式：第一段长按 → 整段被框起来；第二段由用户拖手柄精调。
   这一节盯三件事：
     ① 长按 420ms 后选区覆盖整段，不是只选一个词；
     ② 工具条报的是整段字数，且多行选区往下让开末尾的原生手柄（≥26px）；
     ③ 「整段」按钮能把精调后的选区拉回整段。 */
section('阅读页 · 长按整段');

const longPress = await evaluate(`(async () => {
  const ps = document.querySelectorAll('.chapter-content p[data-quote-index]');
  const p = ps[4];
  p.scrollIntoView({ block: 'center' });
  await new Promise(res => setTimeout(res, 420));
  const r = p.getBoundingClientRect();
  const x = Math.round(r.left + 24), y = Math.round(r.top + 14);
  const opts = { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch',
                 isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y };
  p.dispatchEvent(new PointerEvent('pointerdown', opts));
  await new Promise(res => setTimeout(res, 620));
  p.dispatchEvent(new PointerEvent('pointerup', opts));
  await new Promise(res => setTimeout(res, 280));

  const sel = getSelection();
  const text = sel.rangeCount ? sel.toString().trim() : '';
  const para = (p.textContent || '').trim();
  const bar = document.getElementById('quoteBar');
  const rects = sel.rangeCount ? sel.getRangeAt(0).getClientRects() : [];
  const last = rects[rects.length - 1];
  const br = bar.getBoundingClientRect();
  return {
    paraLen: para.length,
    selLen: text.length,
    same: text === para,
    count: text.replace(/\\s/g, '').length,
    barVisible: !bar.hidden,
    label: bar.querySelector('[data-quote-act="save"]').textContent,
    gap: last ? Math.round(br.top - last.bottom) : -1,
    lines: rects.length,
    wholeDisabled: bar.querySelector('[data-quote-act="whole"]').disabled
  };
})()`);
check('长按一段 → 整段被框起来（不是只选一个词）',
  longPress.same && longPress.selLen === longPress.paraLen && longPress.paraLen > 20,
  JSON.stringify(longPress));
check('工具条报整段字数，多行时往下让开末尾手柄',
  longPress.barVisible && longPress.label === '收藏 ' + longPress.count + ' 字' &&
  longPress.gap >= 26 && longPress.gap <= 40 && longPress.wholeDisabled === true,
  JSON.stringify(longPress));

const wholeBack = await evaluate(`(async () => {
  const ps = document.querySelectorAll('.chapter-content p[data-quote-index]');
  const p = ps[4];
  /* 用户去抓原生手柄：先落一次按下（这一步会作废整段锚定窗口，
     免得把「用户主动收窄」当成「系统手势覆盖」又顶回整段） */
  const pr = p.getBoundingClientRect();
  p.dispatchEvent(new PointerEvent('pointerdown', {
    bubbles: true, cancelable: true, pointerId: 8, pointerType: 'touch',
    isPrimary: true, button: 0, buttons: 1,
    clientX: Math.round(pr.left + 30), clientY: Math.round(pr.top + 14)
  }));
  /* 再把选区缩到句首 4 个字，模拟用户拖手柄精调 */
  const s = getSelection(); s.removeAllRanges();
  const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, null);
  const t = walker.nextNode();
  const r = document.createRange();
  r.setStart(t, 0);
  r.setEnd(t, Math.min(4, t.nodeValue.length));
  s.addRange(r);
  await new Promise(res => setTimeout(res, 280));
  const before = {
    len: s.toString().length,
    label: document.querySelector('#quoteBar [data-quote-act="save"]').textContent
  };
  document.querySelector('#quoteBar [data-quote-act="whole"]').click();
  await new Promise(res => setTimeout(res, 240));
  const after = getSelection().toString().trim();
  const para = (p.textContent || '').trim();
  getSelection().removeAllRanges();
  return { before, afterLen: after.length, paraLen: para.length, same: after === para };
})()`);
check('「整段」按钮把精调后的选区拉回整段',
  wholeBack.before.len < wholeBack.paraLen && wholeBack.same &&
  wholeBack.afterLen === wholeBack.paraLen, JSON.stringify(wholeBack));

const quoteFpBackup = await evaluate(`localStorage.getItem('reader-footprints')`);
await evaluate(`(() => {
  const v = ${JSON.stringify(quoteFpBackup)};
  if (v == null) localStorage.removeItem('reader-footprints');
  else localStorage.setItem('reader-footprints', v);
  localStorage.removeItem('reader-quotes');
  return 1;
})()`);

await evaluate(`setTheme('dark'); 1`);
await sleep(300);
const theme = await evaluate(`({ attr: document.documentElement.getAttribute('data-theme'), stored: localStorage.getItem('reader-theme'), meta: (document.querySelector('meta[name="theme-color"]') || {}).content })`);
check('切换主题同时落到 DOM / localStorage / theme-color', theme.attr === 'dark' && theme.stored === 'dark' && theme.meta === '#1c1c1c', JSON.stringify(theme));
await evaluate(`setTheme('wheat'); 1`);

section('阅读页 · 自动滚屏');
await evaluate(`window.scrollTo(0, 0); toggleAutoScroll(); 1`);
await sleep(1200);
const auto = await evaluate(`({
  active: !!document.getElementById('autoScrollPill'),
  level: document.querySelector('#autoScrollPill .auto-level') ? document.querySelector('#autoScrollPill .auto-level').textContent : null,
  y: Math.round(scrollY),
  stored: localStorage.getItem('reader-autoscroll-speed')
})`);
check('自动滚屏启动：悬浮条出现、默认速度 5、页面在动', auto.active && auto.level === '5' && auto.y > 0, JSON.stringify(auto));
await evaluate(`window.scrollTo(0, scrollY + 400); 1`);
await sleep(600);
const tookOver = await evaluate(`Math.round(scrollY) >= 400`);
check('手动滚动能接管（不会被顶回原位）', tookOver === true);
await evaluate(`toggleAutoScroll(); 1`);
await sleep(200);
const stopped = await evaluate(`(() => {
  const p = document.getElementById('autoScrollPill');
  return !!p && p.classList.contains('visible');
})()`);
check('再点一次即停止（悬浮条隐藏）', stopped === false);

await evaluate(`toggleAutoScroll(); 1`);
await sleep(800);
await evaluate(`document.querySelector('#autoScrollPill .auto-stop').click(); 1`);
await sleep(300);
const clickedStop = await evaluate(`document.getElementById('autoScrollPill').classList.contains('visible')`);
check('点悬浮条 ✕ 能真的停下（真实点击路径）', clickedStop === false);

section('阅读页 · 远程开关');
const flagFile = await evaluate(`fetch('/flags.json', { cache: 'no-store' }).then(r => r.json()).then(j => ({ keys: Object.keys(j.flags || {}).sort() }))`);
/* 不写死数量：开关是成对登记的（DEFAULTS 与 flags.json），少一个就等于
   线上关不掉那个功能。这条断言专门防「加了开关却忘了登记」。 */
const flagKeys = await evaluate(`Object.keys(LY.flags.all()).sort()`);
check('flags.json 与前端登记的开关一一对应',
  JSON.stringify(flagFile.keys) === JSON.stringify(flagKeys),
  JSON.stringify({ file: flagFile.keys, js: flagKeys }));
await evaluate(`LY.flags.apply({ autoscroll: false }); 1`);
const flagHidden = await evaluate(`(() => {
  const b = document.querySelector('button[onclick*="toggleAutoScroll"]');
  return b ? getComputedStyle(b).display === 'none' : null;
})()`);
check('关掉 autoscroll：工具栏入口被隐藏', flagHidden === true, 'hidden=' + flagHidden);
await evaluate(`window.scrollTo(0, 0); toggleAutoScroll(); 1`);
await sleep(500);
const notStarted = await evaluate(`(() => {
  const p = document.getElementById('autoScrollPill');
  return p ? p.classList.contains('visible') : false;
})()`);
check('关掉 autoscroll：直接调用也不会启动', notStarted === false);
await evaluate(`LY.flags.apply({ autoscroll: true }); 1`);
const flagBack = await evaluate(`(() => {
  const b = document.querySelector('button[onclick*="toggleAutoScroll"]');
  return b ? getComputedStyle(b).display !== 'none' : null;
})()`);
check('恢复开关：入口立刻回来（不用刷新）', flagBack === true, 'shown=' + flagBack);

section('阅读页 · 阅读数据备份');
await evaluate(`localStorage.setItem('${POS_KEY}', '42'); openDataModal('export'); 1`);
await sleep(300);
const exported = await evaluate(`(() => {
  const raw = document.getElementById('dataText').value;
  let p = null;
  try { p = JSON.parse(raw); } catch (e) {}
  return { ok: !!p, schema: p && p.schema, hasPos: !!(p && p.data && p.data['${POS_KEY}']),
           foreign: !!(p && p.data && p.data['other-app']),
           readonly: document.getElementById('dataText').hasAttribute('readonly') };
})()`);
check('导出：JSON 合法、含进度键、不含无关键', exported.ok && exported.schema === 3 && exported.hasPos && !exported.foreign, JSON.stringify(exported));
check('导出：文本框只读（防误改）', exported.readonly === true);

/* ===== S1 导出桥：带自定义字体，且旧版仍能读回 ===== */
const s1Export = await evaluate(`(async () => {
  /* 造一条 IndexedDB 字体记录，模拟读者导入过自定义字体 */
  const bytes = new Uint8Array([1,2,3,4,5,6,7,8,9]);
  await new Promise((res, rej) => {
    const req = indexedDB.open('linyuan-font', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('fonts')) db.createObjectStore('fonts');
    };
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('fonts', 'readwrite');
      tx.objectStore('fonts').put({ name: '测试字体.ttf', data: bytes.buffer, at: 123456 }, 'user');
      tx.oncomplete = () => { db.close(); res(); };
      tx.onerror = () => { db.close(); rej(tx.error); };
    };
    req.onerror = () => rej(req.error);
  });
  openDataModal('export');
  /* 等字体读完：bridge:1 出现在文本框里才算最终备份 */
  for (let i = 0; i < 40; i++) {
    try { if (JSON.parse(document.getElementById('dataText').value).bridge === 1) break; } catch (e) {}
    await new Promise(r => setTimeout(r, 50));
  }
  const p = JSON.parse(document.getElementById('dataText').value);
  const f = p.fonts && p.fonts[0];
  return {
    app: p.app, schema: p.schema, hasSummary: !!p.summary, hasData: !!p.data,
    exportedAt: typeof p.exportedAt, bridge: p.bridge,
    fontsLen: p.fonts && p.fonts.length,
    f: f, decodedLen: f ? atob(f.base64).length : -1,
    pos: p.data && p.data['${POS_KEY}']
  };
})()`);
check('S1 导出：只追加 bridge/fonts，app/schema/summary/data 一个不少',
  s1Export.app === 'linyuan-reader' && s1Export.schema === 3 &&
  s1Export.hasSummary && s1Export.hasData && s1Export.exportedAt === 'string' &&
  s1Export.bridge === 1, JSON.stringify({ app: s1Export.app, schema: s1Export.schema,
    summary: s1Export.hasSummary, data: s1Export.hasData, bridge: s1Export.bridge }));
check('S1 导出：自定义字体转 base64，字段齐全且字节可还原',
  s1Export.fontsLen === 1 && !!s1Export.f &&
  s1Export.f.db === 'linyuan-font' && s1Export.f.store === 'fonts' &&
  s1Export.f.key === 'user' && s1Export.f.name === '测试字体.ttf' &&
  s1Export.f.mime === 'font/ttf' && s1Export.f.at === 123456 &&
  s1Export.decodedLen === 9, JSON.stringify(s1Export.f && { db: s1Export.f.db,
    name: s1Export.f.name, mime: s1Export.f.mime, decoded: s1Export.decodedLen }));

const s1ImportBack = await evaluate(`(() => {
  const err = LY.store.importReaderData(document.getElementById('dataText').value);
  return { err: err, pos: localStorage.getItem('${POS_KEY}') };
})()`);
check('S1 导出：新版备份能被 WebView 版自身 importReaderData 读回',
  s1ImportBack.err === '' && s1ImportBack.pos === '42', JSON.stringify(s1ImportBack));
/* 清掉测试字体，别让后面几节误以为用户装过自定义字体 */
await evaluate(`new Promise((res) => {
  const r = indexedDB.deleteDatabase('linyuan-font');
  r.onsuccess = r.onerror = r.onblocked = () => res(1);
})`);

await evaluate(`closeDataModal(); localStorage.setItem('${POS_KEY}', '7'); openDataModal('import'); 1`);
await sleep(200);
const importPayload = JSON.stringify({ app: 'linyuan-reader', schema: 2, data: { [POS_KEY]: '88', 'other-app': 'x' } });
await evaluate(`document.getElementById('dataText').value = ${JSON.stringify(importPayload)}; dataPrimaryAction(); 1`);
const armed = await evaluate(`({ text: document.getElementById('dataPrimary').textContent, pos: localStorage.getItem('${POS_KEY}') })`);
check('导入：第一次点击只上膛、不写入', armed.text.indexOf('确认') >= 0 && armed.pos === '7', JSON.stringify(armed));
await evaluate(`dataPrimaryAction(); 1`);
await sleep(300);
const applied = await evaluate(`({ pos: localStorage.getItem('${POS_KEY}'), foreign: localStorage.getItem('other-app') })`);
/* 导入后会自动 reload。旧页面的 pagehide 会抢先写一个 0，把刚导入的进度抹掉 ——
   这条断言就是防它回潮（只有用户真滚到顶部才允许写 0）。 */
await sleep(1800);
const afterImportReload = await evaluate(`({ pos: localStorage.getItem('${POS_KEY}'), y: Math.round(scrollY) })`);
check('导入后自动重载：进度没被抹成 0，且已落回原位', afterImportReload.pos === '88' && afterImportReload.y > 0, JSON.stringify(afterImportReload));
check('导入：第二次点击写入备份值', applied.pos === '88', 'pos=' + applied.pos);
check('导入：白名单外的键被忽略', applied.foreign === null);

/* ================= 楷体双片 ================= */
section('阅读页 · 楷体双片（主片必下，兜底片按需）');
await evaluate(`setFontFamily('kai'); 1`);
await sleep(900);
const kai = await evaluate(`(() => {
  const fams = Array.from(document.fonts).map(f => ({ n: f.family.replace(/"/g, ''), s: f.status }));
  return {
    stack: getComputedStyle(document.querySelector('.chapter-content')).fontFamily,
    main: fams.find(x => x.n === 'LinyuanKai'),
    rest: fams.find(x => x.n === 'LinyuanKaiRest')
  };
})()`);
/* 浏览器回读字体栈时会把不含空格的族名去掉引号（LinyuanKai, LinyuanKaiRest, "Kaiti SC"），
   所以不能按带引号的字符串匹配，得按逗号切开逐项比。 */
const kaiTokens = (kai.stack || '').split(',').map(s => s.trim().replace(/^["']|["']$/g, ''));
const iMain = kaiTokens.indexOf('LinyuanKai');
const iRest = kaiTokens.indexOf('LinyuanKaiRest');
check('楷体字体栈里兜底片紧跟主片（放后面就永远轮不到）',
  iMain >= 0 && iRest === iMain + 1, kai.stack);
check('主片已加载，兜底片保持未下载',
  !!kai.main && kai.main.s === 'loaded' && (!kai.rest || kai.rest.s === 'unloaded'),
  JSON.stringify(kai));
await evaluate(`setFontFamily('fzyouhei'); 1`);

/* ================= 导入字体 ================= */
section('阅读页 · 导入自己的字体');
await evaluate(`openSettings(); 1`);
await sleep(300);
const fontUi = await evaluate(`({
  btn: !!document.getElementById('fontImportBtn'),
  input: !!document.getElementById('fontFileInput'),
  clearHidden: (() => {
    const c = document.getElementById('fontImportClear');
    return !!c && getComputedStyle(c).display === 'none';
  })()
})`);
check('设置面板有导入入口，未导入时不显示「移除」', fontUi.btn && fontUi.input && fontUi.clearHidden, JSON.stringify(fontUi));

/* 拿站点自带的楷体子集当「读者的字体文件」：走真实的 change 事件，
   所以文件校验、FileReader/arrayBuffer、FontFace、IndexedDB 都会被真的跑一遍。 */
await evaluate(`(async () => {
  const res = await fetch('/assets/fonts/linyuan-kai-subset.woff2');
  const buf = await res.arrayBuffer();
  const input = document.getElementById('fontFileInput');
  const dt = new DataTransfer();
  dt.items.add(new File([buf], '测试字体.woff2', { type: 'font/woff2' }));
  input.files = dt.files;
  input.dispatchEvent(new Event('change'));
  return true;
})()`);
await sleep(1600);
/* 用 FontFaceSet 里的记录判断「装上了没有」，不用 fonts.check()：
   check 要传样本字，子集字体缺这个字就会误报 false。 */
const FONT_ON = `Array.from(document.fonts).some(f => f.family.replace(/"/g, '') === 'LinyuanUser' && f.status === 'loaded')`;
const fontApplied = await evaluate(`({
  stored: localStorage.getItem('reader-fontfamily'),
  name: localStorage.getItem('reader-custom-font'),
  stack: getComputedStyle(document.querySelector('.chapter-content')).fontFamily,
  loaded: ${FONT_ON},
  hint: (document.getElementById('fontFamilyHint') || {}).textContent
})`);
const stackAtHead = (fontApplied.stack || '').indexOf('LinyuanUser');
check('导入后正文切到自定义字体栈', fontApplied.stored === 'custom' && stackAtHead >= 0 && stackAtHead < 3, JSON.stringify(fontApplied));
check('字体真的装进了 FontFaceSet', fontApplied.loaded === true, JSON.stringify(fontApplied));
check('文件名写进提示语', (fontApplied.hint || '').indexOf('测试字体.woff2') >= 0, fontApplied.hint);

await evaluate(`location.reload(); 1`);
await sleep(3200);
const fontRestored = await evaluate(`({
  stored: localStorage.getItem('reader-fontfamily'),
  stack: getComputedStyle(document.querySelector('.chapter-content')).fontFamily,
  loaded: ${FONT_ON}
})`);
check('重载后从 IndexedDB 自动装回（不用再导入一次）',
  fontRestored.stored === 'custom' && (fontRestored.stack || '').indexOf('LinyuanUser') >= 0 && fontRestored.loaded === true,
  JSON.stringify(fontRestored));

await evaluate(`openSettings(); 1`);
await sleep(300);
const beforeClear = await evaluate(`({
  text: document.getElementById('fontImportBtn').textContent,
  clearShown: getComputedStyle(document.getElementById('fontImportClear')).display !== 'none'
})`);
check('已导入时按钮变「更换字体文件」并出现「移除」', beforeClear.text.indexOf('更换') >= 0 && beforeClear.clearShown, JSON.stringify(beforeClear));
await evaluate(`clearFontFile(); 1`);
await sleep(900);
const fontCleared = await evaluate(`({
  stored: localStorage.getItem('reader-fontfamily'),
  name: localStorage.getItem('reader-custom-font'),
  stack: getComputedStyle(document.querySelector('.chapter-content')).fontFamily,
  text: document.getElementById('fontImportBtn').textContent
})`);
check('移除后回到黑体，记录一并清掉',
  fontCleared.stored === 'fzyouhei' && fontCleared.name === null && (fontCleared.stack || '').indexOf('LinyuanUser') < 0,
  JSON.stringify(fontCleared));
await evaluate(`closeSettings(); 1`);

/* ================= 书架页 ================= */
section('书架页 · 阅读足迹');
const today = new Date();
const token = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].join('-');
const dayAgo = n => { const d = new Date(today); d.setDate(d.getDate() - n); return token(d); };
await evaluate(`localStorage.setItem('reader-footprints', JSON.stringify({
  days: ['${dayAgo(1)}', '${dayAgo(2)}', '${dayAgo(9)}'],
  quotes: ['a', 'b', 'c'],
  time: 5400,
  dayTime: {}
})); 1`);
await goto(SHELF);
const shelf = await evaluate(`({
  pills: Array.from(document.querySelectorAll('#novelFootprintsMetrics .footprint-pill')).map(el => el.textContent),
  visible: (document.getElementById('novelFootprints') || {}).style ? document.getElementById('novelFootprints').style.display : '',
  debug: {
    ready: document.readyState,
    hasFp: !!document.getElementById('novelFootprints'),
    fp: (localStorage.getItem('reader-footprints') || '').slice(0, 40),
    pos: localStorage.getItem('reader-pos${CHAPTER_KEY}')
  },
  /* 章节进度条：每章一段，且不能撑破卡片（章数增长时缝隙要跟着收） */
  segs: (function() {
    var row = document.querySelector('#overviewChapters .overview-chapter-row');
    if (!row) return null;
    return {
      n: row.querySelectorAll('.dot').length,
      gap: getComputedStyle(row).gap,
      over: row.scrollWidth - row.clientWidth
    };
  })(),
  chapters: (window.CHAPTERS || []).length,
  /* 书讯两行：第一行「连载中 · N 章 · N 字」，第二行「已读 N%」且不带前导「·」 */
  stats: (function() {
    var el = document.querySelector('.detail-meta .stats');
    if (!el) return null;
    var lines = Array.from(el.querySelectorAll('.stats-line')).map((n) => n.textContent);
    return { lines: lines, lineCount: lines.length, html: el.innerHTML.length };
  })()
})`);
const pills = shelf.pills || [];
check('足迹显示为 3 枚指标（已读/摘句/时长）', pills.length === 3, JSON.stringify(pills) + ' debug=' + JSON.stringify(shelf.debug));
check('书讯拆成两行，「已读」在第二行且不带前导「·」',
  !!shelf.stats && shelf.stats.lineCount === 2
    && /^连载中 · \d+ 章 · \d+ 字$/.test(shelf.stats.lines[0] || '')
    && /^已读 \d+%$/.test(shelf.stats.lines[1] || ''),
  JSON.stringify(shelf.stats));
check('时长格式正确（1 时 30 分）', pills.some(t => t.indexOf('1 时 30 分') >= 0), JSON.stringify(pills));
/* 「连续 N 天」这枚指标已按设计移除，别被后续改动悄悄加回来 */
check('不再显示「连续」天数', !pills.some(t => t.indexOf('连续') >= 0), JSON.stringify(pills));
const segs = shelf.segs;
check('章节进度条一章一段、且不溢出版心',
  !!segs && segs.n === shelf.chapters && segs.n > 0 && segs.over <= 1,
  JSON.stringify(segs) + ' chapters=' + shelf.chapters);

/* ================= 站内「新章节更新了」横幅 =================
   数据源 announce.json 由 tools/make-announce.mjs 从 CHAPTERS 生成（取章号最大者）。
   被测行为：远端章号 > 已记录章号 → 弹横幅；点「去读」/「✕」→ 记录并消失；
   已记录到最新章 → 不弹；正停在最新章页面上 → 静默记录不弹。 */
section('站内更新横幅');
/* 期望值一律从 announce.json 现取（不写死章号）—— 硬编码在第七章上线当天
   就连挂 4 条「正确的功能 vs 过期的期望」。 */
await evaluate(`sessionStorage.clear(); 1`);
await goto(HOME);
const ann = await evaluate(`fetch('announce.json', { cache: 'no-store' }).then((r) => r.json())`);
const LATEST = ann.chapter;
const LATEST_URL = ann.url;
const SEEN = String(LATEST - 1);
await evaluate(`sessionStorage.clear(); localStorage.setItem('reader-notice-seen', '${SEEN}'); 1`);
await goto(HOME);
await sleep(600);
const noticeShown = await evaluate(`(() => {
  const bar = document.getElementById('lyNotice');
  return {
    exists: !!bar,
    text: bar ? (bar.querySelector('.notice-text') || {}).textContent : '',
    href: bar ? (bar.querySelector('.notice-go') || {}).getAttribute('href') : '',
    visible: bar ? getComputedStyle(bar).opacity : ''
  };
})()`);
/* 文案从「第 11 章《第十一章·晚饭》更新了」改成「新章・晚饭」：
   章名自带序号，原先把章号说了两遍。期望值同样从 announce.json 现取。 */
const LATEST_SHORT = String(ann.title || '').replace(/^\s*第[零一二三四五六七八九十百千\d]+章\s*[·•・.、:：\-]\s*/, '').trim();
check('看到第 ' + SEEN + ' 章时弹出「新章・' + LATEST_SHORT + '」横幅',
  noticeShown.exists && noticeShown.text === '新章・' + LATEST_SHORT && noticeShown.visible === '1',
  JSON.stringify(noticeShown));
check('横幅「去读」指向最新章节', noticeShown.href === LATEST_URL, String(noticeShown.href) + ' != ' + LATEST_URL);
await evaluate(`document.querySelector('#lyNotice .notice-close').click(); 1`);
await sleep(120);
const noticeClosed = await evaluate(`(() => ({
  gone: !document.getElementById('lyNotice'),
  seen: localStorage.getItem('reader-notice-seen')
}))()`);
check('点 ✕ 后横幅消失且已记录到第 ' + LATEST + ' 章', noticeClosed.gone && noticeClosed.seen === String(LATEST), JSON.stringify(noticeClosed));
await goto(HOME);
await sleep(600);
const noticeQuiet = await evaluate(`!!document.getElementById('lyNotice')`);
check('已看到最新章后不再弹', noticeQuiet === false, 'exists=' + noticeQuiet);
await evaluate(`sessionStorage.clear(); localStorage.setItem('reader-notice-seen', '${SEEN}'); 1`);
await goto(BASE + LATEST_URL);
await sleep(600);
const noticeOnLatest = await evaluate(`(() => ({
  exists: !!document.getElementById('lyNotice'),
  seen: localStorage.getItem('reader-notice-seen')
}))()`);
check('正停留在最新章节页时不弹、只静默标记', noticeOnLatest.exists === false && noticeOnLatest.seen === String(LATEST), JSON.stringify(noticeOnLatest));
/* 6 秒后自己收起，且不算「已看到」：下回进站还会提，直到点「去读」或 ✕ */
await evaluate(`sessionStorage.clear(); localStorage.setItem('reader-notice-seen', '${SEEN}'); 1`);
await goto(HOME);
await sleep(6800);
const noticeAuto = await evaluate(`(() => ({
  exists: !!document.getElementById('lyNotice'),
  seen: localStorage.getItem('reader-notice-seen')
}))()`);
check('横幅 6 秒后自动收起，且不替读者记成「已看到」',
  noticeAuto.exists === false && noticeAuto.seen === SEEN, JSON.stringify(noticeAuto));

section('无限流：章末接续');
/* 这一组盯的是「往下读不换页」：章末的「一章一句」是接缝，滚过去就是下一章。
   用 window 上的标记判断有没有真刷新，期望的章名从 CHAPTERS 现取。 */
await goto(BASE + '/novel/chapter-03.html');
const flowStart = await evaluate(`({
  blocks: document.querySelectorAll('.chapter-block').length,
  navs: document.querySelectorAll('.chapter-bottom-nav a').length,
  flow: !!document.getElementById('readingFlow'),
  cur: LY.store.getCurrentFileName()
})`);
check('正文流里不再有上一章/下一章按钮', flowStart.navs === 0, 'navs=' + flowStart.navs);
check('首屏只装当前一章', flowStart.blocks === 1 && flowStart.cur === 'chapter-03.html' && flowStart.flow, JSON.stringify(flowStart));

/* 滚到章末：自动接上第四章，且不整页刷新 */
await evaluate(`window.__noReload = 1; window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(1500);
const appended = await evaluate(`({
  noReload: window.__noReload === 1,
  blocks: [...document.querySelectorAll('.chapter-block')].map(b => b.dataset.file),
  pct: LY.engine.getCurrentProgressPct()
})`);
check('滚到章末自动接上第四章', appended.blocks.length === 2 && appended.blocks[1] === 'chapter-04.html', JSON.stringify(appended.blocks));
check('接章不整页刷新', appended.noReload);
check('接章后本章进度不被拉回（≥95）', appended.pct >= 95, 'pct=' + appended.pct);

/* 滚进新章：URL / 章节 id / 标题 / 顶栏 一起换 */
await evaluate(`(() => {
  const b = document.querySelectorAll('.chapter-block')[1];
  window.scrollTo(0, b.getBoundingClientRect().top + window.pageYOffset + 600);
  return 1;
})()`);
await sleep(1000);
const entered = await evaluate(`({
  cur: LY.store.getCurrentFileName(),
  path: location.pathname,
  title: document.title,
  topbar: (document.querySelector('.chapter-name') || {}).textContent || '',
  prev: document.querySelector('.prev-ch').getAttribute('href'),
  next: document.querySelector('.next-ch').getAttribute('href'),
  pct: LY.engine.getCurrentProgressPct(),
  expected: (window.CHAPTERS.filter(c => c.file === 'chapter-04.html')[0] || {}).title,
  pos: Object.keys(localStorage)
    .filter(k => k.indexOf('reader-pos') === 0)
    .reduce((m, k) => (m[k] = localStorage.getItem(k), m), {})
})`);
check('滚进第四章：URL 与章节 id 同步', entered.cur === 'chapter-04.html' && entered.path.indexOf('chapter-04') >= 0, entered.cur + ' / ' + entered.path);
check('滚进第四章：标题与顶栏同步', entered.title === entered.expected && entered.topbar === entered.expected, entered.title + ' / ' + entered.topbar);
check('上下章链接重新指过', entered.prev === 'chapter-03.html' && entered.next === 'chapter-05.html', entered.prev + ' / ' + entered.next);
/* 进度按章块算：进章 600px 应该是个小比例，而不是整页 scrollHeight 的比例 */
check('进度按当前章块算，不是整页比例', entered.pct >= 0 && entered.pct <= 30, 'pct=' + entered.pct);
check('上一章进度保留、新章单独落盘',
  entered.pos['reader-pos--novel-chapter-03-html'] !== undefined &&
  entered.pos['reader-pos--novel-chapter-04-html'] !== undefined,
  JSON.stringify(entered.pos));
check('读完的第三章被标记为已读', await evaluate(`localStorage.getItem('reader-done--novel-chapter-03-html') === '1'`));

/* 底部工具栏「下一章」= 接上并落位，不是换页 */
await goto(BASE + '/novel/chapter-02.html');
await evaluate(`document.querySelector('.next-ch').click(); 1`);
await sleep(1500);
const viaBar = await evaluate(`({
  blocks: [...document.querySelectorAll('.chapter-block')].map(b => b.dataset.file),
  cur: LY.store.getCurrentFileName(),
  top: Math.round(document.querySelectorAll('.chapter-block')[1].getBoundingClientRect().top)
})`);
check('底部「下一章」接上并把读者送到章首',
  viaBar.blocks[1] === 'chapter-03.html' && Math.abs(viaBar.top) < 4 && viaBar.cur === 'chapter-03.html',
  JSON.stringify(viaBar));

/* 接上来的章必须和第一章一个待遇：自定义字体、阅读辅助都要跟过去 */
const inherited = await evaluate(`(() => {
  setFontFamily('kai');
  const blocks = document.querySelectorAll('.chapter-block');
  const fonts = [...blocks].map(b => getComputedStyle(b.querySelector('.chapter-content')).fontFamily);
  toggleReadingAid('dialogue');   /* 默认关 → 打开，两章都应有 .dlg */
  const dlg = [...blocks].map(b => b.querySelectorAll('.dlg').length > 0);
  toggleReadingAid('dialogue');   /* 关回去，别影响后面的断言 */
  return { fonts, dlg, same: fonts[0] === fonts[1] };
})()`);
check('接上来的章继承自定义字体', inherited.same && /kai|楷/i.test(inherited.fonts[1]), JSON.stringify(inherited.fonts));
check('阅读辅助也作用到接上来的章', inherited.dlg[0] && inherited.dlg[1], JSON.stringify(inherited.dlg));

/* 跨块摘句：id 必须带章，否则「回到这一页」会跳到别的章 */
await goto(BASE + '/novel/chapter-03.html');
await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(1400);
const quoteIds = await evaluate(`(() => {
  const blocks = document.querySelectorAll('.chapter-block');
  const a = blocks[0].querySelectorAll('.collectable-paragraph')[2];
  const b = blocks[1].querySelectorAll('.collectable-paragraph')[2];
  return { a: a.id, b: b.id, af: a.dataset.chapterFile, bf: b.dataset.chapterFile };
})()`);
check('跨块摘句 id 不撞车',
  quoteIds.a !== quoteIds.b && quoteIds.a.indexOf('chapter-03') >= 0 && quoteIds.b.indexOf('chapter-04') >= 0,
  JSON.stringify(quoteIds));

/* 往上接：滚到章首继续上滑，把上一章插到上方，且视线不能跳 */
/* 模拟一次真正的「往上滑」：先给一个上滑手势，再把位置挪回章首。
   只 scrollTo(0,0) 不算 —— 代码要求同时有手势，否则加载时的滚动恢复会被误判。 */
async function pullUpTo(top = 0) {
  await evaluate(`window.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 })); 1`);
  await evaluate(`window.scrollTo(0, ${top}); 1`);
}

section('无限流：章首往回接');
await goto(BASE + '/novel/chapter-03.html');
await evaluate(`window.scrollTo(0, 600); 1`);
await sleep(450);
await pullUpTo();
await sleep(1600);
const afterUp = await evaluate(`({
  blocks: [...document.querySelectorAll('.chapter-block')].map(b => b.dataset.file),
  y: Math.round(window.scrollY),
  h0: Math.round(document.querySelectorAll('.chapter-block')[0].getBoundingClientRect().height),
  top: Math.round(document.querySelectorAll('.chapter-block')[1].getBoundingClientRect().top),
  cur: LY.store.getCurrentFileName()
})`);
check('上滑到章首把上一章插到上方',
  afterUp.blocks[0] === 'chapter-02.html' && afterUp.blocks[1] === 'chapter-03.html',
  JSON.stringify(afterUp.blocks));
/* 补偿到位的判据：滚动量正好等于新插进来的那一块高度，
   而且正在读的那一块仍停在视口顶端（插入前它就在 0）。 */
check('插入后滚动量 = 新块高度（视线不跳）', Math.abs(afterUp.y - afterUp.h0) <= 8, JSON.stringify({ y: afterUp.y, h0: afterUp.h0 }));
check('正在读的那一块仍停在原位', Math.abs(afterUp.top) <= 6, 'top=' + afterUp.top);
check('插入后当前章不变', afterUp.cur === 'chapter-03.html', afterUp.cur);

/* 再往上一次：第一章接上；第二次就该到底不动了 */
await evaluate(`window.scrollTo(0, 600); 1`);
await sleep(450);
await pullUpTo();
await sleep(1500);
const upTwice = await evaluate(`[...document.querySelectorAll('.chapter-block')].map(b => b.dataset.file)`);
check('继续上滑把第一章也接上', upTwice[0] === 'chapter-01.html' && upTwice.length === 3, JSON.stringify(upTwice));
await evaluate(`window.scrollTo(0, 600); 1`);
await sleep(450);
await pullUpTo();
await sleep(1200);
const upStop = await evaluate(`document.querySelectorAll('.chapter-block').length`);
check('到第一章就停，不再往上插', upStop === 3, 'blocks=' + upStop);

/* 滚回上一章的正文里，URL 与章节 id 要跟着走 */
await evaluate(`(() => {
  const b = document.querySelectorAll('.chapter-block')[1];
  window.scrollTo(0, b.getBoundingClientRect().top + window.pageYOffset + 500);
  return 1;
})()`);
await sleep(900);
const upEntered = await evaluate(`({ cur: LY.store.getCurrentFileName(), path: location.pathname })`);
check('往上滚进上一章：URL 与章节 id 同步',
  upEntered.cur === 'chapter-02.html' && upEntered.path.indexOf('chapter-02') >= 0,
  JSON.stringify(upEntered));

/* 键盘 ←：链条里没有上一章时，插到上方并落位到它的开头 */
await goto(BASE + '/novel/chapter-02.html');
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); 1`);
await sleep(1500);
const kbdUp = await evaluate(`({
  blocks: [...document.querySelectorAll('.chapter-block')].map(b => b.dataset.file),
  top: Math.round(document.querySelector('.chapter-block').getBoundingClientRect().top),
  cur: LY.store.getCurrentFileName()
})`);
check('键盘 ← 把上一章插到上方并落位到章首',
  kbdUp.blocks[0] === 'chapter-01.html' && Math.abs(kbdUp.top) < 4 && kbdUp.cur === 'chapter-01.html',
  JSON.stringify(kbdUp));

/* 末章不写死：CHAPTERS 每加一章，下面的 URL 跟着数据走。
   这里曾经固定写 chapter-07.html，第八、九章上线后「末章」相关的四条断言全部失效
   （末章反而被当成中间章，滚到底当然会追加）。断言值早就按数据算了，URL 却是常量 ——
   「加一章不用改测试」这个约定只兑现了一半。 */
const tailInfo = await evaluate(`(() => {
  const l = window.CHAPTERS || [];
  const at = i => l[l.length - 1 - i] || {};
  return {
    lastFile: at(0).file || '', lastNum: at(0).num || 0, lastTitle: at(0).title || '',
    prevFile: at(1).file || '', prevTitle: at(1).title || '',
    thirdFile: at(2).file || ''
  };
})()`);
const LAST_FILE = tailInfo.lastFile;
const PREV_FILE = tailInfo.prevFile;
const THIRD_FILE = tailInfo.thirdFile;
/* 阅读进度在 localStorage 里的键，必须和 js/chapters.js 的 getChapterStorageId 逐字一致：
   它先把 file 补成 '/novel/<file>'，再把非字母数字/短横全换成 '-' 并合并连续短横 ——
   于是前导斜杠也变成一个短横，键是 'reader-pos-' + '-novel-chapter-09-html'，中间两个短横。 */
const storageKey = f => ('/novel/' + f).replace(/[^a-zA-Z0-9-]/g, '-').replace(/-+/g, '-');
if (!LAST_FILE) {
  throw new Error('未能从 window.CHAPTERS 读到末章文件名，末章相关断言无法进行');
}

/* 末章滚到底不追加、不报错 */
await goto(BASE + '/novel/' + LAST_FILE);
await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(1300);
const lastCh = await evaluate(`({
  blocks: document.querySelectorAll('.chapter-block').length,
  pct: LY.engine.getCurrentProgressPct()
})`);
check('末章滚到底不再追加、不报错', lastCh.blocks === 1 && lastCh.pct >= 95, JSON.stringify(lastCh));

section('末章收束卡');

/* 中间章不该出现「读完了」——那个按钮只在真有下一章可等时才成立 */
await goto(BASE + '/novel/chapter-03.html');
await sleep(700);
const midCoda = await evaluate(`document.querySelectorAll('.chapter-coda').length`);
check('中间章没有收束卡', midCoda === 0, 'count=' + midCoda);

await goto(BASE + '/novel/' + LAST_FILE);
await sleep(900);
/* 催更计数打的是真实第三方接口，测试不能真去 hit —— 否则每次跑测试、
   每次 CI 都把线上数字刷大一次。/get 只读无害，这里连它一起拦掉，
   顺便验证「接口不可用时按钮仍然能点」。 */
await evaluate(`(() => {
  const orig = window.fetch;
  window.fetch = function (url) {
    if (String(url).indexOf('abacus') >= 0) return Promise.reject(new Error('blocked in e2e'));
    return orig.apply(this, arguments);
  };
  return 1;
})()`);
/* 期望值全部按 CHAPTERS 现算，不在测试里写死「7 章 / 15,648 字」——
   加一章之后这条断言不该需要跟着改 */
/* 这一段所有取值都给了兜底：以前 countText / back 直接点下去，一旦收束卡没渲染，
   这里抛 TypeError 会把后面的断言整段吞掉 —— CI 上只看得到前面两条红，真正的原因
   藏在「进程以 1 退出」里。断言失败要失败得起，不能连累后续检查。 */
const coda = await evaluate(`(() => {
  const box = document.querySelector('.chapter-coda');
  if (!box) return { ok: false };
  const list = window.CHAPTERS;
  const words = list.reduce((n, c) => n + (c.words || 0), 0);
  const last = list[list.length - 1];
  const say = box.querySelector('.coda-say');
  const count = box.querySelector('.coda-count');
  const back = box.querySelector('.coda-back');
  return {
    ok: true,
    inLast: box.parentNode.dataset.file === last.file,
    countText: count ? count.textContent : '',
    updatedText: (box.querySelector('.coda-updated') || {}).textContent || '',
    expectCount: list.length + ' 章',
    expectWords: Number(words).toLocaleString('en-US'),
    hasUpdated: !!last.updated,
    back: back ? (back.getAttribute('href') || '') : '',
    sayHref: say ? (say.getAttribute('href') || '') : ''
  };
})()`);
check('末章出现收束卡，且只挂在最后一块上', coda.ok && coda.inLast, JSON.stringify(coda).slice(0, 200));
check('收束卡显示全书章数与字数',
  (coda.countText || '').indexOf(coda.expectCount) >= 0 && (coda.countText || '').indexOf(coda.expectWords) >= 0,
  coda.countText);
/* 漏填 updated 时给一条说得清失败的断言，而不是让下面那条含糊地挂掉 */
check('末章登记了 updated 字段', coda.hasUpdated, '在 js/chapters.js 给末章补 updated: YYYY-MM-DD');
check('收束卡显示最近更新日期',
  coda.updatedText.indexOf('最近更新') >= 0 && /今天|昨天|月/.test(coda.updatedText),
  coda.updatedText);
check('回目录按钮指向目录页', coda.back === 'index.html', coda.back);
/* 只落到 QQ 主界面：读者点完不会跳去任何网页，也不会暴露作者账号 */
check('「写给作者」唤起 QQ 主界面',
  coda.sayHref === 'mqq://',
  coda.sayHref || '(空 href：JS 没跑到，唤端会失效)');

/* 可点性必须按真实坐标点：el.click() 和 elementFromPoint 都绕不过覆盖层，
   章末三颗按钮曾被全屏的 .reader-tap-area 整个盖住，直接调用照样绿，手机上一按没反应。 */
await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(700);

const nudgeAt = await evaluate(`(() => {
  const el = document.querySelector('.chapter-coda .coda-nudge');
  if (!el) return { x: -1, y: -1, before: 0, missing: true };
  const r = el.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2),
           before: (JSON.parse(localStorage.getItem('reader-nudge') || '{"count":0}').count || 0) };
})()`);
await evaluate(`window.__ev = []; ['pointerdown','pointerup','touchstart','touchend','mousedown','mouseup','click'].forEach(function(t){ document.addEventListener(t, function(e){ window.__ev.push(t + '@' + (e.target.className || e.target.tagName)); }, true); }); 1`);
await clickAt(nudgeAt.x, nudgeAt.y);
await sleep(500);
console.log('EVENTS:', JSON.stringify(await evaluate(`window.__ev`)), 'AT', nudgeAt.x, nudgeAt.y);
const nudgeAfterReal = await evaluate(`(JSON.parse(localStorage.getItem('reader-nudge') || '{"count":0}').count || 0)`);
check('真实坐标点「催更」：按钮真的响应',
  !nudgeAt.missing && nudgeAfterReal === nudgeAt.before + 1,
  nudgeAt.missing ? '找不到 .coda-nudge（收束卡没渲染）' : nudgeAt.before + ' → ' + nudgeAfterReal);

/* 「写给作者」现在走唤端，不开新标签、不离开页面，所以只验证两件事：
   真实坐标能点中（覆盖层没吞掉它），以及点完确实发出了 QQ 唤端。 */
const sayAt = await evaluate(`(() => {
  const a = document.querySelector('.chapter-coda .coda-say');
  window.__sayFired = 0;
  if (!a) return { x: -1, y: -1, missing: true };
  a.addEventListener('click', function (e) { e.preventDefault(); window.__sayFired = 1; }, { once: true });
  const r = a.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), missing: false };
})()`);
await clickAt(sayAt.x, sayAt.y);
await sleep(350);
const sayFired = await evaluate(`window.__sayFired === 1`);
check('真实坐标点「写给作者」：链接被点中', sayFired);

/* 唤端靠一个隐藏 iframe 发出去，1.5 秒后自毁，所以趁它还在的时候取 src */
const sayRelay = await evaluate(`(() => {
  const f = Array.prototype.filter.call(document.querySelectorAll('iframe'), function (n) {
    return (n.getAttribute('src') || '').indexOf('mqq') === 0;
  })[0];
  return f ? f.getAttribute('src') : '';
})()`);
check('点「写给作者」发出 QQ 唤端且不离开页面', sayRelay === 'mqq://', sayRelay || '没找到 mqq:// 中转 iframe');

/* 覆盖层原先只盖 0–18% / 30–65% / 82–100% 三段，缝里能长按、别处一按就被吃掉；
   现在必须整体穿透，长按才可能落到正文上。翻页改由 document 的 click 判断。 */
const zoneHit = await evaluate(`(() => {
  const tap = document.getElementById('readerTapArea');
  const el = document.elementFromPoint(Math.round(innerWidth / 2), Math.round(innerHeight * 0.92));
  return {
    zones: tap ? tap.querySelectorAll('.reader-tap-zone').length : 0,
    pe: tap ? getComputedStyle(tap).pointerEvents : '',
    hit: el ? (String(el.tagName) + '.' + String(el.className || '')).trim() : 'null'
  };
})()`);
check('翻页覆盖层不再拦截触摸（长按能落到正文）',
  zoneHit.zones === 3 && zoneHit.pe === 'none' && !/reader-tap-zone/.test(zoneHit.hit),
  JSON.stringify(zoneHit));

/* 但点下半屏仍要翻页：修穿透不能把翻页弄丢 */
await evaluate(`window.scrollTo(0, 0); 1`);
await sleep(350);
const turnBefore = await evaluate(`Math.round(scrollY)`);
const vp = await evaluate(`({ w: innerWidth, h: innerHeight })`);
await clickAt(Math.round(vp.w / 2), Math.round(vp.h * 0.86));
await sleep(1000);
const turnAfter = await evaluate(`Math.round(scrollY)`);
check('点下半屏仍能翻页', turnAfter > turnBefore + 100, turnBefore + ' → ' + turnAfter);
await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(700);

/* 底部断层：coda 的留白如果用 margin，会塌出 .reading-wrapper，
   滚到底就露一条 body 的站点渐变（阅读区是纯色，两色一撞就是一道横带） */
const seam = await evaluate(`({
  wrapBottom: Math.round(document.querySelector('.reading-wrapper').getBoundingClientRect().bottom),
  vh: innerHeight,
  bodyImage: getComputedStyle(document.body).backgroundImage,
  bodyColor: getComputedStyle(document.body).backgroundColor,
  wrapColor: getComputedStyle(document.querySelector('.reading-wrapper')).backgroundColor
})`);
check('滚到底阅读容器铺到视口底部，不露缝',
  seam.wrapBottom >= seam.vh - 1,
  seam.wrapBottom + ' / ' + seam.vh);
check('阅读页 body 是纯色阅读底，不是站点渐变',
  seam.bodyImage === 'none' && seam.bodyColor === seam.wrapColor,
  seam.bodyImage + ' | ' + seam.bodyColor + ' vs ' + seam.wrapColor);

const nudge = await evaluate(`(() => {
  const btn = document.querySelector('.chapter-coda .coda-nudge');
  const before = JSON.parse(localStorage.getItem('reader-nudge') || '{"count":0}').count || 0;
  btn.click();
  const after = JSON.parse(localStorage.getItem('reader-nudge') || '{"count":0}').count || 0;
  return { before, after, text: btn.textContent, toast: (document.getElementById('readerToast') || {}).textContent || '' };
})()`);
check('催更点一次计数 +1 并落盘', nudge.after === nudge.before + 1, JSON.stringify(nudge));
check('催更后按钮显示累计次数', /共 \d+ 次|第 \d+ 次/.test(nudge.text), nudge.text);
check('催更后有反馈提示', /催更/.test(nudge.toast), nudge.toast);

/* 无限流：从倒数第二章往下接末章，收束卡得跟着出现，且只能有一张 */
await goto(BASE + '/novel/' + PREV_FILE);
await sleep(800);
await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(1800);
const flowCoda = await evaluate(`(() => {
  const blocks = [...document.querySelectorAll('.chapter-block')];
  const box = document.querySelector('.chapter-coda');
  return {
    blocks: blocks.map(b => b.dataset.file),
    codaIn: box ? (box.parentNode.dataset.file || '') : '',
    codas: document.querySelectorAll('.chapter-coda').length
  };
})()`);
check('接到末章后收束卡出现在末章块里、只一张',
  flowCoda.blocks.length === 2 && flowCoda.codaIn === LAST_FILE && flowCoda.codas === 1,
  JSON.stringify(flowCoda));

/* 「读完了」是普通跳转：点完真的到目录，并留下读完的标记 */
await goto(BASE + '/novel/' + LAST_FILE);
await sleep(900);
await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
await sleep(600);
const backAt = await evaluate(`(() => {
  const r = document.querySelector('.chapter-coda .coda-back').getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
await clickAt(backAt.x, backAt.y);   /* 真实坐标：这颗按钮同样压在翻页层下面 */
await sleep(1400);
const backNav = await evaluate(`({
  path: location.pathname,
  finished: !!localStorage.getItem('reader-finished')
})`);
check('点「读完了」回到目录并记下读完',
  backNav.path.indexOf('/novel/index.html') >= 0 && backNav.finished,
  JSON.stringify(backNav));

await goto(BASE + '/novel/chapter-01.html');
await evaluate(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); 1`);
await sleep(700);
const edge = await evaluate(`({
  path: location.pathname,
  toast: (document.getElementById('readerToast') || {}).textContent || ''
})`);
check('第一章按 ← 只给提示、不跳转',
  edge.path.indexOf('chapter-01') >= 0 && /第一章/.test(edge.toast),
  edge.path + ' / ' + edge.toast);

section('首页 · 继续阅读卡');
/* 场景照抄线上实测：最后一章读完（done），前一章停在 22%，再前一章停在 25%。
   卡片上的章名和百分比必须来自同一章 —— 曾经「已读完」的分支只换章、
   不换百分比，于是显示成「第七章·余响 / 已读 22%」，看着像第七章只读了 22%。
   章名与百分比都从 CHAPTERS 现取，别再把某一章写死：第八、九章上线后
   这里的「末章」曾经指向第七章，标签和实际被测对象已经不是一回事了。 */
async function homeCardWith(seed) {
  await goto(HOME, 1500);
  await evaluate(`(() => {
    localStorage.clear();
    ${seed}
    location.reload();
    return 1;
  })()`);
  await sleep(1600);
  return evaluate(`(() => {
    const el = id => document.getElementById(id);
    const btn = el('rcBtn');
    return {
      name: (el('rcChapter') || {}).textContent || '',
      meta: (el('rcMeta') || {}).textContent || '',
      fill: el('rcFill') ? el('rcFill').style.width : '',
      href: btn ? (btn.getAttribute('href') || '') : ''
    };
  })()`);
}

const rcDone = await homeCardWith(`
  localStorage.setItem('reader-done-' + '${storageKey(LAST_FILE)}', '1');
  localStorage.setItem('reader-pos-' + '${storageKey(LAST_FILE)}', '97');
  localStorage.setItem('reader-pos-' + '${storageKey(PREV_FILE)}', '22');
  localStorage.setItem('reader-pos-' + '${storageKey(THIRD_FILE)}', '25');
`);
check('读完的章显示 100%，不继承前几章残留的百分比',
  rcDone.name.indexOf(tailInfo.lastTitle) >= 0 && rcDone.meta.indexOf('100%') >= 0 && rcDone.fill === '100%',
  rcDone.name + ' / ' + rcDone.meta + ' / fill=' + rcDone.fill + ' / 期望章=' + tailInfo.lastTitle);
check('继续阅读按钮指向读完的那一章',
  rcDone.href === 'novel/' + LAST_FILE, rcDone.href + ' / 期望=' + LAST_FILE);

/* 反向：末章没读时不能凭空 100%，要老老实实停在前一章的 22% */
const rcMid = await homeCardWith(`
  localStorage.setItem('reader-pos-' + '${storageKey(PREV_FILE)}', '22');
  localStorage.setItem('reader-pos-' + '${storageKey(THIRD_FILE)}', '25');
`);
check('末章未读时显示真正读到的那一章与其百分比',
  rcMid.name.indexOf(tailInfo.prevTitle) >= 0 && rcMid.meta.indexOf('22%') >= 0 && rcMid.fill === '22%',
  rcMid.name + ' / ' + rcMid.meta + ' / fill=' + rcMid.fill + ' / 期望章=' + tailInfo.prevTitle);

/* 全新读者：一个字都没读，卡片要退回默认的第一章，且不显示任何百分比 */
const rcNew = await homeCardWith(``);
check('新读者显示第一章、不显示进度',
  rcNew.name.indexOf('第一章') >= 0 && rcNew.meta.indexOf('%') < 0,
  rcNew.name + ' / ' + rcNew.meta);

section('页面切换 · 过渡已停用（进阅读页零等待）');
/* 用户要求：「算了，我不要这个动画效果了，进入阅读页不要有明显的卡顿」。
   过渡层 2026-10 停用，2026-11-24 连 js/transition.js 与 .page-transition / .book-*
   样式段一起删除（归档在 docs/archive/2026-11-24-page-transition/）。这几条仍然是
   **反向断言**：谁把 PageTransition.init() 加回来、或把静态遮罩 DOM 加回来，
   这几条会立刻变红 —— 结论（零等待、无遮罩）没变，变的只是「模块还在不在」。

   改前实测（headless Chrome + CDP，390×844，点首页 .date-item 进 chapter-01）：
     点下去 → 真正开始导航  481ms（transition.js 的 exitDelay 430ms）
     章节页遮罩盖住正文到   708ms（enterHold 170 + 淡出 190）
     章节页自身 FCP 112ms、长任务 0 个 —— 慢的全是这两段等待，不是阅读页。
   改后：等待 0ms、遮罩元素根本不存在。 */

/* ① 首页不再创建遮罩。判据用「元素」而不是「类名」：摘掉 init 后 #pageTransition
   连创建都不该创建，历史上它是 init() 里 createElement 出来的。 */
await goto(HOME, 1500);
const noOvHome = await evaluate(`(() => ({
  byId: !!document.getElementById('pageTransition'),
  byClass: document.querySelectorAll('.page-transition').length,
  apiLoaded: typeof (window.PageTransition || {}).init === 'function'
}))()`);
check('首页不再创建过渡遮罩（无 #pageTransition / .page-transition，且模块未加载）',
  !noOvHome.byId && noOvHome.byClass === 0 && !noOvHome.apiLoaded,
  JSON.stringify(noOvHome) + ' / PageTransition 已加载=' + noOvHome.apiLoaded);

/* ② 点章节链接：不播过渡 + 立即开始导航。
   等待时长由「click 时刻 → pagehide 时刻」测出来（pagehide 就是浏览器开始卸载
   当前文档、真正发出导航的时刻），跨一次导航用 sessionStorage 传递。
   改前这个值是 481ms；改后必须是零等待，阈值取 50ms 给它余量。 */
await evaluate(`(() => {
  try { sessionStorage.removeItem('__e2eClickToNav'); } catch (e) {}
  window.__e2eClickAt = 0;
  window.addEventListener('click', function () { window.__e2eClickAt = performance.now(); }, true);
  window.addEventListener('pagehide', function () {
    if (!window.__e2eClickAt) return;
    try {
      sessionStorage.setItem('__e2eClickToNav', String(Math.round(performance.now() - window.__e2eClickAt)));
    } catch (e) {}
  });
  return 1;
})()`);
const clickHref = await evaluate(`(() => {
  const a = document.querySelector('.date-item');
  if (!a) return 'no link';
  a.click();
  return a.getAttribute('href');
})()`);

/* 120ms 内读遮罩状态：要么元素不存在，要么存在但没被激活（不含 active/flip-out）。
   导航太快导致执行上下文被销毁也算通过 —— 那恰恰说明「立刻就走了」。 */
await sleep(120);
let earlyCls = null;
try {
  earlyCls = await evaluate(`(() => {
    const ov = document.getElementById('pageTransition');
    return ov ? ov.className : '';
  })()`);
} catch (err) {
  earlyCls = '(context destroyed：点击后 120ms 内已开始导航)';
}
check('点章节链接不播过渡（120ms 内遮罩不存在或未激活）',
  clickHref === 'novel/chapter-01.html' &&
  (earlyCls.indexOf('flip-out') < 0 && earlyCls.indexOf('active') < 0),
  clickHref + ' / ov.className=' + JSON.stringify(earlyCls));

/* ③ 落到章节页：读回上一页记的等待时长，并确认章节页没有入场遮罩、正文在位。 */
await sleep(2400);
const enterState = await evaluate(`(() => {
  let nav = null;
  try {
    const v = sessionStorage.getItem('__e2eClickToNav');
    if (v !== null) nav = Number(v);
  } catch (e) {}
  const ov = document.getElementById('pageTransition');
  return {
    url: location.pathname,
    clickToNav: nav,
    hasOv: !!ov,
    ovClass: ov ? ov.className : '',
    ovCount: document.querySelectorAll('.page-transition').length,
    paras: document.querySelectorAll('.chapter-content p').length,
    title: document.title
  };
})()`);
check('点章节链接立即开始导航（<50ms，改前 481ms）',
  typeof enterState.clickToNav === 'number' && enterState.clickToNav < 50,
  'clickToNav=' + enterState.clickToNav + 'ms / url=' + enterState.url);
check('章节页没有入场遮罩（无 #pageTransition / .page-transition）',
  enterState.hasOv === false && enterState.ovCount === 0,
  'hasOv=' + enterState.hasOv + ' / count=' + enterState.ovCount + ' / cls=' + JSON.stringify(enterState.ovClass));
check('章节页正文已渲染（不靠遮罩掩盖白屏）',
  enterState.url.indexOf('chapter-01') >= 0 && enterState.paras > 0 && !!enterState.title,
  'paras=' + enterState.paras + ' / title=' + enterState.title);

/* ④ 历史遗留标记：老版本会在 sessionStorage 留 page-transitioning。
   现在没有消费方，必须彻底无副作用（不能因此冒出遮罩、也不能卡在那儿等）。
   这轮只验证、不写迁移代码 —— 标记会随 sessionStorage 自然过期。 */
await evaluate(`(() => {
  try {
    sessionStorage.setItem('page-transitioning',
      JSON.stringify({ t: Date.now(), to: '/novel/chapter-01.html' }));
  } catch (e) {}
  return 1;
})()`);
await goto(CHAPTER, 2000);
const staleState = await evaluate(`(() => ({
  hasOv: !!document.getElementById('pageTransition'),
  ovCount: document.querySelectorAll('.page-transition').length,
  bodyCls: document.body.className
}))()`);
check('遗留的 page-transitioning 标记不产生任何遮罩',
  !staleState.hasOv && staleState.ovCount === 0,
  JSON.stringify(staleState));
await evaluate(`(() => { try { sessionStorage.removeItem('page-transitioning'); } catch (e) {} return 1; })()`);

/* 上面那次点击会真的跳页，重新开一页把状态洗掉，别污染后续断言 */
await goto(HOME, 1500);

section('全站底部无缝隙');
/* 底部「断层」两种成因都出现过，都是「留白落在没有背景的层上」：
   ① body 的 padding-bottom 给 tab 栏预留空间 —— 那段只有 --site-bg 深色渐变，
      正文的暖白纱盖不到；② 收束卡用 margin 留白，塌出 .reading-wrapper。
   判据统一成一句：滚到底时，带背景的主容器必须铺到视口底。 */
for (const p of ['/', '/novel/', '/novel/characters.html', '/novel/character-linshu.html', '/quotes.html']) {
  await goto(BASE + p);
  await sleep(400);
  await evaluate(`window.scrollTo(0, document.documentElement.scrollHeight); 1`);
  await sleep(250);
  const frame = await evaluate(`(() => {
    const pf = document.querySelector('.phone-frame');
    if (!pf) return { gap: null };
    return { gap: Math.round(innerHeight - pf.getBoundingClientRect().bottom) };
  })()`);
  check('底部铺满视口 ' + p, frame.gap !== null && Math.abs(frame.gap) <= 1, 'gap=' + frame.gap);
}

/* tab 栏要给底部留位，但这段留白必须在有背景的 .phone-frame 里侧 */
await goto(BASE + '/');
await sleep(400);
const tabSpace = await evaluate(`({
  bodyPad: getComputedStyle(document.body).paddingBottom,
  framePad: getComputedStyle(document.querySelector('.phone-frame')).paddingBottom
})`);
check('给 tab 栏预留的空间在有背景的容器里',
  parseFloat(tabSpace.bodyPad) === 0 && parseFloat(tabSpace.framePad) >= 60,
  JSON.stringify(tabSpace));

/* ================= 缓存 / 发版新鲜度（Bug A / Bug B） =================
   两个 Bug 都是「读者看到的永远是旧版」：
   A) 强制刷新后按系统返回键，回到「强制刷新前」的旧首页 —— 根因是导航请求
      读了 HTTP 缓存（Pages 对 HTML 的 max-age=600），加上 ?r= 抹掉后历史条目
      又指回裸 `/` 那条旧缓存。
   B) 长期不关 App，页面实例一直活着，从来没有人问过「服务器是不是发新版了」。
   测法：给所有 HTML 响应注入 <meta name="e2e-gen">（见服务器部分），测试进程
   直接改 htmlGen 模拟发版，看导航/返回/提示能不能察觉。版本提示本身以 ?v= 为
   发版代数（生产机制），测试里用 fetch 桩回一份 ?v=999 的「新版 HTML」。 */
section('缓存新鲜度 · 导航请求绕过 HTTP 缓存');

/** 等 SW 真正接管当前页（claim 之后 controller 才非空） */
async function ensureControlled() {
  return evaluate(`(() => {
    if (!('serviceWorker' in navigator)) return Promise.resolve('no-sw');
    return navigator.serviceWorker.register('/sw.js')
      .then(() => navigator.serviceWorker.ready)
      .then(() => {
        if (navigator.serviceWorker.controller) return 'controlled';
        return new Promise((resolve) => {
          var done = false;
          navigator.serviceWorker.addEventListener('controllerchange', function () {
            if (!done) { done = true; resolve('controlled'); }
          }, { once: true });
          setTimeout(function () {
            if (!done) { done = true; resolve(navigator.serviceWorker.controller ? 'controlled' : 'timeout'); }
          }, 4000);
        });
      })
      .catch((e) => 'err:' + (e && e.message));
  })()`);
}

const readGen = () => evaluate(`(document.querySelector('meta[name="e2e-gen"]') || {}).content || ''`);

await goto(HOME);
const ctrlState = await ensureControlled();
check('Service Worker 已接管页面（新鲜度测试的前提）', ctrlState === 'controlled', ctrlState);

const genSeeded = await readGen();
htmlGen += 1;
await goto(CHAPTER);
await evaluate(`history.back(); 1`);
await sleep(2200);
const genAfterBack = await readGen();
/* 老代码下 fetch(request) 会命中 max-age=600 的旧 HTML 并把它当「网络响应」，
   这条断言会拿到旧代数而失败 —— 正是 Bug A 的现场。 */
check('返回首页拿到的是新发版的 HTML（不被 HTTP 缓存顶回来）',
  genAfterBack === String(htmlGen),
  'back=' + genAfterBack + ' expect=' + htmlGen + ' seeded=' + genSeeded);

/* 版本检查（Bug B）用的就是这种「带 cache:no-store 的页面 fetch」。
   SW 若用 cacheFirst 拦它，会拿 SW 缓存里的旧 HTML 糊弄过去，检查就永远
   发现不了新版 —— 这条断言盯住「声明了 no-store 的 fetch 必须直通网络」。 */
htmlGen += 1;
const bypassGen = htmlGen;
const bypass = await evaluate(`fetch('/', { cache: 'no-store' })
  .then(r => r.text())
  .then(t => t.indexOf('e2e-gen" content="${bypassGen}"') >= 0)`);
check('带 cache:no-store 的 fetch 不被 SW 缓存糊弄（版本检查的前提）',
  bypass === true, 'bypass=' + bypass + ' expectGen=' + bypassGen);

section('缓存新鲜度 · 强制刷新后按返回（Bug A 主场景）');
await goto(HOME, 2000);
htmlGen += 1;
const targetGen = htmlGen;
await evaluate(`document.getElementById('forceRefreshBtn').click(); 1`);
let forced = { path: '', search: '?', gen: '' };
for (let i = 0; i < 40; i++) {
  await sleep(250);
  forced = await evaluate(`({ path: location.pathname, search: location.search, gen: (document.querySelector('meta[name="e2e-gen"]') || {}).content || '' })`);
  if (forced.path === '/' && forced.search === '' && forced.gen === String(targetGen)) break;
}
check('强制刷新后页面是新版、地址栏已抹掉 ?r=',
  forced.path === '/' && forced.search === '' && forced.gen === String(targetGen),
  JSON.stringify(forced));

/* 先把 SW 清掉再验 HTTP 缓存：强制刷新本来就 unregister 了 SW，随后 theme.js
   会重新注册，安装期里按返回的导航是「未受控」的 —— 那段窗口期只能靠
   「裸路径的 HTTP 缓存条目已被治新」兜住，这里单独把它验出来。 */
await evaluate(`navigator.serviceWorker.getRegistrations().then(rs => Promise.all(rs.map(r => r.unregister()))).then(() => 1)`);
await sleep(300);
const healed = await evaluate(`fetch(location.pathname, { cache: 'force-cache' })
  .then(r => r.text())
  .then(t => t.indexOf('e2e-gen" content="${targetGen}"') >= 0)`);
check('强制刷新把裸路径的 HTTP 缓存条目也刷成了新版',
  healed === true, 'healed=' + healed + ' expectGen=' + targetGen);

await goto(CHAPTER, 1500);
await evaluate(`history.back(); 1`);
await sleep(2200);
const backGen = await readGen();
check('强制刷新后按系统返回键：首页仍是新版',
  backGen === String(targetGen), 'back=' + backGen + ' expect=' + targetGen);

/* 版本检查的 fetch 桩：把「拉当前页 HTML」换成一份 ?v=999 的假新版，
   这样测的是生产里的 ?v= 比对逻辑本身，不靠改仓库文件。 */
const STUB_FETCH = `(() => {
  var orig = window.fetch;
  window.fetch = function (url, opts) {
    var u = String(url);
    if (opts && opts.cache === 'no-store' && u.indexOf('.json') < 0 && u.indexOf('announce') < 0) {
      return Promise.resolve(new Response(
        '<!DOCTYPE html><html><head><script src="js/x.js?v=999"></' + 'script></head><body></body></html>',
        { status: 200, headers: { 'Content-Type': 'text/html' } }));
    }
    return orig.apply(this, arguments);
  };
  return 1;
})()`;

section('版本新鲜度 · 回到前台提示新版本（Bug B）');
await goto(HOME, 1500);
htmlGen += 1;
const hintGen = htmlGen;
await evaluate(STUB_FETCH);
await evaluate(`window.__lyNoReload = 1; document.dispatchEvent(new Event('visibilitychange')); 1`);
await sleep(800);
const hint = await evaluate(`({
  bar: !!document.getElementById('lyUpdateNotice'),
  text: (document.querySelector('#lyUpdateNotice .notice-text') || {}).textContent || '',
  noReload: window.__lyNoReload === 1
})`);
check('回到前台发现新版：出轻提示、不自动重载（不打断阅读）',
  hint.bar && hint.text.indexOf('新版本') >= 0 && hint.noReload, JSON.stringify(hint));

await evaluate(`document.querySelector('#lyUpdateNotice').click(); 1`);
await sleep(2200);
const afterClick = await evaluate(`({
  marker: window.__lyNoReload === 1,
  gen: (document.querySelector('meta[name="e2e-gen"]') || {}).content || ''
})`);
check('点提示后整页刷新拿到新版',
  !afterClick.marker && afterClick.gen === String(hintGen), JSON.stringify(afterClick));

await goto(HOME, 1500);
await evaluate(`document.dispatchEvent(new Event('visibilitychange')); 1`);
await sleep(900);
const quiet = await evaluate(`!!document.getElementById('lyUpdateNotice')`);
check('没有新版时回到前台不打扰', quiet === false, 'bar=' + quiet);

await goto(HOME, 1500);
await evaluate(STUB_FETCH);
await evaluate(`window.__lyKeep = 1; document.dispatchEvent(new Event('visibilitychange')); 1`);
await sleep(800);
await evaluate(`document.querySelector('#lyUpdateNotice .notice-close').click(); 1`);
await sleep(200);
const dismissed = await evaluate(`({ bar: !!document.getElementById('lyUpdateNotice'), keep: window.__lyKeep === 1 })`);
check('点 ✕ 关掉提示且不刷新', dismissed.bar === false && dismissed.keep, JSON.stringify(dismissed));

section('版本新鲜度 · bfcache 恢复直接换新');
await goto(HOME, 1500);
htmlGen += 1;
const persistGen = htmlGen;
await evaluate(STUB_FETCH);
await evaluate(`(() => {
  window.__lyPersist = 1;
  var e = new Event('pageshow');
  Object.defineProperty(e, 'persisted', { value: true });
  window.dispatchEvent(e);
  return 1;
})()`);
await sleep(2200);
const persisted = await evaluate(`({
  marker: window.__lyPersist === 1,
  gen: (document.querySelector('meta[name="e2e-gen"]') || {}).content || ''
})`);
check('从 bfcache 恢复发现新版：自动换新（返回即新版）',
  !persisted.marker && persisted.gen === String(persistGen), JSON.stringify(persisted));

section('页面切换 · 点一下就有反馈（空窗期不空）');
/* 过渡动画停用后，点章节到新页首绘之间有 0.3~0.9s 完全静止（4G 实测 TTFB 524ms /
   首绘 884ms），读者会当成「点空了」。js/nav-feedback.js 在「短按且几乎没位移」
   松手时点亮顶部 2px 细线；下面三条把它钉住，别哪天被当成「又加动画」删掉。
   反面案例（2026-10-27 线上）：早先实现是 pointerdown 就亮，结果在列表页
   按着卡片往上划（只想滚动）也会亮，滑动产生的 pointercancel 还收不掉 ——
   「划一下顶部就跳一下」。所以第三条断言专门守「滑动不许误亮」。 */
await goto(HOME, 1500);
const navBar = await evaluate(`(() => {
  const a = document.querySelector('.date-item');
  const r = a.getBoundingClientRect();
  const at = { clientX: Math.round(r.left + 6), clientY: Math.round(r.top + 6) };
  const on = () => { const el = document.getElementById('navOpeningBar'); return !!(el && el.classList.contains('is-on')); };
  /* ① 划一下：按下 → 位移 40px → cancel */
  a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 11, isPrimary: true, ...at }));
  const onAfterDown = on();
  a.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 11, isPrimary: true, clientX: at.clientX, clientY: at.clientY + 40 }));
  const onAfterMove = on();
  a.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: 11, isPrimary: true, ...at }));
  const onAfterCancel = on();
  /* ② 真点一下：按下 → 原地松手 */
  a.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 12, isPrimary: true, ...at }));
  const onTapDown = on();
  a.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 12, isPrimary: true, ...at }));
  const el = document.getElementById('navOpeningBar');
  const cs = el && getComputedStyle(el);
  const hit = document.elementFromPoint(8, 1);
  return {
    exists: !!el, onAfterDown, onAfterMove, onAfterCancel, onTapDown,
    on: !!(el && el.classList.contains('is-on')),
    h: cs && cs.height, pe: cs && cs.pointerEvents, hitIsBar: hit === el
  };
})()`);
check('点一下章节链接就亮起顶部细线（不等导航）',
  navBar.exists === true && navBar.on === true && navBar.h === '2px', JSON.stringify(navBar));
check('滑动（按下→位移→cancel）不会误亮细线',
  navBar.onAfterDown === false && navBar.onAfterMove === false && navBar.onAfterCancel === false,
  JSON.stringify(navBar));
check('细线不拦点击（pointer-events: none）',
  navBar.pe === 'none' && navBar.hitIsBar === false, JSON.stringify(navBar));

section('同学录 · 换人看立绘不串图');
/* 2026-10-28 反馈：先点一个人、再点第二个人，会先闪出第一个人的立绘再换成第二个。
   根因是直接改 img.src，<img> 在新图解码前仍显示上一张位图。现在先摆「同一个人的
   缩略图」，母版解码完再换。下面三条把这个行为钉住。 */
await goto(BASE + '/novel/characters.html', 1800);
const lbFirst = await evaluate(`(() => {
  document.querySelectorAll('[data-lightbox-src]')[0].click();
  const img = document.querySelector('.lightbox-image');
  return {
    name: (document.querySelector('.lightbox-name') || {}).textContent || '',
    src: img.getAttribute('src') || '',
    open: !!document.querySelector('.lightbox-overlay.visible')
  };
})()`);
check('点第一个人：灯箱打开且显示的是这个人',
  lbFirst.open === true && lbFirst.name === '林纾' && lbFirst.src.indexOf('linshu') >= 0,
  JSON.stringify(lbFirst));

await evaluate(`document.querySelector('.lightbox-close').click(); 1`);
await sleep(300);
/* 关键一步：点第二个人，**同步**读 src —— 此刻绝不能还挂着第一个人的图 */
const lbSecond = await evaluate(`(() => {
  document.querySelectorAll('[data-lightbox-src]')[1].click();
  const img = document.querySelector('.lightbox-image');
  return {
    name: (document.querySelector('.lightbox-name') || {}).textContent || '',
    src: img.getAttribute('src') || ''
  };
})()`);
check('接着点第二个人：第一帧就不是上一个人的图',
  lbSecond.name === '叶南衡' && lbSecond.src.indexOf('nanheng') >= 0 && lbSecond.src.indexOf('linshu') < 0,
  JSON.stringify(lbSecond));

await sleep(900);
const lbMaster = await evaluate(`(() => {
  const img = document.querySelector('.lightbox-image');
  return { src: img.getAttribute('src') || '', w: img.naturalWidth };
})()`);
check('母版解码后换上 1024 母版',
  lbMaster.src.indexOf('portrait-nanheng-1024.webp') >= 0 && lbMaster.w === 1024,
  JSON.stringify(lbMaster));
await evaluate(`document.querySelector('.lightbox-close').click(); 1`);

section('同学录 · 分类入口（顶栏 tab + 分组标题）');
/* 作者 2026-10-28 的第二次反馈：标题只在各组开头，人在组内就没法换组。
   解决方式是把入口放进页面原有的 sticky 顶栏（不加白条、不加数字）；
   分组标题本身也保留可点（把自己那一组顶到顶栏下面）。 */
const tabsInfo = await evaluate(`(() => {
  const tabs = [...document.querySelectorAll('.char-tab')];
  const last = tabs[tabs.length - 1];
  return {
    count: tabs.length,
    texts: tabs.map(t => t.textContent.trim()),
    hrefs: tabs.map(t => t.getAttribute('href')),
    overflow: last ? Math.round(last.getBoundingClientRect().right) > window.innerWidth : true,
    inHeader: !!document.querySelector('.detail-header .char-tabs'),
    extraBar: !!document.querySelector('.char-group-nav') || !!document.querySelector('.char-group-count')
  };
})()`);
check('顶栏右侧有三个分类入口，且没有多余按钮条与数字',
  tabsInfo.count === 3 && tabsInfo.texts.join('/') === '新叶/青枝/乔木' &&
  tabsInfo.hrefs.join(',') === '#group-xinlei,#group-qingzhi,#group-qiaomu' &&
  tabsInfo.inHeader === true && tabsInfo.overflow === false &&
  tabsInfo.extraBar === false,
  JSON.stringify(tabsInfo));

/* 标题左靠齐：作者 2026-10-28 要求「同学录」贴着左边，右侧整块留给分类入口。
   注意 .detail-header-title 是 flex:1，只改了 text-align，所以量的是文字盒子左边缘。
   2026-11-25 UI 改版：同学录是一级页面，返回箭头去掉了（回首页走底部标签栏），
   原先量的「离返回键右边缘多远」改成「离页头左内边缘多远」，上限仍是 12px。 */
const headAlign = await evaluate(`(() => {
  const title = document.querySelector('.detail-header-title');
  const header = document.querySelector('.detail-header');
  const edge = header.getBoundingClientRect().left + parseFloat(getComputedStyle(header).paddingLeft);
  const tabs = document.querySelector('.char-tabs').getBoundingClientRect();
  const box = title.getBoundingClientRect();
  return {
    textAlign: getComputedStyle(title).textAlign,
    hasBack: !!document.querySelector('.detail-back'),
    leftGap: Math.round(box.left - edge),
    beforeTabs: box.right <= tabs.left + 1
  };
})()`);
check('「同学录」标题左靠齐（页头不再放返回箭头），右侧不被分类入口挤到',
  headAlign.textAlign === 'left' && headAlign.hasBack === false && headAlign.leftGap >= 0 && headAlign.leftGap <= 12 && headAlign.beforeTabs === true,
  JSON.stringify(headAlign));

/* 关键场景：人已经在新叶中间，直接点顶栏的「乔木」 */
await evaluate(`(() => {
  const l = document.getElementById('group-qingzhi');
  window.scrollTo(0, l.getBoundingClientRect().top + window.scrollY - 600);
  return 1;
})()`);
await sleep(400);
await evaluate(`document.querySelectorAll('.char-tab')[2].click(); 1`);
await sleep(900);
const jumped = await evaluate(`(() => {
  const label = document.getElementById('group-qiaomu');
  const header = document.querySelector('.detail-header');
  const tabs = [...document.querySelectorAll('.char-tab')];
  return {
    labelTop: Math.round(label.getBoundingClientRect().top),
    headerBottom: Math.round(header.getBoundingClientRect().bottom),
    scrolled: Math.round(window.scrollY),
    active: tabs.findIndex(t => t.classList.contains('is-active'))
  };
})()`);
check('在新叶中间点顶栏「乔木」：直接跳到乔木组',
  jumped.scrolled > 500 && jumped.active === 2 &&
  jumped.labelTop > jumped.headerBottom - 1 && jumped.labelTop - jumped.headerBottom < 40,
  JSON.stringify(jumped));
check('落位后分组标题完整可见，没被顶栏压住',
  jumped.labelTop >= jumped.headerBottom, JSON.stringify(jumped));

/* 反方向：再点「新叶」也要能回去 */
await evaluate(`document.querySelectorAll('.char-tab')[0].click(); 1`);
await sleep(900);
const back = await evaluate(`(() => {
  const tabs = [...document.querySelectorAll('.char-tab')];
  return { active: tabs.findIndex(t => t.classList.contains('is-active')), scrolled: Math.round(window.scrollY) };
})()`);
check('再点「新叶」能回到第一组',
  back.active === 0 && back.scrolled < 400, JSON.stringify(back));
await evaluate(`window.scrollTo(0, 0); 1`);
await sleep(300);

section('阅读页 · 全书搜索');
/* 这一节盯的是「搜得到 + 落得准」。最要紧的是第 11–13 条：索引里的第 i 段必须
   与页面里的第 i 个 <p> 是同一个节点，否则落点会整体错一段，而且**没有任何报错**。
   页面里有两套编号（engine 的 0 基全量 / decorateParagraphs 的 1 基非空），
   今天数值上恰好只差 1，看着像同一套 —— 所以这三条要现算，不许写死。 */
await goto(BASE + '/novel/chapter-01.html');

const searchEntry = await evaluate(`(() => {
  const row = document.querySelector('.reader-menu-row');
  const items = row ? [...row.children] : [];
  const btn = document.querySelector('button[onclick*="openSearch"]');
  const labels = items.map(el => (el.textContent || '').trim().split('\\n')[0].trim());
  return {
    exists: !!btn,
    idxSearch: items.indexOf(btn),
    idxQuote: labels.indexOf('摘句'),
    labels
  };
})()`);
check('工具栏有「搜索」入口，且紧跟在「摘句」之后',
  searchEntry.exists && searchEntry.idxSearch === searchEntry.idxQuote + 1,
  JSON.stringify(searchEntry));

/* 宽度只在两档量，且**只断言阈值 48**：具体读数是 padding / 字号 / DPR 的函数，
   写进断言就变成第三处会过期的数字（PRD 里那个「约 56px」是 PM 自己拍的、已删）。
   320px 档能过 48，本身就是「那条 @media (max-width:340px) 还在」的证据 ——
   补丁前实测 47.0px，会红。 */
async function measureMenuRow(width, height) {
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await sleep(240);
  const res = await evaluate(`(() => {
    const row = document.querySelector('.reader-menu-row');
    const items = row ? [...row.children] : [];
    const widths = items.map(el => el.getBoundingClientRect().width);
    return {
      vw: window.innerWidth,
      count: items.length,
      minW: widths.length ? Math.min(...widths) : 0,
      autoInRow: !!(row && row.querySelector('button[onclick*="toggleAutoScroll"]'))
    };
  })()`);
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(200);
  return res;
}
const row390 = await measureMenuRow(390, 844);
const row320 = await measureMenuRow(320, 844);
check('工具栏仍是 6 项，390px 与 320px 每项触控宽度都 ≥48px',
  row390.count === 6 && row320.count === 6 &&
  row390.minW >= 48 && row320.minW >= 48 &&
  row390.vw === 390 && row320.vw === 320,
  JSON.stringify({ row390, row320 }));
const autoScrolledAway = await evaluate(`(() => {
  const ov = document.getElementById('settingsOverlay');
  const inSettings = ov ? !!ov.querySelector('[onclick*="toggleAutoScroll"], [data-aid="autoscroll"]') : false;
  const inRow = !!document.querySelector('.reader-menu-row button[onclick*="toggleAutoScroll"]');
  return { inRow, inSettings };
})()`);
check('「自动滚屏」仍在工具栏，没有被迁进设置面板（工具栏维持 6 项是加搜索、不是搬家）',
  autoScrolledAway.inRow === true && autoScrolledAway.inSettings === false,
  JSON.stringify(autoScrolledAway));

/* 工具栏的「先实后虚」：滑动期间必须是不透明纸色 + 没有毛玻璃。
   移动中的 backdrop-filter 每帧都要重新取背后的图层做模糊，是低端机掉帧的主因；
   到位（300ms）之后才切成半透明 + 毛玻璃。这条同时守着两件事：
     ① 滑动期间不挂毛玻璃（性能）；
     ② 滑动期间底色必须不透明 —— 只关模糊不补底色，正文会清晰透出来（视觉）。 */
const barsPaint = await evaluate(`(async () => {
  const bot = document.getElementById('readerBottombar');
  const tap = () => {
    const p = document.querySelector('.chapter-content p[data-quote-index]');
    p.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true,
      clientX: Math.round(innerWidth / 2), clientY: Math.round(innerHeight / 2), view: window }));
  };
  getSelection().removeAllRanges();
  if (bot.classList.contains('visible')) { tap(); await new Promise(r => setTimeout(r, 520)); }
  tap();
  await new Promise(r => setTimeout(r, 120));
  const reading = () => {
    const cs = getComputedStyle(bot);
    return {
      settled: document.body.classList.contains('bars-settled'),
      filter: cs.backdropFilter || cs.webkitBackdropFilter || 'none',
      bg: cs.backgroundColor
    };
  };
  const during = reading();
  await new Promise(r => setTimeout(r, 320));
  const after = reading();
  return { during, after, visible: bot.classList.contains('visible') };
})()`);
check('工具栏滑动期间不挂毛玻璃且底色不透明，到位后才切成半透明 + 毛玻璃',
  barsPaint.visible === true &&
  barsPaint.during.settled === false && barsPaint.during.filter === 'none' &&
  barsPaint.during.bg.indexOf('/') < 0 &&
  barsPaint.after.settled === true && /^blur\(/.test(barsPaint.after.filter) &&
  barsPaint.after.bg.indexOf('/') > 0,
  JSON.stringify(barsPaint));

const searchFlag = await evaluate(`(() => {
  const btn = document.querySelector('button[onclick*="openSearch"]');
  const builtBefore = !!document.getElementById('searchOverlay');
  LY.flags.apply({ search: false });
  const off = btn ? getComputedStyle(btn).display : 'missing';
  openSearch();
  const ov = document.getElementById('searchOverlay');
  const openedWhileOff = !!(ov && ov.classList.contains('visible'));
  const stillNotBuilt = !!document.getElementById('searchOverlay');
  const toast = (document.getElementById('readerToast') || {}).textContent || '';
  LY.flags.apply({ search: true });
  const on = btn ? getComputedStyle(btn).display : 'missing';
  return { builtBefore, off, openedWhileOff, stillNotBuilt, toast, on };
})()`);
check('远程开关能藏掉搜索入口，关掉时 openSearch 只给一句提示、不建面板',
  searchFlag.off === 'none' && searchFlag.openedWhileOff === false &&
  searchFlag.stillNotBuilt === false && /搜索暂时关闭/.test(searchFlag.toast) &&
  searchFlag.on !== 'none',
  JSON.stringify(searchFlag));

/* 早退陷阱的现场：设置面板还没建过时，applyFeatureVisibility 里那行
   `if (!ov) return;` 会提前退出 —— 搜索按钮的显隐必须写在它之前。
   这里把面板摘掉再切开关，写错位置就必然红。 */
const searchTrap = await evaluate(`(() => {
  const ov = document.getElementById('settingsOverlay');
  if (ov) ov.remove();
  const gone = !document.getElementById('settingsOverlay');
  LY.flags.apply({ search: false });
  const btn = document.querySelector('button[onclick*="openSearch"]');
  const hidden = btn ? getComputedStyle(btn).display : 'missing';
  LY.flags.apply({ search: true });
  const back = btn ? getComputedStyle(btn).display : 'missing';
  openSettings();
  const rebuilt = !!document.getElementById('settingsOverlay');
  closeSettings();
  return { gone, hidden, back, rebuilt };
})()`);
check('设置面板不存在时远程开关对搜索按钮依然生效（早退陷阱）',
  searchTrap.gone === true && searchTrap.hidden === 'none' &&
  searchTrap.back !== 'none' && searchTrap.rebuilt === true,
  JSON.stringify(searchTrap));

const searchOpen = await evaluate(`(() => {
  openSearch();
  const ov = document.getElementById('searchOverlay');
  return {
    visible: !!ov && ov.classList.contains('visible'),
    focused: (document.activeElement || {}).id || '',
    lock: document.body.style.overflow,
    pending: !!document.querySelector('.search-pending'),
    items: document.querySelectorAll('#searchList .search-item').length,
    listChildren: document.getElementById('searchList').children.length
  };
})()`);
check('openSearch 后遮罩可见、输入框已聚焦、正文滚动被锁',
  searchOpen.visible === true && searchOpen.focused === 'searchInput' && searchOpen.lock === 'hidden',
  JSON.stringify(searchOpen));
/* 钉状态不钉文案：等待态只断言「有等待态节点、结果区不是一行空白结果」。 */
check('索引未就绪时先出现等待态节点，而不是空列表',
  searchOpen.pending === true && searchOpen.items === 0, JSON.stringify(searchOpen));

/* 等索引就绪（每章一次 fetch，本机约 10–40ms；给足 4 秒兜底） */
const searchReady = await evaluate(`new Promise((res) => {
  if (LY.ui.searchIndex()) return res(1);
  const t = setInterval(() => {
    if (LY.ui.searchIndex()) { clearInterval(t); res(1); }
  }, 40);
  setTimeout(() => { clearInterval(t); res(0); }, 4000);
})`);
check('章节页抽索引完成（全部章节）', searchReady === 1, 'ready=' + searchReady);

const searchEmpty = await evaluate(`({
  summary: (document.getElementById('searchSummary') || {}).textContent || '',
  listChildren: document.getElementById('searchList').children.length,
  items: document.querySelectorAll('#searchList .search-item').length,
  chapters: (window.CHAPTERS || []).length
})`);
check('空输入态只有范围说明（含章数），没有任何历史/推荐项',
  searchEmpty.summary.indexOf('搜索 ' + searchEmpty.chapters + ' 章正文') >= 0 &&
  searchEmpty.listChildren === 0 && searchEmpty.items === 0,
  JSON.stringify(searchEmpty));

/* 在页面里装一个输入助手：模拟真实输入（改 value + 派发 input）。
   整页导航之后 window 上的一切都没了，所以每次 goto 之后要重装一次。 */
async function installSearchType() {
  await evaluate(`window.__searchType = function (v) {
    const el = document.getElementById('searchInput');
    el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }; 1`);
}
await installSearchType();

await evaluate(`window.__searchType('梧桐'); 1`);
await sleep(300);
const searchHit = await evaluate(`(() => {
  const first = document.querySelector('#searchList .search-item');
  const marks = document.querySelectorAll('#searchList .search-item mark.search-hit');
  const text = document.getElementById('searchList').textContent || '';
  return {
    items: document.querySelectorAll('#searchList .search-item').length,
    summary: (document.getElementById('searchSummary') || {}).textContent || '',
    firstMeta: first ? (first.querySelector('.search-item-meta') || {}).textContent || '' : '',
    firstText: first ? (first.querySelector('.search-item-text') || {}).textContent || '' : '',
    marks: marks.length,
    ellipsis: text.indexOf('…') >= 0,
    order: [...document.querySelectorAll('#searchList .search-item-meta')].map(n => n.textContent.trim()).slice(0, 3)
  };
})()`);
check('中文命中「梧桐」：有结果，第一条同时含章名与「第 N 处」，命中词被标出',
  searchHit.items > 0 && searchHit.firstMeta.indexOf('第一章') === 0 &&
  /第\s*\d+\s*处/.test(searchHit.firstMeta) &&
  searchHit.marks > 0 && searchHit.firstText.indexOf('梧桐') >= 0,
  JSON.stringify(searchHit));
check('有截断时上下文带省略号，且结果按章序排列',
  searchHit.ellipsis === true && searchHit.order[0].indexOf('第一章') === 0,
  JSON.stringify(searchHit.order));

await evaluate(`window.__searchType('蝉'); 1`);
await sleep(300);
const searchSingle = await evaluate(`({
  items: document.querySelectorAll('#searchList .search-item').length,
  summary: (document.getElementById('searchSummary') || {}).textContent || ''
})`);
check('单字「蝉」也能命中（一个字就开始查）',
  searchSingle.items > 0 && /共 \d+ 处/.test(searchSingle.summary), JSON.stringify(searchSingle));

/* 汇总行与列表必须同源：汇总的「共 N 处 / 涉及 M 章」是**全量**命中数，
   列表只是被 30 条上限截断后的展示。这里在测试侧独立算一遍（自带一份折叠实现，
   避免和被测代码共用一个 bug）。 */
await evaluate(`window.__searchType('梧桐'); 1`);
await sleep(300);
const searchConsistency = await evaluate(`(() => {
  const foldChar = (ch) => {
    let c = ch.charCodeAt(0);
    if (c === 0x3000) return ' ';
    if (c >= 0xFF01 && c <= 0xFF5E) c -= 0xFEE0;
    if (c >= 0x41 && c <= 0x5A) c += 0x20;
    return String.fromCharCode(c);
  };
  const fold = (s) => s.split('').map(foldChar).join('');
  const idx = LY.ui.searchIndex();
  const lead = fold('梧桐');
  let total = 0, chapters = 0;
  idx.chapters.forEach((ch) => {
    let hit = 0;
    ch.paras.forEach((p) => {
      const f = fold(p);
      let from = 0, at = f.indexOf(lead, from);
      while (at >= 0) { hit += 1; from = at + lead.length; at = f.indexOf(lead, from); }
    });
    total += hit;
    if (hit) chapters += 1;
  });
  const summary = (document.getElementById('searchSummary') || {}).textContent || '';
  return {
    expectedTotal: total,
    expectedChapters: chapters,
    summary,
    gotTotal: parseInt((/共 (\\d+) 处/.exec(summary) || [])[1], 10),
    gotChapters: parseInt((/涉及 (\\d+) 章/.exec(summary) || [])[1], 10),
    shown: document.querySelectorAll('#searchList .search-item').length
  };
})()`);
check('汇总行与全量命中一致（共 N 处 / 涉及 M 章）',
  searchConsistency.gotTotal === searchConsistency.expectedTotal &&
  searchConsistency.gotChapters === searchConsistency.expectedChapters &&
  searchConsistency.shown === searchConsistency.expectedTotal,
  JSON.stringify(searchConsistency));

await evaluate(`window.__searchType('梧桐雨'); 1`);
await sleep(300);
const searchMiss = await evaluate(`({
  items: document.querySelectorAll('#searchList .search-item').length,
  text: (document.getElementById('searchList').textContent || '').replace(/\\s+/g, ' ').trim(),
  summary: (document.getElementById('searchSummary') || {}).textContent || ''
})`);
check('无结果：列表空 + 非报错口吻的说明（不含「失败/出错/错误」）',
  searchMiss.items === 0 && searchMiss.text.indexOf('梧桐雨') >= 0 &&
  !/失败|出错|错误/.test(searchMiss.text) && !/失败|出错|错误/.test(searchMiss.summary),
  JSON.stringify(searchMiss));

/* 输入法组字中不查：compositionstart 之后到来的 input 一律跳过，
   compositionend 一到就**立刻**查（不等 150ms 防抖）。 */
await evaluate(`window.__searchType('梧桐'); 1`);
await sleep(300);
const imeBefore = await evaluate(`document.querySelectorAll('#searchList .search-item').length`);
await evaluate(`(() => {
  const el = document.getElementById('searchInput');
  el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
  el.value = '蝉';
  el.dispatchEvent(new Event('input', { bubbles: true }));
  return 1;
})()`);
await sleep(300);
const imeDuring = await evaluate(`document.querySelectorAll('#searchList .search-item').length`);
await evaluate(`(() => {
  const el = document.getElementById('searchInput');
  el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '蝉' }));
  return 1;
})()`);
await sleep(120);
const imeAfter = await evaluate(`document.querySelectorAll('#searchList .search-item').length`);
check('输入法组字中不查，上屏后立刻出结果',
  imeDuring === imeBefore && imeAfter > 0 && imeAfter !== imeBefore,
  JSON.stringify({ imeBefore, imeDuring, imeAfter }));

/* ---- 索引 ↔ 页面段落一致性（防错位的核心三条）---- */
const paraAlign = await evaluate(`(async () => {
  const idx = LY.ui.searchIndex();
  const rows = [];
  for (const ch of idx.chapters) {
    const html = await fetch('/novel/' + ch.file, { cache: 'reload' }).then(r => r.text());
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const ps = [...doc.querySelectorAll('.chapter-content p')];
    const picks = [0, Math.floor(ps.length / 2), ps.length - 1];
    const samples = picks.map((i) => ({
      i,
      index: (ch.paras[i] || '').trim().slice(0, 20),
      page: ps[i] ? (ps[i].textContent || '').trim().slice(0, 20) : null
    }));
    rows.push({
      file: ch.file,
      indexCount: ch.paras.length,
      pageCount: ps.length,
      samplesOk: samples.every(s => s.page !== null && s.index === s.page),
      samples
    });
  }
  return rows;
})()`);
const countBad = paraAlign.filter(r => r.indexCount !== r.pageCount);
const sampleBad = paraAlign.filter(r => !r.samplesOk);
check('索引段数 === 页面 <p> 数量（逐章，不过滤空段）',
  countBad.length === 0 && paraAlign.length === searchEmpty.chapters,
  countBad.map(r => r.file + ' ' + r.indexCount + '/' + r.pageCount).join(', ') ||
  paraAlign.map(r => r.pageCount).join('+'));
check('逐段对齐：每章首/中/末段前 20 字与页面一致',
  sampleBad.length === 0,
  sampleBad.map(r => JSON.stringify(r.samples)).join(' | '));

const quoteIndexCheck = await evaluate(`(() => {
  const ps = [...document.querySelectorAll('.chapter-content p')];
  const bad = ps.filter((p) => {
    if (!(p.textContent || '').trim()) return false;   /* 空段本就没有 quote-index */
    return Number(p.dataset.quoteIndex) !== ps.indexOf(p) + 1;
  }).map(p => ({ i: ps.indexOf(p), q: p.dataset.quoteIndex, t: (p.textContent || '').slice(0, 12) }));
  return { paras: ps.length, quoted: ps.filter(p => p.dataset.quoteIndex).length, bad };
})()`);
check('两套编号的换算关系成立：data-quote-index === 0 基序号 + 1（现算，不写死）',
  quoteIndexCheck.bad.length === 0,
  JSON.stringify(quoteIndexCheck.bad.slice(0, 3)));

/* ---- 跳转与落地 ----
   「板报」在第五、六、七章各出现若干次，第 2 处落在第五章中部（实测 top ≈ 33%），
   适合用来验落点；第 1 处在章首，落点会被文档顶端夹住（ratio ≈ 17%），不拿它做判据。 */
const pos5Before = await evaluate(`localStorage.getItem('reader-pos--novel-chapter-05-html')`);
await evaluate(`(() => { window.openSearch(); window.__searchType('板报'); return 1; })()`);
await sleep(320);
const crossIdx = await evaluate(`(() => {
  const items = [...document.querySelectorAll('#searchList .search-item')];
  return items.findIndex(el => /第五章/.test((el.querySelector('.search-item-meta') || {}).textContent || '') &&
    /第 2 处/.test((el.querySelector('.search-item-meta') || {}).textContent || ''));
})()`);
check('第五章第 2 处能被定位到（跨章用例的前提）', crossIdx >= 0, 'idx=' + crossIdx);
await evaluate(`(() => { document.querySelectorAll('#searchList .search-item')[${crossIdx}].click(); return 1; })()`);
await sleep(1600);
const crossJump = await evaluate(`(() => {
  const mark = document.querySelector('.chapter-content mark.search-hit');
  const p = mark ? mark.closest('p') : null;
  const block = p && p.closest ? p.closest('.chapter-block') : null;
  const r = p ? p.getBoundingClientRect() : null;
  const ps = [...document.querySelectorAll('.chapter-content p')];
  const ov = document.getElementById('searchOverlay');
  return {
    path: location.pathname,
    cur: LY.store.getCurrentFileName(),
    blockFile: block ? block.getAttribute('data-file') : null,
    panel: !!(ov && ov.classList.contains('visible')),
    ratio: r ? Math.round(r.top / window.innerHeight * 1000) / 1000 : null,
    marks: document.querySelectorAll('.chapter-content mark.search-hit').length,
    paraIndex: p ? ps.indexOf(p) : null
  };
})()`);
check('跨章跳转：换到第五章、面板收起、命中段停在视口 25%–45%',
  crossJump.cur === 'chapter-05.html' && crossJump.path.indexOf('chapter-05') >= 0 &&
  crossJump.blockFile === 'chapter-05.html' && crossJump.panel === false &&
  crossJump.ratio !== null && crossJump.ratio >= 0.25 && crossJump.ratio <= 0.45,
  JSON.stringify(crossJump));
check('落地后命中段里有 <mark class="search-hit">',
  crossJump.marks > 0 && crossJump.paraIndex !== null, JSON.stringify(crossJump));

const followed = await evaluate(`(() => {
  const key = 'reader-anchor--novel-chapter-05-html';
  let a = null;
  try { a = JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { a = null; }
  return { anchor: a, pos: localStorage.getItem('reader-pos--novel-chapter-05-html') };
})()`);
check('落地后位置记忆跟着走（锚点落在命中段附近、进度不是 0）',
  !!followed.anchor && Math.abs(followed.anchor.i - crossJump.paraIndex) <= 2 &&
  followed.pos !== null && followed.pos !== '0' && followed.pos !== pos5Before,
  JSON.stringify({ anchor: followed.anchor, pos: followed.pos, posBefore: pos5Before, paraIndex: crossJump.paraIndex }));

/* 高亮是一次性的：滚开约两屏就清掉 */
await evaluate(`window.scrollBy(0, window.innerHeight * 2.2); 1`);
await sleep(500);
const afterScrollAway = await evaluate(`document.querySelectorAll('.chapter-content mark.search-hit').length`);
check('滚开约两屏后命中高亮自动消失',
  afterScrollAway === 0, 'marks=' + afterScrollAway);

/* 同章跳转：这次目标就在同一章（第五条第 3 处，实测 top ≈ 33%） */
await evaluate(`(() => { window.openSearch(); window.__searchType('板报'); return 1; })()`);
await sleep(320);
const sameIdx = await evaluate(`(() => {
  const items = [...document.querySelectorAll('#searchList .search-item')];
  return items.findIndex(el => /第五章/.test((el.querySelector('.search-item-meta') || {}).textContent || '') &&
    /第 3 处/.test((el.querySelector('.search-item-meta') || {}).textContent || ''));
})()`);
await evaluate(`(() => { document.querySelectorAll('#searchList .search-item')[${sameIdx}].click(); return 1; })()`);
await sleep(900);
const sameJump = await evaluate(`(() => {
  const mark = document.querySelector('.chapter-content mark.search-hit');
  const p = mark ? mark.closest('p') : null;
  const r = p ? p.getBoundingClientRect() : null;
  const ov = document.getElementById('searchOverlay');
  return {
    path: location.pathname,
    panel: !!(ov && ov.classList.contains('visible')),
    ratio: r ? Math.round(r.top / window.innerHeight * 1000) / 1000 : null,
    marks: document.querySelectorAll('.chapter-content mark.search-hit').length
  };
})()`);
check('同章跳转：不换章、面板收起、命中段停在视口 25%–45%',
  sameJump.path.indexOf('chapter-05') >= 0 && sameJump.panel === false &&
  sameJump.marks > 0 && sameJump.ratio !== null && sameJump.ratio >= 0.25 && sameJump.ratio <= 0.45,
  JSON.stringify(sameJump));

/* 轻触正文任意处也清（一次性标记，不写任何持久状态） */
await evaluate(`document.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); 1`);
await sleep(150);
const afterPointerdown = await evaluate(`document.querySelectorAll('.chapter-content mark.search-hit').length`);
check('轻触正文后命中高亮消失',
  afterPointerdown === 0, 'marks=' + afterPointerdown);

/* 关闭面板不丢阅读位置 */
await evaluate(`window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * 0.5); 1`);
await sleep(700);
const posKeep = await evaluate(`(() => {
  const y0 = Math.round(window.scrollY);
  window.openSearch();
  window.__searchType('梧桐');
  window.closeSearch();
  return { y0, y1: Math.round(window.scrollY), pos: localStorage.getItem('reader-pos--novel-chapter-05-html') };
})()`);
await sleep(400);
const posKeepAfter = await evaluate(`({ y: Math.round(window.scrollY), pos: localStorage.getItem('reader-pos--novel-chapter-05-html') })`);
check('开关搜索面板不动阅读位置（scrollY 变化 ≤2px、进度没被写成 0）',
  Math.abs(posKeepAfter.y - posKeep.y0) <= 2 && posKeepAfter.pos !== '0',
  JSON.stringify({ y0: posKeep.y0, y: posKeepAfter.y, pos: posKeepAfter.pos }));

/* 面板打开期间自动滚屏暂停，关闭后按原状态恢复 */
await evaluate(`(() => { window.scrollTo(0, (document.documentElement.scrollHeight - window.innerHeight) * 0.4); return 1; })()`);
await sleep(600);
await evaluate(`toggleAutoScroll(); 1`);
await sleep(400);
const autoStart = await evaluate(`Math.round(window.scrollY)`);
await evaluate(`window.openSearch(); 1`);
await sleep(1100);
const autoPaused = await evaluate(`Math.round(window.scrollY)`);
await evaluate(`window.closeSearch(); 1`);
await sleep(1100);
const autoResumed = await evaluate(`Math.round(window.scrollY)`);
await evaluate(`if (LY.engine.autoScroll.active) toggleAutoScroll(); 1`);
/* 容差 2px：autoStart 是用一条独立的 CDP 往返采的，而 openSearch() 是下一条往返
   才发出去的 —— 这段时间自动滚屏还能再走一帧（实测约 1px），严格相等会偶发红
   （QA 变异测试时抓到过 {"autoStart":3302,"autoPaused":3303}）。
   别再放宽到 5 以上：自动滚屏速度档位下「暂停失效」的位移量是几十像素量级，
   容差放到 5 以上就会把真正的失效盖成绿。 */
check('搜索面板打开期间自动滚屏暂停，关闭后恢复',
  Math.abs(autoPaused - autoStart) <= 2 && autoResumed > autoPaused,
  JSON.stringify({ autoStart, autoPaused, autoResumed }));

await evaluate(`closeSearch(); 1`);
await sleep(200);

/* ---- 列表上限与同段折叠（PRD P1-3）----
   只断言**结构与数量**：条目数、两种省略行各出现几次、同段最多几条、汇总仍是全量。
   不去匹配「本段另有 N 处」那串拼接文案 —— 那串字作者想改随时能改。 */
await evaluate(`(() => { window.openSearch(); window.__searchType('的'); return 1; })()`);
await sleep(400);
const cap = await evaluate(`(() => {
  const list = document.getElementById('searchList');
  const items = [...list.querySelectorAll('.search-item')];
  const byPara = {};
  items.forEach((el) => {
    const k = el.getAttribute('data-para');
    byPara[k] = (byPara[k] || 0) + 1;
  });
  const groups = Object.keys(byPara).map(k => byPara[k]);
  const summary = (document.getElementById('searchSummary') || {}).textContent || '';
  return {
    items: items.length,
    folds: list.querySelectorAll('.search-more-fold').length,
    rests: list.querySelectorAll('.search-more-rest').length,
    restIsLast: !!list.lastElementChild && list.lastElementChild.classList.contains('search-more-rest'),
    maxPerPara: groups.length ? Math.max(...groups) : 0,
    groups: groups.length,
    summaryTotal: parseInt((/共 (\\d+) 处/.exec(summary) || [])[1], 10)
  };
})()`);
check('命中超过上限时只铺前 30 条，并在末尾留一行「还有 N 处」省略行',
  cap.items === 30 && cap.rests === 1 && cap.restIsLast === true &&
  cap.summaryTotal > 30,
  JSON.stringify(cap));
check('同一段最多展开 2 条，超出部分折叠（按结构数节点，不匹配文案）',
  cap.maxPerPara <= 2 && cap.folds > 0 && cap.groups > 0,
  JSON.stringify(cap));
await evaluate(`closeSearch(); 1`);

/* ---- 离线与降级（PRD P0-6 / P1-1）----
   为了让这条测的是真场景，先整页重载 —— 索引是内存态的，重载后必须重新从
   （已预缓存的）章节页里抽一遍，这样「离线还能搜」才不是假绿。 */
await goto(BASE + '/novel/chapter-01.html');
await sleep(800);
await installSearchType();

/* 第三态：离线 + 索引还没建过。真实成因是「SW 没装完就断网」，
   这里用「断网 + 让章节页 fetch 全部失手」把那个组合做出来。 */
await send('Network.enable');
await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
const thirdState = await evaluate(`(async () => {
  const orig = window.fetch;
  window.fetch = function (url) {
    if (String(url).indexOf('chapter-') >= 0) return Promise.reject(new Error('offline'));
    return orig.apply(window, arguments);
  };
  window.openSearch();
  window.__searchType('梧桐');
  await new Promise(r => setTimeout(r, 900));
  const summary = (document.getElementById('searchSummary') || {}).textContent || '';
  const res = {
    online: navigator.onLine,
    summary,
    pending: !!document.querySelector('.search-pending'),
    offline: !!document.querySelector('.search-offline'),
    items: document.querySelectorAll('#searchList .search-item').length,
    listText: (document.getElementById('searchList').textContent || '').trim()
  };
  window.fetch = orig;
  return res;
})()`);
check('离线且索引建不起来时出现离线提示节点，结果区为空（不钉具体句子）',
  thirdState.online === false && thirdState.offline === true &&
  thirdState.pending === false && thirdState.items === 0,
  JSON.stringify(thirdState));

/* 真场景：装过 SW 之后断网，索引从预缓存里抽 —— 离线照样搜得到 */
await evaluate(`closeSearch(); 1`);
await goto(BASE + '/novel/chapter-01.html');
await sleep(900);
await installSearchType();
const offlineSearch = await evaluate(`(async () => {
  window.openSearch();
  for (let i = 0; i < 80 && !LY.ui.searchIndex(); i++) {
    await new Promise(r => setTimeout(r, 50));
  }
  window.__searchType('梧桐');
  await new Promise(r => setTimeout(r, 350));
  return {
    online: navigator.onLine,
    indexed: !!LY.ui.searchIndex(),
    items: document.querySelectorAll('#searchList .search-item').length,
    offlineNote: !!document.querySelector('.search-offline'),
    summary: (document.getElementById('searchSummary') || {}).textContent || ''
  };
})()`);
check('完全离线仍能搜到（索引来自 SW 预缓存的章节页，不走网络）',
  offlineSearch.online === false && offlineSearch.indexed === true && offlineSearch.items > 0,
  JSON.stringify(offlineSearch));
check('离线时结果区出现离线提示节点（在线则不出现）',
  offlineSearch.offlineNote === true, JSON.stringify(offlineSearch));

await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
await sleep(400);
const onlineAgain = await evaluate(`(async () => {
  window.__searchType('梧桐');
  await new Promise(r => setTimeout(r, 300));
  const summary = (document.getElementById('searchSummary') || {}).textContent || '';
  return { online: navigator.onLine, summary, offlineNote: !!document.querySelector('.search-offline') };
})()`);
check('恢复在线后不再出现离线提示（默认安静）',
  onlineAgain.online === true && onlineAgain.offlineNote === false &&
  /共 \d+ 处/.test(onlineAgain.summary),
  JSON.stringify(onlineAgain));
await evaluate(`closeSearch(); 1`);
await sleep(200);

section('阅读页 · 面板改底部抽屉');
/* 五个面板（目录 / 摘句簿 / 设置 / 搜索 / 阅读数据）共用一套壳，形态从「居中弹窗」
   改成「从下往上滑出的底部抽屉」。这一节盯四件事：
     ① 几何：面板底边 = 视口底边、左右占满（桌面 420px 居中）、上圆角 22px 下圆角 0；
     ② 动效的两端：打开后 transform 归零，关闭后回到 translateY(100%)；
     ③ 下拉关闭的三个分支：拖够 → 关 / 拖不够 → 回弹且仍开着 /
        **内容滚到中间时拖拽不接管**（读者要能在面板里往上翻内容）；
     ④ 既有行为没被手势吞掉：点遮罩关、Esc 关、输入框照常出结果。
   断言只钉状态与几何，不钉动画中间帧（无头浏览器里 rAF 时机不稳）。 */
await goto(BASE + '/novel/chapter-01.html');
await sleep(1200);

const SHEETS = [
  { id: 'dirOverlay', name: '目录', open: 'openDirectory()', close: 'closeDirectory()' },
  { id: 'quotesOverlay', name: '摘句簿', open: 'openQuotes()', close: 'closeQuotes()' },
  { id: 'settingsOverlay', name: '设置', open: 'openSettings()', close: 'closeSettings()' },
  { id: 'searchOverlay', name: '搜索', open: 'openSearch()', close: 'closeSearch()' },
  { id: 'dataOverlay', name: '阅读数据', open: "openDataModal('export')", close: 'closeDataModal()' }
];

/* 量一个面板：几何 + 当前 transform 的 Y 位移（矩阵 f 分量）+ 把手节点 */
async function measureSheet(id) {
  return evaluate(`(() => {
    const ov = document.getElementById('${id}');
    if (!ov) return null;
    const panel = ov.querySelector('.modal-panel');
    if (!panel) return null;
    const r = panel.getBoundingClientRect();
    const cs = getComputedStyle(panel);
    const m = new DOMMatrixReadOnly(cs.transform === 'none' ? '' : cs.transform);
    return {
      visible: ov.classList.contains('visible'),
      bottomGap: Math.round((innerHeight - r.bottom) * 10) / 10,
      left: Math.round(r.left), right: Math.round(r.right),
      width: Math.round(r.width), h: Math.round(r.height),
      vw: innerWidth,
      ty: Math.round(m.f),
      radius: cs.borderTopLeftRadius + '/' + cs.borderBottomLeftRadius,
      grabber: !!ov.querySelector('.modal-grabber'),
      bodyOverflow: document.body.style.overflow,
      barH: (() => { const b = document.getElementById('readerBottombar'); return b ? Math.round(b.getBoundingClientRect().height) : 0; })(),
      barVisible: (() => { const b = document.getElementById('readerBottombar'); return !!b && b.classList.contains('visible'); })(),
      barLeft: (() => { const b = document.getElementById('readerBottombar'); return b ? Math.round(b.getBoundingClientRect().left) : -1; })(),
      barRight: (() => { const b = document.getElementById('readerBottombar'); return b ? Math.round(b.getBoundingClientRect().right) : -1; })(),
      barBottomGap: (() => { const b = document.getElementById('readerBottombar'); return b ? Math.round(innerHeight - b.getBoundingClientRect().bottom) : -1; })(),
      vh: innerHeight
    };
  })()`);
}

for (const s of SHEETS) {
  await evaluate(`${s.open}; 1`);
  await sleep(420);   /* 等 .3s 的滑入走完 */
  const o = await measureSheet(s.id);
  check(`抽屉 · ${s.name}：与工具栏无缝相接、高度 ≤55vh、上圆角 22 / 下圆角 0、工具栏全宽贴底、transform 归零`,
    !!o && o.visible === true && Math.abs(o.bottomGap - o.barH) <= 2 &&
    o.h <= Math.round(o.vh * 0.55) &&
    o.left <= 1 && (o.vw - o.right) <= 1 &&
    o.radius === '22px/0px' && o.ty === 0 && o.grabber === true &&
    o.bodyOverflow === 'hidden' && o.barVisible === true &&
    o.barLeft <= 1 && (o.vw - o.barRight) <= 1 && o.barBottomGap <= 1,
    JSON.stringify(o));

  await evaluate(`${s.close}; 1`);
  await sleep(420);
  const c = await measureSheet(s.id);
  check(`抽屉 · ${s.name}：关闭后回到 translateY(100%)，滚动锁已放开`,
    !!c && c.visible === false && Math.abs(c.ty - c.h) <= 2 && c.bodyOverflow !== 'hidden',
    JSON.stringify(c));
}

/* 工具栏常驻的直接收益：面板开着时点另一项能直接换面板，不必先关再点 */
await evaluate(`openDirectory(); 1`);
await sleep(420);
await evaluate(`openQuotes(); 1`);
await sleep(420);
const switched = await evaluate(`({
  dir: document.getElementById('dirOverlay').classList.contains('visible'),
  quotes: document.getElementById('quotesOverlay').classList.contains('visible'),
  bar: document.getElementById('readerBottombar').classList.contains('visible'),
  locked: document.body.style.overflow === 'hidden'
})`);
check('面板开着时点工具栏可直接换面板（旧面板自动收、工具栏仍在）',
  switched.quotes === true && switched.dir === false && switched.bar === true && switched.locked === true,
  JSON.stringify(switched));
await evaluate(`closeQuotes(); 1`);
await sleep(420);

/* 收起的面板整体在视口下方 100%，若没有 .modal-overlay 的 overflow:hidden，
   它会撑出页面的可滚动区域（滚到底多一片空白 —— 「底部断层」那类症状）。
   口径：把面板整个 display:none 掉，页高应该一个像素都不变。 */
const overflowProbe = await evaluate(`(() => {
  const ov = document.getElementById('settingsOverlay');
  const before = document.documentElement.scrollHeight;
  ov.style.display = 'none';
  const without = document.documentElement.scrollHeight;
  ov.style.display = '';
  return { before, without };
})()`);
check('收起的抽屉不撑出滚动区（页高与移除面板时一致）',
  overflowProbe.before === overflowProbe.without, JSON.stringify(overflowProbe));

/* 桌面端：抽屉要 420px 居中（与 .reading-wrapper 同一条中线），不是铺满 1280。
   本用例的阅读页是在 390 宽下打开的，宽屏阅读取的是「关」，所以这里量到的是单栏形态。 */
await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
await sleep(300);
await evaluate(`openSettings(); 1`);
await sleep(420);
const desk = await measureSheet('settingsOverlay');
check('抽屉 · 桌面端：宽度 420px、水平居中（left+right=视口宽）、同样停在工具栏上方且不超过半屏',
  !!desk && Math.abs(desk.width - 420) <= 1 &&
  Math.abs(desk.left + desk.right - desk.vw) <= 2 &&
  Math.abs(desk.bottomGap - (desk.barH + 22)) <= 3 && desk.h <= Math.round(desk.vh * 0.55),
  JSON.stringify(desk));
/* 平板双栏（宽屏阅读开 + ≥1024px）：左栏 240px、正文栏 ≥720px，
   抽屉不再 420 居中，而是按正文栏收窄。2026-11-25 UI 改版新增的形态。 */
await evaluate(`toggleReadWidth(); 1`);
await sleep(300);
const dual = await evaluate(`(() => {
  const side = document.getElementById('readerSide');
  const flow = document.querySelector('.reading-flow');
  const s = side ? side.getBoundingClientRect() : null;
  const f = flow ? flow.getBoundingClientRect() : null;
  return {
    wide: document.documentElement.getAttribute('data-readwidth') === 'wide',
    sideW: s ? Math.round(s.width) : 0,
    sideLeft: s ? Math.round(s.left) : 0,
    bodyW: f ? Math.round(f.width) : 0,
    bodyLeft: f ? Math.round(f.left) : 0,
    items: side ? side.querySelectorAll('.dir-item').length : 0,
    topbar: getComputedStyle(document.querySelector('.reader-topbar')).display,
    cx: document.documentElement.style.getPropertyValue('--dual-cx'),
    statusW: Math.round(document.getElementById('readerStatus').getBoundingClientRect().width)
  };
})()`);
check('双栏 · 1280：左栏 240px，正文栏 ≥720px 且在左栏右侧，左栏有目录，顶栏隐藏',
  dual.wide && Math.abs(dual.sideW - 240) <= 1 && dual.bodyW >= 719 &&
  dual.bodyLeft >= dual.sideLeft + dual.sideW && dual.items >= 11 && dual.topbar === 'none',
  JSON.stringify(dual));
check('双栏 · 1280：状态栏与正文栏等宽（原先铺满整个窗口）',
  Math.abs(dual.statusW - dual.bodyW) <= 2 && dual.cx !== '', JSON.stringify(dual));
await evaluate(`openSettings(); 1`);
await sleep(420);
const dualSheet = await measureSheet('settingsOverlay');
check('双栏 · 1280：设置面板仍是 420px，改为在正文栏上居中（不横跨 720px，也不按窗口居中）',
  !!dualSheet && Math.abs(dualSheet.width - 420) <= 1 &&
  Math.abs(dualSheet.left + dualSheet.right - (dual.bodyLeft * 2 + dual.bodyW)) <= 4 &&
  Math.abs(dualSheet.bottomGap - (dualSheet.barH + 22)) <= 3,
  JSON.stringify(dualSheet));
await evaluate(`closeSettings(); toggleReadWidth(); 1`);
await sleep(400);
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await sleep(300);

/* 下拉手势：派发 pointerdown → pointermove ×N → pointerup。
   slow=true 时每步停 40ms，把速度压到 0.5px/ms 以下（用来测「拖不够 → 回弹」；
   拖够 96px 那条只看位移，速度不参与判定）。 */
async function dragSheetDown(id, dy, steps, slow) {
  return evaluate(`(async () => {
    const ov = document.getElementById('${id}');
    const panel = ov.querySelector('.modal-panel');
    const r = panel.getBoundingClientRect();
    const x = Math.round(r.left + r.width / 2);
    const y0 = Math.round(r.top + 20);
    const fire = (type, y) => panel.dispatchEvent(new PointerEvent(type, {
      bubbles: true, cancelable: true, pointerId: 1, pointerType: 'touch',
      isPrimary: true, button: 0, buttons: 1, clientX: x, clientY: y
    }));
    const wait = ms => new Promise(res => setTimeout(res, ms));
    const readTy = () => {
      const cs = getComputedStyle(panel);
      return Math.round(new DOMMatrixReadOnly(cs.transform === 'none' ? '' : cs.transform).f);
    };

    fire('pointerdown', y0);
    for (let i = 1; i <= ${steps}; i++) {
      fire('pointermove', y0 + ${dy} * i / ${steps});
      if (${slow ? 'true' : 'false'}) await wait(40);
      else await new Promise(res => requestAnimationFrame(res));
    }
    const followTy = readTy();          /* 松手前：跟手位移 */
    fire('pointerup', y0 + ${dy});
    await wait(320);                    /* 等回弹/滑出走完（220~240ms） */
    return {
      followTy: followTy,
      ty: readTy(),
      visible: ov.classList.contains('visible'),
      bodyOverflow: document.body.style.overflow,
      scrollTop: (ov.querySelector('.modal-body') || {}).scrollTop || 0
    };
  })()`);
}

/* ① 拖够 150px（> 96px）→ 关闭 */
await evaluate(`openDirectory(); 1`);
await sleep(420);
const dragClose = await dragSheetDown('dirOverlay', 150, 5, false);
check('下拉 150px：拖动期间跟手（位移一致），松手后面板关闭并放开滚动锁',
  Math.abs(dragClose.followTy - 150) <= 2 &&
  dragClose.visible === false && dragClose.bodyOverflow !== 'hidden',
  JSON.stringify(dragClose));

/* ② 拖 40px（慢）→ 回弹，仍然开着 */
await evaluate(`openDirectory(); 1`);
await sleep(420);
const dragStay = await dragSheetDown('dirOverlay', 40, 4, true);
check('下拉 40px（慢）：面板仍然开着，transform 回弹到 0',
  dragStay.visible === true && dragStay.ty === 0 && Math.abs(dragStay.followTy - 40) <= 2,
  JSON.stringify(dragStay));
await evaluate(`closeDirectory(); 1`);
await sleep(380);

/* ③ 内容滚到中间时拖拽不接管 —— 本页最要紧的一条：
      不满足它，读者在设置里想往上翻内容会被当成「往下拉关掉面板」。 */
await evaluate(`openSettings(); 1`);
await sleep(420);
const scrolledTop = await evaluate(`(() => {
  const b = document.querySelector('#settingsOverlay .modal-body');
  b.scrollTop = 100;
  return Math.round(b.scrollTop);
})()`);
const dragScrolled = await dragSheetDown('settingsOverlay', 150, 5, false);
check('内容滚到中间（scrollTop=100）时向下拖 150px：手势不接管，面板仍开着、内容没被拽走',
  scrolledTop > 0 && dragScrolled.visible === true &&
  dragScrolled.ty === 0 && dragScrolled.scrollTop > 0,
  JSON.stringify({ scrolledTop, dragScrolled }));
await evaluate(`closeSettings(); 1`);
await sleep(380);

/* ④ 点遮罩仍关闭：抽屉贴底，视口上方 40px 处命中的必须是遮罩 */
await evaluate(`openSettings(); 1`);
await sleep(420);
const backdropHit = await evaluate(`(() => {
  const x = Math.round(innerWidth / 2), y = 40;
  const el = document.elementFromPoint(x, y);
  if (!el) return { cls: 'null' };
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window }));
  return { cls: String(el.className || el.tagName) };
})()`);
await sleep(380);
const afterBackdrop = await evaluate(`(() => {
  const ov = document.getElementById('settingsOverlay');
  return { visible: ov.classList.contains('visible'), bodyOverflow: document.body.style.overflow };
})()`);
check('点遮罩仍能关闭（上方 40px 处命中的就是 .modal-backdrop）',
  /modal-backdrop/.test(backdropHit.cls) &&
  afterBackdrop.visible === false && afterBackdrop.bodyOverflow !== 'hidden',
  JSON.stringify({ backdropHit, afterBackdrop }));

/* ⑤ Esc 仍逐层关闭（initModalKeys 那条链不许被手势改坏） */
await evaluate(`openQuotes(); 1`);
await sleep(420);
const escClose = await evaluate(`(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const ov = document.getElementById('quotesOverlay');
  return { visible: ov.classList.contains('visible'), bodyOverflow: document.body.style.overflow };
})()`);
check('Esc 仍能关闭面板，并放开滚动锁',
  escClose.visible === false && escClose.bodyOverflow !== 'hidden', JSON.stringify(escClose));

/* ⑥ 搜索抽屉里的输入没被手势吞掉（焦点、input 事件、结果都照常） */
await evaluate(`openSearch(); 1`);
await sleep(500);
await installSearchType();
const typeInSheet = await evaluate(`(async () => {
  window.__searchType('梧桐');
  await new Promise(r => setTimeout(r, 400));
  return {
    visible: document.getElementById('searchOverlay').classList.contains('visible'),
    value: document.getElementById('searchInput').value,
    items: document.querySelectorAll('#searchList .search-item').length
  };
})()`);
check('搜索抽屉打开后输入框仍能输入并出结果（手势没吞掉点击/输入）',
  typeInSheet.visible === true && typeInSheet.value === '梧桐' && typeInSheet.items > 0,
  JSON.stringify(typeInSheet));
await evaluate(`closeSearch(); 1`);
await sleep(380);

/* 收尾：不许有面板卡在半空（那会连带把 body 滚动锁一起留着） */
const allSheetsClosed = await evaluate(`(() => ({
  anyVisible: ['dirOverlay','quotesOverlay','settingsOverlay','searchOverlay','dataOverlay']
    .some(id => { const el = document.getElementById(id); return !!el && el.classList.contains('visible'); }),
  bodyOverflow: document.body.style.overflow
}))()`);
check('一节跑完：五个抽屉全部收起，body 滚动锁已释放',
  allSheetsClosed.anyVisible === false && allSheetsClosed.bodyOverflow === '',
  JSON.stringify(allSheetsClosed));

/* ===== 目录锚点：打开即停在当前章 =====
   半屏列表一次只看得见 4~5 行，11 章从头翻等于每次都要读者自己找。
   在中间章（第 6 章）验：既滚了（scrollTop > 0），又没滚到底被裁住（scrollTop < maxScroll），
   当前章完整落在可视区里、位置在 38% 附近。 */
await goto(BASE + '/novel/chapter-06.html');
await evaluate(`openDirectory(); 1`);
await sleep(420);
const dirAnchor = await evaluate(`(() => {
  const list = document.getElementById('dirList');
  const a = list.querySelector('.dir-item.active');
  const lr = list.getBoundingClientRect();
  if (!a) return { items: list.querySelectorAll('.dir-item').length };
  const ar = a.getBoundingClientRect();
  return {
    file: a.getAttribute('href'),
    scrollTop: Math.round(list.scrollTop),
    maxScroll: Math.round(list.scrollHeight - list.clientHeight),
    listH: Math.round(lr.height),
    top: Math.round(ar.top - lr.top),
    bottom: Math.round(ar.bottom - lr.top),
    ratio: Math.round((ar.top - lr.top) / lr.height * 100) / 100
  };
})()`);
check('目录打开即停在当前章：列表自动滚动到 38% 处，当前章完整可见',
  dirAnchor.file === 'chapter-06.html' && dirAnchor.scrollTop > 0 &&
  dirAnchor.scrollTop < dirAnchor.maxScroll &&
  Math.abs(dirAnchor.ratio - 0.38) <= 0.06 &&
  dirAnchor.top >= 0 && dirAnchor.bottom <= dirAnchor.listH,
  JSON.stringify(dirAnchor));

/* 读者手动把目录翻到最底再关掉，下次打开仍要回到当前章（不能记住上一次的手动位置） */
const dirScrolledAway = await evaluate(`(() => {
  const list = document.getElementById('dirList');
  list.scrollTop = list.scrollHeight;
  const away = Math.round(list.scrollTop);
  closeDirectory();
  return away;
})()`);
await sleep(420);
await evaluate(`openDirectory(); 1`);
await sleep(420);
const dirReopened = await evaluate(`(() => {
  const list = document.getElementById('dirList');
  const a = list.querySelector('.dir-item.active');
  const lr = list.getBoundingClientRect();
  const ar = a.getBoundingClientRect();
  return {
    scrollTop: Math.round(list.scrollTop),
    ratio: Math.round((ar.top - lr.top) / lr.height * 100) / 100
  };
})()`);
check('目录被手动翻走后，再次打开仍锚回当前章',
  dirScrolledAway > dirAnchor.scrollTop &&
  Math.abs(dirReopened.scrollTop - dirAnchor.scrollTop) <= 2 &&
  Math.abs(dirReopened.ratio - 0.38) <= 0.06,
  JSON.stringify({ dirScrolledAway, dirReopened }));
await evaluate(`closeDirectory(); 1`);
await sleep(420);

/* ===== S1：壳内完整导出链路 =====
   放在所有既有断言之后，因为这里要重新导航：native-bridge.js 在页面脚本
   执行前就要看见 window.LinyuanApp，装上 blob 下载拦截。注入脚本只在
   新 document 生效，不会污染前面跑完的那些断言。 */
section('阅读页 · 壳内导出落盘（S1）');
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.LinyuanApp = {
    copy: function () { return true; },
    share: function () {},
    saveText: function (name, text) {
      window.__s1Saved = window.__s1Saved || [];
      window.__s1Saved.push({ name: name, text: text });
    }
  };`
});
await goto(CHAPTER);
const s1Hook = await evaluate(`(() => ({
  bridge: !!window.LinyuanApp,
  hooked: !!document.__linyuanDownloadHooked
}))()`);
check('S1 壳内：native-bridge 的 blob 下载拦截已安装',
  s1Hook.bridge === true && s1Hook.hooked === true, JSON.stringify(s1Hook));

await evaluate(`localStorage.setItem('${POS_KEY}', '42'); openDataModal('export'); 1`);
await sleep(400);
const s1Btn = await evaluate(`(() => {
  const b = document.getElementById('dataDownloadBtn');
  return { visible: b ? getComputedStyle(b).display !== 'none' : false,
           text: b ? b.textContent : '' };
})()`);
check('S1 壳内：「存到手机」按钮可见（老版这里被隐藏）',
  s1Btn.visible === true && s1Btn.text === '存到手机', JSON.stringify(s1Btn));

const s1Hint = await evaluate(`(() => {
  openSettings();
  LY.flags.apply({ upgradeExportHint: true });
  const el = document.getElementById('upgradeExportHint');
  const on = !!el && getComputedStyle(el).display !== 'none';
  LY.flags.apply({ upgradeExportHint: false });
  const off = !!el && getComputedStyle(el).display === 'none';
  LY.flags.apply({ upgradeExportHint: true });
  LY.ui.closeSettings();
  return { on: on, off: off };
})()`);
check('S1 引导：壳内显示，远程开关关掉即隐藏',
  s1Hint.on === true && s1Hint.off === true, JSON.stringify(s1Hint));

await evaluate(`dataDownload(); 1`);
await sleep(500);
const s1Saved = await evaluate(`(() => {
  const s = (window.__s1Saved || [])[0];
  if (!s) return null;
  let p = null;
  try { p = JSON.parse(s.text); } catch (e) {}
  return { name: s.name, ok: !!p, bridge: p && p.bridge,
           fontsIsArray: !!(p && Array.isArray(p.fonts)),
           pos: p && p.data && p.data['${POS_KEY}'] };
})()`);
check('S1 壳内：saveText 收到完整备份（bridge:1 + fonts[] + 进度 + 文件名）',
  !!s1Saved && s1Saved.ok && s1Saved.bridge === 1 && s1Saved.fontsIsArray &&
  s1Saved.pos === '42' && /^临渊羡鱼-阅读数据-\d{8}\.json$/.test(s1Saved.name),
  JSON.stringify(s1Saved));

const s1Fail = await evaluate(`(async () => {
  window.__s1Toasts = [];
  LY.ui.toast = function (t) { window.__s1Toasts.push(t); };
  window.LinyuanApp.saveText = function () { throw new Error('disk full'); };
  window.__s1Saved = [];
  dataDownload();
  await new Promise(r => setTimeout(r, 400));
  return { toasts: window.__s1Toasts.slice(), saved: window.__s1Saved.length };
})()`);
check('S1 壳内：落盘失败给出可见提示，不再静默吞掉',
  s1Fail.toasts.some(t => t.indexOf('没能存到手机') >= 0) && s1Fail.saved === 0,
  JSON.stringify(s1Fail));

section('全局');
check('全程无未捕获异常', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));

const passed = results.filter(r => r.ok).length;
console.log('\n' + (passed === results.length ? '✓ 全部通过' : '✗ 有失败') + `：${passed}/${results.length}（用时 ${elapsed().toFixed(1)}s）`);
await cleanup(passed === results.length ? 0 : 1);
