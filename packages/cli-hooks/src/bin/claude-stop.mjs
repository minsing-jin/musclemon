#!/usr/bin/env node
import { runClaudeStop } from "../adapters/claude-code-stop.js";

process.exitCode = await runClaudeStop();
