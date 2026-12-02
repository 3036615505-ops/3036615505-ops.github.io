# 交接说明（下次动工先读这份）

> 最后更新：2026-11-29 · 对应 HEAD `0fb7ad0`（星图 / 工作台章节本次补写）
> 写给「几天后回来、已经忘了细节的自己」。README 讲**怎么改**，这份讲**现在是什么状态、哪里埋着坑**。
>
> **按日期追加的改动记录不在这份文件里**，在 `docs/CHANGELOG.md`。
> 分工只有一条判断：**「明年还成立吗？」成立 → 留在本文件；只在某天成立 → 写进 CHANGELOG。**
> 原来两者混在一起（910 行里 408 行是历史），找一条规则得先滚过一堆某天的改动记录。
>
> **「一页纸现状」里的数字受 `tools/check-docs.mjs` 守卫**（pre-push / CI 都跑）：
> 代码变了而这张表没跟上，push 会被拦。改表时跑 `node tools/check-docs.mjs --facts`
> 照抄「实际」那一列，不要反过来改代码去凑数字。README 与 PROJECT-OVERVIEW **不写**
> `?v=` / `linyuan-v` / 章数这类会变的数字，要数字就指向这张表。

## 一页纸现状

| 项 | 值 |
|---|---|
| 线上 | <https://zephyrw.site>（GitHub Pages，push 即发布） |
| 站点资源版本 | `?v=173`（全站 HTML 引用统一；楷体子集另有 `?f=` 缓存键） |
| SW 缓存名 | `linyuan-v118`（逐版记录在 `docs/SW-HISTORY.md`） |
| 内容契约 | `content/*.json`（manifest + 11 章 + 18 人）是 Android 原生版的数据源；由 `tools/gen-content.mjs` 从页面/数据源派生，`tools/check-content.mjs` 逐字守卫；**不进 PRECACHE、不带 `?v=`、不被任何页面引用**，改它既不升 `?v=` 也不升 `CACHE` |
| 阅读器模块 | dom 57 行 · flags 71 · store 328 · engine 531 · ui 4027 · 入口 30（行数由 `tools/compact-comments.py` 压过注释，只当量级看） |
| 样式 | `css/style.css` 5586 行（4 套主题令牌；文末「v10 · 2026-11-25 UI 改版」一层是平板双栏与各页改版，其后「v11 · 自由选句」一层是选区工具条与底纹，全部写在旧规则之后靠层叠覆盖） |
| 章节 | 11 章（3043 / 2553 / 2074 / 2451 / 2013 / 2184 / 2022 / 2339 / 2134 / 2463 / 3240 字，按 `CHAPTERS.words`），源稿在 `manuscript/`；`CHAPTERS` 带 `year`（四位数字）+ `date`/`dates`，首页光阴册按学年学期分段（标签如「二〇二二 · 高一上」，年级由 `COHORT_YEAR` 推出）；一章多日 → 日期列每 4 秒跳一格，章内日期（如第一章九月十七）插在场景切换后，不挂章末；与上一章同一天时用 `new-chapter.js --nodate`（数据照旧记日期供光阴册分组，但章节页不输出日期行） |
| 人物 | 18 人（新叶 7 / 青枝 4 / 乔木 7）**全部有立绘**（`assets/portrait-<slug>-1024.webp`，1024×960）；列表页 `novel/characters.html` + 每人一个详细页 `novel/character-*.html`；数据在 `js/characters-data.js`，由 `tools/make-characters.mjs` 生成。星图工作台的人物文字改动先写 `atlas/data/character-text.json`，点「同步到人物页」会执行 `tools/apply-character-text.mjs --write --gen`；飞书同步会覆盖这一层 |
| 字体 | 黑体/系统/楷体 + **导入自己的字体**（FontFace + IndexedDB，reader.ui.js `installUserFont`，详见 `app/FONT-BRIDGE.md`）。楷体子集 = **GB2312 一级常用字 3755 + 已用字 + ASCII + 标点 = 3924 字 / 900.6KB（主片 342.5 + 兜底片 558.1）**（`tools/make-kai-subset.py` 生成；**不在 SW 预缓存**，选楷体才懒加载；URL 里的 `?f=` 是字体缓存键，换字体必须 +1；要瘦身用 `--minimal` 回到「仅已用字」约 205KB）。两套自托管字体（站酷小薇、楷体子集）的 OFL 许可原文在 `assets/fonts/OFL-*.txt`。原始 `linyuan-kai.ttf`（1.73MB）已移出仓库，母版在仓库外 `_source-assets/assets/fonts/`。系统字体在 WebView 里拿不到 ROM 主题字体，这是 ROM 限制不是 bug |
| Android 壳 | v2.0.4 / versionCode 25（`app/version.json` 是唯一事实源，`node tools/check-apk.mjs` 守卫；v2.0.x 这几次发版的说明本文档没有记录，看提交历史。v1.9.3 及更早：v1.8.5 文件选择桥 →「导入自己的字体」在 App 里可用；v1.8.6 修更新包下载卡死；v1.8.7 修系统返回键直接退出；**v1.9.0 = A 档收官，壳进入封版状态**：桥接补丁下沉到站点 `js/native-bridge.js`（以后改桥不用发版）、原生分享桥、闪屏叠层淡出、onResume 补更新检查、锁竖屏。详见 `app/BACK-HANDLING.md`） |
| 校验 | 本地 pre-push 9 项 · CI 2 个 job（静态 10 步 + 端到端）· 端到端 206 项 |

## 星图与本地工作台（2026-11-29 起）

这是站点的一个**独立子产品**，不是读者阅读链路的一部分。目标是把人物、地点、关系、时间线、伏笔做成一份作者与 AI 共用的机器可读事实层，同时给读者一个可防剧透的星图页面。

| 内容 | 位置 | 状态 |
|---|---|---|
| 数据层 | `atlas/data/*.json` + `atlas/schema.json` | 一手维护；人物文本另有覆盖层 |
| 生成物 | `atlas/generated/*` | `node atlas/build.mjs` 产出，不手改 |
| 读者页 | `atlas/index.html` + `atlas/atlas.css` + `atlas/atlas.js` | 站点子页 `/atlas/`，默认只显示已发布章节内容 |
| AI 查询 | `atlas/query.mjs` + `atlas/prompts/*.md` | `context` 命令一次给全量上下文，证据/冲突只给 AI |
| 本地工作台 | `~/linyuan-atlas-studio/`（**仓库外**） | 原生 macOS 窗口 App，双击桌面「临渊星图.app」打开 |
| 推送入口 | 工作台顶栏「提交并推送」 | 只推 `~/linyuan-live`；PAT 存 macOS 钥匙串 |

**数据流**：

```
飞书人物设定 → js/characters-data.js → content/characters.json ┐
atlas/data/*.json                                              ├→ atlas/build.mjs → atlas/generated/* → /atlas/
atlas/data/character-text.json（工作台人物文字补丁）           ┘
```

`character-text.json` 只覆盖星图/读者页。要让小说人物页也跟着改，必须在工作台点「同步到人物页」，它执行 `node tools/apply-character-text.mjs --write --gen`，把补丁写回 `js/characters-data.js` 并重新生成同学录与 18 个详细页。**飞书下次 `sync-characters` 会覆盖这一层；补丁文件保留，可再次同步。**

读者页行为：默认按已发布章节过滤；完整视图经自定义剧透确认；人物面板可跳人物详情；事件面板显示地点/参与者、不再展示证据；返回操作放在面板底部；单指拖拽、双指捏合、滚轮缩放、画布边界钳制都已实现。图例在地图下方常驻，不挡移动端下滑。

**仍未做**：星图交互没有进入仓库内的 e2e；工作台本身不在 git；没有真机 iPhone/iPad 验收；AI 查询仍是 CLI，没有 MCP/HTTP 封装。

## 常用命令

下面这些命令都有 `npm run` 入口（`package.json`：零依赖，只有 `scripts`，脚本本身仍是唯一实现；
直接敲 `npm run` 可列出全部入口）。最常用的三条：`npm run verify`（pre-push 跑的那一串静态校验）、
`npm run verify:all`（再加上楷体与站酷小薇两款字体子集）、`npm run e2e`（端到端）。
`npm run stale` 单独列：它要拿 git 的远端提交当基准，换台没有远端引用的机器会自己跳过。

