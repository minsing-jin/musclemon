#!/usr/bin/env node
// Entry point registered as Codex's legacy ``notify = [...]`` program. Codex
// spawns the script with stdin/stdout/stderr nulled and appends a single JSON
// string to argv carrying an ``agent-turn-complete`` payload (kebab-case keys
// such as ``thread-id`` / ``turn-id``). The shared Codex stop adapter detects
// the legacy surface — empty stdin + JSON in argv — and falls back to argv
// parsing, so we can reuse it verbatim here.
import { runCodexStop } from "../adapters/codex-cli-stop.js";

process.exitCode = await runCodexStop();
