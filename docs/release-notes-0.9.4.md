# DSH HUD 0.9.4

Windows 常驻悬浮胶囊 + 520×720 紧凑面板（DSH 插件 + Electron 陪体）。

## 修复

- **兼容 DSH 0.3.x（Cordis 4）**：插件不再读取被移除的 `ctx.root`（改读 `Symbol.for('cordis.root')`，旧版回退），修复加载时报 `cannot get property "root" without inject` 导致 `apply` 中断、`discovery.json` 无法写入、HUD 连不上的问题。
- **兼容 DSH 0.3.x 的登录地址**：`connection.authenticatedUrl` 已移除；改为从 `webserver/entry-url` 事件获取带 token 的地址（事件早于插件加载时主动索取一次），旧版仍优先走旧接口。
- **重连**：DSH 重启或端口变化后，HUD 能重新拿到当前端口与 token，面板不再停在「连接不上」。

## 升级

- 已在用 0.9.3：面板「检查更新」会显示本版要点，点击「下载并重启」只下载约 0.6 MB 的 `app.asar`。
- DSH 0.3.x 用户需要把 `dsh-hud-capsule` 插件更新到 0.9.4（内含 `@dsh-hud/token-bridge` 1.1.1），否则 HUD 仍会连不上。
- 便携版：下载 `DSH-HUD-0.9.4-win-x64.zip`，解压后双击「DSH HUD.lnk」。
- npm：`pnpm add dsh-hud-capsule@0.9.4`。

完整说明见仓库 README 与 `docs/dsh-hud-guide.pdf`。
