# Package overview

## 0.3.120 · NewMate continuity

NewMate assembles the full canonical tag directory with its persona, retrieves passages separately, and carries memory changes across background sweeps. The computer-use adapter returns ordered before/after frames for Windows desktop input. The agent bridge keeps tool results paired and applies memory updates between exchanges.

## 0.3.117 · Execution hosts

MemoryLab exposes four shared reads, Agent API exposes state and catalog, NewMate exposes state, and heartBeat exposes activity and goal recovery across host selections. ComputerUse skips the local overlay on remote calls. The public registry contains 37 tools. Windows interactive capture and pointer checks remain unverified for this release.

## 2026-12-08 NewMate 通信工具族

- `packages/newmark-core/components/newmate/lib/communication-tools.js` 读取并验证 `config/newmate-communication.json`，投影发送工具 schema，校验模型参数，并派发指定的 ClawBot 或共享注册表后端。
- `components/newmate/index.js` 装配通信族和兼容的共享文件入口。`component.js` 按回合构建私有发送工具并在调用时检查主动发送窗口。`lib/startup-checks.js` 过滤通信后端。
- `components/newmate/lib/wechat-channel.js` 对模型主动汇报预留并发名额并去重。`scripts/verify-newmate-communication.mjs` 验证模型工具决策、静默、配置变更与插件转发，`scripts/verify-newmate-wechat-channel.mjs` 以本地 HTTP 夹具核对通道发送。

## 2026-12-08 桌宠短句、pretoken 与模型窗口

- `packages/newmark-core/client.js` 轮换 NewMate 顶栏短句。`components/newmate/lib/companion-hints.js` 提供短句格式和本地问候。`components/newmate/component.js` 仅在可用桌面空闲时调用限额模型生成，将结果保存到 `newMate/companion-hints.json`；`index.js` 将列表提供给面板。
- `components/newmate/lib/startup-checks.js` 读取 `config/newmate-pretoken.json`，把具名工具和参数派发给共享注册表。文件内容指纹、单次采集和有界结果保证热重载后的提示与配置一致。
- `components/agent-api/component.js` 从真实作用域选择通用工具。受限的私有定义由 NewMate 挂载行提供，经 `lib/newmate-context.js` 交给一次 Agent API 调用。
- `components/agent-api/lib/core-model.js` 读取模型窗口。`lib/loop.js` 估算请求总 token，并用提供方的总量校准，按 80% 触发三层记忆扫掠。`lib/llm-seam.js` 在单次循环内复用既有消息的线格式投影。
- `scripts/verify-newmate-runtime-policy.mjs` 覆盖配置热重载、工具隔离、空闲短句、80% 阈值和缓存。`scripts/verify-newmate-full-rag.mjs` 用本机 DSH 原生文件工具交叉核对模型实际工具声明。

## 2026-12-07 NewMate 0.3.97 实测

- 用当前安装的 DSH 0.2.3-alpha.4 原生工具注册表与实际 Agent API 跑到模型请求边界。模型流由本地脚本驱动，实测数据留在本机。
- 当前记忆树 109 个标签、21 份文档、38,133 字符，逐文档检索全部命中，37 段来源可按偏移回查。
- 极端语料 1,100 份文档、1,071,734 字符。16,000 字符输入末尾的检索词命中 219,240 字符之后的段落，模型工具追查也成功。适配新宿主的 `getAll` 工具目录接口。

0.3.96 恢复旧版宿主和未激活官方 CU 的宿主的实体桌面操作及截图。

## 0.3.95

Windows 官方 DSH CU 复用原生环绕特效，插件桌面工具要求显式虚拟桌面。MemoryLab 树记忆提供本地 RAG 段落检索及来源坐标。

0.3.20 packages five independently configurable DSH components. The core composes local entries; separate component dependencies are unnecessary.

| Path | Purpose |
|---|---|
| index.js / client.js | Host composition, configuration, MemoryLab/NewMate panels and native navigation |
| cordis.patch.yml | Core and Dev/rDev loader rows |
| lib/ | User-root resolution, model selection, state, delivery, restart and error handling |
| components/memorylab/ | Tagged memory, relations, short memory and tools |
| components/agent-api/ | Agent execution, DSH model seam, vision metadata and isolation |
| components/newmate/ | Companion state, attention/proactive policy, memory context, durable toDoList, MCP and file-reference validation |
| components/heartbeat/ | Scoped restart task creation, delivery and permanent receipts |
| components/computeruse/ | Platform automation, native indicators, shared pet and menu sources/assets |
| components/computeruse/lib/darwin.js | Lazy Mac dispatch and bounded sparse measurement |
| darwin-native.swift / darwin-vm.swift | Apple Silicon visual/AX/Space CU; historical VM prototype is not the chosen backend |
| darwin-vm.entitlements.plist | Virtualization entitlement for the manual VM prototype |
| docs/native-model-and-macos.md | Public model boundary and Mac assessment/acceptance limits |
| scripts/check-release-bundle.mjs | Five-component self-contained release guard |
| .github/workflows/publish.yml | Tag/manifest validation, package inventory and npm trusted publishing |
| GitHub Releases | Public version history and release notes |

