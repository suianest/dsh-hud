# DSH HUD 素材台账（PPT 用）

扫描对象：`D:\DeepSeekData\workspace\dsh-hud`
扫描时间：2026-12-09
仓库 HEAD：`1266294`（2026-12-07 22:32:39 +0800）
工作区状态：29 个文件改动/新增未提交（0.9.3 未入库）

格式：`事实 | 来源文件:行号 | 可信度`

## 一、项目与版本

- 项目是一颗常驻桌面的 64px 鲸鱼胶囊，点开为 520×720 面板并内嵌 DSH Web UI | README.md:3-4 | 高
- 应用（Electron）版本 0.9.3 | app/package.json:3 | 高
- npm 包名 `dsh-hud-capsule`，版本 0.9.3 | package.json:2-3 | 高
- 插件包名 `@dsh-hud/token-bridge`，版本 1.1.0，与应用版本分开 | plugin/package.json:2-3 | 高
- 应用与插件版本独立维护，改协议时两侧 `protocolVersion` 必须对齐 | CHANGELOG.md:9 | 高
- `protocolVersion` 当前为 1 | docs/discovery-contract.md:11 | 高
- README 版本行已与 package.json 一致（App / 插件均为 0.9.3） | README.md:7-8 | 高
- 许可证 MIT | package.json:39 | 高
- 支持系统：Windows 10 1809+ / Windows 11，x64 | README.md:9 | 高
- 运行环境要求 Node >= 20 | package.json:48-50 | 高
- 仓库地址 github.com/suianest/dsh-hud | package.json:40-43 | 高
- 一句话简介：Windows 常驻胶囊 + 520×720 紧凑面板（DSH 插件 + Electron 伴生应用） | package.json:4 | 高
- 工作方式：DSH 内薄插件写 discovery 文件，Electron 读该文件加载 Web UI | README.md:13-17 | 高

## 二、安装与使用（README）

- 安装路线共三条，按 C npm → A 便携 → B GitHub 排序 | README.md:40-44 | 高
- npm 安装命令：`pnpm add dsh-hud-capsule`（或 `dsh plugin add`） | README.md:47-48 | 高
- 便携路线：下载 `install-dsh-hud.cmd`，脚本创建 `%LOCALAPPDATA%\DSH HUD`、下载解压并校验 SHA-256 | README.md:58-61 | 高
- GitHub 路线：`dsh plugin add github:suianest/dsh-hud`，需要 git | README.md:71-74 | 高
- 全局显示/隐藏热键：`Ctrl+Alt+Space` | README.md:82 | 高
- 命令面板入口：⌘ 按钮或 `Ctrl+K` | README.md:83 | 高
- 选中即问为两步：任意应用 `Ctrl+C` 后在 HUD 按 `Ctrl+Alt+Q` | README.md:86 | 高
- 余额：命令面板 → Balance，实时请求 | README.md:87 | 高
- 宏：命令面板里的 `Macro ·` 项或 Manage macros… | README.md:88 | 高
- 应用内更新只下载约 0.5 MB 的 `app.asar`，退出后替换并重启 | README.md:96-97 | 高
- 插件每 6 小时检查一次 npm，有新版本时 ⌘ 按钮显示琥珀点 | README.md:98-99 | 高
- 已知限制：拖边可临时改尺寸但不持久化，收起再开回到 520×720 | README.md:371 | 高
- 已知限制：一步直读受控件与权限限制，默认不宣传 | README.md:372 | 高
- 已知限制：必须带 `--no-sandbox` 启动 | README.md:375 | 高
- 已知限制：双屏、跨 DPI 尚未真机验证 | README.md:376 | 高
- 已知限制：exe 未嵌图标/版本资源 | README.md:377 | 高
- 0.5.5 前插件直接 spawn 被系统拒绝（0x80000003），之后改子进程可行 | README.md:378 | 高

## 三、功能演进（0.8.x → 0.9.3）

