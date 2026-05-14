#!/usr/bin/env node
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runCodexInstallCli } from "../install/codex-cli.js";

// The compiled bin lives at dist/bin/codex-install.mjs; the registered hook
// scripts live at dist/bin/codex-stop.mjs and dist/bin/codex-prompt-submit.mjs.
// "self dist dir" is therefore just the directory of this file.
const selfDistDir = dirname(fileURLToPath(import.meta.url));

const exitCode = await runCodexInstallCli(process.argv.slice(2), {
  selfDistDir: resolve(selfDistDir),
});
process.exit(exitCode);
