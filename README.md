# 临渊羡鱼 · 站点仓库

纯静态站点（HTML/CSS/JS + Service Worker），部署在 GitHub Pages，被一个 Android WebView 壳加载。
线上地址：<https://zephyrw.site>

```
站点根（GitHub Pages 直接发布这一层）
index.html              首页（梧桐进度带 / 光阴目录 / 金句轮播）
quotes.html             剪贴本
sw.js                   Service Worker（预缓存清单 + 各资源的缓存策略）
flags.json              线上功能开关（不缓存，改一行即生效，见下）
announce.json           「第 N 章更新了」横幅的数据源（make-announce.mjs 生成）
sitemap.xml             站点地图（make-sitemap.mjs 生成）
robots.txt              爬虫规则（含 Disallow: /manuscript/）
CNAME / favicon.png / manifest.json / .nojekyll / .well-known/
                        域名、窗口图标与平台约定，平时不用动（PWA 图标与 apple-touch-icon 在 assets/）

页面（novel/；除书架页外全是生成物，别手改。章数、页面数见 HANDOVER「一页纸现状」）
novel/index.html        书架（目录 + 阅读进度）
novel/chapter-*.html    章节页（每章一个）        ← new-chapter.js 生成
novel/characters.html   同学录列表                  ← tools/make-characters.mjs 生成
novel/character-*.html  18 个人物详细页             ← 同上

数据源（改内容改这里，不要改页面）
js/chapters.js          章节数据（唯一数据源）
js/characters-data.js   人物数据（不参与页面运行，只被生成脚本读取）
manuscript/             章节源稿（原文快照，push 前与章节页逐字比对）

阅读器（js/ 下六个模块，依赖单向：入口 → ui → engine → store；dom 谁都能用）
js/reader.js            入口（按顺序装配下面四层并启动）
js/reader.ui.js         界面层（面板、主题、字体、状态条、阅读辅助）
js/reader.engine.js     引擎（位置锚点、恢复、自动滚屏、阅读计时）
js/reader.store.js      存储层（读写 localStorage 应当走的唯一入口；历史上还有若干处直写没收口，
                        tools/check-storage-boundary.mjs 用棘轮守着「只减不增」）
js/reader.dom.js        DOM 工具（el/text，替代手拼 innerHTML）
js/reader.flags.js      远程开关客户端
js/theme.js             主题 + Service Worker 注册
js/native-bridge.js     App 壳的桥接补丁（放在站点侧，改桥不用发 App 版本；详见 app/）
js/types.d.ts           共享类型声明（只给 JSDoc / 编辑器用，不产出代码）

星图（站点子产品 /atlas/，不是章节阅读链路）
atlas/data/*.json       人物文字覆盖、地点、关系、时间线、伏笔、可见性、坐标
atlas/schema.json       数据结构的机器契约
atlas/build.mjs         校验并生成 atlas/generated/*（不手改产物）
atlas/query.mjs         AI / 作者共用的只读查询入口（支持 --json）
atlas/prompts/          写稿前检查、改稿冲突扫描、灵感提示词
atlas/index.html        读者页（默认按已发布章节过滤，完整视图需确认剧透）
atlas/atlas.js          交互：搜索/缩放/捏合/拖拽/事件面板/人物面板/历史返回
atlas/AGENTS.md         星图数据层的规则与命令

样式与资源
css/style.css           全站样式（浅色 / 深色两套令牌都在 :root 与 [data-theme="dark"]）
assets/                 立绘 18 张 + 楷体子集 + 封面/背景图（都由脚本产出，见下文两节）

文档（分层，同一件事只写一处）
README.md               本文 —— 怎么改
HANDOVER.md             交接说明 —— 现在是什么状态、哪里埋着坑（动工前先读）
PROJECT-OVERVIEW.md     项目全貌（对外介绍用）
docs/CHANGELOG.md       改动流水（只追加，最新的在最上面）
docs/SW-HISTORY.md      Service Worker 逐版变更记录（新版本在这一头追加，不写回 sw.js）
docs/INFINITE-SCROLL.md 无限流设计的实测笔记
docs/archive/           历史快照（停在当天，别当现状读）
app/                    安装包与 version.json（SW 不拦截，直连网络）

工具链（不参与页面运行）
tools/                  校验与生成脚本（`npm run` 是它们的一张索引）
tools/apply-character-text.mjs  工作台人物文字补丁 → 人物页源数据与页面
new-chapter.js          加新章节（写 manuscript/ + 生成章节页）
.githooks/pre-push      发版前九项校验（每个 clone 需启用一次，见下）
.github/workflows/      CI：每次 push 跑十项静态校验 + 端到端
package.json            npm run 入口（零依赖，只有 scripts）
jsconfig.json           类型检查配置（npx -y -p typescript tsc -p jsconfig.json --noEmit）
.editorconfig           缩进 / 换行（管键盘那侧）；.gitattributes 管仓库那侧
.gitignore
```

