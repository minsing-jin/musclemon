import { EventEmitter } from "node:events";

import { describe, expect, it, vi } from "vitest";

import {
  runSmokeTest,
  SMOKE_TEST_EXPECTED_WARN,
} from "../src/install/codex-verify";

interface FakeChildOptions {
  exitCode: number | null;
  stdoutChunks?: string[];
  stderrChunks?: string[];
  /** Throws "spawn error" before exit if true. */
  emitError?: boolean;
  /** Never exits if true (used to test the timeout path). */
  hang?: boolean;
}

class FakeChild extends EventEmitter {
  stdin = {
    chunks: [] as string[],
    write(data: string) {
      (this.chunks as string[]).push(data);
    },
    end() {},
  };
  stdout = new EventEmitter() as EventEmitter & {
    on: EventEmitter["on"];
  };
  stderr = new EventEmitter() as EventEmitter & {
    on: EventEmitter["on"];
  };
  killed = false;

  constructor(private opts: FakeChildOptions) {
    super();
    queueMicrotask(() => this.fire());
  }

  kill() {
    this.killed = true;
  }

  private fire() {
    for (const chunk of this.opts.stdoutChunks ?? []) {
      this.stdout.emit("data", Buffer.from(chunk));
    }
    for (const chunk of this.opts.stderrChunks ?? []) {
      this.stderr.emit("data", Buffer.from(chunk));
    }
    if (this.opts.emitError) {
      this.emit("error", new Error("spawn fake-failed"));
      return;
    }
    if (this.opts.hang) return;
    this.emit("exit", this.opts.exitCode);
  }
}

function fakeSpawn(opts: FakeChildOptions) {
  return vi.fn(() => new FakeChild(opts) as never);
}

describe("runSmokeTest", () => {
  it("reports ok when the hook exits 0 with the auth-gate warning", async () => {
    const result = await runSmokeTest({
      command: "node /abs/codex-stop.mjs",
      spawnFn: fakeSpawn({
        exitCode: 0,
        stderrChunks: [
          `${SMOKE_TEST_EXPECTED_WARN}\n`,
        ],
      }),
    });
    expect(result.ok).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.failureReason).toBeUndefined();
  });

  it("fails when the hook exits non-zero", async () => {
    const result = await runSmokeTest({
      command: "node /abs/codex-stop.mjs",
      spawnFn: fakeSpawn({
        exitCode: 1,
        stderrChunks: ["something blew up\n"],
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.exitCode).toBe(1);
    expect(result.failureReason).toContain("exited with code 1");
  });

  it("fails when the auth-gate warning is missing", async () => {
    const result = await runSmokeTest({
      command: "node /abs/codex-stop.mjs",
      spawnFn: fakeSpawn({
        exitCode: 0,
        stderrChunks: ["no warning emitted\n"],
      }),
    });
    expect(result.ok).toBe(false);
    expect(result.failureReason).toContain("did not emit the expected");
  });

  it("fails when spawn errors", async () => {
    const result = await runSmokeTest({
      command: "node /missing/codex-stop.mjs",
      spawnFn: fakeSpawn({ exitCode: null, emitError: true }),
    });
    expect(result.ok).toBe(false);
    expect(result.failureReason).toContain("Failed to spawn");
  });

  it("times out a hung child", async () => {
    const result = await runSmokeTest({
      command: "node /abs/codex-stop.mjs",
      spawnFn: fakeSpawn({ exitCode: null, hang: true }),
      timeoutMs: 30,
    });
    expect(result.ok).toBe(false);
    expect(result.failureReason).toContain("timed out");
  });
});