```bash
node tools/e2e.mjs                 # 206 项端到端（真浏览器，约 220 秒）
node tools/e2e.mjs --verbose       # 附带每项实测值
npx -p typescript tsc -p jsconfig.json --noEmit   # 类型检查（零产出）
node tools/bump-assets.mjs --write # 发版前必做：全站 ?v= 统一 +1
node tools/bump-assets.mjs --check # 只检查是否混版
node tools/bump-assets.mjs --stale # 内容变了但缓存键没变就报错并退出 1（pre-push 第 2 项）
                                   # 只改注释/纯数据时：ASSET_STALE_OK=1 显式放行
node tools/check-precache.mjs      # SW 预缓存：条目存在 + 引用闭环（页面引到的资源必须在 PRECACHE 或白名单里）
node tools/check-storage-boundary.mjs           # store 之外直写 localStorage 的次数只能减不能增（棘轮）
node tools/check-storage-boundary.mjs --write   # 确实减了之后，下调基线 tools/storage-boundary.json
node tools/manuscript-sync.mjs     # 正文与 manuscript/ 源稿逐字比对
node tools/check-apk.mjs           # 安装包与 version.json 的 size/sha256 是否一致
node tools/check-apk.mjs --write   # 打完新包后重算校验值（APK 与清单同一次提交）
node tools/check-docs.mjs          # 本文件「一页纸现状」的数字与代码是否一致
node tools/check-docs.mjs --facts  # 改本文件时打印代码里的实际数字
python tools/make-kai-subset.py --check            # 楷体子集是否覆盖正文
node new-chapter.js <原稿.md>       # 加新章节（会自动写 manuscript/）
node tools/render-chapter.mjs chapter-01   # **重新渲染已有章节**（md → 章节页，改稿用这个）
node tools/render-chapter.mjs --all --dry-run  # 只比对不写；不带 --dry-run 才落盘
node tools/sync-characters.mjs     # 拉飞书《人物设定》→ js/characters-data.js（默认 dry-run）
node tools/make-characters.mjs     # 改人物后重新生成同学录与详细页
python tools/make-portrait-thumbs.py  # 为 18 张立绘生成 128×150 缩略图（列表页用，母版留给详情页/灯箱）
node tools/make-sitemap.mjs        # 重生成 sitemap.xml（章节+人物+固定页，lastmod 取源稿 mtime）
node tools/make-announce.mjs      # 重生成 announce.json（「新章・<章名>」横幅的数据源，取章号最大者）
```

## 架构：五层，依赖单向

```
reader.js（入口，30 行）
   └─ reader.ui.js       界面：面板、工具栏、主题、字体、状态条、阅读辅助
        └─ reader.engine.js   引擎：百分比、段落锚点、位置恢复、自动滚屏、阅读计时
             └─ reader.store.js  存储：键名、schema+迁移、足迹、摘句、备份导入导出
reader.flags.js   远程开关（谁都能读）
reader.dom.js     DOM 工具 el()/html()/escapeHtml（谁都能用）
```

**规则**：跨层调用不改调用点，而是在文件头声明同名 shim。那份 shim 清单就是「本模块依赖外部什么」的完整答案——读一个文件就够，不用满仓库找。往 engine 里塞面板代码、往 store 里塞样式逻辑，等于把边界重新糊上。

## 数据模型（全在 localStorage）

| 键 | 内容 |
|---|---|
| `reader-schema` | 当前 v2 |
| `reader-pos-<id>` | 进度百分比 |
| `reader-anchor-<id>` | `{p,i,o}` 段落锚点（i=第几段，o=段内比例） |
| `reader-done-<id>` | 读完标记（≥95%） |
| `reader-footprints` | `{days, quotes, themeCounts, time, dayTime, v, ...}` |
| `reader-quotes` | 摘句正文 |
| `reader-theme` / `-fontsize` / `-fontfamily` / `-readwidth` | 版式偏好 |
| `reader-dialogue` / `-cornerquotes` / `-keepawake` / `-remaintime` | 阅读辅助四项 |
| `reader-autoscroll-speed` / `-swipe-hint` | 自动滚屏速度 / 首次手势提示 |

`<id>` 由路径生成：`/novel/chapter-02.html` → `-novel-chapter-02-html`。

加字段的流程：`normalizeFootprints` 补默认值 → `STORAGE_SCHEMA` +1 → `migrateStorage` 里写迁移。备份导出会自动带上所有 `reader-*` 键。

## 多机协作：版本号、同步与目录卫生

**「版本」有两个，平台限制只有一个。**

| 要改的东西 | 改在哪 | 有平台限制吗 |
|---|---|---|
| 站点资源版本 `?v=` + SW `CACHE` | 任何装了 Node 的机器 | **没有**。就是 `node tools/bump-assets.mjs --write`，Mac / Windows 完全一样 |
| App 版本 `versionCode` / `versionName`（`twa/app/build.gradle`） | 装了 Android SDK + JDK 的那台 | **有**。SDK 目前在 Windows 这台（`E:/novel-site/android-sdk`）；Mac 上若也装了 SDK 同样能打 |

所以「升版本号必须在 Windows 改」是句误解：站点版本号在哪台改都行，Mac 端已经改过很多次。
**只有要打 APK 时才必须去那台机器**，因为 Android SDK 只装在那里。

**GitHub 上的 `main` 是唯一真相，任何一台机器上的目录只是工作副本。** 没 push 的改动等于不存在——
换机器前先 push（或推分支），不要指望「另一台机器上那份」。

### 两台机器的分工

| 机器 | 路径 | 能做什么 |
|---|---|---|
| Windows | `E:/novel-site` | 全部；**打 APK 只能在这台**（Android SDK 在这里） |
| Mac | `~/linyuan-live` | 站点 / 样式 / 阅读器 JS / 跑 e2e；不能打 APK |

- **一台机器只留一个 clone。** 同一仓库放两三份（`xxx-fix`、`xxx.stale`）必然出现「我改的是哪一份」，
  而且旧副本会一路落后几十个提交。用完即删，下次 `git clone` 一分钟。
- 目录别用域名命名（`3036615505-ops.github.io` 看着像发布源，其实只是一份副本）。

### 开工 / 收工（两台一样）

工作台顶栏「提交并推送」等价于下面 `git add -A && git commit && git push origin main`，只在 `~/linyuan-live` 执行；它不会推 `~/linyuan-atlas-studio`，也不会替你写提交说明。首次使用要把 GitHub classic PAT 存进 macOS 钥匙串（`atlas-github-token`），不通则回到手工命令。

```bash
# 开工
cd ~/linyuan-live               # Windows: E:/novel-site
git status -sb                  # 第一行就是 ahead / behind
git pull --ff-only              # 分叉会直接报错，不悄悄合并出烂摊子

# 改完
node tools/bump-assets.mjs --write   # 只有动了 HTML/CSS/JS 才需要
git commit -am "…"
git push                        # pre-push 四项校验 + CI 兜底
```

`--ff-only` 的意义：本地有未推提交、远程也有新提交时，它**报错而不是自动 merge**。
这时候先看清两边各改了什么，别硬合。

### `?v=` 是全局单点，最容易撞

两台机器各自 `bump --write` 会得到同一个号（都 71），后推的那次让先推的资源版本失效，读者吃旧缓存。
所以顺序永远是 **pull → 改 → bump → commit → push**，不是「改 → bump → 想起来了才 pull」。

### 改到一半要换机器

不要留未提交改动在 main 上跨机器：

```bash
git switch -c wip/mac-键盘        # 名字带机器 + 主题
git commit -am "wip: 键盘换章"
git push -u origin wip/mac-键盘
# 另一台接着写：git fetch && git switch wip/mac-键盘
# 完成后合回 main
```

只在本机离开几小时才用 `git stash push -m "wip"`——stash 不过网络，换机器拿不到。

### 每台机器配一次

```bash
git config core.hooksPath .githooks   # 没配则本地九项校验不跑，只剩 CI 兜底
```

**版本号现状**：`?v=173`（2026-12-02）。谁改谁 bump，`?v=` 与改动一起提交，不要攒——
攒多了中间任何一次 push 都可能带着别人的旧缓存。

## 两类改动，两种流程

