<p align="center">
  <img src="docs/images/xueness-hero.svg" alt="Xueness — Space to think. Tools to deliver." width="100%" />
</p>

<div align="center">

# Xueness 0.2.16

</div>

<p align="center"><b>Keep complex work moving.</b><br/>An agent workbench of your own: conversations, files, tools and workflows in one workspace.</p>

<p align="center">
  <a href="https://github.com/xuediner-source/xueness/actions/workflows/desktop-build.yml"><img alt="Desktop installers" src="https://github.com/xuediner-source/xueness/actions/workflows/desktop-build.yml/badge.svg" /></a>
  <a href="https://github.com/xuediner-source/xueness/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/xuediner-source/xueness?style=flat-square&color=353b32" /></a>
  <a href="LICENSE"><img alt="Apache 2.0 license" src="https://img.shields.io/badge/license-Apache--2.0-353b32?style=flat-square" /></a>
  <a href="ts/README.md"><img alt="Node 24.11 or later" src="https://img.shields.io/badge/Node-%E2%89%A524.11-728568?style=flat-square" /></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a>　·　<b>English</b>
</p>

<p align="center">
  <a href="https://github.com/xuediner-source/xueness/releases"><b>Download desktop</b></a>　·　
  <a href="#quick-start">Quick start</a>　·　
  <a href="#documentation">Documentation</a>　·　
  <a href="docs/optional-plugins-and-folder-skills.md">Plugins and skills</a>　·　
  <a href="https://github.com/xuediner-source/xueness/issues">Report an issue</a>
</p>

<p align="center"><img src="docs/images/workbench.png" alt="The Xueness workbench" width="100%" /></p>

## What it is

Xueness is an open-source agent application for the workspace on your own machine, with three ways in: **desktop, browser and terminal**. Connect your own model and let it read the project, change files and run tools; progress, tool results and deliverables stay in one place. Every feature is provided by a plugin that you can switch on or off.

> The documentation is written in Chinese. The app's interface is available in Chinese and English.

## Highlights

<table>
<tr>
<td width="50%" valign="top">
<h4>Small models can do real work</h4>
<a href="docs/xueness-local-lightweight-mode.md">Lightweight mode</a> is built for local inference servers such as llama.cpp, Ollama and LM Studio: a stable prompt prefix the server can cache, long files paged by line, history trimmed to a budget, and constrained decoding for the JSON tool protocol. Not sure which model to run? Local deployment scans your graphics card and memory and gives you the model, the quantisation and the start command.
</td>
<td width="50%" valign="top">
<h4>It remembers</h4>
<a href="docs/xueness-memory-ocean.md">Memory Ocean</a> keeps preferences, decisions and lessons across conversations, recalls them by task, and shows them as a star map. A memory dream rereads recent conversations and proposes merges, corrections and additions for you to confirm.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>Real tools</h4>
Files, shell, Git, terminal and browser work together inside the workspace, extended through MCP, skills, hooks and workflows. Permission modes, per-call approval and a <a href="docs/xueness-tool-judge.md">tool-call judge</a> decide what each step may do.
</td>
<td width="50%" valign="top">
<h4>Several agents, one board</h4>
A <a href="docs/xueness-swarm.md">swarm</a> hands separable work to a coordinator, workers and a verifier: each worker may change only the paths it owns, you approve the plan once, and the work is complete only when every acceptance criterion is graded as met.
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>Run it your way</h4>
Connect an OpenAI-compatible, Responses, Anthropic, Gemini, Ollama or Amazon Bedrock endpoint and choose the model and reasoning level; decision models and speech to text have [protocols of their own](docs/xueness-model-protocols.md). Conversations, memories and settings stay on your machine, where you choose to keep them.
</td>
<td width="50%" valign="top">
<h4>See the work</h4>
Conversation history, task goals and context compaction keep long tasks traceable, with stop, resume, message forks and a queue. <a href="docs/xueness-tool-outcomes.md">Tool outcome statistics</a> show which calls really succeeded.
</td>
</tr>
</table>

## Quick start

### Desktop

