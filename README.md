# Newmark2DSH

## 0.3.120 · 对话衔接与桌面反馈

NewMate 在初始化时读取全树标签名，按需检索记忆正文。后台压缩期间可以继续回答，压缩后按顺序接收记忆增删改。来自 DSH 的消息带内部回访地址。准用模型可选宿主支持的思考档位，连续按两次 Esc 可中断当前任务。

Windows 支持批量点击。桌面输入会将相应桌面的操作前后全屏图及时间标记提供给模型，使用前请检查屏幕中的敏感内容。虚拟桌面只采集对应虚拟桌面。

## 桌面操作与窗口截图

普通本地对话与 NewMate 共用虚拟桌面。插件内置实体桌面仅向 NewMate 开放。窗口输入传入 `window_handle` 和 `observe_after: true`，即可在同一次调用中获取反馈。若观察失败，只重试观察。

Windows 按目标窗口的 DPI 生成完整截图。返回的 `image_client_rect` 标出缩放后图片中的客户区。NewMate 同一轮可并行读取两个不同窗口，任一路空闲后接手下一项。输入和接管切换保持串行。Linux 需要 X11，macOS Space 与用户共享输入，仍待硬件验收。

## DeepSeek Harness 0.3

五个组件已在 0.3 系列预览版 的工具注册表验证。切换执行主机后，MemoryLab 仍可检索共享记忆，Agent API 和 NewMate 可查询状态，heartBeat 可查询活动与恢复目标。桌面输入、记忆写入和重启仍限本机。NewMate 优先使用宿主命令工具，缺失时提供本机命令退路，该退路不经过宿主沙箱与审批。

## NewMate

