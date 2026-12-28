# Changelog

本项目的重要变更记录在此文件。

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)：

- 应用（`app/package.json`）在 `0.x` 阶段按语义版本递增；
- 插件（`plugin/package.json`）独立版本，改协议时双方 `protocolVersion` 必须对齐；
- 每个版本的条目在发版前写好，正文直接复制进 GitHub Release。

## [App 0.9.10] - 2026-12-28

### Fixed
- 会话角标只增不减：`installStatusWatch` 增加 `agent/disposed` 与 `session/disposed` 监听，代理/会话离开注册表时立即从运行集合移除并刷新角标，不再依赖可能缺失的 `idle` 状态事件。
- 角标不再统计子代理（`session.header.origin === 'subagent'`）：一个任务派生多个子代理不再把数字顶高，只统计用户可见的顶层会话。
- 同一 DSH 宿主内若因插件重载残留多个 watcher，只允许最新的 status watcher 写 `control.json`（旧的立即停止），避免旧实例的 15 秒心跳用过期计数覆盖新值。

### Notes
- 插件 `@dsh-hud/token-bridge` 升至 1.1.5；`dsh-hud-capsule` 升至 0.9.10。更新 npm 包后需要重启一次 DSH，让宿主卸载旧插件实例，角标修复才会完全生效。

## [App 0.9.9] - 2026-12-28
## [App 0.9.9] - 2026-12-28

### Fixed
- 修复开机启动快捷方式竞态：插件启动时的 autostart 校准与 HUD 启动后经 IPC 发起的 autostart 请求并发执行，两个 `applyAutostart` 会同时创建/删除 `Startup\dsh-hud.lnk`，导致写入短暂失败并错误回退为 `dsh-hud.vbs`（甚至删掉刚建好的 `.lnk`）。现在用 Promise 队列串行执行 `applyAutostart`，每次 apply 都看到上一次的结果。
- `ensureStartupShortcut` 失败时重试一次（间隔 160ms），区分 Explorer 短暂锁住新写的 `.lnk` 与真实失败；成功校验目标/参数后才清理 `.vbs`。

### Notes
- 插件 `@dsh-hud/token-bridge` 升至 1.1.4；`dsh-hud-capsule` 升至 0.9.9。启动项恢复为 `Startup\dsh-hud.lnk`，不再误降级为 `.vbs`。

## [App 0.9.8] - 2026-12-28

### Fixed
- 重新定义「DSH 在前台」：改为判断 DSH 主窗口是否在桌面上打开（`IsWindowVisible` 且非最小化 `IsIconic`），不再依赖当前激活窗口 `GetForegroundWindow`。窗口开着但被其他应用遮住时也算在桌面上；最小化到任务栏/托盘（只有后台图标）不算。
- 配合 0.9.7 通知规则：DSH 主窗口开着时完成通知按 option B 静默记录（不发光，由前台心跳/打开 DSH/点击胶囊清除）；只有后台图标、没有桌面窗口时仍照常记录并发光/留红点。面板打开时仍直接跳过。

### Notes
- 插件 `@dsh-hud/token-bridge` 升至 1.1.3（窗口探测脚本更新），`dsh-hud-capsule` 升至 0.9.8。

## [App 0.9.7] - 2026-12-28

### Changed
- 去掉 0.9.5 引入的「DSH 在前台时单任务静默跳过」特例：只要完成通知到达时 DSH 在前台，无论单任务、多任务并行还是合并批次，都按 option B 记录静默未读（`unread` 增加、不发光、不亮红描边），由后续 DSH 前台心跳或打开 DSH/点击胶囊清除；不再完全跳过、不再吞掉未读。
- 面板打开时仍然直接跳过完成通知（0.9.6 规则保留）：不累计未读、不发光、不留红点。

### Notes
- 本次仅应用端通知规则调整；插件仍为 `@dsh-hud/token-bridge` 1.1.2，`dsh-hud-capsule` 同步升到 0.9.7。

## [App 0.9.6] - 2026-12-28

### Fixed
- 面板打开时的完成提醒改为直接跳过：面板处于打开状态时，无论单任务、多任务并行还是合并批次到达的 `done` 通知，都不再累计未读、不发光、不留红点；收起面板后不会残留红点（修正 0.9.5 引入的“单任务才静默、多任务仍留红点”规则）。
- 面板打开时如果尚有旧未读，顺手清掉；合并批次 `count > 1` 也同样跳过。

### Notes
- DSH 在前台时的单任务静默规则保留；多任务并行且 DSH 在前台仍记静默红点（由下一次 DSH 前台消息清除）。

## [App 0.9.5] - 2026-12-28

### Fixed
- DSH 0.3.0-rc.5 审批/提问 waterfall 兼容：HUD 插件监听 `approval/request`、`user-questions/request` 后原样返回 `next()` 的结果；修复升级 DSH 后审批结果被 HUD 吃成 `unavailable`，进而触发 dsh-im `Error: approval settled`、宿主提示「应用无法启动或已意外停止」的问题。
- 任务完成提醒：单个顶层任务完成且面板已打开或 DSH 在前台时直接计为已看，不再累计未读、不留红点；多任务并行完成仍保留红点。
- 前台切换：插件在 DSH 切到其他应用时立即通知 HUD（配合 7 秒新鲜窗口兜底），避免切走后红点残留或切回后误清。
- 自动启动与快捷方式修复：DSH 更新或安装路径变化后，开始菜单、桌面和开机启动快捷方式会自动校正到当前安装位置；快捷方式写入瞬时失败时不再错误降级为 `.vbs`。

### Notes
- npm 插件包 `dsh-hud-capsule@0.9.5` 内含 `@dsh-hud/token-bridge` 1.1.2；DSH 0.3.x 用户升级插件即可，无需降级 DSH。
- 应用界面无变化，`app.asar` 更新版本与随包更新公告。

## [Plugin 1.1.2] - 2026-12-28