## 星图与本地工作台

星图是设定层，改它不影响章节阅读。常用命令：

```bash
node atlas/build.mjs                    # 校验并生成星图数据
node atlas/query.mjs context 林纾 --json # 给 AI 的上下文包
node tools/apply-character-text.mjs --write --gen  # 工作台人物文字 → 人物页
```

本地工作台不在仓库里，位置是 `~/linyuan-atlas-studio/`，双击桌面「临渊星图.app」打开。它改的是 `~/linyuan-live/atlas/data/*`，保存自动跑 `atlas/build.mjs`；顶栏「提交并推送」只推这个仓库。详细规则看 `atlas/AGENTS.md` 与 `HANDOVER.md` 的星图章节。

## 发版前必须做的一件事：升 `?v=`

`sw.js` 的 `cacheFirst` 是**命中就返回缓存**。让新 CSS/JS 生效靠的是 URL 里的版本号：

```bash
node tools/bump-assets.mjs --write   # 扫描全站 HTML，取最大 ?v= +1，全站统一替换
```

漏了这一步，用户最长要吃一天旧缓存（`sw.js` 里 24h 的 TTL 自愈才会兜回来），
所以**别靠记性**——把下面的 pre-push hook 打开，漏了会被直接拦住。

## 一次性启用 pre-push 校验（每个 clone 做一次）

```bash
git config core.hooksPath .githooks
```

启用后每次 `git push` 会先跑九项：

| 检查 | 脚本 | 拦住什么 |
|---|---|---|
| 全站 `?v=` 是否统一 | `node tools/bump-assets.mjs --check` | 有人拿到旧 CSS/JS（混版缓存） |
| 内容变了但缓存键没变 | `node tools/bump-assets.mjs --stale` | 改了 CSS/JS 忘了 +1：老读者拿旧文件配新 HTML（`--check` 只看「是否统一」，不看内容，所以另需一项） |
| PRECACHE 条目是否存在、引用是否闭环 | `node tools/check-precache.mjs` | SW 预缓存里放了一条 404；或预缓存的页面引用了某个离线拿不到的资源（2026-11-24 就这样漏过一张同学录缩略图，断网时是一张空卡） |
| 楷体子集是否覆盖正文 | `python tools/make-kai-subset.py --check` | 正文用了子集外的字（GB2312 一级字之外的生僻字）会显示成豆腐块 |
| 章节正文与源稿是否一致 | `node tools/manuscript-sync.mjs` | 正文被误改而没人发现 |
| 安装包与 `version.json` 是否一致 | `node tools/check-apk.mjs` | APK 与 size/sha256 清单不同步（App 内更新会装到坏包） |
| 内容契约是否自洽 | `node tools/check-content.mjs` | `content/*.json`（Android 原生版数据源）与站点正文逐字不一致 |
| store 之外有没有新增 localStorage 直写 | `node tools/check-storage-boundary.mjs` | 新代码绕开存储层自己拼键名；schema 升版时这些键不会迁移 |
| HANDOVER 里的数字与代码是否一致 | `node tools/check-docs.mjs` | 交接文档里的版本号、章数、行数过期，下一个人照着错的数字干活 |

任一失败会**阻止 push** 并打印修复命令；hook 只做拦截，不改你的文件。
没装 Node 的环境会打印提示并放行（不会把 push 卡死）。
紧急情况下可 `git push --no-verify` 跳过——但不建议养成习惯。

## 线上开关：出问题时先关功能，别回滚整站

`flags.json` 是不缓存的静态文件（SW 明确放行），改完 push 最多一分钟生效，
**不需要发版、不需要升 `?v=`**：

```json
{
  "flags": {
    "autoscroll": true,
    "readingAids": true,
    "anchorRestore": true,
    "backup": true
  }
}
```

| 开关 | 关掉之后 |
|---|---|
| `autoscroll` | 工具栏「自动」按钮隐藏，直接调用也只弹一句「暂时关闭」 |
| `readingAids` | 设置里的「阅读辅助」整组隐藏，开关调用被拒 |
| `anchorRestore` | 位置恢复退回按百分比（会偏一点，但能读） |
| `backup` | 「阅读数据」整组隐藏，弹窗入口被拒 |

三条设计约定：**拉不到就全开**（开关是止血工具，不能反过来影响可用性）；
**用的时候才问**（1.5 秒后才到的值立刻生效，不用刷新）；**只认 boolean**
（写 `"false"` 字符串不算关）。新增功能时把名字加进 `DEFAULTS` 与 `flags.json`。

## 章节源稿：manuscript/

