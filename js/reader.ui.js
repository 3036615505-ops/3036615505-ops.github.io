/* 界面层 —— 面板、工具栏、主题、字体、状态条、阅读辅助
   设计说明、历史与踩坑记录见 _design/notes/reader.ui.js.md（原文按行号归档）。 */
(function() {
  'use strict';
  var LY = window.LY || (/** @type {any} */ (window.LY = {}));

  /* ---- 对 store 的依赖 ---- */
  var STORAGE_SCHEMA = LY.store.STORAGE_SCHEMA;
  function migrateStorage() { return LY.store.migrate(); }
  function readFootprints() { return LY.store.readFootprints(); }
  function mergeFootprints(fn) { return LY.store.mergeFootprints(fn); }
  function recordFootprints() { return LY.store.recordFootprints(); }
  function recordThemeUse(t) { return LY.store.recordThemeUse(t); }
  function getStoredQuotes() { return LY.store.getStoredQuotes(); }
  function saveStoredQuotes(list) { return LY.store.saveStoredQuotes(list); }
  function collectReaderData() { return LY.store.collectReaderData(); }
  function collectReaderDataAsync() { return LY.store.collectReaderDataAsync(); }
  function importReaderData(text) { return LY.store.importReaderData(text); }
  function getCurrentFileName() { return LY.store.getCurrentFileName(); }
  function getCurrentChapterTitle() { return LY.store.getCurrentChapterTitle(); }

  /* ---- 对 engine 的依赖 ---- */
  function clampProgress(p) { return LY.engine.clampProgress(p); }
  function getCurrentProgressPct() { return LY.engine.getCurrentProgressPct(); }
  function scrollToProgress(p) { return LY.engine.scrollToProgress(p); }
  function saveProgress(p, f) { return LY.engine.saveProgress(p, f); }
  function getCurrentAnchor() { return LY.engine.getCurrentAnchor(); }
  function scrollToAnchor(a, r) { return LY.engine.scrollToAnchor(a, r); }
  function scrollToAnchorIn(block, a, r) { return LY.engine.scrollToAnchorIn(block, a, r); }
  function setLanding(a, r) { return LY.engine.setLanding(a, r); }
  function markUserScroll() { return LY.engine.markUserScroll(); }
  function initReadingProgress() { return LY.engine.initReadingProgress(); }
  function initReadingTime() { return LY.engine.initReadingTime(); }
  function restoreProgress() { return LY.engine.restoreProgress(); }
  function pauseAutoScroll(p) { return LY.engine.pauseAutoScroll(p); }

  /* ===== STATE ===== */

  var systemDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;

  /* ===== 宽屏阅读的默认值 =====
     2026-11-25 起没存过这个开关时，屏幕 ≥ 768px 默认打开；手动切过一次就以存的为准。
     默认值不写回存储（见 applyReadWidth 的 persist 参数），所以用户从没碰过这个开关的话，
     换台窄设备仍然是「关」—— 跟着屏幕走，而不是被第一次访问的设备钉死。 */

  function defaultReadWidth() {
    var stored = localStorage.getItem('reader-readwidth');
    if (stored === 'wide' || stored === 'normal') return stored;
    return window.matchMedia && window.matchMedia('(min-width: 768px)').matches ? 'wide' : 'normal';
  }

  var state = {
    fontSize: localStorage.getItem('reader-fontsize') || 'medium',
    theme: localStorage.getItem('reader-theme') || (systemDark ? 'dark' : 'wheat'),
    fontFamily: localStorage.getItem('reader-fontfamily') || 'fzyouhei',
    readWidth: defaultReadWidth(),
    lineHeight: localStorage.getItem('reader-lineheight') || 'normal',
    paraGap: localStorage.getItem('reader-paragap') || 'normal',
    barsVisible: false,
    settingsVisible: false,
    autoCloseTimer: null,
    barsSettleTimer: null
  };

  var fontSizes = ['small', 'medium', 'large'];

  var fontSizeLabels = { small: '小', medium: '中', large: '大' };

  var fontFamilies = ['fzyouhei', 'system', 'kai', 'custom'];

  /* 工具栏那个循环切换只轮前三档：自定义字体没导入时切过去就是一片空白。 */
  var CYCLE_FAMILIES = ['fzyouhei', 'system', 'kai'];

  var fontFamilyLabels = { fzyouhei: '黑体', system: '系统', kai: '楷体', custom: '自定义' };

  var USER_FAMILY = 'LinyuanUser';

  var USER_FONT_KEY = 'reader-custom-font';   /* 只存文件名，用于同步显示 */

  var userFontFace = null;

  var userFontName = '';

  var userFontLoading = null;

  try { userFontName = localStorage.getItem(USER_FONT_KEY) || ''; } catch (e) { userFontName = ''; }

  var FONT_DB = 'linyuan-font';

  var FONT_STORE = 'fonts';

  var FONT_REC = 'user';

  var USER_FONT_MAX = 24 * 1024 * 1024;   /* 字体文件再大就不像话了，也怕撑爆配额 */

  var SHELL_PICKER_MIN = '1.8.5';

  function shellAppVersion() {
    try {
      var b = window.LinyuanApp;
      if (b && typeof b.getAppVersion === 'function') return String(b.getAppVersion() || '').trim();
    } catch (e) {}
    return '';
  }

  function shellPickerUnsupported() {
    var v = shellAppVersion();
    if (!v) return false;   /* 不在壳里 —— 手机/电脑浏览器原生就支持选文件 */
    function parse(s) {
      var m = String(s).match(/(\d+)\.(\d+)(?:\.(\d+))?/);
      return m ? [+m[1], +m[2], +(m[3] || 0)] : null;
    }
    var a = parse(v), min = parse(SHELL_PICKER_MIN);
    if (!a || !min) return true;   /* 版本号读不出来，按不支持处理，宁可多说一句 */
    if (a[0] !== min[0]) return a[0] < min[0];
    if (a[1] !== min[1]) return a[1] < min[1];
    return a[2] < min[2];
  }

  function refreshProgressControls(pct) {
    pct = clampProgress(pct);
    updateProgressFill(pct);
  }

  /* ===== INIT ===== */

  function init() {
    /* 阅读页把 body 底色也铺成 --reading-bg：站点那层是渐变、阅读区是纯色，
       一旦有内容露出 body 就是一条色带（章节页底部曾经就有一道） */
    document.body.classList.add('is-reading');
    migrateStorage();
    applyFontSize(state.fontSize);
    applyFontFamily(state.fontFamily);
    loadUserFontIfNeeded();
    applyReadWidth(state.readWidth, false);
    applyLineHeight(state.lineHeight);
    applyParaGap(state.paraGap);
    applyTheme(state.theme);
    initTapArea();
    initSwipe();
    initReadingProgress();
    initDirectoryPanel();
    initReaderSide();
    initSettingsPanel();
    initQuoteCollecting();
    initModalKeys();
    initKeyboardNav();
    initChapterSwap();
    initFlow();
    initSwipeHint();
    recordFootprints();
    applyFeatureVisibility();
    LY.flags.onChange(applyFeatureVisibility);
    initReadingTime();
    initHitDisposers();

    var jumpIntent = readJumpIntent();
    if (jumpIntent) {
      setLanding({ p: 0, i: jumpIntent.i, o: 0 }, SEARCH_LANDING_RATIO);
      searchState.pendingHit = {
        file: jumpIntent.file,
        i: jumpIntent.i,
        occ: jumpIntent.occ || 0,
        terms: jumpIntent.terms || []
      };
    }
    restoreProgress();
    initImmersive();
    initReadingAids();
    syncCoda();
    /* 必须晚于 initReadingAids()：它会用快照重建正文，早于它上高亮等于白上。
       重建会把段落上的 data-quote-index 与锚点 id 一起冲掉，所以这里要再标一次。 */
    flushPendingHighlight();
    decorateParagraphs();
    ready = true;
  }

  function initImmersive() {
    var bridge = window.LinyuanApp;
    var canImmersive = bridge && typeof bridge.setImmersive === 'function';

    var el = document.createElement('div');
    el.id = 'readerStatus';
    el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<span id="readerPos">0/0</span><span id="readerRemain"></span>' +
      '<span id="readerBattery">' +
        '<span id="readerClock">--:--</span>' +
        '<span id="readerBattGlyph"></span>' +
      '</span>';
    document.body.appendChild(el);

    var posEl = el.querySelector('#readerPos');
    var clockEl = el.querySelector('#readerClock');
    var battEl = el.querySelector('#readerBattGlyph');
    var article = document.querySelector('.chapter-content');

    /* ----- 章节内页码（当前页 / 总页数，番茄同款按屏折算） -----
       无限流下一页装好几章，所以页码按「当前章」算，不按整页算。 */
    function updatePos() {
      if (!posEl) return;
      var sc = document.scrollingElement || document.documentElement;
      var viewH = window.innerHeight || sc.clientHeight || 1;
      var y0 = sc.scrollTop || window.scrollY || 0;
      var block = LY.engine && LY.engine.currentBlock ? LY.engine.currentBlock() : null;
      var top = block ? Math.max(0, block.getBoundingClientRect().top + y0) : 0;
      var h = block ? block.getBoundingClientRect().height : sc.scrollHeight;
      var total = Math.max(1, Math.ceil(h / viewH));
      var within = Math.max(0, y0 - top);
      var cur = Math.min(total, Math.floor(within / viewH) + 1);
      posEl.textContent = cur + '/' + total;
      updateRemainTime();
    }

    var posScheduled = false;
    window.addEventListener('scroll', function () {
      if (posScheduled) return;
      posScheduled = true;
      requestAnimationFrame(function () { posScheduled = false; updatePos(); });
    }, { passive: true });

    /* ----- 时间 ----- */
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    function updateClock() {
      var d = new Date();
      clockEl.textContent = pad(d.getHours()) + ':' + pad(d.getMinutes());
    }

    /* ----- 电量（只有 App 内才拿得到，浏览器里留空） ----- */
    function batteryHtml(level, charging) {
      if (typeof level !== 'number' || level < 0) return '';
      var pct = Math.max(0, Math.min(100, level));
      var w = Math.max(1, Math.round(13 * pct / 100));
      return '<span class="batt-shell"><span class="batt-level" style="width:' + w + 'px"></span></span>' +
        '<span class="batt-tip"></span>' +
        (charging ? '<span class="batt-charge">⚡</span>' : '') +
        '<span class="batt-pct">' + pct + '</span>';
    }

    function updateBattery() {
      if (!bridge || typeof bridge.getBattery !== 'function') {
        battEl.innerHTML = '';
        return;
      }
      try {
        var info = JSON.parse(bridge.getBattery() || '{}');
        battEl.innerHTML = batteryHtml(info.level, info.charging);
      } catch (e) {
        battEl.innerHTML = '';
      }
    }

    updatePos();
    updateClock();
    updateBattery();
    window.addEventListener('resize', updatePos);
    setInterval(updateClock, 15000);
    setInterval(updateBattery, 60000);

    if (canImmersive) {
      bridge.setImmersive(true);
      // 标记沉浸：壳已为挖孔留好顶部空间，正文不再重复叠加安全区
      document.body.classList.add('app-immersive');
    }
  }

  /* ===== FONT SIZE ===== */

  function applyFontSize(size) {
    document.documentElement.setAttribute('data-fontsize', size);
    state.fontSize = size;
    localStorage.setItem('reader-fontsize', size);
    var el = document.getElementById('fontSizeLabel');
    if (el) el.textContent = fontSizeLabels[size] || '大';
  }

  window.changeFontSize = function(dir) {
    var idx = fontSizes.indexOf(state.fontSize);
    if (idx === -1) idx = 2;
    idx += dir;
    if (idx < 0) idx = 0;
    if (idx >= fontSizes.length) idx = fontSizes.length - 1;
    keepPositionWhile(function() { applyFontSize(fontSizes[idx]); });
  };

  var ready = false;

  function keepPositionWhile(fn) {
    var anchor = ready ? getCurrentAnchor() : null;
    fn();
    if (!anchor) return;
    requestAnimationFrame(function() {
      scrollToAnchor(anchor);
      saveProgress(undefined, true);
    });
  }

  var KAI_FAMILY = 'LinyuanKai';
  /* 兜底片：GB2312 一级字里主片没覆盖的部分。只在缺字时由浏览器按需下载，
     不主动 load()/check() —— 它存在的意义就是「平常永远用不到」。 */
  var KAI_REST_FAMILY = 'LinyuanKaiRest';

  var kaiLoading = false;

  var SYSTEM_FONT_METHODS = ['getSystemFontFamily', 'getSystemFontFamilyName', 'getSystemFont'];

  var systemFontName = null;

  var systemFontBridge = null;   /* null=未探测，false=壳里一个方法都没有 */

  var systemFontRaw = '';        /* 壳返回的原文，提示语里回显，便于反馈问题 */

  var fontAvailCache = {};

  var SYSTEM_STACK = 'sans-serif,system-ui';

  /* 这些是 CSS 通用族名 / 占位词，不是某个具体字体。壳返回它们说明
     「只知道是默认无衬线，叫不出名字」—— 不是错误，只是没有信息量。 */
  var GENERIC_FAMILIES = { 'sans-serif': 1, 'system-ui': 1, 'default': 1, 'serif': 1, 'monospace': 1, 'none': 1, 'null': 1, 'undefined': 1 };

  function isGenericFamily(s) {
    return !!s && Object.prototype.hasOwnProperty.call(GENERIC_FAMILIES, String(s).toLowerCase());
  }

  function looksLikeFontName(s) {
    if (!s) return false;
    if (s.length > 60) return false;
    if (/[@{};<>]/.test(s)) return false;
    if (/android\.|Typeface/i.test(s)) return false;
    if (isGenericFamily(s)) return false;
    return true;
  }

  var HEITI_STACK = '"Noto Sans CJK SC","Source Han Sans SC","PingFang SC","Microsoft YaHei","Noto Sans SC",sans-serif';

  var fontSigCache = {};

  function fontSignature(family) {
    if (Object.prototype.hasOwnProperty.call(fontSigCache, family)) return fontSigCache[family];
    var sig = null;
    try {
      var canvas = document.createElement('canvas');
      var ctx = canvas.getContext && canvas.getContext('2d');
      if (ctx) {
        var sample = '临渊羡鱼永';
        var w = 220, h = 90;
        canvas.width = w; canvas.height = h;
        ctx.clearRect(0, 0, w, h);
        ctx.font = '48px ' + family;
        ctx.textBaseline = 'alphabetic';
        ctx.fillStyle = '#000';
        ctx.fillText(sample, 6, 62);
        var d = ctx.getImageData(0, 0, w, h).data;
        var s = 0;
        for (var i = 3; i < d.length; i += 4) s = (s * 33 + d[i]) | 0;
        sig = s;
      }
    } catch (e) {
      sig = null;
    }
    fontSigCache[family] = sig;
    return sig;
  }

  function fontAvailable(name) {
    if (!name) return false;
    if (Object.prototype.hasOwnProperty.call(fontAvailCache, name)) return fontAvailCache[name];
    var a = fontSignature('"' + name + '",monospace');
    var b = fontSignature('monospace');
    var ok = (a !== null && b !== null) ? a !== b : false;
    fontAvailCache[name] = ok;
    return ok;
  }

  function systemLooksSameAsHeiti() {
    var a = fontSignature(SYSTEM_STACK);
    var b = fontSignature(HEITI_STACK);
    return a !== null && b !== null && a === b;
  }

  function detectSystemFontName() {
    if (systemFontName !== null) return systemFontName;
    systemFontName = '';
    systemFontBridge = false;
    try {
      var bridge = window.LinyuanApp;
      if (bridge) {
        for (var i = 0; i < SYSTEM_FONT_METHODS.length; i++) {
          var key = SYSTEM_FONT_METHODS[i];
          if (typeof bridge[key] !== 'function') continue;
          systemFontBridge = true;
          var out = '';
          try { out = String(bridge[key]() || ''); } catch (e) { out = ''; }
          // 去掉引号并压掉多余空白，避免拼进 CSS 时把字体栈写坏
          out = out.replace(/["']/g, '').replace(/\s+/g, ' ').trim();
          if (!systemFontRaw && out) systemFontRaw = out;
          if (looksLikeFontName(out)) { systemFontName = out; break; }
        }
      }
    } catch (e) {
      systemFontName = '';
    }
    return systemFontName;
  }

  /* 字体落在每篇正文上（不是 :root），所以新接上来的章要单独补一次 */
  function applyFontTo(root) {
    var stack = fontStackFor(state.fontFamily);
    var isKai = state.fontFamily === 'kai';
    var weight = isKai ? '400' : '410';
    (root || document).querySelectorAll('.chapter-content').forEach(function (el) {
      el.style.fontFamily = stack;
      el.style.setProperty('--reader-weight', weight);
      el.style.setProperty('--reader-bold', isKai ? '0' : '1');
    });
  }

  function fontStackFor(family) {
    if (family === 'kai') {
      return '"' + KAI_FAMILY + '","' + KAI_REST_FAMILY + '","Kaiti SC","STKaiti","KaiTi","楷体","Noto Serif CJK SC",serif';
    }
    if (family === 'system') {
      var name = detectSystemFontName();
      return (name && fontAvailable(name)) ? '"' + name + '",system-ui,sans-serif' : SYSTEM_STACK;
    }
    if (family === 'custom') {
      /* 导入的字体多半是完整的中文 TTF，但万一是残缺的子集，后面的黑体栈兜住缺字 */
      return '"' + USER_FAMILY + '",' + HEITI_STACK;
    }
    return HEITI_STACK;
  }

  /* 楷体按需加载：第一次选到它才拉 woff2，避免没用的人白付流量 */

  function ensureKaiLoaded() {
    if (!document.fonts || !document.fonts.load) return;
    try {
      if (document.fonts.check('16px ' + KAI_FAMILY, '临渊羡鱼')) return;
    } catch (e) { /* 忽略，继续走加载 */ }
    if (kaiLoading) return;
    kaiLoading = true;
    showToast('正在加载楷体…');
    document.fonts.load('16px ' + KAI_FAMILY, '临渊羡鱼').then(function () {
      kaiLoading = false;
    }, function () {
      kaiLoading = false;
    });
  }

  function fontHintText() {
    if (state.fontFamily === 'custom') return userFontName ? '已用导入的字体：' + userFontName : '';
    if (state.fontFamily !== 'system') return '';
    var name = detectSystemFontName();
    if (name) {
      if (!fontAvailable(name)) return '手机给的名字（' + name + '）网页里没有，已用默认黑体';
      if (systemLooksSameAsHeiti()) return '手机当前字体与「黑体」相同，看起来不会变';
      return '已跟随系统字体：' + name;
    }
    if (!systemLooksSameAsHeiti()) return '已用上手机当前字体';
    if (systemFontBridge === false) return '当前 App 版本读不到手机字体，已用默认黑体';
    if (isGenericFamily(systemFontRaw)) return '手机只给了通用字体名（' + systemFontRaw + '），网页用默认黑体，主题字体进不来';
    if (systemFontRaw) return '手机给的字体名不可用（' + systemFontRaw + '），已用默认黑体';
    return '手机没有提供字体名，已用默认黑体';
  }

  function idbFontOpen() {
    return new Promise(function (res, rej) {
      if (!window.indexedDB) { rej(new Error('no-idb')); return; }
      var req = indexedDB.open(FONT_DB, 1);
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(FONT_STORE)) db.createObjectStore(FONT_STORE);
      };
      req.onsuccess = function () { res(req.result); };
      req.onerror = function () { rej(req.error || new Error('idb-open')); };
      req.onblocked = function () { rej(new Error('idb-blocked')); };
    });
  }

  /* 三个操作共用的骨架：开库 → 一个事务 → 关库。失败一律 reject，
     调用方决定是提示还是静默降级（隐私模式下 IDB 可能整个不可用）。 */

  function idbFontRun(mode, fn) {
    return idbFontOpen().then(function (db) {
      return new Promise(function (res, rej) {
        var out = null;
        var tx;
        try {
          tx = db.transaction(FONT_STORE, mode);
          fn(tx.objectStore(FONT_STORE), function (v) { out = v; });
        } catch (e) {
          try { db.close(); } catch (e2) {}
          rej(e);
          return;
        }
        tx.oncomplete = function () { try { db.close(); } catch (e) {} res(out); };
        tx.onabort = tx.onerror = function () {
          try { db.close(); } catch (e) {}
          rej(tx.error || new Error('idb-' + mode));
        };
      });
    });
  }

  function idbFontPut(rec) {
    return idbFontRun('readwrite', function (store) { store.put(rec, FONT_REC); });
  }

  function idbFontGet() {
    return idbFontRun('readonly', function (store, keep) {
      var req = store.get(FONT_REC);
      req.onsuccess = function () { keep(req.result || null); };
    });
  }

  function idbFontDel() {
    return idbFontRun('readwrite', function (store) { store['delete'](FONT_REC); });
  }

  function readFileBuffer(file) {
    /* 老 WebView 没有 Blob.arrayBuffer()，退到 FileReader */
    if (file.arrayBuffer) return file.arrayBuffer();
    return new Promise(function (res, rej) {
      var fr = new FileReader();
      fr.onload = function () { res(fr.result); };
      fr.onerror = function () { rej(fr.error || new Error('read')); };
      fr.readAsArrayBuffer(file);
    });
  }

  function isFontFile(file) {
    var n = String(file.name || '').toLowerCase();
    if (/\.(ttf|otf|woff2?|ttc)$/.test(n)) return true;
    var t = String(file.type || '');
    return /^font\//.test(t) || /^application\/(x-)?font/.test(t);
  }

  /* 装上字体并（可选）落盘。返回是否真的存住了 —— 隐私模式 / 配额不足时
     字体本次能用，但下次打开就没了，这一点必须让读者知道。 */

  function installUserFont(buffer, name, persist) {
    if (!window.FontFace || !document.fonts || !document.fonts.add) {
      return Promise.reject(new Error('no-fontface'));
    }
    var face = new FontFace(USER_FAMILY, buffer);
    var loaded = face.load();
    return (loaded && loaded.then ? loaded : Promise.resolve(face)).then(function () {
      /* 换字体时先把上一张字面注销掉，否则同名 FontFace 会叠着占内存 */
      if (userFontFace && document.fonts['delete']) {
        try { document.fonts['delete'](userFontFace); } catch (e) {}
      }
      document.fonts.add(face);
      userFontFace = face;
      userFontName = name || '自定义';
      try { localStorage.setItem(USER_FONT_KEY, userFontName); } catch (e) {}
      if (persist === false) return true;
      return idbFontPut({ name: userFontName, data: buffer, at: Date.now() })
        .then(function () { return true; }, function () { return false; });
    });
  }

  function onFontFileChosen(ev) {
    var input = ev.target;
    var file = input && input.files && input.files[0];
    /* 清空 value，否则选同一个文件第二次不会触发 change */
    try { input.value = ''; } catch (e) {}
    if (!file) return;
    if (!isFontFile(file)) { showToast('这不是字体文件（要 .ttf / .otf / .woff / .woff2）'); return; }
    if (file.size > USER_FONT_MAX) { showToast('字体文件太大了（超过 24MB）'); return; }
    showToast('正在读取字体…');
    readFileBuffer(file).then(function (buf) {
      return installUserFont(buf, file.name, true);
    }).then(function (saved) {
      applyFontFamily('custom');
      refreshImportRow();
      showToast(saved ? '已换成你导入的字体' : '字体已应用，但没能保存，下次打开要重新导入');
    }, function (err) {
      if (window.console) console.warn('[font] 导入失败', err);
      showToast('这个字体装不上，换一个试试');
    });
  }

  /* 打开章节时把上次导入的字体装回来。记录没了（换设备 / 清过缓存 / 隐私模式）
     就老老实实退回黑体，不能把读者留在一个指向不存在字体的字体栈上。 */

  function loadUserFontIfNeeded() {
    if (state.fontFamily !== 'custom') return Promise.resolve(false);
    if (userFontLoading) return userFontLoading;
    userFontLoading = idbFontGet().then(function (rec) {
      if (!rec || !rec.data) throw new Error('empty');
      return installUserFont(rec.data, rec.name || userFontName, false);
    }).then(function () { return true; }, function () { return false; }).then(function (ok) {
      userFontLoading = null;
      if (ok) {
        applyFontFamily('custom');
      } else {
        try { localStorage.removeItem(USER_FONT_KEY); } catch (e) {}
        userFontName = '';
        applyFontFamily('fzyouhei');
        refreshImportRow();
      }
      return ok;
    });
    return userFontLoading;
  }

  window.pickFontFile = function () {
    if (shellPickerUnsupported()) {
      showToast('这版 App 还不支持选文件，先用手机浏览器打开本站试试');
      return;
    }
    var input = document.getElementById('fontFileInput');
    if (input) input.click();
  };

  window.clearFontFile = function () {
    idbFontDel().then(function () {}, function () {}).then(function () {
      if (userFontFace && document.fonts && document.fonts['delete']) {
        try { document.fonts['delete'](userFontFace); } catch (e) {}
      }
      userFontFace = null;
      userFontName = '';
      try { localStorage.removeItem(USER_FONT_KEY); } catch (e) {}
      if (state.fontFamily === 'custom') applyFontFamily('fzyouhei');
      refreshImportRow();
      showToast('已移除导入的字体');
    });
  };

  function refreshImportRow() {
    var btn = document.getElementById('fontImportBtn');
    var clearBtn = document.getElementById('fontImportClear');
    var has = !!userFontName;
    if (btn) btn.textContent = has ? '更换字体文件' : '导入自己的字体';
    if (clearBtn) clearBtn.style.display = has ? '' : 'none';
    var hint = document.getElementById('fontImportHint');
    if (hint) {
      /* 只在「壳内且这版壳没接文件选择」时亮出来，别去打扰浏览器用户 */
      hint.textContent = shellPickerUnsupported()
        ? 'App 暂不支持选文件（需壳更新到 ' + SHELL_PICKER_MIN + ' 以上）；可先用手机浏览器打开本站导入，注意导入只对当前浏览器生效'
        : '';
      hint.style.display = hint.textContent ? '' : 'none';
    }
  }

  function refreshFontButtons() {
    var wrap = document.getElementById('fontFamilyChoices');
    if (!wrap) return;
    var btns = wrap.querySelectorAll('button[data-font]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('is-on', btns[i].getAttribute('data-font') === state.fontFamily);
    }
  }

  function applyFontFamily(family) {
    /* 老版本存过 'serif'，这里兜底回黑体，避免空字体栈 */
    if (fontFamilies.indexOf(family) < 0) family = 'fzyouhei';
    state.fontFamily = family;
    localStorage.setItem('reader-fontfamily', family);
    applyFontTo();
    if (family === 'kai') ensureKaiLoaded();
    var label = document.getElementById('fontFamilyLabel');
    if (label) label.textContent = fontFamilyLabels[family] || '黑体';
    var hint = document.getElementById('fontFamilyHint');
    if (hint) {
      hint.textContent = fontHintText();
      hint.style.display = hint.textContent ? '' : 'none';
    }
    refreshFontButtons();
  }

  window.setFontFamily = function (family) {
    keepPositionWhile(function() { applyFontFamily(family); });
  };

  /* 保留旧函数名，防止其它地方还有引用 */

  window.toggleFontFamily = function () {
    var idx = CYCLE_FAMILIES.indexOf(state.fontFamily);
    if (idx < 0) idx = 0;
    applyFontFamily(CYCLE_FAMILIES[(idx + 1) % CYCLE_FAMILIES.length]);
  };

  /* ===== 宽屏阅读（≥ 768px 生效；≥ 1024px 且打开时是左目录栏 + 右正文的双栏） ===== */

  /* persist 为 false 时只应用、不写存储。初始化走的是默认值，
     那不是用户的选择，不该替他存下来。 */
  function applyReadWidth(mode, persist) {
    state.readWidth = mode;
    if (persist !== false) localStorage.setItem('reader-readwidth', mode);
    if (mode === 'wide') {
      document.documentElement.setAttribute('data-readwidth', 'wide');
    } else {
      document.documentElement.removeAttribute('data-readwidth');
    }
    var label = document.getElementById('readWidthLabel');
    if (label) label.textContent = mode === 'wide' ? '宽屏阅读 · 开' : '宽屏阅读 · 关';
    syncDualMetrics();
  }

  /* 双栏下，fixed 定位的工具栏、进度线、状态栏、抽屉都要对齐右边的正文栏，
     而正文栏不在窗口正中（左边多出一栏）。这里按实际排版量出正文栏的中线与宽度，
     写成 --dual-cx / --dual-body 两个变量给样式用；不是双栏时清掉。 */
  function syncDualMetrics() {
    var root = document.documentElement;
    var flow = document.querySelector('.reading-wrapper .reading-flow');
    var dual = document.getElementById('readerSide');
    if (!flow || !dual || getComputedStyle(dual).display === 'none') {
      root.style.removeProperty('--dual-cx');
      root.style.removeProperty('--dual-body');
      return;
    }
    var rect = flow.getBoundingClientRect();
    root.style.setProperty('--dual-cx', Math.round(rect.left + rect.width / 2) + 'px');
    root.style.setProperty('--dual-body', Math.round(rect.width) + 'px');
  }

  var dualMetricsQueued = false;

  function queueDualMetrics() {
    if (dualMetricsQueued) return;
    dualMetricsQueued = true;
    requestAnimationFrame(function () { dualMetricsQueued = false; syncDualMetrics(); });
  }

  function syncChoiceButtons(attr, value) {
    var btns = document.querySelectorAll('button[' + attr + ']');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.toggle('is-on', btns[i].getAttribute(attr) === value);
    }
  }

  function applyLineHeight(mode) {
    state.lineHeight = mode;
    localStorage.setItem('reader-lineheight', mode);
    if (mode === 'normal') document.documentElement.removeAttribute('data-lh');
    else document.documentElement.setAttribute('data-lh', mode);
    syncChoiceButtons('data-lh', mode);
  }

  function applyParaGap(mode) {
    state.paraGap = mode;
    localStorage.setItem('reader-paragap', mode);
    if (mode === 'normal') document.documentElement.removeAttribute('data-para');
    else document.documentElement.setAttribute('data-para', mode);
    syncChoiceButtons('data-para', mode);
  }

  window.setLineHeight = function(mode) {
    keepPositionWhile(function () { applyLineHeight(mode); });
  };

  window.setParaGap = function(mode) {
    keepPositionWhile(function () { applyParaGap(mode); });
  };

  window.toggleReadWidth = function() {
    keepPositionWhile(function() {
      applyReadWidth(state.readWidth === 'wide' ? 'normal' : 'wide');
    });
  };

  /* ===== 首次手势提示（仅触屏设备，显示一次） ===== */

  function initSwipeHint() {
    if (!('ontouchstart' in window)) return;
    if (!document.querySelector('.chapter-content')) return;
    if (localStorage.getItem('reader-swipe-hint')) return;
    localStorage.setItem('reader-swipe-hint', '1');
    var hint = document.createElement('div');
    hint.className = 'swipe-hint';
    hint.textContent = '← 轻扫左右，翻章 →';
    document.body.appendChild(hint);
    setTimeout(function() { hint.classList.add('show'); }, 1200);
    setTimeout(function() { hint.classList.remove('show'); }, 5200);
    setTimeout(function() { if (hint.parentNode) hint.parentNode.removeChild(hint); }, 6200);
  }

  /* ===== THEME ===== */

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    state.theme = theme;
    localStorage.setItem('reader-theme', theme);
    recordThemeUse(theme);
    document.querySelectorAll('.theme-circle').forEach(function(el) {
      el.classList.toggle('active', el.dataset.theme === theme);
    });
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.content = { light: '#ffffff', wheat: '#f5efe0', green: '#d5e4d0', dark: '#1c1c1c' }[theme] || '#f5efe0';
    }
    var nightLabel = document.getElementById('nightModeLabel');
    if (nightLabel) nightLabel.textContent = theme === 'dark' ? '日读' : '夜读';
  }

  window.setTheme = function(theme) { applyTheme(theme); };

  window.toggleNightMode = function() {
    applyTheme(state.theme === 'dark' ? 'wheat' : 'dark');
  };

  /* ===== BARS ===== */

  /* 顶部/底部工具栏滑行 0.28s。毛玻璃与半透明纸色等滑到位（300ms）后再挂
     （style.css 的 body.bars-settled）：移动中的 backdrop-filter 每帧都要重新取
     背后的图层做模糊，而只关模糊不补底色又会让正文透出来 —— 所以滑行期间用不透明
     纸色，到位后一次性切成半透明 + 毛玻璃。 */
  var BARS_SETTLE_MS = 300;

  function showBars() {
    state.barsVisible = true;
    var top = document.getElementById('readerTopbar');
    var bot = document.getElementById('readerBottombar');
    if (top) top.classList.add('visible');
    if (bot) bot.classList.add('visible');
    /* 工具栏在场时状态栏让位：底栏正好压在状态栏上，两行字会叠在一起 */
    document.body.classList.add('bars-on');
    document.body.classList.remove('bars-settled');
    clearTimeout(state.barsSettleTimer);
    state.barsSettleTimer = setTimeout(function() {
      if (state.barsVisible) document.body.classList.add('bars-settled');
    }, BARS_SETTLE_MS);
    startAutoClose();
  }

  function hideBars() {
    state.barsVisible = false;
    state.settingsVisible = false;
    stopAutoClose();
    /* 收起时先退回不透明纸色再滑走：半透明 + 毛玻璃只属于「停在那里」的状态 */
    clearTimeout(state.barsSettleTimer);
    document.body.classList.remove('bars-settled');
    var top = document.getElementById('readerTopbar');
    var bot = document.getElementById('readerBottombar');
    if (top) top.classList.remove('visible');
    if (bot) { bot.classList.remove('visible'); bot.classList.remove('settings-open'); }
    document.body.classList.remove('bars-on');
  }

  function startAutoClose() {
    stopAutoClose();
    state.autoCloseTimer = setTimeout(function() { if (state.barsVisible) hideBars(); }, 3000);
  }

  function stopAutoClose() {
    if (state.autoCloseTimer) { clearTimeout(state.autoCloseTimer); state.autoCloseTimer = null; }
  }

  /* ===== TAP AREA (上下滚动) ===== */

  /* ===== TAP AREA（上下翻页 / 中间工具栏） =====
     2026-11-25 起覆盖层不再接收触摸：原先三个透明按钮只盖住 0–18% /
     30–65% / 82–100%，中间两条缝能长按选词，其余位置一按就被吃掉，
     自由选句根本起不来。现在翻页判断落在 document 的 click 上，
     文字层始终能被长按选中；真实链接与按钮也不再需要「转发 click」。 */
  function initTapArea() {
    var tap = document.getElementById('readerTapArea');
    if (!tap) return;
    tap.innerHTML = '<button type="button" class="reader-tap-zone top" aria-label="向上翻页"></button><button type="button" class="reader-tap-zone middle" aria-label="显示工具栏"></button><button type="button" class="reader-tap-zone bottom" aria-label="向下翻页"></button>';
    tap.style.pointerEvents = 'none';

    var SKIP = '#quoteBar, .reader-bottombar, .reader-topbar, .reader-side, .modal-overlay, ' +
      '#readerToast, #readerStatus, .chapter-afterglow a, .chapter-afterglow button, ' +
      'a[href], button, input, label, select, textarea, [role="button"], summary';

    document.addEventListener('click', function(e) {
      /* 选过字的那一下是「收工具条」，不是翻页 */
      if (quotePending || hasTextSelection()) return;
      var target = e.target;
      if (!target || !target.closest) return;
      if (target.closest(SKIP)) return;
      if (!target.closest('.reading-wrapper')) return;

      var vh = window.innerHeight;
      if (e.clientY < vh * 0.18) {
        if (state.barsVisible) hideBars();
        window.scrollBy({ top: -vh * 0.85, behavior: 'smooth' });
      } else if (e.clientY > vh * 0.82) {
        if (state.barsVisible) hideBars();
        window.scrollBy({ top: vh * 0.85, behavior: 'smooth' });
      } else {
        state.barsVisible ? hideBars() : showBars();
      }
    }, false);
  }

  /* ===== SWIPE (左右切章) ===== */

  function initSwipe() {
    var sx = 0, sy = 0, tracking = false;

    document.addEventListener('touchstart', function(e) {
      if (e.touches.length !== 1) return;
      sx = e.touches[0].clientX; sy = e.touches[0].clientY;
      tracking = true;
    }, { passive: true });

    document.addEventListener('touchend', function(e) {
      if (!tracking) return; tracking = false;
      /* 长按选词/拖手柄时手指也会抬起，这一下不能当成左右切章 */
      if (quotePending || hasTextSelection()) return;
      var ex = e.changedTouches[0].clientX, ey = e.changedTouches[0].clientY;
      var dx = ex - sx, dy = ey - sy;
      if (Math.abs(dx) < 40 && Math.abs(dy) < 40) return;

      if (document.getElementById('dirOverlay') && document.getElementById('dirOverlay').classList.contains('visible')) return;
      if (document.getElementById('settingsOverlay') && document.getElementById('settingsOverlay').classList.contains('visible')) return;

      if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 70) {
        if (state.barsVisible) hideBars();
        navigateToChapter(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }

  var swapping = false;

  function chapterFileOf(href) {
    if (!href) return null;
    var clean = String(href).split('#')[0].split('?')[0];
    var name = clean.substring(clean.lastIndexOf('/') + 1);
    var list = window.CHAPTERS || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].file === name) return name;
    }
    return null;
  }

  function chapterIndex(file) {
    var list = window.CHAPTERS || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].file === file) return i;
    }
    return -1;
  }

  function syncChapterChrome(file) {
    var list = window.CHAPTERS || [];
    var idx = chapterIndex(file);
    var chapter = list[idx] || {};
    var prev = list[idx - 1];
    var next = list[idx + 1];

    var nameEl = document.querySelector('.reader-topbar .chapter-name');
    if (nameEl && chapter.title) nameEl.textContent = chapter.title;

    var prevEl = document.querySelector('.reader-bottombar .prev-ch');
    var nextEl = document.querySelector('.reader-bottombar .next-ch');
    if (prevEl) prevEl.setAttribute('href', prev ? prev.file : '#');
    if (nextEl) nextEl.setAttribute('href', next ? next.file : '#');

    var dir = document.getElementById('dirOverlay');
    if (dir && dir.classList.contains('visible')) populateDirectory();
  }

  var chapterDocs = {};

  function fetchChapterDoc(file) {
    if (chapterDocs[file]) return chapterDocs[file];
    var url = new URL(file, window.location.href).href;
    chapterDocs[file] = fetch(url, { credentials: 'same-origin' })
      .then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(function (text) {
        return new DOMParser().parseFromString(text, 'text/html');
      })
      .catch(function (err) {
        delete chapterDocs[file];   /* 失败不缓存，下次滚动再试 */
        throw err;
      });
    return chapterDocs[file];
  }

  function swapTo(file, hash, after) {
    if (!file || swapping) return false;
    if (file === getCurrentFileName()) return false;

    swapping = true;
    var url = new URL(file, window.location.href).href;

    fetchChapterDoc(file)
      .then(function (doc) {
        var nextContent = doc.querySelector('.chapter-content');
        if (!nextContent) throw new Error('章节内容缺失');
        var nextGlow = doc.querySelector('.chapter-afterglow');

        /* 先把「读到哪了」写回旧章（force：跳过节流） */
        saveProgress(undefined, true);

        var curContent = document.querySelector('.chapter-content');
        var section = curContent && curContent.closest ? curContent.closest('.chapter-block') : null;
        curContent.parentNode.replaceChild(document.importNode(nextContent, true), curContent);
        if (section) section.setAttribute('data-file', file);
        var curGlow = document.querySelector('.chapter-afterglow');
        if (curGlow && nextGlow) {
          curGlow.parentNode.replaceChild(document.importNode(nextGlow, true), curGlow);
        }

        /* URL 与章节 id 必须一起换：id 落后一章，进度就还写在上一章名下 */
        try { history.replaceState(null, '', url); } catch (err) { /* 非 http 环境 */ }
        LY.store.setChapterId(file);

        if (doc.title) document.title = doc.title;
        var nextDesc = doc.querySelector('meta[name="description"]');
        var myDesc = document.querySelector('meta[name="description"]');
        if (nextDesc && myDesc) myDesc.setAttribute('content', nextDesc.getAttribute('content') || '');

        syncChapterChrome(file);
        decorateParagraphs();

        /* 先把收束卡定下来，再恢复位置：它也是块高的一部分，
           后加会让「块内比例」对应的位置往下挪一截 */
        syncCoda();

        /* 回到这一章上次读到的位置；没读过就停在章首 */
        window.scrollTo(0, 0);
        if (LY.engine.resetUserScroll) LY.engine.resetUserScroll();
        restoreProgress();

        if (hash) {
          var target = document.getElementById(hash);
          if (target) target.scrollIntoView();
        }
        LY.store.recordFootprints();
        /* 换章完成（含 restoreProgress 的首次落位）之后才回调：搜索要在这一刻
           才能拿到新块的段落去上高亮。现有调用点只传两个参数，行为不变。 */
        if (after) after(blockByFile(file));
      })
      .catch(function () {
        /* 兜底：整页跳转。慢一点，但这一章一定能读到 */
        window.location.href = url + (hash ? '#' + hash : '');
      })
      .then(function () { swapping = false; });

    return true;
  }

  var flowAppending = {};
  var flowPrepending = {};
  var APPEND_AHEAD = 900;      /* 距页底多近开始往下接 */
  var PREPEND_AHEAD = 240;     /* 距页顶多近、且确实在往上滑，就开始往上接 */
  var PREFETCH_AHEAD = 2600;   /* 更早先把 HTML 取回来，接的时候不等待 */

  /* 关掉即回到「一次只装一章」：章节页本身仍然可用，只是不再自动续 */
  function flowEnabled() {
    return !!(LY.flags && LY.flags.isOn) ? LY.flags.isOn('infiniteScroll') !== false : true;
  }

  function flowRoot() {
    var flow = document.getElementById('readingFlow');
    if (flow) return flow;
    var first = document.querySelector('.chapter-content');
    if (!first) return null;
    /* 旧页面（正文没包 chapter-block）：现场收进一个块，后续逻辑才统一 */
    flow = document.createElement('div');
    flow.id = 'readingFlow';
    flow.className = 'reading-flow';
    first.parentNode.insertBefore(flow, first);
    var section = document.createElement('section');
    section.className = 'chapter-block';
    section.setAttribute('data-file', getCurrentFileName());
    flow.appendChild(section);
    section.appendChild(first);
    var glow = document.querySelector('.chapter-afterglow');
    if (glow) section.appendChild(glow);
    return flow;
  }

  function blockByFile(file) {
    var list = document.querySelectorAll('.chapter-block');
    for (var i = 0; i < list.length; i++) {
      if (list[i].getAttribute('data-file') === file) return list[i];
    }
    return null;
  }

  function lastBlockFile() {
    var list = document.querySelectorAll('.chapter-block');
    var last = list[list.length - 1];
    return last ? last.getAttribute('data-file') : getCurrentFileName();
  }

  function nextFileOf(file) {
    var list = window.CHAPTERS || [];
    var next = list[chapterIndex(file) + 1];
    return next ? next.file : '';
  }

  function prevFileOf(file) {
    var list = window.CHAPTERS || [];
    var i = chapterIndex(file);
    return i > 0 ? list[i - 1].file : '';
  }

  function firstBlockFile() {
    var list = document.querySelectorAll('.chapter-block');
    var first = list[0];
    return first ? first.getAttribute('data-file') : getCurrentFileName();
  }

  function scrollToBlock(block) {
    if (!block) return;
    /* 这是读者明确要去的地方：告诉 engine「他已经动了」，
       否则启动时那套「恢复到上次位置」的重试会把人往回拽。 */
    markUserScroll();
    var jump = function() {
      var top = window.scrollY + block.getBoundingClientRect().top;
      window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
    };
    jump();
    /* 刚插入的块，第一次量到的高度可能还没算上字体/图片的最终排版，
       下一帧再落一次位，避免停在章首往下几百像素的地方。 */
    requestAnimationFrame(jump);
  }

  /* 取回来的整章 → 一个可插入的章节块。上下接续共用这一步，
     免得「往下接」和「往上接」各写一份、各自跑偏。 */
  function buildSection(doc, file) {
    var content = doc.querySelector('.chapter-content');
    if (!content) throw new Error('章节内容缺失');
    var glow = doc.querySelector('.chapter-afterglow');

    var section = document.createElement('section');
    section.className = 'chapter-block';
    section.setAttribute('data-file', file);
    section.appendChild(document.importNode(content, true));
    if (glow) section.appendChild(document.importNode(glow, true));

    /* 新块也要吃到阅读辅助与自定义字体，否则翻过接缝字体就变回去了。
       decorateParagraphs 必须放在 renderContentDecorations 之后：
       后者会用快照重写 innerHTML，早标等于白标。 */
    captureContent(section);
    renderContentDecorations(section);
    applyFontTo(section);
    decorateParagraphs(section);
    return section;
  }

  var NUDGE_KEY = 'reader-nudge';        /* { count, at } 本机记账，全书一个，不按章记 */
  var FINISHED_KEY = 'reader-finished';  /* { at, chapters } 读完的标记 */
  var AUTHOR_QQ = '';

  function qqTarget() {
    if (!AUTHOR_QQ) return 'mqq://';
    return 'mqqwpa://im/chat?chat_type=wpa&uin=' + encodeURIComponent(AUTHOR_QQ)
      + '&version=1&src_type=web&web_src=oicqzone';
  }

  var NUDGE_API = 'https://abacus.jasoncameron.dev';
  var NUDGE_NS = 'zephyrw.site';
  var NUDGE_REMOTE_KEY = 'linyuan-nudge';
  var nudgeCache = { value: null, at: 0, pending: null };

  function nudgeApi(action) {
    return NUDGE_API + '/' + action + '/' + NUDGE_NS + '/' + NUDGE_REMOTE_KEY;
  }

  function fetchJSON(url, ms) {
    var opt = { cache: 'no-store' };
    if (typeof AbortController === 'function') {
      var ctrl = new AbortController();
      opt.signal = ctrl.signal;
      setTimeout(function () { ctrl.abort(); }, ms || 4000);
    }
    return fetch(url, opt).then(function (res) {
      /* 计数器还没被创建过时 /get 返回 404，那是 0，不是错误 */
      if (res.status === 404) return { value: 0 };
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.json();
    });
  }

  /* 一分钟内不重复拉：切章会重建收束卡，但不该每次都打一次接口 */
  function loadNudgeTotal() {
    if (nudgeCache.pending) return nudgeCache.pending;
    if (nudgeCache.value !== null && Date.now() - nudgeCache.at < 60000) {
      return Promise.resolve(nudgeCache.value);
    }
    nudgeCache.pending = fetchJSON(nudgeApi('get'), 3500).then(function (data) {
      nudgeCache.value = data && typeof data.value === 'number' ? data.value : 0;
      nudgeCache.at = Date.now();
      nudgeCache.pending = null;
      return nudgeCache.value;
    }).catch(function () {
      nudgeCache.pending = null;
      return null;   /* 拿不到就没有远程数字，按钮照常可用 */
    });
    return nudgeCache.pending;
  }

  function lastChapter() {
    var list = window.CHAPTERS || [];
    return list.length ? list[list.length - 1] : null;
  }

  function formatWords(n) {
    return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /* 2026-10-25 → 今天 / 昨天 / 10月25日；跨年才带年份。
     只认完整 YYYY-MM-DD，别的格式（或没填）就当成「没有更新日期」，不显示那一行。 */
  function formatUpdated(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return '';
    var y = +m[1], mo = +m[2], d = +m[3];
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var diff = Math.round((today - new Date(y, mo - 1, d)) / 86400000);
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (y === now.getFullYear()) return mo + '月' + d + '日';
    return y + '年' + mo + '月' + d + '日';
  }

  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      if (!raw) return fallback;
      var v = JSON.parse(raw);
      return v && typeof v === 'object' ? v : fallback;
    } catch (err) { return fallback; }
  }

  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { /* 无痕模式 */ }
  }

  function buildCoda(last) {
    var list = window.CHAPTERS || [];
    var total = list.reduce(function (n, c) { return n + (c.words || 0); }, 0);
    var updated = formatUpdated(last.updated);
    var nudge = readJSON(NUDGE_KEY, { count: 0, at: 0 });
    var nudged = nudge.count > 0;

    var box = document.createElement('div');
    box.className = 'chapter-coda';
    box.innerHTML =
      '<div class="coda-mark" aria-hidden="true">' +
        '<span class="coda-rule"></span>' +
        '<svg class="coda-leaf" viewBox="0 0 24 24" aria-hidden="true">' +
          '<path d="M12 2.6c3.7 3.4 5.7 6.8 5.7 10.2 0 3.9-2.5 6.7-5.7 8.4-3.2-1.7-5.7-4.5-5.7-8.4 0-3.4 2-6.8 5.7-10.2z" fill="currentColor" opacity="0.55"/>' +
          '<path d="M12 5.4v15.2" stroke="currentColor" stroke-width="0.9" opacity="0.75" fill="none"/>' +
        '</svg>' +
        '<span class="coda-rule"></span>' +
      '</div>' +
      '<p class="coda-count">全书 ' + list.length + ' 章 · ' + formatWords(total) + ' 字</p>' +
      (updated ? '<p class="coda-updated">最近更新 · <em>' + updated + '</em></p>' : '') +
      '<div class="coda-actions">' +
        '<button type="button" class="coda-nudge' + (nudged ? ' is-done' : '') + '">' +
          (nudged ? '催更 · 第 ' + nudge.count + ' 次' : '催更') +
        '</button>' +
        '<a class="coda-back" href="index.html">读完了 · 回目录</a>' +
      '</div>' +
      '<p class="coda-foot">等得着急，也可以<a class="coda-say" href="' + qqTarget() + '">写给作者 →</a></p>';

    var btn = box.querySelector('.coda-nudge');
    var localN = nudge.count || 0;

    /* 文案只有一个来源：有远程总数就显示总数，没有才退回本机次数。
       「共 N 次」是全站累加，「第 N 次」是你自己在本机点的第几次 —— 两个说法别混。 */
    function paint(remote, done) {
      if (typeof remote === 'number' && remote > 0) {
        btn.textContent = (done ? '已催 · 共 ' : '催更 · 共 ') + remote + ' 次';
      } else if (done && localN > 0) {
        btn.textContent = '已催 · 第 ' + localN + ' 次';
      } else {
        btn.textContent = '催更';
      }
    }
    paint(nudgeCache.value, nudged);

    loadNudgeTotal().then(function (total) {
      if (total === null) return;
      paint(total, readJSON(NUDGE_KEY, { count: 0 }).count > 0);
    });

    btn.addEventListener('click', function () {
      /* 先记本机：网络再怎么差，这一下都得有回应 */
      var rec = readJSON(NUDGE_KEY, { count: 0, at: 0 });
      rec.count = (rec.count || 0) + 1;
      rec.at = Date.now();
      writeJSON(NUDGE_KEY, rec);
      localN = rec.count;
      btn.classList.add('is-done');
      paint(nudgeCache.value, true);
      showToast('催更 +1');

      /* 再往站上累加。失败就不说话，读者已经看到「+1」了 */
      fetchJSON(nudgeApi('hit'), 4000).then(function (data) {
        if (data && typeof data.value === 'number') {
          nudgeCache.value = data.value;
          nudgeCache.at = Date.now();
          paint(data.value, true);
        }
      }).catch(function () { /* 只记本机 */ });
    });

    /* 回目录是普通链接，只顺手记一笔「读完了」——别拦跳转 */
    box.querySelector('.coda-back').addEventListener('click', function () {
      writeJSON(FINISHED_KEY, { at: Date.now(), chapters: list.length });
    });

    var say = box.querySelector('.coda-say');
    say.addEventListener('click', function (e) {
      e.preventDefault();
      var leftPage = false;
      var mark = function () { leftPage = true; };
      window.addEventListener('blur', mark, { once: true });
      document.addEventListener('visibilitychange', function () {
        if (document.hidden) leftPage = true;
      }, { once: true });

      copyText('你的读者求加更！').catch(function () {});

      var relay = document.createElement('iframe');
      relay.style.cssText = 'position:absolute;width:0;height:0;border:0;opacity:0;pointer-events:none';
      relay.src = qqTarget();
      document.body.appendChild(relay);
      setTimeout(function () {
        if (relay.parentNode) relay.parentNode.removeChild(relay);
      }, 1500);

      setTimeout(function () {
        if (!leftPage) showToast('文案已复制 · 到 QQ 里粘贴');
      }, 1600);
    });

    return box;
  }

  function syncCoda() {
    /* 先摘掉所有旧的：换章、往回接块、改链尾都会让「最后一章」换人 */
    Array.prototype.slice.call(document.querySelectorAll('.chapter-coda')).forEach(function (n) {
      if (n.parentNode) n.parentNode.removeChild(n);
    });

    var last = lastChapter();
    if (!last) return;

    var blocks = Array.prototype.slice.call(document.querySelectorAll('.chapter-block'));
    var anchor = null;

    if (blocks.length) {
      var tail = blocks[blocks.length - 1];
      /* 链尾还不是最后一章：读者没读到底，不该出现「读完了」 */
      if (tail.getAttribute('data-file') !== last.file) return;
      anchor = tail.lastElementChild || tail;
    } else {
      if (getCurrentFileName() !== last.file) return;
      anchor = document.querySelector('.chapter-afterglow') || document.querySelector('.chapter-content');
    }
    if (!anchor || !anchor.parentNode) return;

    anchor.parentNode.insertBefore(buildCoda(last), anchor.nextSibling);
  }

  function appendNext(then) {
    if (!flowEnabled()) return false;
    var file = nextFileOf(lastBlockFile());
    if (!file || blockByFile(file)) return false;
    if (flowAppending[file]) {
      if (then) setTimeout(function() { var b = blockByFile(file); if (b) then(b); }, 400);
      return true;
    }

    flowAppending[file] = true;
    fetchChapterDoc(file).then(function (doc) {
      var flow = flowRoot();
      if (!flow) throw new Error('没有阅读流容器');
      var section = buildSection(doc, file);
      flow.appendChild(section);
      delete flowAppending[file];
      syncCoda();   /* 接上的就是最后一章时，收束卡得跟着出现 */
      if (then) then(section);
    }).catch(function () {
      /* 接不上就安静收场，等下一次滚动重试。
         绝不整页跳走：读者正在读的地方不能因为网络抖一下而丢掉。 */
      delete flowAppending[file];
      delete chapterDocs[file];
    });

    return true;
  }

  function prependPrev(settle) {
    if (!flowEnabled()) return false;
    var file = prevFileOf(firstBlockFile());
    if (!file || blockByFile(file)) return false;
    if (flowPrepending[file]) {
      if (settle) setTimeout(function() { var b = blockByFile(file); if (b) settle(b); }, 400);
      return true;
    }

    flowPrepending[file] = true;
    fetchChapterDoc(file).then(function (doc) {
      var flow = flowRoot();
      if (!flow) throw new Error('没有阅读流容器');

      /* 锚：现在正在读的那一块（插之前是第一个） */
      var anchor = document.querySelector('.chapter-block');
      var beforeTop = anchor ? anchor.getBoundingClientRect().top : 0;

      var section = buildSection(doc, file);
      flow.insertBefore(section, flow.firstChild);

      if (settle) {
        /* 明确要去那一章（键盘 ← / 目录 / 底部「上一章」）：让调用方落位，
           这里不能再补一次滚动，否则两次滚动会打架、人被带过头。 */
        settle(section);
      } else if (anchor) {
        var shift = function() {
          var delta = anchor.getBoundingClientRect().top - beforeTop;
          if (Math.abs(delta) > 0.5) window.scrollBy(0, delta);
        };
        shift();
        /* 字体度量、图片撑开都会在下一帧才定稿，再补一次 */
        requestAnimationFrame(shift);
        setTimeout(shift, 160);
      }

      delete flowPrepending[file];
    }).catch(function () {
      delete flowPrepending[file];
      delete chapterDocs[file];
    });

    return true;
  }

  function initFlow() {
    if (!document.querySelector('.chapter-content')) return;

    var scheduled = false;
    var lastY = window.scrollY;
    var lastUpGesture = 0;
    var touchY = 0;

    window.addEventListener('wheel', function (e) {
      if (e.deltaY < 0) lastUpGesture = Date.now();
    }, { passive: true });

    window.addEventListener('touchstart', function (e) {
      if (e.touches.length === 1) touchY = e.touches[0].clientY;
    }, { passive: true });

    window.addEventListener('touchmove', function (e) {
      if (e.touches.length !== 1) return;
      var cy = e.touches[0].clientY;
      if (cy > touchY + 1) lastUpGesture = Date.now();   /* 手指往下拖 = 内容往上走 */
      touchY = cy;
    }, { passive: true });

    document.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowUp' || e.key === 'PageUp') lastUpGesture = Date.now();
    });

    window.addEventListener('scroll', function () {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(function () {
        scheduled = false;
        if (!flowEnabled()) return;

        var y = window.scrollY;
        /* 只认「真的往上滑」：打开页面时恢复位置也是滚动，但那是往下跳，
           不能因为恰好落在章首就把上一章加载进来。 */
        var goingUp = y < lastY - 2;
        lastY = y;

        if (goingUp && y < PREPEND_AHEAD && Date.now() - lastUpGesture < 900 &&
            prevFileOf(firstBlockFile())) {
          prependPrev();
        }

        var remain = document.documentElement.scrollHeight - (y + window.innerHeight);
        if (remain >= PREFETCH_AHEAD) return;
        var next = nextFileOf(lastBlockFile());
        if (!next) return;
        if (remain < APPEND_AHEAD) appendNext();
        else if (!chapterDocs[next]) fetchChapterDoc(next).catch(function () {});
      });
    }, { passive: true });

    /* 首屏就装得下整章（短章 or 超高屏）：不用等滚动。
       隔一帧再看 scrollHeight —— 刚 init 时它可能还没算出来，会误判成「很短」。 */
    requestAnimationFrame(function () {
      var remain = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
      if (remain < APPEND_AHEAD) appendNext();
    });
  }

  /* engine 的探测线跨进新块时回调：把「当前章」同步到 URL、标题、顶栏、上下章链接。
     只动界面以外的东西，绝不碰滚动位置 —— 读者正在往下读，不能把他拽回去。 */
  function onChapterEntered(file) {
    try { history.replaceState(null, '', new URL(file, window.location.href).href); } catch (err) { /* 非 http 环境 */ }

    var list = window.CHAPTERS || [];
    var chapter = list[chapterIndex(file)] || {};
    if (chapter.title) document.title = chapter.title;

    syncChapterChrome(file);
    LY.store.recordFootprints();
  }

  /** 换到某一章。after(block) 在该章真的就位之后回调 —— 搜索要靠它拿到新块去上高亮。
   *  现有调用点（initChapterSwap 等）只传两个参数，行为一字不变。 */
  function goToChapter(file, hash, after) {
    if (!file) return false;
    var block = blockByFile(file);
    if (block) {
      var target = hash ? document.getElementById(hash) : null;
      if (target) target.scrollIntoView({ block: 'center' });
      else scrollToBlock(block);
      if (after) after(block);
      return true;
    }
    /* 正好是链条末尾的下一章：接上并过去，而不是换页 */
    if (flowEnabled() && file === nextFileOf(lastBlockFile())) {
      appendNext(function (section) { scrollToBlock(section); if (after) after(section); });
      return true;
    }
    /* 正好是链条开头的上一章：插到上方再过去 */
    if (flowEnabled() && file === prevFileOf(firstBlockFile())) {
      prependPrev(function (section) { scrollToBlock(section); if (after) after(section); });
      return true;
    }
    /* 不在链条里：单块时用换章不换页（无白屏）；多块时整页跳转，链条重建 */
    if (document.querySelectorAll('.chapter-block').length <= 1) return swapTo(file, hash, after);
    window.location.href = new URL(file, window.location.href).href + (hash ? '#' + hash : '');
    return true;
  }

  function navigateToChapter(dir) {
    var list = window.CHAPTERS || [];
    var target = list[chapterIndex(getCurrentFileName()) + (dir > 0 ? 1 : -1)];
    if (!target) {
      showToast(dir > 0 ? '已经是最后一章' : '这是第一章');
      return;
    }
    var block = blockByFile(target.file);
    if (block) { scrollToBlock(block); return; }
    /* 往下是「接下一章」，往上是「把上一章插到上方」，接上之后落位到那一章开头 */
    if (dir > 0) { appendNext(function (section) { scrollToBlock(section); }); return; }
    prependPrev(function (section) { scrollToBlock(section); });
  }

  function initChapterSwap() {
    document.addEventListener('click', function(e) {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a || a.target === '_blank') return;

      var href = a.getAttribute('href') || '';
      var isQuote = a.classList.contains('quote-action');
      var file = chapterFileOf(href);

      /* 同一章的摘句链接：浏览器原生锚点跳转就够，只需要把面板收起来，
         否则面板正好盖住刚落位的那一段。 */
      if (isQuote && (!file || file === getCurrentFileName())) {
        if (typeof closeQuotes === 'function') closeQuotes();
        return;
      }
      if (!file || file === getCurrentFileName()) return;

      e.preventDefault();
      e.stopPropagation();

      var hash = href.indexOf('#') >= 0 ? href.split('#')[1] : '';
      if (typeof closeDirectory === 'function') closeDirectory();
      if (isQuote && typeof closeQuotes === 'function') closeQuotes();
      /* 底部工具栏的上一章/下一章也走这里 —— 和键盘、轻扫同一条链路 */
      if (a.classList.contains('next-ch') || a.classList.contains('prev-ch')) {
        navigateToChapter(a.classList.contains('next-ch') ? 1 : -1);
        return;
      }
      if (!goToChapter(file, hash)) window.location.href = href;
    }, true);
  }

  function updateProgressFill(pct) {
    pct = clampProgress(pct);
    var line = document.querySelector('.reading-progress-line');
    var fill = document.getElementById('progressFill');
    if (line) line.style.width = pct + '%';
    if (fill) fill.style.width = pct + '%';
  }

  /* ===== 键盘：Escape 逐层关闭（设置 -> 摘句簿 -> 目录 -> 工具栏） ===== */

  function initModalKeys() {
    document.addEventListener('keydown', function(e) {
      if (e.key !== 'Escape' && e.key !== 'Esc') return;
      var settings = document.getElementById('settingsOverlay');
      var quotes = document.getElementById('quotesOverlay');
      var dir = document.getElementById('dirOverlay');
      var dataOv = document.getElementById('dataOverlay');
      var search = document.getElementById('searchOverlay');
      if (dataOv && dataOv.classList.contains('visible')) { closeDataModal(); }
      else if (search && search.classList.contains('visible')) { closeSearch(); }
      else if (settings && settings.classList.contains('visible')) { closeSettings(); }
      else if (quotes && quotes.classList.contains('visible')) { closeQuotes(); }
      else if (dir && dir.classList.contains('visible')) { closeDirectory(); }
      else if (state.barsVisible) { hideBars(); }
    });
  }

  function anyPanelOpen() {
    var ids = ['settingsOverlay', 'quotesOverlay', 'dirOverlay', 'dataOverlay', 'searchOverlay'];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && el.classList.contains('visible')) return true;
    }
    return false;
  }

  var SHEET_CLOSE_PX = 96;          /* 松手时位移超过 96px → 关 */
  var SHEET_CLOSE_VELOCITY = 0.5;   /* 或者速度超过 0.5px/ms（甩一下）→ 关 */
  var SHEET_LOCK_PX = 6;            /* 起手最小位移：小于它不算拖，click 照常派发 */
  var SHEET_OUT_MS = 220;           /* 松手后滑出去这一段（比 CSS 的 .3s 略快） */
  var SHEET_VELOCITY_IDLE_MS = 120; /* 抬手前手指停住超过这个时长，速度按 0 算 */
  var sheetSettleToken = 0;         /* 打断上一条回弹/滑出的延时清理 */

  function sheetReducedMotion() {
    try {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (e) {
      return false;
    }
  }

  function sheetPanelOf(ov) {
    return ov ? ov.querySelector('.modal-panel') : null;
  }

  /* 清掉拖动/回弹留下的内联 transition 与 transform：不清的话下次打开会带着
     上一手的位移（这是「第二次打开面板时位置不对」的唯一成因） */
  function clearSheetStyles(ov) {
    var panel = sheetPanelOf(ov);
    if (!panel) return;
    panel.style.transition = '';
    panel.style.transform = '';
  }

  var SHEET_IDS = ['dirOverlay', 'quotesOverlay', 'settingsOverlay', 'searchOverlay', 'dataOverlay'];

  /* 面板打开时工具栏要留在原位可点：先把工具栏叫出来，再停掉 3 秒自动收起。
     不这么做的旧行为是 openDirectory/openQuotes/openSearch 里 hideBars()，
     用户点错面板后得先关面板、再点一次工具栏。 */
  function keepBarsForSheet() {
    showBars();
    stopAutoClose();
  }

  /* 从 A 面板直接切到 B 面板：旧的先收，避免两块抽屉叠在一起、body 滚动锁重复。
     关的时候走各自 closeX，保住它们各自的收尾（搜索清命中、数据面板清计时器等）。 */
  function closeOtherSheets(keepId) {
    for (var i = 0; i < SHEET_IDS.length; i++) {
      var id = SHEET_IDS[i];
      if (id === keepId) continue;
      var el = document.getElementById(id);
      if (!el || !el.classList.contains('visible')) continue;
      if (id === 'dirOverlay') closeDirectory();
      else if (id === 'quotesOverlay') closeQuotes();
      else if (id === 'settingsOverlay') closeSettings();
      else if (id === 'searchOverlay') closeSearch();
      else if (id === 'dataOverlay') closeDataModal();
    }
  }

  function openSheet(ov) {
    if (!ov) return;
    closeOtherSheets(ov.id);
    /* 先挂 body 标记：手机上它会让抽屉与工具栏合成一块、工具栏全宽贴底，
       这样两者之间没有缝，正文不会从缝里漏出来（样式见 style.css 的 body.sheet-open）。 */
    document.body.classList.add('sheet-open');
    /* 抽屉底边停在工具栏上方。用实测高度而不是写死 px：字号/横屏/安全区变了也不会压住工具栏。
       手机端零间距（直接坐在工具栏上）；桌面端工具栏仍是悬浮的，留 12px 呼吸缝 + 自身 bottom:10px。 */
    var bar = document.getElementById('readerBottombar');
    if (bar) {
      var gap = Math.round(bar.getBoundingClientRect().height) +
        (window.matchMedia && window.matchMedia('(max-width: 767px)').matches ? 0 : 22);
      ov.style.setProperty('--sheet-gap', gap + 'px');
    }
    clearSheetStyles(ov);
    ov.classList.add('visible');
    document.body.style.overflow = 'hidden';
    keepBarsForSheet();
  }

  function closeSheet(ov) {
    if (!ov) return;
    ov.classList.remove('visible');
    clearSheetStyles(ov);
    document.body.style.overflow = '';
    /* 没有别的抽屉还开着才撤掉「合成一块」的布局，否则先关 A 再开 B 时工具栏会跳一下 */
    if (!anyPanelOpen()) document.body.classList.remove('sheet-open');
    /* 面板关掉后恢复工具栏的自动收起；面板开着时由 openSheet 停掉它 */
    if (state.barsVisible) startAutoClose();
  }

  /* 没拖过阈值 → 回弹到位（带一段短 transition，落位后把内联样式还给 CSS） */
  function sheetSnapBack(ov) {
    var panel = sheetPanelOf(ov);
    if (!panel) return;
    if (sheetReducedMotion()) { clearSheetStyles(ov); return; }
    panel.style.transition = 'transform 0.22s cubic-bezier(.32,.72,0,1)';
    panel.style.transform = 'translateY(0px)';
    var token = ++sheetSettleToken;
    setTimeout(function() {
      if (token === sheetSettleToken) clearSheetStyles(ov);
    }, 240);
  }

  function sheetSlideOut(ov, closer) {
    var panel = sheetPanelOf(ov);
    var finish = function() {
      sheetSettleToken++;
      if (typeof closer === 'function') closer();
      else closeSheet(ov);
    };
    if (!panel || sheetReducedMotion()) { finish(); return; }
    var h = panel.offsetHeight || 1;
    panel.style.transition = 'transform ' + (SHEET_OUT_MS / 1000) + 's cubic-bezier(.32,.72,0,1)';
    panel.style.transform = 'translateY(' + h + 'px)';
    setTimeout(finish, SHEET_OUT_MS + 20);
  }

  /* 下拉关闭。closer 传该面板自己的 close 函数（见上面 sheetSlideOut 的说明）。 */
  function initSheetDrag(ov, closer) {
    if (!ov || ov.__sheetGesture) return;
    var panel = sheetPanelOf(ov);
    if (!panel) return;
    ov.__sheetGesture = true;

    var start = null;   /* {source, id, x, y, t, atTop} —— 按下时的账 */
    var drag = null;    /* {dy, lastY, lastT, velocity} —— 接管之后才有 */

    function scrollBodyOf() { return ov.querySelector('.modal-body'); }

    function atSheetTop() {
      var body = scrollBodyOf();
      if (!body) return true;
      return body.scrollTop <= 0;
    }

    /* 输入框 / 文本框里起手的手势一律放过：那里要能长按拖选文字 */
    function inEditable(target) {
      return !!(target && target.closest &&
        target.closest('input, textarea, select, [contenteditable="true"]'));
    }

    function begin(source, id, x, y) {
      if (!ov.classList.contains('visible')) return;
      if (start) return;   /* 第二根手指：不参与，不抢第一根的状态 */
      start = { source: source, id: id, x: x, y: y, t: Date.now(), atTop: atSheetTop() };
      drag = null;
    }

    /* 返回值 = 这次移动是否已被手势接管（调用方据此决定要不要 preventDefault） */
    function move(x, y) {
      if (!start) return false;
      var dy = y - start.y;
      var dx = x - start.x;

      if (!drag) {
        if (!start.atTop) return false;
        if (dy <= SHEET_LOCK_PX) return false;
        if (Math.abs(dx) > dy) return false;

        drag = { dy: 0, lastY: y, lastT: Date.now(), velocity: 0 };
        sheetSettleToken++;                  /* 打断上一条回弹的延时清理 */
        panel.style.transition = 'none';     /* 跟手：这一段绝对不能有 transition */
      }

      var now = Date.now();
      var dt = now - drag.lastT;
      drag.velocity = (y - drag.lastY) / (dt > 0 ? dt : 1);
      drag.lastY = y;
      drag.lastT = now;
      /* 只往下：手指拖回起点上方时，不能把面板顶到视口外面去 */
      drag.dy = Math.max(0, dy);

      if (!sheetReducedMotion()) {
        panel.style.transform = 'translateY(' + drag.dy + 'px)';
      }
      return true;
    }

    /* 返回值 = 这次抬手是否结束了一次真实的拖拽 */
    function end() {
      if (!start) return false;
      var moved = drag;
      start = null;
      drag = null;
      if (!moved) return false;   /* 只是点了一下：什么都没接管，click 照常派发 */

      var idle = Date.now() - moved.lastT;
      var velocity = idle > SHEET_VELOCITY_IDLE_MS ? 0 : moved.velocity;
      if (moved.dy > SHEET_CLOSE_PX || velocity > SHEET_CLOSE_VELOCITY) {
        sheetSlideOut(ov, closer);
      } else {
        sheetSnapBack(ov);
      }
      return true;
    }

    /* ---- Pointer Events：主判定路径（老 WebView 没有它，退到下面的 touch） ---- */
    panel.addEventListener('pointerdown', function(e) {
      if (e.button > 0) return;            /* 只认主键 / 单指 */
      if (inEditable(e.target)) return;
      begin('pointer', e.pointerId, e.clientX, e.clientY);
    });

    panel.addEventListener('pointermove', function(e) {
      if (!start || start.source !== 'pointer' || e.pointerId !== start.id) return;
      if (move(e.clientX, e.clientY) && e.cancelable) e.preventDefault();
    }, { passive: false });

    panel.addEventListener('pointerup', function(e) {
      if (!start || start.source !== 'pointer' || e.pointerId !== start.id) return;
      end();
    });

    panel.addEventListener('pointercancel', function(e) {
      if (!start || start.source !== 'pointer' || e.pointerId !== start.id) return;
      /* 被系统手势/来电打断：已拖出去的部分按当前位移结账，不留在半空 */
      end();
    });

    panel.addEventListener('touchstart', function(e) {
      if (inEditable(e.target)) return;
      var t = e.touches && e.touches[0];
      if (!t) return;
      begin('touch', t.identifier, t.clientX, t.clientY);
    }, { passive: true });

    panel.addEventListener('touchmove', function(e) {
      var t = e.touches && e.touches[0];
      if (!t) return;
      var taken = (start && start.source === 'touch')
        ? move(t.clientX, t.clientY)
        : (!!drag || false);
      if ((taken || drag) && e.cancelable) e.preventDefault();
    }, { passive: false });

    /* 抬手：pointerup 正常会先到；万一没到（个别 WebView），这里补一刀，
       否则面板会卡在半空 */
    panel.addEventListener('touchend', function() {
      if (drag) end();
    });

    panel.addEventListener('touchcancel', function() {
      if (drag) end();
    });
  }

  /* 键盘与轻扫走同一条链路：能换代就换代，换不了才整页跳转，边界给一句提示 */
  function goChapter(dir) {
    navigateToChapter(dir);
  }

  function initKeyboardNav() {
    document.addEventListener('keydown', function(e) {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      var t = e.target;
      var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (t && t.isContentEditable) return;
      if (anyPanelOpen()) return;

      switch (e.key) {
        case 'ArrowRight':
        case 'l':
          e.preventDefault();
          goChapter(1);
          break;
        case 'ArrowLeft':
        case 'h':
          e.preventDefault();
          goChapter(-1);
          break;
        case 'd':
        case 'D':
          e.preventDefault();
          window.openDirectory();
          break;
        case 't':
        case 'T':
          e.preventDefault();
          window.toggleNightMode();
          break;
        case '?':
          e.preventDefault();
          showToast('← → 换章 · 空格翻屏 · D 目录 · T 夜读 · Esc 收起');
          break;
        default:
          break;
      }
    });
  }

  /* ===== DIRECTORY PANEL ===== */

  function initDirectoryPanel() {
    if (document.getElementById('dirOverlay')) return;
    var ov = document.createElement('div');
    ov.id = 'dirOverlay';
    ov.className = 'modal-overlay';
    ov.innerHTML =
      '<div class="modal-backdrop"></div>' +
      '<div class="modal-panel dir-modal" role="dialog" aria-modal="true" aria-label="目录">' +
        '<div class="modal-grabber" aria-hidden="true"></div>' +
        '<div class="modal-header"><div class="modal-header-left"><span>目录</span><a href="characters.html" class="dir-char-link" onclick="closeDirectory()">人物簿</a></div>' +
          '<button class="modal-close" onclick="closeDirectory()">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="modal-body" id="dirList"></div>' +
      '</div>';
    (document.querySelector('.reading-wrapper') || document.body).appendChild(ov);
    ov.querySelector('.modal-backdrop').addEventListener('click', closeDirectory);
    initSheetDrag(ov, function() { closeDirectory(); });
    populateDirectory();
  }

  /* 目录里的「当前章」不能直接读 URL：无限流下页面里躺着好几章，URL 停在入口那一章，
     而读者可能已经滚进下一章了。engine.currentBlock() 拿的是视口里那一段，
     swapTo() 换章时会同步它身上的 data-file —— 以它为准，取不到再退回 URL。 */
  function currentDirFile() {
    var engine = window.LY && window.LY.engine;
    var block = engine && typeof engine.currentBlock === 'function' ? engine.currentBlock() : null;
    return (block && block.getAttribute && block.getAttribute('data-file')) || getCurrentFileName();
  }

  /* 把当前章滚到列表可视区的 38% 处：上面留一截已读、下面留更多待读，方向感和往下读一致。
     用两张 rect 的差值算偏移，不用 offsetTop —— 列表的 offsetParent 是 .modal-panel，
     按 offsetTop 会多算一个表头的高度，章越靠后偏得越多。 */
  function scrollDirectoryToActive() {
    var list = document.getElementById('dirList');
    if (!list) return;
    var active = list.querySelector('.dir-item.active');
    if (!active) return;
    var listRect = list.getBoundingClientRect();
    if (!listRect.height) return;   /* 还没上屏（面板未挂载）：等打开时再定位 */
    var delta = active.getBoundingClientRect().top - listRect.top - listRect.height * 0.38;
    list.scrollTop = Math.max(0, list.scrollTop + delta);
  }

  /* 一章读到哪了。抽屉目录、左栏目录、左栏的全书进度都从这里取 ——
     存储边界守卫按「直接读写的处数」计数，同一件事不在两处各读一遍。 */
  function chapterProgress(id) {
    var done = localStorage.getItem('reader-done-' + id) === '1';
    var pct = parseInt(localStorage.getItem('reader-pos-' + id)) || 0;
    return { done: done, pct: done ? 100 : pct };
  }

  /* 目录列表的标记。底部抽屉和双栏左栏用的是同一份，所以单独抽出来。 */
  function directoryHtml(file) {
    // 按卷分组：仅当 CHAPTERS 中出现 ≥2 个不同 volume 时才渲染分组标题
    var volumes = [];
    CHAPTERS.forEach(function(ch) {
      var v = ch.volume || '';
      if (volumes.indexOf(v) === -1) volumes.push(v);
    });
    var grouped = volumes.length > 1;

    var html = '';
    volumes.forEach(function(v) {
      if (grouped) html += '<div class="dir-volume">' + escapeHtml(v) + '</div>';
      CHAPTERS.forEach(function(ch) {
        if ((ch.volume || '') !== v) return;
        var progress = chapterProgress(getChapterStorageId(ch.file));
        var done = progress.done;
        var pct = progress.pct;
        var active = ch.file === file;

        html += '<a href="' + ch.file + '" class="dir-item' + (active ? ' active' : '') + (done ? ' done' : '') + '">';
        /* 不再输出「第 N 章」：章名本身就是「第一章·临渊羡鱼」，再写一遍就是把章号说了两遍 */
        html += '<span class="dir-item-title">' + escapeHtml(ch.title) + '</span>';
        html += '<span class="dir-item-info">';
        if (done) {
          html += '<span class="dir-item-done"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg></span>';
        } else if (pct > 0) {
          html += '<span class="dir-item-progress">' + pct + '%</span>';
        }
        html += '<span class="dir-item-words">' + ch.words + '字</span>';
        html += '</span></a>';
      });
    });
    return html;
  }

  function populateDirectory() {
    var list = document.getElementById('dirList');
    if (!list) return;
    /* 换 innerHTML 会把列表滚回顶部。面板开着时进度更新会重渲染一次，
       不接住这个 scrollTop，读者正翻着目录就会被打回开头。 */
    var prevTop = list.scrollTop;
    list.innerHTML = directoryHtml(currentDirFile());
    list.scrollTop = prevTop;
    populateSideList();
  }

  window.openDirectory = function() {
    populateDirectory();
    openSheet(document.getElementById('dirOverlay'));
    /* 上屏之后再定位：openSheet() 会加 body.sheet-open，手机端面板才变成全宽贴底，
       那之前的几何不是最终的。这个函数是幂等的，多点一次不会过冲。 */
    scrollDirectoryToActive();
  };

  window.closeDirectory = function() {
    closeSheet(document.getElementById('dirOverlay'));
  };

  /* ===== 双栏左栏 =====
     宽屏阅读打开且 ≥ 1024px 时显示（样式见 style.css 的「平板双栏」段）；
     手机上建了也不显示。目录复用 directoryHtml()，所以章节页的 HTML 不用带目录，
     章节模板、预缓存清单都不用动。 */

  var sideActiveFile = '';

  function initReaderSide() {
    var wrap = document.querySelector('.reading-wrapper');
    var flow = document.querySelector('.reading-flow');
    if (!wrap || !flow || document.getElementById('readerSide')) return;
    var side = document.createElement('aside');
    side.className = 'reader-side';
    side.id = 'readerSide';
    side.setAttribute('aria-label', '目录');
    side.innerHTML =
      '<div class="side-top">' +
        '<a href="index.html" class="side-back">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>' +
          '书架</a>' +
        '<div class="side-actions">' +
          '<button type="button" class="side-icon" onclick="toggleNightMode()" aria-label="切换日读与夜读">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z"/></svg></button>' +
          '<button type="button" class="side-icon" onclick="openSettings()" aria-label="设置">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="3"/><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"/></svg></button>' +
        '</div>' +
      '</div>' +
      '<div class="side-book">' +
        '<div class="side-cover" aria-hidden="true"></div>' +
        '<div><div class="side-title">临渊羡鱼</div><div class="side-author">南城的梧桐枝繁未歇</div></div>' +
      '</div>' +
      '<div class="side-progress">' +
        '<div class="side-progress-row"><span>全书已读</span><strong id="sidePct">0%</strong></div>' +
        '<div class="side-bar"><i id="sideFill" style="width:0%"></i></div>' +
      '</div>' +
      '<div class="side-heading">目录</div>' +
      '<div class="side-list" id="sideList"></div>' +
      '<a href="characters.html" class="side-chars">人物簿</a>';
    /* 放在最前面：双栏的网格里第一列就是它，.reading-flow 由样式指定到第二列 */
    wrap.insertBefore(side, wrap.firstChild);
    populateSideList();
    syncDualMetrics();

    /* 滚进下一章后左栏的高亮要跟过去。只在换章时重建列表，
       而不是每次滚动都重建 —— 那会把正在翻的目录不停打回顶部。 */
    var queued = false;
    window.addEventListener('scroll', function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; syncSideActive(); });
    }, { passive: true });
  }

  function populateSideList() {
    var list = document.getElementById('sideList');
    if (!list) return;
    sideActiveFile = currentDirFile();
    var prevTop = list.scrollTop;
    list.innerHTML = directoryHtml(sideActiveFile);
    list.scrollTop = prevTop;

    /* 全书进度按字数加权，和书架页、首页用的是同一种算法 */
    var read = 0, total = 0;
    CHAPTERS.forEach(function (ch) {
      var progress = chapterProgress(getChapterStorageId(ch.file));
      read += ch.words * progress.pct / 100;
      total += ch.words;
    });
    var pct = total ? Math.round(read / total * 100) : 0;
    var pctEl = document.getElementById('sidePct');
    var fillEl = document.getElementById('sideFill');
    if (pctEl) pctEl.textContent = pct + '%';
    if (fillEl) fillEl.style.width = pct + '%';
  }

  function syncSideActive() {
    if (currentDirFile() !== sideActiveFile) populateSideList();
  }

  function initQuoteCollecting() {
    decorateParagraphs();
    initQuotesPanel();
    initQuoteToolbar();
    initToast();
  }

  /* 摘句落点的 id 必须带章名：无限流下页面里躺着好几章，
     只按段号会在块与块之间撞车，「回到这一页」就会跳到别的章去。 */
  function fileStem(file) {
    return String(file || '').replace(/\.html$/, '');
  }

  function quoteAnchorId(file, index) {
    return 'quote-' + fileStem(file) + '-' + index;
  }

  function chapterTitleOf(file) {
    var chapter = (window.CHAPTERS || [])[chapterIndex(file)];
    return chapter ? chapter.title : document.title;
  }

  /* 每个非空段记下「哪一章、第几段」。段号是摘句区间、搜索落点与进度锚点的
     共同基准，空段不占号（与渲染同口径）。
     2026-11-25 起不再往段尾塞引号按钮：摘句改成自由选句，见 initQuoteToolbar()。 */
  function decorateParagraphs(root) {
    var contents = (root || document).querySelectorAll('.chapter-content');
    contents.forEach(function(content) {
      var section = content.closest ? content.closest('.chapter-block') : null;
      var file = (section && section.getAttribute('data-file')) || getCurrentFileName();
      var title = chapterTitleOf(file);
      var index = 0;
      content.querySelectorAll('p').forEach(function(p) {
        var text = (p.textContent || '').trim();
        if (!text) return;
        index += 1;
        p.dataset.quoteIndex = String(index);
        p.dataset.chapterFile = file;
        p.dataset.chapterTitle = title;
        p.classList.add('collectable-paragraph');
        p.id = quoteAnchorId(file, index);
      });
    });
    paintQuotes();
  }

  function initQuotesPanel() {
    if (document.getElementById('quotesOverlay')) return;
    var ov = document.createElement('div');
    ov.id = 'quotesOverlay';
    ov.className = 'modal-overlay';
    ov.innerHTML =
      '<div class="modal-backdrop"></div>' +
      '<div class="modal-panel quotes-modal" role="dialog" aria-modal="true" aria-label="摘句簿">' +
        '<div class="modal-grabber" aria-hidden="true"></div>' +
        '<div class="modal-header"><span>摘句簿</span>' +
          '<button type="button" class="modal-export" onclick="exportQuotes()">导出</button>' +
          '<button class="modal-close" onclick="closeQuotes()">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="modal-body" id="quotesList"></div>' +
      '</div>';
    (document.querySelector('.reading-wrapper') || document.body).appendChild(ov);
    ov.querySelector('.modal-backdrop').addEventListener('click', closeQuotes);
    initSheetDrag(ov, function() { closeQuotes(); });
  }

  window.openQuotes = function() {
    renderQuotesPanel();
    openSheet(document.getElementById('quotesOverlay'));
  };

  window.closeQuotes = function() {
    closeSheet(document.getElementById('quotesOverlay'));
  };

  function renderQuotesPanel() {
    var list = document.getElementById('quotesList');
    if (!list) return;
    var quotes = getStoredQuotes();
    if (!quotes.length) {
      list.innerHTML = '<div class="quotes-empty">暂未摘句，等待你为某段文字驻足。</div>';
      return;
    }
    list.innerHTML = quotes.slice().reverse().map(function(item) {
      return '<article class="quote-entry">' +
        '<div class="quote-entry-text">' + escapeHtml(item.text) + '</div>' +
        '<div class="quote-entry-meta">' + escapeHtml(item.chapterTitle) + '</div>' +
        '<div class="quote-entry-actions">' +
          '<a href="' + item.chapterFile + '#' + quoteAnchorId(item.chapterFile, item.index) + '" class="quote-action">回到这一页</a>' +
          '<button type="button" class="quote-action" onclick="copyQuote(\'' + escapeJs(item.id) + '\')">复制</button>' +
          '<button type="button" class="quote-action danger" onclick="removeQuote(\'' + escapeJs(item.id) + '\')">移出</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  window.copyQuote = function(id) {
    var quote = getStoredQuotes().find(function(item) { return item.id === id; });
    if (!quote) return;
    var text = quote.text + ' ——《' + quote.chapterTitle + '》';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function() {
        showToast('已摘句');
      }, function() {
        showToast('摘句失败，请重试');
      });
    } else {
      showToast('当前环境不支持复制');
    }
  };

  window.removeQuote = function(id) {
    var quotes = getStoredQuotes().filter(function(item) { return item.id !== id; });
    saveStoredQuotes(quotes);
    paintQuotes();
    renderQuotesPanel();
    showToast('已将文字送回，等待您的下一次目光');
  };

  /* ===== 摘句导出（Markdown 下载，把句子还给读者） ===== */

  window.exportQuotes = function() {
    var quotes = getStoredQuotes();
    if (!quotes.length) { showToast('还没有收进摘句'); return; }
    var lines = ['# 临渊羡鱼 · 摘句簿', '', '> 导出于 ' + new Date().toLocaleString('zh-CN') , ''];
    quotes.forEach(function(item) {
      lines.push('「' + item.text + '」');
      lines.push('');
      lines.push('—— 《' + item.chapterTitle + '》');
      lines.push('');
    });
    var blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '临渊羡鱼-摘句.md';
    document.body.appendChild(a);
    a.click();
    setTimeout(function() {
      URL.revokeObjectURL(a.href);
      document.body.removeChild(a);
    }, 1000);
    showToast('摘句簿已导出');
  };

  /* ===== 章末分享 ===== */

  window.shareChapter = function(from) {
    /* 卡片属于哪一章就分享哪一章：无限流下「当前章」随滚动变，
       而读者点的可能是屏幕上那一张（比如刚滚过接缝的那一刻）。 */
    var section = from && from.closest ? from.closest('.chapter-block') : null;
    var file = (section && section.getAttribute('data-file')) || getCurrentFileName();
    var chapter = (window.CHAPTERS || [])[chapterIndex(file)];
    var title = chapter ? chapter.title : document.title;
    var url = new URL(file, window.location.href).href;
    var bridge = window.LinyuanApp;
    if (bridge && typeof bridge.share === 'function') {
      try {
        bridge.share('临渊羡鱼 —— ' + title, url);
        return;
      } catch (e) {
        /* 原生桥异常（极少见）：继续走后面的通用路径，不要静默失败 */
      }
    }
    if (navigator.share) {
      navigator.share({ title: title, text: '临渊羡鱼 —— ' + title, url: url }).catch(function() {});
      return;
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(function() {
        showToast('链接已复制，去分享吧');
      }, function() {
        showToast('复制失败，请手动复制地址栏');
      });
    } else {
      showToast('请手动复制地址栏链接');
    }
  };

  /* ===== 自由选句（2026-11-25） =====
     整段收藏改成选区收藏：长按/拖选任意一句，浮层工具条贴在选区下方
     —— Android 的长按系统菜单在选区上方，放下面才不打架。
     区间用「段号 + 段内字符偏移」记；可以同章跨段，不能跨章：无限流下
     页面里同时躺着好几章，跨章会让「回到这一页」失去唯一落点。

     ===== 长按整段（2026-12-02） =====
     摘句改成两段式：
       第一段（系统做）：长按一段 → 整段被框起来；
       第二段（用户做）：用系统手柄把选区拖窄，工具条实时显示当前字数，
                        收藏时存的就是那一刻的选区；想回到整段点「整段」。
     为什么不让系统自己选词：Android 长按默认只选一个词，要框住整段得同时拖
     两个手柄，段落窄、手指粗，几乎没人能一次框准。
     自己不另画手柄：原生手柄在 Android/iOS 上本来就能用，再造一套更难用。 */

  var quoteNative = !!(window.CSS && CSS.highlights && window.Highlight);
  var quoteHL = 'ly-quote';
  var quotePending = null;
  var quoteSelTimer = 0;
  var quoteDismissTimer = 0;
  var quoteLock = null;      /* 整段锚定窗口：防止系统手势把整段顶回一个词 */
  var quotePressTimer = 0;
  var quotePress = null;     /* 当前按下的段落与起点 */

  function initQuoteToolbar() {
    if (document.getElementById('quoteBar')) return;
    var bar = document.createElement('div');
    bar.id = 'quoteBar';
    bar.className = 'quote-bar';
    bar.hidden = true;
    bar.innerHTML = '<button type="button" data-quote-act="save">收藏</button>' +
      '<span class="quote-bar-div" aria-hidden="true"></span>' +
      '<button type="button" data-quote-act="copy">复制</button>' +
      '<span class="quote-bar-div" aria-hidden="true"></span>' +
      '<button type="button" data-quote-act="whole">整段</button>' +
      '<span class="quote-bar-hint" hidden></span>';
    (document.querySelector('.reading-wrapper') || document.body).appendChild(bar);

    /* 按住按钮时别让浏览器先把选区清掉（移动端尤其如此） */
    bar.addEventListener('mousedown', function(e) { e.preventDefault(); });
    bar.addEventListener('click', function(e) {
      var btn = e.target.closest ? e.target.closest('[data-quote-act]') : null;
      if (!btn || btn.disabled) return;
      if (btn.getAttribute('data-quote-act') === 'save') saveSelectionQuote();
      else if (btn.getAttribute('data-quote-act') === 'whole') wholeParagraphQuote();
      else copySelectionQuote();
    });

    document.addEventListener('selectionchange', function() {
      clearTimeout(quoteSelTimer);
      quoteSelTimer = setTimeout(onQuoteSelectionChange, 70);
    });
    window.addEventListener('scroll', hideQuoteBar, { passive: true });
    window.addEventListener('resize', hideQuoteBar);
    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') hideQuoteBar();
    });

    /* 长按只出我们自己的工具条，不要系统那排「复制 / 全选 / 搜索」。
       只拦正文：其它地方的右键/长按菜单照旧（比如输入框）。 */
    document.addEventListener('contextmenu', function(e) {
      var t = e.target;
      if (t && t.closest && t.closest('.chapter-content')) e.preventDefault();
    }, true);

    initQuoteLongPress();
  }

  /* ===== 长按整段 ===== */

  /* 长按 → 把整段框起来。
     刻意不 preventDefault：一旦拦掉默认行为，滚动和系统手柄会一起没了，
     第二段（拖手柄精调）就没得玩了。我们只负责在合适的时机把整段选上，
     系统手势随后要改写选区时另有兜底（见 quoteLock）。 */
  function initQuoteLongPress() {
    var HOLD_TOUCH = 420, HOLD_MOUSE = 500, MOVE = 10;

    document.addEventListener('pointerdown', function(e) {
      /* 新的按下先作废上一轮锚定：用户重新碰正文就是要改选区 */
      unlockWholeParagraph();
      if (e.button != null && e.button !== 0) return;
      var p = paragraphOf(e.target);
      if (!p) return;
      quotePress = { x: e.clientX, y: e.clientY, p: p };
      quotePressTimer = setTimeout(fireQuoteLongPress, e.pointerType === 'mouse' ? HOLD_MOUSE : HOLD_TOUCH);
    }, { passive: true });

    /* 手指动了就是在滚动或拖手柄，不是在长按 */
    document.addEventListener('pointermove', function(e) {
      if (!quotePress) return;
      if (Math.abs(e.clientX - quotePress.x) > MOVE || Math.abs(e.clientY - quotePress.y) > MOVE) {
        quotePress = null;
        clearTimeout(quotePressTimer);
      }
    }, { passive: true });

    ['pointerup', 'pointercancel'].forEach(function(type) {
      document.addEventListener(type, function() {
        quotePress = null;
        clearTimeout(quotePressTimer);
      }, { passive: true });
    });
  }

  function fireQuoteLongPress() {
    var press = quotePress;
    quotePress = null;
    clearTimeout(quotePressTimer);
    if (!press) return;

    var sel = window.getSelection();
    /* 这一段里已经有选区 → 用户正在精调，不抢 */
    if (sel && sel.rangeCount && !sel.isCollapsed &&
        paragraphOf(sel.getRangeAt(0).startContainer) === press.p) return;

    if (!selectWholeParagraph(press.p)) return;
    lockWholeParagraph(press.p);
    syncQuotePending();   /* 不等 selectionchange 的 70ms 延迟，先把工具条挂出来 */
  }

  function selectWholeParagraph(p) {
    if (!p) return false;
    var text = p.textContent || '';
    var r = rangeInParagraph(p, 0, text.length);
    if (!r) return false;
    var sel = window.getSelection();
    if (!sel) return false;
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  function paragraphByIndex(file, index) {
    var sec = document.querySelector('.chapter-block[data-file="' + file + '"]');
    if (!sec) return null;
    var ps = sec.querySelectorAll('.chapter-content p[data-quote-index]');
    return ps[index - 1] || null;
  }

  /* 整段选好之后，系统的长按手势还会在几百毫秒后落下 —— 它选的是手指底下那个词，
     会把我们的整段选区顶掉。这里留一个锚定窗口：只要选区被改写成同一段里的极短片段，
     就框回整段。用户一旦自己动手（新的按下）窗口立即作废，让位给他。 */
  function lockWholeParagraph(p) {
    quoteLock = { p: p, until: Date.now() + 1600 };
  }

  function unlockWholeParagraph() {
    quoteLock = null;
  }

  /* 「整段」按钮：把选区拉回整段（第二段精调之后想重来时用） */
  function wholeParagraphQuote() {
    var data = quotePending;
    if (!data || data.cross) return;
    var p = paragraphByIndex(data.file, data.s);
    if (!p) return;
    if (!selectWholeParagraph(p)) return;
    lockWholeParagraph(p);
    syncQuotePending();
  }

  /* 把当前选区同步进工具条（不等 selectionchange 的防抖） */
  function syncQuotePending() {
    var data = readSelection();
    if (!data || data.short) return;
    quotePending = data;
    showQuoteBar(data);
  }

  function paragraphOf(node) {
    var el = node && node.nodeType === 1 ? node : (node && node.parentElement);
    if (!el || !el.closest) return null;
    return el.closest('p[data-quote-index]');
  }

  function offsetInParagraph(p, node, offset) {
    var r = document.createRange();
    r.selectNodeContents(p);
    try { r.setEnd(node, offset); } catch (e) { return 0; }
    return r.toString().length;
  }

  function collectSelectionText(sp, ep, so, eo) {
    var ps = [];
    sp.closest('.chapter-content').querySelectorAll('p[data-quote-index]').forEach(function(p) {
      ps.push(p);
    });
    var i0 = ps.indexOf(sp);
    var i1 = ps.indexOf(ep);
    if (i0 < 0 || i1 < 0 || i1 < i0) return '';
    var parts = [];
    for (var i = i0; i <= i1; i++) {
      var t = ps[i].textContent || '';
      if (i === i0 && i === i1) t = t.slice(so, eo);
      else if (i === i0) t = t.slice(so);
      else if (i === i1) t = t.slice(0, eo);
      t = t.trim();
      if (t) parts.push(t);
    }
    return parts.join('\n\n');
  }

  function readSelection() {
    var sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    var range = sel.getRangeAt(0);
    var sp = paragraphOf(range.startContainer);
    var ep = paragraphOf(range.endContainer);
    if (!sp || !ep) return null;
    var sSec = sp.closest('.chapter-block');
    var eSec = ep.closest('.chapter-block');
    if (!sSec || !eSec) return null;

    var cross = sSec !== eSec;
    var so = Math.min(offsetInParagraph(sp, range.startContainer, range.startOffset), (sp.textContent || '').length);
    var eo = Math.min(offsetInParagraph(ep, range.endContainer, range.endOffset), (ep.textContent || '').length);
    var text = cross ? (sel.toString() || '') : collectSelectionText(sp, ep, so, eo);
    if (!cross && text.replace(/\s/g, '').length < 2) return { short: true };

    var rects = range.getClientRects();
    var first = rects[0] || range.getBoundingClientRect();
    var last = rects[rects.length - 1] || first;
    var file = sSec.getAttribute('data-file');
    return {
      cross: cross,
      file: file,
      title: chapterTitleOf(file),
      s: Number(sp.dataset.quoteIndex),
      so: so,
      e: Number(ep.dataset.quoteIndex),
      eo: eo,
      text: text,
      first: first,
      last: last
    };
  }

  function hasTextSelection() {
    var sel = window.getSelection();
    return !!(sel && sel.rangeCount > 0 && !sel.isCollapsed && String(sel.toString()).trim());
  }

  function onQuoteSelectionChange() {
    var data = readSelection();
    if (!data) {
      /* 选区被清掉：锚定窗口作废（用户已经换目标了） */
      unlockWholeParagraph();
      /* 点工具条会先清掉选区，留一点时间给按钮把 pending 用完 */
      clearTimeout(quoteDismissTimer);
      quoteDismissTimer = setTimeout(function() {
        quotePending = null;
        hideQuoteBar();
      }, 260);
      return;
    }
    if (data.short) { quotePending = null; hideQuoteBar(); return; }

    /* 系统长按手势把整段顶成一个词时，框回整段。
       条件收紧到「同一段 + 极短选区 + 锚定窗口内」：用户拖手柄时选区会变长或换段，
       不会命中这条；真想只框一个词，先点别处取消锚定再长按。 */
    if (quoteLock && quoteLock.until > Date.now()) {
      var lockP = quoteLock.p;
      var lockSec = lockP.closest ? lockP.closest('.chapter-block') : null;
      var lockFile = lockSec ? lockSec.getAttribute('data-file') : '';
      var samePara = data.file === lockFile && data.s === Number(lockP.dataset.quoteIndex);
      if (samePara && data.text.replace(/\s/g, '').length <= 6) {
        selectWholeParagraph(lockP);
        syncQuotePending();
        return;
      }
      if (!samePara) unlockWholeParagraph();
    }

    quotePending = data;
    showQuoteBar(data);
  }

  function showQuoteBar(data) {
    var bar = document.getElementById('quoteBar');
    if (!bar) return;
    var vw = window.innerWidth;
    var vh = window.innerHeight;
    var barH = 44;

    var save = bar.querySelector('[data-quote-act="save"]');
    var copy = bar.querySelector('[data-quote-act="copy"]');
    var whole = bar.querySelector('[data-quote-act="whole"]');
    var hint = bar.querySelector('.quote-bar-hint');

    if (data.cross) {
      save.hidden = true;
      copy.hidden = true;
      if (whole) whole.hidden = true;
      hint.hidden = false;
      hint.textContent = '跨章不可摘';
    } else {
      save.hidden = false;
      copy.hidden = false;
      if (whole) whole.hidden = false;
      hint.hidden = true;
      save.textContent = '收藏 ' + data.text.replace(/\s/g, '').length + ' 字';
    }

    /* 先亮出来再量宽：left 是中心点（CSS 用 translateX(-50%)），得知道半宽才能摆位 */
    bar.hidden = false;
    var barW = bar.offsetWidth || 216;

    /* 贴选区末行下方；下方放不下才回退到首行上方，再不行夹在视口内。
       多行选区往下让 30px：原生拖拽手柄就落在末行右下方 20 多像素处，
       贴太近工具条会压住手柄，第二段（拖窄）就无从下手。 */
    var multiline = data.last.bottom > data.first.bottom + 2;
    var gap = multiline ? 30 : 12;
    var cx = data.last.left + data.last.width / 2;
    var left = Math.max(barW / 2 + 10, Math.min(vw - barW / 2 - 10, cx));
    var top = data.last.bottom + gap;
    if (top + barH > vh - 8) {
      var above = data.first.top - barH - 8;
      top = above >= 8 ? above : Math.max(8, vh - barH - 12);
    }

    bar.style.left = left + 'px';
    bar.style.top = top + 'px';
    requestAnimationFrame(function() { bar.classList.add('in'); });

    /* 「整段」按钮：已经是整段了就置灰，免得点了没反应 */
    if (whole && !data.cross) {
      var p = paragraphByIndex(data.file, data.s);
      var full = p ? (p.textContent || '').replace(/\s/g, '').length : 0;
      whole.disabled = data.text.replace(/\s/g, '').length >= full;
    }
  }

  function hideQuoteBar() {
    var bar = document.getElementById('quoteBar');
    if (!bar) return;
    bar.classList.remove('in');
    bar.hidden = true;
  }

  function clearQuoteSelection() {
    var sel = window.getSelection();
    if (sel) sel.removeAllRanges();
    quotePending = null;
    hideQuoteBar();
  }

  function saveSelectionQuote() {
    var data = quotePending;
    if (!data) { showToast('先选一段文字'); return; }
    if (data.cross) { showToast('跨章不能摘，请在同一章里选'); return; }

    var q = {
      id: data.file + '::' + data.s + '@' + data.so + '-' + data.e + '@' + data.eo,
      v: 2,
      text: data.text,
      chapterFile: data.file,
      chapterTitle: data.title,
      index: data.s,          /* 兼容旧锚点与 quotes.html：仍指起始段 */
      range: { s: data.s, so: data.so, e: data.e, eo: data.eo },
      savedAt: Date.now()
    };

    var quotes = getStoredQuotes();
    if (quotes.some(function(item) { return item.id === q.id; })) {
      showToast('这句已经收进摘句簿了');
      clearQuoteSelection();
      return;
    }
    if (quotes.some(function(item) { return quoteOverlaps(item, q); })) {
      showToast('和已收的摘句有重叠，先移出那一条');
      return;
    }
    quotes.push(q);
    saveStoredQuotes(quotes);
    paintQuotes();
    renderQuotesPanel();
    clearQuoteSelection();
    showToast('已收进摘句簿');
  }

  function copySelectionQuote() {
    var data = quotePending;
    if (!data) return;
    var text = data.text + ' ——《' + data.title + '》';
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function() {
        showToast('已复制');
        clearQuoteSelection();
      }, function() {
        showToast('复制失败，请手动选择');
      });
    } else {
      showToast('当前环境不支持复制');
    }
  }

  function quoteCompare(a, b) {
    if (a.i !== b.i) return a.i - b.i;
    return a.o - b.o;
  }

  function quoteOverlaps(a, b) {
    if (a.chapterFile !== b.chapterFile) return false;
    var ra = LY.store.quoteRange(a);
    var rb = LY.store.quoteRange(b);
    if (!ra || !rb) return false;
    var aStart = { i: ra.s, o: ra.so };
    var aEnd = { i: ra.e, o: ra.eo == null ? Infinity : ra.eo };
    var bStart = { i: rb.s, o: rb.so };
    var bEnd = { i: rb.e, o: rb.eo == null ? Infinity : rb.eo };
    return quoteCompare(aStart, bEnd) < 0 && quoteCompare(bStart, aEnd) < 0;
  }

  function rangeInParagraph(p, from, to) {
    var text = p.textContent || '';
    if (to == null || to > text.length) to = text.length;
    from = Math.max(0, Math.min(from, to));

    var walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, null);
    var acc = 0;
    var startNode = null, startOff = 0, endNode = null, endOff = 0, node;
    while ((node = walker.nextNode())) {
      var len = (node.nodeValue || '').length;
      if (startNode === null && acc + len >= from) {
        startNode = node;
        startOff = Math.max(0, from - acc);
      }
      if (acc + len >= to) {
        endNode = node;
        endOff = Math.max(0, to - acc);
        break;
      }
      acc += len;
    }
    if (!startNode || !endNode) return null;
    var r = document.createRange();
    r.setStart(startNode, startOff);
    r.setEnd(endNode, endOff);
    return r.collapsed ? null : r;
  }

  function quoteRanges(q) {
    var r = LY.store.quoteRange(q);
    if (!r) return [];
    var sec = document.querySelector('.chapter-block[data-file="' + q.chapterFile + '"]');
    if (!sec) return [];
    var ps = sec.querySelectorAll('.chapter-content p[data-quote-index]');
    var out = [];
    for (var i = r.s; i <= r.e; i++) {
      var p = ps[i - 1];
      if (!p) continue;
      var from = i === r.s ? r.so : 0;
      var to = i === r.e ? r.eo : null;
      var range = rangeInParagraph(p, from, to);
      if (range) out.push(range);
    }
    return out;
  }

  /* 底纹：支持的浏览器走 CSS Custom Highlight API（Paint 阶段，不碰布局）；
     老 WebView 退化成包裹 span，只在收藏/移出时动一次 DOM。 */
  function paintQuotes() {
    var quotes = getStoredQuotes();
    if (quoteNative) {
      if (document.querySelector('span.quote-hl')) clearQuoteWraps();
      var ranges = [];
      quotes.forEach(function(q) { ranges = ranges.concat(quoteRanges(q)); });
      if (ranges.length) {
        var hl = new Highlight();
        ranges.forEach(function(r) { hl.add(r); });
        CSS.highlights.set(quoteHL, hl);
      } else if (CSS.highlights.has(quoteHL)) {
        CSS.highlights.delete(quoteHL);
      }
      return;
    }
    clearQuoteWraps();
    quotes.forEach(function(q) {
      var r = LY.store.quoteRange(q);
      if (!r) return;
      var sec = document.querySelector('.chapter-block[data-file="' + q.chapterFile + '"]');
      if (!sec) return;
      var ps = sec.querySelectorAll('.chapter-content p[data-quote-index]');
      for (var i = r.s; i <= r.e; i++) {
        var p = ps[i - 1];
        if (!p) continue;
        var from = i === r.s ? r.so : 0;
        var to = i === r.e ? (r.eo == null ? (p.textContent || '').length : r.eo) : (p.textContent || '').length;
        wrapQuoteSegment(p, from, to);
      }
    });
  }

  function clearQuoteWraps() {
    document.querySelectorAll('span.quote-hl').forEach(function(s) {
      var parent = s.parentNode;
      while (s.firstChild) parent.insertBefore(s.firstChild, s);
      parent.removeChild(s);
    });
    document.querySelectorAll('.chapter-content p').forEach(function(p) {
      if (p.normalize) p.normalize();
    });
  }

  function wrapQuoteSegment(p, from, to) {
    var walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT, null);
    var segs = [];
    var acc = 0, node;
    while ((node = walker.nextNode())) {
      var len = (node.nodeValue || '').length;
      segs.push({ node: node, start: acc, end: acc + len });
      acc += len;
    }
    for (var i = segs.length - 1; i >= 0; i--) {
      var seg = segs[i];
      var a = Math.max(from, seg.start);
      var b = Math.min(to, seg.end);
      if (b <= a) continue;
      var target = seg.node;
      if (a > seg.start) target = target.splitText(a - seg.start);
      if (b - a < (target.nodeValue || '').length) target.splitText(b - a);
      var span = document.createElement('span');
      span.className = 'quote-hl';
      target.parentNode.insertBefore(span, target);
      span.appendChild(target);
    }
  }

  function initToast() {
    if (document.getElementById('readerToast')) return;
    var toast = LY.dom.el('div', { id: 'readerToast', class: 'reader-toast' });
    (document.querySelector('.reading-wrapper') || document.body).appendChild(toast);
  }

  function showToast(text) {
    var toast = document.getElementById('readerToast');
    if (!toast) return;
    toast.textContent = text;
    toast.classList.add('visible');
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(function() { toast.classList.remove('visible'); }, 1600);
  }

  function escapeHtml(text) {
    return LY.dom.escapeHtml(text);
  }

  function escapeJs(text) {
    return String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }

  /* ===== SETTINGS PANEL ===== */

  function initSettingsPanel() {
    if (document.getElementById('settingsOverlay')) return;
    var themes = ['light','wheat','green','dark'];
    var themeNames = ['晴窗','信笺','梧阴','夜读'];
    var ov = document.createElement('div');
    ov.id = 'settingsOverlay';
    ov.className = 'modal-overlay';
    var themeHTML = '';
    themes.forEach(function(t, i) {
      themeHTML += '<div class="theme-circle' + (state.theme === t ? ' active' : '') + '" data-theme="' + t + '" onclick="setTheme(\'' + t + '\')"><div class="circle-dot ' + t + '-bg"></div><span class="theme-label">' + themeNames[i] + '</span></div>';
    });
    ov.innerHTML =
      '<div class="modal-backdrop"></div>' +
      '<div class="modal-panel settings-modal" role="dialog" aria-modal="true" aria-label="设置">' +
        '<div class="modal-grabber" aria-hidden="true"></div>' +
        '<div class="modal-header"><span>设置</span>' +
          '<button class="modal-close" onclick="closeSettings()">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="modal-body">' +
          '<div class="setting-group"><div class="setting-label">阅读模式</div>' +
            '<div class="theme-row">' + themeHTML + '</div>' +
          '</div>' +
          '<div class="setting-group"><div class="setting-label">字号</div>' +
            '<div class="fontsize-row">' +
              '<button class="fontsize-btn" onclick="changeFontSize(-1)">A−</button>' +
              '<span class="fontsize-current" id="fontSizeLabel">大</span>' +
              '<button class="fontsize-btn" onclick="changeFontSize(1)">A+</button>' +
            '</div>' +
          '</div>' +
          '<div class="setting-group"><div class="setting-label">字体</div>' +
            '<div class="mode-toggle-row" id="fontFamilyChoices">' +
              '<button class="mode-toggle-btn" data-font="fzyouhei" onclick="setFontFamily(\'fzyouhei\')">黑体</button>' +
              '<button class="mode-toggle-btn" data-font="system" onclick="setFontFamily(\'system\')">系统</button>' +
              '<button class="mode-toggle-btn" data-font="kai" onclick="setFontFamily(\'kai\')">楷体</button>' +
            '</div>' +
            '<div class="setting-hint" id="fontFamilyHint"' + (fontHintText() ? '' : ' style="display:none"') + '>' + fontHintText() + '</div>' +
            '<div class="font-import-row">' +
              '<button class="font-import-btn" id="fontImportBtn" onclick="pickFontFile()">导入自己的字体</button>' +
              '<button class="font-import-clear" id="fontImportClear" onclick="clearFontFile()" style="display:none">移除</button>' +
            '</div>' +
            '<input type="file" id="fontFileInput" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" style="display:none">' +
            '<div class="setting-hint" id="fontImportHint" style="display:none"></div>' +
          '</div>' +
          '<div class="setting-group"><div class="setting-label">版式</div>' +
            '<div class="mode-toggle-row">' +
              '<button id="readWidthToggle" class="mode-toggle-btn" onclick="toggleReadWidth()"><span id="readWidthLabel">' + (state.readWidth === 'wide' ? '宽屏阅读 · 开' : '宽屏阅读 · 关') + '</span></button>' +
            '</div>' +
            '<div class="setting-sublabel">行距</div>' +
            '<div class="mode-toggle-row" id="lineHeightChoices">' +
              '<button class="mode-toggle-btn' + (state.lineHeight === 'tight' ? ' is-on' : '') + '" data-lh="tight" onclick="setLineHeight(\'tight\')">紧凑</button>' +
              '<button class="mode-toggle-btn' + (state.lineHeight === 'normal' ? ' is-on' : '') + '" data-lh="normal" onclick="setLineHeight(\'normal\')">标准</button>' +
              '<button class="mode-toggle-btn' + (state.lineHeight === 'loose' ? ' is-on' : '') + '" data-lh="loose" onclick="setLineHeight(\'loose\')">宽松</button>' +
            '</div>' +
            '<div class="setting-sublabel">段距</div>' +
            '<div class="mode-toggle-row" id="paraGapChoices">' +
              '<button class="mode-toggle-btn' + (state.paraGap === 'tight' ? ' is-on' : '') + '" data-para="tight" onclick="setParaGap(\'tight\')">紧凑</button>' +
              '<button class="mode-toggle-btn' + (state.paraGap === 'normal' ? ' is-on' : '') + '" data-para="normal" onclick="setParaGap(\'normal\')">标准</button>' +
              '<button class="mode-toggle-btn' + (state.paraGap === 'loose' ? ' is-on' : '') + '" data-para="loose" onclick="setParaGap(\'loose\')">宽松</button>' +
            '</div>' +
          '</div>' +
          '<div class="setting-group" data-group="aids"><div class="setting-label">阅读辅助</div>' +
            '<div class="mode-toggle-row">' +
              '<button class="mode-toggle-btn' + (readingAids.dialogue ? ' is-on' : '') + '" data-aid="dialogue" onclick="toggleReadingAid(\'dialogue\')">' + aidLabel('dialogue') + '</button>' +
              '<button class="mode-toggle-btn' + (readingAids.cornerQuotes ? ' is-on' : '') + '" data-aid="cornerQuotes" onclick="toggleReadingAid(\'cornerQuotes\')">' + aidLabel('cornerQuotes') + '</button>' +
            '</div>' +
            '<div class="mode-toggle-row mode-toggle-row-gap">' +
              '<button class="mode-toggle-btn' + (readingAids.keepAwake ? ' is-on' : '') + '" data-aid="keepAwake" onclick="toggleReadingAid(\'keepAwake\')">' + aidLabel('keepAwake') + '</button>' +
              '<button class="mode-toggle-btn' + (readingAids.remainTime ? ' is-on' : '') + '" data-aid="remainTime" onclick="toggleReadingAid(\'remainTime\')">' + aidLabel('remainTime') + '</button>' +
            '</div>' +
          '</div>' +
          '<div class="setting-group" data-group="backup"><div class="setting-label">阅读数据</div>' +
            '<div class="mode-toggle-row">' +
              '<button class="mode-toggle-btn" onclick="openDataModal(\'export\')">备份数据</button>' +
              '<button class="mode-toggle-btn" onclick="openDataModal(\'import\')">恢复数据</button>' +
            '</div>' +
            /* 只在壳内出现：需要迁移到原生 App 的只有 WebView 版读者。
               浏览器读者零视觉变化；开关可远程关掉，不必改代码升 ?v=。 */
            '<div class="setting-sublabel" id="upgradeExportHint" style="display:none">' +
              '新版 App 会升级为原生版本，升级前请点「备份数据 → 存到手机」留好进度与自定义字体。' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    (document.querySelector('.reading-wrapper') || document.body).appendChild(ov);
    ov.querySelector('.modal-backdrop').addEventListener('click', closeSettings);
    initSheetDrag(ov, function() { closeSettings(); });
    var fileInput = ov.querySelector('#fontFileInput');
    if (fileInput) fileInput.addEventListener('change', onFontFileChosen);
    refreshImportRow();
  }

  function applyFeatureVisibility() {
    var autoBtn = document.querySelector('button[onclick*="toggleAutoScroll"]');
    if (autoBtn) autoBtn.style.display = LY.flags.isOn('autoscroll') ? '' : 'none';

    var searchBtn = document.querySelector('button[onclick*="openSearch"]');
    if (searchBtn) searchBtn.style.display = LY.flags.isOn('search') ? '' : 'none';

    var ov = document.getElementById('settingsOverlay');
    if (!ov) return;   /* 面板还没建过，等 openSettings 时再同步 */
    var aids = ov.querySelector('[data-group="aids"]');
    if (aids) aids.style.display = LY.flags.isOn('readingAids') ? '' : 'none';
    var backup = ov.querySelector('[data-group="backup"]');
    if (backup) backup.style.display = LY.flags.isOn('backup') ? '' : 'none';
    var upgradeHint = ov.querySelector('#upgradeExportHint');
    if (upgradeHint) {
      upgradeHint.style.display =
        (LY.flags.isOn('upgradeExportHint') && !!window.LinyuanApp) ? '' : 'none';
    }
  }

  window.openSettings = function() {
    var ov = document.getElementById('settingsOverlay');
    if (!ov) { initSettingsPanel(); ov = document.getElementById('settingsOverlay'); }
    var circles = ov.querySelectorAll('.theme-circle');
    circles.forEach(function(c) { c.classList.toggle('active', c.dataset.theme === state.theme); });
    refreshFontButtons();
    refreshImportRow();
    refreshAidButtons();
    var fontHintBox = document.getElementById('fontFamilyHint');
    if (fontHintBox) {
      fontHintBox.textContent = fontHintText();
      fontHintBox.style.display = fontHintBox.textContent ? '' : 'none';
    }
    var rw = document.getElementById('readWidthLabel');
    if (rw) rw.textContent = state.readWidth === 'wide' ? '宽屏阅读 · 开' : '宽屏阅读 · 关';
    applyFeatureVisibility();
    openSheet(ov);
  };

  window.closeSettings = function() {
    closeSheet(document.getElementById('settingsOverlay'));
  };

  var SEARCH_DEBOUNCE = 150;        /* 边打边出结果的停顿（PRD 2.2） */
  var SEARCH_SNIPPET_BEFORE = 13;   /* 命中词前保留的字数（PRD 2.3：前后各 12–15 字） */
  var SEARCH_SNIPPET_AFTER = 16;
  var SEARCH_MAX_ITEMS = 30;        /* 列表上限（PRD P1-3） */
  var SEARCH_MAX_PER_PARA = 2;      /* 同一段最多展开 2 条，其余折叠成一行 */
  var SEARCH_JUMP_KEY = 'linyuan-search-jump';   /* 整页跳转时的意图（sessionStorage，读完即删） */
  var SEARCH_JUMP_TTL = 60000;

  var searchState = {
    index: null,        /* { v, builtAt, chapters: [{file, title, paras: []}] } */
    building: null,     /* 构建中的 Promise（并发打开只建一次） */
    failed: false,      /* 构建失败（离线且从没建过）→ 给第三态文案 */
    items: [],          /* 当前可点的结果（显示顺序，已应用 30 条截断） */
    active: -1,         /* 键盘 ↑↓ 的当前位置 */
    composing: false,   /* 输入法组字中：不查 */
    timer: 0,           /* 防抖 */
    autoPausedBySearch: false,
    pendingHit: null,   /* 整页跳转后待上高亮的命中项 */
    hit: null           /* 已上的高亮：{ onScroll } —— 非空即表示「身上有标记」 */
  };

  /* ---- 折叠：1:1 逐码元映射，长度与入参完全相同 ---- */

  function foldChar(ch) {
    var c = ch.charCodeAt(0);
    if (c === 0x3000) return ' ';                    /* 全角空格 */
    if (c >= 0xFF01 && c <= 0xFF5E) c -= 0xFEE0;      /* 全角 ASCII → 半角 */
    if (c >= 0x41 && c <= 0x5A) c += 0x20;           /* A-Z → a-z */
    /* 代理对的单个码元原样返回：长度守恒，emoji 之类不会被拆坏 */
    return String.fromCharCode(c);
  }

  /** 1:1 折叠。**长度守恒是硬约束**，不能用 normalize('NFKC')（它会把 ㍿ → 株式会社）。 */
  function fold(text) {
    var s = String(text == null ? '' : text);
    var out = '';
    for (var i = 0; i < s.length; i++) out += foldChar(s.charAt(i));
    return out;
  }

  /* ---- 索引 ---- */

  function searchChapterList() {
    var list = window.CHAPTERS || [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      out.push({ file: list[i].file, title: list[i].title || list[i].file });
    }
    return out;
  }

  /** 从一组已取回的章节页里抽正文。选择器与顺序必须与 engine 完全一致（见段首说明）。 */
  function extractParas(doc) {
    var paras = [];
    var content = doc ? doc.querySelector('.chapter-content') : null;
    if (!content) return paras;
    var nodes = content.querySelectorAll('p');
    for (var i = 0; i < nodes.length; i++) {
      paras.push(nodes[i].textContent == null ? '' : nodes[i].textContent);
    }
    return paras;
  }

  function buildSearchIndex() {
    var list = searchChapterList();
    var jobs = [];
    for (var i = 0; i < list.length; i++) {
      jobs.push(function (ch) {
        return fetchChapterDoc(ch.file).then(function (doc) {
          return { file: ch.file, title: ch.title, paras: extractParas(doc) };
        });
      }(list[i]));
    }
    return Promise.all(jobs).then(function (chapters) {
      return { v: 1, builtAt: Date.now(), chapters: chapters };
    });
  }

  /** 取索引：建过就直接用；并发调用共用同一个 Promise；失败重试 1 次。 */
  function ensureSearchIndex() {
    if (searchState.index) return Promise.resolve(searchState.index);
    if (searchState.building) return searchState.building;

    var attempt = 0;
    function run() {
      attempt += 1;
      return buildSearchIndex().then(function (idx) {
        searchState.index = idx;
        searchState.failed = false;
        searchState.building = null;
        return idx;
      }, function (err) {
        if (attempt < 2) return run();
        searchState.building = null;
        searchState.failed = true;
        throw err;
      });
    }
    searchState.building = run();
    return searchState.building;
  }

  /* ---- 查询 ---- */

  /** 查询词：折叠后 trim，按空白切，AND 语义。返回折叠过的词（用于比对）。 */
  function queryTerms(raw) {
    var folded = fold(raw).trim();
    if (!folded) return [];
    var parts = folded.split(/\s+/);
    var out = [];
    for (var i = 0; i < parts.length; i++) {
      if (parts[i]) out.push(parts[i]);
    }
    return out;
  }

  /** 全表线性扫描（405 段实测 0.016–0.048ms）。
   *  @returns {{terms: string[], total: number, chapters: number, groups: Array}} */
  function runQuery(raw) {
    var terms = queryTerms(raw);
    var result = { terms: terms, total: 0, chapters: 0, groups: [] };
    if (!terms.length || !searchState.index) return result;

    var lead = terms[0];
    var chapters = searchState.index.chapters;
    for (var c = 0; c < chapters.length; c++) {
      var ch = chapters[c];
      var hits = [];
      for (var p = 0; p < ch.paras.length; p++) {
        var folded = fold(ch.paras[p]);
        /* 先判其余词（AND）：不满足就整段跳过，连 lead 都不用扫 */
        var all = true;
        for (var t = 1; t < terms.length; t++) {
          if (folded.indexOf(terms[t]) < 0) { all = false; break; }
        }
        if (!all) continue;
        var from = 0;
        var occ = 0;
        var at = folded.indexOf(lead, from);
        while (at >= 0) {
          hits.push({ i: p, at: at, occ: occ, text: ch.paras[p] });
          occ += 1;
          from = at + Math.max(1, lead.length);
          at = folded.indexOf(lead, from);
        }
      }
      if (hits.length) {
        result.groups.push({ file: ch.file, title: ch.title, hits: hits });
        result.total += hits.length;
        result.chapters += 1;
      }
    }
    return result;
  }

  /* ---- 片段与高亮记号（列表与正文共用 .search-hit 一套样式） ---- */

  /** 在一段窗口文本里把所有查询词包成 <mark class="search-hit">。
   *  重叠的区间先合并，避免嵌套 <mark>（嵌套会让高亮叠成两层底色）。 */
  function markTerms(windowText, terms) {
    var folded = fold(windowText);
    var ranges = [];
    for (var t = 0; t < terms.length; t++) {
      var from = 0;
      var at = folded.indexOf(terms[t], from);
      while (at >= 0) {
        ranges.push([at, at + terms[t].length]);
        from = at + Math.max(1, terms[t].length);
        at = folded.indexOf(terms[t], from);
      }
    }
    if (!ranges.length) return escapeHtml(windowText);
    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (var i = 0; i < ranges.length; i++) {
      var last = merged[merged.length - 1];
      if (last && ranges[i][0] <= last[1]) {
        if (ranges[i][1] > last[1]) last[1] = ranges[i][1];
      } else {
        merged.push([ranges[i][0], ranges[i][1]]);
      }
    }
    var html = '';
    var pos = 0;
    for (var k = 0; k < merged.length; k++) {
      var s = merged[k][0];
      var e = merged[k][1];
      html += escapeHtml(windowText.slice(pos, s));
      html += '<mark class="search-hit">' + escapeHtml(windowText.slice(s, e)) + '</mark>';
      pos = e;
    }
    html += escapeHtml(windowText.slice(pos));
    return html;
  }

  /** 约 30 字的上下文，命中词前后各留一点。截断处用 … */
  function snippetHtml(text, at, terms) {
    var start = Math.max(0, at - SEARCH_SNIPPET_BEFORE);
    var end = Math.min(text.length, at + terms[0].length + SEARCH_SNIPPET_AFTER);
    var win = text.slice(start, end);
    return (start > 0 ? '…' : '') + markTerms(win, terms) + (end < text.length ? '…' : '');
  }

  /* ---- 结果排布：章序 → 章内出现顺序，同段最多 2 条，总量 30 条 ---- */

  function planResults(result) {
    var plan = [];
    var shown = 0;
    var rest = 0;
    for (var g = 0; g < result.groups.length; g++) {
      var group = result.groups[g];
      var perPara = {};
      for (var h = 0; h < group.hits.length; h++) {
        var pi = group.hits[h].i;
        perPara[pi] = (perPara[pi] || 0) + 1;
      }
      var seen = {};
      var ordinal = 0;
      for (var k = 0; k < group.hits.length; k++) {
        var hit = group.hits[k];
        ordinal += 1;
        if (shown >= SEARCH_MAX_ITEMS) { rest += 1; continue; }
        seen[hit.i] = seen[hit.i] || 0;
        if (seen[hit.i] >= SEARCH_MAX_PER_PARA) continue;   /* 折叠行已经代表它了 */
        seen[hit.i] += 1;
        plan.push({
          kind: 'item',
          file: group.file,
          title: group.title,
          ordinal: ordinal,
          i: hit.i,
          at: hit.at,
          occ: hit.occ,
          text: hit.text,
          terms: result.terms
        });
        shown += 1;
        if (seen[hit.i] === SEARCH_MAX_PER_PARA && perPara[hit.i] > SEARCH_MAX_PER_PARA) {
          plan.push({ kind: 'fold', n: perPara[hit.i] - SEARCH_MAX_PER_PARA });
        }
      }
    }
    if (rest > 0) plan.push({ kind: 'more', n: rest });
    return plan;
  }

  /* ---- 面板 ---- */

  function searchInputEl() { return document.getElementById('searchInput'); }

  function searchQueryText() {
    var input = searchInputEl();
    return input ? String(input.value || '') : '';
  }

  function offlineNote() {
    return (navigator.onLine === false)
      ? '<span class="search-offline">离线 · 正在搜本机缓存的内容</span>'
      : '';
  }

  function pendingNote() {
    if (!searchState.failed) {
      return { cls: 'search-pending', text: '正在准备全书正文…' };
    }
    return (navigator.onLine === false)
      ? { cls: 'search-offline', text: '离线 · 全书正文还没准备好，联网后会自动补齐' }
      : { cls: 'search-pending', text: '没能取到正文，关掉面板再开一次试试' };
  }

  /** 把「当前状态 + 当前输入」画成汇总行与结果列表。所有状态都从这里收口，
   *  所以索引就绪、离线切换、输入变化走的都是同一条渲染路径。 */
  function refreshSearchPanel() {
    var listEl = document.getElementById('searchList');
    var summaryEl = document.getElementById('searchSummary');
    if (!listEl || !summaryEl) return;

    var total = (window.CHAPTERS || []).length;
    var q = searchQueryText();
    var terms = queryTerms(q);
    var ready = !!searchState.index;
    var listHtml = '';
    var summaryHtml = '';
    var items = [];

    if (!ready) {
      /* 索引还没好：先给范围说明 + 等待态（不是空列表） */
      var note = pendingNote();
      summaryHtml = '搜索 ' + total + ' 章正文' + '<span class="' + note.cls + '">' + note.text + '</span>';
      if (terms.length) listHtml = '<div class="search-empty">' + note.text + '</div>';
    } else if (!terms.length) {
      /* 空输入：只显示范围说明，不显示任何历史/推荐（PRD P0-7） */
      summaryHtml = '搜索 ' + total + ' 章正文' + offlineNote();
    } else {
      var result = runQuery(q);
      if (!result.total) {
        summaryHtml = '搜索 ' + total + ' 章正文' + offlineNote();
        listHtml = '<div class="search-empty">' + total + ' 章里还没有出现过「' +
          escapeHtml(q.trim()) + '」<br>换个更短的说法试试，比如只搜两个字。</div>';
      } else {
        summaryHtml = total + ' 章共 ' + result.total + ' 处 · 涉及 ' + result.chapters + ' 章' + offlineNote();
        var plan = planResults(result);
        for (var i = 0; i < plan.length; i++) {
          var step = plan[i];
          if (step.kind === 'item') {
            var idx = items.length;
            items.push(step);
            /* data-para = engine 口径的段序号（0 基全量）：同一段最多展开 2 条这条规矩
               因此可以被结构性断言（数 DOM），而不是去匹配「本段另有 N 处」那串汉字。 */
            listHtml += '<button type="button" class="search-item' + (idx === searchState.active ? ' is-active' : '') +
              '" data-idx="' + idx + '" data-para="' + step.i + '">' +
              '<span class="search-item-meta">' + escapeHtml(step.title) + ' · 第 ' + step.ordinal + ' 处</span>' +
              '<span class="search-item-text">' + snippetHtml(step.text, step.at, result.terms) + '</span>' +
              '</button>';
          } else if (step.kind === 'fold') {
            /* 两种「省略行」各带一个语义类名：折叠（同段超出 2 条）与截断（总量超 30 条）。
               断言按类名数节点，文案怎么改都不会红。 */
            listHtml += '<div class="search-more search-more-fold">本段另有 ' + step.n + ' 处</div>';
          } else if (step.kind === 'more') {
            listHtml += '<div class="search-more search-more-rest">还有 ' + step.n + ' 处未显示</div>';
          }
        }
      }
    }

    searchState.items = items;
    if (searchState.active >= items.length) searchState.active = items.length - 1;
    summaryEl.innerHTML = summaryHtml;
    listEl.innerHTML = listHtml;
  }

  function scheduleSearch(delay) {
    if (searchState.timer) { clearTimeout(searchState.timer); searchState.timer = 0; }
    var wait = typeof delay === 'number' ? delay : SEARCH_DEBOUNCE;
    searchState.timer = setTimeout(function () {
      searchState.timer = 0;
      refreshSearchPanel();
    }, wait);
  }

  function onSearchInput(e) {
    /* 输入法未上屏不查：否则打字过程中会闪出一串无关结果（PRD 2.2）。
       两个判据都要：composing 兜「组字期间连续的 input」，isComposing 兜单次事件。 */
    if (searchState.composing || (e && e.isComposing)) return;
    scheduleSearch();
  }

  function setActiveItem(idx) {
    var items = searchState.items;
    if (!items.length) return;
    if (idx < 0) idx = items.length - 1;
    if (idx >= items.length) idx = 0;
    searchState.active = idx;
    var nodes = document.querySelectorAll('#searchList .search-item');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].classList.toggle('is-active', i === idx);
    }
    if (nodes[idx] && nodes[idx].scrollIntoView) {
      nodes[idx].scrollIntoView({ block: 'nearest' });
    }
  }

  function onSearchKeydown(e) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveItem(searchState.active + 1);
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveItem(searchState.active - 1);
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      var idx = searchState.active >= 0 ? searchState.active : 0;
      if (searchState.items.length) {
        setActiveItem(idx);
        jumpToHit(searchState.items[idx]);
      }
      return;
    }
    /* Esc 交给 initModalKeys 的统一逐层关闭链，这里不拦 */
  }

  function initSearchPanel() {
    if (document.getElementById('searchOverlay')) return;
    var ov = document.createElement('div');
    ov.id = 'searchOverlay';
    ov.className = 'modal-overlay';
    ov.innerHTML =
      '<div class="modal-backdrop"></div>' +
      '<div class="modal-panel search-modal" role="dialog" aria-modal="true" aria-label="全书搜索">' +
        '<div class="modal-grabber" aria-hidden="true"></div>' +
        '<div class="modal-header"><span>搜索</span>' +
          '<button type="button" class="modal-close" onclick="closeSearch()" aria-label="关闭搜索">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
          '</button>' +
        '</div>' +
        '<div class="search-field">' +
          '<input type="search" id="searchInput" inputmode="search" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" placeholder="搜正文里的字或词" aria-label="搜索正文">' +
        '</div>' +
        '<div class="search-summary" id="searchSummary"></div>' +
        '<div class="modal-body search-list" id="searchList"></div>' +
      '</div>';
    (document.querySelector('.reading-wrapper') || document.body).appendChild(ov);
    ov.querySelector('.modal-backdrop').addEventListener('click', closeSearch);
    initSheetDrag(ov, function() { closeSearch(); });

    var input = ov.querySelector('#searchInput');
    input.addEventListener('input', onSearchInput);
    input.addEventListener('compositionstart', function () { searchState.composing = true; });
    input.addEventListener('compositionend', function () {
      searchState.composing = false;
      scheduleSearch(0);   /* 上屏了立刻查，不再等防抖 */
    });
    input.addEventListener('keydown', onSearchKeydown);

    ov.querySelector('#searchList').addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('.search-item') : null;
      if (!btn) return;
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (isNaN(idx)) return;
      setActiveItem(idx);
      jumpToHit(searchState.items[idx]);
    });

    refreshSearchPanel();
  }

  window.openSearch = function(initialQuery) {
    if (!LY.flags.isOn('search')) { showToast('搜索暂时关闭'); return; }
    initSearchPanel();
    var ov = document.getElementById('searchOverlay');
    if (!ov) return;
    clearHit();   /* 再开面板 → 上次那次命中的标记一律清掉（PRD 2.6.4） */

    var input = searchInputEl();
    if (input && typeof initialQuery === 'string' && initialQuery) input.value = initialQuery;

    openSheet(ov);   /* 与目录/设置/摘句同一套：清掉上一手拖动留下的内联位移 */

    /* 面板开着时自动滚屏不该继续往下走；关掉再按原状态恢复（PRD 2.1） */
    if (LY.engine && LY.engine.autoScroll && LY.engine.autoScroll.active && !LY.engine.autoScroll.paused) {
      searchState.autoPausedBySearch = true;
      pauseAutoScroll(true);
    }

    /* 焦点必须在这个同步栈里给：iOS 只在用户手势的同步栈内认「唤起软键盘」 */
    if (input) { try { input.focus(); } catch (e) { /* 忽略 */ } }

    refreshSearchPanel();
    ensureSearchIndex().then(refreshSearchPanel, refreshSearchPanel);
  };

  window.closeSearch = function() {
    var ov = document.getElementById('searchOverlay');
    if (ov) closeSheet(ov);
    if (searchState.timer) { clearTimeout(searchState.timer); searchState.timer = 0; }
    if (searchState.autoPausedBySearch) {
      searchState.autoPausedBySearch = false;
      if (LY.engine && LY.engine.autoScroll && LY.engine.autoScroll.active) pauseAutoScroll(false);
    }
    if (state.barsVisible) startAutoClose();
  };

  function clearHit() {
    var marks = document.querySelectorAll('.chapter-content mark.search-hit');
    for (var i = 0; i < marks.length; i++) {
      var mark = marks[i];
      var parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      if (parent.normalize) parent.normalize();
    }
    if (searchState.hit && searchState.hit.onScroll) {
      window.removeEventListener('scroll', searchState.hit.onScroll);
    }
    searchState.hit = null;
  }

  var SEARCH_LANDING_RATIO = 1 / 3;

  /** 按 Range 把 [start, end) 包成 <mark>。逐文本节点切开，因此段落被 <span> 切碎时也对。
   *  @returns {Element[]} 生成的 mark 列表 */
  function wrapTextRange(root, start, end) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    var node = walker.nextNode();
    while (node) { nodes.push(node); node = walker.nextNode(); }

    var made = [];
    var pos = 0;
    for (var i = 0; i < nodes.length; i++) {
      var textNode = nodes[i];
      var len = textNode.nodeValue ? textNode.nodeValue.length : 0;
      var nodeStart = pos;
      var nodeEnd = pos + len;
      pos = nodeEnd;
      if (nodeEnd <= start || nodeStart >= end) continue;

      var from = Math.max(0, start - nodeStart);
      var to = Math.min(len, end - nodeStart);
      if (to <= from) continue;

      var target = textNode;
      if (from > 0) target = target.splitText(from);
      if (to - from < (target.nodeValue || '').length) target.splitText(to - from);

      var mark = document.createElement('mark');
      mark.className = 'search-hit';
      var parent = target.parentNode;
      if (!parent) continue;
      parent.insertBefore(mark, target);
      mark.appendChild(target);
      made.push(mark);
    }
    return made;
  }

  /** 把一段文字里所有查询词的位置算成合并后的区间（重叠先并掉，免得 <mark> 套 <mark>）。 */
  function termRanges(text, terms) {
    var folded = fold(text);
    var ranges = [];
    for (var t = 0; t < terms.length; t++) {
      var term = terms[t];
      if (!term) continue;
      var from = 0;
      var at = folded.indexOf(term, from);
      while (at >= 0) {
        ranges.push([at, at + term.length]);
        from = at + Math.max(1, term.length);
        at = folded.indexOf(term, from);
      }
    }
    if (!ranges.length) return [];
    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (var i = 0; i < ranges.length; i++) {
      var last = merged[merged.length - 1];
      if (last && ranges[i][0] <= last[1]) {
        if (ranges[i][1] > last[1]) last[1] = ranges[i][1];
      } else {
        merged.push([ranges[i][0], ranges[i][1]]);
      }
    }
    return merged;
  }

  /** 在落地后的真实段落里重找第 item.occ 次那个词，找到才上标记。
   *  @returns {boolean} 是否真的标上了 */
  function markHit(p, item) {
    if (!p || !item || !item.terms || !item.terms.length) return false;
    var text = p.textContent || '';
    var lead = item.terms[0];
    var want = item.occ || 0;

    /* 这一段里 lead 的各次出现（按顺序）。第 want 个才是读者点的那一处；
       不存在就说明正文已被改写（例如弯引号换成直角引号），安静降级为只落位。 */
    var leadRanges = termRanges(text, [lead]);
    if (!leadRanges.length || !leadRanges[want]) return false;

    /* 多词 AND 时其余词也一起标：让读者一眼看全「这句话里两个词都在哪」 */
    var all = leadRanges.slice();
    for (var t = 1; t < item.terms.length; t++) {
      var extra = termRanges(text, [item.terms[t]]);
      for (var e = 0; e < extra.length; e++) all.push(extra[e]);
    }
    all.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (var m = 0; m < all.length; m++) {
      var last = merged[merged.length - 1];
      if (last && all[m][0] <= last[1]) {
        if (all[m][1] > last[1]) last[1] = all[m][1];
      } else {
        merged.push([all[m][0], all[m][1]]);
      }
    }

    var made = 0;
    for (var r = 0; r < merged.length; r++) {
      made += wrapTextRange(p, merged[r][0], merged[r][1]).length;
    }
    return made > 0;
  }

  /** 高亮是一次的：触碰正文 / 滚开约两屏 / 再开面板，三处都清。 */
  function armHitDisposers() {
    if (searchState.hit && searchState.hit.onScroll) {
      window.removeEventListener('scroll', searchState.hit.onScroll);
    }
    var y0 = window.scrollY;
    var onScroll = function() {
      if (Math.abs(window.scrollY - y0) > window.innerHeight * 2) clearHit();
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    searchState.hit = { onScroll: onScroll };
  }

  /** 轻触正文即消退。用 document 上的 pointerdown（捕获阶段），只挂一次。 */
  function initHitDisposers() {
    document.addEventListener('pointerdown', function() {
      if (searchState.hit) clearHit();
    }, true);
  }

  function landInBlock(block, item, keepRestoring) {
    if (!block || !item) return false;
    clearHit();
    if (!keepRestoring) markUserScroll();
    scrollToAnchorIn(block, { p: 0, i: item.i, o: 0 }, SEARCH_LANDING_RATIO);
    var paras = block.querySelectorAll('.chapter-content p');
    var target = paras[item.i] || null;
    if (target && markHit(target, item)) armHitDisposers();
    return true;
  }

  function jumpToHit(item) {
    if (!item || typeof item.i !== 'number') return;
    var file = item.file;
    var anchor = { p: 0, i: item.i, o: 0 };

    closeSearch();

    var block = blockByFile(file);
    if (block) {
      landInBlock(block, item, false);
      return;
    }

    if (document.querySelectorAll('.chapter-block').length <= 1) {
      setLanding(anchor, SEARCH_LANDING_RATIO);
      goToChapter(file, '', function() {
        landInBlock(blockByFile(file), item, true);
      });
      return;
    }

    try {
      sessionStorage.setItem(SEARCH_JUMP_KEY, JSON.stringify({
        file: file,
        i: item.i,
        occ: item.occ || 0,
        terms: item.terms || [],
        q: searchQueryText(),
        at: Date.now()
      }));
    } catch (e) { /* 无痕模式：最坏就是落在章首，不白屏、不丢章 */ }
    window.location.href = new URL(file, window.location.href).href;
  }

  /** 整页跳转落地后：init() 里读一次意图（读完即删），交给 engine 的 landing 落位，
   *  并把待上高亮的命中项留在 searchState 里，等 init() 末尾补标记。 */
  function readJumpIntent() {
    var raw = '';
    try { raw = sessionStorage.getItem(SEARCH_JUMP_KEY) || ''; } catch (e) { raw = ''; }
    if (!raw) return null;
    try { sessionStorage.removeItem(SEARCH_JUMP_KEY); } catch (e) { /* 忽略 */ }
    var intent = null;
    try { intent = JSON.parse(raw); } catch (e) { return null; }
    if (!intent || typeof intent.i !== 'number' || intent.i < 0) return null;
    if (Date.now() - (intent.at || 0) > SEARCH_JUMP_TTL) return null;
    if (intent.file !== getCurrentFileName()) return null;
    return intent;
  }

  /** 必须晚于 initReadingAids()：它会用快照重建正文（article.innerHTML = snap.html），
   *  早于它上标记就等于白上 —— 会被整段冲掉，而且不报错。 */
  function flushPendingHighlight() {
    var item = searchState.pendingHit;
    searchState.pendingHit = null;
    if (!item) return;
    var block = blockByFile(item.file) || (LY.engine && LY.engine.currentBlock ? LY.engine.currentBlock() : null);
    landInBlock(block, item, true);
  }

  var dataMode = 'export';

  var dataConfirmUntil = 0;

  var exportReadyFlag = true;
  var exportReady = Promise.resolve();

  function formatDuration(sec) {
    if (!sec) return '0 分钟';
    if (sec < 60) return '不到 1 分钟';
    var min = Math.round(sec / 60);
    if (min < 60) return min + ' 分钟';
    var h = Math.floor(min / 60);
    var m = min % 60;
    return m ? h + ' 小时 ' + m + ' 分钟' : h + ' 小时';
  }

  function openDataModal(mode) {
    if (!LY.flags.isOn('backup')) { showToast('数据备份暂时关闭'); return; }
    var ov = document.getElementById('dataOverlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'dataOverlay';
      ov.className = 'modal-overlay';
      ov.innerHTML =
        '<div class="modal-backdrop"></div>' +
        '<div class="modal-panel data-modal" role="dialog" aria-modal="true" aria-label="阅读数据">' +
          '<div class="modal-grabber" aria-hidden="true"></div>' +
          '<div class="modal-header"><span id="dataTitle">阅读数据</span>' +
            '<button class="modal-close" onclick="closeDataModal()">' +
              '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>' +
            '</button>' +
          '</div>' +
          '<div class="modal-body">' +
            '<div class="data-hint" id="dataHint"></div>' +
            '<textarea id="dataText" spellcheck="false" autocapitalize="off" autocorrect="off" placeholder="在这里粘贴备份内容"></textarea>' +
            '<div class="data-actions">' +
              '<button class="mode-toggle-btn" id="dataPrimary" onclick="dataPrimaryAction()">复制</button>' +
              '<button class="mode-toggle-btn" onclick="dataDownload()" id="dataDownloadBtn">存为文件</button>' +
            '</div>' +
          '</div>' +
        '</div>';
      (document.querySelector('.reading-wrapper') || document.body).appendChild(ov);
      ov.querySelector('.modal-backdrop').addEventListener('click', closeDataModal);
      initSheetDrag(ov, function() { closeDataModal(); });
    }

    dataMode = mode;
    dataConfirmUntil = 0;
    var title = document.getElementById('dataTitle');
    var hint = document.getElementById('dataHint');
    var ta = document.getElementById('dataText');
    var primary = document.getElementById('dataPrimary');
    var dl = document.getElementById('dataDownloadBtn');

    if (mode === 'export') {
      var base = collectReaderData();
      var shell = window.LinyuanApp;
      /* v1.9.0 起壳侧有 bridge.saveText，native-bridge.js 会把 blob 下载接到
         它上面；更老的壳没有这个方法时仍隐藏，免得点了没反应。 */
      var canSave = !shell || typeof shell.saveText === 'function';
      title.textContent = '备份阅读数据';
      hint.textContent = '包含 ' + base.summary.chapters + ' 章的进度、' +
        base.summary.quotes + ' 条摘句、阅读 ' + formatDuration(base.summary.seconds) +
        '。正在整理自定义字体…';
      /* 先落一份旧格式的可复制内容：IDB 打开慢 / 被禁时也不会对着空框。
         就绪后原地换成带 bridge:1 + fonts[] 的完整备份。 */
      ta.value = JSON.stringify(base, null, 2);
      ta.setAttribute('readonly', 'readonly');
      primary.textContent = '复制';
      dl.style.display = canSave ? '' : 'none';
      dl.textContent = shell ? '存到手机' : '存为文件';

      exportReadyFlag = false;
      exportReady = collectReaderDataAsync().then(function (payload) {
        exportReadyFlag = true;
        /* 读者可能已经关掉面板、甚至切到「恢复数据」：别把导出内容写进导入框 */
        if (dataMode !== 'export') return payload;
        var cur = document.getElementById('dataText');
        var h = document.getElementById('dataHint');
        if (cur) cur.value = JSON.stringify(payload, null, 2);
        if (h) {
          h.textContent = '包含 ' + payload.summary.chapters + ' 章的进度、' +
            payload.summary.quotes + ' 条摘句、阅读 ' + formatDuration(payload.summary.seconds) +
            '，以及 ' + payload.fonts.length + ' 个自定义字体。' +
            (shell ? '升级到新版 App 前，请点「存到手机」留好这份备份。'
                   : '复制后自己存好，换设备时用「恢复数据」贴回来。');
        }
        return payload;
      }, function () {
        /* 兜底：连 collectReaderDataAsync 都炸了，也要给一份合法的完整备份 */
        exportReadyFlag = true;
        var payload = collectReaderData();
        payload.bridge = 1;
        payload.fonts = [];
        if (dataMode === 'export') {
          var cur = document.getElementById('dataText');
          if (cur) cur.value = JSON.stringify(payload, null, 2);
        }
        return payload;
      });
    } else {
      title.textContent = '恢复阅读数据';
      hint.textContent = '把备份内容整段贴进下面的框里，会覆盖这台设备上现有的进度、摘句和设置。';
      ta.value = '';
      ta.removeAttribute('readonly');
      primary.textContent = '导入并覆盖';
      dl.style.display = 'none';
      exportReadyFlag = true;
      exportReady = Promise.resolve();
    }

    openSheet(ov);
    if (mode === 'import') setTimeout(function() { ta.focus(); }, 220);
  }

  window.openDataModal = openDataModal;

  window.closeDataModal = function() {
    var ov = document.getElementById('dataOverlay');
    if (!ov) return;
    closeSheet(ov);
    if (state.barsVisible) startAutoClose();
  };

  window.dataPrimaryAction = function() {
    if (dataMode === 'export') {
      /* 绝不让读者复制到「还没带上字体的半成品」。这里不异步等待：
         clipboard.writeText 需要用户手势，等 Promise 会把手势丢掉。 */
      if (!exportReadyFlag) { showToast('正在整理备份，请稍候再点'); return; }
      var ta = document.getElementById('dataText');
      copyText(ta.value).then(function() {
        showToast('备份内容已复制');
      }, function() {
        showToast('请长按文本框，全选复制');
        ta.focus();
        ta.setSelectionRange(0, ta.value.length);
      });
      return;
    }
    /* 导入会覆盖现有数据：第一次点击只「上膛」，3 秒内再点一次才真的写入 */
    var primary = document.getElementById('dataPrimary');
    var now = Date.now();
    if (now > dataConfirmUntil) {
      dataConfirmUntil = now + 3000;
      primary.textContent = '确认覆盖？';
      setTimeout(function() {
        if (Date.now() >= dataConfirmUntil && dataMode === 'import') {
          var btn = document.getElementById('dataPrimary');
          if (btn) btn.textContent = '导入并覆盖';
        }
      }, 3100);
      return;
    }
    dataConfirmUntil = 0;
    var err = importReaderData(document.getElementById('dataText').value);
    if (err) {
      showToast(err);
      primary.textContent = '导入并覆盖';
      return;
    }
    showToast('已恢复，正在重新载入…');
    setTimeout(function() { window.location.reload(); }, 700);
  };

  window.dataDownload = function() {
    /* 等 exportReady 是为了「存到手机」拿到的必然是带 fonts[] 的完整备份。
       绝大多数时候字体早就读完了，走同步分支，保留 a.click() 的用户手势。 */
    function doDownload() {
      try {
        var blob = new Blob([document.getElementById('dataText').value], { type: 'application/json' });
        var url = URL.createObjectURL(blob);
        var a = document.createElement('a');
        var d = new Date();
        a.href = url;
        a.download = '临渊羡鱼-阅读数据-' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '.json';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(function() { URL.revokeObjectURL(url); }, 4000);
      } catch (e) {
        showToast('无法保存文件，请改用复制');
      }
    }
    if (exportReadyFlag) { doDownload(); return; }
    exportReady.then(doDownload);
  };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function(resolve, reject) {
      var ta = document.getElementById('dataText');
      if (!ta) { reject(); return; }
      ta.removeAttribute('readonly');
      ta.focus();
      ta.setSelectionRange(0, text.length);
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      ta.setAttribute('readonly', 'readonly');
      ok ? resolve() : reject();
    });
  }

  var readingAids = {
    dialogue: localStorage.getItem('reader-dialogue') === '1',
    cornerQuotes: localStorage.getItem('reader-cornerquotes') === '1',
    keepAwake: localStorage.getItem('reader-keepawake') !== '0',
    remainTime: localStorage.getItem('reader-remaintime') !== '0'
  };

  var READER_KEYS = {
    dialogue: 'reader-dialogue',
    cornerQuotes: 'reader-cornerquotes',
    keepAwake: 'reader-keepawake',
    remainTime: 'reader-remaintime'
  };

  /* 一章一份快照：无限流下一页里可能有好几章，用单一变量只记得住第一章，
     后面接上来的章节开关就会失效（或者被第一章的快照整段冲掉）。 */

  var contentSnapshots = [];   /* [{ el, html }] */

  var wakeSentinel = null;

  function snapshotOf(article) {
    for (var i = 0; i < contentSnapshots.length; i++) {
      if (contentSnapshots[i].el === article) return contentSnapshots[i];
    }
    var snap = { el: article, html: article.innerHTML };
    contentSnapshots.push(snap);
    return snap;
  }

  function captureContent(root) {
    (root || document).querySelectorAll('.chapter-content').forEach(snapshotOf);
  }

  /* 以快照为源重建正文：先做引号替换，再按需包裹对话。
     root 给定时只处理它里面的章（新接上来的那一块）。 */

  function renderContentDecorations(root) {
    contentSnapshots.forEach(function (snap) {
      if (!snap.el.isConnected) return;
      if (root && !root.contains(snap.el)) return;
      renderOneContent(snap);
    });
  }

  function renderOneContent(snap) {
    var article = snap.el;
    if (!readingAids.dialogue && !readingAids.cornerQuotes) {
      article.innerHTML = snap.html;
      return;
    }
    var holder = document.createElement('div');
    holder.innerHTML = snap.html;
    var walker = document.createTreeWalker(holder, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    var open = readingAids.cornerQuotes ? '\u300c' : '\u201c';
    var close = readingAids.cornerQuotes ? '\u300d' : '\u201d';

    nodes.forEach(function (node) {
      var text = node.nodeValue;
      if (!text) return;
      if (readingAids.cornerQuotes) {
        text = text.replace(/\u201c/g, '\u300c').replace(/\u201d/g, '\u300d');
      }
      if (!readingAids.dialogue) {
        node.nodeValue = text;
        return;
      }
      var frag = document.createDocumentFragment();
      var i = 0;
      while (i < text.length) {
        var start = text.indexOf(open, i);
        if (start < 0) { frag.appendChild(document.createTextNode(text.slice(i))); break; }
        var end = text.indexOf(close, start + 1);
        if (end < 0) { frag.appendChild(document.createTextNode(text.slice(i))); break; }
        if (start > i) frag.appendChild(document.createTextNode(text.slice(i, start)));
        var span = document.createElement('span');
        span.className = 'dlg';
        span.textContent = text.slice(start, end + 1);
        frag.appendChild(span);
        i = end + 1;
      }
      node.parentNode.replaceChild(frag, node);
    });
    article.innerHTML = holder.innerHTML;
  }

  function applyKeepAwake() {
    var on = !!readingAids.keepAwake;
    var bridge = window.LinyuanApp;
    if (bridge && typeof bridge.setKeepScreenOn === 'function') {
      try { bridge.setKeepScreenOn(on); } catch (e) { /* 忽略 */ }
      return;
    }
    if (!navigator.wakeLock) return;
    if (on) {
      if (wakeSentinel) return;
      navigator.wakeLock.request('screen').then(function (sentinel) {
        wakeSentinel = sentinel;
        sentinel.addEventListener('release', function () { wakeSentinel = null; });
      }).catch(function () { wakeSentinel = null; });
    } else if (wakeSentinel) {
      try { wakeSentinel.release(); } catch (e) { /* 忽略 */ }
      wakeSentinel = null;
    }
  }

  function releaseKeepAwake() {
    var bridge = window.LinyuanApp;
    if (bridge && typeof bridge.setKeepScreenOn === 'function') {
      try { bridge.setKeepScreenOn(false); } catch (e) { /* 忽略 */ }
    }
    if (wakeSentinel) {
      try { wakeSentinel.release(); } catch (e) { /* 忽略 */ }
      wakeSentinel = null;
    }
  }

  /* 剩余阅读时间：按中文字数折算（约 400 字/分钟），随滚动更新。
     口径是「本章还剩多少」——无限流下一页有好几章，按整页算会一直显示全书。 */

  function updateRemainTime() {
    var el = document.getElementById('readerRemain');
    if (!el) return;
    if (!readingAids.remainTime) { el.textContent = ''; return; }
    var block = LY.engine && LY.engine.currentBlock ? LY.engine.currentBlock() : null;
    var article = (block || document).querySelector('.chapter-content');
    if (!article) { el.textContent = ''; return; }
    var total = (article.textContent || '').replace(/\s+/g, '').length;
    var pct = block && LY.engine.getCurrentProgressPct ? LY.engine.getCurrentProgressPct() : 0;
    var left = Math.round(total * (1 - pct / 100));
    if (left <= 0) { el.textContent = ''; return; }
    var minutes = left / 400;
    el.textContent = '\u00b7 ' + (minutes < 1 ? '<1' : Math.round(minutes)) + ' \u5206';
  }

  function aidLabel(key) {
    var names = { dialogue: '对话高亮', cornerQuotes: '直角引号', keepAwake: '阅读常亮', remainTime: '剩余时间' };
    var on = readingAids[key];
    return names[key] + ' \u00b7 ' + (on ? '开' : '关');
  }

  function refreshAidButtons() {
    var keys = ['dialogue', 'cornerQuotes', 'keepAwake', 'remainTime'];
    keys.forEach(function (key) {
      var btn = document.querySelector('[data-aid="' + key + '"]');
      if (!btn) return;
      btn.textContent = aidLabel(key);
      btn.classList.toggle('is-on', !!readingAids[key]);
    });
  }

  window.toggleReadingAid = function (key) {
    if (!(key in readingAids)) return;
    if (!LY.flags.isOn('readingAids')) { showToast('阅读辅助暂时关闭'); return; }
    readingAids[key] = !readingAids[key];
    localStorage.setItem(READER_KEYS[key], readingAids[key] ? '1' : '0');
    if (key === 'dialogue' || key === 'cornerQuotes') renderContentDecorations();
    if (key === 'keepAwake') { readingAids.keepAwake ? applyKeepAwake() : releaseKeepAwake(); }
    if (key === 'remainTime') updateRemainTime();
    refreshAidButtons();
  };

  function initReadingAids() {
    captureContent();
    renderContentDecorations();
    applyKeepAwake();
    updateRemainTime();
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) releaseKeepAwake();
      else applyKeepAwake();
    });
    window.addEventListener('pagehide', releaseKeepAwake);
  }

  LY.ui = {
    init: init,
    syncProgress: updateProgressFill,
    onChapterEntered: onChapterEntered,
    ensureNext: appendNext,
    toast: showToast,
    hideBars: hideBars,
    startAutoClose: startAutoClose,
    stopAutoClose: stopAutoClose,
    closeSettings: function() { if (typeof closeSettings === 'function') closeSettings(); },
    isBarsVisible: function() { return !!state.barsVisible; },
    /* 索引的只读出口：给 e2e 与调试用，页面自身不消费（它只走 refreshSearchPanel） */
    searchIndex: function() { return searchState.index; },
    state: state
  };
})();
