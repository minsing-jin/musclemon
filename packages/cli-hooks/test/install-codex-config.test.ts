import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  getInstallStatus,
  isMusclemonHookCommand,
  mergeMusclemonHooks,
  readHooksJson,
  removeMusclemonHooks,
  resolveBinPaths,
  resolveCodexDir,
  writeHooksJson,
} from "../src/install/codex-config";

const tempDirs: string[] = [];

async function tempCodexDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "musclemon-codex-cfg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe("isMusclemonHookCommand", () => {
  it("recognizes our Codex bin filenames anywhere in the command", () => {
    expect(
      isMusclemonHookCommand(
        "node /Users/me/code/musclemon/packages/cli-hooks/dist/bin/codex-stop.mjs",
      ),
    ).toBe(true);
    expect(
      isMusclemonHookCommand("node /opt/x/codex-prompt-submit.mjs"),
    ).toBe(true);
    expect(
      isMusclemonHookCommand("node /opt/x/codex-session-start.mjs"),
    ).toBe(true);
  });

  it("ignores unrelated commands", () => {
    expect(isMusclemonHookCommand("node /opt/x/other-hook.mjs")).toBe(false);
    expect(isMusclemonHookCommand("/usr/local/bin/echo hi")).toBe(false);
  });
});

describe("resolveCodexDir", () => {
  it("defaults to ~/.codex", () => {
    expect(resolveCodexDir({ home: "/tmp/me" })).toBe("/tmp/me/.codex");
  });
  it("respects an explicit override", () => {
    expect(resolveCodexDir({ codexDir: "/tmp/elsewhere" })).toBe(
      "/tmp/elsewhere",
    );
  });
});

describe("resolveBinPaths", () => {
  it("appends the Codex bin filenames to dist/bin", () => {
    const bins = resolveBinPaths("/abs/dist/bin");
    expect(bins.stop).toBe("/abs/dist/bin/codex-stop.mjs");
    expect(bins.promptSubmit).toBe(
      "/abs/dist/bin/codex-prompt-submit.mjs",
    );
    expect(bins.sessionStart).toBe(
      "/abs/dist/bin/codex-session-start.mjs",
    );
  });

  it("respects the binDir override", () => {
    const bins = resolveBinPaths("/ignored", { binDir: "/abs/elsewhere" });
    expect(bins.stop).toBe("/abs/elsewhere/codex-stop.mjs");
  });
});

describe("readHooksJson / writeHooksJson", () => {
  it("returns {} for a missing file", async () => {
    const dir = await tempCodexDir();
    expect(await readHooksJson(dir)).toEqual({});
  });

  it("returns {} for a malformed file (does not throw)", async () => {
    const dir = await tempCodexDir();
    await writeFile(join(dir, "hooks.json"), "{not valid", "utf8");
    expect(await readHooksJson(dir)).toEqual({});
  });

  it("round-trips a valid object", async () => {
    const dir = await tempCodexDir();
    const data = { hooks: { Stop: [] }, custom: 42 };
    await writeHooksJson(dir, data);
    const read = await readHooksJson(dir);
    expect(read).toEqual(data);
    // Pretty-printed with trailing newline.
    const raw = await readFile(join(dir, "hooks.json"), "utf8");
    expect(raw.endsWith("\n")).toBe(true);
    expect(raw).toContain("  ");
  });

  it("writes atomically (no .tmp left behind on success)", async () => {
    const dir = await tempCodexDir();
    await writeHooksJson(dir, { hooks: {} });
    const tmpExists = await readFile(
      join(dir, `hooks.json.tmp-${process.pid}`),
      "utf8",
    ).then(
      () => true,
      () => false,
    );
    expect(tmpExists).toBe(false);
  });
});