### Fixed
- 兼容 DSH 0.3.0-rc.5 的审批/提问 waterfall：`approval/request`、`user-questions/request` 监听器把 `next()` 的返回值原样返回，不再截断审批结果。
- 前台监听：DSH 失去前台时上报 `foreground {app:'other'}`；DSH 在前台时立即或每 5 秒心跳一次。
- 完成通知：顶层会话 `turn/start` / `turn/end` 计数随 notify 上报 `running`，供 HUD 判断单任务静默与多任务红色提醒。
- 自动启动/快捷方式：开始菜单、桌面、开机启动快捷方式按现有目标比对并自动修复（桌面路径走系统真实 Desktop）；瞬时文件占用时保留 `.lnk`，避免错误降级 `.vbs`；测试隔离 `APPDATA`，不再改动真实启动项。

### Notes
- 兼容 DSH 0.3.x 的 Cordis 4 根上下文与 `webserver/entry-url` 签名地址（自 1.1.1 起）。

## [App 0.9.4] - 2026-12-15

### Fixed
- 兼容 DSH 0.3.x（Cordis 4）：插件根上下文改读 `Symbol.for('cordis.root')`，修复 `cannot get property "root" without inject` 导致插件加载失败、HUD 无法连接。
- 兼容 DSH 0.3.x 登录地址：`connection.authenticatedUrl` 移除后，改为监听 `webserver/entry-url` 获取带 token 的入口；DSH 重启/换端口后 `discovery.json` 自动刷新。

### Notes
- npm 插件包 `dsh-hud-capsule@0.9.4` 内含 `@dsh-hud/token-bridge` 1.1.1；DSH 0.3.x 用户必须同时升级插件。
- 应用界面无变化，`app.asar` 仅更新版本与随包更新公告。

## [Plugin 1.1.1] - 2026-12-15

### Fixed
- 兼容 DSH 0.3.x（Cordis 4）：不再读取被移除的 `ctx.root`（改读 `ctx[Symbol.for('cordis.root')]`，旧版回退 `ctx.root`），修复插件加载时 `cannot get property "root" without inject` 导致 `apply` 中断、`discovery.json` 无法写入的问题。
- 兼容 DSH 0.3.x 的登录 URL：`connection.authenticatedUrl()` 已移除；改为监听 `webserver/entry-url` 事件并从 entries 中取带 token 的地址，事件早于插件加载时主动 `ctx.emit` 索取一次，旧版仍优先走 `authenticatedUrl`。

### Tests
- `tests/e2e/unit/plugin.test.mjs` 新增 Cordis 4 根上下文与 `webserver/entry-url` 场景。

## [App 0.9.3] - 2026-12-09

### Added
- 更新公告（随安装包发布）：命令面板新增「更新公告 · v0.9.3」，打开只读卡片，逐条列出本版本改动，支持一键复制、跳 GitHub Release。
  - 数据来自 `app/src/release-notes.json`，构建时随 `app.asar` 打包，离线可读。
  - 检查更新时，发现新版本的对话框也会带上这份要点（`manifest.notes`）。
- 会话角标（R-8 最小版）：胶囊右侧数字显示运行中会话数；有审批/提问时变为琥珀色并显示待确认数；0 时隐藏。

### Changed
- 角标位置从右下角改为贴胶囊右缘、垂直居中，尺寸 14px。

### Notes
- 只做「角标」：会话列表与切换（原 R-8 的 B/C 档）经评估延后，不随本版发布。
- README 增加 npm / Release / License 徽章与「Known issues (0.9.3)」，Release 正文同步；修正 npm 链接 0.5.11 → 0.9.3。

## [App 0.9.2] - 2026-12-07

### Added
- 选中即问（R-7，两步法）：在任意应用里 `Ctrl+C` 复制，按 `Ctrl+Alt+Q`，面板打开并预填「请解释下面这段内容…」。
  - 支持所有可复制的文本（网页、微信、VS Code、PDF、Office）。
  - 剪贴板兜底：本地 UIA 取词与插件 IPC 取词都失败时，直接读取剪贴板；结束后恢复原剪贴板内容。

### Changed
- 展开面板不再有位移/缩放动画：先隐藏窗口、改尺寸、等渲染层首帧后再显示，避免旧胶囊画面被合成一帧。
- 模式切换帧禁用全部 transition/animation（`body.no-motion`），减少合成层残留。

### Fixed
- 热键触发时 Ctrl/Alt 尚未释放会导致 `SendKeys ^c` 变成 Ctrl+Alt+C：现在先抬起修饰键、等待 120 ms 再复制。
- 插件 IPC 取词漏解构 `readSelectionViaIpc` 导致永远回退到空结果。

### Docs
- README：新增「选中即问（两步）」用法与「已知限制」（一步直读受 UIA/权限限制；拖边改尺寸不持久化）。
- `docs/dsh-hud-guide.pdf`：第 8 页操作速查新增「选中即问（两步）」一行，共 10 页。

### Tests
- 全量 186/186；新增 `selection.test.cjs`，覆盖修饰键释放、剪贴板兜底与超时。

## [App 0.8.1] - 2026-12-05

### Added
- 待确认提醒（R-6）：审批/提问出现时弹一条提醒，正文带工具名与待确认条数。
  - Windows 通知不可用的便携安装会自动降级为右下角应用内卡片（8 秒自动收起）。
  - 面板已开、HUD 已聚焦、或设置了 `DSH_HUD_NO_TOAST=1` 时不弹。
  - 已有待确认时，新增条目最多每 30 秒补一条「共 N 个待确认」。
  - 点击提醒只展开面板（不直接跳会话），由你自己选。

### Fixed
- 自动放行、未真正询问用户的工具调用不再点亮琥珀带或弹提醒（`approval/request` 是策略裁决前的瀑布事件，不再计入待确认）。
- 提醒卡片的导航与加载异常现在会被兜住并记日志，不再静默失败。
- 宏管理：删除改为二次确认（3 秒内再点一次，超时自动取消）；保存后自动选中刚保存的宏，不再清空表单。
- 插件侧清理 `requestSeen`，避免长时间运行后无界增长。

