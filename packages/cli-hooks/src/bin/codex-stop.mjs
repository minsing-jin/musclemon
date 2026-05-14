#!/usr/bin/env node
import { runCodexStop } from "../adapters/codex-cli-stop.js";

process.exitCode = await runCodexStop();
