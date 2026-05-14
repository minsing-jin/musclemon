import { mkdtemp, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { parseArgs, runCodexInstallCli } from "../src/install/codex-cli";
import { SMOKE_TEST_EXPECTED_WARN } from "../src/install/codex-verify";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = resolve(__dirname, "..");
const REAL_DIST_BIN = resolve(PACKAGE_ROOT, "dist/bin");

const tempDirs: string[] = [];

async function tempCodexDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-codex-cli-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("parseArgs", () => {
  it("defaults to 'default' subcommand with no flags", () => {
    expect(parseArgs([])).toEqual({
      command: "default",
      dryRun: false,
      skipVerify: false,
      help: false,
    });
  });

  it("parses subcommands", () => {
    expect(parseArgs(["install"]).command).toBe("install");
    expect(parseArgs(["uninstall"]).command).toBe("uninstall");
    expect(parseArgs(["status"]).command).toBe("status");
    expect(parseArgs(["verify"]).command).toBe("verify");
    expect(parseArgs(["help"]).command).toBe("help");
  });

  it("parses --codex-dir / --bin-dir / --dry-run / --skip-verify", () => {
    const out = parseArgs([
      "install",
      "--codex-dir",
      "/tmp/c",
      "--bin-dir",
      "/tmp/b",
      "--dry-run",
      "--skip-verify",
    ]);
    expect(out.codexDir).toBe("/tmp/c");
    expect(out.binDir).toBe("/tmp/b");
    expect(out.dryRun).toBe(true);
    expect(out.skipVerify).toBe(true);
  });

  it("treats unknown flags as a request for help", () => {
    expect(parseArgs(["--what-the-heck"]).help).toBe(true);
  });
});

function captureStreams() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out: (t: string) => out.push(t),
    err: (t: string) => err.push(t),
    stdout: () => out.join(""),
    stderr: () => err.join(""),
  };
}

