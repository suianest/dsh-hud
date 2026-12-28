# DSH HUD 0.9.9

发布日期：2026-12-28

## 修复

- **开机启动快捷方式竞态**：插件启动时的 autostart 校准与 HUD 启动后经 IPC 请求的 autostart 现在串行执行，不再同时创建/删除 `Startup\dsh-hud.lnk`，避免写入瞬间失败并误降级为 `dsh-hud.vbs`。
- **写入重试**：`ensureStartupShortcut` 失败时重试一次（间隔 160ms），校验目标与参数成功后才清理 `.vbs`；启动项恢复为 `Startup\dsh-hud.lnk`。

## 升级

- **npm**：`pnpm add dsh-hud-capsule@0.9.9`，内含 `@dsh-hud/token-bridge` 1.1.4；更新插件并重启 DSH 生效。
- **应用端**：`app.asar` 更新版本与随包「更新公告」，可在面板「检查更新」下载（约 0.6 MB）。
