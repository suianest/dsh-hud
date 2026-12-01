# DSH HUD 0.6.0

三件功能一起发：通知中心、快捷指令面板、会话状态环。应用侧与插件侧同时到 **0.6.0**。

## 新增

### 1. 通知中心（P-16）

DSH 完成一轮任务后：

- 胶囊沿鲸鱼轮廓亮起一圈细红线并呼吸 **15 秒**（0.9–1.05 px，不再大范围发光）；
- 15 秒后收成右上角 **8 px 红点**，一直留到你注意它；
- **点击胶囊**：红点立即清除，同时展开面板。

只处理正常完成；错误/中断只写日志、不亮灯；不发系统通知；子代理会话不计；
同一会话 60 秒内只提醒一次，多轮完成在 5 秒内合并计数。状态落盘在
`%LOCALAPPDATA%\dsh-hud\notify-state.json`，重启后未读直接显示红点、不重播发光。

### 2. 快捷指令面板

命令面板（`Ctrl+K` 或右上角 ⌘）里新增 6 条内置宏：

| 宏 | 用途 |
|---|---|
| 审查改动 | 让 DSH 审查当前分支未提交的改动 |
| 解释报错 | 贴上报错，先解释再给根因与验证命令 |
| 总结这段对话 | 压缩上下文，方便换会话继续 |
| 写提交信息 | 按 Conventional Commits 生成 commit message |
| 补测试 | 为改动补最小回归测试 |
| 写周报 | 按项目分组整理周报 |

选中即复制到剪贴板并打开面板，直接粘贴进输入框即可。

自定义：在 `%LOCALAPPDATA%\dsh-hud\macros.json` 里加

```json
[{ "id": "my-macro", "label": "我的宏", "text": "要粘贴的内容" }]
```

内置 id 不会被覆盖；文件坏了或不存在就静默回退到内置列表。

### 3. 会话状态环

任一 DSH 会话在跑时，胶囊外圈出现一圈 0.9 px 细蓝环并缓慢呼吸；全部空闲后自动消失。
与红色完成提醒互斥（红色 glow 期间不显示蓝环）。插件订阅 `agent/status`，
250 ms 合并后把运行计数推给 HUD；`DSH_HUD_NO_STATUS=1` 可关闭。

## 升级

已经装过 0.5.x：右键胶囊 →「检查更新」，或命令面板 →「检查更新」，会自动下载新 asar 并重启。
插件侧请 `pnpm add dsh-hud-capsule@0.6.0` 后重启 DSH（npm 包名不变）。

## 测试

- 全量单测 **126/126**（新增宏 5 条、状态环 4 条、面板/状态 2 条）
- 真机验证：真实会话完成 → 红描边呼吸 → 15 s 后红点 → 点击清除并展开；
  宏选中后剪贴板内容正确；`status` 注入后面板态收到 `status.active`

---

# DSH HUD 0.6.0 (English)

Three features in one release: notification centre, quick macros, and a running-turn ring.
App and plugin both move to **0.6.0**.

## New

### 1. Notification centre

When a DSH turn finishes, a thin red line traces the whale for **15 seconds**, then collapses
into an **8 px red dot** in the top-right corner. Clicking the capsule clears the dot and opens
the panel. Only normally completed turns light up — errors and aborts are logged, never shown.
No system notifications, sub-agent sessions are ignored, one alert per session per 60 s with a
5 s merge window. Unread state is persisted, so a restart shows the dot without replaying the glow.

### 2. Quick macros

The palette (`Ctrl+K` or the ⌘ button) now ships six built-in macros — review the diff, explain
an error, summarise this thread, write a commit message, add tests, write a weekly report.
Selecting one copies its text and opens the panel so you can paste it straight into the composer.

Add your own in `%LOCALAPPDATA%\dsh-hud\macros.json`:

```json
[{ "id": "my-macro", "label": "My macro", "text": "text to paste" }]
```

Built-in ids cannot be shadowed; a broken or missing file silently falls back to the built-ins.

### 3. Running-turn ring

While any DSH session is running, a 0.9 px blue ring slowly breathes around the capsule and
disappears when everything is idle. It yields to the red completion glow. The plugin listens to
`agent/status`, debounces 250 ms and pushes the running count; `DSH_HUD_NO_STATUS=1` disables it.

## Upgrading

Already on 0.5.x: right-click the capsule → *Check for updates* (or the palette entry). The app
downloads the new asar and restarts. For the plugin run `pnpm add dsh-hud-capsule@0.6.0` and
restart DSH.

## Tests

- 126/126 unit tests (5 macro cases, 4 status cases, 2 palette/state cases).
- Verified on a real machine: completion → red outline → dot after 15 s → click clears and expands;
  macro selection lands on the clipboard; an injected status reaches the panel state.
## 发布前补充修复（2026-12-01）

- 宏「点击即插入」：直接 paste 进面板输入框，不用再 Ctrl+V。
- 通知在面板已展开时跳过；打开面板即视为已读。
- 只有胶囊↔面板真正切换时才播展开动画（此前每一轮开始/结束都会重播，看起来像面板被收起又弹开）。
- 窗口边缘 1.5 px 不透明内描边，盖住透明窗口重绘瞬间的 1–2 px 漏亮。
- 拖动胶囊松手后的系统补发点击不再误判为「展开」。
- 鲸鱼白描边不再跟随 DSH 主题变深，深色壁纸上也可见。

- **红点跟随 DSH 前台**：前台窗口探测移到插件侧（HUD 进程受 Windows Job 的 UI 限制，
  `GetForegroundWindow()` 恒为 NULL）。DSH 在前台且存在未读红点时自动清除；任务完成瞬间
  DSH 已在前台则不亮灯。
- **首次展开先隐藏再显示**：展开前 `hide()`，等渲染层回 `hud:painted`（含 160 ms 兜底）再
  `showInactive()`，消除「左上角先闪一下胶囊图标」。
- **状态环改为轮廓光带**：不再是外圈细圆环，改为与悬停同款的鲸鱼轮廓蓝光带（常驻，只换颜色）。

构建（2026-12-01 22:37）：`app.asar` **551,327 B** sha256
`9660795558f26fa4439edb10f41791b0f29e8aec3c1c7cd0a55d1d7e6cf997d5`；
`DSH-HUD-0.6.0-win-x64.zip` **148,934,157 B** sha256
`4c6d482d1d8d49af7239c1d82b21655fec761a46237a1d17f06692b7e74ac9b1`。

全量单测 **137/137**。

![Status & alerts](https://raw.githubusercontent.com/suianest/dsh-hud/main/screenshots/status-and-alert.png)

- Blue band: an agent is running in DSH. Red dot: a turn finished while you were not looking at DSH; click the capsule to clear.
