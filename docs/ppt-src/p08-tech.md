# 第 8 页技术机制

事件通道：审批/提问事件到达即写 control。来源: plugin/index.js:956
磁盘快照：每 2 秒扫会话尾部 512 KB。来源: plugin/index.js:750
合并去重：审批用 id、提问用 callId，同键一次。来源: plugin/index.js:852
状态回落：turn 开始/结束清空等待。来源: plugin/index.js:1002
解决跨会话审批不可见。
