#!/usr/bin/env node
import { runCodexPromptSubmit } from "../adapters/codex-cli-prompt-submit.js";

process.exitCode = await runCodexPromptSubmit();
