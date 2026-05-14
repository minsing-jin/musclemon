#!/usr/bin/env node
import { runCodexSessionStart } from "../adapters/codex-cli-session-start.js";

process.exitCode = await runCodexSessionStart();
