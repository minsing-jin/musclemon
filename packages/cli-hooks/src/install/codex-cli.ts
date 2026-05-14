// Argv parser + dispatch for ``musclemon-codex-install``.
//
// Subcommands:
//   install    Register Musclemon's Codex hooks into ~/.codex/hooks.json
//              (idempotent). Re-runs upgrade the registered command path.
//   uninstall  Remove Musclemon's entries from ~/.codex/hooks.json.
//   status     Print whether the hooks are currently registered.
//   verify     Run a smoke-test event through the registered Stop hook.
//   help       Print usage.
//
// With no subcommand, the default is ``install`` followed by ``verify``.
// All subcommands accept ``--codex-dir <path>`` to override ~/.codex
// (used by tests and by users who keep a custom Codex config layer).

import { stdout, stderr } from "node:process";

import {
  CODEX_HOOK_EVENTS,
  getInstallStatus,
  mergeMusclemonHooks,
  readHooksJson,
  removeMusclemonHooks,
  resolveBinPaths,
  resolveCodexDir,
  writeHooksJson,
  type MusclemonCodexBinPaths,
} from "./codex-config.js";
import { runSmokeTest } from "./codex-verify.js";

export interface CliDeps {
  /** Where the package's compiled bins live, e.g. ``dist/bin``. */
  selfDistDir: string;
  /** Override stdout/stderr (used by tests). */
  out?: (text: string) => void;
  err?: (text: string) => void;
  /** Override the Codex config dir (used by tests). */
  codexDir?: string;
  /** Override resolved bin paths (used by tests). */
  binDir?: string;
  /** Override $HOME (used by tests). */
  home?: string;
  /** Override the smoke-test runner (used by tests). */
  smokeTest?: typeof runSmokeTest;
}

export interface ParsedArgs {
  command: "install" | "uninstall" | "status" | "verify" | "help" | "default";
  codexDir?: string;
  binDir?: string;
  dryRun: boolean;
  skipVerify: boolean;
  /** Help requested via ``-h`` / ``--help``. */
  help: boolean;
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const out: ParsedArgs = {
    command: "default",
    dryRun: false,
    skipVerify: false,
    help: false,
  };
  const args = [...argv];
  // First positional, if any, is the subcommand.
  if (
    args.length > 0 &&
    !args[0].startsWith("-") &&
    ["install", "uninstall", "status", "verify", "help"].includes(args[0])
  ) {
    const sub = args.shift() as ParsedArgs["command"];
    out.command = sub;
  }
  while (args.length > 0) {
    const flag = args.shift() as string;
    switch (flag) {
      case "-h":
      case "--help":
        out.help = true;
        break;
      case "--codex-dir":
        out.codexDir = args.shift();
        break;
      case "--bin-dir":
        out.binDir = args.shift();
        break;
      case "--dry-run":
        out.dryRun = true;
        break;
      case "--skip-verify":
        out.skipVerify = true;
        break;
      default:
        // Treat unknown flag as an error signal — the dispatcher will
        // print help.
        out.help = true;
        break;
    }
  }
  return out;
}

export const USAGE = `\
musclemon-codex-install — register Musclemon Codex CLI hooks

USAGE
  musclemon-codex-install [SUBCOMMAND] [FLAGS]

SUBCOMMANDS
  install      Register Stop + UserPromptSubmit + SessionStart hooks into ~/.codex/hooks.json
               (idempotent; re-running upgrades the command path).
  uninstall    Remove Musclemon's entries from ~/.codex/hooks.json.
  status       Print whether the hooks are currently registered.
  verify       Run a smoke-test event through the registered Stop hook.
  help         Print this help.

  Default:     run 'install' followed by 'verify'.

FLAGS
  --codex-dir <path>   Override ~/.codex (e.g. for testing).
  --bin-dir <path>     Override the dist/bin location used in the registered
                       command. Defaults to this package's own dist/bin.
  --dry-run            Print the JSON we would write without touching disk.
                       Applies to 'install' and 'uninstall'.
  --skip-verify        Skip the smoke test in the default action.
  -h, --help           Print this help.

ENVIRONMENT
  Once installed, the registered hooks read:
    MUSCLEMON_API_BASE     Default http://127.0.0.1:8000
    MUSCLEMON_AUTH_TOKEN   Required for live POST/PATCH calls.
    MUSCLEMON_STATE_DIR    Default ~/.musclemon
    MUSCLEMON_HOOK_STRICT  Set to 1 to fail the hook on missing token / queue.

EXAMPLES
  # Install + smoke test in one shot.
  musclemon-codex-install

  # Just check current state.
  musclemon-codex-install status

  # Install only; skip verification.
  musclemon-codex-install install --skip-verify

  # Drive a temp config dir (useful for CI dry-runs).
  musclemon-codex-install install --codex-dir /tmp/codex-fake
`;

interface CmdContext {
  codexDir: string;
  bins: MusclemonCodexBinPaths;
  out: (text: string) => void;
  err: (text: string) => void;
  smokeTest: typeof runSmokeTest;
}

