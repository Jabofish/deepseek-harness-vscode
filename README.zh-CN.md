# JaboDSH

[English](README.md) | [简体中文](README.zh-CN.md)

[![CI](https://github.com/Jabofish/deepseek-harness-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/Jabofish/deepseek-harness-vscode/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/Jabofish/deepseek-harness-vscode)](https://github.com/Jabofish/deepseek-harness-vscode/releases)
[![Marketplace](https://img.shields.io/badge/Marketplace-Install-blue)](https://marketplace.visualstudio.com/items?itemName=Jabofish.jabodsh)
[![License](https://img.shields.io/github/license/Jabofish/deepseek-harness-vscode)](LICENSE)

**JaboDSH** 把本地或远程 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness)会话带进编辑器。在代码旁查看流式回复、思考、工具、审批和会话历史。

JaboDSH 是由社区独立维护的 DeepSeek Harness 客户端。

## 界面预览

保持代码编辑器打开，在旁边与 DSH 对话：

![VS Code 原生深色主题中的 JaboDSH，左侧为代码，右侧为对话](apps/extension/resources/showcase/workbench-en.png)

[查看浅色主题](apps/extension/resources/showcase/workbench-light-en.png)。

素材采集于真实 VS Code 窗口，使用其 Dark Modern 和 Light Modern 原生主题，界面和示例内容均为英文；对话使用受控示例数据。

### 查看工具输出

展开 Read 结果，查看工具返回的文件内容，再收起详情回到对话。

![展开 Read 结果、查看文件内容并收起详情](apps/extension/resources/showcase/inspect-tool-en.gif)

### 继续追问

在当前对话中发送后续问题，并在代码旁查看逐步呈现的回复。

![输入并发送后续问题，再查看回复的呈现过程](apps/extension/resources/showcase/follow-up-en.gif)

## 可以做什么

- 在工作区中创建、切换、恢复和归档会话；支持恢复的运行时可在归档通知中直接撤销。
- 将会话导出为 Markdown、JSON 或 ZIP 归档，导出对话框会记住选择的格式。
- 发送文本、图片和受支持的文件，用 `@` 引用文件或会话。
- 跟进工具进度、回答问题与审批，并通过 VS Code 打开生成的文件。
- 选择当前 DSH 运行时提供的模型、Provider、权限和 Agent 选项。
- 在满足前提时使用本地 Prompt 模板、检查点、变更视图和任务中心。
- 使用接近 DSH 原版的聚焦布局，按需展开过程详情，并使用紧凑输入栏。在 **设置 → 常规 → 会话布局** 中可以选择聚焦或经典布局；选择保存在本地。
- 要隐藏 **轨迹**，在 JaboDSH 常规设置中关闭 **代码工作工具**，并将 **性能与用量** 设为 **精简**。
- 在 JaboDSH 常规设置中启用 **代码工作工具** 后，可打开 **流程** 标签页，以带嵌套智能体上下文的因果图查看智能体调用、模型请求与工具调用。卡片以角色颜色、图标、标签和状态标识；按 Enter 搜索标题、缩放、折叠智能体上下文容器、查看详情面板或完整列表，并按需加载消息与工具载荷。关闭 **代码工作工具** 时 **流程** 标签页隐藏。
- 在侧边栏旁打开独立导航的编辑器会话标签，窗口重载后恢复各自的会话。
- 简洁对话视图保留最近活动及进行中或失败的工作，通过 **显示全部活动** 展开早期记录。
- 将**工作步骤展示**设为**标准**、**详细**或**完整**，即可查看工具调用的本地开始时间和耗时。显示内容取决于 DSH 提供的时间数据；**精简**模式不显示。
- 在 **设置 → 模型 → 模型计费** 中按需启用会话费用估算，查看输入、输出和缓存分项，选择参考模型或填写自定义单价。中文显示人民币，英文显示美元；汇率刷新失败时沿用已保存的报价。

支持的 DSH 版本见[兼容说明](docs/dsh-contract.md)，各项功能见[功能清单](docs/capability-matrix.md)。

可选的[编辑器集成](packages/dsh-editor-bridge/README.md)让 DSH 读取未保存文本、选区和诊断，使用语言服务，并执行可撤销编辑。在 **设置 → 常规 → 编辑器集成 → 安装并启用配套插件** 中安装；同一页面可以切换只读模式、停用集成或撤销编辑。

## 安装与开始使用

从 [Visual Studio Marketplace 安装 JaboDSH](https://marketplace.visualstudio.com/items?itemName=Jabofish.jabodsh)，或执行 `code --install-extension Jabofish.jabodsh`。

手动安装时，从[最新 GitHub Release](https://github.com/Jabofish/deepseek-harness-vscode/releases/latest)下载与 Extension Host 操作系统和架构匹配的 VSIX，再执行 **Extensions: Install from VSIX...**；也提供 universal 包。

### 从旧扩展切换

JaboDSH 接替 `Direwolf.deepseek-harness-client`（DeepSeek Harness Companion for VS Code）。安装前先停用或卸载旧扩展，避免两者注册相同的命令和视图；如需使用旧版的本地模板或检查点，请保留旧扩展数据。

现有 `dsh.*` 设置和命令 ID 继续使用，DSH 会话数据仍保存在运行时中。VS Code 会将 JaboDSH 视为独立扩展，私有扩展存储、已保存的编辑器标签和 Webview 偏好不会自动迁移。请重新打开会话、重新授权外部连接，并在启用编辑器配套插件前检查其状态。旧扩展保存的全局模板和检查点仍留在其私有存储中。

### 开始会话

1. 打开 **JaboDSH** 视图。
2. 如果缺少 DSH，使用引导安装、选择现有可执行文件，或复制视图显示的精确安装命令。引导安装使用最新的已验证 RC，扩展宿主运行 npm 所用的 Node.js 须为 24.9.0 或更高版本。安装器会显示 npm 输出并验证安装后的启动器。
3. 选择或创建工作区，开始会话并发送任务。

托管 DSH 会接收 VS Code 环境中的默认变量 `DEEPSEEK_API_KEY`。如果供应商使用其他变量，请在启动 VS Code 前将变量名填入 `DSH_VSCODE_FORWARD_ENV`，多个名称用逗号分隔，也可以直接在 DSH 中配置凭据。

输入框为空时，按 ↑ 可调出本对话已发送的上一条提示，↑/↓ 在历史提示之间前后切换；开始编辑后即退出历史浏览。

JaboDSH 的 Chat 视图默认注册在辅助侧边栏（VS Code 默认布局中位于编辑器右侧）。如果你以前移动过视图，VS Code 可能保留已有布局；可在命令面板运行 **JaboDSH: Move View to Secondary Side Bar**，选择 Chat 视图和 **New Secondary Side Bar Entry**，或右键视图标题使用 **Move View**。

打开编辑器聊天标签后，侧边栏仍可使用。会话列表会记住排序和工作区分组方式，重载后继续使用。通过视图标题栏的**会话**按钮切换或新建会话；原生标题栏在宽度足够时显示完整操作，变窄后逐步将低频操作收进“更多”，优先保留**会话**和**设置**。

标题栏的 **Open Web UI** 默认使用 VS Code 内置浏览器。若要使用系统浏览器，在 VS Code 设置中将 `dsh.webUi.browser` 改为 `external`。

DSH 进程重启后，尚未回答的阻塞式问题以只读卡片的形式留在会话中，显示问题及其选项。该调用在 DSH 中没有记录回答，因此卡片不提供作答控件：可继续对话，或让智能体重新提问。若需要在重启后直接作答，可在 DSH 预设中[启用计时提问](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.3/packages/interaction/tool-ask-user/README.zh.md#use-this-package)。重新打开会话即可回答 DSH 报告为可继续的问题。

在**用户**或**工作区**设置中将 `dsh.completionCue` 设为 `notification`（通知）或 `bell`（短提示音），可在聊天未获得焦点（例如 VS Code 窗口失去焦点）时，于实时回复成功结束并渲染后，或代理请求输入（提问、审批）时提醒；默认 `off`（关闭）。`notification` 在 Linux（通过 libnotify 的 `notify-send`）和 macOS 上使用桌面通知服务，缺少可用通知器时回退到 VS Code 窗口内通知；Windows 和远程工作区使用窗口内通知。`bell` 会在聊天中播放短提示音。将 `dsh.completionCueWhenFocused` 设为 `true` 后，即使正在查看回复也会提醒；运行 **JaboDSH: Test Completion Cue** 可检查当前模式；若没有声音，先在聊天中点击一次再运行。实际投递受编辑器、浏览器及音频设置影响。

选择 **在编辑器区打开** 或执行 **JaboDSH: Open Chat in Editor Area**（`/moveto:editor`）打开标签，`/moveto:sidebar` 可移回侧边栏。也可拖动已打开的编辑器标签分栏。手动排序时，拖到下方某行会放在该行之后，拖到上方某行会放在该行之前。顺序由 DSH 保存，当前空白会话保持置顶。

点击对话标题可通过下拉菜单选择其他会话：侧边栏直接切换当前对话，编辑器内则打开或显示所选会话自己的标签。支持方向键、Enter 和 Escape。打开会话或新建会话后，键盘焦点会进入该会话的输入框，可以立即输入。

要在编辑器里重命名会话，选中对应标签，再从编辑器标题栏的 **更多操作** 菜单选择 **Rename Session**。

打开浮层**会话**列表后可直接输入关键词，只有一条匹配会话时按 Enter 打开；再次打开会选中上次的关键词，直接输入即可替换。

要直接拖拽会话分栏，可执行 **JaboDSH: Open Drag Sessions**，在资源管理器中打开 **JaboDSH Sessions**，将会话行拖到编辑器边缘即可分栏打开。运行该命令后才会显示资源管理器中的会话列表。

`auto` 会先尝试上次成功的本机连接，再发现运行中的实例，最后按需启动 DSH。也可以通过服务地址或端口列表指定要连接的实例。

| 连接模式       | 行为                                                       |
| -------------- | ---------------------------------------------------------- |
| `auto`         | 连接正在运行的 DSH；没有候选可连接时才启动扩展持有的实例。 |
| `attach-only`  | 只发现和连接，绝不启动 DSH。                               |
| `new-isolated` | 启动一个专用、由扩展持有的 DSH。                           |
| `custom`       | 只探测用户给定且经过校验的单个 HTTP(S) 端点。              |

在**设置 → 常规**中检查更新并选择 DSH 版本。更新通知和版本列表会标明当前扩展暂不支持的版本。安装这些版本可能导致连接失败或部分功能不可用。你可以改选受支持的版本，或选择**仍然安装**。更新全局包不会停止外部 DSH。

在 Windows 上，安装器会先在独立目录验证新版 CLI，再切换全局包和启动入口。遇到文件占用时，查看安装输出，关闭列出的应用后重试。切换失败会恢复旧版；中断的安装会在下次尝试时恢复。更新期间请预留同时存放新旧版本的临时空间。

### 检查 DSH 软件包完整性

引导安装或更新前，JaboDSH 会将 npm 压缩包与扩展内置的 SHA-256 记录比对。探测版本和启动 DSH 前，还会检查已安装主包的文件。兼容性提示单独显示。摘要匹配仅说明内容与记录一致，不保证代码安全，也不覆盖 npm 依赖、Node.js 和自定义包装脚本。复制到终端执行的命令不经过引导安装校验。

在扩展宿主所在机器的 VS Code 用户设置中搜索 `dsh.runtime.integrityPolicy`。

- **standard**（默认）遇到未收录版本、摘要不符或无法验证的启动器时，先请你确认。
- **permissive** 对未收录版本只显示通知，摘要不符或无法验证时仍需确认。
- **strict** 仅允许匹配项目记录的软件包，个人信任也不能跳过检查。

可选择 **查看详情** 对比摘要、**仅本次允许** 或 **信任此软件包**。关闭弹窗可取消操作。如果从其他入口取消，原生弹窗可能仍然可见，此时再点击不会生效。摘要变化后需重新判断，无法验证的启动器不能长期授权。在命令面板运行 **JaboDSH: Manage Trusted DSH Packages** 可撤销授权。后台更新检查会跳过需要确认的探测。压缩包格式错误、包名或版本不对、安装中的内容发生变化时，需重新下载。

## 连接外部实例

1. 选择 `custom`，将 `dsh.connection.serverUrl` 设为服务端 HTTP(S) 地址，不带路径、查询参数或凭据。
2. 在 **JaboDSH 设置 → 常规 → 连接** 中填写服务端实际运行的受支持 **DSH 协议版本**。可以自动检测时留空。
3. 执行 **JaboDSH: Authorize External Connection**，在原生密码框输入启动 token；无需认证的实例可留空，然后连接。

HTTPS 要求可信证书。远程 HTTP 必须确认明文传输，DNS 地址变化后需重新授权。服务端也需接受配置的主机地址；支持时可用 DSH 的 `--trusted-host host:port` 允许代理地址。远程连接不授予本地工作区文件或本地检查器访问权限。

凭据按执行环境和完整 origin 存入 VS Code SecretStorage。更换环境或 origin 后需要重新授权；使用 **JaboDSH: Clear External Connection Credentials** 清除当前执行环境的授权。

## 远程工作区

在 Remote SSH、WSL、Dev Containers 和 Remote Tunnels 下，把扩展和 DSH 安装在工作区所在的一端。发现、安装、进程启动、环回连接和文件操作都使用该 Extension Host 的环境；只装在本机桌面的 DSH 不属于远端工作区。

远程窗口选择附件时保留所选文件系统的 URI。桌面客户端的 Inspector 操作先通过 VS Code 转发已验证的 Worker，再打开或复制 DevTools 链接；浏览器客户端不提供原生 DevTools。容器重建需要配置容器内的运行时安装及 DSH 数据持久化。

## 隐私与支持

遇到连接或界面问题时，执行 **JaboDSH: Show Redacted Diagnostics**，并按[支持说明](apps/extension/SUPPORT.md)提交反馈。附上诊断和截图前，请检查其中是否仍有私人内容。安全漏洞请通过[安全报告渠道](.github/SECURITY.md)提交。

开发者文档从[文档索引](docs/README.md)开始；贡献入口提供 [English guide](.github/CONTRIBUTING.md) 和[中文指南](.github/CONTRIBUTING.zh-CN.md)，并共用[测试指南](docs/quality.md)与 [Agent 规范](AGENTS.md)。版本更新见[扩展更新日志](apps/extension/CHANGELOG.md)。项目使用 [MIT 许可](LICENSE)。