**A. 只改站点（绝大多数情况）**——HTML/CSS/JS/章节/图片：

```bash
node tools/bump-assets.mjs --write   # ① 改 CSS/JS 必须做，否则用户吃旧缓存
# ② PRECACHE 里的**内容**变了就要把 CACHE 版本号 +1（v76 → v77）
git commit && git push               # ③ pre-push 会跑 9 项校验，CI 会再跑一遍
```

**②的判据是「PRECACHE 里的字节变没变」，不是「改的是哪个文件」。** 最容易漏的一类：
只改了 CSS/JS，但 `?v=` 全站 +1 会改到 11 个 `novel/chapter-NN.html` 里的
`<link href="…style.css?v=…">` / `<script src="…?v=…">` —— 那 11 页在 PRECACHE 里，
于是预缓存的内容变了，**CACHE 必须 +1**。2026-10-29（底部抽屉）就是这么漏过一次：
「HTML 走网络优先所以不用升」只保证**在线**读者，不升的话预缓存那份 HTML 仍指向旧的
`?v=`，那些键要等 TTL 自愈才换，**离线读者会长期停在「旧 HTML + 新 JS」且不会自愈**。
（`npm run stale` 只比带缓存键的资源，看不出这一层，别拿它当这道关的凭据。）

**B. 改到壳**（图标、应用名、权限、Manifest、WebView 设置、原生桥）——才需要：

```bash
cd <装有 android-sdk 的那台机器>/twa && ./publish-apk.sh "更新说明"
#   目前 SDK 在 Windows 这台：E:/novel-site/twa（Mac 上按本机实际路径替换）
```

## 文案规则（作者定，后续一律遵守）

**「一章一句」卡（`.chapter-afterglow`）的卡头 = 《章节标题》**，例如 `《第一章·临渊羡鱼》`。

- **不要再写「这一章的蝉鸣 / 这一章的风」这种「这一章的 + 自拟词」格式**（作者 2026-10-27 明确要求全改）
- 唯一数据源是 `js/chapters.js` 的 `title`；`new-chapter.js` 模板里已经写成 `《${title}》`，
  新章自动正确 —— 手改章节页时别把这条改回去
- 改章节名只改 `js/chapters.js`，然后重新生成受影响的页面（章节页是生成物）
- 样式沿用 `.afterglow-kicker`（12px / 字距 2px / `--text-muted`）；
  实测 `《第一章·临渊羡鱼》` 单行 312px，390 宽度下不换行
- e2e 有两条断言钉住这件事（格式 + 单行不换行），见 `tools/e2e.mjs`「余韵卡卡头」两项

## 加新章节（一条命令，其余全自动）

```bash
node new-chapter.js 原稿.md --blurb "目录页一句话" --date "九月十九" --seal "前桌"
```

原稿写成 Markdown：首行 `# 标题`，空行分段，单独一行 `---` 是场景分隔。

脚本一次做完六件事：

1. 生成 `novel/chapter-NN.html`（八个脚本引用齐全，`?v=` 自动取当前版本）
2. 写 `manuscript/chapter-NN.md`（源稿快照，push 前逐字比对）
3. 把新章节页登记进 `sw.js` 的 `PRECACHE`
4. 把 `CACHE` 版本名 +1（不升的话老用户 SW 不会重新 install，新条目进不去）
5. 往 `js/chapters.js` 追加条目（保留 `date/seal/leaf`，未知字段也不丢）
6. 把上一章的「下一章」接上

三道保护：**目标章节页已存在 → 中止**（不覆盖旧章）；**模板漏脚本 → 删掉半成品并报错**；`check-precache.mjs` 里还有一条 CI 检查，拿现有章节页比对模板的脚本引用，模板落后会红。

人工只剩一件：把章末「这一章留下来的」占位文案换成属于这一章的话（脚本会提醒）。
然后 commit + push，CI 跑 10 步静态校验 + 206 项端到端。

新增章节**不需要**手动升 `?v=`：章节页是新 URL，导航走网络优先；`CACHE` 由脚本升。

## 改已有正文（一条命令，改稿专用）

```bash
# 飞书改完稿 → 落到 manuscript/chapter-0N.md → 再重渲染页面
node tools/render-chapter.mjs chapter-01          # 只重渲染这一章的正文
node tools/render-chapter.mjs chapter-01 --dry-run # 先看 diff
node tools/render-chapter.mjs --all                # 全部 11 章
```

方向是 **md 是源、html 是生成物**（和 `new-chapter.js` 同一套模板：整页模板与
md→段落渲染都在 `tools/chapter-template.cjs`，**只有一份**）。它只重写
`<article class="chapter-content">` 里的正文（h1 + 段落 + 场景分隔 + 章内日期），
页面上其余字节全部原样保留 —— head、顶栏、**章末余韵卡那句属于这一章的话**、
印章、工具栏 7 个挂点、prev/next、所有 `?v=`。所以对当前 md 连跑两次
`git status` 必须是空的（幂等）。

两条它**故意不做**的事：

- **不动 `?v=`**：改正文不改资源版本。但章节页在 `PRECACHE` 里，正文变了预缓存
  字节就变了 → **`CACHE` 必须 +1**（判据见「两类改动」那段）。真改了页面时
  `render-chapter.mjs` 会自己打印这条提示并给出 `vN → vN+1`（**只提示，不替你改
  `sw.js`** —— 自动升会把「这次到底该不该发版」的判断一起吞掉）。
- **不动 `js/chapters.js` 的 `words`**：字数、`updated` 这些人工判断的字段自己改。

⚠ **段数变化会醒目告警但不阻止**。这是唯一会静默出错的地方：搜索落点
（`data-quote-index`）与阅读进度锚点（`reader-anchor-<id>` 的 `{p,i,o}`）全靠段序号，
段数一变，读者已存的锚点全体偏移，而页面看着完全正常。看到告警先确认这是有意的增删。

跑完接 `npm run manuscript` 自校验（它逐字比对正文与源稿）。章节页里
`<div class="scene-break">` 与 `.chapter-date` 在 `manuscript/` 里没有对应标记
（`manuscript-sync.mjs` 只记段落），所以这两类结构是**从现有页面读回来**的；
日期行一律沿用页面 —— 三、四、六章是 `--nodate` 生成的（`chapters.js` 里有 `date`
但页面刻意不显示），重算会凭空多出一行，把作者当初的决定推翻。

## 人物录（一条命令，其余全自动）

```bash
node tools/sync-characters.mjs --write --gen   # 飞书《人物设定》→ 数据源 → 生成页面
node tools/make-characters.mjs
```

人物信息的**创作源是飞书文档**《临渊羡鱼 · 人物设定》（`document_id`
`REiQd3RhZoXFGqxoZcRclL1NnWe`），落盘到 `js/characters-data.js`（唯一数据源，
不参与页面运行），再跑生成器。两步都能一条命令走完：`sync-characters.mjs`
默认 **dry-run**（打印「谁新增 / 谁删除 / 哪个字段 旧 → 新」），`--write` 才落盘，
`--write --gen` 落盘后自动接 `make-characters.mjs`。

- 星图工作台的人物文字覆盖层是 `atlas/data/character-text.json`；点「同步到人物页」会用 `tools/apply-character-text.mjs --write --gen` 把补丁写回本文件并生成页面。飞书同步会把这些文字冲掉，但补丁保留，可再次同步。
- 它按 **slug merge**：`portrait`（立绘文件名）与 `initial`（占位字）**不在文档里**，
  从现有数据原样保留；新增人物没有立绘时 portrait 留空（生成器用 initial 占位，
  initial 取姓名首字）。
- **严格校验，任一不过就拒绝写入**：slug 唯一且只含 `[a-z0-9-]`、分组只能
  新叶/青枝/乔木且**同组必须连续**（列表页顺序依赖它）、**表格姓名集合与小传
  姓名集合必须完全一致**、必填字段非空、性格标签 1–2 个、设定标签 1–3 个、
  生日 `YYYY.MM.DD` 或留空、小传里不许有 HTML 标签。
- 表格行序 = `CHARACTERS` 数组顺序 = 同学录列表顺序。文档结构见该脚本头注释。
- **不进 pre-push / CI**（依赖飞书凭据，CI 里没有）；`--from <本地md>` 能离线跑。
- 幂等：对当前文档 `--write` 后 `git status` 是空的（内容没变就一个字节都不写）。