- 0.9.3 新增「更新公告」：命令面板打开只读卡片，逐条列本版改动，可复制、跳 GitHub | CHANGELOG.md:15 | 高
- 0.9.3 更新公告数据来自 `app/src/release-notes.json`，随 asar 打包，离线可读 | CHANGELOG.md:16 | 高
- 0.9.3 检查更新对话框会带新版本要点（`manifest.notes`） | CHANGELOG.md:17 | 高
- 0.9.3 新增会话角标：右侧数字显示运行中会话数，待确认变琥珀，0 隐藏 | CHANGELOG.md:18 | 高
- 0.8.1 审批/提问提醒：面板外弹提醒，Windows 通知不可用时降级为右下角卡片 8 秒 | README.md:21-22 | 高
- 0.8.1 面板开着、HUD 有焦点或设置 `DSH_HUD_NO_TOAST=1` 时不打扰；多条待确认每 30 秒合并 | README.md:23 | 高
- 0.8.1 修复自动放行工具误亮琥珀带、宏删除加二次确认 | README.md:24 | 高
- 0.8.0 待确认琥珀带：会话事件（毫秒级）+ 2 秒一次会话日志扫描（覆盖其他 agent） | README.md:28-30 | 高
- 0.8.0 蓝带在回合结束后继续移动 3 秒再消失 | README.md:31-32 | 高
- 0.8.0 插件每 15 秒重播一次 agent 状态，HUD 重启后状态可恢复 | README.md:33-34 | 高
- 0.8.0 余额点击时实时请求 `api.deepseek.com/user/balance`，key 可取环境变量、config 或 DSH 凭据库 | README.md:35-36 | 高
- 0.8.0 token 未就绪时不写坏的 discovery，改为退避重试 | README.md:37-38 | 高

## 四、应用端（Electron）

- 应用入口 `main.js`，单实例锁 / userData / 启动探针 / 扩展加载 / 快捷方式 | app/main.js:1；README.md:329 | 高
- `main.js` 361 行 | app/main.js:1（行数） | 高
- `main.js` 内定义 `bootLog`、`capturePaths`、`runCaptureFlow` 等函数 | app/main.js:36,250,272 | 高
- preload 桥 97 行，暴露拖拽、收起、命令面板等 IPC | app/preload.js:1；README.md:330 | 高
- 独立更新脚本 `updater.cjs` 负责退出后替换 asar 并重启 | README.md:331 | 高
- 单窗口双态状态机 `hud-window.js` 2,447 行 | app/src/hud-window.js:1 | 高
- 内嵌 DSH Web UI 的模块 `web-embed.js` 598 行 | app/src/web-embed.js:1 | 高
- 读 discovery 的模块 `discovery.js` 94 行 | app/src/discovery.js:1 | 高
- 520 紧凑 CSS 注入模块 `compact-css.js` 77 行 | app/src/compact-css.js:1 | 高
- 扩展点模块 `extensions.js` 211 行（菜单 / 控制动作 / CSS / 外部扩展目录） | app/src/extensions.js:1；README.md:337 | 高
- 全局热键模块 `hotkeys.js` 103 行 | app/src/hotkeys.js:1 | 高
- 开机自启模块 `autostart.js` 180 行 | app/src/autostart.js:1 | 高
- 开始菜单快捷方式模块 `shortcut.js` 121 行 | app/src/shortcut.js:1 | 高
- 检查/下载/暂存更新的模块 `updater.js` 179 行 | app/src/updater.js:1 | 高
- 路径与环境探测模块 `config.js` 164 行 | app/src/config.js:1 | 高
- 尺寸与阈值常量 `constants.js` 93 行 | app/src/constants.js:1 | 高
- 通知与红点状态 `notify.js` 116 行 | app/src/notify.js:1 | 高
- 宏加载与匹配 `macros.js` 165 行 | app/src/macros.js:1 | 高
- 余额读取 `balance.js` 125 行 | app/src/balance.js:1 | 高
- 应用内提醒卡片 `toast.js` 142 行 | app/src/toast.js:1 | 高
- 选中即问取词 `selection.js` 324 行 | app/src/selection.js:1 | 高
- 控制桥 `control.js` 168 行 | app/src/control.js:1 | 高
- 更新公告数据 `release-notes.json` 28 行 | app/src/release-notes.json:1 | 高
- `app/src` 共 18 个 .js，合计 5,393 行 | app/src/（18 文件 wc -l 汇总）:1 | 高
- 渲染层 shell：`index.html` 103 行、`hud.js` 714 行、`hud.css` 683 行 | app/renderer/index.html:1；app/renderer/hud.js:1；app/renderer/hud.css:1 | 高
- 渲染层另有 `host-bounds.js`、`web-preload.js`、`error.html` | app/renderer/（文件清单）:1 | 高
- `app/package.json` 脚本只有 start 与 check（check 用 node --check 校验 15 个文件） | app/package.json:12-14 | 高
- 应用构建依赖 electron ^44.7.0、electron-builder ^26.0.12 | app/package.json:16-19 | 高
- 打包配置输出到 `../dist`，target 为 dir + zip，x64 | app/package.json:20-54 | 高
- `app/scripts` 有 8 个脚本：build-portable、check-hud、focus-dsh、launch-hud、make-icon、make-portable、run-hud、verify-hud | app/scripts/（文件清单）:1 | 高