Development archives, private profiles, session records and machine-specific visual evidence remain outside this repository and npm artifact.

## 0.3.13 acceptance additions

components/newmate/lib/todo-list.js validates future zoned timestamps and durably reconciles delivery. The client owns the manual form and reminder status panel. scripts/verify-newmate-todo*.mjs cover kernel, HTTP and Chromium/WebKit interaction. .github/workflows/macos-validation.yml compiles actual Swift helpers and runs native render/input and real two-Space fixtures on ARM64 macOS 14/15/26. Public archives exclude profile backups and private data.

0.3.14 scheduled activation is implemented in components/newmate/component.js and lib/todo-list.js, with MCP and page mode selection. darwin-native.swift implements the perimeter marquee; desktop-pet-darwin.swift crops the sprite and renders backing-scale alpha contours; desktop-pet.js preserves active CU ownership on companion startup. Windows regression scripts accept installed package roots. The 0.3.14 GitHub Release records validation and platform boundaries.


## 2026-10-14 GitHub 产品首页整理

README.md 按定位、场景、五组件详解、Dev/rDev、快速开始、平台、数据协作、结构、版本、许可重构。taste.md 新增持续适用的 README 格式契约。旧首页中的组件数量、外置依赖安装和历史候选叙述不再作为当前使用说明；原文完整保存在本地 before 快照中。本次仅修改文档与 GitHub About，不改变 0.3.14 运行版本。

README.md 负责当前用户介绍，taste.md 负责格式和验证约束，OVERVIEW.md 继续记录文件职责与状态；GitHub Releases 保存公开版本历史。开发操作档案不进入公开 Git 或 npm。


## 2026-10-14 README 润色与远端读校验

README 保留五组件首页结构，简化术语、完善工具全名，增加阅读导航；taste 补充导航、术语与推送后读校验要求。仅修改文档，运行版本保持 0.3.14。


## 2026-10-14 Historical changelog archival

All 18 root CHANGELOG markdown files are preserved byte-identically under local archive/20261014-104450-changelogs/ and removed from Git tracking. archive/ remains ignored; README links GitHub Releases for public history. Existing tags and Git history remain intact; runtime version stays 0.3.14.


## 0.3.19 (2026-10-20, published)

The package line above advances from 0.3.14 to 0.3.19. MemoryLab's model-facing descriptions now state the two stores' division on every tool: `LONG_TERM_ROLE` opens the nine `memory_lab_*` tools (durable, tag-tree knowledge shared across conversations — a user profile and a knowledge graph; nothing there expires) and `SHORT_TERM_ROLE` opens the four `shortMemory_*` tools (a flat list that expires on its own, seven days by default, kept for cross-conversation task handoff). `memory_lab_read`'s instructions carry the same split. The memory-tool gate grew from 168 to 176 assertions, and five planted mutations were detected and restored byte-for-byte.

Published to npm as 0.3.19 from tag v0.3.19 (publish run 39440904853): registry `latest` moved to 0.3.19, the downloaded tarball matched the published integrity, and 93 files checked out as 78 byte-identical plus 15 normalized to LF (zero substantive differences). Versions 0.3.15–0.3.18 were local-only and never published; 0.3.19 is the first release since 0.3.14 and carries their runtime fixes. This page keeps the public documentation policy: the release commit's package content is identical here, root changelogs stay archived, and version history stays in GitHub Releases.

## 0.3.20 (2026-10-20, published)

NewMate's initialization payload now carries four things in one system prefix: the persona (`NEWMATE_PERSONA`), the complete MemoryLab tag tree (every tag plus each memory node's slug/name/tags, no bodies), every short-memory row with its own expiry flag, and the schema of the run tool group. The tool group is the run allow list resolved against the live registry — a read-only projection that executes nothing — so plugin-provided tools are described by their registered schema and any group name the current exposure lacks is reported in `toolsMissing` instead of being offered. The per-turn prompt keeps only time, task, history and output protocols. Measured prefix: 24,626 characters (14,438 at 0.3.19).

Published to npm as 0.3.20 from tag v0.3.20; the package content is the release tree and this branch keeps its public documentation policy (archived changelogs, version history in GitHub Releases).

## NewMate 静默结算

NewMate 的 `components/newmate/lib/reply-format.js` 解析模型的 `reply:false`，`components/newmate/component.js` 写入完成回执并推进重复待办，`components/newmate/lib/wechat-channel.js` 据此结清微信入站请求。

## 2026-12-15 · CU 并行读取与窗口坐标

组件 agent-api/lib/loop.js 调度两路独立读取。computeruse/lib/desktop-actions.js 共用输入与回图逻辑，public-desktop.js 提供公共虚拟工具，mate-desktop.js 提供 NewMate 私有桌面能力。newmate/lib/agent-loop.js 按调用 ID 跟踪在途操作。