人物信息**只改 `js/characters-data.js`**（唯一数据源，不参与页面运行），然后跑上面
那条命令——**光改数据源网站不会变**（页面是预生成的；2026-10-25 就因为只改数据源
没跑命令，白改了 12 处文案）。它一次做完：

1. 生成 `novel/characters.html`（列表页，含「新叶 / 青枝 / 乔木」分组与「详细 ›」入口）
2. 生成 `novel/character-<slug>.html` × 18（详细页：立绘/占位、身份徽标、生日、
   一句台词、小传、设定标签）
3. 把新详细页登记进 `sw.js` 的 `PRECACHE` 并把 `CACHE` 名 +1（和 new-chapter.js 同一套逻辑）

两个实现要点：

- **整卡可点但不用 JS**：`.char-more` 的 `::after` 撑满卡片当热区，`.char-photo` 提
  `z-index` 保证立绘按钮（灯箱）仍可点。没有把卡片改成 `<a>`——卡里的
  `<button>` 嵌进 `<a>` 不合法。
- **详细页没有 tab 栏**（和章节页一致）：它是子页面，从列表页进、从左上角返回。

生日显示格式由生成器统一输出「阿拉伯数字 + 年/月/日」（如 `2007年4月20日`，数据源存
`YYYY.MM.DD`；作者 2026-10-25 定稿，别改回中文数字）。

姓氏占位字走 ZCOOL XiaoWei 子集（928 字），樽/颜/澜/灼 不在子集里，会回落到系统
serif——观感一致，不是 bug。（18 人全部有立绘后，占位字实际已不再显示；字段保留作兜底——沈若栖最初就是靠它上线的。）

**立绘一致性做法**：新叶 4 位学生用图生图（参考现有立绘、保真度调低、提示词显式
指定新人物的姿势发型表情 + 锁住校服校徽画风）；乔木 10 位长辈文生图（同画风描述 +
身份着装）。生成后统一裁底 64px 去水印、转 webp。保真度调高会出「换头版」——
黎颜第一版就是这么废掉的。

## 签名密钥：丢了就是灾难（2026-10-25 已做备份）

壳的签名密钥 `linyuan.keystore`（别名 `linyuan`，PKCS12，RSA 2048 到 2053 年）放在
`E:/novel-site/twa/`，**该目录不在 git 里**，所以它曾经是全项目最高危的单点：硬盘坏 =
所有已装用户必须卸载重装，**阅读进度和摘句全丢**（localStorage 随卸载清空）。

证书指纹 `FD:BE:AA:46:F7:3B:E6:B7:16:12:1C:47:AE:EE:5F:C3:4F:23:86:7A:6E:A5:D0:A5:CF:A9:41:DE:62:70:7F:CB`
（也写在 `/.well-known/assetlinks.json` 里）。

现在有三份**加密**备份（AES-256-CBC / PBKDF2 300k 迭代，内含 keystore + `.kspass` + 密钥档案）：

| 落点 | 说明 |
|---|---|
| 本机 `E:/novel-site/_backup/*.tar.enc` | 出事时的第一顺位 |
| OneDrive `密钥备份-临渊羡鱼/` | 跨设备取用（Mac 装 OneDrive 客户端即可） |
| 一个**私有** GitHub 仓库 | 异地灾备，Mac 直接 clone |

恢复：`openssl enc -d -aes-256-cbc -pbkdf2 -iter 300000 -in *.tar.enc | tar -xf -`，
解出的 `linyuan.keystore` sha256 应为 `20a0c563afff4e0f4450fe0021bbd29d4e675d907e211406fd0e47306bbb3749`。

铁律两条：**密文与密码绝不放在同一个账号/同一个地方**；**任何密文都别进公开仓库**
（站点仓库是公开的，只写这条说明、不写密码和仓库名）。

## 埋过的坑（每条都是真出过事的）

0. **生成出来的页面别手改**。`novel/characters.html` 与 `novel/character-*.html` 由
   `tools/make-characters.mjs` 从 `js/characters-data.js` 生成，和章节页同理：手改下次
   一跑就被覆盖，而且覆盖时没有任何提示。要改内容改数据文件。

1. **`content-visibility: auto` 会毁掉所有位置数学**。没进过视口的段落只有 2em 的估算高度，跳进章节中间时整章高度是假的 → 进度、页码、剩余时间、位置恢复全错。已从 `.chapter-content p` 删除，**别再以“性能”名义加回来**。
2. **`pagehide` 的强制保存会把好进度写成 0**。现在两条规则：恢复窗口内（`restoring`）连 force 都不写；没滚动过却是 0、而已有进度时，不覆盖。
3. **`new-chapter.js` 曾会覆盖第一章**。原因是它用正则解析 `CHAPTERS`，条目加了 `date/seal/leaf` 后失配 → 章号算成 1。已改为 `vm` 求值 + 目标文件存在即中止。
4. **改了 HTML 的 `?v=` 但没升 `CACHE`**，旧 `?v=` 缓存永不失效。这是“我分明发了版还是旧的”的头号原因。
   2026-10-29（底部抽屉）又踩了一次，形态更隐蔽：**只改了 CSS/JS、一个 HTML 都没手改**，
   但 `?v=` 全站 +1 就改到了 PRECACHE 里的 7 个章节页 —— 判据是「PRECACHE 的字节变没变」，
   详见上面「两类改动」那段。`npm run stale` 只比带缓存键的资源，**看不出这一层**。
5. **`a[download]` 在 WebView 里不可靠**，所以备份以「复制」为主路径，「存为文件」只在浏览器里出现。
6. **改 `.github/workflows/` 需要带 `workflow` 权限的 token**。当前 PAT 已带 `repo, workflow`（2026-10-25 更换），可以直接推；哪天换了新 token 又只勾 `repo`，这条坑会重现。
7. **`.mailmap` 不能让 GitHub 的 Contributors 面板消失**，它只影响本地 `git shortlog`。
8. 外层 `src|novels|dist` 是已退役的旧生成器（Windows 这台在 `E:/novel-site/`，Mac 上按本机 checkout 位置找）（`dist/.git` 已隔离），**别跑 `build.js`**，它有熔断会拒绝执行。

9. **全屏「点击翻页」层会吃掉正文里所有按钮**。`.reader-tap-area` 是 `fixed; inset:0; z-index:100`，
   三个分区 `pointer-events:auto` 把视口切成三块感应区 —— 摘句按钮、余韵卡的「分享这一章」、
   章末收束卡的三颗按钮全在它下面，手机上按下去只会翻页。现在 `initTapArea()` 里加了转发：
   点击时临时把分区让开一层取 `elementFromPoint`，命中可交互元素就 `target.click()` 并把这次
   点击拦下。**判据要按真实坐标点**：`el.click()` 和 `elementFromPoint` 都绕不过覆盖层，
   写着绿、手机上没反应（`tools/e2e.mjs` 的 `clickAt()` 用 `Input.dispatchTouchEvent` 真点）。
   另：分区自己是 `pointer-events:auto`，只把父层设 none 没用，子元素会重新启用命中。

10. **「底部断层」只有一个根因：留白落在了没有背景的层上**。全站出现过三次，同一种错：
    `body` 的底是 `--site-bg`，正文的底是另一层（阅读页 `--reading-bg` 纯色、其他页
    `.phone-frame` 上那层暖白纱），**两者不是同一个值**。于是只要留白落在外面，滚到底
    就露出一条不同的底色 —— 读者看到的就是一道横带。三次具体形态：
      - 收束卡用 `margin-bottom` → 塌出 `.reading-wrapper`（容器高度不含它）；
      - `.tab-page-body` 用 `padding-bottom: 72px` 给 tab 栏留位 → 这段只有 body 渐变；
      - 章节页 `body` 是站点渐变、阅读区是纯色 → 任何缝隙都是色差。
    现在的规矩：**留白必须落在有背景的那一层里面（用 padding，不用 margin），
    并且阅读页给 `body.is-reading` 铺阅读色兜底**。改动前先问一句「这段空白显示的是
    谁的背景」。`tools/e2e.mjs` 的「全站底部无缝隙」那 5 条断言就是守这个的：
    滚到底时 `.phone-frame` 的底边必须等于视口底。

