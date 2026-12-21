# Parallax App

Parallax App is a desktop workspace for running Parallax Labs models on your own device. It installs a verified llama.cpp runtime, downloads the model you choose, and streams replies into a local conversation. Once the runtime and model are installed, chat works offline.

## Using the app

1. Open Parallax App and select **Get started**.
2. Review the detected hardware and choose **Set up runtime**.
3. Choose a model size. After downloading it, open its options to check memory, choose a context size, or set reasoning.
4. Download the model, then choose **Load model**. Parallax opens chat after the runtime confirms that the model is ready.
5. To use a file you already have, select **Import GGUF**. Choose a compatible single-file chat GGUF with an embedded template.

Open **Settings → Models** and expand **Parallax 2.6** for the 9B model. Its seven GGUF downloads range from 3.92 GB (Q2_K) to 17.92 GB (BF16). For image input, install a Parallax 2.6 GGUF, download its projector under **Settings → Models → Vision**, then reload the model. [Model files on Hugging Face](https://huggingface.co/parallaxlabs/parallax-2.6/tree/main)

Use the picker beside Send to switch installed models. Hold Command on macOS or Ctrl on Windows and Linux while hovering over the picker to see quantization. Settings contains the default system prompt and the open conversation's prompt. **Settings** includes appearance, a startup model, inference controls, runtime repair, diagnostics, and conversation export. Press **⌘N** on macOS or **Ctrl+N** on Windows and Linux for a new chat. Press **⌘K** or **Ctrl+K** to search. **Shift+Enter** inserts a line break in the composer.

## Parallax Pilot

On first launch Parallax checks for local Docker, starts the engine and downloads `ghcr.io/linuxserver/webtop:alpine-xfce` if missing. Windows opens the interactive Docker Desktop installer through WinGet when needed. Complete any Docker, WSL 2 or administrator prompts and reopen Parallax after a required restart. On macOS or Debian-based Linux, select **Install Docker** to use Homebrew or apt. Linux needs access to the local Docker socket. Pilot uses the Alpine XFCE desktop from LinuxServer Webtop.

Open **Pilot**, load a vision model and send a goal. Each chat starts its own XFCE desktop on demand. Pilot sends screenshots to the local model and can interact with networked sites inside the desktop. Supervise its actions. Send a follow-up to change direction, or use **Take control** and **Hand back to Pilot**. Switching chats or pages leaves work running. Pilot pauses for help, repeated actions, errors or a lost preview.

The conversation and unfinished goal are stored locally. Each chat keeps its Webtop home directory in a named Docker volume. Stopping the computer or quitting Parallax closes applications. Save open documents in the home directory first. Reopen the chat and choose **Resume** to continue. **Delete Pilot chat** permanently removes that chat and its volume.

Parallax builds its local Webtop image from the bundled files in `src-tauri/webtop`. The s6 supervisor starts FastAPI under the desktop user. The Rust backend uses a separate bearer token per computer for screenshots, clicks, typing, shortcuts, scrolling and opening approved apps. The control port and VNC preview are published on random loopback ports. The preview also handles manual takeover. After updating from an older image, reopen Pilot and start the computer again to use the new service.

## Text-to-Speech

Click the **speaker icon** beside any AI response to hear it read aloud using Microsoft Edge neural voices (natural sounding). The app uses the `edge-tts-rust` crate to synthesize speech through Microsoft's cloud TTS service. Voices are selected automatically based on your locale. Click the speaker icon again to stop playback. An internet connection is required for TTS.

## Development

Install Git, Node.js 22 LTS or later, stable Rust, and Tauri's platform prerequisites. These are development requirements. End users need the platform's standard webview and compatible graphics drivers for hardware acceleration. [Tauri prerequisites](https://tauri.app/start/prerequisites/)

```sh
npm ci
npm run tauri -- dev
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

The Rust tests that simulate HTTP transfers and local readiness need permission to bind loopback. The development Vite server runs on port 1420. Tauri supplies the native IPC bridge.

## Building and packaging

Run `npm ci` on the build host first. Bundles appear beneath `src-tauri/target/<target>/release/bundle/` when a target is specified, or `src-tauri/target/release/bundle/` for a native build.

| Target | Build host and prerequisites | Command |
| --- | --- | --- |
| macOS Apple Silicon | macOS 13.3 or newer with Xcode command-line tools | `npm run tauri -- build --target aarch64-apple-darwin --bundles app,dmg` |
| macOS Intel | Intel Mac with Xcode command-line tools, or a Mac with the Rust Intel target installed | `npm run tauri -- build --target x86_64-apple-darwin --bundles app,dmg` |
| macOS universal | Mac with both Rust Darwin targets installed | `npm run tauri -- build --target universal-apple-darwin --bundles app,dmg` |
| Windows 10/11 x64 | Windows x64 Visual Studio developer shell, C++ build tools and redistributable component, Windows SDK, and WebView2 | `npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis` |
| Linux x64 | Ubuntu x64 with WebKitGTK 4.1, GTK, libxdo, librsvg, and the other Tauri build dependencies | `npm run tauri -- build --target x86_64-unknown-linux-gnu --bundles deb,appimage` |

The Windows build hook copies the redistributable Visual C++ x64 libraries from the build host into the installer for use by llama-server. Review the Microsoft redistribution terms for the build toolchain you use. [Microsoft deployment documentation](https://learn.microsoft.com/en-us/cpp/windows/deploying-native-desktop-applications-visual-cpp?view=msvc-170)

Build and test Linux packages on the oldest distribution you intend to ship. Validate the AppImage on clean target distributions with FUSE where applicable. Windows installer testing should include an offline machine with WebView2 preinstalled and a clean machine that needs the WebView2 bootstrapper. [Tauri distribution guide](https://tauri.app/distribute/)

## Runtime

Parallax App manages the llama.cpp runtime with support for automatic updates. The app fetches the latest llama.cpp release from GitHub and installs the appropriate build for your hardware (CUDA, Vulkan, Metal, or CPU).

- **Initial setup** uses a bundled manifest for a known-good baseline release.
- **Update runtime** (in Settings → Runtime) fetches the latest upstream release from GitHub and installs it.
- **Runtime repair** reinstalls the current release.

The runtime supervisor watches a pipe held by the desktop app. If the app exits or the pipe closes, the supervisor terminates and reaps the server. Downloads resume where the host honors HTTP range requests, and archives are verified with SHA-256 before installation.

Backend selection is automatic: Metal on Apple Silicon, CUDA on NVIDIA GPUs, Vulkan as fallback, or CPU. A failed accelerated load retries on CPU.

## Model catalog

The bundled catalog includes single-file GGUF variants across Parallax 2 Mini and Parallax 2. Both are public Apache 2.0 Qwen 3.5 repositories. The app uses the GGUF's embedded chat template and limits the context to the lower of the user's selected size and the model's declared limit.

Parallax models default to direct replies. In each installed model's options, choose **Fully disable reasoning**, **Reason less**, or **Max reasoning**. The lower mode budgets up to 256 reasoning tokens, within the global output limit. Reasoning streams into a collapsible block and stays separate from the answer in local history. [Parallax 2 Mini](https://huggingface.co/parallaxlabs/parallax-2-mini) · [Parallax 2](https://huggingface.co/parallaxlabs/parallax-2)

The app accepts single-file little-endian GGUF v2/v3 chat models from the import compatibility list. Multi-shard, multimodal, and restricted repositories need additional support.

## Memory and context sizing

Parallax measures installed GGUF files with the runtime's `llama-fit-params` profiler. It uses llama.cpp's estimates for model weights, context state, and compute buffers with the same GPU layer placement as the server. Device memory comes from llama.cpp's backend report. Parallax also checks available system memory and accounts for shared allocations on Apple Silicon.

Open **Settings → Context tokens** and select an installed model.

- **Recommended** searches up to 32,768 tokens with more memory reserved for the rest of the system. When available memory is tight, it checks a smaller context up to 4,096 tokens with the standard reserve.
- **Max** searches across the permitted model context in 256-token steps and keeps a smaller reserve. If the estimate fails at startup, Parallax measures and tries smaller contexts on the same backend before falling back to CPU. Settings shows the resulting startup-verified limit.
- **Custom** tests the requested size when loading. **Allow above measured limit** bypasses the memory guard while preserving the model's hard context limit.

The context includes the prompt, conversation history, reasoning, and reply. Maximum output tokens is a separate setting. Model-specific options apply per installed quantization, and changing context reloads an active model. **Check memory** runs the profiler against the selected GGUF. If a model is loaded, **Unload and check memory** frees that model's allocations before measuring.

## Project structure

| Path | Responsibility |
| --- | --- |
| `src/` | React views, onboarding, chat, models, settings, and typed Tauri IPC |
| `src-tauri/src/app.rs` | Application service, model switching, transfer control, diagnostics |
| `src-tauri/src/hardware.rs`, `runtime.rs`, `server.rs` | Hardware probes, runtime installation, and authenticated server supervision |
| `src-tauri/src/catalog.rs`, `models.rs`, `transfer.rs` | Catalog validation, GGUF import, range downloads, file integrity |
| `src-tauri/src/db.rs`, `settings.rs`, `inference.rs` | SQLite migration and persistence, preference validation, streaming chat |
| `src-tauri/src/squadron.rs` | Parallax Squadron multi-worker delegation |
| `src-tauri/data/` | Pinned model catalog and runtime manifest |

## Local data and limitations

The database, default model folder, and runtime are under the app data folder shown in Settings. Changing the model folder applies to new downloads and imports. In-progress downloads resume in their original folder. A JSON export contains conversation text. Diagnostics retain recent app events for the current session and exclude raw server logs, prompts, and authentication secrets.

Only Rust connects to the loopback inference server. Requests authenticate with a secret generated per server launch. Prompt text stays within this local connection. The app uses HTTPS for its runtime and model downloads and can open official model links in the system browser. Model output renders as Markdown with HTML skipped and remote image loads disabled.

Text-to-Speech uses Microsoft's Edge neural voice service via the `edge-tts-rust` crate. Audio is streamed from Microsoft's cloud and played locally. An internet connection is required for TTS.

CUDA, Vulkan, and Intel Mac deployment still require native verification. Memory estimates reflect the runtime and available memory at the time of each check. System library and driver compatibility vary.

Chat supports CommonMark and GitHub Flavored Markdown, including highlighted code, tables, task lists, and links. External links and images open through a user click. Chat skips embedded HTML and does not load remote images automatically.

Parallax checks GitHub's latest stable release at startup. **Settings → App updates** shows the installed and latest versions and lets you download a verified installer when a newer build is available for your platform. [Parallax App releases](https://github.com/Parallax-Labs-AI/app/releases/latest)

## Web search

**Web search** starts enabled and can be turned off in the composer. While it's enabled, Parallax prepares search in the background at launch and retries preparation when needed for a search. Parallax installs a checksum-verified standalone uv release in its own data folder and uses its `uvx` to prepare managed Python, install the pinned `free-search-mcp` package, and verify its MCP connection over stdio. System Python and PATH stay independent of the app's environment. The model can request up to three successive public searches per reply. A search sends a short model-generated query to public providers. Parallax requests strict SafeSearch and keeps web search files in its own app data folder. [uv releases](https://github.com/astral-sh/uv/releases) · [free-search-mcp](https://pypi.org/project/free-search-mcp/)

The **Thinking** toggle beside Web search disables thinking for the selected model's next reply. Turning it back on selects lower reasoning. Each turn gives the model the computer's current local date alongside the configured system prompt, including when Web search is off.

On Windows, Web Search first looks for `uvx.exe` on PATH and in common per-user install locations, including `%USERPROFILE%\.local\bin`. Parallax can fall back to its managed copy if the installed launcher cannot initialize the search server. **Settings → Runtime → Test web search** runs a real search and reports setup or provider errors without requiring a model to be loaded.

## Parallax Squadron

When the loaded model has at least two verified inference slots, it can delegate independent assignments to **Parallax Squadron** in Chat or Agent mode. The orchestrator supplies each worker with an assignment and gets its report back in the same turn. Workers handle analysis, drafting, and review in separate contexts with no tools. llama.cpp shares the model and a context memory pool. Workers use shorter contexts while the orchestrator waits, and queued assignments wait for a free slot.

Squadron runs automatically when the orchestrator delegates tasks — no approval dialog is shown. Workers include anti-loop detection to prevent repetitive output and are limited to concise responses. The app's About panel shows the Squadron framework version (v0.4.2) and the current slot count.

**Settings → Parallax Squadron** lets you enable Squadron, limit the number of workers, and reload the model to check capacity. **Prioritize parallel workers** allows a smaller chat context with Recommended or Max.

With Web Search enabled in Chat, a Squadron batch can include a public search query for each assignment. Parallax runs the queries and gives the resulting evidence to the workers. The app builds news roundups from retrieved article titles and links.

## Agent mode

Choose **Agent** in the header, then **Select project** to name a project and choose its folder. Agent conversations keep their project assignment. The agent can list folders, read and write UTF-8 files, delete individual files, and use the built-in `pwd`, `ls`, `cat`, and `wc` commands within the project. Approve actions in the app dialog. Remembered read and command approvals last for that project conversation until you quit or clear them in **Settings → Agent permissions**. The composer's Web search toggle is available in both Chat and Agent mode.

**Settings → Agent tools** lets you auto-approve project reads and creation of new files. Creating or moving a file to an occupied path leaves that file intact. Edits, moves, and deletions require one-time approval. Custom Agent commands use a fixed executable and argument list from Settings, run from the selected project folder, and require one-time approval.

## MCP (Model Context Protocol)

The **MCP** button beside the composer controls manages custom local stdio servers. Use an absolute executable path or app-managed `uvx` and enter arguments as a JSON array of strings. Entries start disabled. Enabling a server allows Parallax to launch it to discover tools. Each tool call asks for one-time approval and shows its arguments. Use servers and commands you trust, since their executables run with your account's access. [MCP stdio transport](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports)

## Appearance

The charcoal and periwinkle palette, official logo, and DM Sans typography follow the Parallax Labs website. DM Sans is bundled under the SIL Open Font License. **Settings → General** offers chat text sizes and preset or custom accent colors. [Parallax Labs](https://labs.parallaxstudios.xyz)

## Release checklist

- Build and install each target bundle on a clean system.
- Test first-run setup, a real official GGUF download, an interrupted download, a local import, streaming, persistence after restart, and closing while inference is active.
- Validate Metal, supported CUDA and Vulkan driver combinations, and CPU fallback on native hardware.
- Sign Windows installers and binaries and verify Authenticode.
- Sign macOS bundles with Developer ID, notarize them, staple the ticket, and verify with Gatekeeper.
- Verify Linux package dependencies and publish installer checksums.
- Review bundled licenses and publish the tested OS, architecture, and backend matrix.

See [Verification](docs/verification.md) for results from this workspace.
