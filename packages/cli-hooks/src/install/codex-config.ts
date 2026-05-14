// Codex hooks.json install/uninstall logic for Musclemon.
//
// Codex's modern hooks engine reads hook configuration either from
// ``[hooks]`` in ``~/.codex/config.toml`` or from a sibling
// ``~/.codex/hooks.json`` whose outer shape mirrors Claude Code's
// ``settings.json``. We target ``hooks.json`` because:
//
//  1. It's pure JSON — safe to merge programmatically.
//  2. Editing the user's ``config.toml`` would risk mangling unrelated
//     options. Codex docs explicitly support a side-file ``hooks.json``
//     for exactly this reason.
//
// This module owns three pure-ish operations:
//
//  - ``readHooksJson``  — load + parse ``hooks.json`` (returning ``{}`` if
//    the file does not exist or is malformed).
//  - ``mergeMusclemonHooks`` — given the existing JSON object and the
//    desired hook command paths, return a new object with Musclemon's
//    entries injected (replacing any prior Musclemon entries by command
//    substring match, leaving unrelated user entries alone).
//  - ``writeHooksJson`` — atomically write the file back.
//
// The CLI shim wires these together; tests can drive them directly without
// touching the real ``~/.codex/`` directory.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Codex's modern hook engine accepts these event names. */
export const CODEX_HOOK_EVENTS = ["Stop", "UserPromptSubmit", "SessionStart"] as const;
export type CodexHookEvent = (typeof CODEX_HOOK_EVENTS)[number];

/** A Codex hook command — same shape Claude Code uses. */
export interface HookCommand {
  type: "command";
  command: string;
}

/** Codex matcher group — outer matcher is empty for Stop / UserPromptSubmit. */
export interface HookMatcherGroup {
  matcher?: string;
  hooks: HookCommand[];
}

/**
 * Top-level shape of ``~/.codex/hooks.json``. The ``hooks`` map is keyed by
 * Codex hook event name; each value is an array of matcher groups, each
 * carrying one or more concrete commands. Anything we don't recognize on
 * the input is preserved verbatim on output.
 */
export interface HooksJson {
  hooks?: Partial<Record<string, HookMatcherGroup[]>>;
  // Preserve anything else the user has placed in this file (matcherless
  // top-level keys, comments expressed as ``//`` JSON5? — only matters for
  // unknown JSON keys).
  [extra: string]: unknown;
}

/** Normalized identifiers for Musclemon's two Codex bins. */
export interface MusclemonCodexBinPaths {
  stop: string;
  promptSubmit: string;
  sessionStart: string;
}

export interface ResolveOptions {
  /** Override ``~/.codex`` (used by tests). */
  codexDir?: string;
  /** Override ``packages/cli-hooks/dist/bin`` (used by tests / monorepo dev). */
  binDir?: string;
  /** Override ``$HOME`` (used by tests). */
  home?: string;
}

/**
 * Resolve the Codex config directory we'll write into. Defaults to
 * ``$HOME/.codex``; ``codexDir`` and ``home`` overrides are intended for
 * tests.
 */
export function resolveCodexDir(opts: ResolveOptions = {}): string {
  if (opts.codexDir) return resolve(opts.codexDir);
  const home = opts.home ?? homedir();
  return join(home, ".codex");
}

/**
 * Resolve the absolute paths of Musclemon's Codex hook bins.
 *
 * Defaults to the package's own ``dist/bin/`` (computed from ``import.meta``-
 * shaped ``selfDistDir``); override via ``binDir`` for tests or for a
 * user-global install pointing at a checked-out copy.
 */
export function resolveBinPaths(
  selfDistDir: string,
  opts: ResolveOptions = {},
): MusclemonCodexBinPaths {
  const dir = opts.binDir ?? selfDistDir;
  return {
    stop: join(resolve(dir), "codex-stop.mjs"),
    promptSubmit: join(resolve(dir), "codex-prompt-submit.mjs"),
    sessionStart: join(resolve(dir), "codex-session-start.mjs"),
  };
}