`manuscript/chapter-NN.md` 是每一章的原文快照，由 `new-chapter.js` 在生成章节页时
一并写入。push 前会拿它和 `novel/chapter-NN.html` **逐字比对**（忽略空白），
不一致就拦住并打印第一个差异点：

```bash
node tools/manuscript-sync.mjs                        # 校验
node tools/manuscript-sync.mjs --verbose              # 附带每章字数
node tools/manuscript-sync.mjs --write --only chapter-02   # 有意改文后重新生成快照
```

为什么要有它：上周有一段正文被误改（「找我自己」那句），git 只能证明文件变了，
证明不了原文是什么。有了源稿，这类改动才有据可查。

## 人物录：创作源是飞书文档，数据落在 js/characters-data.js

同学录列表页和每个人的详细页都是**生成**的，别手改 HTML：

```bash
node tools/sync-characters.mjs --doc REiQd3RhZoXFGqxoZcRclL1NnWe --write   # 文档 → 数据文件
node tools/make-characters.mjs                                            # 数据文件 → 页面
```

人物信息（姓名、分组、徽标、台词、一句话简介、生日、设定、小传）的**创作源是飞书
文档《临渊羡鱼 · 人物设定》**（`document_id` `REiQd3RhZoXFGqxoZcRclL1NnWe`）；
`js/characters-data.js` 是它落盘后的站点版，**也是产物** —— 手改会被下次同步覆盖。
`sync-characters.mjs` 默认 dry-run（打印「谁新增 / 谁删除 / 哪个字段 旧 → 新」），
`--write` 才落盘，`--write --gen` 连生成页面一起跑。同步不会动的只有 `portrait`
（立绘文件名）与 `initial`（占位字）：这两项不在文档里，按 slug 从现有数据原样保留。
`make-characters.mjs` 会：

- 生成 `novel/characters.html`（「新叶 / 青枝 / 乔木」分组 + 每张卡片的「详细 ›」入口）
- 生成 `novel/character-<slug>.html` × 18（立绘、身份徽标、生日、台词、小传、设定标签）
- 把新详细页**和立绘文件**登记进 `sw.js` 的 `PRECACHE` 并把 `CACHE` 名 +1
  （和加章节同一套逻辑；立绘漏登记 = 离线打开同学录新人是破图）。数据里写了
  `portrait` 但 `assets/` 里没这个文件时，脚本直接报错退出

列表页的整卡点击没有用 JS：`.char-more` 的 `::after` 撑满卡片当热区，`.char-photo`
提了 `z-index`，所以立绘按钮（灯箱）照样能点。也因为这个结构，卡片不能改成 `<a>`
——卡里的 `<button>` 嵌进 `<a>` 不合法。

### 立绘怎么来、怎么保持一致

18 张立绘全部在位（`assets/portrait-<slug>-1024.webp`，1024×960、80-185KB；沈若栖那张为 AI 生成、按既有画风对齐）：

- **新叶 4 位学生用图生图**：拿林纾/叶南衡/江不秋的立绘做参考、保真度调低，
  提示词里显式写「保持白色短袖衬衫、红领结/深蓝领带、浅蓝滚边、圆形金色校徽、
  秋天梧桐背景、水彩画风不变」，同时指定**另一个人**的姿势/发型/表情。
  保真度调低 + 显式区分是必须的——调高了生成出来就是参考人物的换头版。
- **乔木 10 位长辈用文生图**：同一套画风描述词 + 各自身份着装（白大褂、西装、
  运动 Polo、风衣…）。
- 生成后统一后处理：**裁掉底部 64px**（水印带就在底部约 50px 内，与原立绘当初
  同手法）、转 webp。别用「模糊填充补水印」——补过的地方会留下一条可见的
  水平截断线，作者一眼就能看出来；水印只要在底部 64px 内，裁切就是最干净的解。
- 长辈立绘不与校徽对齐（他们没有校服），学生立绘的校徽由模型继承自参考图。

## 改了阅读器之后：跑一遍端到端测试

阅读器的关键逻辑全是布局数学（位置锚点、进度百分比、页码、剩余时间、自动滚屏），
在假 DOM 里测没有意义，所以测试直接开无头 Chromium 驱动真页面：

```bash
node tools/e2e.mjs            # 端到端断言（全绿才算过），约 2~3 分钟；失败退出码 1
node tools/e2e.mjs --verbose  # 顺带打印每项的实际值
```

它会自己起静态服务器（默认 8765，可用 `--port` 改）、自己找本机 Chrome/Edge、
跑完自清理。**没有浏览器或 Node < 22 时打印提示并 exit 0**，不会卡住 push。
覆盖：init 与存储迁移、锚点写入/恢复（±6%）、改字号不跑位、目录/摘句/设置面板、
主题三处同步、自动滚屏四条路径、备份导出/导入、书架页指标、阅读器内全章搜索
（中文命中 / 落点是否准 / 断网仍可搜）、全程无未捕获异常。