11. **读「最后一个有进度的章」时，章名和百分比必须同源**。首页继续阅读卡曾把
    `lastReadPct` 攒在 `forEach` 外面的同一个变量里，而「已读完（`reader-done-*`）」的
    分支只换章、不更新它 —— 于是第七章读完时，卡片显示「第七章·余响 / 已读 22%」，
    22% 是第六章残留的旧值，看着像第七章只读了 22%。现在的写法是**每章各自算出
    `pct`（`done` 直接算 100），再把章和 pct 一起记下**，不共用累积变量。
    - 注意语义：取的是**章节顺序**里最后一个有痕迹的章，不是**时间上**最近读的章。
      存储里只有百分比、没有时间戳，所以「读完第七章后又去翻第四章」时卡片仍指着第七章。
      真要按时间就得在 `saveProgress` 里记一条 `reader-last = {id, at}`，目前没做。
    - `tools/e2e.mjs` 的「首页 · 继续阅读卡」4 条断言钉住这件事：读完末章 = 100%、
      末章未读 = 前一章的真实百分比、新读者 = 第一章且不显示百分比。

12. **「网络优先」可能其实是「HTTP 缓存优先」**。`fetch(request)` 默认先读浏览器 HTTP 缓存，
    而 Pages 给 HTML 的 `max-age` 是 600 秒 —— 按返回键重新导航到 `/` 时，10 分钟内的旧 HTML
    被当成「网络响应」秒回，整页连同它引用的旧 `?v=` 脚本一起回到发版前。「强制刷新」用
    `/?r=时间戳` 绕过缓存后又 `history.replaceState` 抹回裸 `/`，正好把历史条目指回那条旧缓存，
    于是返回必踩。现在三处一律用 `cache: 'reload'` 发起 fetch（`sw.js` 的 `fetchFresh`、
    HTML 预缓存 `precacheRequest`、`index.html` 强制刷新的裸路径 heal）。**别把它改回普通
    `fetch`，也别只靠 pageshow 兜** —— 主现场是 HTTP 缓存重取，不是 bfcache（后者恢复的
    反而是刷新后的新实例）。代价是导航放弃 HTTP 缓存的零 RTT，正确性优先；弱网仍由
    `networkFirst` 的 500ms 超时与离线 catch 兜底，一分未动。

13. **`?v=` 才是本站的发版代数，`registration.update()` 不是**。发版单位是「`?v=` 全站 +1」
    （`tools/bump-assets.mjs`），而 `sw.js` 的字节大多数发版根本不动 —— 只靠 `update()` 永远
    发现不了「只改了 CSS/JS」的发版。所以版本检查是**拉当前页 HTML 比对 `?v=N` 最大值**
    （`js/announce.js` 的 `checkSiteUpdate`），`update()` 只作免费补充。节流 10 分钟一次、
    回到前台才查、查到新版**只弹「有新版本 · 点此刷新」、点才 `location.reload()`**，
    绝不打断读者的位置（bfcache 恢复是例外，直接换新）。最坏陈旧上界 ≈ 10 分钟，
    与 Pages 的 max-age 同量级；纯前台连续阅读期间不查，是有意的。

14. **页面级 `fetch(..., {cache:'no-store'})` 会被 SW 的 `cacheFirst` 拦下、用旧缓存糊弄**。
    版本检查正依赖这个 fetch，所以 `sw.js` 的 fetch 事件里对「非导航 + 显式 no-store/reload」
    的请求必须**直接放行网络**。改 `cacheFirst` 策略时别把这条规则删掉，否则版本检查会
    永远看不到新版（自证式地永远是「没有更新」）。

15. **页面切换动画「一本书 → 翻开 → 封面放大 → 进入」：已按用户要求全站停用**。
    用户原话：「算了，我不要这个动画效果了。我只需要你做一件事，进入阅读页，不要有
    明显的卡顿，可以不要动画。」—— 要的不是「更快的动画」，是「没有动画」。
    停用前用 headless Chrome + CDP 实测（390×844，首页点 `.date-item` → chapter-01）：
      - 点下去 → 浏览器真正开始导航 **481ms**（`transition.js` 的 `exitDelay` 430ms）；
      - 章节页遮罩把正文压在下面，直到文档开始后 **708ms** 才退干净
        （`enterHold` 170 + 淡出 190 + 阅读器五层 JS 初始化）；
      - 而章节页自身 **FCP 112ms / DCL 412ms / 长任务 0 个**。
    结论：阅读页本身不慢，「卡」的全部来源就是这两段等待，合计约 1.2s。
    停用后同一次点击：**等待 4ms**、FCP 28ms、DCL 217ms、长任务 0 个、DOM 里没有遮罩。

    **停用方式（重要：别把它当"漏接线"再补回来）**
      - `index.html` / `novel/index.html` 的内联 `PageTransition.init(...)` 已摘掉，
        各页原配置以注释形式留在原位，恢复时放开注释即可；
      - `js/reader.ui.js` 的 `initPageTransition()` **连函数带调用点**一起删除 ——
        只摘调用会留一个没人用的函数，下一个人会以为「只是忘了接线」；
      - `novel/index.html` 里那个写死早期叶子结构的静态 `<div id="pageTransition">`
        也删了。留着它，遮罩元素照样在 DOM 里，只是永远不会被激活 ——
        既让「进页零等待」的断言无法成立，又让结构停留在废弃版本；
      - `js/transition.js` 与 `css/style.css` 的页面切换动画段（388 行）**已于 2026-11-24 删除**，
        归档在 `docs/archive/2026-11-24-page-transition/`。10-28 那次审计保留它们的理由是
        「还有 9 个页面在加载」；到 11-20（v95）全站已零引用，这个前提没了。
        删除前用无头浏览器逐元素比对了 7 个页面的计算样式，零差异。
        `novel/index.html` 的静态 `<div id="pageTransition">` 一并摘掉；
        详见下文「若将来重启过渡」一节；
      - `js/reader.ui.js` 的 `initChapterSwap()`（捕获阶段接管章节链接）**必须留着**：
        它原来抢的正是 transition 的整页转场，现在照样要抢 —— 不抢就整页跳转，
        白屏 + 丢滚动位置，比动画更糟；
      - `sessionStorage['page-transitioning']` 的历史遗留标记现在无人消费，已由 e2e
        断言确认「不产生任何遮罩」；**不为此写迁移代码**（随 session 自然过期）。

    **若将来重启过渡，下面这些弯路结论仍然有效（停用不推翻它们）**
      停用时的实现归档在 `docs/archive/2026-11-24-page-transition/`
      （`transition.js.txt` + `page-transition.css.txt`）。注意归档 CSS 的 `.book-cover`
      与书架卡片的封面类**同名**，整段贴回 `style.css` 会叠到书架上；文件头写了怎么避。
      参照 `CodeMyUI/book-opening-animation` 与 scastiel 的 3D 书（cover + pages
      的结构），FLIP 那套 hero 反演已弃用。最终序列曾是：屏幕中央立起一本带书口
      厚度的 3D 书 → 封面绕书脊抬起一角 → 整本书放大、**封面图本身**铺满全屏 →
      跳转 → 封面淡出揭示正文。
      - **别从点击条目 FLIP 起飞**。书架/目录是文字列表，从一行字上长出封面很怪；
        用户要的是「从一本书」开始 —— 书固定立在屏幕中央，翻开与放大的运动
        本身就是叙事。
      - **别用 `backface-visibility` + `preserve-3d` 双面翻书**。headless 与无 GPU 的
        WebView 下 backface 剔除不生效，翻过去露出的仍是封面，看着像没播。
      - **铺满全屏的必须是封面图，不是「翻过来的内页」**。内页做成空白纸（哪怕
        加假行文）看起来就是「一个奇怪的空白页面」，用户否过两次。
        `.book-page` 当时只是留口子的空元素，永远 opacity: 0。
      - **遮挡别用 `background-color` 动画**。那是绘制属性，每帧重绘整屏，顿挫比
        旧叶子遮罩还重。纯色遮挡必须走 `opacity`（合成层）。
      - **阴影别挂在容器上**。挂在 `.book` 上的话，封面走后还剩一个带阴影的空壳卡片。
      - **别靠「某个类存在时才隐藏」来藏元素**。摘类瞬间会漏（正文上闪出半透明封面）。
        要让元素默认不可见、动画让它可见，而不是反过来。
      - **别用 ease-out 短时长**。前段冲太快，260ms 内一瞬铺满，读者只看到「闪一下」。
        430ms + 前段放慢（30% 才到 0.72 倍）才看得出「一本书立起来再放大」。
      - **最该先想清楚的是「这段等待值不值」**。本轮就是因为它对「进阅读页」这个最高频
        动作收了约 1.2s 的过路费而被停用。重启前先量一次 `click → 开始导航`。
    跨页只能拆「出场放大铺满」+「入场淡出揭示」两段（真共享元素要 View Transitions
    API 或 SPA，Chrome 126+ 的 `@view-transition { navigation: auto }` 可以，但
    WebView 版本不保证），用 sessionStorage 标记衔接。
    `tools/e2e.mjs` 的「页面切换 · 过渡已停用（进阅读页零等待）」是**反向断言**，
    守新行为：首页/章节页都不许出现 `#pageTransition`，点章节链接不许出现 `flip-out`、
    且必须在 50ms 内开始导航。谁把 `init()` 或静态遮罩加回来都会立刻变红。