## 五、插件端（Cordis 插件）

- 插件入口 `plugin/index.js`，2,806 行 | plugin/index.js:1 | 高
- 插件 `type: module`，exports 暴露 index、locale、icon | plugin/package.json:5-10 | 高
- 插件通过 `dsh.bundle.patch` 指向 `cordis.patch.yml` | plugin/package.json:17-21 | 高
- `cordis.patch.yml` 4 行 | plugin/cordis.patch.yml:1 | 高
- 语言文件 en.json / zh.json 各 6 行 | plugin/locale/en.json:1；plugin/locale/zh.json:1 | 高
- 插件目录共 6 个文件（含 icon.svg） | plugin/（文件清单）:1 | 高
- `resolveHud()` 解析 HUD 安装位置 | plugin/index.js:245 | 高
- `resolveDesktopExe()` 解析桌面版 exe | plugin/index.js:395 | 高
- `requestVerdict()` 审批请求判定 | plugin/index.js:448 | 高
- `shouldNotifyTurn()` 回合完成通知判定 | plugin/index.js:482 | 高
- `installForegroundWatch()` 前台窗口监听 | plugin/index.js:518 | 高
- `installStatusWatch()` agent 状态监听 | plugin/index.js:597 | 高
- `snapshotSessionRoots()` / `scanSessionApprovals()` 会话日志快照扫描 | plugin/index.js:696,750 | 高
- `installApprovalWatch()` 审批/提问监听（事件 + 快照双源） | plugin/index.js:839 | 高
- `installBalanceWatch()` 余额刷新 | plugin/index.js:1074 | 高
- `installTurnNotify()` 回合完成通知 | plugin/index.js:1180 | 高
- `apply()` 插件挂载入口 | plugin/index.js:1262 | 高
- `captureSelectionText()` 选中文字抓取 | plugin/index.js:65 | 高
- 插件写 discovery 时带 `protocolVersion` | plugin/index.js:1477 | 高

## 六、文档（docs/ 共 43 个 .md）

