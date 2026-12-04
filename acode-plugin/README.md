# Code With AI Agent Pro (v1.3.3)

Autonomous multi-step AI coding agent plugin for **Acode** (Android / Tablet IDE).

## Features
- **Multi-Step Agent Loop** (up to 25 steps, safe default 12, pause & continue)
- **Plan vs. Act Mode** with `Approve & run` / `Cancel` workflow
- **Permission Modes**: `Ask`, `Auto-edit`, `Full auto` (with mandatory confirmation for file deletion and destructive terminal commands)
- **Checkpoints & Hunk-by-Hunk Diff Review**: Per-turn file snapshots, `Undo Last Turn`, `Restore to here`, and selective hunk Accept/Reject
- **10 Model Providers + Fallback**: Claude (Anthropic), OpenAI / Codex Plan, Google Gemini, OpenRouter, Grok (xAI), Perplexity, DeepSeek, Mistral, Groq, and Custom OpenAI-compatible (Ollama `http://127.0.0.1:11434/v1`, LM Studio, proxy)
- **Account Sign-In & API Keys**: Device Code polling, local Loopback `127.0.0.1` capture, automatic token refresh, clean sign-out wipe
- **Multimodal & Voice**: Vision image attachments, native Android/Web Speech-to-Text + Whisper-compatible audio transcription fallback (up to 60s)
- **Project Memory & Slash Commands**: `AGENTS.md`, `.agents/skills/<name>/SKILL.md`, `.agents/prompts/<name>.md`, `@file`/`@folder` autocomplete, `/explain`, `/fix`, `/test`, `/docs`, `/refactor`, `/review`, `/commit`
- **Token Usage, Cost & Self-Healing**: Per-call API telemetry log, dynamic USD cost estimation from user-defined per-1M token rates, and adaptive threshold/failover recommendations
- **Git Manager Tool (`git_manager`)**: Check working tree status, inspect diffs, create task branches, and propose/review commit messages before finalized committing
- **Health & Diagnostics Panel**: Latency test, credential verification, terminal/Termux check, local Ollama probe

## Build & Install in Acode
1. Build package: `npm run build:plugin`
2. Output zip: `acode-plugin/dist/code-with-ai-agent-pro-1.3.3.zip`
3. In Acode: **Settings -> Plugins -> (+) -> Install from Local ZIP** and pick the generated `.zip`.
4. Open a project folder in Acode and tap the **AI Agent Pro** icon in the sidebar.

