# @musclemon/cli-hooks

Hook adapters that bridge Claude Code **and** OpenAI Codex CLI sessions to
the Musclemon backend. Both CLIs emit the same two lifecycle events under
different transport conventions; this package normalizes them so the backend
sees one shape:

- **`Stop`** — when a CLI session ends a turn, post the end timestamp to the
  backend so the session can be closed out.
- **`UserPromptSubmit`** — when the user submits a new prompt, bump a local
  per-session turn counter and PATCH the backend with the new
  `last_activity_at`, `status: "active"`, and `turn_count`. This captures
  active turn starts and keeps the session activity state fresh so idle and
  cumulative-time triggers can fire correctly.

The Codex adapters additionally accept Codex's legacy `notify` program shape
(JSON appended as the final argv argument carrying an `agent-turn-complete`
payload) — see the **Codex CLI** section below.

## What ships

- `dist/bin/claude-stop.mjs` and `dist/bin/claude-prompt-submit.mjs` — Node
  entry points for the Claude Code hooks.
- `dist/bin/codex-stop.mjs`, `dist/bin/codex-prompt-submit.mjs`, and
  `dist/bin/codex-notify.mjs` — Node entry points for the Codex CLI hooks
  (modern hooks engine + legacy notify program).
- `dist/bin/codex-install.mjs` — install/verify CLI for the Codex hooks
  (registers them into `~/.codex/hooks.json` and runs a smoke test).
- `dist/adapters/claude-code-stop.js`,
  `dist/adapters/claude-code-prompt-submit.js`,
  `dist/adapters/codex-cli-stop.js`,
  `dist/adapters/codex-cli-prompt-submit.js`, and
  `dist/adapters/codex-event.js` (shared modern/legacy parser).
- Companion `state`, `wire`, `post-end`, `patch-heartbeat`, and `config`
  modules under `dist/` — adapter-neutral and shared by both CLIs.

## Build

The hook runs from the compiled output, so the `dist/` tree must exist before
Claude Code fires the hook.

```bash
# from the repository root
npm install
npm --workspace @musclemon/cli-hooks run build
```

The build emits `dist/bin/claude-stop.mjs`,
`dist/bin/claude-prompt-submit.mjs`, `dist/bin/codex-stop.mjs`,
`dist/bin/codex-prompt-submit.mjs`, and `dist/bin/codex-notify.mjs` with the
executable bit set. Re-run after any change in `packages/cli-hooks/src`.

## Register the hooks

Claude Code reads hook configuration from three locations. Pick whichever scope
matches how you want the hook to apply (more local wins on conflict):

1. **Project-shared** — `.claude/settings.json` at the repo root. Checked into
   version control; everyone working in the repo gets the hook.
2. **Project-local** — `.claude/settings.local.json` at the repo root.
   Gitignored by convention; use it to override the shared file on your machine.
3. **User-global** — `~/.claude/settings.json`. Applies to every project on
   your machine.

This repo already ships a project-shared registration in
[`.claude/settings.json`](../../.claude/settings.json):

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR/packages/cli-hooks/dist/bin/claude-stop.mjs\""
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node \"$CLAUDE_PROJECT_DIR/packages/cli-hooks/dist/bin/claude-prompt-submit.mjs\""
          }
        ]
      }
    ]
  }
}
```

`$CLAUDE_PROJECT_DIR` is set by Claude Code to the absolute path of the project
root, so the same JSON works on every machine after `npm run build`. The outer
matcher object is empty for both events because neither Claude Code's `Stop`
event nor `UserPromptSubmit` event has a matcher field — leaving it empty
registers the hook for every fire.

### Per-machine override

If you need a different command on your machine (e.g. point at a checked-out
copy outside the repo, or disable the hook locally), drop a
`.claude/settings.local.json` next to the shared file. Example that disables
the hook for your workspace:

```json
{
  "hooks": {
    "Stop": []
  }
}
```

### User-global install

To register the hook outside this repo (e.g. for a checkout you keep in
`~/code/musclemon`), edit `~/.claude/settings.json` and use an absolute path:

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /Users/you/code/musclemon/packages/cli-hooks/dist/bin/claude-stop.mjs"
          }
        ]
      }
    ]
  }
}
```

## Environment variables

Set these in the shell that launches Claude Code (or in a `.env` loaded by your
shell). Claude Code passes the parent environment through to hook commands.

| Variable                | Default                   | Purpose                                                              |
| ----------------------- | ------------------------- | -------------------------------------------------------------------- |
| `MUSCLEMON_API_BASE`    | `http://127.0.0.1:8000`   | Origin of the Musclemon FastAPI backend.                             |
| `MUSCLEMON_AUTH_TOKEN`  | _unset_                   | Bearer token for the API. If missing, the hook warns and skips POST. |
| `MUSCLEMON_STATE_DIR`   | `~/.musclemon`            | Local mapping + retry queue directory.                               |
| `MUSCLEMON_HOOK_STRICT` | `0`                       | Set to `1` to exit non-zero on missing token, missing mapping, or queue failure (useful in CI). |

