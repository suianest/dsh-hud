# DSH HUD 0.9.10

发布日期：2026-12-28

## 修复

- **会话角标只增不减**：`installStatusWatch` 新增 `agent/disposed` 与 `session/disposed` 监听，代理或会话离开注册表时立即从运行集合移除并刷新角标，不再依赖可能缺失的 `idle` 事件。
- **子代理不再计入角标**：忽略 `session.header.origin === 'subagent'` 的内部会话，一个任务派生多个子代理不会把数字顶高；角标只统计用户可见的顶层会话。
- **旧插件实例覆盖**：同一 DSH 宿主里若因插件重载残留多个 status watcher，只允许最新的 watcher 写 `control.json`，旧实例立即停止，避免 15 秒心跳用旧计数覆盖新值。

## 升级

- **npm**：`pnpm add dsh-hud-capsule@0.9.10`（内含 `@dsh-hud/token-bridge` 1.1.5）。更新后请重启一次 DSH，让宿主卸载旧插件实例。
- **应用端**：`app.asar` 更新版本与随包「更新公告」，可在面板「检查更新」下载（约 0.6 MB）；本次核心修复在插件端。
