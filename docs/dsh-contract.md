# DSH 上游契约与兼容策略

[English](dsh-contract.en.md) | [简体中文](dsh-contract.md)

本文件及英文版记录 DSH 的支持版本、协议差异和安装默认。以代码中的 `SUPPORTED_DSH_VERSIONS`、版本化 Adapter、`LATEST_PUBLISHED_DSH_VERSION` 及脱敏契约 fixture 为准，不能凭版本号相近推断兼容。能力状态见[能力矩阵](capability-matrix.md)，测试与发布检查见[质量流程](quality.md)。

## 阅读方式

先找到目标版本行，再核对 Adapter、固定源码和本次改动实际使用的接口；保留相邻版本拒绝及历史回归。版本表和安装默认按下文代码常量维护，能力状态在矩阵中维护。检查上游新发布时，另行查询 npm 远端标签。

分层要求见[架构](architecture.md)，隔离运行方法见[测试指南](quality.md#isolated-native-dsh)。翻译或修改契约时保留准确的字段名、版本身份和源码哈希。

## 上游来源与安装默认

本仓库记录的最新发布包为 `@deepseek-ai/dsh@0.4.1-alpha.1`，扩展引导安装默认包为 `@deepseek-ai/dsh@0.4.0-rc.2`。两个值分别由 `LATEST_PUBLISHED_DSH_VERSION` 和 `DEFAULT_INSTALL_DSH_VERSION` 维护。引导安装使用精确版本，不跟随 npm 的 `latest` 标签。

安装和更新检查所选包的 Node 版本要求，并验证 npm 全局启动器报告的精确版本，独立于用户配置和 PATH 中的运行时。启动器验证失败时，可在设置中重装该包。隔离运行方法见[质量流程](quality.md)，验收状态见[能力矩阵](capability-matrix.md)。

历史 Host API 的固定基线是提交 [`47f943859bef60e4160492346772ded9b24f765a`](https://github.com/deepseek-ai/deepseek-harness/tree/47f943859bef60e4160492346772ded9b24f765a)：[RPC map](https://github.com/deepseek-ai/deepseek-harness/blob/47f943859bef60e4160492346772ded9b24f765a/packages/host/apiproxy/src/api/rpc-map.ts)、[events](https://github.com/deepseek-ai/deepseek-harness/blob/47f943859bef60e4160492346772ded9b24f765a/packages/host/apiproxy/src/api/events.ts)、[tool catalog](https://github.com/deepseek-ai/deepseek-harness/tree/47f943859bef60e4160492346772ded9b24f765a/packages/core/tools)。它只证明该 Host API 家族；较新的 Connection/Gateway、typed Remote 和 Session Controller 必须从**目标版本自己的 tag/commit 和实际存在的接口文件**核对。尤其 `0.1.5-rc.2` 与 `0.1.5-rc.3` 的 wire 比较不能引用上述已不存在的旧 RPC 文件；两者被适配器消费的 Session Controller、typed Remote、Connection/Gateway 与工具运行时源码相同，仍保留各自精确身份。

## 版本身份与 wire 家族

以下每个精确身份都有独立入口；同一格中的多个版本按顺序对应列出的 Adapter。源码入口不等于 npm 包可用，也不等于完成 live smoke。

| DSH 版本                                                                            | Adapter                                         | 必须保留的边界                                                                                                                                                        |
| ----------------------------------------------------------------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `0.0.1-rc.1`, `0.0.1-rc.2`                                                          | `legacy01`, `legacy02`                          | 旧 unary `command.*`/Host frame；后者另有 `session/tasks`、`host/remote-event` 和已声明的时区字段                                                                     |
| `0.0.1-rc.5`, `0.1.0-rc.2`, `0.1.0-rc.3`                                            | `legacy05`, `rc02`, `rc03`                      | 各自精确身份，复用已核对的 rc.6 Host wire                                                                                                                             |
| `0.1.0-rc.6`, `0.1.0-rc.7`, `0.1.0-rc.8`                                            | `rc6`, `rc7`, `rc8`                             | Host 基线；rc.8 增加 home、图片限制、中断回复和 Agent Teams 事件                                                                                                      |
| `0.1.1-rc.1`, `0.1.1-rc.2`                                                          | `rc11`, `rc12`                                  | 沿用 Host 家族；rc.2 不发送已移除的空白会话复用字段                                                                                                                   |
| `0.1.2-alpha.1`, `0.1.2-alpha.2`, `0.1.2-alpha.3`, `0.1.2-alpha.4`, `0.1.2-alpha.5` | `alpha`, `alpha2`, `alpha3`, `alpha4`, `alpha5` | `/api`、Cookie、`remote.mux`、Session v0；各版错误/事件形状独立核对；alpha.1 仅源码入口                                                                               |
| `0.1.2-rc.1`                                                                        | `rc13`                                          | 仍使用 alpha.5 的 Session v0 packed history，不因 rc 名称继承 Session v2                                                                                              |
| `0.1.3-alpha.1`, `0.1.3-alpha.2`                                                    | `alpha13`, `alpha132`                           | Session v2；仅后者向 `subagent.prompt` 发送必填 `delivery`；alpha.1 仅源码入口                                                                                        |
| `0.1.5-alpha.1`, `0.1.5-alpha.2`                                                    | `alpha151`, `alpha152`                          | Session v3；后者增加交付物与父会话 Subagent 目录                                                                                                                      |
| `0.1.5-rc.1`, `0.1.5-rc.2`, `0.1.5-rc.3`                                            | `rc151`, `rc152`, `rc153`                       | v3 各自精确身份；反馈、交付物边界按目标 tag 启用；rc.3 沿已核对的 rc.2 wire                                                                                           |
| `0.1.6-alpha.1`, `0.1.6-alpha.2`                                                    | `alpha161`, `alpha162`                          | v3；alpha.2 把 control 队列基线改成 Inbox projection，并映射 `session/writer-held`                                                                                    |
| `0.1.7-alpha.1`, `0.1.7-alpha.2`                                                    | `alpha171`, `alpha172`                          | Session V4、projection-only control、pinned Workspace、独立 Job Controller；alpha.2 增加 turn-window 和工具内容投影                                                   |
| `0.1.7-rc.1`, `0.1.7-rc.2`                                                          | `rc171`, `rc172`                                | V4 与 Job Controller；rc.2 的 preset registry、Schedule 等只在其精确入口启用；rc.2 是源码适配，不能宣称已完成真实运行                                                 |
| `0.2.0-rc.1`                                                                        | `rc201`                                         | 复用已核对的 rc.2 Gateway/Session V4 wire；保留失败工具结果恢复与 Schedule 缺失能力映射；仅精确身份，不作为未知版本回退                                               |
| `0.2.0-rc.2`                                                                        | `rc202`                                         | 保留 rc.1 的精确契约，新增 timed `userQuestions/answer` 与 `userQuestions/attachWait`、`userQuestions` 会话投影及结构化迟到答复；非幂等 answer 不重试；仅精确身份     |
| `0.2.1-alpha.1`                                                                     | `alpha211`                                      | 独立 V4 codec 与 catalog v0/v1、projection 子代理目录；保留 timed question，新增 Schedule 子代理拒绝、账号失败归一与插件实际安装版本；仅精确身份                      |
| `0.2.1-alpha.2`                                                                     | `alpha212`                                      | 独立 V4 格式库与工作目录事件、external 子代理目录、迁移状态和禁止隐式迁移的 fork；官方按需插件目录与精确安装；仅精确身份                                              |
| `0.2.1-alpha.3`                                                                     | `alpha213`                                      | Workspace replace 基线、Gateway 错误与插件 restartReason；仅精确身份                                                                                                  |
| `0.2.1-alpha.4`                                                                     | `alpha214`                                      | 继承已核对 wire，增加插件 already-installed 业务错误；仅精确身份                                                                                                      |
| `0.2.1-alpha.5`                                                                     | `alpha215`                                      | 账号奖励通知标题与可选显示字段；任意 JSON 元数据留在 Host；仅精确身份                                                                                                 |
| `0.2.1-rc.1`                                                                        | `rc211`                                         | 独立入口，复用已核对 alpha.5 消费契约；不作为未知版本回退                                                                                                             |
| `0.2.1-rc.2`                                                                        | `rc212`                                         | 独立入口，复用已核对 rc.1 消费契约；动态承接 Search / Fetch 设置；不作为未知版本回退                                                                                  |
| `0.2.1-rc.3`                                                                        | `rc213`                                         | 独立精确入口；按预设复用空白草稿，动态承接官方模型目录与 listing 设置；不作为未知版本回退                                                                             |
| `0.2.1-rc.4`                                                                        | `rc214`                                         | 独立精确身份；消费的 rc.3 契约不变，不参与未知版本回退。                                                                                                              |
| `0.2.1-rc.5`                                                                        | `rc215`                                         | 独立精确 rc.4 wire；聊天隐藏开头的思考签名，原始历史不改写；不参与未知版本回退。                                                                                      |
| `0.2.2-alpha.2`                                                                     | `alpha222`                                      | 精确 V4 codec；显式激活实时会话、保留本地会话归属的完整图片引用读取、阻塞授权选项、模型失效通知与平台拒绝；不参与未知版本回退。                                       |
| `0.2.2-alpha.3`                                                                     | `alpha223`                                      | 批量 control 投影；原生 Host 定时任务、RRULE、工作区目标授权及修订编辑；精确身份，不参与未知版本回退。                                                                |
| `0.2.2-rc.1`                                                                        | `rc221`                                         | 独立精确身份，沿用 alpha.3 wire；批量控制投影、Host 原生任务及受限图片读取；不参与未知版本回退。                                                                      |
| `0.2.2-rc.2`                                                                        | `rc222`                                         | 独立精确发行版：子代理名称、继续执行/Team 校验、账号通知与插件安装目标校验；不参与未知版本回退。                                                                      |
| `0.2.2-rc.3`                                                                        | `rc223`                                         | 独立精确 rc.2 wire；发现可选导入插件，读取导入的 V4 会话与 ZIP 缺失附件清单。                                                                                         |
| `0.2.2-rc.4`                                                                        | `rc224`                                         | 独立精确 rc.3 wire；保留已计费 attempt 用量，并将 `assistant/attempt` 与 `turn/end` 的 `CONTENT_REFUSED` 拒答投影到时间线。                                           |
| `0.2.2-rc.5`                                                                        | `rc225`                                         | 独立精确 rc.4 wire；承接缺省 `web.searchProvider` 的按模型路由配置，并脱敏 `web/deepseek-search-llm-request` 日志记录。                                               |
| `0.2.3-alpha.1`                                                                     | `alpha231`                                      | 精确 Session V4；支持 Host 的 `workspace-root/change`，将旧工作目录记录及动作卡决策保留为序号。                                                                       |
| `0.2.3-alpha.2`                                                                     | `alpha232`                                      | 精确继承 `alpha231` 的 Web Host 与 Session V4 契约；官方 npm 包可启动，Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                        |
| `0.2.3-alpha.3`                                                                     | `alpha233`                                      | 精确支持 V4 侧会话头及普通会话目录过滤。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                                                       |
| `0.2.3-alpha.4`                                                                     | `alpha234`                                      | 精确支持 Host 模型与桌面文件 Remote 的新命名空间，沿用 Session V4。                                                                                                   |
| `0.3.0-alpha.1`                                                                     | `alpha301`                                      | 精确支持 Session V4 `rewind` 来源、`workspace-root/change` `host` 元数据、成对 `remember` 阻塞授权与 `agentPresetSelectable`。Node 要求为 `^24.22.3 \|\| >=26.13.1`。 |
| `0.3.0-rc.1`                                                                        | `rc301`                                         | 精确沿用 `alpha301` 的 Gateway、Session V4、Host Remote、预设与成对阻塞授权契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                              |
| `0.3.0-rc.2`                                                                        | `rc302`                                         | 精确沿用 `rc301` 的 Gateway、Session V4、Host Remote、预设与成对阻塞授权契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                 |
| `0.3.0-rc.3`                                                                        | `rc303`                                         | 精确沿用 `rc302` 的 Gateway、Session V4、Host Remote、预设与成对阻塞授权契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                 |
| `0.3.0-rc.4`                                                                        | `rc304`                                         | 精确沿用 `rc302` 的 Gateway、Session V4、Host Remote、预设与成对阻塞授权契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                 |
| `0.3.0-rc.5`                                                                        | `rc305`                                         | 精确沿用 `rc302` 的 Gateway、Session V4、Host Remote、预设与成对阻塞授权契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                 |
| `0.4.0-alpha.1`                                                                     | `alpha401`                                      | 会话历史改用 `session/events`，适配工作区环境与项目定时任务。 Node `^24.22.3 \|\| >=26.13.1`                                                                          |
| `0.4.0-alpha.2`                                                                     | `alpha402`                                      | 会话内容搜索由 `session/search` 改为 `session/searchStream`。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                                  |
| `0.4.0-alpha.3`                                                                     | `alpha403`                                      | 沿用 `alpha402` 的流式搜索与 Session V4 历史契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                                             |
| `0.4.0-rc.1`                                                                        | `rc401`                                         | 沿用 `alpha402` 的流式搜索与 Session V4 历史契约。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                                             |
| `0.4.0-rc.2`                                                                        | `rc402`                                         | 引导安装默认版本。沿用流式搜索和 Session V4 历史；账户通知走 `account`。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                       |
| `0.4.1-alpha.1`                                                                     | `alpha411`                                      | 最新记录版本。账户通知迁至 `accountNotifications`；新增准入状态和安装目录保护。Node 要求为 `^24.22.3 \|\| >=26.13.1`。                                                |

`0.1.7-rc.2` 的固定源码是 [tag `dsh-v0.1.7-rc.2`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.1.7-rc.2)，提交 `477b4f420553e8a52c2fbccc464d7561b239c443`。其他新增版本也必须在 fixture 注明 tag、commit、文件和类型；版本身份、schema、错误词汇、启动参数与能力声明一起核对。

`0.2.0-rc.1` 的固定来源是 [tag `dsh-v0.2.0-rc.1`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.0-rc.1)，提交 `4878cdabd87d4041bdaff61d04c966883b9fd07a`。从预适配提交 `21638c56315ae6a2b552d6091945d3144c9af32e` 到该发布提交，Adapter 消费的 Gateway、Connection、Session、Workspace、Job、Account、Schedule、Plugin Manager、CLI 参数及工具恢复源码未变；Workspace 默认目录的原生命令改为隐藏窗口，Web profile 新增会话日志设置 UI 与遥测超时配置，均不改变此处的 Remote wire。`rc201` 保留独立精确入口，不接受旧的临时 master 版本提示。

`0.2.0-rc.2` 的固定来源是 [tag `dsh-v0.2.0-rc.2`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.0-rc.2)，提交 `639ed015397290b3745d163aafe02ffee4aa3f84`。相对 rc.1，Gateway、Session V4、Workspace、Job、Schedule、Account 和 Plugin Manager 的既有接口保持不变；`packages/api/remotes/src/client/index.ts` 新挂载 `dsh-user-questions`。其 wire descriptor 把首个 Agent 参数命名为 `agentId`，值沿用所属 Session ID；rc.2 Adapter 只在 Remote 边界把 Host 校验过的 `sessionId` 映射为 `agentId`。`userQuestions/attachWait` 是可取消流，只发一次 Host 剩余时长；打开 UI claim 暂停原截止时间，关闭/卸载后释放。`userQuestions/answer` 仅接受 `continued` 问题，把完整答案批次作为 `user-question-reply` 消息排入 Inbox；已排队答复必须显示只读，直到 Inbox 接纳或丢弃。Session projection 从 timed `ask_user_question` 的结构化请求/结果恢复 `active` 与 `settled`，legacy tool schema 不投影为 timed question。

新工具模式仍由 DSH 的 `tool-ask-user` 插件配置启用，扩展不替用户切换 Preset。参数 `timeout: -1` 虽使用同一工具 schema，但属于无限等待，不携带 timed wait claim；UI 是否启动倒计时只依据 question event 中的 `wait.timed`。`rc202` 独立继承 `rc201`，不用于未知版本回退。

`0.2.1-alpha.1` 的固定来源是 [tag `dsh-v0.2.1-alpha.1`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.1-alpha.1)，提交 `5badb15009ae1756c3afe0ae0cef1faafc290ccc`。`alpha211` 独立继承 `rc202`，仅接受完整精确身份，不作为未知版本回退。核对目标提交的 Connection/Gateway、typed Remote、Session V4/history/control、Workspace、Job、userQuestions 和工具目录后，既有请求/事件形状保持可复用；Session list 的时间片和上传 receipt 的 Session 实例隔离是上游内部实现变化。web CLI 新增 `--public-url`，受管启动仍使用已验证的 loopback/port/`--no-open` 参数。

目标版本的增量保留在 `versions/alpha211/`：

- [Schedule 类型与 Remote](https://github.com/deepseek-ai/deepseek-harness/blob/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/schedule/schedule/src/types.ts)新增非变更 `subagent_session` 拒绝；仅 alpha211 的 update mapper 接纳并投影为 Domain/严格协议/本地化 UI 错误，旧入口仍拒绝未知形状。web profile 直接挂载服务，`standard`、`cordis`、`ptc` Preset 挂载 `tool-schedule`；旧可选 Schedule bundle 已删除。工具创建仍由 DSH 执行，扩展不调用未声明的 create Remote。
- [账号失败类型](https://github.com/deepseek-ai/deepseek-harness/blob/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/credentials/deepseek-account/src/types.ts)新增 `no-response`；版本内将它归一为 Domain 的 `network`，unary 和 watch 共用同一校验，其他未知失败仍为协议错误，授权 URL 继续只交 Host。
- [Plugin Manager 类型](https://github.com/deepseek-ai/deepseek-harness/blob/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/boot/plugin-manager/src/types.ts)新增实际安装清单 `version` 与 bundle `source`。安装和同 ID 恢复仅投影经过验证的 SemVer 版本；Webview 保留版本并展示实际安装值。`source` 可以含绝对路径或私有 URL，始终留在 Host，严格协议拒绝该字段；不因新增字段重试安装。
- [结构化工具参数流](https://github.com/deepseek-ai/deepseek-harness/blob/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/client/ui-tool/src/client/tool/models/tool-call-model.ts)增加生成期预览。alpha211 入口按 Session/attempt/call 增量读取 typed `tool-call-delta`，只投影有界说明、完整文件路径和解码字符数；独立 `tool.preparing` 不占用持久游标，不触发文件变更或 Schedule 完成判定。Host 只发布所属工作区的相对路径，正文不跨协议；畸形 JSON 清空预览，重连、重试、中断和回合结束移除旧预览，持久调用替换预览。旧版本的流归一行为不变。

- Plugin Creator 快捷入口只在实时 roster 提供健康 `cordis` 时可用；从插件页关闭设置并创建空 Creator 会话，失败保留 Composer 草稿，不发送初始化消息。来源为目标 `ui-agent-preset/CreatePluginMenuItem.tsx` 及 workspace draft 初始化；不额外套用旧模式管理页的 Developer Tools 门槛。
- 可选 [Claude Code mods](https://github.com/deepseek-ai/deepseek-harness/tree/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/experimental/claude-code-mods) 仅 alpha211 暴露独立 `modsBand` port。固定 `claudeCodeMods/watchBand` 和 `pressBand` 使用 `{agentId}` 与 generation/actionId；读取采用有界长轮询，退出会话、超时和关闭 backend 释放订阅。不可用服务隐藏，协议/业务错误保留；Webview 仅接收有界 Box/Text/Button DTO，无任意 Remote、原始 props、HTML/CSS、地址、Cookie、PID 或路径。执行仅接受该会话当前已公告的可用按钮，过期/并发拒绝，未知执行结果不自动重试。
- [Inspector](https://github.com/deepseek-ai/deepseek-harness/tree/5badb15009ae1756c3afe0ae0cef1faafc290ccc/packages/experimental/inspector) 发现先访问已认证 bootstrap，再访问它明确公告的 numeric loopback Worker；禁止重定向和端口扫描，Worker 不接收主 Cookie 或 ingest token。仅接受固定 Worker 身份、唯一 Host target 与精确 CDP/frontend 路径。DevTools URI 只留在 Host，原生打开与复制只由用户操作触发，Webview 接收可用性和动作结果。会话检查器本地展示事件/节点的 allowlist 元数据、类型过滤、分页、权威 sequence 匹配、聚合行拾取与虚拟列表定位；原始日志、模型/工具正文及内部对象不跨安全边界。
- captured Markdown 文件在现有用户触发的 Host 脱敏预览内显示 frontmatter 字段和安全 Markdown。只识别完整前导 YAML mapping；保留数字拼写、集合/alias 源文本，不展开 alias，限制源码、字段、AST 节点与深度；畸形值回退文本。统计明细使用既有权威时间/usage 分桶，不生成缺失的缓存或 total 值。

这些入口遵循 VS Code 宿主安全边界，不复制上游桌面布局或原始诊断对象。mods 与 Inspector 是可选插件，不是标准后端必需服务。各项适配及现场缺口见 [能力矩阵](capability-matrix.md)。

脱敏增量 fixture 与精确探测/错误/取消/释放测试见 `alpha211-*-contract.spec.ts`、`alpha211-mods-band.spec.ts` 和 `alpha211-inspector.spec.ts`；`tests/alpha211-feature-projection.spec.ts` 与 Extension composition 规格覆盖 Adapter→Application→Host→严格协议，Webview 规格覆盖最终动作、安装恢复、解析与长列表。隔离真实包 smoke 与 `tests/live-dsh/alpha211-surfaces.spec.ts` 已验证精确入口、Session/Workspace、timed question 的未知 call 与空 wait 路由、默认 Schedule/Plugin Manager 目录、账号空状态/watch、Creator roster 和未挂载可选服务。`alpha211-optional-surfaces.spec.ts` 在精确发布实验包的隔离 overlay 下验证实际 Inspector bootstrap/Worker、mods 读取/按钮执行/取消/过期拒绝及两个端口释放；测试专用 mod 不使用模型或工具。本机 VS Code managed E2E 已通过扩展 Host connect/reconnect；真实 timed 问答、委派提醒拒绝、插件安装恢复、OAuth、模型参数预览、Chrome 原生打开及新增 Webview 交互仍需独立现场证据，相关能力维持 `PARTIAL`。

`0.2.1-alpha.2` 的固定来源是 [tag `dsh-v0.2.1-alpha.2`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.1-alpha.2)，提交 `d743267388641bc76f17c45ce8b4c231aed1d32c`。`alpha212` 独立继承 `alpha211`；两者分别加载精确发布的 V4 codec，历史入口的格式库及依赖解析保持原值。完整快照恢复与逐条事件校验使用同一版本 profile，不把新事件登记为未知可忽略事件。

- [工作目录](https://github.com/deepseek-ai/deepseek-harness/blob/d743267388641bc76f17c45ce8b4c231aed1d32c/packages/session/working-directory/src/index.ts)的必需 `working-directory/change` 保留持久 sequence 并归一为 Host 投影；Session header 的原始项目目录继续用于工作区归属。当前目录不跨 Webview，工具结果中的规范路径经 Host 归属校验后才投影为相对路径；PTC 子调用保留同样的结构化 meta。失败结果不提供导航 authority，目录变化清除旧参数预览的路径基准。
- 两个新 alpha 入口均从 `session/projections` 读取子代理目录，不调用上游未声明的 `subagents/list`。alpha211 接受 `{asOfSeq, values}`；alpha212 只接受 `kind: sequenced` 的精确基线，`migration-required` 的无序号提示不建立子会话路由。null 表示不可读取。子目录读取有并发上限，分支失败保留诊断；原子提交目录及刷新 generation 守卫沿用共享仓储。
- alpha211 接纳 catalog v0/v1；alpha212 增加 [catalog v2](https://github.com/deepseek-ai/deepseek-harness/blob/d743267388641bc76f17c45ce8b4c231aed1d32c/packages/subagent/subagent/src/catalog.ts) 的 `external` 执行。它只用于目录展示，没有本地 child Session，不进入地址表或历史/Follow-up/Interrupt 路由。未知模式保留诊断。
- [Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/d743267388641bc76f17c45ce8b4c231aed1d32c/packages/api/session-controller/src/types.ts)的 `formatStatus` 经 Domain/Host 到列表，成功解码 V4 历史后显示 current。alpha212 `session/fork` 使用真实 `{request}` 参数并固定 `allowMigration: false`；需要迁移时提示先打开源会话，拒绝在后台分叉中启动迁移。
- [Plugin Manager](https://github.com/deepseek-ai/deepseek-harness/blob/d743267388641bc76f17c45ce8b4c231aed1d32c/packages/boot/plugin-manager/src/types.ts)的 `official`、`availability` 和安装目标由 alpha212 严格解析。Application 移除 Host 私有 `installTarget.spec`，仅投影可安装状态和目标版本；Webview 发出包名，Host 重新查询实时目录并走现有检查、确认、取消与同 ID 恢复流程，安装使用 `saveExact: true`。已有文件的包使用启停入口，缺少文件的包显示安装入口。实际安装 receipt 的版本继续沿用 alpha211 校验。
- Connection/Gateway、timed userQuestions、Account、Workspace、Job、Schedule、动态命令/Settings，以及可选 mods/Inspector 保留经过固定源码核对的能力入口。上游移除 tool mode `both` 不产生本扩展静态选项；运行目录、Preset 与 Settings 继续由上游目录决定。受管启动仍限定验证过的 loopback HTTP 与所有权。

这些入口不作为未知版本回退；真实模型运行、外部执行和新增 VS Code 交互缺少独立现场证据时，能力保持 `PARTIAL`。

### 后续精确入口的固定来源

| Adapter    | 目标版本        | 上游固定提交                                                                                                                                |
| ---------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `alpha213` | `0.2.1-alpha.3` | [`2fbf4359b82fb94c03dcce0b831660d87f12ea5c`](https://github.com/deepseek-ai/deepseek-harness/tree/2fbf4359b82fb94c03dcce0b831660d87f12ea5c) |
| `alpha214` | `0.2.1-alpha.4` | [`86a402200d95fecef4529d969836f1fe13c6cb0d`](https://github.com/deepseek-ai/deepseek-harness/tree/86a402200d95fecef4529d969836f1fe13c6cb0d) |
| `alpha215` | `0.2.1-alpha.5` | [`1517a4dbca0a2789ff1d41ba439600f8547d23fa`](https://github.com/deepseek-ai/deepseek-harness/tree/1517a4dbca0a2789ff1d41ba439600f8547d23fa) |
| `rc211`    | `0.2.1-rc.1`    | [`1600d8a1e140dcde43a1a0941940a0480712c011`](https://github.com/deepseek-ai/deepseek-harness/tree/1600d8a1e140dcde43a1a0941940a0480712c011) |
| `rc212`    | `0.2.1-rc.2`    | [`687f282e8625c6b8d11ff58211a90524be2e4317`](https://github.com/deepseek-ai/deepseek-harness/tree/687f282e8625c6b8d11ff58211a90524be2e4317) |

逐提交比较 Connection/Gateway、typed Remote、Session V4、Workspace、Plugin Manager、Account 和工具目录后，五个入口按顺序继承已核对能力；Session V4 codec 源码与前一已支持入口相同，继续使用既有独立格式库。Gateway 新增 peer 专用载体不取消根客户端的 Cookie/token 交换，扩展保持已验证的根客户端路径，不把自己伪装成 peer。

格式 codec 相同不代表事件目录相同：从 `0.2.1-alpha.3` 的固定提交起，`packages/jobs/jobs/src/types.ts` 增加 `job/registered` 与 `job/settled`，直到 `0.2.1-rc.2` 的原生目录均为 62 类事件。`alpha213` 的独立 Session profile 校验它们的身份、原始 owner、时间、工具归属及结束状态；后续精确入口继承该 profile，旧入口不接纳为已知事件。这两类是 log-only 审计事实，读取时保留序号但不恢复执行权或重建 Job roster；任务状态、输出和停止继续使用上游 Job Controller。

Workspace `replace` 是同一 generation 的完整目录基线，必须替换旧缓存并保留 pinned/archive；旧 wire 仍拒绝这个新帧。Gateway 的 `interactions-forbidden` 映射权限拒绝，`peer-disposed` 映射连接不可达；写操作不因此自动重试。

Plugin Manager 只在新入口读取并校验五种 `restartReason`，从 mutation、install 和同 ID 恢复一直传递到本地化提示。后续入口接纳 `already-installed`，旧入口继续拒绝未知业务结果。新的 requirements/incompatibility 原文和 bundle source 不跨 Webview。Plugin Market 的新增专用 Remote 尚未提供独立页面，已有 registry/spec/安装和清单能力不冒充市场功能。

账号奖励通知的 `title` 和 display 字段可以缺省；`campaign`、`amount`、`currency`、`grantedAt` 可以是任意 JSON，不能据此拒绝整批通知，也不能把它们原样投影。只发送安全字符串显示字段和有界标题，缺省金额仍允许显示及确认奖励；`orderId` 继续严格校验，确认身份留在 Host。

rc.2 与 rc.1 的 Connection / Gateway、全部 API Remote、Session V4、Account、Plugin Manager 和工具声明源码相同。新增 Search / Fetch provider 通过 `settings.describe` 暴露 `web` 的实时 provider 选择和 `web-deepseek-api` 的配置，包括结果数量及是否发送原始问题；通用插件配置界面从运行时 schema 生成控件，不内置 provider 清单。密钥继续通过 Host 原生凭据入口管理。上游临时模型标签只改变展示，不改变目录名称、model ID 或路由，本扩展保持权威目录原值。精确准入、继承的错误 / 取消 / 释放及隔离真实配置读写入口见 `rc211-contract.spec.ts`、`rc211-incremental-contract.spec.ts` 和 `tests/live-dsh/rc211-surfaces.spec.ts`。

### rc.3 的模型目录与空白草稿

`0.2.1-rc.3` 固定到 [tag `dsh-v0.2.1-rc.3`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.1-rc.3)，提交 `1f81c047fc48fa190a683e469daa699857e9afe8`。相对 rc.2，Connection/Gateway、Host 侧 API Remote、Session V4 与格式目录、Workspace、Job、Schedule、Account、Plugin Manager、Typert、CLI 参数及工具声明源码未变；Session Controller 的 client summary 注释更新不改变 wire。`rc213` 独立继承已核对的 rc.2 契约，保持精确身份及 `fallback: false`。

- [新会话导航](https://github.com/deepseek-ai/deepseek-harness/blob/1f81c047fc48fa190a683e469daa699857e9afe8/packages/client/ui-workspace/src/client/navigation.ts)重新使用工作区内可复用的空白会话；指定预设时跳过已列出其他预设的候选，未列出预设仍可候选。Adapter 声明 Domain `blankSessionReuse`，Host 只投影安全布尔值，严格协议拒绝非法类型和 Host 私有字段。Webview 按能力进入原生创建流程，传候选 `sessionId` 与所选预设，不发送旧 `reuseWorkspaceBlank`；Host 先验证所属工作区，DSH 对候选是否仍可复用作最终决定。打开实际回执 ID，保留已有模型与该会话草稿；Creator 不接管列出其他预设的普通草稿。不自动发送消息，重复点击合并，较新的导航或连接使迟到回执失效。旧入口保留原有创建策略。
- [官方 API-key 目录加载](https://github.com/deepseek-ai/deepseek-harness/blob/1f81c047fc48fa190a683e469daa699857e9afe8/packages/llm/llm-deepseek-api-key/src/index.ts)与账号路由共用缓存和 listing 解析。是否读取官方 `/models`、认证、后台刷新、失败重试、明确的自定义模型配置及非官方 origin 的边界均由 DSH 执行；扩展仍从原生 `session/modelCatalog` 动态读取名称、推理选项、可路由状态和失败，不另行访问官方 API。普通 ModelCatalogModel 不承诺 `contextWindow`，扩展不为缺省字段补造百万上下文；新的内置上下文值由 DSH provider 配置声明，实际请求额度归 DSH 管理。
- [listing 配置](https://github.com/deepseek-ai/deepseek-harness/blob/1f81c047fc48fa190a683e469daa699857e9afe8/packages/llm/llm-deepseek/src/listing-config.ts)的 `modelsTimeoutMs`、`modelsMaxAgeMs` 通过通用 Settings schema 进入配置界面，保留实时生效、修订校验、非法值拒绝及重置。设置 namespace 来自 Loader entry ID（默认 API-key entry 为 `llm-deepseek`），不能从 npm 包名猜测。账号的模型 override 与凭据规则仍由原有动态设置承载，Secret 不跨 Webview。
- [入口定制](https://github.com/deepseek-ai/deepseek-harness/tree/1f81c047fc48fa190a683e469daa699857e9afe8/packages/client/ui-entry-customization)及会话视图折叠属于 DSH 浏览器 client slots，没有新增 Host Remote。扩展继续以 VS Code 原生视图布局、现有插件管理和 Creator 入口提供相应工作流，不执行第三方浏览器组件、插槽或遥测。原生视图拖动与设置不转换成未声明的 DSH RPC。
- 配套包 `@dsh-vscode/editor-bridge@0.2.2` 的 `engines.dsh` 和 Cordis/Tools/Typert peers 使用 `*`，Host peers 标为 optional；兼容声明覆盖各类 DSH 版本及预发布，不以已验证版本作安装白名单。能力由所连接服务、`describe`/方法及独立编辑器协议协商，缺失方法明确不可用，认证 Peer 与 owner 权限校验保留。只有构建用的 devDependencies 固定类型基线，发布归档不会因此安装另一套 DSH 核心服务；锁文件保留历史 codec 的独立 peer 快照。目标 tag 的工具、Registry 和 Remote 注册源码仍须核对；声明可安装不等于所有运行时已验证。`tests/live-dsh/editor-bridge.spec.ts` 由 `DSH_LIVE_EDITOR_COMPANION=1` 显式启用，针对所选精确运行包验证标准 tgz 安装、元数据、工具执行、更新/移除/重装/取消与释放；不调用模型。

新增增量 fixture 为 `rc213-contract.spec.ts`，精确准入、继承的 Workspace/error/probe 取消与释放由共享版本表覆盖；Webview 草稿/导航/并发、Host 归属和严格协议各在对应边界回归。隔离真实运行入口为 `tests/live-dsh/rc213-surfaces.spec.ts`、`rc211-surfaces.spec.ts` 和 `run.spec.ts`：空白复用、归档候选替换、Preset 回读、Search/Fetch 与 listing 设置读写/拒绝/恢复、账号和可选服务读取、进程端口释放。空 home 不证明真实官方账号/凭据列表、付费模型、浏览器插槽或人工 Webview 体验，相关能力保持 `PARTIAL`。

未发布主干的同版本开发构建不等于该 tag：已审计快照 `22ddee3792402c3e70ec5f86a63c3e3e895a2f60` 含 Gateway 访问控制、Typert resource resolver、Session summary/baseline、媒体与插件安装等后续变化，不能以 rc.3 标签套用未冻结的主干契约。精确支持范围针对上表固定发布来源；后续发布需重新比较自己的来源。

### Rc.4 精确入口

`0.2.1-rc.4` 固定到 [tag `dsh-v0.2.1-rc.4`](https://github.com/deepseek-ai/deepseek-harness/tree/504a01a9578abc2c6f1fb896b1dc322c9fe24f66)，提交 `504a01a9578abc2c6f1fb896b1dc322c9fe24f66`。与已固定的 rc.3 发布版相比，消费的 Gateway、Connection、typed Remote、Session V4、Workspace、Job、Schedule、Account、Plugin Manager、工具声明和 managed 启动源码均未变化。行为变化涉及 ACP stdout 日志、MCP resource 能力检查、浏览器 View 标签及相关浏览器文案。`rc214` 以独立精确身份继承已审查的 wire；安装默认不变。native 与人工验收证据独立报告，能力保持 `PARTIAL`。

### Rc.5 精确入口与思考展示

`0.2.1-rc.5` 固定到 [tag `dsh-v0.2.1-rc.5`](https://github.com/deepseek-ai/deepseek-harness/tree/b830ec950faba0a46dda564be3e2d854afed94f1)，提交 `b830ec950faba0a46dda564be3e2d854afed94f1`。以 rc.4 为基线单独比较，不套用下一 minor 的 alpha 线。349 个 package manifest 均仅修改版本号，其余 19 个文件涉及思考展示、Slot 契约、翻译包装、测试和迁移文档；消费的 Gateway、Connection、typed Remote、Session V4、Workspace、Job、Schedule、Account、Plugin Manager、工具与启动源码未变化。`rc215` 以独立精确身份继承已审查的 rc.4 wire，不参与未知版本回退。

上游思考 Body Slot 将原始 `rawText` 与显示文本 `text` 分开。JaboDSH 不加载该浏览器 Slot，而是在聊天投影合并各步思考前，逐条应用固定来源的[显示规则](https://github.com/deepseek-ai/deepseek-harness/blob/b830ec950faba0a46dda564be3e2d854afed94f1/packages/client/ui-chat/src/client/reasoning-text.ts)：隐藏开头尚未完整或已完整的 `<signature>` 签名段，并跳过紧随其后的换行。两种布局的预览与展开正文均使用处理后的文本，流式更新也遵循同一规则；普通文本和正文内的字面标签不变。权威历史、原始轨迹检查、导出与助手回复不改写。引导安装仍默认 `0.2.1-rc.2`，native 与真实编辑器证据独立报告，能力保持 `PARTIAL`。

### 下一 minor 线的 alpha.2

`0.2.2-alpha.2` 固定到 [tag `dsh-v0.2.2-alpha.2`](https://github.com/deepseek-ai/deepseek-harness/tree/f3803c96974ad4a94195fb97e5c637e9c2a3afe3)，提交 `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`，与已固定的 rc.4 发布版单独比较。npm 历史和 Git tag 均未发布 `0.2.2-alpha.1`，不为该标签虚构身份。CLI 新增 Node **>=24.9.0** 要求；DSH 使用自己的启动环境，不改变扩展 Node 基线或引导安装默认。

- [Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/api/session-controller/src/types.ts) 新增 passive state/event/projection 观察与 wait API；正在消费的 `follow` snapshot、control projection 和 V4 record 仍可用。实时订阅显式发送 `activate: true`，关闭预览时也保留；历史和模型读取保持 passive。保留的 `page` 别名仍接受固定 `throughSeq`；新增响应 cursor 不构成另一套客户端序号。summary 排除的 projection 是未知提示，不是权威空值。模型选择移至 Agent，但 wire 仍为 `{ lastUsed, next }`。
- `session/attachment` 改为完整 `attachment` 引用，只校验存储完整性，不再检查 Session 日志归属。版本内仓储先从指定会话的 native 历史解析引用，覆盖用户/助手消息及已验证的工具结果图片，再请求字节；每次只保留一页，游标必须后退，固定期限和取消限制搜索，未引用 ID 在读取字节前拒绝。原有大小、MIME/签名及响应 ID 校验继续生效。
- V4 codec 源码只修改 inherited delivery 的关系判定。精确发布 codec 与 prerelease Cordis peer 放在私有 codec workspace 中，锁文件保留历史 codec/peer 快照。Gateway resource resolver、pending event 元数据及可选压缩保留已核对的 root-client envelope、认证和取消，不冒充受限 Peer，也不跟随媒体跳转。
- [User questions](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/interaction/user-questions/src/types.ts) 新增阻塞 `intent: approval`。只有该精确入口把校验后的单个请求映射为既有固定单选流程：approve/reject/可选 always 标签必须匹配不同的已提供选项；保留 detail 与 RPC/会话身份，禁用自由文本和多选，不允许 wait claim。subject icon URL 与浏览器显示字典不外传。较早入口继续严格拒绝该 intent；定时问题保留既有生命周期和 Inbox admission 规则。
- [Plugin Manager](https://github.com/deepseek-ai/deepseek-harness/blob/f3803c96974ad4a94195fb97e5c637e9c2a3afe3/packages/boot/plugin-manager/src/types.ts) 新增 `unsupported-platform`，仅在新 wire 中经 Domain、严格协议与双语界面投影；install/cancel/同 ID 恢复/remove/enable 保留已核对的契约。新增 inventory 字段、详情和版本更新 Remote 不代表扩展新增对应控件；私有包来源、诊断和 detail-file 地址不进入 Webview。
- `llm/models-updated(provider)` 通过版本内事件映射使现有模型目录失效重读。名称、路由、推理与设置仍来自运行时；新增 badge 不改变路由。Schedule 批量删除已结束任务、工具原始值查看、实验推荐、OAR/Forge/worktree 视图及浏览器引用/多语言属于独立上游功能，不声明扩展已提供新增控制面。
- companion 使用的工具注册、canonical output 和执行上下文字段保留；Registry 调用改为有序 batch。native 测试生产端使用目标版本 batch 形式，不改变 companion 准入，也不安装第二套 core 服务。可选 mods/Inspector 方法的 wire 保留；浏览器布局与内部服务变化不授予额外 Host 权限。

精确 Adapter、增量 fixture、native 交互/附件探针及 managed VS Code 检查用于验证消费的接口。付费模型、真实 OAuth/账号、可选实验服务、远端操作系统和人工 Webview/无障碍验收独立完成；能力状态保持 `PARTIAL`。

### Alpha.3 批量投影与原生定时任务

`0.2.2-alpha.3` 固定到 [tag `dsh-v0.2.2-alpha.3`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-alpha.3)，提交 `05b1cae8db6e674c5685101494d4eec24652424a`。`alpha223` 保留精确身份，继承已核对的 alpha.2 能力，不参与未知版本回退。DSH 仍要求 Node **>=24.9.0**，引导安装默认不变。消费的 Session V4 codec 与 `core/session` 源码相对 alpha.2 未变，因此有意复用固定的 alpha222 格式库。

- [Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/05b1cae8db6e674c5685101494d4eec24652424a/packages/api/session-controller/src/types.ts) 改发 `{ type: 'projection', sessionId, seq, changes: [{ key, val }] }`。先校验完整且有界的批次，拒绝重复键，各变化键保留同一序号；缺席的键保持原值。Inbox 队列值先于自身投影水位发布。旧精确入口继续拒绝新 wire。sequenced 会话列表提示包含可用的摘要键；cached 提示仍是局部值，`contextPressure` 与 `contextBreakdown` 均不进入摘要。
- [Schedule](https://github.com/deepseek-ai/deepseek-harness/blob/05b1cae8db6e674c5685101494d4eec24652424a/packages/schedule/schedule/src/types.ts) 启用预适配的 Host 任务契约：RRULE、既有会话/新建一次/每次新建目标、paused/ended 状态和修订编辑。`create`、`list`、`view`、`history`、`edit`、`run` 参数使用 `{ request: ... }` 包装；`catalog`、`deleteInactive`、`deliveryLimits` 无参数。版本客户端校验请求、响应身份、分页与动作关联，映射已声明拒绝，不重放写入。
- 原生创建表单直接创建任务，由 Host 授权工作区并选择新建一次或每次新建目标，不启动 Agent 轮次。旧运行时保留既有 Agent 工作流；不会向 alpha.3 已变化的 `schedule_create` 工具发送旧 JSON。修改/删除携带所选修订；有修改的草稿在后台刷新时保留原修订，冲突可见后由用户明确重试。首次投递将新建一次目标转换成既有会话时，原生任务身份仍保持稳定。结果不确定的创建保持未确认，仅通过目录核对，不重新提交。
- Host 全局目录按当前工作区过滤。既有目标校验会话归属，新目标要求工作目录与已授权目录精确匹配。目标目录及涉及的会话证据仅在 Host 使用，不进入 Webview。创建/执行/恢复要求工作区可信；撤销信任后仍可暂停/删除。每次原生任务操作在派发前重新核对范围，对需要执行的操作重新检查信任；回复返回途中撤销信任时，仍保留已提交写入的成功回执。不暴露 Host 全局批量删除。立即执行只表示获准入队，不证明模型轮次完成。
- 先前 Gateway 私有事件上下文修正、Plugin Manager 诊断语义和结构化部分补丁结果沿用下文核对的契约。Account、提问、Workspace 等消费的 Remote 保留源码核对的行为；模型、命令、插件和设置目录继续从运行时发现。

`alpha223-contract.spec.ts`、`alpha223-schedule-projection.spec.ts` 和 Schedule UI 回归覆盖 wire 拒绝、原生请求、严格公开投影、归属、修订冲突、取消及创建结果不确定。隔离的官方 npm `0.2.2-alpha.3` 原生探针覆盖连接、工作区/模型设置、仅工具结果图片的归属、任务管理，以及新建一次/每次新建会话的手动 Inbox 投递。投递探针在模型生成前拒绝每个 Agent 步骤，并核对原生 Inbox 日志，不证明模型执行完成。定时模型执行、真实会话投递、账号/OAuth 及独立手工/无障碍验收仍待补充，相关能力保持 `PARTIAL`。

### 候选版独立身份

`0.2.2-rc.1` 固定到 [tag `dsh-v0.2.2-rc.1`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.1)，提交 `66491b05e3f05ad35bcdd4f6cd7ed26041d9e3db`。与 alpha.3 的完整 tag 比较仅改变包清单版本，包括 Cordis/Loader 的发布版本，所有非清单源码相同。因此已消费的 Gateway/Connection、typed Remote、Session V4/历史/批量控制、Workspace、Job、Schedule、Account、提问、Plugin Manager、工具及 CLI 启动契约沿用 alpha.3 wire。`rc221` 以独立精确身份继承 `alpha223`，不参与未知版本回退；脱敏 fixture 将 SessionProjectionUpdate 与 Schedule 类型固定到该提交。

DSH 仍要求 Node **>=24.9.0**。适配时 npm `next` 指向本版本，`alpha` 指向 alpha.3，`latest` 仍为 `0.2.1-rc.5`；仓库记录的最新发布包与这些渠道独立。引导安装保留 `0.2.1-rc.2`。插件、模型、命令及设置目录继续从运行时发现。原生探针使用独立安装和临时 home 中的官方精确 npm 包；模型执行、真实 OAuth 及独立手工/无障碍验收仍需单独完成，能力保持 `PARTIAL`。

### 第二个候选版本

`0.2.2-rc.2` 固定到 [tag `dsh-v0.2.2-rc.2`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.2)，提交 `ddac96760b6edf8fa0fe17cbdcf0b512f4c12b2c`。独立 `rc222` Adapter 只接纳该精确版本，不参与未知版本回退。Node 要求仍为 **>=24.9.0**。适配时 npm `next` 指向 rc.2、`latest` 指向 rc.1；引导安装保留 `0.2.1-rc.2`。

rc.1 到 rc.2 的源码比较覆盖子代理命名目录、直接子会话控制、失败回合继续执行和 Team 投影。消费的 Session V4 校验、Session Controller 请求类型、子代理目录/控制、Team 和 MCP 状态契约与已审查的 `fcc0ad` 快照一致。`rc222` 将这些解析器与直接子会话仓库纳入正式发行版契约，校验继续执行水位和目录名称、移除 Team 内部字段与 MCP 诊断，保留批量投影原子性、受限图片、原生 Schedule 与写入单次派发。扩展 UI 尚未提供 Team/Web/MCP 管理控件。

账号源码移入 `deepseek-account`，保留 `account` 命名空间。`watch` 改为 `{ type, state }`；连接内凭据修订号在授权被替换时使旧资料/奖励读取失效并刷新账号面板。不再调用已删除的奖励订单 Remote。新通知端口按服务端间隔轮询，通过 VS Code 原生纯文本通知展示服务端提供的账号/关闭操作，分别上报 `displayed`、`cta_clicked` 和 `dismissed`；直接关闭通知不算显式拒绝。登出、过期、凭据替换和释放会停止轮询并使待处理操作失效。任意业务 JSON、嵌入式 Platform 凭据不进入公共 DTO。

插件安装向 rc.2 发送已检查包、官方插件及已验证 companion 归档的 `expected` 名称/版本，保留上游拒绝与回滚语义。`unexpected-package` 以无诊断的公共结果和本地化提示呈现。上游 `update: registry | git` 替换 `updatable`，未消费字段不代表新增扩展更新控件。凭据 `masked` 继续由安全投影省略；原生终端/搜索新增接口不改变 Host 持有的终端和文件操作。

脱敏契约检查和隔离的官方 npm rc.2 运行时验证精确选择、账号流取消、未登录账号读取、插件目录、工作区/会话创建、历史及进程/端口清理。原生 Schedule 投递与受限工具图片验证不发起模型请求；companion 经 Host 验证真实 pnpm 安装/更新、重连、更新失败恢复和缓存回滚。真实模型执行、已认证 OAuth/通知投递与独立 VS Code/无障碍验收尚未验证，相关能力保留 `PARTIAL`。

### 第三个候选版本

`0.2.2-rc.3` 固定到 [tag `dsh-v0.2.2-rc.3`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.3)，提交 `38a6a5c965aa99ab525161efb7cc5cf1fe62fced`。独立 `rc223` Adapter 继承经源码核对的 rc.2 wire，只接纳这一精确版本。Node 要求仍为 **>=24.9.0**。适配时 npm `next` 指向 rc.3、`latest` 指向 rc.1、`alpha` 指向 alpha.3。引导安装保留 `0.2.1-rc.2`。

rc.2 到 rc.3 的完整源码比较确认，消费的 Gateway/Connection、typed Remote、Session V4/历史/控制流、Workspace、Job、Schedule、Account、提问、子代理/Team、Plugin Manager 和 CLI 启动契约保持一致。新增 `deepseek-chat-import` 为仅限 owner 的可选插件，使用独立的压缩包上传路由和 limits Remote。运行时发现的官方插件目录包含该插件，导入的已存会话通过现有 Session V4 读取器读取。导入操作入口由上游 Web UI 提供。

`session-log-export/src/archive.ts` 开始跳过不可读取的附件引用，并在 ZIP 中附带 `attachments-missing.txt`。其他读取错误仍导致导出失败，提前结束的文件流会关闭。扩展保留有界下载和目标文件原子替换，将运行时提供的缺失清单保存在压缩包中。

companion 状态及目录读取遵循配置的 RPC 超时（默认 30 秒），等待本地包与语言资源发现；后续包管理器探测使用独立的 10 秒预算。状态查询只在同一当前 backend 和安装状态代次内合并。更换或失去 backend、销毁管理器时取消待处理发现，迟到响应及失败不能覆盖当前观测。客户端状态请求覆盖配置允许的最大 RPC 预算、包管理器探测及回复传递，配置请求采用安装预算。原生测试夹具使用默认 RPC 预算。

脱敏 rc223 fixture 和生产注册测试覆盖精确选择、相邻版本拒绝、取消、畸形/错误响应、批量投影边界、官方导入插件发现、安装目标拒绝与 Schedule 写入不重放。隔离的 stock npm `0.2.2-rc.3` 验证了受管连接、未登录账号流取消、官方插件目录、工作区空白会话复用、计费历史、设置修改/拒绝与模型目录读取。隔离组合显式启用发行包自带的可选导入插件，上传虚构的 format-3 压缩包，验证持久化正文、思考、附件名称及包含缺失附件清单的 ZIP。受限工具图片与原生 Schedule 投递均不发出模型请求；companion 安装/更新/重连、失败恢复与缓存回滚使用真实 pnpm。真实模型执行、已认证 OAuth/通知及独立 VS Code/可访问性验收仍未完成，相关能力保留 `PARTIAL`。

### 第四个候选版本

`0.2.2-rc.4` 固定到 [tag `dsh-v0.2.2-rc.4`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.4)，提交 `3f321d32bfe382212a8ed8785c1d47a5a300aa23`。独立 `rc224` Adapter 继承经核对的 rc.3 wire，只接纳这一精确版本，不参与未知版本回退。Node 要求仍为 **>=24.9.0**，引导安装保留 `0.2.1-rc.2`。

rc.3 到 rc.4 的源码核对确认，消费的 Gateway/Connection、typed Remote、Session V4 codec/历史/控制流、Workspace、Job、Schedule、Account、提问、子代理/Team、Plugin Manager、Settings 和 CLI 启动契约保持不变。上游 `llm` 新增 `CONTENT_REFUSED`，`llm-deepseek` 在 Messages 流以 `refusal` 停止时先输出已计费用量再以 `CONTENT_REFUSED` 失败；`assistant/attempt` 保留该已计费用量，实时规约撤回已流式显示的草稿，`turn/end` 将 `CONTENT_REFUSED` 与提供方说明呈现在 `turn-terminal`。上游 Liveshare 的 Electron tunnel 改动不经过本扩展消费边界。

脱敏 rc224 fixture 和跨层时间线测试覆盖精确准入、相邻版本拒绝、V4 `CONTENT_REFUSED` 快照/历史校验、已计费 attempt 用量提取及草稿撤回。隔离的官方 npm `0.2.2-rc.4` 覆盖受管连接、工作区/空白会话复用、计费、设置、官方插件目录、导入与 ZIP 导出、受限工具图片和原生 Schedule 投递（均不发出模型请求）。真实 DeepSeek 模型拒答流、已认证 OAuth/通知及独立 VS Code/可访问性验收仍未完成，相关能力保持 `PARTIAL`。

### 第五个候选版本

`0.2.2-rc.5` 固定到 [tag `dsh-v0.2.2-rc.5`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.5)，提交 `9c2670d3bce5275e0d1610272958121af87787bb`。独立 `rc225` Adapter 继承经核对的 rc.4 wire，只接纳这一精确版本，不参与未知版本回退。Node 要求为 **>=24.9.0**。引导安装默认使用此版本。

对 rc.5，Adapter 使用 `session/page` 的排他 `beforeSeq` 游标直接读取旧历史，「变更」也使用被动分页。模型路由读取 `session/projections` 的带序号结果，遇到缺失结果或仅供迁移的提示时改用 `session/follow`。打开会话先读取权威历史快照，随后启动实时订阅或恢复其基线。

rc.4 到 rc.5 的源码核对确认，消费的 Gateway/Connection、typed Remote、Session V4 codec/历史/控制流、Workspace、Job、Schedule、Account、提问、子代理/Team、Plugin Manager、Settings 和 CLI 启动契约保持不变。上游移除了基础组合中固定的 `web.searchProvider`。显式设置或环境变量优先。缺省时，`deepseek-official` 和 `deepseek-account` 模型路由优先选择 `deepseek-official` 搜索，其他情况优先选择 `deepseek-search-api`。首选提供方不可用时，DSH 要求只有一个可用提供方。`web-search-deepseek` 现支持条目内嵌摘要。Messages 搜索沿用已有的 `web/deepseek-search-llm-request` 会话事件。继承的 Session profile 可以读取该记录，实时投影脱敏 `endpoint` 与 `body`，Markdown 导出跳过该行，JSON/ZIP 导出保留原始日志记录。`settings.describe` 将缺省的 `web.searchProvider` 显示为未覆写，支持实时 `set`/`unset` 往返。

脱敏 rc225 fixture 与测试覆盖精确准入、相邻版本拒绝、V4 `web/deepseek-search-llm-request` 校验/脱敏/导出及 `web` 设置写入与清除恢复。隔离的官方 npm `0.2.2-rc.5` 覆盖受管连接、缺省 `web.searchProvider` 读取及 `set`/`unset` 往返、工作区/空白会话复用、计费、官方插件目录、导入与 ZIP 导出、受限工具图片和原生 Schedule 投递（均不发出模型请求）。Windows 上的 VS Code 1.147.0 已验证使用空的 npm 全局前缀引导安装、连接及重连。真实模型触发的网页搜索、已认证 OAuth/通知及人工可访问性验收仍未完成，相关能力保持 `PARTIAL`。

### `0.2.3-alpha.1`

`0.2.3-alpha.1` 固定到 [tag `dsh-v0.2.3-alpha.1`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.1)，提交 `d98f5d68519215da48f3002da2cb9c9d2068d81d`。`alpha231` 仅准入此精确版本。Node 要求仍为 **>=24.9.0**。适配时，npm `alpha` 指向此包，`latest` / `next` 指向 `0.2.2-rc.5`。默认 Web profile 延续现有的 [令牌交换与 Cookie 准入](https://github.com/deepseek-ai/deepseek-harness/blob/d98f5d68519215da48f3002da2cb9c9d2068d81d/packages/host/authentication-token/src/index.ts)、`/api` Remote 与 `remote.mux` 帧。远程浏览器登录链接与设备配对由上游 Web 客户端提供。CLI 保留受管 Web 启动参数。

[工作目录](https://github.com/deepseek-ai/deepseek-harness/blob/d98f5d68519215da48f3002da2cb9c9d2068d81d/packages/session/working-directory/src/index.ts)以 Host 生成的 `workspace-root/change` 为准。适配器校验路径并沿用 Host 私有的 `workingDirectory` 状态。原生隔离测试验证了实时订阅和历史读取中的目录更新，旧 `working-directory/change` 记录仅保留序号。[动作卡决策](https://github.com/deepseek-ai/deepseek-harness/blob/d98f5d68519215da48f3002da2cb9c9d2068d81d/packages/interaction/action-cards/src/types.ts)及系统指令更新也保留序号，正文和交互权限留在 Host。发布的 V4 行编解码格式沿用原有版本。

原版 npm 安装在 CLI 启动时失败，`@deepseek-ai/cordis-plugin-loader@1.1.0` 缺少 `dsh-app-boot` 所需的 `EntryValidationError` 导出。扩展从 npm 更新列表移除此精确版本，直接请求安装时也会在启动 npm 前拒绝。独立构建的运行时仍可使用精确 Adapter。隔离安装中，按固定 tag 重建 Cordis、Loader 和 Include 后通过受管连接与退出、工作区与空白会话复用、设置和计费读取、原生写入拒绝、Schedule 投递、导入历史与 ZIP 导出，以及编辑器配套安装、更新和回滚。VS Code 1.147.0 的 Extension Host 对该重建运行时通过受管连接与重连。上游包启动、真实模型执行、已认证 OAuth 和人工可访问性验收仍待完成，相关能力保持 `PARTIAL`。

### `0.2.3-alpha.2`

`0.2.3-alpha.2` 固定到 [tag `dsh-v0.2.3-alpha.2`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.2)，提交 `4b399c39a6d1479cd84ca591b4d7c88e24d38a96`。`alpha232` 仅准入此精确版本。两次发布间，扩展使用的 Web 启动参数、鉴权、Gateway、typed Remote、Session V4 编解码和投影、附件与交互接口源码保持一致。该 Adapter 继承 Alpha.1 的工作目录处理和动作卡投影过滤。

官方 npm 包使用 `@deepseek-ai/cordis-plugin-loader@1.2.0-alpha.1`，在 Windows 上用 Node 24.22.3 完成无补丁安装和启动。包要求 `^24.22.3 || >=26.13.1`。适配时 npm `alpha` 指向 Alpha.2，`latest` / `next` 指向 RC.5。Alpha.2 可在设置中选择，引导安装使用 RC.5。

脱敏契约测试覆盖精确准入、相邻版本拒绝、业务与协议错误、超时和取消，以及主会话和子代理历史中的私有动作卡过滤。隔离的官方 npm 包通过工作目录变更与历史读取、空白会话复用、提问交互、原生 Schedule、导入历史与 ZIP 导出、工具图片权限和编辑器配套验证。Windows 上的 VS Code 1.147.0 已使用官方 Alpha.2 完成受管连接和重连。真实模型调用、已认证 OAuth 及人工可访问性验收仍待完成，相关能力保持 `PARTIAL`。

### `0.2.3-alpha.3`

`0.2.3-alpha.3` 固定到 [tag `dsh-v0.2.3-alpha.3`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.3)，提交 `841f76d3c51966375ebed9b25512ebce4ac02079`。`alpha233` 使用独立的精确身份。适配时 npm `alpha` 指向 Alpha.3，该版本要求 Node `^24.22.3 || >=26.13.1`。`latest`、`next` 和引导安装均使用 `0.2.2-rc.5`。

[Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/api/session-controller/src/types.ts) 在会话摘要与 V4 会话头中加入 `origin: 'side'`。精确 Adapter 从普通会话目录中过滤 Sidechat 分支，按[上游编解码器对侧会话来源的处理](https://github.com/deepseek-ai/deepseek-harness/blob/841f76d3c51966375ebed9b25512ebce4ac02079/packages/session/session-format-v3-to-v4/src/codec.ts)复用共享 V4 字段校验。子代理路由及现有分支请求沿用各自契约。Sidechat 操作、语音、连接器和桌面预览由上游客户端与插件提供。

官方 npm 包在 Windows 隔离环境通过 Web Host 握手、归档和恢复、工作目录变更、原生定时任务和问答生命周期检查。VS Code 1.148.0 完成受管连接和重连。Sidechat 目录与会话头校验使用脱敏 fixture。相关能力保持 `PARTIAL`。

### `0.2.3-alpha.4`

`0.2.3-alpha.4` 固定到 [tag `dsh-v0.2.3-alpha.4`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.4)，提交 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`。`alpha234` 使用独立的精确身份，要求 Node `^24.22.3 || >=26.13.1`。npm `alpha` 指向 Alpha.4。`latest`、`next` 和引导安装均使用 `0.2.2-rc.5`。

[模型控制器](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/api/settings-controller/src/models.ts) 提供 `models/catalog` 和 `models/initializeDefaultModel`。Adapter 分别读取会话持久化模型选择与 Host 默认值，保留供应商错误，并映射新的初始化错误；初始化写入仅发出一次。[桌面文件接口](https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/api/workspace-files/src/desktop-files.ts) 提供 `desktopFiles/open`。早期版本继续使用 Session Controller 路由。

SessionStore 与 SessionData 的内部拆分保留了扩展读取的 V4 记录，Adapter 沿用侧会话头的处理。官方 npm 包隔离验证覆盖 Web Host 握手、工作目录历史、原生定时任务、模型目录及 DSH 重启后的阻塞提问历史。探针未调用模型。实验性环境、自动会话续跑及上游客户端控件暂无对应扩展能力。相关能力保持 `PARTIAL`。

### `0.3.0-alpha.1`

`0.3.0-alpha.1` 固定到 [tag `dsh-v0.3.0-alpha.1`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-alpha.1)，提交 `741a7ae1a55f760398cf93ae3fd9dbd97cb07e90`。`alpha301` 使用独立的精确身份，继承已核对的 `alpha234` Host Remote 命名空间，不参与未知版本回退。适配时 npm `alpha` 指向 `0.3.0-alpha.1`，要求 Node `^24.22.3 || >=26.13.1`；`latest`、`next` 和引导安装继续使用 `0.2.2-rc.5`。

- [Session 类型与 V4 编解码器](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/session/session-format-v3-to-v4/src/codec.ts)在 `origin` 中新增 `'rewind'`（与 `'side'`、`'subagent'` 并列）。精确 `alpha301` 规则在交由冻结 V2 会话头编解码前剥离 `'side'` 与 `'rewind'`，在普通会话列表中保留 `rewind` 子会话并继续过滤 `side` 分支，同时在 `$events` 的 `api-session/added` 中处理 `rewind` 和 `side`，不改变早期版本的严格校验。
- [工作目录](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/session/working-directory/src/index.ts)将 `workspace-root/change` 的可选执行目标字段由 `environment` 更名为 `host`，并将摘要排除的投影键更名为 `workingDirectoryHost`。Adapter 严格校验可选 `host: { id, cwd }`（并兼容历史日志中已退役的 `environment: { id, cwd }`）且仅投影本地 `cwd`；Host 公开值脱敏在进入 Webview 前移除 `workingDirectoryHost`（及旧版 `workingDirectoryEnvironment`）。
- [用户提问](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/interaction/user-questions/src/types.ts)将阻塞授权的 `intent.always` 替换为成对的 `intent.remember?: { approve, reject }`。仅 `alpha301` 校验两选项或四选项成对记忆授权（拒绝已移除的 `always`，并移除浏览器主体图标与展示词典）；早期 Adapter 继续保留 `always`。
- [Agent 预设注册表](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/preset/agent-preset-registry/src/session.ts)新增 `agentPresetSelectable` 投影与内置 `chat` 预设，[latest-reminder](https://github.com/deepseek-ai/deepseek-harness/blob/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/packages/context/latest-reminder/src/index.ts) 新增 `latest-reminder` 注入式用户消息来源。Webview 在存在 `agentPresetSelectable` 时以其为准（旧运行时回退到 `blank`），并在运行时未提供文案时为内置 `chat` 预设提供本地化回退名称与说明。可选 `listBundles` 过滤、内置化的 `deepseek-chat-import`、Device Hub、Rewind、Computer Use 与执行主机 Remote 均不新增扩展控件。

脱敏 fixture 与跨层测试覆盖精确准入、相邻版本拒绝、`rewind`/`side` 会话头与 `$events`、`workspace-root/change` `host` 校验与 `workingDirectoryHost` 脱敏、成对 `remember` 授权归一、`latest-reminder` 分类、`agentPresetSelectable` 可切换判定及内置 `chat` 预设展示。隔离原生 DSH 与真实 VS Code 验证需要满足 Node `^24.22.3 || >=26.13.1` 的运行环境；相关能力保持 `PARTIAL`。

### `0.3.0-rc.1`

`0.3.0-rc.1` 固定到 [tag `dsh-v0.3.0-rc.1`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.1)，提交 `bb6cdc38265d7e445b9ae6e18ff025cc918a9b87`。`rc301` 独立继承 `alpha301` 并拥有专属精确身份，不参与未知版本回退。适配时 npm `latest` 与 `next` 均指向 `0.3.0-rc.1`，同时作为扩展引导安装默认版本（`DEFAULT_INSTALL_DSH_VERSION`），要求 Node `^24.22.3 || >=26.13.1`；`alpha` 仍为 `0.3.0-alpha.1`。

Adapter 消费的 Gateway、Session V4（含 `origin: 'rewind'` 与 `workspace-root/change` `host`）、Host 模型与桌面文件 Remote、预设注册表（含内置 `chat` 与 `agentPresetSelectable`）、成对 `remember` 阻塞授权、Schedule 及 Plugin Manager 线协议与 `0.3.0-alpha.1` 一致。上游移除了实验包 `@deepseek-ai/dsh-client-ui-rewind`，调整了实验性 Computer Use / `app-cast` 设置与[官方扩展包顺序](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/util/official-bundles/src/plugin-manager.ts)，并升级了 vendored Cordis 依赖，均不新增扩展控件。在真实 VS Code UI 验收完成前，相关能力继续保持 `PARTIAL`。

### `0.3.0-rc.2`

`0.3.0-rc.2` 固定到 [tag `dsh-v0.3.0-rc.2`](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.3.0-rc.2)，提交 `3c8592f5417a5cb74e52832ac656260f3a3b58ee`。`rc302` 独立继承 `rc301` 并拥有专属精确身份，不参与未知版本回退。适配时 npm `latest` 与 `next` 均指向 `0.3.0-rc.2`，同时作为扩展引导安装默认版本（`DEFAULT_INSTALL_DSH_VERSION`），要求 Node `^24.22.3 || >=26.13.1`；`alpha` 仍为 `0.3.0-alpha.1`。

Adapter 消费的 Gateway、Session V4、Host 模型与桌面文件 Remote、预设注册表、成对 `remember` 阻塞授权、Schedule 及 Plugin Manager 线协议与 `0.3.0-rc.1` 一致。上游将 Computer Use 与 `frame-forwarding` 迁出实验包并内建至 `web-app` 配置，调整了[官方扩展包列表](https://github.com/deepseek-ai/deepseek-harness/blob/3c8592f5417a5cb74e52832ac656260f3a3b58ee/packages/util/official-bundles/src/plugin-manager.ts)，并恢复对旧版 `agent-loop` `agents` 配置项的兼容告警，均不新增扩展控件。在真实 VS Code UI 验收完成前，相关能力继续保持 `PARTIAL`。

### `0.3.0-rc.3` / `0.3.0-rc.4` / `0.3.0-rc.5`

[dsh-v0.3.0-rc.3](https://github.com/deepseek-ai/deepseek-harness/tree/181d6850adc0aee018af2e4d66def7f42f23e3be) · [dsh-v0.3.0-rc.4](https://github.com/deepseek-ai/deepseek-harness/tree/22a53e17f6b4c38096bfa655da76c46f2f9887b3) · [dsh-v0.3.0-rc.5](https://github.com/deepseek-ai/deepseek-harness/tree/42235f1263a2e7bd2e07617d27f498dcbb77a261)

三个精确适配器沿用 rc.2 的 Gateway、Session V4 和预设调用。rc.3 将聊天预设的工具限制为网页搜索和抓取。阻塞提问可携带 Host 截止时间，扩展处理提问及 Host 取消事件，不向 Webview 传递超时标识。暂不支持倒计时和暂停超时（`watchTimeout`、`holdTimeout`）。rc.4 允许回放缺少描述的单次 Bash 调用，终端卡片显示命令。rc.5 将这一行为扩展到 PowerShell。回放时依据记录的绝对工作目录识别单次调用，只保留判断结果。转入后台的命令不显示最终退出码。当时引导安装默认使用 rc.5。

### `0.4.0-alpha.1`

[dsh-v0.4.0-alpha.1](https://github.com/deepseek-ai/deepseek-harness/tree/e018ed8b99eca2bef24dcd5299146e4e9ab002c4)

主会话的被动历史读取与向前翻页使用 `session/events`。子代理首屏读取 `session/follow` 快照，向前翻页时通过 `session/events` 指定子会话地址和快照游标。会话中的 `environment/change` 引用不授予编辑器权限。默认环境的首个目录必须与工作区路径一致。环境变更时刷新工作区列表，附加目录不扩大编辑器的可信范围。扩展未提供编辑环境目录、检查资源可用性或调用 `session/resumeQueue` 的操作。

项目定时任务仅发送宿主授权的 `workspaceId`。仅指定 `cwd` 的任务即使目录相同也不归属项目。当时引导安装仍使用 `0.3.0-rc.5`。

### `0.4.0-alpha.2` / `0.4.0-alpha.3` / `0.4.0-rc.1`

[dsh-v0.4.0-alpha.2](https://github.com/deepseek-ai/deepseek-harness/tree/22f5e5ba5fe4990824a6d5101e75d752763d9ac0) · [dsh-v0.4.0-alpha.3](https://github.com/deepseek-ai/deepseek-harness/tree/aea4633933c8dbe57e6f1dec92d368e28f117ce4) · [dsh-v0.4.0-rc.1](https://github.com/deepseek-ai/deepseek-harness/tree/a27af8b2726eccfcbdbffc1c79b5100248bb81bc)

`alpha402`、`alpha403` 和 `rc401` 只接纳各自的精确版本，不参与未知版本回退。三个版本沿用 `alpha401` 的 `session/events`、`session/follow`、工作区环境和项目定时任务契约。[alpha.3 的类型声明](https://github.com/deepseek-ai/deepseek-harness/blob/aea4633933c8dbe57e6f1dec92d368e28f117ce4/packages/api/session-controller/src/types.ts)调整了类型导入，未改变搜索请求或响应帧。[rc.1 的 Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/api/session-controller/src/index.ts) 保留相同接口。

[alpha.1](https://github.com/deepseek-ai/deepseek-harness/blob/e018ed8b99eca2bef24dcd5299146e4e9ab002c4/packages/api/session-controller/src/index.ts) 使用一元 `session/search`。从 [alpha.2](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/api/session-controller/src/index.ts) 起，`session/searchStream` 取代该调用。在 [`/api/remote.mux`](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/api/gateway/src/stream-protocol.ts) 上以 `payload: { args: { request } }` 打开逻辑流，用 `cancel` 取消该流。搜索不会恢复 Agent。

- [`SessionSearchStreamRequest`](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/api/session-controller/src/list.ts)：`query` 去除首尾空白后须为 1–500 个 UTF-16 码元，不能含 NUL。`archived` 默认 `exclude`，也接受 `include` 或 `only`。首页请求 20 条，受索引服务的 `maxLimit` 限制。上游另支持 `expanded`、`seen` 和 `continuation`。
- [`SessionSearchFrame`](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/api/session-controller/src/types.ts)：成功时依次返回零个或多个 `{ type: 'matches', items }` 和一个 `{ type: 'done', hasMore, available, complete, progress? }`。命中项按相关性排序，逐条过滤无权访问的会话。每条命中含 `sessionId`、可选的 `title`、`field`、`snippet` 和 `highlights`。高亮区间以原始摘要的 UTF-16 码元计，按 `[start, end)` 升序排列且互不重叠。
- `done.hasMore` 表示权限过滤前是否超出结果上限；`complete: false` 表示索引未覆盖全部历史，可附 `progress.state`（`indexing`、`settled` 或 `failed`）。索引缺失或禁用时只返回 `done`，其中 `available: false`、`complete: true`、`hasMore: false`。适配器将其映射为 `CAPABILITY_UNAVAILABLE`，与零命中区分。

[适配器](../packages/dsh-adapter/src/versions/alpha402/search.ts) 只读取首页，搜索归档会话时发送 `archived: 'only'`。它先校验原始摘要（最多 4096 个 Unicode 码点）及高亮，再向既有 `session.search` 返回会话 ID 和最多 240 个 Unicode 码点的摘要。命中 ID 只用于筛选已授权范围内的会话列表。`hasMore || !complete` 标记结果不完整。

重复 ID、畸形帧或流在 `done` 前正常结束均为协议错误。`remote-access/denied` 映射为 `PERMISSION_DENIED`。超时或取消时释放该逻辑流，不重试旧的一元接口。

上游 `workspaceFiles` 改用 [`WorkspaceLocation`](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/api/workspace-files/src/types.ts)（`path`、可选的 `hostId`），不扩大编辑器文件访问权限。[`WorkspaceRegistry.deleteSession`](https://github.com/deepseek-ai/deepseek-harness/blob/22f5e5ba5fe4990824a6d5101e75d752763d9ac0/packages/workspace/workspace/src/index.ts) 是上游内部操作，不是 [Workspace Controller](https://github.com/deepseek-ai/deepseek-harness/blob/a27af8b2726eccfcbdbffc1c79b5100248bb81bc/packages/api/workspace-controller/src/index.ts) 公开的永久删除会话接口。

隔离运行测试逐版覆盖标题命中、空结果、归档会话、工作区隔离及历史读取。这些测试不能替代 VS Code 界面验收，相关能力保持 `PARTIAL`。

### `0.4.0-rc.2` / `0.4.1-alpha.1`

[dsh-v0.4.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/tree/29eacede0b60be1d4943f53ab40854d55a207ffd) · [dsh-v0.4.1-alpha.1](https://github.com/deepseek-ai/deepseek-harness/tree/c66d0951286d8351e85186dc50d660ae2703ba4c)

[Rc402VersionAdapter](../packages/dsh-adapter/src/versions/rc402/adapter.ts) 和 [Alpha411VersionAdapter](../packages/dsh-adapter/src/versions/alpha411/adapter.ts) 分别只接纳各自的精确版本，均不参与未知版本回退。[RC.2](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/apps/cli/package.json) 和 [Alpha.1](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/apps/cli/package.json) 的 CLI 都以 `lib/bin.js` 启动 `dsh`。

[RC.2 Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/api/session-controller/src/index.ts) 和 [Alpha.1 Session Controller](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/api/session-controller/src/index.ts) 都用一元 `session/events` 读取 Session V4 历史，在 [Gateway](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/api/gateway/src/stream-protocol.ts) 的 `/api/remote.mux` 上使用 `session/follow` 和 `session/searchStream`。搜索仍返回零个或多个 `matches` 批次和一个 `done` 终帧。两者都公开 [`session/fork`](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/api/session-controller/src/commands.ts)：`atSeq` 指定包含该事件的切点，省略时取最近一次已完成的回合；没有符合条件的切点返回 `session/fork-unavailable`。

**破坏性变更：账户通知。** [RC.2 账户服务](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/account/deepseek-account/src/index.ts) 的三个方法在 [Alpha.1 的账户服务](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/account/deepseek-account/src/index.ts) 中已移除，改由[独立通知服务](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/account/deepseek-account-notifications/src/index.ts) 提供。仅通知更换命名空间；登录、`account/getProfile`、`account/getBalance`、`account/watch` 和 `account/watchExpiry` 保持原路由。

| `rc402`                           | `alpha411`                                     | `args`                  | 返回值                             |
| --------------------------------- | ---------------------------------------------- | ----------------------- | ---------------------------------- |
| `account/getNotifications`        | `accountNotifications/getNotifications`        | `{ client }`            | `AccountNotificationBatch \| null` |
| `account/getNotificationContent`  | `accountNotifications/getNotificationContent`  | `{ id, client }`        | `AccountNotification \| null`      |
| `account/reportNotificationEvent` | `accountNotifications/reportNotificationEvent` | `{ id, event, client }` | `boolean`                          |

扩展读取通知列表并上报交互，按版本选择路由。未登录或授权在请求期间失效时，读取返回 `null`，上报返回 `false`。[Gateway](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/api/gateway/src/index.ts) 找不到已导出的方法时可返回 `gateway/invocation-unavailable`。不能把路由错误当成空列表，也不能切换命名空间重放上报。

**Alpha.1 的其他差异：**

- [输入回执](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/api/session-controller/src/commands.ts)：`session/prompt` 保留 `{ accepted: true }`，直接进入步骤处理时可附 `admitted: true`。这不代表已写入 `user/message`；重复的 `requestId` 也可只返回 `accepted`。[新增的 `admitting` 投影](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/core/agent-loop/src/inbox.ts) 与 `session/control` 中的 `inbox` 并存，包含正在准入的消息和最近最多 16 条 `settled` 记录（`id`、可选 `rpcId`、`outcome` 为 `committed` 或 `canceled`、`seq`）。
- [安装目录保护](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/api/workspace-controller/src/commands.ts)：Host 配置了 Windows 安装目录时，`workspace/create` 在该目录及其子目录新建工作区、`workspace/updateEnvironment` 新增其中的目录，未经确认都会返回 `workspace/installation-directory`。已有工作区和已保留的目录不受此限制。`workspace/checkResources` 可附加 `insideInstallationDirectory`。不得自动补发 `acceptInstallationDirectory: true`，也不得向 Webview 转发错误中的绝对路径。
- [Agent 预设](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/preset/agent-preset-registry/src/index.ts)：Web 配置的默认值从 [RC.2 的 `standard`](https://github.com/deepseek-ai/deepseek-harness/blob/29eacede0b60be1d4943f53ab40854d55a207ffd/packages/bundle/web-app/cordis.patch.yml) 改为 [Alpha.1 的 `ptc`](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/bundle/web-app/cordis.patch.yml)；`standard` 属于 Legacy，`minimal` 隐藏。`agentPresets/list` 的 `presets` 不再列出隐藏项，可另带 `legacyEnabled`、`legacyIds`、`unavailable`。历史标识 `cordis` 仅在没有同名声明时解析为 `standard`。隐藏项的显示信息不代表可选。
- [权限目录](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/interaction/permission-presets/src/index.ts)：`permissionPresets/catalog` 的 `defaultOptions` 可包含已加载的 `auto`。标有 `requiresConfirmation: true` 的选项需要风险确认；无法展示警告时不提供该选项。
- [浏览器端解码](https://github.com/deepseek-ai/deepseek-harness/blob/c66d0951286d8351e85186dc50d660ae2703ba4c/packages/client/connection/src/client/rpc.ts)：一元 Remote 返回值中的二进制附件由 `Uint8Array` 改为 `Blob`。依赖旧返回类型的浏览器调用方需要调整；这不改变扩展的 JSON 搜索帧。

### 历史 master 预适配

未发布快照 [`ce7073d51254c26cd63b22a60835b8f948deb447`](https://github.com/deepseek-ai/deepseek-harness/tree/ce7073d51254c26cd63b22a60835b8f948deb447) 已改变 Schedule wire，但仍报告 `0.2.2-alpha.2`。比较基线为已发布 alpha.2 的提交 `f3803c96974ad4a94195fb97e5c637e9c2a3afe3`；不能按共用版本号选择新契约。

| 接口               | 源码变化与预适配                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Schedule           | `packages/schedule/schedule/src/types.ts` 和 `index.ts` 将会话范围管理改为 Host 全局目标、`paused`/`ended`、RRULE 和基于修订时间的编辑。独立 `master-ce7073` 客户端覆盖 `catalog`、`list`、`view`、`history`、`create`、`edit`、`run`、`deleteInactive` 和 `deliveryLimits`；校验请求、响应身份、分页/筛选/游标关联和编辑动作，区分冲突/缺失/执行中结果，把已声明的输入及归档目标错误映射为安全错误，且不重试写入。`deleteInactive` 只删除 ended 任务，保留 paused 任务。响应 DTO 丢弃目标创建路径。 |
| 文件工具           | `packages/fs/tool-fs/src/apply-patch-output.ts` 新增 canonical 部分提交结果及 `{ diffs, stopped }` 展示元数据。脱敏 V4 回放 fixture 经现有 codec 和 mapper 验证已知生效修改、部分移动的目标、预检拒绝及无基线的新建。请求中的补丁文字和跳过的操作不能证明文件已改变。                                                                                                                                                                                                                                |
| Gateway            | `packages/api/gateway/src/client/remote-events.ts` 修复 Cordis 私有事件上下文；Connection、typed Remote 定义及 Session Controller 保留所消费的 wire。                                                                                                                                                                                                                                                                                                                                                |
| Plugin Manager     | `packages/boot/plugin-manager/src/types.ts` 修改诊断语义和注释，字段形状保留。GitHub 检查可发出安装日志分块；被终止的运行记录强制退出状态 1 和 `timedOut`。日志、命令行、目录和原始诊断仍留在 Host；现有安全安装/恢复 DTO 继续适用。                                                                                                                                                                                                                                                                 |
| 模型、设置与命令   | LLM 请求用途允许生产方扩展；Settings 修复内部 Fiber 身份；内置命令拼写新增共享辅助函数。所消费的目录/设置/命令形状保留，名称及模型路由继续从运行时发现。                                                                                                                                                                                                                                                                                                                                             |
| SDK 与文件系统服务 | SDK 新增 `session/query`、明确的问题关闭结果和图片显示名；文件系统新增 patch/delete/move 方法，属于独立服务契约。本客户端使用 Web Host API 和 VS Code 管理的 editor bridge；这些新增接口不替代其 Session prompt/question 或原生文件访问边界。                                                                                                                                                                                                                                                        |
| 其他已消费服务     | Workspace、Job、userQuestions、Account 和 Session V4 保留已核对 wire。可选 mods 修改释放顺序，Remote 签名保留。实验 Forge/UI 功能不代表扩展新增控件。                                                                                                                                                                                                                                                                                                                                                |

`master-ce7073-schedule-*.spec.ts` 覆盖精确源码标签拒绝、畸形请求/响应、业务失败、取消、传输超时透传和不重放。历史客户端仍要求独立确认的完整提交身份，且未注册为实时入口。上文已发布的 alpha.3 入口现已提供原生 Adapter、Domain/Host/UI 映射和工作区范围授权。历史预适配不授权其他快照或 Host 全局批量操作；尚缺运行/UI 验收的能力保持 `PARTIAL`。

### 未知版本

对非空但未识别的标签，先进行公共握手，再按显式优先级只读 `probeCompatibility`。候选拒绝、超时或契约不匹配时尝试下一个；全部失败才拒绝连接。成功后保留真实版本标签、所选 Adapter 和兼容警告。只可复用经过证明安全的基础 wire：Session v2/v3/V4、`delivery`、turn-window、目录/交付事件和其他版本专属字段不能通过相近版本号猜测；未知 Remote 或事件安全降级为 unknown 或 `CAPABILITY_UNAVAILABLE`。畸形 SemVer-like 身份在 wire probe 前拒绝。

## 编辑器配套插件

编辑器协议独立于 DSH 版本：包 `@dsh-vscode/editor-bridge` 提供元数据协议 1 和工具协议 2。客户端在已连接的 Remote 家族中探测自身固定方法，不因 DSH 标签不同就隐藏仓储；缺失方法只使该能力不可用，不阻断聊天。原始 `rc212` 入口保留兼容导出，公共仓储不依赖该版本身份。

配套默认不自动安装；用户在设置中选择安装并启用后，Host 通过 DSH 原生 Plugin Manager 将随扩展构建的 tgz 安装到扩展自有 profile，启动不再注入本地文件或专用 overlay。包按 DSH 规范导出 `package.json` 与 `locale/*.json`，中英文 `meta.title/description` 直接进入 DSH 自身的插件目录。安装依赖 DSH 环境中的包管理器及精确兼容检查，失败不阻断聊天。原生 tarball 安装同时负责更新已有依赖，更新前不卸载旧包；失败或取消由 DSH 恢复原 manifest/lockfile，可用的缓存包用于恢复。

设置读取原生 `listBundles` 判断安装状态，安装意愿标记不代表已经安装。自有实例安装前只读探测 pnpm，禁用 Corepack 探测中的联网；缺失或损坏时先显示命令、官方指南与重新检测，不发送安装 mutation。远程环境在 Extension Host 侧准备依赖。迁移只移除扩展存储内经名称、loader 特征和引用归属验证的旧文件，跳过符号链接、未知文件和锁定项；缓存、回滚包及会话数据不清理。

用户可明确发起安装／修复 pnpm：优先使用 Corepack 的标准全局准备命令，缺少 Corepack 时使用 npm 安装已验证版本，验证可执行后重连扩展自有 DSH 以更新环境。准备操作独立支持取消，失败不宣称配套已经安装；首次配套安装仍由用户发起。只读探测不触发依赖修复，外部实例不执行此操作。

固定源码已核对 `dsh-v0.2.0-rc.2` / `639ed015397290b3745d163aafe02ffee4aa3f84`，以及 `dsh-v0.2.1-alpha.1` 至 `alpha.5`、`rc.1` 至 `rc.2` 的 Typert Service/Registry 和工具契约；关键来源为 `apps/cli/src/bin.ts`、`packages/typert/protocol/src/index.ts`、`packages/typert/registry/src/service.ts`、`packages/core/tools`。`rc.1` 为 `1600d8a1e140dcde43a1a0941940a0480712c011`，`rc.2` 为 `687f282e8625c6b8d11ff58211a90524be2e4317`。标准安装及元数据来源固定到该 `rc.2` 的 `packages/boot/plugin-manager/src/index.ts`、`packages/boot/app-boot/src/package-meta.ts`、`packages/host/plugin-inventory/src/index.ts`；旧版本已有真实工具链证据不等于新版安装流程已验证。引入 Principal 前的 Gateway 仅提供认证 Peer ID，新 Gateway 则另要求 owner principal；真实 Peer 仍用于绑定归属。

协议 2 的 `vscodeEditorCompanion/describe`、`verifyHost`、`attach`、`poll`、`respond`、`detach` 均以 `request` 为命名参数；结果为严格 `status: ok/error` 联合。可选 `buildIdentity` 方法返回随包构建指纹，旧配套缺少它不改变原有 `describe` 形状。用户已选择安装且启用后，只对当前自有实例中已经安装的配套比较指纹并走标准更新；缺包仍要求显式安装，不自动替换外部连接。原生结果要求重启时才重连自有实例。F5 遵循相同安装选择，构建后以调试专用标记启动新实例并采用空闲端口，不改持久连接设置。协议 1 的 `vscodeEditorBridge` 方法保留，仅能力缺失时回退元数据。无法协商的能力不会被猜成成功，普通附件和手动编辑器上下文仍可使用。

共享要求 loopback 及同侧随机文件挑战；内容访问限于当前 VS Code 窗口已打开且受信的根，按已有编辑器设置授权，不要求协议 2 会话目录与根相同。协议 1 回退保留目录关联校验。协议 2 可先绑定请求通道，缺少文件夹或信任时在首次工具调用提供原生入口，满足条件前不读取内容。远程环境按 Extension Host 执行侧处理，不把端口转发当成共享文件系统证明。

新协议最多十六个独立会话绑定，每个最多四个请求；poll 最长一秒、lease 四十五秒、请求时限十秒。同一会话不允许第二个窗口重复绑定，新旧协议不重复授权。请求取消只释放对应请求；慢采集不阻塞续期，迟到回复不满足新请求。短暂传输失败退避恢复，连接/会话切换串行释放并重建授权；显式关闭持久化到工作区，重连不擅自打开。单个路径请求越界或不存在不撤销其余工具能力。

设置页通过 Host 的 `editor.companion.status/configure/action` 查看安全状态、修改启用/允许编辑，及主动安装、重试、修复、重启、撤销或创建独立实例。偏好在已打开文件夹或工作区时保存到工作区设置；空窗口保存到用户设置，不要求先打开目录才能安装或关闭共享。输入采用严格 schema，状态不携带端点、绝对路径、授权标识或原始错误。安装及停止/重启仍仅操作扩展自有实例；独立实例恢复路径不停止原外部进程。

工具读取未保存缓冲区、选区、诊断、语言服务与导航，或直接执行可撤销编辑。空选区返回空文本；文档读取每次最多 200 行、16,384 个 UTF-16 单元，选区保留 65,536 单元上限。分页以返回 range.end 的行和列作为下一次 startLine/startColumn，越过 EOF 的起点返回 invalid-range，结束行截到 EOF，不把末行冒充请求行；条目最多 200。草稿仅返回可验证的相对句柄，不返回原始 untitled URI。

多根名称清理并去重，嵌套根按最长路径归属；真实路径允许根内符号链接，拒绝根外目标。重基只在已知旧版本且修改范围可明确区分时执行，有界快照不复制巨大文件；不确定冲突返回 stale，不能宣称写入成功。

编辑按当前设置授权，不再逐次弹确认，原生 Undo 和独立撤回保留；编辑及独立撤回仅自动保存原本干净且未被并发输入改动的缓冲区，保留用户未保存内容，回执 saved 布尔值说明保存结果；原生写入回执丢失时保留撤回快照，无法确认的结果用 uncertain 明示，禁止直接重发。

propose 接受 applied/uncertain/stale/cancelled 的不早于期望版本回执，旧 pending 仍须版本相等；未知回执 ID 返回 not-found，文件不存在与权限/IO 故障不再冒充越界，读版本错误不使用写操作文案。结果不明的编辑不得自动重发，需先读取核对。正文仅返回已授权 DSH；结构化实时/历史工具卡投影安全摘要。

完整目录与限制见[配套包说明](../packages/dsh-editor-bridge/README.md)。设置页在安装进行中或结果未知时保留独立取消入口，以原请求 ID 调用 `cancelInstall`，保留原安装响应以接收最终结果；原生确认前不宣称取消成功。未知结果通过 `waitForInstall` 查询，禁止重复 mutation。原生安装、等待及移除使用十分钟传输预算，调用方取消和连接关闭仍即时生效；普通请求保持原超时。标准安装或重启失败时仍保留聊天与手动上下文。

## 启动与传输

`packages/dsh-adapter/src/launch-contract.ts` 集中生成启动参数。`0.0.1-rc.1/.2/.5`、`0.1.0-rc.2/.3/.6/.7` 使用 `--profile web --host 127.0.0.1 --port <n>`；从 `0.1.0-rc.8` 起的已核对入口还传 `--no-open`。未知版本不猜可选 flag。端口为已验证的 loopback 端口，不扫描范围。进程所有权规则见 [架构](architecture.md)。

旧 Host 家族的 RPC 与 mux 是两个逻辑流；Session 事件带 `sessionId`/序号，订阅使用 `lastSeq`，审批和问题响应使用结构化 `rpcId`。Alpha 家族的 Connection Remote 走 `POST /api/<namespace>/<method>`、Cookie 握手和 `/api/remote.mux`；mux 使用 `open`、`cancel`、`item`、`error`、`end` 帧。每个 Session 保存最后提交的服务器序号；重连先订阅，再比较序号、分页补洞、去重后归约。`system/message` 和只面向模型的 surface replacement 只留下序号水印，内容不进入人类时间线；未知事件只保留脱敏的类型、序号和摘要，不阻断后续事件。

Session v2 的 `isSeeded`、event-only history 与 assistant stream 修订帧只在精确 v2 入口启用。Session v3 严格验证 event envelope、surface replacement、PTC 和 Host-only system watermark；`image/offload` 保留为脱敏 opaque 事件，持久图片引用仍可读取。Session V4 的工具结果是带 `role: 'tool'`、`toolCallId` 与 source 的 first-class message，必须先验证配对再投影。新的 projection 事件不由客户端猜成人类可见状态。

读取 DSH 已恢复的 V4 会话时，客户端逐条处理可解释的记录，不重复执行完整持久日志的恢复与关系校验。未知或单条不可解释的记录降级为无正文、无控制语义的内部序号标记；无安全序号的记录不解释，不能因此拒绝其余可读历史。打开、翻页和实时跟随使用同一规则；任务、权限及其他状态继续使用原生 Controller 和投影，未知记录不触发执行操作。外层会话身份、游标和投影结构仍须校验；版本事件基线复用固定上游格式包导出的目录，不手工复制整张事件表。

旧版历史同样按记录隔离不可解释的数据；识别事件时忽略未消费的新增 envelope 元数据。临时 assistant preview 不能阻断持久回复：预览帧不连续或基线畸形时先重订阅 `session/follow` 并采用其新基线继续流式（最多三次；首次立即，连续失败再退避 250–500ms），同一 attempt 的本地恢复只交付未发出的 chunk；新 follow 或不同 attempt 仍完整采用权威基线。仍失败才释放已收到的持久回复、退回 durable follow；缺失 `assistantStream` 基线表示宿主未接受 opt-in，不重试，等下一个 attempt 的 `start` 帧再恢复。任何路径都不伪造增量或正文。

Remote 通知没有 durable sequence，Preset 变更经 Host 通知触发目录刷新，不包装为缺失序号的 `session/event`。共享 mux 保留消息大小、身份及 JSON 边界，能确定所属逻辑流的错误仅终止该流，不能关闭其他会话的流；未知通知不推断为审批或权限操作。

Control 基线随 wire 变化：早期 alpha 是 `queues`/`jobs`；`alpha162` 是 `jobs`/`projections.<sessionId>.values.inbox`，以 `next-turn`/`next-step` 和消息 ID 投影 Queue/Steer；`alpha171` 起只接受 `projections`，Job roster 从独立 `job/list` 的 whole-set rows 流读取。旧形状不得穿过新入口。Job follow 用绝对 UTF-8 字节偏移，首次数据帧可重放跨恢复游标的完整 chunk；客户端按字节且在码点边界裁掉已显示前缀。空文本的 lossy/gap 尾标志不能显示为输出。

只有明确支持 turn-window 的精确入口，才在普通 Session/Subagent 首屏与历史分页发送该参数：首屏/follow 使用至少 50 条、2 回合，扩展旧页使用本地 pageSize 200 条、2 回合；这与上游普通 `loadOlder()` 的 50 条默认值不同。补洞、导出、Goal 等严格读取继续按有界 durable sequence 分页。工具 `projectContent()` 插入的标准 ContentBlock 按结构化内容映射，不解析渲染文本。归档恢复只在精确声明该 Remote 的入口开放；旧 Host/alpha 入口在调用底层前明确返回不可用，永久删除没有上游契约。

## 工具、命令与交互

Host 截断正文时，协议以完整规范节点的内容指纹标记省略节点版本，不能以有损预览相等推断全文相等。相同正文的重放保持版本稳定，文本追加增量更新指纹；正文、思考及节点元数据变更使缓存失效。该标记只用于视图缓存，不替代原生序号、交互身份或授权；未携带版本的旧视图保持保守重读。

可选 assistant preview 与持久日志有独立连续性语义，丢失暂态片段不能伪造为可重放的持久历史；恢复的合并、预算、退避及可见性策略属于[客户端架构](architecture.md)，不构成上游通用 credit 协议。标题事件与快照均按持久化序号比较，较新的权威快照不得被旧 live 标题永久屏蔽。

`rc201` 及继承它的精确入口直接消费 [rc.1 的 tool-todo projection](https://github.com/deepseek-ai/deepseek-harness/blob/4878cdabd87d4041bdaff61d04c966883b9fd07a/packages/todo/tool-todo/src/index.ts)：原生 `todos` 是整值数组或 null；`todo/write` 替换，`turn/start` 清为 null，`turn/end` 保留清单。rc.2（`639ed015397290b3745d163aafe02ffee4aa3f84`）和 alpha.2（`d743267388641bc76f17c45ce8b4c231aed1d32c`）已核对同一行为。Adapter 只将 key、条目身份及 `in_progress` 映射为 Domain `todoList` / `in-progress`；完整基线缺少服务表示空当前列表，不从历史 Todo 卡恢复。历史卡仍属于对应回合；旧版未声明该 projection 时，由 Host 桥接结构化 Todo 整值，Webview 不再扫描历史。桥只采用最新尾部，裁切带明确标记；新版原生投影一旦可用就停止该桥的推导，不能用新版投影契约猜测旧版。

Legacy Host 的 `view` envelope 存在时，它是工具卡的权威投影。无 envelope 的后续 wire 只能从第一方工具**结构化参数或结果 `meta` 的合法形状**派生展示：diff、搜索、网页、读卡等分别校验所需字段，空或畸形 `diffs` 不造卡；第三方工具即使有同名参数也不套第一方规则。调用期文件变更卡只表示“打算做”，成功结果和权威 `meta` 到达后才可结算。Shell/terminal 卡必须校验前台命令、工作目录、权限字段及结果标记；后台、失败、溢出页脚、畸形参数和不完整结果退回通用行。调用与结果需按 call ID 在时间线合并点配对，不能逐事件猜测退出状态；宿主结算卡始终优先。

具体派生规则须与第一方客户端的结构模型一致：`write`、`edit` 和 `str_replace_editor` 仅在各自合法的路径、文本及布尔参数下形成调用期 diff 卡；PTC 子调用不派生文件变更卡。前台 `bash`/`pwsh` 的非空 `command` 与 `terminal_send` 的非空 `text`/`sessionId` 才可形成调用期终端卡，后台调用、畸形 `timeoutMs`/`workdir`/权限参数不出卡；PTC 子调用可以保留终端卡。结算只发生在匹配的调用与结果均到达后：尾部 signal 标记优先于 exit code，标记从正文移走；没有合法结算正文、失败结果或溢出页脚时不猜退出状态。工具原文和错误正文只按安全边界脱敏，不以任意较小长度预算静默裁切。

`commands/list` 与 `commands/execute` 只覆盖已注册命令。`commands/execute` 返回 `ok` 但缺少 `value` 表示目录外行未解析；对必须有值的读取则是协议错误。Skill 的 `/<name> [args]` 是 Prompt 手势，不因缺少命令目录项而被判为失败，也不由 Adapter 自行发送 Prompt。会话配置命令必须真的应用，不能把未解析当成功。`skill.list` 中 `modelInvocable: false` 只禁止模型主动挑选，不禁止用户调用；可选本地文档路径只留在 Host，Webview 只见是否可打开。

命令附件按版本化 `CommandAttachmentWire` 映射：没有附件参数的版本须在 Host 拒绝带附件请求；旧 `images` 接受裸图片，后续 `submittedAttachments` 使用有类型标签的图片或 receipt，参数一经声明即使为空也必须发送空数组。组件和用例不判断版本，也不静默丢弃附件。

Alpha Remote Event 的发起客户端在交互结算后可能不会收到取消帧。适配层对本地已接受的审批/问题必须按真实 request identity 补发 resolved；其他客户端的结构化结算也应使待处理卡消失。审批、Goal、Plan、Workflow、Job 和 Tool 状态只由结构化响应或事件推进，不从模型文本推断。

全局 `$events` 与独立 Session、Workspace、Job 流的连接健康分开处理：只有 Host 级断连可以使原生交互身份失效；局部流的断连和恢复须在仓储观察器之前过滤，不能仅在 UI 通知前过滤。局部重订阅不重放 Alpha waterfall，不能依赖它重新建立待答问题。

DSH 进程重启后，中断的阻塞式提问仅保留在工具历史中。JaboDSH 按 DSH `questionsOf()` 接受的边界读取已记录的 `tool/call` 参数，以只读卡片显示问题及选项；阻塞式调用无法通过 `userQuestions.answer` 结算，因此卡片不提供作答控件。只有计时提问工具的 schema 参与 DSH 的持久化 `userQuestions` 投影。Host 报告问题状态为 `continued` 时，JaboDSH 恢复可回答的卡片。可通过 DSH 预设中的 [`tool-ask-user` 配置](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.2-rc.3/packages/interaction/tool-ask-user)启用计时提问。

问题的 `callId`、`timed` 与 `state` 必须贯穿 Host 和 Webview；模型给出的 item ID 可在不同调用和会话复用，不能替代 rpc/call 身份。回答与取消携带可选的严格会话/rpc 身份，由仓储核对后再做工作区授权；旧的 item-only 请求有歧义时拒绝。整组接受回执、本地 resolved 和权威 settled 投影均须防止迟到重放复活；定时前台 waterfall 的取消只关闭该请求，不把 continued call 当成已回答。

本地已接纳的回答或明确取消在 resolved 中保留终态 `settledCallId`，即使原请求已离开有界回放缓存，也可跨窗口结算对应调用；原生前台超时取消不携带该字段。完整订阅快照与控制投影遵循相同结算规则；恢复原生 Inbox 历史时，明确丢弃和准入事实与 claimed 身份一起保留。

定时问题的 Inbox 领取会先通过无 outcome 的 `agent/inbox/spliced` 删除条目，再异步准入，队列消失不等于丢弃。`outcome: canceled` 才释放普通删除的答复；`user/message` 的结构化 `user-question-reply` 来源确认准入，所属 `turn/end` 释放未准入的 claimed reply。精确支持入口从原生快照及连续 splice 折叠有界的身份元数据，丢帧或畸形索引后停止按旧位置解释，等待新基线；生命周期 DTO 仅包含会话、调用、状态和序号，不携带答复正文。排队/领取状态由 Store 保存，卡片重建不解除只读；回执迟到不能撤销已知的准入或释放。

迟到答复接纳后，通过新建的原生 follow 读取提交后的权威基线，只返回状态和序号并立即释放流。HTTP 回执与历史回放没有共同顺序，不能把提交前客户端已知序号当成释放边界；读取前及基线之前的 released 不解除本次只读锁，基线已确认的丢弃及其后的释放仍可重答。读取失败保留已接受状态，重连仅重试读取，不重发答复。固定 Gateway 仅透传带 RemoteError 标记的错误；UserQuestionError 的 REPLY_QUEUED 在原生 Gateway 上可能编码为 gateway/internal。拒绝回执不能当作已接纳，也不能通过错误正文猜出排队状态；只读状态仍以结构化 Inbox 和准入事实为准。

## 队列、标题与模型

`session/queue` 行可能没有时间、role 或 source；缺失本来可选的字段不是损坏。`placement: context` 不进用户待发队列。Host 控制流基线列出当时已知 Session，之后只在待发输入变化时发送帧；基线后新建且尚未入队的 Session 应回答空队列，不伪报不可用。不同 wire 的 subscription/control 基线语义要显式选择，重订阅不得清除另一控制流已发布的队列。

队列 `edit` 用整段纯文本替换。含图片/文件块的行 `textOnly: false`，UI 不提供编辑，仓储也必须拒绝，避免丢附件；文件只投影脱敏显示名。Steer 的“已不再接受”和“行已被领取”表示待发项已收敛，可按成功终态处理；编辑和删除失败仍须显示。

`session.rename` 应答中的 `{ title, seq }` 是宿主清理并持久化后的标题，UI 必须使用回执标题，不能保留用户原始输入。空白会话显示本地化新会话名，持久标题仍来自日志事件。

`session.models` 的 `{ current, routable, groups, failures }` 必须完整保留：Provider 部分枚举失败不使其他分组失效，`failures` 不是空目录；`routable` 是宿主的路由判定，不能由 `groups` 猜。推理强度显示宿主 `name`，提交其 `id`；未显式选择时只展示 `defaultEffort` 或“由提供方决定”，不把列表首项写回。目录中找不到 `current` 不能据此宣称模型不可用。

Alpha `session/modelCatalog` 的部署默认、可路由 Provider、分组与失败须结合会话持久 `modelSelection`：`current` 取 `next ?? lastUsed`，仅投影没有选择时才整份回落部署默认；`next: null` 不等于重置默认。读不到会话选择时整次读取失败，不能用默认冒充用户选择。UI 展示的当前路由不写回 `configuration.model`。目录读取失败不显示“没有模型”；保留上次成功目录并提供重读，若退回全局目录须告知原因。

## 其他精确能力边界

- 事件映射在 `turn.started`、`turn.ended`、工作流和 Agent Team 领域事件上保留可选的毫秒级 `time`。PTC 及旧版 code 派发事件（`tool/ptc-dispatch-start`、`tool/ptc-dispatch`、`tool/code-dispatch-start`、`tool/code-dispatch`）在事件 envelope/data 提供时间时，将其映射到 `tool.updated` 的 `tool.startedAt` 和 `tool.completedAt`。缺失或畸形的时间保持缺失，不会生成，历史行保留同一映射事件时间。时间线仅在映射事件提供时间时保留回合边界时间、工作流运行/成员时间和团队观测时间。
- Agent Teams 的 `team/message/queued` 承载本体，`team/message/delivered` 只是同一 `teamId`/`messageId` 的回执；合并为一行，不伪造正文。v1 envelope 要求 `delivery`，v2 允许缺省，其他版本 fail closed。
- `deliverables/presented` 只投影有界的相对文件 DTO；`subagent/catalog` 是父会话目录事实；打开文件经 Host。`workspace/changes` 的权威 summary/diff 仅通过经验证的固定路由读取，不把历史列表冒充持久审查快照。
- `permissionPresets/catalog` 是权威可选项；目录失效后重读，不保留旧项。Auto 权限需要风险确认。会话二进制文件先上传得到只对原会话有效的 receipt，再提交 prompt；畸形回执、超时或取消不得继续写入，不自动重试非幂等请求。旧版本和子代理不据此宣称支持。
- 二进制文件只在声明该上传能力的普通会话开放，单个非图片文件本地上限为 8 MiB，一个草稿最多 20 个附件；选择、拖放、粘贴都必须在 Host 暂存前按相同规则拒绝不支持的候选，图片和文本沿原有通路。
- Cordis `request-run` 只提供用户显式拒绝入口；`inspect-query` 失败不伪造成功结果，也不在 VS Code 执行浏览器代码。
- Schedule 创建若上游没有 Remote，只通过 DSH 自己的 Agent 工具与同一会话的结构化终态确认；Plugin Manager 的安装与只读 plugin inventory 是不同能力，未知结果不重试安装。
- `0.2.0-rc.1` 的受管 `web` profile 将 Schedule 放在默认关闭的可选 bundle；仅给旧 `schedule`、`ui-schedule`、`time-context` 行写入 home patch 不能挂载服务。未挂载时 Remote 路由的 HTTP 404 按 Schedule 接口映为 `CAPABILITY_UNAVAILABLE`。Gateway 对没有活动 Remote 的 endpoint 使用 `gateway/invocation-unavailable`；先注册后撤下的 strict definition 使用 `gateway/definition-unavailable`。共享词汇归一层将这类 Gateway 缺失码归为 `unknown-command`，共享 RPC mapper 映为 `INVALID_CONFIGURATION`。因此 `rc201` Adapter 在 [Schedule 仓储](../packages/dsh-adapter/src/versions/rc201/schedule-repository.ts)仅对五个静态 `schedule/*` 方法、匹配的 `rpcMethod` 和精确 `unknown-command` 做版本内映射，其他方法和错误仍走原分类。面板据此说明「本 DSH 未提供提醒服务」并禁用创建入口，不把服务缺失显示为 `0 of 0`。
- Plugin Manager 的可选 bundle 启停发出 `plugin-manager/changed`；它不等同于 `schedule/changed`。Extension 已把前者投影为 `plugin.manager.changed`，Schedule 面板在收到时重新读取目录，并在历史页签打开时同步重读所选任务的历史；若上游返回 `restart-required`，连接重建会触发现有 epoch 刷新路径。
- Goal 的持久 phase 与进程内 armed 状态分别读取；旧请求不能覆盖较新的流事件。Plan 卡只从完整结构化 `exit_plan_mode` 参数建立。
- 分支可能继承原会话的 Goal ID。按会话分别维护修订号和任务行。执行 `goal.update`、`goal.clear` 前复核会话、目标、工作区和发起页面。旧请求未携带会话 ID 时，必须能确定唯一的已知归属。

### Schedule、Plugin 与账号的长操作

Schedule 的目录、历史、更新、删除走目标入口声明的 Remote；创建走新会话中的 `schedule_create` 工具。创建请求锁定到同一 Session 的 `turn.started` 与匹配 `turn.ended`，随后刷新权威目录；只有**成功读到空目录**才允许重新创建。目录读取失败保持 pending，跨 Session/turn 事件不能解除锁，aborted 终态、超时、取消和 watcher dispose 均须处理。时区、cron、DST、重复提交与 Drawer 重开也需验收。

Plugin 安装前的二次 inspect、registry、Host 确认或 Adapter 本地验证失败，明确返回 `PLUGIN_INSTALL_NOT_STARTED`，可重试且不调用等待 Remote。取消覆盖预检与确认；先到的取消意图有界保留，防止随后发出安装。Remote 一经调用，断线或畸形回包都视为结果不确定：以同一 `installRequestId` 查询 `waitForInstall`，有界缓存可恢复同一 Host 已完成结果，恢复期间仍可取消；`not-running` 可按同 ID 重试取消。结果仍未知只刷新目录，不重新安装。启用单个可选插件 entry 需要 Host 模态确认；只读 inventory 不冒充完整管理器，上游无通用 registry 搜索时不伪造搜索。

账号授权 URL 只由 Host 打开，DSH loopback callback 与 `watch`/`watchExpiry` 的订阅由 Host 持有并释放；用户可取消授权 attempt。任务影响未知时由 Host 确认，成功登录边沿才调用目标入口声明的默认模型初始化。资料、钱包和 bonus 只经安全 DTO 投影；过期以 Host 时钟判断，连接身份变化清空 Webview 账号快照，Host 的 account-scope revision 隔离旧账号卡与迟到 ACK。旧 signed-out 详情读取不能清除新账号确认状态；usage/top-up 页面仅由 Host 打开。以上需独立验证真实 DSH OAuth 和 VS Code 交互，自动契约测试不等于现场通过。

## 契约变更验收

每次新增目标版本：固定 tag/commit 与被实际消费的源码，比较接口而非名称；建立独立版本身份和脱敏 fixture；覆盖成功、业务/协议错误、畸形响应、超时、取消、释放和邻近版本拒绝中适用的路径。只重试明确幂等的瞬时故障，原始 body 不跨 Host。上游新增可安全降级为 unknown；已消费形状删除或改变必须使契约测试失败。保留旧 Adapter 回归，更新能力矩阵；没有目标版本的真实运行证据不得标为 `DONE`。宿主公开正文与失败原因不得被 Adapter 静默截短；展示层用滚动/折叠承载长文本，列表若截断须说明省略数量。