describe("runCodexInstallCli", () => {

  it("install creates hooks.json with all events registered", async () => {
    const codexDir = await tempCodexDir();
    const streams = captureStreams();
    const code = await runCodexInstallCli(["install", "--bin-dir", "/abs/dist/bin"], {
      selfDistDir: "/ignored",
      codexDir,
      out: streams.out,
      err: streams.err,
    });
    expect(code).toBe(0);
    const written = JSON.parse(
      await readFile(join(codexDir, "hooks.json"), "utf8"),
    );
    expect(written.hooks.Stop[0].hooks[0].command).toBe(
      "node /abs/dist/bin/codex-stop.mjs",
    );
    expect(written.hooks.UserPromptSubmit[0].hooks[0].command).toBe(
      "node /abs/dist/bin/codex-prompt-submit.mjs",
    );
    expect(written.hooks.SessionStart[0].hooks[0].command).toBe(
      "node /abs/dist/bin/codex-session-start.mjs",
    );
    expect(streams.stdout()).toContain("Musclemon Codex hooks installed");
  });

  it("install --dry-run prints JSON and writes nothing", async () => {
    const codexDir = await tempCodexDir();
    const streams = captureStreams();
    const code = await runCodexInstallCli(
      ["install", "--bin-dir", "/abs/dist/bin", "--dry-run"],
      {
        selfDistDir: "/ignored",
        codexDir,
        out: streams.out,
        err: streams.err,
      },
    );
    expect(code).toBe(0);
    expect(existsSync(join(codexDir, "hooks.json"))).toBe(false);
    expect(streams.stdout()).toContain("Would write");
    expect(streams.stdout()).toContain("codex-stop.mjs");
  });

  it("status returns 1 when nothing is installed and 0 once installed", async () => {
    const codexDir = await tempCodexDir();
    const before = captureStreams();
    const beforeCode = await runCodexInstallCli(["status"], {
      selfDistDir: "/ignored",
      codexDir,
      out: before.out,
      err: before.err,
    });
    expect(beforeCode).toBe(1);
    expect(before.stdout()).toContain("not registered");

    await runCodexInstallCli(
      ["install", "--bin-dir", "/abs/dist/bin"],
      { selfDistDir: "/ignored", codexDir, out: () => {}, err: () => {} },
    );

    const after = captureStreams();
    const afterCode = await runCodexInstallCli(["status"], {
      selfDistDir: "/ignored",
      codexDir,
      out: after.out,
      err: after.err,
    });
    expect(afterCode).toBe(0);
    expect(after.stdout()).toContain("registered");
    expect(after.stdout()).toContain("codex-stop.mjs");
  });

  it("uninstall removes Musclemon entries", async () => {
    const codexDir = await tempCodexDir();
    await runCodexInstallCli(
      ["install", "--bin-dir", "/abs/dist/bin"],
      { selfDistDir: "/ignored", codexDir, out: () => {}, err: () => {} },
    );
    const code = await runCodexInstallCli(["uninstall"], {
      selfDistDir: "/ignored",
      codexDir,
      out: () => {},
      err: () => {},
    });
    expect(code).toBe(0);
    const data = JSON.parse(
      await readFile(join(codexDir, "hooks.json"), "utf8"),
    );
    expect(data.hooks.Stop).toBeUndefined();
    expect(data.hooks.UserPromptSubmit).toBeUndefined();
    expect(data.hooks.SessionStart).toBeUndefined();
  });

  it("verify fails clearly when nothing is installed yet", async () => {
    const codexDir = await tempCodexDir();
    const streams = captureStreams();
    const code = await runCodexInstallCli(["verify"], {
      selfDistDir: "/ignored",
      codexDir,
      out: streams.out,
      err: streams.err,
    });
    expect(code).toBe(1);
    expect(streams.stderr()).toContain("no Codex Stop hook registered");
  });

  it("verify uses the smoke-test runner against the registered command", async () => {
    const codexDir = await tempCodexDir();
    await runCodexInstallCli(
      ["install", "--bin-dir", "/abs/dist/bin"],
      { selfDistDir: "/ignored", codexDir, out: () => {}, err: () => {} },
    );
    const smokeTest = vi.fn(async () => ({
      ok: true,
      exitCode: 0,
      stdout: "",
      stderr: SMOKE_TEST_EXPECTED_WARN,
    }));
    const streams = captureStreams();
    const code = await runCodexInstallCli(["verify"], {
      selfDistDir: "/ignored",
      codexDir,
      out: streams.out,
      err: streams.err,
      smokeTest,
    });
    expect(code).toBe(0);
    expect(smokeTest).toHaveBeenCalledOnce();
    expect(smokeTest.mock.calls[0][0].command).toBe(
      "node /abs/dist/bin/codex-stop.mjs",
    );
    expect(streams.stdout()).toContain("Smoke test passed");
  });

  it("verify reports failure and surfaces stderr on a bad smoke test", async () => {
    const codexDir = await tempCodexDir();
    await runCodexInstallCli(
      ["install", "--bin-dir", "/abs/dist/bin"],
      { selfDistDir: "/ignored", codexDir, out: () => {}, err: () => {} },
    );
    const smokeTest = vi.fn(async () => ({
      ok: false,
      exitCode: 1,
      stdout: "",
      stderr: "boom",
      failureReason: "Hook exited with code 1 (expected 0).",
    }));
    const streams = captureStreams();
    const code = await runCodexInstallCli(["verify"], {
      selfDistDir: "/ignored",
      codexDir,
      out: streams.out,
      err: streams.err,
      smokeTest,
    });
    expect(code).toBe(1);
    expect(streams.stderr()).toContain("Smoke test FAILED");
    expect(streams.stderr()).toContain("boom");
  });

  it("default action runs install + verify in sequence", async () => {
    const codexDir = await tempCodexDir();
    const smokeTest = vi.fn(async () => ({
      ok: true,
      exitCode: 0,
      stdout: "",
      stderr: SMOKE_TEST_EXPECTED_WARN,
    }));
    const streams = captureStreams();
    const code = await runCodexInstallCli(
      ["--bin-dir", "/abs/dist/bin"],
      {
        selfDistDir: "/ignored",
        codexDir,
        out: streams.out,
        err: streams.err,
        smokeTest,
      },
    );
    expect(code).toBe(0);
    expect(streams.stdout()).toContain("Musclemon Codex hooks installed");
    expect(streams.stdout()).toContain("Smoke test passed");
    expect(existsSync(join(codexDir, "hooks.json"))).toBe(true);
  });

  it("default action with --skip-verify writes config but skips smoke test", async () => {
    const codexDir = await tempCodexDir();
    const smokeTest = vi.fn();
    const code = await runCodexInstallCli(
      ["--bin-dir", "/abs/dist/bin", "--skip-verify"],
      {
        selfDistDir: "/ignored",
        codexDir,
        out: () => {},
        err: () => {},
        smokeTest: smokeTest as never,
      },
    );
    expect(code).toBe(0);
    expect(smokeTest).not.toHaveBeenCalled();
    expect(existsSync(join(codexDir, "hooks.json"))).toBe(true);
  });

  it("help prints usage and exits 0", async () => {
    const streams = captureStreams();
    const code = await runCodexInstallCli(["help"], {
      selfDistDir: "/ignored",
      out: streams.out,
      err: streams.err,
    });
    expect(code).toBe(0);
    expect(streams.stdout()).toContain("musclemon-codex-install");
    expect(streams.stdout()).toContain("SUBCOMMANDS");
  });
});

// End-to-end test: drive the real Codex Stop bin via the smoke-test runner.
// Skipped automatically if the package hasn't been built yet (no dist/bin).
const E2E = existsSync(join(REAL_DIST_BIN, "codex-stop.mjs"))
  ? describe
  : describe.skip;

E2E("end-to-end: install then real-bin verify", () => {
  it(
    "spawns the registered Codex Stop bin and confirms the auth-gate warning",
    async () => {
      const codexDir = await tempCodexDir();
      const code = await runCodexInstallCli(
        ["install", "--bin-dir", REAL_DIST_BIN],
        { selfDistDir: REAL_DIST_BIN, codexDir, out: () => {}, err: () => {} },
      );
      expect(code).toBe(0);

      const streams = captureStreams();
      const verifyCode = await runCodexInstallCli(["verify"], {
        selfDistDir: REAL_DIST_BIN,
        codexDir,
        out: streams.out,
        err: streams.err,
      });
      expect(verifyCode).toBe(0);
      expect(streams.stdout()).toContain("Smoke test passed");
    },
    20_000,
  );
});
