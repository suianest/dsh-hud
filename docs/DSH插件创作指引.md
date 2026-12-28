# DSH 插件创作指引

> 从 DSH HUD 这个项目从 0 到 0.9.4 的完整历程中蒸馏出的方法论。
> 适用对象：准备在 DeepSeek Harness（DSH）上做插件、界面扩展、工具或伴生桌面应用的开发者。
>
> 快照时间：2026-12-15。DSH 自身仍在快速迭代，文中 API 只作为思路示例；动手前请用 `dsh-doc` 技能和 `cordis_inspect` 核对当前版本。

---

## 目录

1. [缘起：一个想法如何变成项目](#1-缘起一个想法如何变成项目)
2. [项目全流程：从 0.3.0 到 0.9.4 的编年史](#2-项目全流程从-030-到-094-的编年史)
3. [可复用的九阶段创作流程](#3-可复用的九阶段创作流程)
4. [DSH 插件技术要点](#4-dsh-插件技术要点)
5. [最小脚手架](#5-最小脚手架)
6. [检查清单](#6-检查清单)
7. [避坑清单：HUD 项目用真机换来的教训](#7-避坑清单hud-项目用真机换来的教训)
8. [一页速查](#8-一页速查)

---

## 1. 缘起：一个想法如何变成项目

### 1.1 起点：一句用户能说清楚的话

2026-11-04，这个项目最早的描述是：

> "把桌面应用打开的界面变成无框全屏的版本，就是类似于桌面上加了一个 dsh 的搜索框，其他软件图标还可以看见使用，相似的项目类似于桌宠，但只是无框的设计点类似……先行思考和技术可行性分析。"

这里已经包含了后来所有关键决策的种子：

| 原始诉求 | 蒸馏出的工程问题 |
| --- | --- |
| 桌面无框、其他软件图标还能看见使用 | 不是全屏应用，而是置顶、透明、可拖动的**浮层** |
| "类似桌宠"但只是设计点类似 | 借鉴形态，不照搬桌宠的功能边界 |
| 用 DSH 的界面 | 需要把 DSH Web UI 嵌进浮层，且避开 DSH 桌面壳的限制 |
| 先做可行性与价值评估 | **先验证最危险的假设，再写代码** |

### 1.2 架构选择：插件 + 伴生应用

调研后的结论不是"做一个纯 DSH 页面插件"，也不是"做一个独立 Electron 应用"，而是：

```
┌─────────────────────────────────────────────┐
│  DSH 宿主进程（Electron + Cordis）            │
│  └─ 插件 @dsh-hud/token-bridge（薄）          │
│       ├─ 写 discovery.json（带 token 的 URL） │
│       ├─ 监听端口变化 / 状态 / 审批事件        │
│       └─ 写 control.json / 命令 /dsh-hud      │
└───────────────────┬─────────────────────────┘
                    │ 文件契约 + IPC 查询
                    ▼
┌─────────────────────────────────────────────┐
│  DSH HUD（Electron 伴生应用）                 │
│  ├─ 64px 鲸鱼胶囊 ↔ 520×720 面板              │
│  ├─ 嵌入 DSH Web UI（独立 session partition） │
│  └─ 拖拽、全局热键、通知、自动更新             │
└─────────────────────────────────────────────┘
```

为什么这样切分：

- **DSH 插件只管"和宿主有关"的事**：取登录 URL、拿事件、注册命令、通知重载。
- **伴生应用管"OS 级"的事**：悬浮窗口、托盘、全局热键、原生通知、自动更新、便携安装。
- **双方用文件契约解耦**：插件升级不必同步 UI 代码；协议变化用 `protocolVersion` 约束。

这不是一开始就想到的，是可行性调研之后的选择。选择本身写进了 `docs/embed-feasibility.md`，作为后续决策的依据。

### 1.3 这个项目最后长成了什么

- 应用侧：Electron 44.7.0、便携 zip（约 143 MB）、`app.asar` 约 630 KB。
- 插件侧：单文件 `plugin/index.js`（0.3.0 时约 2806 行，之后继续增长），npm 包 `dsh-hud-capsule`。
- 通信：`%LOCALAPPDATA%\dsh-hud\discovery.json`、`control.json`、`ipc/`、日志 `hud.log`。
- 功能：胶囊/面板、内嵌 DSH Web UI、命令面板（6 条内置宏 + 自定义）、余额、通知中心、审批提醒、会话状态环、选中即问、多会话角标、更新公告、应用内更新。
- 质量：133+ 个测试文件、6,305+ 行测试；README、CHANGELOG、使用引导 PDF（10 页）、安装流程 PDF、契约/架构/验收/审计/发布/路线图等 43+ 篇文档。
- 发布：GitHub Release + npm 双线；`docs/release.md` 把流程写成可核对步骤。

> 规模数字来自 2026-12-09 的事实台账 `docs/ppt-src/facts.md`；此后仍在增长。

---

## 2. 项目全流程：从 0.3.0 到 0.9.4 的编年史

完整时间线（标签与提交数来自 git；功能摘要来自 `CHANGELOG.md`）：

| 时间 | 版本 | 里程碑 | 这一版留下的经验 |
| --- | --- | --- | --- |
| 2026-11-04 | — | 用户提出"桌面无框 DSH 界面"设想；调研嵌入 DSH Web UI 的可行性 | 先做技术可行性，不先堆功能 |
| 2026-11-11 | 0.3.0 | 首次提交 `927cd4a`："floating capsule for DeepSeek Harness"；插件写 discovery、HUD 读取 URL | 最小闭环：插件 → 文件 → 伴生应用 → 页面 |
| 2026-11-11 | 0.4.0 | 便携包布局切换、首次运行自动安装、应用内更新 | 分发也是产品的一部分，不只是"打包" |
| 2026-11-15 | 0.4.1 | 首个迭代稳定版 | 小步发布能快速暴露真机问题 |
| 2026-11-16 | 0.4.2 / 0.5.0 / 0.5.1 | 交互与连接修复 | 版本号不是承诺，是沟通工具 |
| 2026-11-17 ~ 11-24 | 0.5.2 ~ 0.5.9 | 连接可靠性、自愈、路径/权限、安装链路 | 系统边界（权限、自启、路径）比业务逻辑更费时间 |
| 2026-11-28 | 0.5.12 | 插件以 npm 包形态发布；`discovery.port` 数字契约 | 给外部可编程的契约，不要只给"能跑的程序" |
| 2026-12-01 | 0.6.0 | 通知中心 + 快捷指令面板 + 会话状态环 | 三个功能共享一套事件和状态基础设施 |
| 2026-12-03 | 0.7.0 | 宏管理界面、面板余额、竞态修复 | 把"用户配置"落盘位置选在低完整性进程可写的地方 |
| 2026-12-05 | 0.8.0 / 0.8.1 | 审批琥珀光带、双信号源、余额实时、中文使用引导 PDF；待确认提醒降级卡片 | 双信号源互为兜底；通知能力要做降级路径 |
| 2026-12-07 | 0.9.2 | R-7 选中即问两步法、展开无位移/无动画、修饰键释放修复 | 操作系统级热键和剪贴板，必须真机测 |
| 2026-12-12 | 0.9.3 | R-8 会话角标（只做角标）；更新公告随包离线发布；使用引导 PDF 更新 | 价值评估后敢于砍掉一半需求（列表/切换延后） |
| 2026-12-15 | 0.9.4 | 兼容 DSH 0.3 / Cordis 4：根上下文符号化、`webserver/entry-url` 取签名地址 | 上游升级是常态；保留旧版回退并快速发补丁 |

贯穿始终的节奏：

```
用户真实需求 / 使用反馈
   → 价值评估（值不值得做）
   → 方案对比（选最小、最稳的）
   → 实现 + 单测 + 真机验证
   → 写进 CHANGELOG / 使用引导 / 已知限制
   → 打包 + 发布 + 公告
   → 在操作日志里留下待办与教训
```

---

## 3. 可复用的九阶段创作流程

下面这套流程适用于绝大多数 DSH 插件，尤其是"插件 + 外部进程 / UI"型项目。

### 阶段 0：立项——把场景压成一句话

**输入**：一个模糊的愿望（"想有个桌面上的 DSH 浮层"）。

**动作**：

1. 用用户原话写一句"这是什么、给谁用、解决什么"。
2. 列 3–5 条硬约束（平台、DSH 版本、权限、安装方式）。
3. 列**明确不做**的边界（第一版不做多会话切换、不做跨设备、不做商店上传……）。
4. 标注"最大风险假设"：例如"DSH Web UI 能不能被外部窗口嵌入并带登录态"。

**产出**：一页立项说明（可放在 `docs/`，也可以只是对话里的几行字）。

**DSH HUD 案例**：最早的问题不是"做个桌宠"，而是"能不能把 DSH 界面变成桌面上一个无框的、随时可用的浮层"。

**通过标准**：能说清"用户看到它第一眼知道怎么用"以及"什么情况下这版算成功"。

### 阶段 1：可行性探针——先验证会推翻方案的问题

**输入**：立项说明 + 风险假设。

**动作**：

1. 先读最新文档：用 `dsh-doc` 技能查插件模型、宿主服务、UI 扩展点、升级说明。
2. 看**已安装版本**的源码/asar 与运行时目录：文档可能与当前版本有出入；服务、事件、方法以实际为准（`cordis_inspect` 可查服务目录）。
3. 用最小实验验证风险，而不是猜：
   - 嵌入页面：有没有 `X-Frame-Options` / CSP？登录态能否通过 session partition 注入？窄屏布局是否可用？
   - 生命周期：插件什么时候加载、什么时候卸载？事件在不在？重载插件行不行？
   - 权限：宿主进程的完整性级别、子进程能否启动 Electron、文件 ACL 是否允许写？
4. 把结论写进 `docs/embed-feasibility.md` 之类的证据文档：条件式 Go / No-Go、遗留未知。

**DSH HUD 案例**：

- 确认 DSH Web UI 没有阻止嵌入的响应头；宽度 520 时布局需要注入 CSS 调整；
- 确认宿主直接 `spawn` Electron 在受限令牌下会崩（`0xFFFF7003`），因此默认关闭，改用登录自启/快捷方式；
- 确认 `connection.authenticatedUrl(webApp.getAdvertisedUrl())` 能拿到一次性登录 URL；
- 发现插件在宿主内是中等完整性，而 agent shell 是低完整性，这决定了 IPC 文件要放哪、谁来拉起桌面应用。

**通过标准**：每个高风险假设都有"实测证据"或明确的降级方案；否则回到方案层。

### 阶段 2：架构与契约——先定边界，再写功能

**动作**：

1. 选形态：
   - 纯 DSH 页面插件（UI 槽位/命令/配置）；
   - 纯伴生应用；
   - **插件 + 伴生应用**（需要 OS 级窗口/全局热键/托盘/原生通知时）。
2. 画一张图：谁启动谁、谁写谁读、哪些是持久状态。
3. 定义契约：文件名、字段、写入方式（唯一临时文件 + 原子重命名）、去重序号、协议版本。
4. 定义安全边界：token 只通过文件/受控 IPC 传递、日志打码、文件权限收紧、不信任外部输入。
5. 定义失败路径：服务缺失时降级、写盘失败重试、端口变化通知、清理残留。

**DSH HUD 案例**：

- `docs/discovery-contract.md`：`discovery.json` 的字段、新鲜度、错误语义。
- `docs/plugin-app-bridge.md`：插件与应用的通信约定、`control.json` 的 action、诊断日志位置。
- `protocolVersion`：在 `app/package.json` 与 `plugin` 侧同时维护，协议变更时同步升。
- 版本策略：应用版本（`app/package.json`）与插件包版本（`plugin/package.json`）独立；npm 包 `dsh-hud-capsule` 内含插件。

**产出**：架构图 + 契约文档 + 失败矩阵。后续每次线上问题都能回到这张图定位。

### 阶段 3：最小可运行链路（Walking Skeleton）

**目标**：用最短路径证明"插件在真实 DSH 里生效，伴生应用能读到它"。

顺序建议：

1. 插件在真实 DSH 中被加载（不是只在单测 mock 里加载），打日志确认 `apply` 执行。
2. 插件写出可被外部读取的 discovery（真实路径、真实端口、真实 token）。
3. 伴生应用读取 discovery、打开带登录态的 DSH Web UI。
4. 做一次用户能感知的动作（展开面板 / 执行命令），并看到结果。
5. 把日志和诊断文件位置写进 README。

**通过标准**：全新的 DSH 进程 + 全新构建的伴生应用，只按文档步骤就能跑通；失败时日志能直接指出卡在哪一层。

**DSH HUD 案例**：第一步不是好看，而是"胶囊点开能看到真实会话"。这之后的 20 多个小版本才逐步有通知、宏、余额、角标等。

### 阶段 4：功能迭代——每个需求都先问"值不值得"

每个需求走同一条流水线：

1. **拆需求**：用户说的是结果，实现要拆成数据源、触发点、UI、失败路径。
2. **价值评估**：
   - 目标用户是否真的需要（有没有替代方案、出现频率）；
   - 成本（开发 + 测试 + 文档 + 发布 + 长期维护）；
   - 依赖与风险（上游 API 是否会变、是否需要新权限）。
3. **方案对比**：至少两个方案，说明为什么不选另一个。
4. **选最小可验证切片（MVP）**：先上线最便宜的感知部分，留好扩展点。
5. **实现 + 测试 + 真机验收 + 文档 + 公告**。

**三个真实决策案例**：

- **R-8 多会话**：完整方案包含角标、会话列表、点击切换；结论是先做"角标"（成本最低、价值立刻可见），列表/切换等确认 DSH 的会话 API 后再做。
- **更新公告**：曾考虑"写一个不能用的文本宏"塞进更新里；评估后否掉——宏的语义是动作，公告是内容。改成：随包 `release-notes.json` + 命令面板只读卡片 + 更新对话框展示新版本要点（A+B 方案）。
- **R-4 插件补丁式自更新**：技术可行，但成本与收益不成立，明确放弃并写进 roadmap，避免以后反复讨论。

**不做的清单也是产物**：写在 README「已知限制」和 CHANGELOG Notes 里，减少误解。

### 阶段 5：测试与真机验收

**分层测试**：

| 层 | 做什么 | HUD 的做法 |
| --- | --- | --- |
| 纯逻辑 | 解析、状态机、路径/配置、序列化 | `node:test` 单测；`hud-window.test.cjs` 覆盖窗口状态 |
| 契约/集成 | 用假宿主构造文件/事件，断言写出的 JSON、清理行为 | `plugin.test.mjs`（mock ctx、fs、discovery） |
| 事件源 | 审批、提问、状态、通知的 payload 变形 | `plugin-approval.test.mjs`、`plugin-status.test.mjs`、`plugin-notify.test.mjs` |
| 真机/端到端 | 真实 DSH 版本 + 真实页面 + 真实文件系统 | 日志检查、discovery 检查、截图/CDP、真实更新流程 |
| 发布回归 | 打包后的 asar / zip 能被更新器正确读取和校验 | `docs/release.md`、发布脚本与哈希核对 |

**测试的三条硬经验**：

1. **只测自己会拿到的环境**：用真实 Node 跑测试；用真实宿主版本做至少一次冒烟。mock 只能证明契约，不证明兼容。
2. **别在仓库里建临时目录**：把 `TEMP` 指向仓库外，否则 `node --test` 的临时文件会被包作用域/插件加载逻辑误伤。
3. **隔离环境变量**：测试里用 `ELECTRON_RUN_AS_NODE` 跑 Node 后，它会污染后续子进程（HUD 被当成 Node 启动会报 `bad option: --no-sandbox` 或直接崩溃）。每次用 `env -u` 或干净进程重新起。

**真机验收的证据链**（HUD 的验收习惯）：

- 日志：`hud.log` / 插件诊断文件里出现预期的关键行（`web loaded`、`discovery written port=...`、`status: active=N`、`pending: awaiting human`）；
- 文件：`%LOCALAPPDATA%\dsh-hud\discovery.json` 的 `pid/port/url` 与真实 DSH 端口一致；
- 画面：截图或 CDP 截图，确认用户看到的和预期一致；
- 失败场景：DSH 重启换端口、插件卸载、宿主服务缺失、审批取消后灯灭；
- 更新/安装：真的走一遍"旧版本 → 检查更新 → 下载 → 重启 → 公告可见"。

**已知但不修的问题要写清楚**（例如单屏之外的跨 DPI 未验证、拖边改尺寸不持久化），让用户和未来的自己都能判断优先级。

### 阶段 6：文档与可发现性

HUD 的文档清单本身就是一个可复用模板：

| 文档 | 回答的问题 |
| --- | --- |
| `README.md` | 这是什么？怎么装？怎么用？已知限制？开发/贡献方式？ |
| `CHANGELOG.md` | 每个版本改了什么，按 Keep a Changelog 格式 |
| `docs/release-notes-<ver>.md` | 直接用于 GitHub Release 的用户可读说明 |
| `docs/release.md` | 维护者如何安全发版（步骤 + 核对表） |
| `docs/embed-feasibility.md` | 当初为什么选这个架构，有哪些实测证据 |
| `docs/discovery-contract.md` / `plugin-app-bridge.md` | 插件与应用之间的契约和失败语义 |
| `docs/extending.md` | 别人如何扩展（如命令面板、控制动作） |
| 安装/使用引导 PDF | 给非开发者的完整图文路径 |
| `docs/roadmap.md` | 哪些做了、哪些评估后放弃、哪些挂着 |
| `操作日志/待解决问题.md` | 维护者视角的现场笔记和后续动作 |
| `docs/ppt-src/facts.md` | 可审计的事实台账（数字/路径/时间/可信度） |

**文档同步是功能的一部分**：每次改版本号、改功能，同步更新 README 的版本/徽章/限制、CHANGELOG、Release 说明、使用引导 PDF。发版前检查 README 的版本行和实际 `package.json` 一致。

**更新公告**应该是第一类产品能力，而不是拿宏/模板硬凑：

- 随安装包发布离线 `release-notes.json`；
- 命令面板提供只读"更新公告"卡片；
- 检查更新发现新版本时，把同一份要点附在对话框里（`manifest.notes`）。

### 阶段 7：发布与分发

**发布对象要分清**：

- 宿主插件：npm 包（`dsh-hud-capsule`）→ 用户 `pnpm add`/插件市场安装；
- 伴生应用：GitHub Release 的便携 zip / 便携版安装器；
- 插件与应用可以独立发版，但协议变化要同时约束。

**发布前检查（最小版）**：

1. 版本号改对（应用、插件、README 徽章、release notes、CHANGELOG）。
2. 语法检查 + 单测全绿。
3. 用发布脚本构建，确认断言通过（canonical 源文件/asar 条目齐全）；不要手改 asar。
4. 关掉正在运行的 HUD 再重建（避免文件锁 EPERM/ENOENT）。
5. 冒烟：启动、展开、内嵌页加载、更新检查。
6. 清 `udd/` 再打 zip（不要把登录态/位置数据发出去）。
7. 生成/核对 manifest（版本、asar 大小、sha256、下载 URL、notes）。
8. GitHub：推 tag、建 Release、上传全部资产；源文件 zip 不算可运行的发布物。
9. npm：发布后**必须**验证 tarball 真正可下载且 sha 匹配；同时看 `dist-tags`，不要只看 publish 成功的终端输出。
10. 发布后：更新 README/操作日志/AGENTS 的版本与待办；提醒用户轮换发布 token。

**发布链路的真实坑**：

- GitHub 大资产偶尔 408：上传带 `-H "Expect:"`，失败重试。
- npm 不实时：publish 返回成功不代表 registry 立即可见；有 staged/2FA 审批、CDN 负缓存（首次 404 可能几分钟后恢复）。用 `https://registry.npmjs.org/<pkg>/<ver>` 和 tarball HEAD 双重核验。
- 插件包和 app 包可能同名不同版本；发版记录里写清楚哪个版本对应哪个协议。
- 凭据文件固定放、加入 `.gitignore`，不要进仓库；发布后提醒轮换。

### 阶段 8：维护与上游兼容

DSH 还在演进，插件不可能"发布即结束"：

- 订阅/查看 DSH 的升级说明（`docs/upgrade-guide/...` 在安装目录里有中文指南）。
- 兼容层设计：新 API 优先、旧 API 回退，读不到就降级并打日志，不要启动即崩。
- 插件热重载可用于快速验证：在控制台把插件 disable 再 enable（这次 0.9.4 修复就是先热重载验证 `discovery.json` 重写为新端口，再打包发版）。
- 上游大版本升级后安排真机回归过一遍核心链路：插件加载 → discovery → HUD 嵌入 → 通知/审批 → 更新。
- 记录"兼容矩阵"：DSH 版本 ↔ HUD app 版本 ↔ 插件版本。

**0.9.4 真实案例**：DSH 升级到 `0.3.0-rc.2`（Cordis 4.2.0）后，HUD 面板空白。排查发现：

1. 插件 `apply` 在 `ctx.root` 处抛 `cannot get property "root" without inject`，后面服务初始化和 `discovery.json` 写出全部中断；
2. Cordis 4 把根上下文改为 `ctx[Symbol.for('cordis.root')]`；
3. `connection.authenticatedUrl` 被移除，改为 WebApp 通过 `webserver/entry-url` 事件发布带 token 的签名入口。

修复方式：`rootContextOf(ctx)` 读根符号并兼容旧属性；优先监听签名入口事件，事件早于插件加载时主动 `ctx.emit` 索取一次，取不到再退回旧接口；用旧 discovery 内容兜底最新一轮；热重载验证后当晚发 0.9.4 + plugin 1.1.1。

---

## 4. DSH 插件技术要点

> 以下来自当前项目实际用法；接口细节请以当前 DSH 版本文档为准。

### 4.1 插件包结构

`plugin/` 的形态（`@dsh-hud/token-bridge`，1.1.1）：

```
plugin/
  package.json        # name/version/type/exports/files + dsh.bundle.patch
  cordis.patch.yml    # 声明插入的 Cordis 行：id / name / config
  index.js            # export function apply(ctx, config = {})
  locale/zh.json      # 插件市场展示的 title/description
  locale/en.json
  icon.svg
```

`package.json` 关键字段：

```json
{
  "name": "@dsh-hud/token-bridge",
  "version": "1.1.1",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["index.js", "cordis.patch.yml", "locale/*.json", "icon.svg"],
  "dsh": { "bundle": { "patch": "./cordis.patch.yml" } }
}
```

`cordis.patch.yml`：

```yaml
- insert:
    - id: my-plugin
      name: '@scope/my-plugin'
      config: {}
```

### 4.2 生命周期与事件

- 入口：`export function apply(ctx, config = {})`；返回的函数会在插件卸载时调用。
- 取宿主服务：`ctx.get('commands')`、`ctx.get('webApp')`、`ctx.get('webServer')`、`ctx.get('connection')`、`ctx.get('subprocess')` 等。**一律做存在性检查**，服务缺失时降级并打日志，不抛异常。
- 事件：`ctx.on(event, handler)`；返回取消订阅的函数。取消订阅、清定时器、结束子进程、删除临时文件、注销命令，都要在 dispose 里做。
- 幂等：同一进程可能多次 `apply`；用实例/标记避免重复写、重复拉起。
- Cordis 4 根上下文：`ctx[Symbol.for('cordis.root')]`，旧版回退 `ctx.root`（读取需 try/catch）。
- 定时器记得 `unref()`（Node 环境下）并清理；文件写入用唯一临时名 + 原子重命名，多个写入者用 `seq` 去重。

> 会话/审批事件的实际 payload 形状需要核对；HUD 插件采用"同会话即时事件 + 定期扫描 session 事件日志兜底"的双信号源模式，避免漏掉其他工作区/子 agent 的审批。

### 4.3 何时用纯 UI 插件，何时要伴生应用

| 需求 | 纯 DSH 页面插件 | 伴生应用（外部进程） |
| --- | --- | --- |
| 给 DSH Web UI 加按钮/面板/装饰/设置项 | ✅ 首选 | 不必要 |
| 调用宿主服务、注册命令、读会话事件 | ✅ | 通过契约间接做 |
| 桌面悬浮窗、无框置顶、忽略任务栏 | ❌ | ✅ |
| 全局热键、读取其他应用选中文字 | ❌ / 受限 | ✅（受 UIPI 限制） |
| 原生通知、托盘、开机自启、自动更新 | 受限 | ✅ |
| 与 DSH 页面共存且不需要 OS 窗口 | ✅ | 过重 |

HUD 需要 OS 级叠层（悬浮窗、全局热键、原生通知），所以采用插件 + 伴生应用；其中插件刻意保持薄。

### 4.4 认证与安全

- 登录 URL 是一次性 token：不要写进日志（打印前截断/脱敏），不要提交进仓库；持久化文件用受控目录并收紧 ACL。
- discovery 失败要能重试（指数退避），写磁盘要原子；旧文件要算"新鲜度"（时间/pid），不要让 HUD 连到已关闭的端口。
- 自动更新：manifest 签名/哈希校验（sha256 + 大小双校验）、下载超时、失败保留 `.bak`、重启后再替换。
- 不可信输入不要当命令执行；从文件读到的路径/参数要校验。

### 4.5 调试与排障

- 优先用 `dsh-doc` 技能、`cordis_inspect` 查当前运行时的服务/方法/参数；不要凭记忆写 API。
- 插件加载：看 DSH 日志、插件管理页（enable/disable 触发重载）、插件自己的诊断日志文件。
- HUD 排障顺序：`discovery.json` 是否存在/新鲜 → `hud.log` 是否有 `web load failed` → 端口是否与 DSH 实际端口一致 → 插件是否加载成功（`apply pid=` 行）→ `web loaded`。
- 用 CDP（`--remote-debugging-port`）抓 UI 状态时，要连到 `renderer/index.html` 对应的 target，而不是 toast/内嵌页；纯 DOM 截图看不到原生 `WebContentsView` 覆盖层，需要真机整屏截图确认。
- 测试/构建时注意 `ELECTRON_RUN_AS_NODE` 环境残留；启动 HUD 前确保它未设置。

---

## 5. 最小脚手架

下面是一个尽量小、但具备正确生命周期的插件骨架。**放到真实 DSH 前请先用 `dsh-doc` 和当前版本核对其中的 API 和字段**。

```
my-dsh-plugin/
  package.json
  cordis.patch.yml
  index.js
  locale/zh.json
  locale/en.json
  icon.svg
  README.md
  tests/
    plugin.test.mjs
```

`index.js`：

```js
// 最小插件骨架：一个命令 + 一个事件订阅 + 干净的 dispose。
// 具体服务名、事件名、handler 返回结构以当前 DSH 文档/运行时为准。
export function apply(ctx, config = {}) {
  const commands = ctx.get?.('commands');
  const cleanups = [];
  const log = (...args) => {
    try {
      ctx.logger?.info?.('[my-plugin]', ...args);
    } catch {
      /* 日志失败不影响主流程 */
    }
  };

  if (commands && typeof commands.register === 'function') {
    const unregister = commands.register({
      name: 'my-plugin',
      description: '示例命令',
      input: { hint: '任意文字' },
      handler: async ({ rawInput = '' }) => {
        log('command', rawInput);
        return { kind: 'success', text: '收到：' + rawInput };
      },
    });
    cleanups.push(unregister);
  }

  // 事件订阅示例：先确认事件名与 payload 形状
  const off = ctx.on?.('agent/status', (payload) => {
    log('agent/status', payload);
  });
  if (typeof off === 'function') cleanups.push(off);

  return () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        fn();
      } catch {
        /* ignore dispose errors */
      }
    }
  };
}
```

`tests/plugin.test.mjs` 思路（Node 内置测试）：

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';

test('apply registers a command and disposes cleanly', async () => {
  let handler;
  const ctx = {
    get(name) {
      if (name !== 'commands') return undefined;
      return {
        register(def) {
          handler = def.handler;
          return () => { handler = null; };
        },
      };
    },
    on() { return () => {}; },
    logger: { info() {} },
  };

  const { apply } = await import('../index.js');
  const dispose = apply(ctx, {});
  assert.equal(typeof handler, 'function');
  const result = await handler({ rawInput: 'hi' });
  assert.equal(result.kind, 'success');
  dispose();
  assert.equal(handler, null);
});
```

> 真实的插件测试还要覆盖：服务缺失、重复 apply、dispose 后定时器/子进程/文件清理、事件 payload 形状兼容、配置文件优先级（config > 环境变量 > 默认值）等。

---

## 6. 检查清单

### 立项

- [ ] 用用户原话写清楚目标与用户价值
- [ ] 明确第一版不做什么
- [ ] 找到"会被推翻方案"的最大风险假设

### 可行性

- [ ] 核对当前 DSH 版本的服务/事件/API（文档 + 运行时 + 已安装源码）
- [ ] 每个高风险假设都有实测证据或降级方案
- [ ] 确认权限、路径、安装方式、更新方式

### 架构与契约

- [ ] 插件/伴生应用边界清楚，插件保持薄
- [ ] 文件契约有字段定义、版本号、原子写、新鲜度与重试语义
- [ ] 密钥/token 不进日志、不进仓库、权限收紧
- [ ] 有失败路径和诊断日志

### 开发前与开发中

- [ ] 先做最小可运行链路，再堆功能
- [ ] 新功能先写/改测试，再写实现
- [ ] 所有订阅、定时器、子进程、临时文件都有清理
- [ ] 配置优先级与默认值写清楚并由单测覆盖

### 测试

- [ ] 语法检查 + 单测全绿
- [ ] 用真实 DSH 版本加载插件验证一次
- [ ] 走失败场景：端口变化、服务缺失、卸载、过期 discovery
- [ ] 测试用真实 Node；临时目录在仓库外；不要泄漏环境变量
- [ ] 端到端走过真实更新/安装流程

### 文档

- [ ] README：安装、使用、已知限制、开发
- [ ] CHANGELOG / release notes 与版本一致
- [ ] 更新使用引导/安装文档与截图
- [ ] 操作日志/遗留待办更新

### 发布前

- [ ] 关闭运行中的 HUD 再构建，断言通过
- [ ] 清 `udd/` 再打 zip
- [ ] manifest 的版本/大小/sha256 与产物一致
- [ ] Release 上传全部必要资产（zip 与 app.asar 缺一不可）
- [ ] 如已填 `release-notes.json`，检查更新对话框能看到要点

### 发布后

- [ ] npm tarball 实际可下载且 sha 匹配
- [ ] GitHub Release 资产可下载
- [ ] 提醒用户轮换/撤销发布 token
- [ ] 更新 AGENTS/操作日志中的版本与待办

---

## 7. 避坑清单：HUD 项目用真机换来的教训

1. **先验证最危险的假设**：嵌入、权限、认证、拉起伴生应用，这些一旦不成立，UI 写得再好也没用。
2. **文档与运行时可能不同**：升级后先看 `docs/upgrade-guide`、读已安装版本源码、用 `cordis_inspect` 验证；0.9.4 就是被 Cordis 4 的 `ctx.root` 与 `authenticatedUrl` 变更打中的。
3. **版本是契约，不是口号**：app、插件包、`protocolVersion` 分清；发布公告和实际版本号一致。
4. **更新公告不要伪装成文本宏**：宏是动作，公告是内容；用随包 JSON + 只读卡片 + 更新对话框要点。
5. **自动更新必须可失败**：sha256 + 大小校验、`.bak` 保留、超时、重启后替换；升级失败旧版仍能启动。
6. **token 是一次性的，也会过期**：发现文件要带新鲜度/重试；日志要脱敏；不要假设旧 URL 永远能连。
7. **工具/环境变量会互相污染**：`ELECTRON_RUN_AS_NODE` 残留会让 HUD 变 Node；测试临时目录放仓库里会被包作用域误伤。
8. **Windows 权限是真实边界**：agent shell 低完整性，宿主插件中等完整性；IPC 目录 ACL、自启方式、`spawn` 崩溃都要实测。
9. **原生 `WebContentsView` 会盖住 DOM**：需要覆盖层时先 detach/attach，或使用独立窗口；CDP 截图不能证明原生层状态。
10. **更新对话框先"检查"再"下载"**：真机验证要看到目标版本、更新要点、按钮与当前版本匹配；不要把"点击检查更新"当成"确认更新"。
11. **发布脚本的"成功"不等于上线**：npm 有 staged/2FA/缓存；必须独立验证 dist-tags 与 tarball；GitHub 大资产会 408，要重试。
12. **构建前关掉被测程序**：Windows 文件锁让 asar 重建在 EPERM/ENOENT 间摇摆；先停进程，再打包，再重新启动。
13. **测试要覆盖真实契约**：只测 mock 会发现不了 `ctx.root`、事件名、token 地址这类上游变化；真实 DSH 冒烟不可省。
14. **热重载是快速验证工具**：大版本升级后先 disable/enable 插件，重生成 discovery 再测 HUD 连接，然后决定发版。
15. **先问"值不值得做"**：R-8 只做角标、R-4 放弃、公告放弃假宏——这三件事都省下了大量返工。

---

## 8. 一页速查

```
0. 立项     一句话 + 用户 + 不做什么 + 成功标准
1. 探针     读最新文档/运行时/源码；验证最危险假设；写证据
2. 架构     选形态；画边界；定文件契约/版本/安全/失败路径
3. 骨架     真实 DSH 加载插件 → 写 discovery → 伴生应用嵌入页面 → 能交互
4. 迭代     价值评估 → 方案对比 → MVP → 测试 → 真机 → 文档 → 公告
5. 质量     纯逻辑单测 + mock 契约测试 + 真实 DSH 冒烟 + 真实更新流程
6. 文档     README / CHANGELOG / release notes / 契约 / 安装与使用引导 / 台账
7. 发布     构建断言 → 清 udd → hash/manifest → Release 资产 → npm tarball 校验
8. 维护     跟 DSH 升级指南；新旧 API 兼容；热重载先验；补丁快发；记录教训
```

**核心心法**：

> 把"能不能"验证在前面，把"值不值得"评估在中间，把"真的跑通了吗"验证在后面；
> 文档、测试、发布流程和代码一样，都是产品的一部分。

---

*本指引由 `dsh-hud` 仓库的历史、CHANGELOG、docs 与操作日志蒸馏而成；其中的 HUD 实例是可替换的，方法与检查清单可直接迁移到你的 DSH 插件项目。*