### Tests
- 全量 177/177；新增：原生通知详情/条数、三种抑制条件、30 秒限频、WinRT 不可用时的应用内卡片。

## [App 0.8.0] - 2026-12-05

### Added

- **等待审批琥珀光带**：任何智能体（含其他工作区）因工具审批或提问被阻塞时，鲸鱼轮廓整圈变琥珀色并常亮，直到你点「允许一次 / 拒绝」或回答问题。两路信号合并：`session/event`（同会话即时）+ 每 2 秒扫描本地会话事件日志（覆盖其他 agent / 工作区），按审批 id 去重。
- **运行状态蓝色彗星弧 + 3 秒淡出**：一轮任务结束后光带继续跑 3 秒再淡出，不再瞬间熄灭；审批（琥珀）与完成（红）优先级始终高于运行（蓝）。
- **状态心跳 15 秒**：插件每 15 秒重播当前 `agent/status`，HUD 重启后最多 15 秒恢复光带（`DSH_HUD_STATUS_HEARTBEAT_MS` 可调）。
- **余额实时查询**：点「余额」立即请求 `api.deepseek.com/user/balance`，密钥顺序 `DEEPSEEK_API_KEY` → `config.json` → DSH 凭据库；显示总额与赠送/充值明细（R-5 增强）。
- **中文使用引导 PDF**：`docs/dsh-hud-guide.pdf`（10 页，含初心/真实场景、四种状态、命令面板与宏、余额与更新、审批机制、操作速查、安全隐私、FAQ）。

### Fixed

- **宏管理落盘 EPERM**：宏文件改存 `<userData>\macros.json`（Low 完整性进程可写），旧文件读取一次迁移；宏列表与按钮状态同步修复。
- **余额不显示**：`_emitState()` 之前把字符串塞进 `balance` 对象位；改为 `{ text }`。
- **审批事件收不到**：`approval/asked` 实际走会话事件流，改为在 `session/event` 中识别，并补 `approval/request`、`user-questions/request` 两个 waterfall 源。
- **P-22 连接 401 死循环**：token 未就绪时拒绝写 `discovery.json`，改为 2/4/8/15/30 秒退避重试（`DSH_HUD_ALLOW_ANON_DISCOVERY=1` 仅排障）。
- **快照扫描作用域错误**：`approval snapshot failed: snapshotState is not defined` 每 2 秒刷屏，已把轮询块移回 `installApprovalWatch`，并补一条真正启动轮询的用例。

### Tests

- 全量 **173/173** 通过（含审批快照、waterfall、状态形状兼容、余额、宏管理、连接重试）。

## [App 0.7.0] - 2026-12-03

### Added

- **宏管理界面（R-9）**：命令面板新增「管理宏…」，面板内可新增/编辑/删除自定义宏，
  保存即生效（写入 `<userData>\macros.json`，通常是 `…\udd\macros.json`；旧的
  `%LOCALAPPDATA%\dsh-hud\macros.json` 仍会被读取一次用于迁移），内置 6 条只读、id 自动生成。
  按钮收敛为「新建」（空表单＝清空聚焦、有内容＝保存）+「删除」（仅选中自定义宏时可用）。
- **面板余额（R-5）**：命令面板卡片下方显示 `¥ 12.34` 形式的余额；
  数据源优先 `%LOCALAPPDATA%\dsh-hud\balance.json`（`{currency,total,fetchedAt}`），
  其次环境变量 `DEEPSEEK_BALANCE`（支持 `12.34` / `¥12.34` / `USD 4.5`），60 秒缓存、读不到就不显示。

### Fixed

- **P-18 首次展开残影**：展开时总是先 `hide()` 窗口，等渲染层 `hud:painted` 再 `showInactive()`，
  不再出现「胶囊先被放大到面板尺寸」的一帧。
- **dispose 竞态**：`writeDiscovery()` 增加 `disposed` 守卫，插件卸载后 in-flight 写盘不会再复活 `discovery.json`。
- **余额解析**：`readBalance({ env: { DEEPSEEK_BALANCE } })` 之前把对象当字符串，现按对象/字符串都支持；
  `createBalanceCache` 初值 `null` 会被当作有效空缓存，改为 `undefined`。

### Tests

- 新增 `tests/e2e/unit/balance.test.cjs`、`macro-manager.test.cjs`；
  `plugin.test.mjs` 的 dispose 用例改为 `waitFor` 等待文件删除。全量 **143/143**。

## [App 0.6.0] - 2026-11-30

> 合并版：本轮三件功能一起发。应用侧（Electron）与插件侧同时到 **0.6.0**。

### Added

- **快捷指令面板**：命令面板里新增 6 条内置「宏」（审查改动 / 解释报错 / 总结这段对话 /
  写提交信息 / 补测试 / 写周报），选中即把文本直接插入面板里的 DSH 输入框（无需再 Ctrl+V）。
  可用 `%LOCALAPPDATA%\dsh-hud\macros.json` 追加自己的宏（`[{id,label,text}]`），
  内置 id 不会被覆盖；文件损坏或不存在时静默回退到内置列表。
- **会话状态环**：任一 DSH 会话在跑时，胶囊沿鲸鱼轮廓出现蓝色光带（与悬停同款、仅换色），
  全部空闲后自动消失。插件侧订阅 `agent/status`（`running`/`idle`），250 ms 合并后推送计数；
  与红色完成提醒可同时存在（红改走外发光，蓝带保留）。
- **红点跟随 DSH 前台**：把前台窗口探测从 HUD 移到插件侧（HUD 进程受 Windows Job 的 UI 限制，
  `GetForegroundWindow()` 恒为 NULL）。DSH 拿到前台且存在未读红点时，自动清除并记
  `notify cleared by dsh-focus`；任务完成瞬间 DSH 已在前台则直接不亮灯。

### Changed

