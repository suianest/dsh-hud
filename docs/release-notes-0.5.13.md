# DSH HUD 0.5.13

## 中文

### 新增：P-16 通知中心

DSH 完成一轮任务后，桌面胶囊会亮起来提醒你：

1. **红色描边呼吸 15 秒**：只沿鲸鱼轮廓一条细红线（0.9 px）轻轻呼吸，不铺开、不刺眼；
2. **右上角红点**：15 秒后收成 8 px 红点，一直留着直到你看过；
3. **点击胶囊**：红点立即清除，同时展开面板。

规则：

- 只对「正常完成」亮灯；错误、中断、超时只写日志，不打扰你；
- 子代理会话不算（避免后台任务反复点亮）；
- 同一会话 60 秒内只提醒一次，多轮完成在 5 秒内合并成一个计数；
- 不发系统通知、不抢焦点；
- 状态写入 `%LOCALAPPDATA%\dsh-hud\notify-state.json`，重启后未读直接显示红点，不重播发光。

### 修复

- 发光范围收窄：从「整只鲸鱼泛红」改为只沿轮廓的细描边（线宽 0.9–1.05 px，贴边光晕 1 px）。

### 安装 / 升级

- 已有 0.5.x：右键胶囊 →「检查更新」，或命令面板 →「检查更新」，会自动下载并重启；
- 全新安装：见 README 的三条路线（npm 包 → 便携版 → GitHub）。

### 测试

- 全量单测 115/115（应用侧 8 条通知用例 + 插件侧 9 条）。
- 真机验证：注入完成事件 → 发光 → 15 s 后红点 → 点击清除并展开，日志可逐行复现。

---

## English

### New: P-16 notification centre

When a DSH turn finishes, the capsule tells you:

1. **Red outline breathing for 15 s** — a single thin (0.9 px) line tracing the whale, no wide halo;
2. **A red dot in the top-right corner** — after 15 s the glow collapses into an 8 px dot that stays until you look;
3. **Click the capsule** — the dot clears instantly and the panel opens.

Rules:

- Only *normally completed* turns light up; errors, aborts and timeouts are logged, never shown;
- Sub-agent sessions are ignored (no flicker from background work);
- At most one alert per session per 60 s, and turns inside a 5 s window are merged into one count;
- No system notifications, no focus stealing;
- State lives in `%LOCALAPPDATA%\dsh-hud\notify-state.json`; after a restart unread turns show the dot without replaying the glow.

### Fixed

- The glow is now outline-only: 0.9–1.05 px stroke with a 1 px halo, instead of a large red bloom around the whole whale.

### Install / upgrade

- Already on 0.5.x: right-click the capsule → *Check for updates*, or the palette → *Check for updates*; it downloads and restarts automatically.
- Fresh install: see the three routes in the README (npm package → portable build → GitHub).

### Tests

- 115/115 unit tests (8 app-side notify cases + 9 plugin-side cases).
- Verified on a real machine: injected completion → glow → dot after 15 s → click clears and expands, all visible in the logs.
