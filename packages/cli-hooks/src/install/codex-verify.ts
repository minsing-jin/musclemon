// Smoke-test verifier for an installed Codex hook.
//
// After ``install`` writes ``~/.codex/hooks.json``, the operator wants
// confidence that the registered hook command actually resolves and runs.
// We can't reach the Musclemon backend from a local install command (the
// API may not be running, the auth token may not be present), so the
// verifier instead drives the hook through its **auth gate**:
//
//   - We spawn the registered Stop hook command exactly the way Codex
//     would: through the user's shell, with a JSON event on stdin.
//   - We deliberately omit ``MUSCLEMON_AUTH_TOKEN`` from the spawned env so
//     the adapter short-circuits *before* attempting any network I/O.
//   - We expect exit code 0 and the canonical
//       "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST."
//     warning on stderr.
//
// That single round-trip exercises everything between Codex and the
// Musclemon backend that is *under our control*: the command path
// resolves, Node loads the bin, the bin reads stdin, the parser accepts
// the modern Stop payload, and the pipeline reaches the auth gate. If
// this fails, we know the install was the problem rather than a transient
// backend issue.

import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { randomUUID } from "node:crypto";

/**
 * The canonical warn string the cli-hooks pipeline emits when
 * ``MUSCLEMON_AUTH_TOKEN`` is missing. Kept in lock-step with
 * ``packages/cli-hooks/src/pipeline.ts``.
 */
export const SMOKE_TEST_EXPECTED_WARN =
  "Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST.";

export interface SmokeTestOptions {
  /** Full command string to run (e.g. ``"node /abs/.../codex-stop.mjs"``). */
  command: string;
  /** Optional CWD override for the spawned shell. Defaults to ``tmpdir()``. */
  cwd?: string;
  /** Override the spawn function (used by tests). */
  spawnFn?: typeof spawn;
  /**
   * Override the user's shell. Defaults to ``$SHELL`` then ``/bin/sh`` on
   * POSIX (matches Codex's command-runner contract).
   */
  shell?: string;
  /** Hard timeout for the smoke-test child, in ms. */
  timeoutMs?: number;
}

export interface SmokeTestResult {
  ok: boolean;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Human-readable explanation when ``ok`` is ``false``. */
  failureReason?: string;
}

interface SpawnLike {
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void;
  on(event: "error", listener: (err: unknown) => void): void;
  stdin: { write: (data: string) => void; end: () => void };
  stdout: { on: (event: "data", listener: (chunk: Buffer) => void) => void };
  stderr: { on: (event: "data", listener: (chunk: Buffer) => void) => void };
  kill: (signal?: NodeJS.Signals) => void;
}

function pickShell(override?: string): { command: string; flag: string } {
  if (process.platform === "win32") {
    const cmd = override ?? process.env.COMSPEC ?? "cmd.exe";
    return { command: cmd, flag: "/C" };
  }
  const sh = override ?? process.env.SHELL ?? "/bin/sh";
  return { command: sh, flag: "-lc" };
}

/**
 * Synthetic Codex modern-hooks Stop payload. Only the two fields the
 * adapter reads (``hook_event_name`` and ``session_id``) are populated.
 * The session id is a random uuid v4 so the auth-gate path can be
 * exercised even when ``sessions.json`` is empty.
 */
function buildSmokeTestPayload(): string {
  return JSON.stringify({
    hook_event_name: "Stop",
    session_id: randomUUID(),
  });
}

/**
 * Drive the smoke-test described above. The function never throws on a
 * smoke-test failure — it returns an ``ok: false`` result and lets the
 * caller decide how loud to be about it (the CLI prints a friendly
 * message and exits non-zero).
 */
export async function runSmokeTest(
  opts: SmokeTestOptions,
): Promise<SmokeTestResult> {
  const { command: shellPath, flag } = pickShell(opts.shell);
  const cwd = opts.cwd ?? tmpdir();
  const timeoutMs = opts.timeoutMs ?? 15000;

  const spawnFn = opts.spawnFn ?? spawn;
  const child = spawnFn(shellPath, [flag, opts.command], {
    cwd,
    // Inherit but strip any auth token — this is the gate we want to hit.
    env: {
      ...process.env,
      MUSCLEMON_AUTH_TOKEN: "",
      // Force a transient state dir so the smoke test never touches the
      // user's real ~/.musclemon. The hook's resolveStateDir respects
      // this override.
      MUSCLEMON_STATE_DIR: join(tmpdir(), `musclemon-smoketest-${process.pid}`),
    },
    stdio: ["pipe", "pipe", "pipe"],
  }) as unknown as SpawnLike;

  return await new Promise<SmokeTestResult>((resolveResult) => {
    let stdout = "";
    let stderr = "";
    let settled = false;

    const settle = (result: SmokeTestResult) => {
      if (settled) return;
      settled = true;
      resolveResult(result);
    };

    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore — we're already on the timeout path.
      }
      settle({
        ok: false,
        exitCode: null,
        stdout,
        stderr,
        failureReason: `Smoke test timed out after ${timeoutMs}ms`,
      });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (errOrCode) => {
      clearTimeout(timer);
      const message =
        errOrCode instanceof Error ? errOrCode.message : String(errOrCode);
      settle({
        ok: false,
        exitCode: null,
        stdout,
        stderr,
        failureReason: `Failed to spawn smoke-test child: ${message}`,
      });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      const matchedWarning = stderr.includes(SMOKE_TEST_EXPECTED_WARN);
      const ok = code === 0 && matchedWarning;
      let failureReason: string | undefined;
      if (code !== 0) {
        failureReason = `Hook exited with code ${code} (expected 0).`;
      } else if (!matchedWarning) {
        failureReason =
          "Hook ran but did not emit the expected auth-gate warning. " +
          "The bin path may be stale, or the shell did not pass stdin through.";
      }
      settle({ ok, exitCode: code, stdout, stderr, failureReason });
    });

    child.stdin.write(buildSmokeTestPayload());
    child.stdin.end();
  });
}