- **宏改为「点击即插入」**：选中宏不再只复制到剪贴板，而是直接 `webContents.paste()` 进内嵌 DSH 的输入框
  （面板已在展开态时不抢焦点），日志 `palette: macro pasted (<id>)`。
- **通知在面板已展开时跳过**：如果完成提醒到达时用户正开着面板，不再亮红描边/红点，并且打开面板即视为已读
  （`notify cleared by panel-open`），避免「看着对话却还在闪」。
- **模式切换才播动画**（2026-12-01 修复）：`hud:state` 在每轮开始/结束都会推，旧实现每次都重播展开动画，
  看起来像「面板被收起又弹开」。现在只有胶囊↔面板真正切换时才播。
- **首次展开先隐藏再显示**（2026-12-01 修复）：窗口尺寸落后于渲染层时会在新几何里先画一帧胶囊，
  表现为左上角闪一下图标。展开前先 `hide()`，等 `hud:painted`（含 160 ms 兜底）再 `showInactive()`。

### Fixed

- **窗口边缘白闪**：透明无边框窗口在内容重绘瞬间最外 1–2 px 会漏出桌面。`.panel-card` 增加
  `box-shadow: inset 0 0 0 1.5px #0d1120`，把边缘画在卡片内部盖住。
- **拖动胶囊后的补发点击**：拖动松手后系统会补发一次 mousedown/mouseup，被误判成「点击展开」。
  现在「光标未离开落点」就忽略点击；收起后 2 s 内同位置也忽略。
- **白描边丢失**：`--line` 随 DSH 主题变深，浅色页面下黑鲸鱼没有描边。改为与主题无关的固定三层
  `drop-shadow`（0.6 px 暗边 + 1.2 px 白边 + 1 px 投影）。
- **命令面板重复项 / 焦点抢占**：`_copyMacro` 不再对已展开的面板调用 `focus()`。

### Tests

- 新增 `macros.test.cjs`（5）、`plugin-status.test.mjs`（4）、`notify.test.cjs`（7）、
  `plugin-notify.test.mjs`（9）、`plugin-foreground.test.mjs`（2）；`hud-window.test.cjs` 追加 9 条；
  全量 **137/137**。

## [0.6.0] - 2026-11-30

### Added

- 插件订阅 `agent/status`，按 agent id 维护运行集合，250 ms 去抖后写
  `control.json {action:"status", data:{active, at}}`；`DSH_HUD_NO_STATUS=1` 可关闭。
- 插件新增 `installForegroundWatch()`：长驻 PowerShell 每 500 ms 采前台进程名，连续 2 次命中
  `DeepSeek Harness` 才推送 `control.json {action:"foreground", data:{app:"dsh"}}`（5 s 内不重复）；
  `DSH_HUD_NO_FOCUS_WATCH=1` 可关闭，看门狗在 4 s 无样本时重启子进程。

## [App 0.5.13] - 2026-11-30

### Added

- **P-16 通知中心**：DSH 完成一轮任务后，胶囊沿鲸鱼轮廓红色描边呼吸（15 s），
  随后变成右上角 8 px 红点；点击胶囊即清除红点并展开面板（清除与展开互不阻塞）。
  只处理正常完成（`completed`），错误/中断/超时只写日志、不亮灯；不发系统通知。
- 状态用绝对时间戳 `glowUntil` 落盘（`%LOCALAPPDATA%\dsh-hud\notify-state.json`），
  重启后未读直接进红点，不补发光。

### Fixed

- 红色发光的范围收到「只沿轮廓」：线宽 0.9–1.05 px、贴边光晕 1 px，不再整只鲸鱼泛红。

### Tests

- `notify.test.cjs`（7 条）、`hud-window.test.cjs` +1、插件 `plugin-notify.test.mjs`（9 条）；全量 **115/115**。

## [0.5.13] - 2026-11-30

### Added

- **P-16 事件源**：插件订阅 `session/event`，只认 `turn/end` + `reason.kind === 'completed'`、
  跳过 `subagent` 会话；同一会话 60 s 去重、全局 5 s 合并窗口累加 `count`，
  通过 `control.json {action:"notify"}` 通知 HUD。

### Tests

- `plugin-notify.test.mjs` 9 条（完成/错误区分、子代理忽略、去重、合并、env 关闭、dispose、异常不外抛）。

## [App 0.5.12] - 2026-11-28

### Fixed

- **P-15-2 让路**：插件的 `reload` 提示不再打断正在进行的导航。视图处于
  `401 → 错误页 → token 重试` 序列时，旧实现会 `stop()` 掉在途导航
  （日志 `web load: cancelled the in-flight navigation`），面板空 8–15 秒；
  现在改为等导航结束（最多约 3 秒）再刷新，空闲时立即刷新。
  `control.json {action:"reload"}` 走新的 `reloadWebDeferred()`。

### Tests

- `hud-window.test.cjs`: nudge reload 在导航进行中不发起第二次 load、不调用 `stop()`，
  导航结束后恰好刷新一次。
- 全量 98/98。

## [0.5.12] - 2026-11-28

### Fixed

- **P-15-1 apply 幂等**：同一 DSH 进程内重复挂载插件时，第二次 `apply()`
  直接跳过（日志 `apply skipped (duplicate)`），不再重复写自启、拉 HUD、
  建快捷方式；dispose 时从集合移除，正常 reload 不受影响。
- **P-15-2 discovery.port 类型**：`discovery.json` 的 `port` 由字符串改为数字
  （契约文档见 `docs/discovery-contract.md`）。

### Added

- `docs/discovery-contract.md`：discovery / control / ipc 三类文件的字段与兼容规则。

### Tests

- `plugin.test.mjs`: `apply skipped (duplicate)` 用例、`port` 类型断言。
- `plugin-ipc.test.mjs`: 双目录互踢回归（8 条）。

## [0.5.11] - 2026-11-24

### Fixed