NewMate 挂载时按 pretoken 的 id 和通信工具的 name 增补首次交付的内置成员。新增成员默认启用，现有自定义条目、参数和整族停用状态保留。两份 JSON 的启停、参数与自动发送协议见 [NewMate 配置文档](https://github.com/positer/Newmark-Agent/tree/master/Newmark2DSH#桌宠短句和-pretoken-检查)。

### 桌宠短句和 pretoken 检查

NewMate 顶栏每 6 秒轮换一句短问候或项目近况。桌宠双击仍打开 NewMate。陪伴开启、桌面空闲且没有前台任务时，NewMate 用一轮小预算推理从相关记忆更新短句。每次成功更新后间隔至少一小时，结果只显示在顶栏。

在 `~/.Newmark/config/newmate-pretoken.json` 编辑 `checks`。每项写明唯一 `id`、共享 DSH 工具名 `tool` 和原样传给工具的 `arguments` 对象。例如：

```json
{
  "checks": [
    { "id": "workspace", "tool": "workspace_file_changes", "arguments": {} },
    { "id": "short_count", "tool": "shortMemory_size", "arguments": {} }
  ]
}
```

工具可由用户插件注册。下一次 NewMate 启动采集、上下文刷新或首轮推理前会识别文件变更。空数组关闭该组检查，文件缺失沿用内置工作区检查。配置中的工具会自动执行，适合用来读取状态；模型只收到有界结果。配置错误会在本轮提示中显示，并停止执行该配置。

用户聊天的通用工具来自当前 DSH 原生作用域。页面独立聊天使用共享目录，从 DSH 对话发起时使用原对话目录。PTC 对话保留 NewMate 限定工具，`run_code` 作为 DSH 传输入口。私有工具只随 NewMate 自己的一次调用进入 Agent API。上下文扫掠按宿主披露的模型总窗口 **80%** 触发，计入系统提示、工具声明及对话；模型未披露窗口时以 128k token 估算。

### 通信工具族

`~/.Newmark/config/newmate-communication.json` 的 `family` 固定为 `通信工具族`。默认提供 ClawBot 文本汇报和文件发送。模型主动外发前会判断消息是否值得发送，并显式调用该族工具。ClawBot 来信答复与到期待办仍走各自的回传流程。

扩展时可将模型侧名称映射到用户插件注册的 DSH 发送工具。以下示例使用已经注册的 `work_channel_send`：

```json
{
  "family": "通信工具族",
  "tools": [
    {
      "name": "newmate_comm_work_report",
      "tool": "work_channel_send",
      "description": "发送已确认的工作进展",
      "allowAutomatic": false,
      "schema": {
        "type": "object",
        "properties": { "text": { "type": "string", "maxLength": 400 } },
        "required": ["text"],
        "additionalProperties": false
      },
      "arguments": { "channel": "work" }
    }
  ]
}
```

- `schema` 是模型输入的 JSON Schema，支持对象、数组、字符串、数值、整数和布尔值，以及必填、枚举和常用长度/范围限制。对象需显式设置 `additionalProperties: false`。
- `arguments` 是配置者固定的后端参数。 `allowAutomatic` 默认关闭；开启后，主动轮仍遵守陪伴开关、静默和稍后提醒。内置 ClawBot 文本发给已绑定的用户，文件工具仅在受委托回合中提供。
- 下一轮读取新工具配置，配置变动后旧回合的发送定义会拒绝。空 `tools` 数组可停用模型通信发送，文件缺失时使用内置 ClawBot 定义。通信目标不能通过 pretoken 检查调用。

## NewMate 长期记忆

NewMate 按任务从 MemoryLab 的完整 Markdown 索引召回长期记忆。普通对话和定时委托最多预取 3 段、共 3,000 字符，并携带原文位置。后续可用 `memory_lab_query` 的 `rag` 模式继续检索。

**让 DeepSeek Harness 记住项目背景、完成桌面操作，并为你提供适时的日常陪伴。**

Newmark2DSH 将 Newmark 的持久记忆、桌面自动化与私人秘书式陪伴带入 **DeepSeek Harness（DSH）**。你可以把项目背景和长期偏好留在 MemoryLab，让 Agent 借助 ComputerUse 处理图形界面工作，由 NewMate 处理日常对话和定时待办；需要更新、重启后继续工作时，heartBeat 负责把已经登记的任务交回正确的对话。

所有组件随一个插件包交付，无需分别安装。五个开关让你按需启用功能，数据默认保存在 `~/.Newmark`。模型使用 DSH 已配置的供应商与插件中选定的授权模型，界面跟随宿主主题，NewMate 与 ComputerUse 共享桌宠。

[获取发布版本](https://github.com/positer/newmark2dsh/releases) · [npm 包](https://www.npmjs.com/package/newmark2dsh) · [项目结构](https://github.com/positer/newmark2dsh/blob/main/OVERVIEW.md) · [维护约定](https://github.com/positer/newmark2dsh/blob/main/taste.md)

**阅读导航：** [整体能力](#从一次聊天到持续的工作与陪伴) · [五个子组件](#五个子组件逐一认识) · [Dev / rDev](#dev-与-rdev按工作范围选择预设) · [快速开始](#快速开始) · [平台支持](#平台支持与验证范围) · [数据与协作](#本地数据与组件协作) · [项目结构](#项目结构与开发入口)

## 从一次聊天，到持续的工作与陪伴

想象你正在维护一个长期项目：MemoryLab 留下项目约定和研究线索，下一次需要时可按标签找回；Dev 在代码仓库里规划、实现并整理记录；ComputerUse 打开只能通过窗口操作的应用；NewMate 根据已有记忆回应你，也能在约定时间激活一轮对话或发送原文提醒。更新宿主前登记后续任务，heartBeat 会在新进程就绪后交接，让原对话在重启后收到已经登记的后续任务。

这些能力可以按需求组合使用：

| 组件 | 帮你完成什么 | 主要入口 |
| --- | --- | --- |
| **MemoryLab** | 长期树状记忆（用户画像、知识图谱）与短期到期列表（跨对话任务交接） | MemoryLab 侧栏、记忆工具 |
| **ComputerUse** | 操作虚拟桌面，在官方 CU 未激活时提供实体桌面回退，为 Windows 官方 CU 显示环绕特效 | 官方实验性 CU、插件 `computer_use` 与回退模式的 `screen_capture` |
| **Agent API** | 用统一接口发现工具、派发工具、调用授权模型完成一次 Agent 运行 | `agent_api_catalog`、`agent_api_tool`、`agent_api_send` |
| **NewMate** | 带记忆的对话、实时引导、低打扰主动联系与定时待办 | NewMate 侧栏、共享桌宠、对话工具、认证 MCP |
| **heartBeat** | 登记重启后任务，在宿主恢复后可靠交接并留下消费回执 | `heartbeat_after_restart`、`heartbeat_restart`、插件更新流程 |

另外随包提供 **Dev / rDev 两种 Agent 预设**。预设决定对话使用的工具组合，不计入五个组件开关。

## 五个子组件，逐一认识

### 🧠 MemoryLab：把值得记住的内容，变成可查找的知识

项目的命名约定、反复引用的理论推导、已经确定的个人偏好，都可以成为长期记忆。MemoryLab 用 Markdown 内容和标签关系组织这些信息，让 Agent 既能查到具体段落，也能了解一条记忆在知识图中的位置。用 `memory_lab_query` 的 `mode: "rag"` 取回相关 Markdown 段落、相对路径、字符偏移与标签父链，供回复引用。检索使用本地词项评分，无需嵌入服务。

- **两种记忆，分工写在每一条工具描述里。** MemoryLab 是长期、稳定、树状的持久记忆（标签父链构成知识图），适合用户画像与知识图谱；`shortMemory_*` 是扁平列表式的短期记忆，默认七天到期、过期行保留并标记，用于跨对话的临时任务交接。13 个记忆工具的描述都以各自那一句开头，模型读到一个工具就知道该写哪一边。
- **长期记忆与共享文件格式。** 默认使用 `~/.Newmark/Memory Lab`，包含索引、记忆正文、历史归档和操作记录，与 Newmark 用户库共用文件格式。可配置根目录。
- **可探索的标签图。** 总览展示知识关系，详细视图显示标签与关联记忆；支持搜索、拖动、缩放、选择和双向／父链／子树／直接四种关注方式。
- **按需检索。** 查询可限定结果数量和返回文本长度，支持读取记忆、获取根标签和子标签树，避免每次都把整座知识库塞进上下文。
- **可核对的更新。** 支持新建、追加和局部替换。修改前归档旧版本，用 `expectedUpdatedAt` 检查记忆是否已被其他操作更新，重建索引并回读核对后才报告完成。
- **标签整理。** 重建索引会规范化标签，重复重建得到一致的标签关系；标签审阅与应用工具帮助进一步整理关系，保留明确的修改记录。
- **短期记忆。** 默认七天到期，可指定到期时间。页面展示序号、存入与到期时间；过期内容灰显保留，召回返回最近十条并标注是否过期。它适合跨对话的临时任务交接（做到哪一步、下一步做什么），长期内容写 MemoryLab。

主要工具：`memory_lab_read`、`memory_lab_query`、`memory_lab_root_tags`、`memory_lab_subtag_tree`、`memory_lab_update`、`memory_lab_delete`、`memory_lab_reindex`、`memory_lab_tag_review`、`memory_lab_tag_apply`，以及 `shortMemory_add`、`shortMemory_recall`、`shortMemory_where`、`shortMemory_size`。

**一个例子：** 将“项目采用何种单位制、变量命名和误差定义”保存为带标签的记忆；下次讨论模型时按标签读取，并在结论变化后增量更新。NewMate 会自动取得完整标签树、全部短期记忆与工具组 schema 作为背景，具体长期正文仍按需查询。

### 🖥️ ComputerUse：官方桌面操作与插件虚拟桌面

- 旧版 DSH 或官方 CU 未启用时，插件提供原有实体桌面操作和 `screen_capture`。启用 DSH「插件 → 更多 → 实验性 → 计算机操作」后，官方工具处理实体桌面，插件 CU 仅操作显式启动的虚拟桌面。Windows 上，Newmark2DSH 会为官方操作同步显示原生动态环绕边框，包括插件虚拟桌面功能关闭时。
- 使用 Newmark2DSH 操作虚拟桌面时，先调用 `computer_use` 的 `takeover_start`，指定 `mouse_mode: "virtual"`。Windows / Linux 指定 `desktop: "hidden"`，macOS 指定 `desktop: "space"` 并传入该 Space 的窗口句柄。用 `app_observe` 查看窗口，完成后调用 `takeover_stop`。
- 虚拟桌面由发起会话持有。Windows 隐藏桌面和 Linux Xvfb 提供各自的隔离环境。macOS Space 绑定指定窗口，仍共享系统输入。


### 🔌 Agent API：把模型和工具，接到同一套调用接口

Agent API 是组件间复用模型与工具能力的桥梁。NewMate 的推理也通过这条入口完成，因此它沿用 DSH 的模型解析、请求准备与标准流回复处理。

- **先发现，再调用。** `agent_api_catalog` 列出调用环境中的工具，`agent_api_tool` 派发具体工具，`agent_api_send` 发起带步骤与超时限制的 Agent 运行。
- **明确模型身份。** 按供应商与模型成对选择，同名模型保持隔离，复用宿主公开适配层；配置页可选择允许插件使用的模型。
- **按任务提供工具。** 运行可配置允许／拒绝列表、工作目录和结构化输出，回执说明哪些工具可见、哪些可从当前入口执行。
- **视觉输入。** 对支持图像的模型，将图像接入宿主附件结构；完整 ComputerUse 捕获可进入视觉上下文，仅有稀疏观察结果时，仍需完整采集才能取得图像。
- **统一结果与错误。** 保留完整 JSON，返回 `ok`、`exit`、错误分类及调用范围等信息，方便调用方判断成功、拒绝或失败。
- **有界恢复。** 对尚未交付可用内容的特定传输故障进行有限重试；已经返回工具调用的失败流不自动重发，避免重复执行。

**一个例子：** 让一次独立运行读取指定记忆并返回结构化判断；调用方可核对所用模型、执行步骤和结果。PTC 模式下，对话可见的工具与 Agent API 能直接派发的工具可能不同，工具目录会说明这一区别。工具名单不能替代会话权限和操作系统沙箱。

### 🐾 NewMate：带着记忆，在合适的时候出现

NewMate 是一位亲近、务实的私人秘书式 Agent。它拥有独立聊天入口、持久任务队列和共享桌宠，可以回应你，也可以根据可信的新内容低频主动联系。

**日常对话**

- 初始化上下文一次给全：人格 prompt、完整 MemoryLab 标签树（全部标签与每个记忆节点的名称/所属标签，不含正文）、全部短期记忆（每行带到期标记）与本轮工具组 schema；工具组按当前注册表暴露只读对齐，缺失项显式列出，兼容插件提供的工具。每次推理前检查是否需要更新，记忆正文仍按需读取。
- 当前轮运行时可以继续补充要求，输入作为实时引导在模型／工具边界生效；用户工作优先于后台任务。
- 支持只读历史与关注保护，结合阅读、草稿、输入和任务状态决定是否适合自动换新对话，旧记录保留。
- 回复中的真实文件链接在 NewMate 侧栏调用 DSH 已注册的原生预览；无法预览时定位到文件管理器。
- 打开 NewMate 聊天或从设置返回时直接显示最新消息。向上翻阅后，接收新消息或加载更早记录会保留当前阅读位置。
- 自包含 HTML 可在回复中展开交互，也可查看或复制源码。卡片默认收起，展开时创建隔离预览。收起会卸载预览并停止页面脚本与动画，再次展开会重新加载交互页面。

**低打扰陪伴**

- 提供主动开关、安静／适中／活跃频率、静默时段与暂停设置。输入、阅读、宿主工作、CU 忙碌等状态会延后后台激活。
- 有可信且有用的新内容才主动发信，通常保持简短；没有合适内容就安静，连续未回应会逐步降低打扰频率。
- 新消息通过共享桌宠气泡提示，完整正文留在聊天；主动消息不自动弹出主窗口。双击桌宠或点击消息可进入 NewMate。
- 桌宠沿用浅色／深色／系统主题，支持大小配置与右键设置入口；退出陪伴释放陪伴的所有权，CU 可继续使用共享桌宠。
- 可显式指定目录做浅层文件变化观察，默认不启用；根据变化标记，在次数和范围限制内判断是否需要回应，文件事件可能合并或遗漏。

**定时待办 toDoList**

页面、任意 DSH 对话、NewMate 和认证 MCP 都可以创建、查询或取消待办。每项保存明确的激活时间（含时区）和内容，有两种到期方式：

| 方式 | 到期后的行为 | 适合的需求 |
| --- | --- | --- |
| `conversation`（新待办默认） | 在关注保护允许时，以原生记忆和已有上下文运行一轮 NewMate | “明天九点，结合已有计划帮我梳理今天要推进的事情” |
| `reminder` | 投递保存的原文，不额外调用模型 | “明天九点提醒我提交材料” |

待办复用静默、暂停、输入与阅读保护，陪伴关闭时等待开启，所以**到期表示最早可激活时间，不保证精确到秒送达**。稳定任务身份和消息回执用于防止重启后重复激活或提醒；失败和运行中崩溃不会自动重试，已有旧提醒保留原语义。

主要工具：`newmate_chat`、`newmate_task_status`、`newmate_memory_context`、`newmate_state`、`newmate_message`、`newmate_todo_add`、`newmate_todo_list`、`newmate_todo_cancel`、`newmate_mcp_info`。有宿主绑定的原对话时，`newmate_task` 可把具体后续任务交回该对话；模型参数不能另选目标。

NewMate 可以读取、新建和增量更新可信记忆、整理标签及添加短期记忆。用户明确请求时，可以使用官方实体桌面 CU 或插件虚拟桌面 CU。主动检查轮次没有桌面操作工具。

### 💓 heartBeat：让一次重启，有明确的交接点

heartBeat 负责持久化重启后任务与消费回执，也为插件更新流程提供宿主重启入口。

- **先登记后续任务。** `heartbeat_after_restart` 仅绑定调用它的当前 DSH 对话，目标身份从宿主取得。
- **等待新宿主就绪。** `heartbeat_restart` 发起全局重启，辅助程序核对新进程身份与路径后再交接登记任务。
- **投递需要持久化确认。** 任务交接会等待宿主确认消息已持久保存，并以固定消息身份核对恢复状态；失败保留任务和错误。
- **消费后不再重放。** 成功交接时移除可执行任务载荷，仅保留永久消费回执。交给 NewMate 表示其队列已接受，模型完成状态仍需查询。

**一个例子：** 更新插件前登记“重启后核对新版本并继续当前工作”；宿主恢复后，任务交回原对话。当前自动全局重启面向官方 **Windows DSH Desktop**，其他平台的自动重启尚未提供同等支持。

## Dev 与 rDev：按工作范围选择预设

两种预设都采用 **PTC 工具呈现**（`run_code` 与生成的工具 SDK），并要求先读取项目文档、完成后更新说明与归档，适合需要长期管理的软件与研究项目。

| 预设 | 共同能力 | 区别 |
| --- | --- | --- |
| **Dev** | 项目文件、命令、搜索、技能、规划、任务与子 Agent 等工具 | 额外提供 DSH 运行时组合检查、组合开发技能，以及有 profile 上下文时的插件管理 |
| **rDev** | 同一套项目工作工具与文档协议 | 去掉运行时组合检查、额外组合技能目录，禁用插件管理 |

在 DSH 对话的预设选择器中选用。插件配置页只管理组件与插件偏好，不提供 Dev 预设开关。rDev 缩小工具组合；实际文件权限、沙箱和审批仍由宿主会话决定。

## 快速开始

1. 在 DSH 配置好模型供应商，确认所选模型可用。
2. 通过 DSH 插件管理器安装 **`newmark2dsh@<version>`**。使用明确版本可避免宿主新发布包等待策略选中较旧版本。
3. 打开 **Newmark Core** 配置页，选择允许插件使用的供应商／模型，并开启需要的组件。
4. 从侧栏打开 **MemoryLab** 维护记忆，或打开 **NewMate** 开始聊天；需要桌宠陪伴时，再开启陪伴设置；桌面操作则通过 `computer_use` 发起。
5. 更换已经加载的后端或原生代码后重启宿主；官方 Windows 容器可使用启用的 heartBeat 完成交接。

五个组件分别可以启停，但组合能力有依赖：**NewMate 推理需要 Agent API，原生记忆背景需要 MemoryLab；桌宠功能复用 ComputerUse 的原生实现；自动更新重启需要 heartBeat。** 停用组件会释放对应入口、工具与运行资源，持久用户数据保留。

对话中的首次体验可以从这三件事开始：

> “请把这个项目已经确定的命名约定保存到 MemoryLab。”
>
> “先观察目标应用，告诉我当前窗口里有什么。”
>
> “明天上午九点提醒我提交材料，只发送原文提醒。”

外部 Agent 接入 NewMate 时，调用 `newmate_mcp_info` 获取 MCP 路径与本地凭证文件位置。使用宿主实际 HTTP 地址加 `/newmark-newmate/mcp`，通过 Bearer 凭证访问，并满足宿主自身鉴权。凭证应留在本地受保护环境。

## 平台支持与验证范围

| 平台 | 当前桌面路径 | 已有验证与使用前提 |
| --- | --- | --- |
| **Windows** | 官方实体桌面、插件隐藏桌面、环绕特效与共享桌宠；官方容器自动重启 | 已在官方 Windows DSH 安装并核对包内容，通过完整验收及原生预览、菜单、待办、MCP、重启恢复检查；原生辅助程序使用系统 .NET Framework 编译并按源码缓存 |
| **macOS · Apple Silicon** | 像素／AX 双通道、用户准备的 Mission Control Space、共享桌宠 | macOS 14／15／26 ARM 云端原生与网页矩阵、真实双 Space 夹具及 1x／2x 渲染检查；按所用通道授予 Accessibility／屏幕采集权限 |
| **Linux / WSLg · X11** | 真实 X11 应用观察与输入、带认证的 Xvfb 隔离会话、Qt 桌宠及呈现映射 | 已有 X11／WSLg 路径验证；依赖 Xvfb、xauth、Openbox、xdotool、wmctrl、Python Xlib／PIL／PyQt5；WSLg 路径针对 Linux GUI 应用，原生 Wayland 控制尚不支持 |

Mac 云端夹具验证不等于官方 Mac DSH 整机安装、实体键鼠时序、多屏／全屏组合或最低硬件性能验收；Space 也不提供完整输入隔离。跨平台保持相近的包边、桌宠比例与主题风格，原生菜单和物理像素表现会随平台与 DPI 变化。

[Mac 原生／网页矩阵](https://github.com/positer/newmark2dsh/actions/runs/38394193819) · [Mission Control 双 Space 矩阵](https://github.com/positer/newmark2dsh/actions/runs/38395064819) · [Mac 验收边界](https://github.com/positer/newmark2dsh/blob/main/MACOS-CANDIDATE.md)

## 本地数据与组件协作

默认数据根目录是 `~/.Newmark`。MemoryLab 长期与短期记忆、NewMate 状态和持久任务在这套用户库中保存；用户可以配置根目录。模型请求经 DSH 已配置的供应商发出，使用哪家模型由授权选择决定。

```mermaid
flowchart LR
    User[用户与 DSH 对话] --> ML[MemoryLab · 记忆与标签]
    User --> CU[ComputerUse · 观察与操作]
    User --> NM[NewMate · 对话与待办]
    NM --> ML
    NM --> API[Agent API · 授权模型与工具]
    CU --> Pet[共享桌宠 · 状态与预览]
    NM --> Pet
    User --> HB[heartBeat · 重启后交接]
    HB --> Resume[原对话或 NewMate 持久队列]
```

图中箭头表示能力协作关系。NewMate 与 CU 共享桌宠，但陪伴消息、CU 接管租约与各自启停状态分别管理。开启陪伴不等于给 NewMate 开放整台电脑操作权限。

## 项目结构与开发入口

公开 GitHub 仓库以可交付插件包为根目录：

```text
newmark2dsh/
├── index.js / client.js       宿主组合与网页界面
├── cordis.patch.yml           Core 装配及 Dev / rDev 预设
├── components/
│   ├── memorylab/             长短期记忆、索引、标签与工具
│   ├── computeruse/           平台自动化、原生桌宠与窗口呈现
│   ├── agent-api/             模型接入、Agent 运行与工具派发
│   ├── newmate/               聊天、关注保护、待办、MCP 与持久队列
│   └── heartbeat/             重启任务、交接和消费回执
├── lib/                       用户根目录、模型选择、状态与更新等公共模块
├── locale/                    界面本地化
├── docs/                      公开技术说明
├── scripts/                   发布检查与专项验证
├── .github/workflows/         CI 与发布流程
└── README.md / OVERVIEW.md / taste.md
```

开发工作区中，这个插件包位于 `Newmark2DSH/packages/newmark-core/`，专项脚本与时间戳归档位于 `Newmark2DSH/scripts/` 和 `Newmark2DSH/archive/`。本地用户配置、会话、凭证及开发档案不属于公开包。

在公开仓库根目录可运行发布结构检查：

```sh
node scripts/check-release-bundle.mjs .
```

此检查核对五组件自包含装配，平台原生行为和真实模型运行需执行各自专项验证。更多文件职责见 [OVERVIEW.md](https://github.com/positer/newmark2dsh/blob/main/OVERVIEW.md)，后续文档与实现遵循 [taste.md](https://github.com/positer/newmark2dsh/blob/main/taste.md)。

## 当前版本与更新

历史验收与版本变化见 [GitHub Releases](https://github.com/positer/newmark2dsh/releases)。

README 按当前功能维护；公开版本历史集中保存在 GitHub Releases，历史 CHANGELOG 留在本地归档中。文档更新不代表重新发布 npm 包或改变已经安装的版本。

## 许可与反馈

项目采用 [LICENSE](https://github.com/positer/newmark2dsh/blob/main/LICENSE) 中的专有许可条款。源码、文档、品牌与项目资产的使用及再分发须取得条款要求的授权；第三方依赖遵循各自许可。

欢迎通过 [GitHub Issues](https://github.com/positer/newmark2dsh/issues) 提交建议与可复现问题。报告时附上插件版本、DSH 版本、系统与复现步骤，分享日志前去除凭证、私人记忆和用户文件内容。

## NewMate 静默回复

NewMate 可在确认、致谢或主动检查没有新进展时自行判断并静默完成。聊天和委托待办照常结算，静默结果不会生成桌宠气泡或转发到微信 ClawBot。