16. **换章不换页（`swapTo`）时，章节块的 `data-file` 必须跟着换**。正文是原地替换的，
    块元素还是原来那个 —— 只换 `.chapter-content` 不换 `data-file` 的话，
    `engine.syncBlockChapter()` 会认为「探测线还在上一章」，读者滚一下就把 URL 与
    章节 id 退回上一章（正文却是新章），进度也写到上一章名下。2026-10-28 实测复现：
    从第 1 章经目录跳到第 5 章，`scrollBy(0,60)` 之后 `location.pathname` 变回
    `chapter-01.html`、`getCurrentFileName()` 变回 `chapter-01.html`。
    当时只有「换到相邻章」（`appendNext`/`prependPrev`，它们会新建块并写 `data-file`）
    被 e2e 覆盖，所以一直没露。现在 `swapTo` 里有一行 `section.setAttribute('data-file', file)`。

17. **页面里有两套段落编号，别把它们当成同一套**：
      - `engine.contentParagraphs()` / 搜索索引：`querySelectorAll('.chapter-content p')`，
        **0 基、全量**（含空段）；
      - `decorateParagraphs()` 的 `data-quote-index`：只数**非空**段落，**1 基**。
    当时 7 章 405 段一个空段都没有，两边数值恰好只差 1、看起来像同一套。一旦有人写进
    `<p>&nbsp;</p>` 或一个只含图片的 `<p>`，锚点与搜索落点会**同时偏一段**，且没有任何报错。
    规矩：**索引收全部 `p`，禁止 `.filter(s => s.length > 0)`**；喂 `scrollToAnchor` 一律用
    0 基全量口径。e2e 已有三条断言钉住（段数相等 / 首中末段前 20 字逐段对齐 /
    `data-quote-index === 0 基序号 + 1` 现算），改索引代码时它们会先红。

18. **「下拉关闭」只能在面板内容滚到顶部时接管**。抽屉的手势挂在整块面板上（番茄那种
    手感：按住面板任意位置往下拖都能关），但面板里是可滚动内容。判据少一条就出事故：
      - **不看 scrollTop** → 读者在设置里想往上翻内容（手指往下拖是「回看」），
        面板直接被拽下去关掉；
      - **不看方向** → 往上翻内容也被当成下拉；
      - **不看主轴** → 横向的左右轻扫换章被抢走（那是 `initSwipe()` 的链路）。
    所以 `move()` 里是三道关：`atSheetTop()`（`scrollTop <= 0`，用 `<=` 因为 iOS
    顶部回弹会变负数）/ 位移向下超过 6px 的起手阈值 / 竖直方向占优。判定**在起手时
    就记账**（`begin()` 里存 `atTop`），拖到一半再改判会让手感忽软忽硬。
    另有三条配套：① 输入框 `input/textarea/[contenteditable]` 上一律不接管（备份面板
    的 textarea 要能长按拖选）；② 拖动期间 `transition: none` 才跟手，松手要么滑出去
    要么带 0.22s 回弹，**收尾必须把内联 transform 清掉**；③ `touchmove` 必须非 passive
    才拦得住浏览器自己的回弹/下拉刷新（`touch-action: pan-y` 只放行纵向滚动）。
    `tools/e2e.mjs` 的「面板改底部抽屉」小节把三个分支都钉住了：拖 150px 关 /
    拖 40px 回弹且仍开着 / 内容 `scrollTop=100` 时拖 150px **不接管**。

19. **`new-chapter.js` 是「加新章节」，不是「重新生成章节」**。2026-10-31 改第一章正文时
    误用过一次：`node new-chapter.js manuscript/chapter-01.md` —— 它把这份稿当成**新稿**，
    按 `CHAPTERS.length + 1` 生成了 `novel/chapter-08.html`，并连带改了 `js/chapters.js`
    （追加第 8 章条目）/ `announce.json` / `sitemap.xml` / `novel/chapter-07.html`（"下一章"
    指向 08）/ `sw.js`（`PRECACHE` 加一条 + `CACHE` 自动 +1）。全部 `git restore` + 删掉
    `chapter-08.html` / `chapter-08.md` 才恢复干净。它「目标文件存在即中止」的守卫**只对
    章号 1 有效**，从 02 起传任何一份稿进去都会生成新的一章。
    根因：这个项目**没有**「md → 重新渲染已有章节页」的工具。改已有正文目前只有两条路：
      - **① 改 html + 反写快照**：直接改 `novel/chapter-0N.html` 的 `<p>`，再
        `node tools/manuscript-sync.mjs --write --only chapter-0N` 生成 md 快照。
        ⚠ `--write` 是 **HTML → md**，会覆盖 `manuscript/`，方向与「md 是源」相反。
      - **② 按段替换**（2026-10-31 走的这条）：拿旧 md 与新 md 逐段 diff，只在 html 里替换
        变动过的那些段（替换前逐段验「旧文本唯一、新文本此前不存在」），md 手动同步。
    两条都不是生成器路径。**绝对不要**把已有章节的 md 传给 `new-chapter.js`。
    **2026-10-31 已补上缺失的那条路**：`node tools/render-chapter.mjs chapter-0N`
    读 `manuscript/` 重渲染已有章节页（见上面「改已有正文」一节）。模板仍然只有
    一份（抽到 `tools/chapter-template.cjs`，`new-chapter.js` 与它共用），所以
    「两个生成器各有一份模板」这个老坑不会在这里复现。
    同时 `new-chapter.js` 自己加了**误用即拒**：源稿的 `# 标题`（或 `--title`）
    已经在 `CHAPTERS` 的 title 里 → 直接报错退出并给出 `render-chapter` 命令，
    `--dry-run` 下同样拦（预检时最该被拦住）。**真要做同名新章得换个标题** ——
    宁可多敲一次，也不要再静默长出一章。

## 远程开关（出问题时先关功能，别回滚整站）

`flags.json`，不缓存，改完 push 一分钟生效，**不用发版也不用升 `?v=`**：

| 开关 | 关掉 | 用途 |
|---|---|---|
| `autoscroll` | 自动滚屏按钮隐藏且拒绝启动 | rAF 滚动出问题 |
| `readingAids` | 设置里「阅读辅助」整组隐藏 | 正文装饰出问题 |
| `anchorRestore` | 退回按百分比恢复（会偏但能读） | 锚点算错 |
| `backup` | 「阅读数据」整组隐藏 | 导入导出出问题 |
| `search` | 工具栏「搜索」按钮隐藏且拒绝打开 | 搜索拖慢阅读页 / 抽索引报错 |

约定：拉不到就全开、用的时候才问 `isOn()`、只认 boolean。新增开关要同时改 `reader.flags.js` 的 `DEFAULTS`、`flags.json`、`applyFeatureVisibility()`。

## 阅读器操作（键盘 / 桌面）

手机靠点按与左右轻扫；桌面和外接键盘走 `reader.ui.js` 的 `initKeyboardNav()`：