- **HUD 比 DSH 活得久时不会自己重连**：DSH 重启后插件重新 apply，若胶囊进程仍在（`capsule already running`），
  它手里还是上一次的 origin/token，只能等自己 5 s 轮询。现在这一支会立刻 `sendControl('reload')`，
  并在 2.5 s 后再补一次，面板基本无感恢复。
- **我们拉起 HUD 之后补一次 reload**：`startHudDirect()` / 计划任务兜底确认进程起来后，4 s 再发一次 reload，
  避免视图在 token/端口还没稳定时先加载成 401/空白。
- **discovery 的 url 变化也会触发重载**（同端口换 token 的场景），有 600 ms 延迟合并抖动。

### Tests

- 全量 **96/96**（新增逻辑只走打包态 auto-start 分支，单测环境用 `DSH_HUD_AUTOSTART_WITH_DSH=0` 避开）。

## [App 0.5.9] - 2026-11-24

> 应用侧版本（Electron）。插件版本仍是 **0.5.10**，本次没有插件改动。

### Fixed

- **HUD 面板空白/假死可诊断了**：`app/src/web-embed.js` 的加载链路原先全走 `console.*`，打包版看不到任何视图日志。
  现在 `web load` / `web loaded` / `web load failed` / `web http status` 全部写进 `udd/hud.log`，视图事件通过
  `this.web.log = (msg) => this._log(msg)` 接进同一份日志。
- **渲染进程崩溃后不再永久空白**：新增 `render-process-gone`（400 ms 后自动 `reload`）与 `unresponsive` / `responsive` 监听。
- **并发导航冲突**：`load()` 在已有导航在途时先 `webContents.stop()` 再发起新导航（取消-重载），
  避免 `startDsh` / 5 s 恢复循环 / `hud:web-retry` 同时 `loadURL` 把视图留在空白页。
- **自启请求走错 IPC 目录**：`app/src/autostart.js` 的 `requestHostApply()` 仍写 `REPO_ROOT/artifacts/ipc` 且 `at` 用 ISO 字符串，
  现已改用 `loadConfig().ipcDir`（`%LOCALAPPDATA%\dsh-hud\ipc`）与数字时间戳，与 0.5.8 起的桥接规范一致。

### Tests

- 全量 **96/96** 通过（含 `web-embed` 视图日志、取消-重载语义回归）。

## [0.5.10] - 2026-11-23

### Fixed

- **命令面板「打开 DSH 桌面窗口」不再静默失败**：HUD 与插件原先各写各的 IPC 目录（`<app>/artifacts/ipc` vs 仓库 `artifacts/ipc`），
  桥接永远超时后回退到直接 `spawn`，DSH 已在运行时只会起一个无窗口的第二实例。现在两端统一使用 `%LOCALAPPDATA%\dsh-hud\ipc`，
  插件启动时用 `icacls /setintegritylevel Low` 放开低完整性写入；HUD 侧超时 6 s → 12 s，并在「DSH 已在运行但无法置前」时给出可见通知而不是静默退出。
- **IPC 轮询死循环**：多个目录里的 `request.json` 共用一个 `lastRequestId` 去重，两个不同 id 会每 500 ms 互相覆盖，
  导致「过期日志 + 重放 autostart」无限循环（表现为反复弹窗、反复重写开机启动项）。改为按 id 集合去重，处理或丢弃后删除 `request.json`，
  并兼容字符串形式的 `at`。
- **通知不显示**：`app.setAppUserModelId("com.suianest.dsh-hud")`，否则 Windows 上 `Notification.isSupported()` 为 false。
- **兼容旧版应用**：0.5.7 及更早的 HUD 会把请求写到 `<root>/app/artifacts/ipc`，插件现在同时轮询该路径，
  所以「先升级插件、后升级应用」的中间状态也能聚焦窗口，不会退回静默 spawn。

### Tests

- 新增 `tests/e2e/unit/plugin-ipc.test.mjs`（8 条）：覆盖 id 去重、数字/ISO 时间戳过期、TTL 边界，
  以及「两个目录不同 id 不再互踢」的循环回归；全量 **96/96**。
- `artifacts/harness-ipc.mjs` 真机 harness 两个场景（stale / legacy）均通过。

## [0.5.9] - 2026-11-22

### Changed

- **npm 页面中英双语**：`README.md` 改为英文在前、中文在后（npm 首页默认展示英文）；
  `package.json` 的 `description` 换成英文。代码无改动，应用侧仍为 0.5.7。

## [0.5.8] - 2026-11-21

### Fixed

- **npm 重发**：0.5.7 发布后 tarball 返回 404（registry 元数据已有该版本但文件缺失），无法安装。
  本次仅提升插件包版本号后重发，代码与 0.5.7 完全一致；应用侧仍为 0.5.7。

## [0.5.7] - 2026-11-20

### Changed

- **安装包瘦身**：Electron 自带 55 个语言包（约 49 MB），只保留 `en-US` / `zh-CN` / `zh-TW`
  三个（Chromium 找不到对应语言包会自动回落 en-US）。
- 压缩改由 `make-portable.js` 内置的 Node 写入器完成（deflate level 9、UTF-8 文件名、自动跳过 junction、无 zip64）：
  `Compress-Archive` 在源目录上持续 `PermissionDenied`（asar 被占用），`robocopy /XJ` 的 .NET 方案在 PowerShell 5.1
  又缺 4 参重载，因此改为自写压缩，产物可复现且不会把 `app/resources/artifacts` 这个开发用 junction 展开成上 GB 的无用文件。

### Removed

- 命令面板里的临时条目「测试」（0.5.5 起用于验证「仓库改动 → 构建 → 面板」链路），连通性自检由
  「检查更新」与插件更新提示覆盖。

### Notes

- 本版是「中版」起点：功能面收敛，后续按用户体验反馈再出终版（见 `docs/roadmap.md`）。

## [0.5.6] - 2026-11-20

### Added

- **插件版本提示（P-14 方案 A）**：插件每 6 小时查一次 npm 上 `dsh-hud-capsule` 的最新版本
  （10 s 超时，失败只记一条日志、不打扰用户），发现比本地新就通过 `control.json` 通知 HUD。