function makeContext(deps: CliDeps, parsed: ParsedArgs): CmdContext {
  const codexDir = resolveCodexDir({
    codexDir: parsed.codexDir ?? deps.codexDir,
    home: deps.home,
  });
  const bins = resolveBinPaths(deps.selfDistDir, {
    binDir: parsed.binDir ?? deps.binDir,
  });
  return {
    codexDir,
    bins,
    out: deps.out ?? ((t) => stdout.write(t)),
    err: deps.err ?? ((t) => stderr.write(t)),
    smokeTest: deps.smokeTest ?? runSmokeTest,
  };
}

async function cmdInstall(
  ctx: CmdContext,
  { dryRun }: { dryRun: boolean },
): Promise<number> {
  const existing = await readHooksJson(ctx.codexDir);
  const next = mergeMusclemonHooks(existing, ctx.bins);
  if (dryRun) {
    ctx.out(`# Would write ${ctx.codexDir}/hooks.json:\n`);
    ctx.out(`${JSON.stringify(next, null, 2)}\n`);
    return 0;
  }
  const written = await writeHooksJson(ctx.codexDir, next);
  ctx.out(
    `Musclemon Codex hooks installed at ${written}\n` +
      `  Stop:             ${next.hooks?.Stop?.at(-1)?.hooks?.[0]?.command}\n` +
      `  UserPromptSubmit: ${next.hooks?.UserPromptSubmit?.at(-1)?.hooks?.[0]?.command}\n` +
      `  SessionStart:     ${next.hooks?.SessionStart?.at(-1)?.hooks?.[0]?.command}\n`,
  );
  return 0;
}

async function cmdUninstall(
  ctx: CmdContext,
  { dryRun }: { dryRun: boolean },
): Promise<number> {
  const existing = await readHooksJson(ctx.codexDir);
  const next = removeMusclemonHooks(existing);
  if (dryRun) {
    ctx.out(`# Would write ${ctx.codexDir}/hooks.json:\n`);
    ctx.out(`${JSON.stringify(next, null, 2)}\n`);
    return 0;
  }
  const written = await writeHooksJson(ctx.codexDir, next);
  ctx.out(`Musclemon Codex hooks removed from ${written}\n`);
  return 0;
}

async function cmdStatus(ctx: CmdContext): Promise<number> {
  const status = await getInstallStatus(ctx.codexDir);
  ctx.out(`hooks.json: ${status.hooksJsonPath}\n`);
  ctx.out(`  exists:                ${status.fileExists}\n`);
  for (const event of CODEX_HOOK_EVENTS) {
    const installed =
      event === "Stop"
        ? status.stopRegistered
        : event === "UserPromptSubmit"
          ? status.promptSubmitRegistered
          : status.sessionStartRegistered;
    const cmd =
      event === "Stop"
        ? status.stopCommand
        : event === "UserPromptSubmit"
          ? status.promptSubmitCommand
          : status.sessionStartCommand;
    ctx.out(
      `  ${event.padEnd(20)} ${installed ? "registered" : "not registered"}` +
        (cmd ? ` (${cmd})` : "") +
        `\n`,
    );
  }
  // Exit code reflects "fully registered or not"; useful for shell pipelines.
  return status.stopRegistered &&
    status.promptSubmitRegistered &&
    status.sessionStartRegistered
    ? 0
    : 1;
}

async function cmdVerify(ctx: CmdContext): Promise<number> {
  const status = await getInstallStatus(ctx.codexDir);
  if (!status.stopRegistered || !status.stopCommand) {
    ctx.err(
      `Musclemon: cannot verify — no Codex Stop hook registered at ${status.hooksJsonPath}.\n` +
        `Run 'musclemon-codex-install install' first.\n`,
    );
    return 1;
  }
  ctx.out(`Running smoke test against: ${status.stopCommand}\n`);
  const result = await ctx.smokeTest({ command: status.stopCommand });
  if (result.ok) {
    ctx.out(
      `Smoke test passed (exit ${result.exitCode}, auth-gate warning observed).\n` +
        `The Codex Stop hook is wired correctly.\n`,
    );
    return 0;
  }
  ctx.err(
    `Smoke test FAILED: ${result.failureReason ?? "unknown reason"}\n` +
      `  exit code: ${result.exitCode}\n` +
      `  stderr:\n${indent(result.stderr || "(empty)", "    ")}\n` +
      `  stdout:\n${indent(result.stdout || "(empty)", "    ")}\n`,
  );
  return 1;
}

function indent(text: string, prefix: string): string {
  return text
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
}

/**
 * Top-level dispatch. Returns a process exit code (0 = success).
 */
export async function runCodexInstallCli(
  argv: readonly string[],
  deps: CliDeps,
): Promise<number> {
  const parsed = parseArgs(argv);
  if (parsed.help || parsed.command === "help") {
    (deps.out ?? ((t) => stdout.write(t)))(USAGE);
    return 0;
  }
  const ctx = makeContext(deps, parsed);
  switch (parsed.command) {
    case "install":
      return cmdInstall(ctx, { dryRun: parsed.dryRun });
    case "uninstall":
      return cmdUninstall(ctx, { dryRun: parsed.dryRun });
    case "status":
      return cmdStatus(ctx);
    case "verify":
      return cmdVerify(ctx);
    case "default": {
      const installCode = await cmdInstall(ctx, { dryRun: parsed.dryRun });
      if (installCode !== 0) return installCode;
      if (parsed.dryRun || parsed.skipVerify) return 0;
      return cmdVerify(ctx);
    }
  }
}