| 键 | 行为 |
|---|---|
| `←` / `H` | 上一章 |
| `→` / `L` | 下一章 |
| `D` | 目录 |
| `T` | 夜读切换 |
| `?` | 快捷键提示 |
| `Esc` | 逐层关闭面板，最后收起工具栏 |

- 换章直接取 `.prev-ch` / `.next-ch` 的 href，与轻扫同一条链路，不另开导航；
  首章/末章只给一句 toast，不做假跳转。
- 任何面板打开时键盘完全不响应（`Esc` 除外），避免边看目录边被翻页。
- **五个面板（目录/摘句簿/设置/搜索/阅读数据）是「底部抽屉」**，不是居中弹窗：贴住
  视口底边、左右占满（桌面 420px 居中）、上圆角 22px 下圆角 0，进场
  `translateY(100%) → 0`（.3s `cubic-bezier(.32,.72,0,1)`）。壳共用
  `.modal-overlay / .modal-panel / .modal-grabber`（定义在 `css/style.css` 的
  「面板通用：底部抽屉」一段），**五个面板不要再各自写宽度与圆角**（设置与备份面板
  曾经各写 `min(92vw,380px)` + 24px 圆角，改成抽屉后会露出两条缝）。
  下拉关闭在 `js/reader.ui.js` 的 `initSheetDrag()`：位移 > 96px 或速度 > 0.5px/ms 就关，
  否则回弹。**只有面板内容滚到顶（`scrollTop <= 0`）且手指向下拖时才接管**——理由见
  「埋过的坑」第 18 条。开合一律走 `openSheet()` / `closeSheet()`（它们会清掉拖动
  留下的内联 `transform`，不清的话下次打开会带着上一手的位移）。
  宽度**恒为 420px**，不随「宽屏阅读」（`[data-readwidth="wide"]` 的 760px）变宽 ——
  这是有意的：弹层比正文窄才对，宽屏下横跨 760px 的设置面板反而难看。想改的话是
  `[data-readwidth="wide"] .modal-panel { max-width: 760px }` 一条 + 一条 e2e。
  **平板双栏下仍是 420px**（≥1024px 且宽屏阅读开）：变的只是中线 —— `.modal-overlay`
  两侧按左栏宽度收窄（`--dual-cx`），面板落在右边正文栏上居中，不再按整个窗口居中。
  2026-11-25 起宽屏阅读在 ≥768px 默认开（没存过开关时），单栏正文每行约 28–30 字。
- 空格、PageUp/PageDown、Home/End 不拦，交给浏览器默认滚动。
- 点上半屏上翻、中间显示工具栏、下半屏下翻（`.reader-tap-area`）。这一层盖在正文之上，
  所以点击会先转交：命中 `a[href] / button / .quote-mark` 就交给它，不翻页。
  转发出来的 click 不触发 `:active`，按下时临时打 `[data-press]` 补手感。
- 换章 = 「接上下一章」（`appendNext()`）：往下滚到离页底 900px 自动把下一章接到
  `#readingFlow` 末尾，2200px 处只预取 HTML 不插入；底部工具栏的上一章/下一章、
  键盘 `←→`、左右轻扫、目录、摘句「回到这一页」全部走 `navigateToChapter()` /
  `goToChapter()` 这一条链路。正文流里的「上一章/下一章」按钮已删除，
  章末的「一章一句」（`.chapter-afterglow`）就是接缝。
- 探测线（视口上方 15%）换块时，`syncBlockChapter()` 先把上一章按上一帧位置落盘，
  再换 `chapterId`、`replaceState` 改 URL、同步标题/顶栏/上下章链接。顺序反了
  上一章的进度就会被写成新章的值。
- 进度、锚点、剩余时间、页码全部按「当前章块」算，不再按整页 `scrollHeight`。
  一条 `reader-pos-<章>` 只记一章，接多少章都不会互相覆盖。
- 接续失败只是「这一章晚点再来」：保留正文，下一次滚动重试，不整页跳走。
- 往上同样接：滚到章首继续上滑（`prependPrev()`）把上一章插到链首，并以「正在读的那一块」
  为锚把滚动位置补回去——插入前后那一行必须停在原地。**触发要求真实手势**
  （900ms 内 `wheel deltaY<0` / 手指往下拖 / `↑` `PageUp`）：只按「y 变小」判断会被
  加载时的滚动恢复骗到，凭空插一章进来。
- 键盘 `←`、底部「上一章」、目录跳上一章：链里没有就插到上方并落位到它的开头；
  这种情况走 `settle`，不再做补偿（两次滚动会打架，人会被带过头一整章）。

### 章末收束卡（只长在最后一章）

`syncCoda()` 在 init / 接章 / 换章之后各跑一次，逻辑只有三步：先摘掉所有
`.chapter-coda`，再看链尾是不是最后一章，是就往那一块末尾补一张。要点：

- **不写进 chapter-0N.html**。章节页是生成物；而且无限流下「最后一章」是动态的
  （可能首屏就是它，也可能滚到才接上来，往回接块还会换链尾），写死就得到处同步。
- 卡片承担三件事：全书章数/字数、末章更新时间、两个出口（催更 / 读完了回目录）。
- 更新时间来自 `js/chapters.js` 的 `updated: 'YYYY-MM-DD'`（**不是**故事内 `date`）。
  显示成 今天 / 昨天 / 10月25日，跨年才带年份；漏填只是不显示那一行。
  注意 `updated` 是「读者看得出正文变了」的日期——重排、改样式**不要**跟着改，
  否则一次结构迁移就会把十章全刷成当天。
- 催更计数**双轨**：本机 `reader-nudge` 记 `{count, at}`（离线也不丢反馈），
  同时打到 Abacus 的计数器做全站总数 —— `abacus.jasoncameron.dev/{get,hit}/zephyrw.site/linyuan-nudge`。
  免注册、CORS 全开、30 次/10 秒限流、单次约 2 秒。按钮的两种说法别混：
  **「共 N 次」是服务端总数**（所有人共享），**「第 N 次」是你本机点了几次**。
  接口挂了一律安静降级回本机，绝不因为第三方不可用就让按钮失效。
  - 这是**装饰性计数**：知道 namespace/key 的人都能读写，别当统计用。要清零就换 key 名。
  - `tools/e2e.mjs` 里注入了 fetch 拦截，测试和 CI 不会真去 hit，否则每次跑测试都刷数字。
- 「写给作者 →」只做一件事：复制「你的读者求加更！」+ 唤起 QQ。落点由 `reader.ui.js`
  顶部的 `AUTHOR_QQ` 决定：**留空 → QQ 主界面（`mqq://`）**，填号 → 直达聊天
  `mqqwpa://im/chat?chat_type=wpa&uin=<QQ>&version=1&src_type=web&web_src=oicqzone`。
  现在**留空**，站点上不暴露任何作者账号，读者落到 QQ 自己搜。
  QQ 不提供预填消息的参数，所以「先复制、进去粘贴」是唯一可行路径。
  - 唤端用**隐藏 iframe**而不是 `location.href`：桌面浏览器遇到没注册的协议时，
    location 赋值可能把整篇小说顶成「无法打开页面」，iframe 失败只是静默无事发生。
  - 跳没跳成只能靠 1.6 秒内页面有没有失焦/切后台来猜 —— 微信内置浏览器会拦跳 QQ、
    没装 QQ 也不会响应，这时提示「文案已复制 · 到 QQ 里粘贴」。
  - `href` 就是 scheme 本身（不是 `#`），JS 万一没加载，直接点也还能唤端。
  - 别再把它改回 `target=_blank` 跳 issue/网页 —— 手机端会掉进登录页或空白页。
- 「读完了 · 回目录」是普通 `<a href="index.html">`，只顺手写一笔 `reader-finished`。
  不拦跳转，也不做「确定吗」的二次确认。

## 还没做的（带理由，不是待办清单凑数）