- HUD 侧：`⌘` 按钮右上角出现橙色小圆点，命令面板多一项
  「插件有新版本 vX.Y.Z（复制升级命令）」；点它把 `pnpm add dsh-hud-capsule@X.Y.Z` 复制到剪贴板并关闭面板。
  **不自动替换任何文件**——升级动作始终由用户执行。

### Fixed

- HUD 对插件上报的版本做二次校验：`latest` 不高于当前版本（含降级）时直接忽略，并清掉之前显示的徽标/条目。

### Tests

- 新增 3 条 hud-window 单测：有更新时的状态/面板条目/剪贴板、空值不出现、同版本与降级被忽略；全套 **87/87**。

## [0.5.5] - 2026-11-18

### Changed

- 默认启动方式改为「插件直接 spawn 应用」，不再默认注册计划任务 `dsh-hud-launch`（P-13 根因：悟空等安全软件会把「计划任务自动拉起未签名 exe」判为可疑）。2026-11-18 复测确认：只要子进程带上 `--no-sandbox` 与可写 `--user-data-dir`，从 DSH 宿主直接 spawn 就能正常起来（此前 `0x80000003` 是子进程回落到共享 `%APPDATA%\Electron` 配置导致的）。
- 计划任务降级为兜底：直接拉不起来时才回退；也可以用 `DSH_HUD_USE_TASK=1` 强制走计划任务，或在旧机器上排查时临时启用。

### Fixed

- 「检查更新」不再无限挂起：清单请求加 15 s 超时、asar 下载加 120 s 超时，超时会落到下一个清单源，全部失败则弹「检查更新失败」并带原因。2026-11-18 线上验收时观察到 github.com 直连在本机会卡住 3 分钟以上（同 URL 用 node 的 fetch 只要 0.7 s），旧代码没有任何超时，界面会一直停在“检查中”。
- 新增单测守住这条：manifest 与 asar 两次 fetch 都必须带 `AbortSignal`。

### Docs

- README 的「安全软件拦截」章节说明新的默认启动方式，以及 `DSH_HUD_USE_TASK=1` 的用途。
- 新增 `docs/roadmap.md`，记录未完成计划；本次把「代码签名」列为 R-1（P-13 长期方案，目标 0.6.x）。

### Planned（未完成，见 `docs/roadmap.md`）

- **R-1 代码签名**：本版只去掉了「计划任务自动拉起」这条会被判可疑的特征，**exe 仍未签名**，第一次运行仍可能被 SmartScreen / 悟空 / 360 / 火绒提示。解决方案（Azure Trusted Signing / OV / EV 证书）与构建链改造见 `docs/roadmap.md`。
- **R-2 GitHub 路线换机验收**：npm 路线已通过；GitHub 路线需在目标机器先装 git。
- **R-3 安装包瘦身**：当前 zip 158.6 MB，Electron 运行时占大头。

## [0.5.4] - 2026-11-18

### Fixed

- 拉起失败不再静默：spawn 报错、HUD 5 秒内退出、计划任务跑完但进程没出现，都会在 `hud.log` 写一条「可能被安全软件（悟空/360/火绒/Defender）拦截」的处理提示（P-13）。
- 错误页补一行操作指引：连不上 DSH 时提示「还要在 DSH 里装插件 `dsh-hud-capsule`」，避免只装应用包的人以为装坏了。
- 安装器结束时打印「下一步：在 DSH 里装插件」，不再让用户停在“装了一半”的状态。

### Docs

- README 安装路线改为按推荐顺序排列：**C npm 包名（首选）→ A 安装器（兜底）→ B1 GitHub（需 git）→ B2 本地目录（无需 git）**。
- 新增「安全软件拦截（悟空 / 360 / 火绒 / Defender）」章节：现象、原因（未签名 + 自动拉起）、三种处理办法。

## [0.5.3] - 2026-11-17

### Fixed

- `exports` 增加 `"./package.json"`，第三方工具可以 `require('dsh-hud-capsule/package.json')` 读版本（0.5.2 之前会抛 `ERR_PACKAGE_PATH_NOT_EXPORTED`）。
- 移除误加进 `package.json` 的 `dependencies: {"dsh-hud-capsule": "^0.5.0"}` 自依赖（本地安装自检时被 pnpm 自动写入，幸好未进入已发布的 0.5.2 包）。

## [0.5.2] - 2026-11-17
### Fixed
- **国内网络下下载链路不可用**（三条路线复现性实测 2026-11-17）：GitHub 直连 151 MB 包实测 14.8 KB/s 且中途 `Connection was reset`；`ghfast.top` 不可达；`raw.githubusercontent.com` 与 `cdn.jsdelivr.net` 在 TCP 层就失败。
  - 安装器：镜像从 `ghfast.top` 单一源改为 **ghproxy.net → gh-proxy.com → ghfast.top → 直连** 依次尝试，并优先用 `curl.exe -C -` 断点续传（Windows 10 1809+ 自带 curl），超时 600 s → 1800 s。
  - 插件自动安装：`downloadTo()` 同样按 4 个源轮换，单源超时 180 s → 600 s；失败时清理半包再换源。
  - 应用内更新：清单源顺序改为 **raw → Release 附件 → jsDelivr → REST API**，并给 Release 补传 `manifest.json` 附件，让 `releases/latest/download/manifest.json` 这条兜底真正可用（此前 404）。
- `make-portable.js` 发现 `udd/` 被运行中的 HUD 重建时直接报错，避免把 Chromium 缓存（约 13 MB、含本机数据）打进 zip。

## [0.5.1] - 2026-11-16
### Fixed
- **胶囊展开/收起时闪一帧错位内容**：窗口先 resize、renderer 后重绘，旧布局在新尺寸里露了一帧（用户 2026-11-16 报「图标先在左上角位移一帧」）。改为切换前 `setOpacity(0)`，renderer 画完新一帧回 `hud:painted` 再显示，160 ms 定时兜底；顺带补了 2 个单测。