describe("mergeMusclemonHooks", () => {
  const bins = {
    stop: "/abs/dist/bin/codex-stop.mjs",
    promptSubmit: "/abs/dist/bin/codex-prompt-submit.mjs",
    sessionStart: "/abs/dist/bin/codex-session-start.mjs",
  };

  it("creates fresh entries when hooks.json is empty", () => {
    const out = mergeMusclemonHooks({}, bins);
    expect(out.hooks?.Stop).toEqual([
      {
        hooks: [
          { type: "command", command: "node /abs/dist/bin/codex-stop.mjs" },
        ],
      },
    ]);
    expect(out.hooks?.UserPromptSubmit).toEqual([
      {
        hooks: [
          {
            type: "command",
            command: "node /abs/dist/bin/codex-prompt-submit.mjs",
          },
        ],
      },
    ]);
    expect(out.hooks?.SessionStart).toEqual([
      {
        hooks: [
          {
            type: "command",
            command: "node /abs/dist/bin/codex-session-start.mjs",
          },
        ],
      },
    ]);
  });

  it("preserves unrelated user entries on the same events", () => {
    const out = mergeMusclemonHooks(
      {
        hooks: {
          Stop: [
            {
              hooks: [
                { type: "command", command: "node /opt/user/other-hook.mjs" },
              ],
            },
          ],
        },
      },
      bins,
    );
    const stop = out.hooks!.Stop!;
    expect(stop).toHaveLength(2);
    expect(stop[0].hooks[0].command).toBe("node /opt/user/other-hook.mjs");
    expect(stop[1].hooks[0].command).toBe(
      "node /abs/dist/bin/codex-stop.mjs",
    );
  });

  it("is idempotent — re-running replaces an existing Musclemon entry", () => {
    const first = mergeMusclemonHooks({}, bins);
    const second = mergeMusclemonHooks(first, bins);
    expect(second.hooks!.Stop).toEqual(first.hooks!.Stop);
    expect(second.hooks!.Stop).toHaveLength(1);
  });

  it("upgrades a stale Musclemon command path", () => {
    const stale = {
      hooks: {
        Stop: [
          {
            hooks: [
              {
                type: "command" as const,
                command: "node /stale/path/codex-stop.mjs",
              },
            ],
          },
        ],
      },
    };
    const out = mergeMusclemonHooks(stale, bins);
    const stop = out.hooks!.Stop!;
    expect(stop).toHaveLength(1);
    expect(stop[0].hooks[0].command).toBe(
      "node /abs/dist/bin/codex-stop.mjs",
    );
  });

  it("preserves unknown top-level keys", () => {
    const out = mergeMusclemonHooks(
      { other_top_level_setting: { foo: 1 } } as never,
      bins,
    );
    expect(out["other_top_level_setting"]).toEqual({ foo: 1 });
  });

  it("quotes paths containing spaces", () => {
    const out = mergeMusclemonHooks({}, {
      stop: "/Users/with space/codex-stop.mjs",
      promptSubmit: "/Users/with space/codex-prompt-submit.mjs",
      sessionStart: "/Users/with space/codex-session-start.mjs",
    });
    expect(out.hooks!.Stop![0].hooks[0].command).toBe(
      'node "/Users/with space/codex-stop.mjs"',
    );
  });
});

describe("removeMusclemonHooks", () => {
  const bins = {
    stop: "/abs/dist/bin/codex-stop.mjs",
    promptSubmit: "/abs/dist/bin/codex-prompt-submit.mjs",
    sessionStart: "/abs/dist/bin/codex-session-start.mjs",
  };

  it("removes only Musclemon entries; user entries stay", () => {
    const merged = mergeMusclemonHooks(
      {
        hooks: {
          Stop: [
            {
              hooks: [
                { type: "command", command: "node /opt/user/other-hook.mjs" },
              ],
            },
          ],
        },
      },
      bins,
    );
    const after = removeMusclemonHooks(merged);
    expect(after.hooks!.Stop).toEqual([
      {
        hooks: [
          { type: "command", command: "node /opt/user/other-hook.mjs" },
        ],
      },
    ]);
    expect(after.hooks!.UserPromptSubmit).toBeUndefined();
  });

  it("drops events that become empty", () => {
    const merged = mergeMusclemonHooks({}, bins);
    const after = removeMusclemonHooks(merged);
    expect(after.hooks!.Stop).toBeUndefined();
    expect(after.hooks!.UserPromptSubmit).toBeUndefined();
    expect(after.hooks!.SessionStart).toBeUndefined();
  });
});

describe("getInstallStatus", () => {
  const bins = {
    stop: "/abs/dist/bin/codex-stop.mjs",
    promptSubmit: "/abs/dist/bin/codex-prompt-submit.mjs",
    sessionStart: "/abs/dist/bin/codex-session-start.mjs",
  };

  it("reports all unregistered when hooks.json does not exist", async () => {
    const dir = await tempCodexDir();
    const s = await getInstallStatus(dir);
    expect(s.fileExists).toBe(false);
    expect(s.stopRegistered).toBe(false);
    expect(s.promptSubmitRegistered).toBe(false);
    expect(s.sessionStartRegistered).toBe(false);
  });

  it("reports all registered after install", async () => {
    const dir = await tempCodexDir();
    await writeHooksJson(dir, mergeMusclemonHooks({}, bins));
    const s = await getInstallStatus(dir);
    expect(s.fileExists).toBe(true);
    expect(s.stopRegistered).toBe(true);
    expect(s.promptSubmitRegistered).toBe(true);
    expect(s.sessionStartRegistered).toBe(true);
    expect(s.stopCommand).toContain("codex-stop.mjs");
    expect(s.promptSubmitCommand).toContain("codex-prompt-submit.mjs");
    expect(s.sessionStartCommand).toContain("codex-session-start.mjs");
  });
});