- docs 目录 43 个 Markdown 文件 | docs/（glob *.md 计数）:1 | 高
- `acceptance-verify-p2.md`：DSH HUD — P2 修复复核（t16/t17） | docs/acceptance-verify-p2.md:1 | 高
- `acceptance-verify-p3.md`：DSH HUD P3 修复复核（t23） | docs/acceptance-verify-p3.md:1 | 高
- `acceptance-verify-ui2.md`：t38 验收报告：UI 第二批 + P-02 分发改造 | docs/acceptance-verify-ui2.md:1 | 高
- `acceptance-verify.md`：t12 修复复核报告（D1–D5 + 两项真机反馈） | docs/acceptance-verify.md:1 | 高
- `acceptance.md`：DSH HUD 端到端验收报告（t8） | docs/acceptance.md:1 | 高
- `audit-app.md`：DSH HUD app 侧全流程审计（t41） | docs/audit-app.md:1 | 高
- `audit-plugin.md`：插件侧全流程审计（t40） | docs/audit-plugin.md:1 | 高
- `audit-regression.md`：t42 回归与流程可执行性验证 | docs/audit-regression.md:1 | 高
- `bug-audit-2.md`：DSH HUD 第二轮隐藏 bug 审计（t20） | docs/bug-audit-2.md:1 | 高
- `bug-audit.md`：DSH HUD 隐藏 bug 审计（t13） | docs/bug-audit.md:1 | 高
- `discovery-contract.md`：discovery.json / control.json 契约 | docs/discovery-contract.md:1 | 高
- `embed-feasibility.md`：520×720 内嵌 DSH Web UI：可行性评估与 CSS 适配清单 | docs/embed-feasibility.md:1 | 高
- `environment.md`：运行环境与兼容性 | docs/environment.md:1 | 高
- `extending.md`：扩展点（加新功能从这里开始） | docs/extending.md:1 | 高
- `install-via-npm.md`：通过 npm 包名一键安装（流程摸底） | docs/install-via-npm.md:1 | 高
- `plugin-app-bridge.md`：DSH HUD 插件 ↔ 悬浮窗集成（t7） | docs/plugin-app-bridge.md:1 | 高
- `portability-verify.md`：t29 开箱可移植性验收报告 | docs/portability-verify.md:1 | 高
- `portability.md`：DSH HUD 可移植性审计与配置方案（t25） | docs/portability.md:1 | 高
- `qa-0.5.6.md`：0.5.6 QA 验收清单（P-14 方案 A：插件版本提示） | docs/qa-0.5.6.md:1 | 高
- `release-notes-0.3.0.md`：DSH HUD v0.3.0 | docs/release-notes-0.3.0.md:1 | 高
- `release-notes-0.3.0.bilingual.md`：DSH HUD v0.3.0（中英） | docs/release-notes-0.3.0.bilingual.md:1 | 高
- `release-notes-0.3.0.en.md`：DSH HUD v0.3.0（英文） | docs/release-notes-0.3.0.en.md:1 | 高
- `release-notes-0.4.0.bilingual.md`：DSH HUD 0.4.0 — 便携包换布局、首次运行自动装、应用内更新 | docs/release-notes-0.4.0.bilingual.md:1 | 高
- `release-notes-0.4.1.bilingual.md`：DSH HUD v0.4.1 | docs/release-notes-0.4.1.bilingual.md:1 | 高
- `release-notes-0.4.2.bilingual.md`：DSH HUD 0.4.2 | docs/release-notes-0.4.2.bilingual.md:1 | 高
- `release-notes-0.5.1.bilingual.md`：DSH HUD v0.5.1 | docs/release-notes-0.5.1.bilingual.md:1 | 高
- `release-notes-0.5.2.bilingual.md`：DSH HUD v0.5.2 | docs/release-notes-0.5.2.bilingual.md:1 | 高
- `release-notes-0.5.4.bilingual.md`：DSH HUD v0.5.4 — 被安全软件拦住时不再静默 | docs/release-notes-0.5.4.bilingual.md:1 | 高
- `release-notes-0.5.5.md`：DSH HUD v0.5.5 | docs/release-notes-0.5.5.md:1 | 高
- `release-notes-0.5.6.md`：DSH HUD v0.5.6 | docs/release-notes-0.5.6.md:1 | 高
- `release-notes-0.5.7.md`：DSH HUD v0.5.7 | docs/release-notes-0.5.7.md:1 | 高
- `release-notes-0.5.8.md`：DSH HUD v0.5.8 — 修复「打开 DSH 桌面窗口」与 IPC 轮询死循环 | docs/release-notes-0.5.8.md:1 | 高
- `release-notes-0.5.9.md`：DSH HUD v0.5.9 — 面板空白可诊断 / 视图自愈 | docs/release-notes-0.5.9.md:1 | 高
- `release-notes-0.5.12.md`：DSH HUD 0.5.12 | docs/release-notes-0.5.12.md:1 | 高
- `release-notes-0.5.13.md`：DSH HUD 0.5.13 | docs/release-notes-0.5.13.md:1 | 高
- `release-notes-0.6.0.md`：DSH HUD 0.6.0 | docs/release-notes-0.6.0.md:1 | 高
- `release-notes-0.7.0.md`：DSH HUD 0.7.0 | docs/release-notes-0.7.0.md:1 | 高
- `release-notes-0.8.1.md`：DSH HUD 0.8.1 | docs/release-notes-0.8.1.md:1 | 高
- `release-notes-0.9.2.md`：无一级标题（文件未找到 h1） | docs/release-notes-0.9.2.md:1 | 高
- `release.md`：发布流程（Release） | docs/release.md:1 | 高
- `roadmap.md`：未完成计划（Roadmap） | docs/roadmap.md:1 | 高
- `token-bridge.md`：DSH HUD token 桥（token bridge） | docs/token-bridge.md:1 | 高
- `update-test-env.md`：测试专用：更新检查的本地清单地址 | docs/update-test-env.md:1 | 高
- docs 下另有 2 个 PDF 与 `img/`、3 个 Python 生成脚本 | docs/（目录清单）:1 | 高
- `app/docs` 有 3 个设计文档 | app/docs/（文件清单）:1 | 高
- `control-bridge.md`：DSH HUD — control-bridge（控制桥）与单实例重拉去抖（t11） | app/docs/control-bridge.md:1 | 高
- `web-embed.md`：DSH HUD · Web 内容嵌入（t6） | app/docs/web-embed.md:1 | 高
- `window-skeleton.md`：DSH HUD 悬浮窗骨架 + 联动（window-skeleton） | app/docs/window-skeleton.md:1 | 高
- README 共 383 行，含 How it works / What's new / Install / Usage / Updates / 中文文档 / 目录结构 / 开发 / 已知限制 | README.md:1-383 | 高
- CHANGELOG 共 531 行，最新条目为 `[App 0.9.3] - 2026-12-09` | CHANGELOG.md:12 | 高
- 操作日志目录 `操作日志/` 存放一次性取证，README 注明不入库 | README.md:353 | 高