## [Unreleased]

### Added
- R-7 选中即问（MVP）：`Ctrl+Alt+Q` 抓取前台应用选中文字 → 打开面板并在输入框预填「请解释下面这段内容："""…"""」；面板已在前台时直接取剪贴板，不模拟按键。 - 0.5.0
### Fixed
- **应用内更新此前在真机上从未成功**：`app/updater.cjs` 在 `ELECTRON_RUN_AS_NODE=1` 下被 Electron 的 fs shim 拦截，替换 `app.asar` 报 `ENOENT ... not found in app.asar`；改为文件顶部 `process.noAsar = true`。
- **更新后窗口不回来**：helper 把 `ELECTRON_RUN_AS_NODE=1` 继承给重启进程，新实例以纯 Node 启动、无窗口即退出；relaunch 前复制的 env 中删除该变量。
- `downloadUpdate()` 返回值缺 `version`（清单字段是 `latest`），已兼容两者。
- `make-portable.js` 的 `CANONICAL_FILES` 补 `updater.cjs`，helper 被误删时打包直接报错。

### Added

- **npm 包名一键安装**：`dsh-hud-capsule@0.5.0` 已发布到 npm
  （<https://www.npmjs.com/package/dsh-hud-capsule>）。DSH「添加插件」填包名即可，
  应用包仍由插件首次运行自动下载。新增 `tools/publish-npm.mjs` 作为发布脚本。
- `package.json` 补齐 npm 元数据（description / repository / homepage / bugs / keywords / `dsh.bundle.patch`）。

### Notes

- npm 2026 起默认 **staged publishing**：`publish` 只会进暂存区，维护者需在 npmjs.com 的
  Staged Packages 页（或 `npm stage approve --otp`）用 2FA 批准后版本才上线；
  首次发布还会生成 `0.0.0-stage` 占位版本（已 deprecate）。

## [0.4.2] - 2026-11-16

审计驱动的一轮修复（t40 插件侧 / t41 app 侧 / t42 回归），全部为问题修复，无新功能。

### Fixed

- **首次安装后不刷新 HUD 定位**（t40 P-01，blocker）：插件只在启动时解析一次 `hud`，
  自动安装成功后本次会话里的「随 DSH 启动 / 计划任务 / 快捷方式 / `/dsh-hud on`」全部失效，
  必须重启 DSH。现在安装成功后 `refreshHud()` 重新解析并记录日志。
- **启动链单点失败会跳过后续步骤**（t40 P-03）：整条启动流程原来裹在一个 try 里，
  写 discovery 失败会连带跳过自动安装、自启、任务、快捷方式、拉起。现在六段各自 try/catch。
- **老用户拿不到计划任务**（t40 P-05）：`ensureLaunchTask()` 原来嵌在「首次运行」分支里，
  已有 autostart cookie 的安装永远不会重新注册任务。现在无条件执行（带 exe 有效性守卫）。
- **打包版「打开 DSH 桌面窗口」必超时**（t40 P-02）：HUD 侧 `ipcDir` 打包后落在
  `resources/artifacts/ipc`（构建机靠 junction 掩盖），插件只在 `<root>/artifacts/ipc` 找。
  现在 HUD 侧按 `<root>/artifacts/ipc` 推导，插件侧再补两个候选目录。
- **自动安装无超时/无镜像/无大小校验**（t40 P-04）：加 30s 清单超时、180s 下载超时、
  失败自动走 `ghfast.top` 镜像重下一次、校验 `asset.size`；digest 缺失时只告警。
- **安装器覆盖运行中的 HUD**（t41 M1）：解压前检测 `DSH HUD` 进程，提示并结束；拒绝则退出。
- **打包清单漏 `src/config.js`**（t41 M2）：补进 `CANONICAL_FILES`。
- **更新器不校验 manifest.size**（t41 low）：按清单大小校验，截断响应直接报 `size mismatch`。
- **`check-hud.cmd` 清单缺文件**（t41 low）：补 `src/updater.js`、`src/shortcut.js`、`src/extensions.js`。
- **登录项可能指向临时目录的 exe**：`applyAutostart` 增加临时路径守卫，测试 fixture 需显式
  `DSH_HUD_ALLOW_TEMP_AUTOSTART=1` 才放行；单测在文件顶部统一关闭计划任务/快捷方式/自动安装。

## [0.4.1] - 2026-11-15

修复版：收起动画的残影，以及更新清单的多源回退。

### Fixed

- **收起时残留面板左上角**：面板→胶囊的动画结束后，渲染层立刻移除了 `anim-collapse`
  （`forwards` 的 opacity:0），而主进程此时才把窗口缩到 64×64，于是新窗口里短暂露出
  面板的左上角（标题 + ⌘ 按钮）再出现胶囊。现在收起动画的结束帧保持到 `hud:state`
  切到胶囊态才清除，过渡期窗口内容为透明，不再闪旧画面。

- **检查更新在部分网络下打不开**：`manifest.json` 改为按顺序尝试 raw / jsDelivr / Release 资产 / GitHub REST API 四条源，前一条失败自动换下一条，全失败时错误信息列出每条原因。

## [0.4.0] - 2026-11-13

包布局调整 + 首次运行体验 + 应用内更新 + UI 打磨。**从 0.3.0 起请从 Release 页下载新包。**

### Added

- **应用内更新（P-09）**：右键菜单 / 命令面板里的「检查更新」。读取仓库根 `manifest.json`，
  只下载 `app.asar`（约 0.5 MB），sha256 校验后写入 `userData/update/app.asar.new` 与
  `update-pending.json`，由 `app/resources/updater.cjs` 等文件锁释放后替换（保留 `app.asar.bak`）
  并重启。运行时永不替换 `DSH HUD.exe`。
- **首次运行自动装开机启动（P-07）**：插件首次定位到打包版 HUD 且没有 `autostart.json` 时，
  自动写 `Startup\dsh-hud.cmd` 并记 `{enabled:true, by:"plugin-first-run"}`；菜单关掉后不会再装回。
  `DSH_HUD_NO_AUTOSTART=1` 可关。
