# JaboDSH

[English](README.md) | [简体中文](README.zh-CN.md)

[![CI](https://github.com/Jabofish/deepseek-harness-vscode/actions/workflows/ci.yml/badge.svg)](https://github.com/Jabofish/deepseek-harness-vscode/actions/workflows/ci.yml)
[![GitHub Release](https://img.shields.io/github/v/release/Jabofish/deepseek-harness-vscode)](https://github.com/Jabofish/deepseek-harness-vscode/releases)
[![Marketplace](https://img.shields.io/badge/Marketplace-Install-blue)](https://marketplace.visualstudio.com/items?itemName=Jabofish.jabodsh)
[![License](https://img.shields.io/github/license/Jabofish/deepseek-harness-vscode)](LICENSE)

**JaboDSH** brings local or remote [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) sessions into the editor. Follow streaming replies, thinking, tools, approvals, and conversation history beside your code.

JaboDSH is an independent community project for DeepSeek Harness.

## See it in action

Keep your code open while you chat with DSH:

![JaboDSH in VS Code Dark Modern, with code on the left and chat on the right](apps/extension/resources/showcase/workbench-en.png)

[View the light theme](apps/extension/resources/showcase/workbench-light-en.png).

Captured in a real VS Code window using its Dark Modern and Light Modern themes. The conversation uses controlled example data.

### Inspect tool output

Expand a Read result to inspect the file content returned by the tool, then collapse it to return to the conversation.

![Expand a Read result, inspect its file content and collapse the details](apps/extension/resources/showcase/inspect-tool-en.gif)

### Ask a follow-up

Send another question in the current conversation and follow the reply beside your code.

![Type and send a follow-up question, then read the reply as it arrives](apps/extension/resources/showcase/follow-up-en.gif)

## What you can do

- Create, switch, resume, and archive sessions in a workspace. Supported runtimes offer **Undo** after archiving.
- Export sessions as Markdown, JSON, or ZIP archives; the export dialog remembers the chosen format.
- Send text, images, and supported files; reference files or sessions with `@`.
- Follow tool progress, answer questions and approvals, and open produced files through VS Code.
- Choose the models, providers, permissions, and agent options exposed by the connected DSH runtime.
- Use local prompt templates, checkpoints, a Changes view, and a task center when their prerequisites are available.
- Use the DSH-style focused layout with collapsible process details and a compact composer. Choose the focused or classic layout in **Settings → General → Conversation layout**; the choice is saved locally.
- To hide **Trajectory**, turn off **Developer Tools** and set **Performance and usage** to **Compact** in JaboDSH's General settings.
- With **Developer Tools** enabled in JaboDSH's General settings, open the **Flow** tab to view agent invocations, model requests and tool calls as a causal graph with nested agent contexts. Role colour, icons, labels and status mark each card; search titles with Enter, zoom, collapse agent-context containers, open the details pane or complete list, and load message and tool payloads on demand. **Flow** is hidden when **Developer Tools** is off.
- Open sessions in editor tabs alongside the side bar, with independent navigation and restored sessions after a window reload.
- In compact transcript view, keep recent and ongoing/error activity visible and use **Show all activity** to expand earlier traces.
- Set **Workflow display** to **Standard**, **Detailed** or **Verbose** to see when a tool call started in local time and how long it took. Timing depends on the data DSH supplies. **Compact** hides it.
- Enable optional session cost estimates in **Settings → Models → Model billing**. Inspect input, output and cache costs, choose a reference model, or enter custom rates. Chinese uses CNY and English uses USD; saved exchange quotes remain available when a refresh fails.

See the [compatibility guide](docs/dsh-contract.en.md) for supported DSH versions and the [feature list](docs/capability-matrix.en.md) for individual capabilities.

The optional [editor integration](packages/dsh-editor-bridge/README.md) lets DSH read unsaved text, selections and diagnostics, use language services, and apply undoable edits. Install it through **Settings → General → Editor integration → Install and enable companion**. The same settings page provides read-only mode, disable and Undo controls.

## Install and start

Install [JaboDSH from the Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=Jabofish.jabodsh), or run `code --install-extension Jabofish.jabodsh`.

For manual installation, download a VSIX matching the operating system and architecture of your Extension Host from the [latest GitHub Release](https://github.com/Jabofish/deepseek-harness-vscode/releases/latest), then run **Extensions: Install from VSIX...**. A universal VSIX is also provided.

### Switch from the previous extension

JaboDSH replaces `Direwolf.deepseek-harness-client` (DeepSeek Harness Companion for VS Code). Disable or uninstall that extension before installing JaboDSH: both register the same commands and views. Keep the old extension's data if you need its local templates or checkpoints.

Existing `dsh.*` settings and command IDs are retained, and DSH session data stays in the runtime. VS Code treats JaboDSH as a separate extension, so private extension storage, saved editor tabs and Webview preferences do not migrate automatically. Reopen sessions, authorise external connections again, and check editor companion status before enabling it. Global templates and checkpoints stored by the old extension remain in its private storage.

### Start a session

1. Open the **JaboDSH** view.
2. If DSH is missing, use the guided installer, select an existing executable, or copy the exact install command shown in the view. Guided installation uses the newest verified release candidate and requires Node.js 24.9.0 or later in the Extension Host's npm environment. The installer shows npm output and verifies the installed launcher.
3. Choose or create a workspace, start a session, and send a task.

Managed DSH receives the default `DEEPSEEK_API_KEY` from the VS Code environment. For a provider that uses a different environment variable, put its name in `DSH_VSCODE_FORWARD_ENV` (comma-separated for multiple names) before starting VS Code, or configure the credential in DSH.

With the message box empty, press ↑ to bring back a prompt you already sent in that conversation; ↑ and ↓ move through older and newer prompts, and editing the text ends the walk.

The JaboDSH Chat view appears in VS Code's Secondary Side Bar by default (on the right in the default workbench layout). If you previously moved it, VS Code may keep your saved layout. Run **JaboDSH: Move View to Secondary Side Bar** from the Command Palette to choose the Chat view and **New Secondary Side Bar Entry**, or right-click the view title and use **Move View**.

The side bar stays available while editor chat tabs are open. The Sessions list remembers your sorting and workspace-grouping choices across reloads. Use the view title's **Sessions** button to switch or create a session. The native title bar shows its full controls when space permits; narrower views move lower-priority actions into **More**, keeping **Sessions** and **Settings** visible.

**Open Web UI** uses VS Code's integrated browser by default. To use your system browser, set `dsh.webUi.browser` to `external` in VS Code Settings.

After DSH restarts, an unanswered blocking question stays in the conversation as a read-only card with the question and its options. DSH records no answer for that call, so the card has no answer controls: continue the conversation, or ask the agent to repeat the question. To answer questions in place after a restart, enable [timed questions in your DSH preset](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.2-rc.3/packages/interaction/tool-ask-user/README.md#use-this-package). Reopen the conversation to answer any question that DSH reports as continued.

Set `dsh.completionCue` in your **User** or **Workspace** settings to `notification` or `bell` for a cue after a successful live reply renders, or when the agent asks a question or waits for an approval, while the chat does not have focus (for example when the VS Code window is unfocused); the default is `off`. `notification` uses the desktop notification service on Linux (through `notify-send` from libnotify) and macOS, falling back to VS Code's in-window notification when no notifier is available; Windows and remote workspaces use the in-window notification. `bell` plays a short chime in the chat. Set `dsh.completionCueWhenFocused` to `true` to cue even while you watch the reply. Run **JaboDSH: Test Completion Cue** to check the configured mode. If the chime is silent, click inside the chat once and run the test again. Delivery depends on editor, browser and audio settings.

To open an editor tab, choose **Open in Editor Area** or run **JaboDSH: Open Chat in Editor Area** (`/moveto:editor`); `/moveto:sidebar` returns the chat. You can drag an opened editor tab to split. In a manually sorted session list, drop onto a lower row to move after it, or an upper row to move before it. DSH saves the order; the current blank session stays first.

Click the conversation title to choose another session. In the sidebar this switches the current conversation; in an editor it opens or reveals that session's own tab. Arrow keys, Enter and Escape work in the dropdown. Opening a conversation or starting a new one places the keyboard in its message box, so you can type immediately.

To rename a session in the editor, select its tab and choose **Rename Session** in the editor title bar's **More Actions** menu.

Opening the floating **Sessions** list focuses search; type a keyword and press Enter when only one conversation matches. Reopening selects the previous query so you can replace it by typing.

To drag a session directly into a split, run **JaboDSH: Open Drag Sessions** to open **JaboDSH Sessions** in Explorer, then drag a session row to an editor edge. The Explorer list is hidden until you run that command.

In `auto`, the extension tries the last successful local connection, discovers running instances, then starts DSH if needed. An explicit server URL or port list selects the instances to connect to.

| Connection mode | Behavior                                                                             |
| --------------- | ------------------------------------------------------------------------------------ |
| `auto`          | Attach to a running DSH; start an extension-owned one only if no candidate connects. |
| `attach-only`   | Discover and attach; never start DSH.                                                |
| `new-isolated`  | Start one dedicated extension-owned DSH.                                             |
| `custom`        | Probe only the single validated HTTP(S) endpoint supplied by the user.               |

Check for DSH updates in **Settings → General**. The update notice and version list flag unsupported versions. Installing one may prevent connections or break some features. Choose a supported version or select **Install anyway**. Updating a global package never stops an external DSH.

On Windows, the installer verifies the new CLI in a separate directory before switching the global package and launchers. If files are locked, check the installation output, close the listed applications and retry. A failed switch restores the previous version; an interrupted install is recovered on the next attempt. Allow enough temporary disk space for both versions during the update.

### Check DSH package integrity

Before a guided install or update, JaboDSH compares the npm archive with the SHA-256 records shipped in the extension. Before probing or starting DSH it checks the installed main package files. Compatibility warnings are separate. A matching digest identifies the recorded package contents. It does not certify the code, npm dependencies, Node.js or custom wrappers. A copied terminal command runs outside the installer.

Choose `dsh.runtime.integrityPolicy` in VS Code User Settings on the Extension Host machine.

- **standard** (default) asks about unpinned versions, digest mismatches and launchers that cannot be verified.
- **permissive** shows a notification for unpinned versions and still asks about mismatches or unverifiable launchers.
- **strict** requires a matching project pin even if you previously trusted the package.

Use **View details** to compare hashes, **Allow once** for this operation or **Trust this package** to remember its content. Close the prompt to cancel. If you cancel the operation elsewhere, the native prompt may stay visible. Any later response is ignored. A changed digest requires a new decision. Unverifiable launchers cannot be remembered. Open **JaboDSH: Manage Trusted DSH Packages** in the Command Palette to revoke a saved decision. Background update checks skip probes requiring consent. Malformed archives, wrong package identities and files changed during installation require a fresh download.

## Connect to an external instance

1. Select `custom` mode and set `dsh.connection.serverUrl` to the server's HTTP(S) origin, with no path, query, or embedded credentials.
2. In **JaboDSH Settings → General → Connection**, enter the server’s exact supported **DSH protocol version**. Leave it blank if the runtime can be detected automatically.
3. Run **JaboDSH: Authorize External Connection** and enter its launch token in the native password prompt. Leave it empty for an anonymous instance, then connect.

HTTPS requires a trusted certificate. Remote HTTP requires confirmation of plaintext transport and renewed authorization after DNS address changes. The server must accept the configured host; where supported, use DSH's `--trusted-host host:port` for a proxy. Remote connections do not grant access to local workspace files or the local inspector.

VS Code SecretStorage scopes credentials to the execution environment and full origin. Authorise again after changing environments or origins. **JaboDSH: Clear External Connection Credentials** removes the current environment's grant.

## Remote workspaces

In Remote SSH, WSL, Dev Containers and Remote Tunnels, install the extension and DSH on the workspace side. Discovery, installation, process launch, loopback connections and files use that Extension Host's environment. A DSH installed only on your desktop is not the remote workspace's runtime.

Remote file picking keeps the selected filesystem URI. Desktop Inspector actions forward the validated Worker through VS Code before opening or copying a DevTools link; native DevTools is unavailable in a browser client. Container rebuilds require runtime installation and DSH data persistence to be configured for the container.

## Privacy and support

For connection or UI problems, run **JaboDSH: Show Redacted Diagnostics** and follow the [support instructions](apps/extension/SUPPORT.md). Check diagnostics and screenshots for private content before attaching them to an issue. Report vulnerabilities through the [security policy](.github/SECURITY.md).

Developer documentation starts at the [documentation index](docs/README.md). Contribute with the [English guide](.github/CONTRIBUTING.md) or [中文指南](.github/CONTRIBUTING.zh-CN.md), the shared [testing guide](docs/quality.md) and [agent instructions](AGENTS.md). Release notes are recorded in the [extension changelog](apps/extension/CHANGELOG.md). Licensed under [MIT](LICENSE).