Download from [Releases](https://github.com/xuediner-source/xueness/releases). Windows has an x64 installer and a portable build; Mac builds are separate for Apple Silicon and Intel. After the first start, add your own model connection in Settings. Release status, system permissions and install notes are in the [desktop guide](docs/xueness-desktop.md).

### Windows command line

One PowerShell command installs it, Node.js included:

```powershell
irm https://raw.githubusercontent.com/xuediner-source/xueness/main/install.ps1 | iex
```

Then run `xueness`; on first use run `xueness onboarding` to configure a model. Repeat the install command to update. See the [CLI install guide](docs/xueness-cli-install.md) for supported systems and data locations.

### From source

Requires Node.js 24.11 or newer. The repository ships a prebuilt web interface, and the backend runs TypeScript directly.

```sh
git clone https://github.com/xuediner-source/xueness.git
cd xueness
npm --prefix ts ci
node ts/apps/server/src/main.ts --port 8138
```

Open **http://127.0.0.1:8138** and configure a model before sending a task. In a terminal use `bin/xueness`; see the [terminal chat guide](docs/xueness-terminal-chat.md).

## Plugins and extensions

Skills, hooks, MCP connectors and collaborating agents are built in. The **Magpie model gateway, Google Colab deployment, returned-model monitor, Tavern, ComfyUI studio, Geodesic and Ensemble** are not preinstalled: the marketplace downloads one from the official plugin repository, [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace), only when you choose it; enable it in plugin management after installing.

| Entry | What you can do |
| :-- | :-- |
| Skills | Seven starter skills, each with its own switch; create new ones or add a folder with its scripts, references and attachments |
| MCP | Connect external tools, resources and services, and see connection state and request results |
| Live voice | Tell Geodesic and your bots what to do by speaking, and correct them halfway; you enter the transcription service |
| Workflows and collaboration | Split tasks, configure hooks, and follow progress and results |
| Magpie model gateway · optional | The original [magpie](https://github.com/yetone/magpie) local gateway: API keys, subscription sign-ins and routing groups, quotas and usage, with its models in your conversations |
| Returned-model monitor · optional | Passively compare the requested model with the one a response reports; sends no probe requests |
| Tavern · optional | SillyTavern-compatible character cards, world books, presets and personas; start and resume roleplay chats from the Tavern panel |
| Geodesic · optional | Say what you want done and it clicks, presses and types in the window in front of you, in browsers too; it always asks before paying, sending, deleting and signing in |
| Ensemble · optional | Bots of your own, each looking after one thing, with its own instructions, memory, skills, routines and limits |

<p align="center"><img src="docs/images/skills-folder.png" alt="The skills list with its add-from-folder entry and per-skill switches" width="100%" /></p>

Installing, removing, folder import scope and verification are covered in the [plugins and skills guide](docs/optional-plugins-and-folder-skills.md).

## Documentation

The guides are written in Chinese.

| Topic | Guides |
| :-- | :-- |
| Install and run | [Desktop](docs/xueness-desktop.md) · [CLI install](docs/xueness-cli-install.md) · [Terminal chat](docs/xueness-terminal-chat.md) · [Deployment](docs/deploy.md) · [GitHub publishing](docs/github-publishing.md) |
| Models and runtime | [Lightweight mode](docs/xueness-local-lightweight-mode.md) · [Permission modes](docs/xueness-permission-modes.md) · [Reliability and updates](docs/xueness-reliability-and-updates.md) |
| Conversations and context | [Persistent mode and task list](docs/xueness-persistent-mode.md) · [Conversation experience](docs/xueness-conversation-experience.md) · [Composer capabilities](docs/xueness-composer-capabilities.md) · [Goals and compaction](docs/session-goals-and-context-compaction.md) · [Message queue](docs/xueness-message-queue.md) · [Resume and cancel](docs/sessions-resume-cancel.md) · [Event protocol v1](docs/xueness-event-protocol-v1.md) |
| Memory and collaboration | [Memory Ocean](docs/xueness-memory-ocean.md) · [Swarm](docs/xueness-swarm.md) · [Sub-agent coordination](docs/xueness-subagent-coordination.md) |
| Tools and channels | [Reading images](docs/xueness-image-reading.md) · [Tool-call judge](docs/xueness-tool-judge.md) · [Tool outcomes](docs/xueness-tool-outcomes.md) · [Network tools](docs/xueness-network-tools.md) · [Live voice](docs/xueness-voice.md) · [Browser tools](docs/xueness-browser-tools.md) · [Browser profiles](docs/xueness-browser-profiles.md) · [Connectors and hooks](docs/xueness-connectors-and-hooks.md) · [Channel inbox (bots)](docs/xueness-bots.md) |
| Plugins and extensions | [Plugin architecture](docs/xueness-plugin-architecture.md) · [Plugin SDK](docs/xueness-plugin-sdk.md) · [Plugins and skills](docs/optional-plugins-and-folder-skills.md) · [Plugin adapters](docs/XUENESS-PLUGIN-ADAPTERS.md) · [Seagull skills](docs/SEAGULL-SKILLS.md) · [DeepSeek Harness guide](docs/DEEPSEEK-HARNESS-GUIDE.md) |
| Remote and protocol | [Another computer over SSH](docs/xueness-ssh-workspaces.md) · [Remote handshake](docs/remote-handshake.md) · [Host capability](docs/host-capability.md) |
| Interface | [UI design](docs/xueness-ui-design.md) · [Settings and workspaces](docs/xueness-settings-workspaces.md) · [Start interface](docs/xueness-start-interface.md) |

## Development

```sh
# Backend: file size, plugin ownership, version and type checks
npm --prefix ts run check

# Frontend: install, type-check and build
npm --prefix webapp ci
npm --prefix webapp run typecheck
npm --prefix webapp run build
```

The frontend build outputs only the core workbench bundle; optional plugins (`magpie`, `colab`, `model_monitor`, `tavern`, `comfyui`, `geodesic`, `ensemble`) have their source, UI and downloadable packages built and published in the separate [xueness-marketplace](https://github.com/xuediner-source/xueness-marketplace) repository, while this repository keeps only their descriptors and pinned digests. The desktop build bundles its own Node runtime and must run on the target system and architecture; commands are in the [desktop guide](docs/xueness-desktop.md).

| Directory | Contents |
| :-- | :-- |
| [`ts/apps`](ts/apps) | HTTP, CLI and desktop backend hosts |
| [`ts/packages`](ts/packages) | Agent, protocol, permissions, storage and plugin infrastructure |
| [`ts/plugins`](ts/plugins) | Plugins by feature, with their manifests |
| [`webapp`](webapp) | The React workbench and plugin interfaces |
| [`desktop`](desktop) | Electron host, native integration and installer builds |

Unit tests, test CI, acceptance and load-test material are kept in a separate [private validation repository](https://github.com/xuediner-source/xueness-private-tests); this repository holds only what is needed to run, build and use the application.

## Contributing

Issues and pull requests are welcome. Every new feature must belong to a plugin; the process and conventions are in the [contributing guide](CONTRIBUTING.md).

## License

[Apache-2.0](LICENSE). Third-party components and their licences are listed in [NOTICE](NOTICE.md).

---

<p align="center">Your own model, your own tasks.</p>