- **开始菜单快捷方式（P-08）**：插件首次运行同时创建 `%APPDATA%\...\Programs\DSH HUD.lnk`
  （HUD 进程是低完整性，写不了该目录，所以由 Medium 权限的插件代建）。
- **外部扩展目录（P-03）**：`<exe>/extensions/*.js` 与 `%LOCALAPPDATA%\DSH HUD\extensions\*.js`
  在启动时加载，支持函数导出与 `activate(api)`，`protocolVersion` 不匹配跳过，
  `DSH_HUD_NO_EXTENSIONS=1` 关闭。详见 `docs/extending.md`。
- **`discovery.json` 增加 `protocolVersion`（P-02）**：HUD 读到不匹配的值只记一条警告、不阻塞加载（插件版本 1.1.0）。
- **面板右键菜单**：面板任意位置右键 = 胶囊菜单（打开桌面窗口 / Token 补充 / 检查更新 / 退出 / 开机自启）。
- **跟随 DSH 启动**：DSH 一启动就通过计划任务把胶囊拉起来（静默、无确认）；右键菜单关掉「开机自启」或不想要时设 `DSH_HUD_AUTOSTART_WITH_DSH=0`。
- **在 DSH 里开关胶囊**：`/dsh-hud on` 启动（计划任务 `dsh-hud-launch`，无需人工确认）、`off` 退出、`status` 查看。

### Changed

- **便携包布局（P-06）**：Electron 运行时（exe/resources/dll/locales）挪进 `dist/win-unpacked/app/`，
  根目录只剩 `DSH HUD.lnk`、`启动 DSH HUD.cmd`、`README.txt`、`udd/`。插件探测路径同步支持新旧两种布局。
- **UI 打磨**：标题栏 48px + 发丝分隔线；面板按钮 28×28、按下缩放、键盘焦点环；内容区留白 12px；
  命令面板加半透明背板、选中项主题蓝 + 左侧强调条、底部快捷键提示、输入框 15px、圆角 16px。
- 命令面板遮罩移进卡片内部，跟随窗口 22px 圆角裁切，不再露出直角暗块。

### Fixed

- **命令面板关不掉**：背板会吞掉标题栏按钮点击，且主进程关闭面板时没有通知渲染层。
  现在背板 `pointer-events: none`，`_closePalette()` 会发 `hud:palette-close` 同步隐藏 DOM。
- **命令面板误关**：移除「点空白处关闭」，现在只有 ⌘/Ctrl+K、Esc、执行命令三种关闭方式。
- **内嵌页左上角侧栏按钮被裁（P-10）**：`compact-css.js` 新增 C10，把 `[data-sidebar-toggle]`
  下移 14px 回到自己的行内。
- **拖边缩放时长按持续变大**：缩放改用渲染层 pointer delta，交叉轴锁 session 快照，
  不再从 `getBounds()` 回读被 Windows 隐藏边框污染的尺寸。
- **首启闪深色（L1）**：`_loadTheme()` 在 `theme.json` 缺失时回退 `nativeTheme.shouldUseDarkColors`。

## [0.3.0] - 2026-11-09

### Added

- 胶囊改为圆形鲸鱼图标（`app/renderer/whale.svg`，64×64 窗口；悬停才显示关闭按钮）。
- 右键菜单：打开 DSH 桌面窗口 / 打开 DSH 浮窗 / Token 补充 / 退出 DSH 浮窗 / 开机自启（复选）。
- 命令入口雏形：`/dsh-hud <action>` 控制动作表，加上 `registerMenuItem` / `registerControlAction` /
  `registerCss` 三个扩展点（`app/src/extensions.js`，用法见 `docs/extending.md`）。
- 可移植化安装：`scripts/setup.mjs` 检查 Node ≥ 20、准备 Electron 44.7.0、写 `config.local.json`；
  `docs/environment.md` 给出支持矩阵与「无法自动适配」清单。
- 内嵌页打开右侧栏时，面板向右加宽到 900 DIP（`PANEL_WIDE`），不再把右侧栏压成抽屉。

### Fixed

- 窗口内容尺寸抖动：改用 `useContentSize: true` + `thickFrame: false`，消除 ±1–2 px 漂移。
- 内嵌页外链：`setWindowOpenHandler` / `will-navigate` 一律交给系统浏览器，面板不再被导航走。
- 控制桥：`seq` 改为 `Math.max(seq + 1, Date.now())`，DSH 重启后不再丢控制指令；
  子进程 stdin 与 `control.json` 的字段名统一为 `action`。
- 401 重试改为「一次 + 发现文件存在」，不再用 60 秒文件年龄当 token 有效性判据。
- 收起动画期间的第二次热键不再被丢弃：先立即结束收起（回到胶囊），下一次按键即可展开。

### Changed

- 透明窗口去掉原生阴影与外壳内边距（`SHELL_INSET = 0`），圆角改由 CSS 绘制。
- 内嵌页按 `Escape` 默认不再收起面板（改为 `DSH_HUD_WEB_ESC=1` 显式开启），避免抢走页面内对话框的 Esc。

## [0.2.0] - 2026-11-06

### Added

- 首个可运行版本：常驻悬浮胶囊（点击展开）+ 520×720 无边框透明面板。
- 面板内嵌 DSH Web UI（`WebContentsView`，`persist:dsh-web` 分区），按 520 宽度注入紧凑 CSS。
- 全局热键 `Ctrl+Alt+Space` 切换胶囊/面板；位置记忆、边缘吸附、多显示器钳位。
- 发现文件（`%LOCALAPPDATA%\dsh-hud\discovery.json`）+ token→cookie 鉴权；
  自绘错误页，带「重试 / 启动 DSH」两个按钮与自动重连。
- 开机自启（`app.setLoginItemSettings`）与右键退出；首次运行不主动触碰登录项。