类型检查（JSDoc，不产出文件；VS Code 打开即有波浪线）：

```bash
npx -y -p typescript tsc -p jsconfig.json --noEmit
```

## 服务端校验（GitHub Actions）

`.github/workflows/verify.yml` —— 每次 push / PR 跑两个 job：

| job | 内容 |
|---|---|
| 静态校验 | ① `?v=` 统一 ② 内容变了但缓存键没变 ③ 预缓存条目 ④ 楷体子集覆盖 ⑤ 正文与源稿一致 ⑥ 安装包与 `version.json` 一致 |
| 端到端 | 真浏览器断言全套（ubuntu 自带 Chrome，`CI=true` 时自动补 `--no-sandbox`） |

为什么还要 CI：pre-push 钩子只在**配过 `core.hooksPath` 的那个 clone** 里生效。
换台机器（比如 Mac 上）改完推上去，一项都不会跑；CI 在服务端跑，谁的机器都一样。

首次运行 28 秒（2026-10-24，run #1 通过）。两点提醒：

- 改这个文件需要带 `workflow` 权限的 token。当前 PAT 已带 `repo, workflow`（2026-10-25 换的），
  可以直接推；哪天换了新 token 又只勾 `repo`，整笔 push 会被拒（不只是这一个文件）；
- `tools/e2e.mjs` 在 `CI` 环境下找不到浏览器会**直接失败**（本地才跳过），避免"假绿"。

## 其它工具

```bash
node tools/contrast-audit.mjs                 # 4 个页面 × 浅色/深色 的文字对比度审计（WCAG）
node tools/contrast-audit.mjs --min 4.5       # 只列未达标
node tools/contrast-audit.mjs --theme dark    # 只看深色
node tools/contrast-audit.mjs --inject ':root{--text-muted:#756654}'   # 不改仓库，试一个令牌取值
node tools/bump-assets.mjs                    # dry-run，先看版本号会变成什么
node new-chapter.js <原稿.md>                  # 从 Markdown 生成新章节（见脚本头部注释）
```

对比度审计不读 CSS 的 `background-color`（本站底色大量是渐变叠加，读到的是透明），
而是把文字临时置透明后**截图采样真实合成背景**再按 WCAG 相对亮度实算。

## 约定

- **阅读器的模块依赖是单向的**：`reader.js`（入口）→ `reader.ui.js` → `reader.engine.js` → `reader.store.js`，
  工具 `reader.dom.js` 谁都能用。每一层要调外层的东西时，在文件头声明同名 shim ——
  那份 shim 清单就是这个模块「依赖外部什么」的全部答案，不需要读别的文件去猜。
- **store 不认识 DOM，engine 不认识面板**。往 engine 里加面板代码、往 store 里加样式逻辑，
  都是在把刚拆开的边界重新糊上。
- 新写的界面用 `LY.dom.el()` 构建，不要拼 innerHTML；老面板下次改到时顺手换，不专门开重构。
- `js/chapters.js` 是章节的唯一数据源；加章节用 `new-chapter.js`，不要手改目录页。
- `js/characters-data.js` 是人物的唯一数据源；`novel/characters.html` 与 `novel/character-*.html` 由 `tools/make-characters.mjs` 生成，不要手改。
- 深浅两套颜色令牌都在 `css/style.css` 的 `:root` / `[data-theme="dark"]` 里，
  新增颜色请走令牌，不要在组件里写死——深色主题的坑基本都来自写死的浅色值。
- 改 `sw.js` 的 `PRECACHE` 内容时，`CACHE` 版本号要一起 +1，否则老用户不会重新 install。
- **会变的数字只写在 `HANDOVER.md` 的「一页纸现状」**（版本号、章数、行数、体积），
  由 `node tools/check-docs.mjs` 守着；README 与 `PROJECT-OVERVIEW.md` 讲「怎么改」和「全貌」，
  不写这类数字——写了没人校验，迟早过期。`sw.js` 每一版为什么升记在 `docs/SW-HISTORY.md`。
- **存 localStorage 走 `reader.store.js`**。store 之外还剩一些历史遗留的直写，
  `node tools/check-storage-boundary.mjs` 只许它们变少（棘轮）；确实减掉几处后用 `--write` 下调基线。

## 版权与许可

- **正文、人物立绘、封面**：版权归作者所有。仓库公开托管不等于授权转载。
- **字体**：站酷小薇与楷体子集均依 SIL Open Font License 1.1 自托管，
  许可原文见 `assets/fonts/OFL-zcool-xiaowei.txt` 与 `assets/fonts/OFL-*.txt`。
- **代码**：仓库目前没有 LICENSE 文件。
