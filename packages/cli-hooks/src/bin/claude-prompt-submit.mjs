#!/usr/bin/env node
import { runClaudePromptSubmit } from "../adapters/claude-code-prompt-submit.js";

process.exitCode = await runClaudePromptSubmit();