| 事项 | 建议时机 | 理由 |
|---|---|---|
| 老面板（目录/设置/摘句/备份）从 innerHTML 迁到 `el()` | 下次真要加界面时 | 纯内部质量，无用户可见收益；且 206 项断言测行为不测像素，风险兜不住 |
| `ui.js` 再拆出 `panels.js`（纯移动） | 想拆随时可做 | 风险低，但也没收益；`ui.js` 3873 行目前还能忍 |
| 选中文字气泡工具条（摘句/复制/搜索） | 想加功能时的首选 | 唯一“既有用户价值、又顺手带出 `el()` 迁移”的一步 |
| 全书搜索改「预构建索引文件」 | **章节数涨到 ~20 章以上**时 | 现在 11 章是运行时现抽（复用已预缓存的章节页，约 10ms，无新资源、无新链路）。涨到几十章后「首次打开面板要等几十次 fetch」才会被感知，那时才值得落盘成 `search-index.json` —— 代价同时是：`PRECACHE` +1 条、`CACHE` +1、CI 加一条「索引段落 = 章节页段落」的漂移检查，并写进 `new-chapter.js` 收尾 |
| 全角标点折叠只覆盖 `FF01–FF5E`（**含「，」不含「。」**） | 有读者反馈「搜不到」时 | `foldChar` 是 1:1 码元映射（长度守恒），只折 U+FF01–FF5E 全角 ASCII 区 + ASCII 大小写。实测后果：全角「，」与半角 `,` **等价命中**（两边落到同一批段落），但全角「。」(U+3002) 与半角 `.` **不等价** —— 用英文句点搜中文句号会**一无所获且不报错**。暂不改代码是权衡过的：要补就得加一张显式映射表（`。`↔`.`、`、`↔`,`、`「」`↔`""` …），且必须仍然逐字符一对一（长度守恒），等于多维护一张会漂的表；而读者用中文标点搜是常态。真要修：改 `foldChar` 一处 + 补一条 e2e（「搜 `.` 应命中含 `。` 的段落」），并把本条从「还没做」挪走 |
| 封面重设计 | 想换封面时 | 三方向候选在**仓库外** `E:/novel-site/_perf/cover-candidates/`（3 张竖版 PNG，2026-10-25 生成）；选定后要生成三件套（528×720 封面 / 144×196 缩略 / 1200×630 分享卡）并调书名叠色。母版 JPG 已移到仓库外 `_source-assets/`，别去 git 历史里翻 |
| 真机验证清单 | 手上有真机想收尾 A 档时 | 分享面板在国产 ROM 的表现 / 闪屏接缝色差 / v1.8.7 → v1.9.0 覆盖升级 / 切后台 >60s 回前台的更新提示时机 / **搜索的中文输入法组字**（搜狗、Gboard 的 `compositionstart`/`compositionend` 顺序与 `e.isComposing` 支持：e2e 只能用合成事件，真机上「打字过程中结果不闪、上屏即刻出结果」只能手验）—— 这些无头浏览器测不出来 |
| 人物页数据源漂移的 CI 检查 | 想再加一道守卫时 | 生成器与已提交页面 2026-10-25 已对齐，但只能靠「记得跑生成器」；CI 里临时目录跑一遍生成器再 diff 能从根上防复发 |
| 章节块回收（超出 ±3 块就移除并留占位高度） | 章节数 > 20 时 | 现在一次最多接 7 块，没有内存/滚动压力；提前做只会引入新的位置漂移 |
| 「继续阅读」改按时间取（记 `reader-last = {id, at}`） | 章节多了、读者开始跳读时 | 现在按章节顺序取最后一个有痕迹的章，读者跳回去重读旧章时卡片仍停在后面的章。要改就得在 `saveProgress` 每次落盘时多写一条，并且老数据要回退到扫描，收益还不明显 |
| 催更数据回传（真正统计「多少人催过」）| 只有确实想统计时 | 本机次数 + Abacus 总数已经能表达「有人在催」，但 Abacus 是装饰性计数（知道 key 就能改），不能当数据。真要统计就得换成能写库的端点 |
| 星图交互进入仓库 e2e | 下次改星图交互前 | 目前捏合、时间线事件面板、返回历史、图例下滑靠临时 WKWebView 脚本验证，没进 `tools/e2e.mjs`。全套 206 项断言测的是阅读器，不覆盖 `/atlas/`；改星图交互时要靠手工复验，容易回退 |
| 星图真机 iPhone/iPad 验收 | 有真机时 | 设备预览是 iframe + 合成 PointerEvent，只能测 CSS 视口和代码路径；iOS Safari 的 pinch、惯性滚动、系统返回手势测不到 |
| AI 查询封装成 MCP / HTTP | 想让 agent 不敲命令时 | `atlas/query.mjs context --json` 已够用，再加一层是为了接入对话式工作流；先不做，避免为「可能有用」多维护一个服务进程 |
| 本地工作台代码纳入 git | 工作台需要换机器/多人协作时 | 现在在 `~/linyuan-atlas-studio/`，不在仓库；好处是本地工具不进站点发版，代价是没有版本历史和自动备份 |

| TTS 听书 | 已决定不做 | WebView 里 `speechSynthesis` 在国产 ROM 上不稳；走原生桥要发 APK，而读者是来看字的 |

## 当前验证状态

- 本地：`node tools/e2e.mjs` 206/206；pre-push 9 项通过（?v= 统一 / 内容与缓存键同步 / 预缓存 / 楷体覆盖 / 源稿一致 / 安装包校验 / 类型检查 / 存储边界 / 文档数字）
  - 本机没装 Chrome/Edge 时用 `CI=1 CHROME_BIN=<chrome-headless-shell 路径> node tools/e2e.mjs`
    （`CI=1` 才会加 `--no-sandbox`，容器/沙箱里不加必然起不来）
  - 206 = 190 + 4 + 12（2026-11-25 UI 改版：横幅 6 秒自动收起 1 · 双栏 1280 的左栏与正文 1 ·
    状态栏与正文栏等宽 1 · 双栏下设置面板在正文栏居中 1；同日自由选句：段尾按钮已移除 1 ·
    工具条出现 1 · 贴选区下方 1 · 写入段号与偏移 1 · 收藏后收起选区 1 · 底纹已绘制 1 ·
    摘句簿只显示那一句 1 · 同章跨段可选取 1 · 跨段按两段保存 1 · 跨章被拦 1 · 旧记录读成整段 1 ·
    覆盖层不拦截触摸 1 · 点下半屏仍能翻页 1），2026-11-25 实测；
    190 = 179 + 11（2026-11-09 之后各版陆续新增，逐条出处看提交历史，本文档没有补记），2026-11-24 实测；
    179 = 上一版 160 + 19（「面板改底部抽屉」小节：五个面板逐个量几何与两端 transform
    10 · 收起的抽屉不撑出滚动区 1 · 桌面 420px 居中 1 · 下拉 150px 关 1 ·
    下拉 40px 回弹 1 · 内容滚到中间不接管 1 · 点遮罩关 1 · Esc 关 1 · 搜索框仍能输入 1 ·
    收尾无残留 1），2026-10-29 加；
    那 160 = 127 + 33（「阅读器内全章搜索」小节：入口/布局 5 · 面板与输入 10 ·
    索引↔页面段落一致性 3 · 跳转落地与高亮 9 · 离线与降级 6），2026-10-28 加；
    那 127 = 126 + 1（「同学录标题左靠齐」，2026-10-28 加）；
    那 122 = 119 + 3（「换人看立绘不串图 / 母版解码后换 1024」）；
    那 119 = 118 + 1（「滑动不会误亮导航细线」）；
    那 118 = 116 + 2（「余韵卡卡头是《章节标题》/ 单行不换行」）；
    那 116 = 更早的 114 + 2（「按下就亮细线 / 细线不拦点击」）；
    那 114 = 原 110 − 2（翻书 DOM 钩子 / `flip-out` 两条正向断言）+ 6（「过渡已停用」的
    反向断言：首页无遮罩 / 点击不播过渡 / 50ms 内开始导航 / 章节页无入场遮罩 /
    正文已渲染 / 遗留标记无副作用）
- 进阅读页耗时（2026-10-26，停用过渡后实测）：点章节链接 → 开始导航 **4ms**（改前 481ms），
  章节页 FCP 28ms / DCL 217ms / 长任务 0 个（改前 112 / 412 / 0）
- 同学录专项（2026-10-24，无头 Edge 实测）：17 张卡片 + 2 个分组；点立绘弹灯箱且不跳页，
  点卡片其它位置跳详细页；详细页内容齐全；页脚不被 tab 栏遮挡；浅/深主题截图正常
- CI：`verify` 每次 push 都跑（六项静态校验 + 端到端）