// ---------------------------------------------------------------------------
// Identifying our own entries
// ---------------------------------------------------------------------------

/** Substrings that indicate a hook command was installed by Musclemon. */
export const MUSCLEMON_BIN_MARKERS = [
  "codex-stop.mjs",
  "codex-prompt-submit.mjs",
  "codex-session-start.mjs",
];

/**
 * Returns ``true`` if the command string looks like a Musclemon-installed
 * Codex hook command. We match on the bin filename only — that way a user
 * who renamed their checkout (or installed via npx) is still recognized.
 */
export function isMusclemonHookCommand(command: string): boolean {
  return MUSCLEMON_BIN_MARKERS.some((marker) => command.includes(marker));
}

function filterOutMusclemon(groups: HookMatcherGroup[]): HookMatcherGroup[] {
  const out: HookMatcherGroup[] = [];
  for (const group of groups) {
    const remaining = (group.hooks ?? []).filter(
      (h) => !(h?.type === "command" && isMusclemonHookCommand(h.command)),
    );
    if (remaining.length === 0) {
      // Group is empty after stripping our entry — drop it entirely so
      // we don't leave dangling ``[]`` matcher groups behind.
      continue;
    }
    out.push({ ...group, hooks: remaining });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Read / write
// ---------------------------------------------------------------------------

/**
 * Load ``hooks.json`` from the given Codex config dir. Returns an empty
 * object if the file does not exist or cannot be parsed (malformed JSON
 * is treated as "fresh start" so the install never blocks on user error;
 * the operator can rerun and overwrite cleanly).
 */
export async function readHooksJson(codexDir: string): Promise<HooksJson> {
  const path = join(codexDir, "hooks.json");
  try {
    const text = await readFile(path, "utf8");
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    return parsed as HooksJson;
  } catch {
    return {};
  }
}

/**
 * Inject Musclemon's two Codex hook entries into the given JSON tree.
 *
 * - Existing Musclemon entries (matched by command substring) are removed
 *   first, so re-running ``install`` is idempotent and can safely upgrade a
 *   stale path.
 * - Unrelated user entries are preserved.
 * - The matcher field is left empty on both events because Codex ignores
 *   matchers for ``Stop`` and ``UserPromptSubmit`` (per
 *   ``README-codex-hook-surface.md`` §4).
 */
export function mergeMusclemonHooks(
  existing: HooksJson,
  bins: MusclemonCodexBinPaths,
  nodeBin: string = "node",
): HooksJson {
  const next: HooksJson = { ...existing };
  const hooks: NonNullable<HooksJson["hooks"]> = { ...(existing.hooks ?? {}) };

  const stopExisting = filterOutMusclemon(hooks.Stop ?? []);
  hooks.Stop = [
    ...stopExisting,
    {
      hooks: [
        {
          type: "command",
          command: `${nodeBin} ${quoteIfNeeded(bins.stop)}`,
        },
      ],
    },
  ];

  const submitExisting = filterOutMusclemon(hooks.UserPromptSubmit ?? []);
  hooks.UserPromptSubmit = [
    ...submitExisting,
    {
      hooks: [
        {
          type: "command",
          command: `${nodeBin} ${quoteIfNeeded(bins.promptSubmit)}`,
        },
      ],
    },
  ];

  const sessionStartExisting = filterOutMusclemon(hooks.SessionStart ?? []);
  hooks.SessionStart = [
    ...sessionStartExisting,
    {
      hooks: [
        {
          type: "command",
          command: `${nodeBin} ${quoteIfNeeded(bins.sessionStart)}`,
        },
      ],
    },
  ];

  next.hooks = hooks;
  return next;
}

/**
 * Strip Musclemon's entries from the given JSON tree. Inverse of
 * ``mergeMusclemonHooks``.
 */
export function removeMusclemonHooks(existing: HooksJson): HooksJson {
  const next: HooksJson = { ...existing };
  if (!existing.hooks) return next;
  const hooks: NonNullable<HooksJson["hooks"]> = { ...existing.hooks };
  for (const event of CODEX_HOOK_EVENTS) {
    const stripped = filterOutMusclemon(hooks[event] ?? []);
    if (stripped.length === 0) {
      delete hooks[event];
    } else {
      hooks[event] = stripped;
    }
  }
  next.hooks = hooks;
  return next;
}

/**
 * Atomically write ``hooks.json``. We write to a temp file in the same
 * directory and rename so a crash mid-write can't corrupt the user's
 * config.
 */
export async function writeHooksJson(
  codexDir: string,
  data: HooksJson,
): Promise<string> {
  await mkdir(codexDir, { recursive: true });
  const path = join(codexDir, "hooks.json");
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  await rename(tmp, path);
  // mkdir on the parent in case the temp file landed in a freshly-created
  // dir (no-op if already there).
  void dirname;
  return path;
}

// ---------------------------------------------------------------------------
// Status helpers
// ---------------------------------------------------------------------------

export interface InstallStatus {
  /** Absolute path of the file we inspect. */
  hooksJsonPath: string;
  /** True if the file exists. */
  fileExists: boolean;
  /** True if a Musclemon Stop hook is registered. */
  stopRegistered: boolean;
  /** True if a Musclemon UserPromptSubmit hook is registered. */
  promptSubmitRegistered: boolean;
  sessionStartRegistered: boolean;
  /** Resolved Stop hook command if registered, else ``undefined``. */
  stopCommand?: string;
  /** Resolved UserPromptSubmit command if registered, else ``undefined``. */
  promptSubmitCommand?: string;
  sessionStartCommand?: string;
}

function findMusclemonCommand(
  groups: HookMatcherGroup[] | undefined,
  marker: string,
): string | undefined {
  for (const group of groups ?? []) {
    for (const hook of group.hooks ?? []) {
      if (
        hook?.type === "command" &&
        typeof hook.command === "string" &&
        hook.command.includes(marker)
      ) {
        return hook.command;
      }
    }
  }
  return undefined;
}

export async function getInstallStatus(codexDir: string): Promise<InstallStatus> {
  const hooksJsonPath = join(codexDir, "hooks.json");
  let fileExists = false;
  try {
    await readFile(hooksJsonPath, "utf8");
    fileExists = true;
  } catch {
    fileExists = false;
  }
  const data = await readHooksJson(codexDir);
  const stopCommand = findMusclemonCommand(
    data.hooks?.Stop,
    "codex-stop.mjs",
  );
  const promptSubmitCommand = findMusclemonCommand(
    data.hooks?.UserPromptSubmit,
    "codex-prompt-submit.mjs",
  );
  const sessionStartCommand = findMusclemonCommand(
    data.hooks?.SessionStart,
    "codex-session-start.mjs",
  );
  return {
    hooksJsonPath,
    fileExists,
    stopRegistered: stopCommand !== undefined,
    promptSubmitRegistered: promptSubmitCommand !== undefined,
    sessionStartRegistered: sessionStartCommand !== undefined,
    stopCommand,
    promptSubmitCommand,
    sessionStartCommand,
  };
}

// ---------------------------------------------------------------------------
// Internal
// ---------------------------------------------------------------------------

/**
 * Quote a path with double quotes if it contains a space. Codex executes
 * the ``command`` string through ``$SHELL -lc``, so the same quoting rules
 * as a shell apply. For paths without spaces, leave them un-quoted to match
 * the README's preferred form.
 */
function quoteIfNeeded(path: string): string {
  if (!/\s/.test(path)) return path;
  // Escape any pre-existing double quotes; rare on real paths but worth it.
  return `"${path.replace(/"/g, '\\"')}"`;
}