Neither hook reads `transcript_path` from the event payload, and the
`UserPromptSubmit` hook explicitly ignores the `prompt` field that Claude
provides. Only the resolved session id, the relevant timestamp, and (for
`UserPromptSubmit`) the local turn counter leave the device.

## Local state files

The hooks share a state directory at `MUSCLEMON_STATE_DIR` (defaults to
`~/.musclemon`):

- `sessions.json` — Claude → Musclemon session-id mappings, written by the
  desktop companion when a session opens.
- `turn-counts.json` — per-Musclemon-session turn counter, bumped by the
  `UserPromptSubmit` hook so each heartbeat advertises the right
  `turn_count`.
- `queue/end-events.ndjson` — failed `Stop` POSTs queued for retry.
- `queue/heartbeat-events.ndjson` — failed `UserPromptSubmit` PATCHes queued
  for retry.

## Verify the hooks fire

After registering and building:

1. Start Claude Code in this repo.
2. Run `/hooks` inside Claude Code and confirm `Stop` and `UserPromptSubmit`
   each list the corresponding `node "$CLAUDE_PROJECT_DIR/.../*.mjs"` command.
3. Submit any prompt — watch the FastAPI logs for
   `PATCH /v1/sessions/{id}` carrying `status: "active"` and a rising
   `turn_count`. Failed PATCHes land in `~/.musclemon/queue/heartbeat-events.ndjson`.
4. End the conversation (Stop event). Watch for `POST /v1/sessions/{id}/end`
   or a queued entry in `~/.musclemon/queue/end-events.ndjson`.

You can also dry-run either adapter without Claude Code:

```bash
echo '{"session_id":"<musclemon-uuid-v4>","hook_event_name":"Stop"}' \
  | MUSCLEMON_AUTH_TOKEN=dev-token \
    node packages/cli-hooks/dist/bin/claude-stop.mjs

echo '{"session_id":"<musclemon-uuid-v4>","hook_event_name":"UserPromptSubmit"}' \
  | MUSCLEMON_AUTH_TOKEN=dev-token \
    node packages/cli-hooks/dist/bin/claude-prompt-submit.mjs
```

## Codex CLI

The Codex hooks share the same `post-end` / `patch-heartbeat` / `state` /
`wire` core as the Claude hooks; only payload parsing differs. Codex actually
ships **two coexisting hook surfaces** and this package supports both via a
single shared parser (`adapters/codex-event.ts`):

| Surface | Config key | Event coverage | Delivery |
| --- | --- | --- | --- |
| **Modern hooks engine** | `[hooks]` in `~/.codex/config.toml` or a sibling `~/.codex/hooks.json` | `Stop`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `SessionStart`, `PermissionRequest` | snake_case JSON object on **stdin** |
| **Legacy `notify` program** | `notify = ["…"]` in `~/.codex/config.toml` | `agent-turn-complete` only | kebab-case JSON appended as the **last argv argument**; stdin/stdout are nulled |

Modern Codex events use the same names Claude Code emits (by design — Codex's
docs explicitly state a `hooks.json` written for Claude Code can be reused).
Codex never fires a separate session-end event; its `Stop` is per-turn, just
like Claude Code's. The Musclemon adapter mirrors what the Claude `Stop`
adapter already does: each `Stop` fire posts to `POST /v1/sessions/{id}/end`.

### Install via CLI (recommended)

The package ships a `musclemon-codex-install` binary that writes the modern
hook entries into `~/.codex/hooks.json` and runs a smoke test against the
registered Stop bin in one shot. After `npm run build`:

```bash
# Install + smoke test in one shot.
node packages/cli-hooks/dist/bin/codex-install.mjs

# Equivalent if the package is on $PATH (e.g. inside a workspace install):
musclemon-codex-install
```

Subcommands:

| Subcommand | Purpose |
| --- | --- |
| _(default)_ | `install`, then `verify`. Skip the verify step with `--skip-verify`. |
| `install` | Register Stop + UserPromptSubmit into `~/.codex/hooks.json`. Idempotent — re-running upgrades a stale command path and never duplicates entries. |
| `uninstall` | Remove only Musclemon's entries; user-authored entries on the same events are preserved. |
| `status` | Print whether the hooks are registered and which command path each one points at. Exits `0` when both are registered, `1` otherwise. |
| `verify` | Run the smoke test described below against the currently-registered Stop bin. |
| `help` | Print full usage. |

Useful flags:

- `--codex-dir <path>` — write into a non-default Codex config layer (handy
  for CI dry runs and for users who keep `$CODEX_HOME` somewhere custom).
- `--bin-dir <path>` — point the registered command at a Codex bin location
  other than this package's own `dist/bin`. Lets you install from one
  checkout while running hooks from another.
- `--dry-run` — print the JSON we would write, without touching disk.
- `--skip-verify` — skip the smoke test in the default action.

