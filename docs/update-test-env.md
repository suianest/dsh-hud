# 测试专用：更新检查的本地清单地址

`DSH_HUD_MANIFEST_URL` 把「检查更新」指向自定义 manifest，用于在没有真实 Release 的情况下验证：

- 发现新版本时对话框是否列出更新要点（`manifest.notes`）
- 版本号、asar 大小/sha256 校验失败时的报错路径

默认不设置时行为不变，仍走 GitHub raw / Release / jsDelivr / API。

## 用法

1. 起本地静态服务（`dsh-hud/artifacts/test-update` 里已备好 v0.9.4 假清单与 app.asar）：

   ```bat
   cd dsh-hud\artifacts\test-update
   python -m http.server 8123 --bind 127.0.0.1
   ```

2. 关掉正在运行的 HUD。

3. 带环境变量启动（不要继承 `ELECTRON_RUN_AS_NODE`）：

   ```bat
   start-hud-with-manifest.cmd
   ```

   或手动：

   ```bat
   set DSH_HUD_MANIFEST_URL=http://127.0.0.1:8123/manifest.json
   "dist\win-unpacked\app\DSH HUD.exe" --no-sandbox --user-data-dir="dist\win-unpacked\udd"
   ```

4. 面板 →「检查更新」：应提示发现 v0.9.4 并列出 3 条测试要点。

   - 只验证“列要点”时**不要点下载**。
   - 要验证下载/替换链路：先备份 `dist\win-unpacked\app\resources\app.asar`，测试后用 `artifacts\test-update\app.asar.bak` 恢复。

5. 恢复默认：新开一个 cmd（不设该变量）启动 HUD。

## 实现位置

`app/src/hud-window.js` 的 `_checkUpdate()`：

```js
const manifestOverride = (process.env.DSH_HUD_MANIFEST_URL || '').trim();
const r = await updater.checkForUpdate({ current, manifestUrl: manifestOverride || undefined });
```

设置时日志会出现 `update: manifest override <url>`，便于确认生效。
