# 第 9 页真实数据

指标名 | 数值 | 统计口径 | 来源
首提交至今 | 28 天 | 2026-11-11 → 2026-12-09 | git log 首提交 927cd4a
提交次数 | 46 | `git rev-list --count HEAD` | 仓库 .git
版本标签数 | 19 | `git tag` 中以 v 开头的标签 | 仓库 .git/refs/tags
应用版本 | 0.9.3 | package.json | app/package.json:3
插件版本 | 1.1.0 | plugin/package.json | plugin/package.json:3
应用端 JS 行数 | 6,329 | app/src 与 app/renderer JS 合计 | docs/ppt-src/facts.md 第八节
插件端行数 | 2,806 | plugin/index.js wc -l | plugin/index.js:1
当前日志行数 | 67 | 单次安装目录 udd/hud.log | dist/win-unpacked/udd/hud.log:1
面板加载次数 | 4 | 日志中 “web loaded” 计数 | 同上
完成通知条数 | 3 | 日志中 “notify:” 计数 | 同上
插件诊断行数 | 780 | %TEMP%\dsh-hud-plugin-diag.log | 该文件
启动次数 | 无可用数据 | 日志已轮转，旧启动记录缺失 | —

样本不足：日志只覆盖当天与单机，不能据此推断长期使用时长或效率收益。