## 七、Git 时间线

- 首次提交：`927cd4a`，2026-11-11 18:17:55 +0800，标题 `init: DSH HUD 0.3.0 — floating capsule for DeepSeek Harness` | git log（.git）:1 | 高
- 提交总数 46 | git rev-list --count HEAD（.git）:1 | 高
- `v0.3.0` 标签：2026-11-11 | .git/refs/tags/v0.3.0:1 | 高
- `v0.4.0` 标签：2026-11-11 | .git/refs/tags/v0.4.0:1 | 高
- `v0.4.1` 标签：2026-11-15 | .git/refs/tags/v0.4.1:1 | 高
- `v0.4.2` 标签：2026-11-16 | .git/refs/tags/v0.4.2:1 | 高
- `v0.5.0`、`v0.5.1` 标签：2026-11-16 | .git/refs/tags/v0.5.0:1；.git/refs/tags/v0.5.1:1 | 高
- `v0.5.2` 标签：2026-11-17 | .git/refs/tags/v0.5.2:1 | 高
- `v0.5.4`、`v0.5.5` 标签：2026-11-18 | .git/refs/tags/v0.5.4:1；.git/refs/tags/v0.5.5:1 | 高
- `v0.5.6`、`v0.5.7` 标签：2026-11-20 | .git/refs/tags/v0.5.6:1；.git/refs/tags/v0.5.7:1 | 高
- `v0.5.8` 标签：2026-11-23 | .git/refs/tags/v0.5.8:1 | 高
- `v0.5.9` 标签：2026-11-24 | .git/refs/tags/v0.5.9:1 | 高
- `v0.5.12` 标签：2026-11-28 | .git/refs/tags/v0.5.12:1 | 高
- `v0.6.0` 标签：2026-12-01 | .git/refs/tags/v0.6.0:1 | 高
- `v0.7.0` 标签：2026-12-03 | .git/refs/tags/v0.7.0:1 | 高
- `v0.8.0`、`v0.8.1` 标签：2026-12-05 | .git/refs/tags/v0.8.0:1；.git/refs/tags/v0.8.1:1 | 高
- `v0.9.2` 标签：2026-12-07，指向 `1266294` | .git/refs/tags/v0.9.2:1 | 高
- 当前 HEAD 为 `1266294`，2026-12-07 22:32:39 +0800，标题 `feat(0.9.2): R-7 two-step selected-text ask (Ctrl+Alt+Q), clipboard fallback; reveal/no-motion fixes; docs` | git log -1（.git）:1 | 高
- 工作区有 29 个未提交改动/新增（0.9.3 内容） | git status --porcelain（.git）:1 | 高
- 仓库跟踪文件 197 个 | git ls-files（.git）:1 | 高