Installer output looks like:

```text
$ musclemon-codex-install
Musclemon Codex hooks installed at /Users/you/.codex/hooks.json
  Stop:             node /Users/you/.../packages/cli-hooks/dist/bin/codex-stop.mjs
  UserPromptSubmit: node /Users/you/.../packages/cli-hooks/dist/bin/codex-prompt-submit.mjs
Running smoke test against: node /Users/you/.../codex-stop.mjs
Smoke test passed (exit 0, auth-gate warning observed).
The Codex Stop hook is wired correctly.
```

#### Smoke-test contract

`verify` (and the verify step inside the default action) drives the
registered Stop bin through its **auth gate** rather than hitting the live
backend:

1. Spawn the registered command exactly the way Codex would
   (`$SHELL -lc <command>`, JSON event written to stdin, then closed).
2. Send a synthetic modern-hooks `Stop` payload —
   `{"hook_event_name":"Stop","session_id":"<uuid>"}` — that omits every
   privacy-sensitive field.
3. Force `MUSCLEMON_AUTH_TOKEN=""` and a transient `MUSCLEMON_STATE_DIR` so
   the hook short-circuits before any network I/O.
4. Expect exit code `0` and the canonical
   `Musclemon: missing MUSCLEMON_AUTH_TOKEN; skipping session end POST.`
   warning on stderr.

Passing the smoke test proves: the Codex command path resolves, the bin
parses its stdin payload, and the adapter ran end-to-end up to the auth
gate. It does **not** require the FastAPI backend or a real auth token —
those are exercised separately by the dry-runs described below.

### Modern hooks engine — `~/.codex/config.toml`

The installer above writes a sibling `~/.codex/hooks.json` rather than
editing `config.toml`. If you'd rather wire the entries by hand into
`config.toml`, use the form below.


```toml
[hooks]
Stop = [
  { hooks = [
    { type = "command", command = "node /abs/path/to/musclemon/packages/cli-hooks/dist/bin/codex-stop.mjs" }
  ] }
]
UserPromptSubmit = [
  { hooks = [
    { type = "command", command = "node /abs/path/to/musclemon/packages/cli-hooks/dist/bin/codex-prompt-submit.mjs" }
  ] }
]
```

…or as a side file `~/.codex/hooks.json` (same outer shape as Claude's
`settings.json`):

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "node /abs/path/to/musclemon/packages/cli-hooks/dist/bin/codex-stop.mjs" }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "node /abs/path/to/musclemon/packages/cli-hooks/dist/bin/codex-prompt-submit.mjs" }
        ]
      }
    ]
  }
}
```

### Legacy `notify` program — `~/.codex/config.toml`

For users who can't enable the modern hooks engine, point Codex's legacy
`notify` at `codex-notify.mjs`:

```toml
notify = ["node", "/abs/path/to/musclemon/packages/cli-hooks/dist/bin/codex-notify.mjs"]
```

The shim reuses `codex-cli-stop.ts`; it auto-detects the legacy
argv-delivered payload and emits a session end event. Note that the legacy
notifier only fires `agent-turn-complete` (end-of-turn), so this surface
covers `Stop` only — there is no legacy equivalent of `UserPromptSubmit`,
and the modern engine is required for active-turn heartbeats.

### Privacy posture

Per the project's privacy constraints, the Codex adapter never reads:

- `prompt` (modern `UserPromptSubmit`),
- `last_assistant_message` (modern `Stop`),
- `last-assistant-message` / `input-messages` (legacy `agent-turn-complete`),
- `transcript_path`, `cwd`, `tool_input`, `tool_response`.

Only the resolved Musclemon session id, an end/heartbeat timestamp, and (for
heartbeats) the local turn counter ever leave the device. Codex's
authoritative `turn_id` is intentionally ignored — the backend's
`turn_count` stays a monotonic local counter so the heartbeat shape is
identical across CLIs.

### Dry-run

```bash
# Modern hooks engine — Stop on stdin
echo '{"session_id":"<musclemon-uuid-v4>","hook_event_name":"Stop"}' \
  | MUSCLEMON_AUTH_TOKEN=dev-token \
    node packages/cli-hooks/dist/bin/codex-stop.mjs

# Modern hooks engine — UserPromptSubmit on stdin
echo '{"session_id":"<musclemon-uuid-v4>","hook_event_name":"UserPromptSubmit"}' \
  | MUSCLEMON_AUTH_TOKEN=dev-token \
    node packages/cli-hooks/dist/bin/codex-prompt-submit.mjs

# Legacy notify — JSON as last argv argument; stdin nulled
MUSCLEMON_AUTH_TOKEN=dev-token \
  node packages/cli-hooks/dist/bin/codex-notify.mjs \
  '{"type":"agent-turn-complete","thread-id":"<musclemon-uuid-v4>"}' < /dev/null
```

See `README-codex-hook-surface.md` for the full event taxonomy and source
references.