## 八、代码规模

- 应用端 JS：`src` + `renderer` 共 6,329 行 | app/src、app/renderer（wc -l 汇总）:1 | 高
- 应用端另有 `main.js` 361 行、`preload.js` 97 行 | app/main.js:1；app/preload.js:1 | 高
- 应用端 CSS/HTML 合计 1,244 行 | app/renderer/hud.css:1；app/renderer/index.html:1；app/renderer/error.html:1 | 高
- 插件端单文件 `index.js` 2,806 行 | plugin/index.js:1 | 高
- 插件端其余文件：patch 4 行、两个语言文件各 6 行 | plugin/cordis.patch.yml:1；plugin/locale/en.json:1；plugin/locale/zh.json:1 | 高
- 测试：133 个文件，合计 6,305 行 | tests/（wc -l 汇总）:1 | 高
- 文档：docs 43 个 .md，app/docs 3 个 .md | docs/（文件计数）:1；app/docs/（文件计数）:1 | 高
- 截图目录 13 个文件 | screenshots/（文件计数）:1 | 高
- `app/src` 模块数 18 个 .js | app/src/（文件计数）:1 | 高

## 九、未找到 / 未核验（按约束不推测）

- npm registry 线上 latest = 0.9.2（2026-12-11 核验；tarball `dsh-hud-capsule-0.9.2.tgz`，unpacked 146,706 B，fileCount 10） | registry.npmjs.org（2026-12-11 访问）:— | 高
- GitHub Release latest = v0.9.2（id 472446346，7 资产：zip 148,953,074 / asar 616,264 / manifest 245 / installer cmd 608 / ps1 8,087 / 安装流程 PDF 540,524 / 使用引导 PDF 1,275,016） | api.github.com/repos/suianest/dsh-hud/releases/latest（2026-12-11 访问）:— | 高
- 报名表为空白模板，字段：姓名 / 性别 / 学院 / 联系电话 / 学号 / 作品名称 / 作品简介 / AI 工具及创作说明；无个人信息 | 浙江药科职业大学PPT创作大赛报名表.docx（2026-12-11 读取）:— | 高
- 双屏/跨 DPI 真机结果：未找到（README 标注尚未验证） | README.md:376 | 高
- 插件在实际 DSH profile 中以 npm 包形态加载的记录：未找到（本次扫描范围内无该记录文件） | docs/（未发现对应记录）:— | 低
