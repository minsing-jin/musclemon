# Codex CLI hook surface — research notes (sub-AC 3.1)

Audience: implementers of the Codex CLI adapters in `@musclemon/cli-hooks`.

Goal: document the OpenAI Codex CLI session/turn lifecycle hook surface as it
ships today, define the canonical Codex event taxonomy, and map each Codex
event/payload field to the Claude Code hook contract that Musclemon already
consumes (`Stop`, `UserPromptSubmit`). The mapping is what lets the planned
adapter pattern in `packages/cli-hooks/src/adapters/` produce the same
`postSessionEnd(...)` and `patchSessionHeartbeat(...)` calls regardless of
which CLI fired the hook.

All Codex schemas below are taken verbatim from the canonical Rust source in
the [`openai/codex`](https://github.com/openai/codex) repository
(`codex-rs/hooks/src/`). The developer-portal docs at
`developers.openai.com/codex/hooks` are the user-facing summary of the same
contract.

---

## 1. Two coexisting Codex hook surfaces

Codex actually ships **two** related hook surfaces. Both must be supported by
the Musclemon adapter, but they have very different shapes:

| Surface | Config key | Event coverage | Delivery | Lifetime |
| --- | --- | --- | --- | --- |
| **Modern hooks engine** (`codex-rs/hooks/`) | `[hooks]` in `config.toml` and/or `hooks.json` in the active config layer | `PreToolUse`, `PermissionRequest`, `PostToolUse`, `SessionStart`, `UserPromptSubmit`, `Stop` | JSON payload on **stdin**; structured JSON on stdout for return decisions | Synchronous; Codex blocks on the hook up to its configured timeout |
| **Legacy `notify` program** (`legacy_notify.rs`) | `notify = ["…"]` in `config.toml` | Single event: `agent-turn-complete` | JSON payload appended as the **last argv argument** | Fire-and-forget (`spawn`, stdin/stdout/stderr nulled) |

The modern hook events are the same names Claude Code emits, by design — the
intent is that a `hooks.json` written for Claude Code can be dropped into a
Codex config layer and behave the same way. The legacy `notify` program
predates the unified engine and uses a different (kebab-case) shape; it remains
supported for backwards compatibility and is the simplest place to integrate
when only end-of-turn signalling is needed.

Confirmed event list (canonical):

```rust
// codex-rs/hooks/src/lib.rs
pub const HOOK_EVENT_NAMES: [&str; 6] = [
    "PreToolUse",
    "PermissionRequest",
    "PostToolUse",
    "SessionStart",
    "UserPromptSubmit",
    "Stop",
];
```

**Notably absent** from Codex versus Claude Code:

- No `SessionEnd`. Codex never fires an event when the whole session
  terminates; `Stop` is per-turn only. End-of-session is approximated by the
  last `Stop` plus client idle, exactly as the existing Claude adapter does
  (Claude Code's `Stop` is also per-turn).
- No `Notification`. Claude Code's idle / "needs attention" event has no
  Codex equivalent. The legacy `notify` program partially fills this gap for
  end-of-turn only.
- No `SubagentStop`. Codex has no Task subagent surface to fire one.
- No `PreCompact`. Codex's compaction model is different and doesn't expose a
  hook today.

These absences are not blockers for Musclemon — the only Claude Code hooks the
project consumes today are `Stop` and `UserPromptSubmit`, both of which Codex
also emits.

---

## 2. Modern hooks: invocation contract

From `codex-rs/hooks/src/engine/command_runner.rs`:

- The handler `command` string is run through the user's shell:
  - POSIX: `"$SHELL" -lc <command>` (default `/bin/sh -lc`)
  - Windows: `%COMSPEC% /C <command>` (default `cmd.exe /C`)
- `cwd` is set to the session's working directory.
- The serialized JSON input is written to the child's **stdin**, then stdin is
  closed. Nothing is appended to argv.
- `stdout` and `stderr` are captured.
- A per-handler timeout (default 600s for non-prompt events, 5s for
  `UserPromptSubmit` in tests) terminates the child if exceeded.
- Per-handler env vars from the config can be injected; plugins additionally
  get `PLUGIN_ROOT`, `PLUGIN_DATA`, plus `CLAUDE_PLUGIN_ROOT`/`CLAUDE_PLUGIN_DATA`
  aliases for cross-CLI plugin compat.

Output protocol summary (varies per event; see §4):

| Exit code | Behavior |
| --- | --- |
| `0`, empty stdout | No-op, success |
| `0`, JSON object on stdout | Parsed against the per-event output schema |
| `0`, plain non-JSON stdout (`SessionStart`, `UserPromptSubmit` only) | Treated as `additionalContext` injected into the model |
| `2` (`UserPromptSubmit`, `Stop` only) | Stderr is treated as a blocking reason / continuation prompt |
| Any other non-zero | Failure, no decision |

The "universal" output fields (`continue`, `stopReason`, `suppressOutput`,
`systemMessage`) are accepted on every event. `decision: "block"` plus
`reason` is the Claude-style block protocol; Codex parses it for
`UserPromptSubmit`, `PostToolUse`, and `Stop`.

---

## 3. Modern hooks: input schemas (event taxonomy)

All schemas are `deny_unknown_fields` and use snake_case keys. The fields are
extracted directly from the Rust types in `codex-rs/hooks/src/schema.rs`.

### 3.1 `SessionStart`

Fires when a new session begins, when a session is resumed, or when the user
clears the conversation. The `source` field discriminates these.

```json
{
  "session_id": "<thread-id (uuid-like)>",
  "transcript_path": "/abs/path/to/rollout.jsonl" /* or null */,
  "cwd": "/abs/path",
  "hook_event_name": "SessionStart",
  "model": "<model slug>",
  "permission_mode": "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions",
  "source": "startup" | "resume" | "clear"
}
```

Notes:
- No `turn_id` — `SessionStart` is not turn-scoped.
- Matchers ARE meaningful here; they match against `source` (for example,
  `matcher: "startup|resume"`).

### 3.2 `UserPromptSubmit`

Fires when the user submits a new prompt for the current turn (the Codex
analog of Claude Code's `UserPromptSubmit`). This is the canonical
"active turn started" signal.

```json
{
  "session_id": "<thread-id>",
  "turn_id": "<string>",
  "transcript_path": "/abs/path" /* or null */,
  "cwd": "/abs/path",
  "hook_event_name": "UserPromptSubmit",
  "model": "<model slug>",
  "permission_mode": "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions",
  "prompt": "<raw user prompt text>"
}
```

Privacy: `prompt` contains the full user prompt. The Musclemon adapter MUST
NOT forward it; the existing Claude adapter's posture (only `session_id`,
timestamp, turn counter) carries over verbatim.

### 3.3 `Stop`

Fires when a turn finishes — either the agent has completed all tool calls and
produced a final assistant message, or the user otherwise ends the turn. This
is the Codex analog of Claude Code's `Stop`. Codex does NOT fire a separate
event when the entire session ends; `Stop` is per-turn only.

```json
{
  "session_id": "<thread-id>",
  "turn_id": "<string>",
  "transcript_path": "/abs/path" /* or null */,
  "cwd": "/abs/path",
  "hook_event_name": "Stop",
  "model": "<model slug>",
  "permission_mode": "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions",
  "stop_hook_active": true | false,
  "last_assistant_message": "<string>" /* or null */
}
```

Privacy: `last_assistant_message` is the assistant's last reply for the turn.
The Musclemon adapter MUST NOT forward it.

`stop_hook_active` is `true` while a previous Stop hook is already running, so
recursive Stop hooks can short-circuit — the same flag Claude Code emits.

### 3.4 `PreToolUse`

Fires before a tool call is dispatched.

```json
{
  "session_id": "<thread-id>",
  "turn_id": "<string>",
  "transcript_path": "/abs/path" /* or null */,
  "cwd": "/abs/path",
  "hook_event_name": "PreToolUse",
  "model": "<model slug>",
  "permission_mode": "default" | "acceptEdits" | "plan" | "dontAsk" | "bypassPermissions",
  "tool_name": "<string>",
  "tool_input": <arbitrary JSON>,
  "tool_use_id": "<string>"
}
```

Matchers match on `tool_name` (with optional matcher aliases for MCP tools).

### 3.5 `PostToolUse`

Fires after a tool call returns.

```json
{
  "session_id": "<thread-id>",
  "turn_id": "<string>",
  "transcript_path": "/abs/path" /* or null */,
  "cwd": "/abs/path",
  "hook_event_name": "PostToolUse",
  "model": "<model slug>",
  "permission_mode": "<as above>",
  "tool_name": "<string>",
  "tool_input": <arbitrary JSON>,
  "tool_response": <arbitrary JSON>,
  "tool_use_id": "<string>"
}
```

### 3.6 `PermissionRequest`

Codex-specific; fires in the approval path before Codex shows a permission
prompt. Has no Claude Code equivalent.

```json
{
  "session_id": "<thread-id>",
  "turn_id": "<string>",
  "transcript_path": "/abs/path" /* or null */,
  "cwd": "/abs/path",
  "hook_event_name": "PermissionRequest",
  "model": "<model slug>",
  "permission_mode": "<as above>",
  "tool_name": "<string>",
  "tool_input": <arbitrary JSON>
}
```

Decisions are `allow` / `deny`. Not relevant to Musclemon's exercise-trigger
flow; documented for completeness.

---

## 4. Matcher semantics (modern hooks)

From `codex-rs/hooks/src/events/common.rs`:

| Event | Matcher input |
| --- | --- |
| `PreToolUse` | `tool_name` and any matcher aliases |
| `PermissionRequest` | `tool_name` and any matcher aliases |
| `PostToolUse` | `tool_name` and any matcher aliases |
| `SessionStart` | `source` (`startup` / `resume` / `clear`) |
| `UserPromptSubmit` | matcher field is **ignored** |
| `Stop` | matcher field is **ignored** |

Matcher value rules:

- Empty string or `"*"` → match all.
- Plain identifier or `"A|B|C"` (`A-Z` / `a-z` / `0-9` / `_` / `|`) → exact
  match against any of the alternatives.
- Anything else → compiled as a Rust `regex::Regex`.

This matters for the Musclemon adapter only insofar as we register the
`UserPromptSubmit` and `Stop` hooks with no matcher (matching Claude Code's
behavior — those events ignore matchers anyway).

---

## 5. Legacy `notify` program

From `codex-rs/hooks/src/legacy_notify.rs`. This is the simplest Codex
integration point for "agent finished a turn."

Configuration (in `~/.codex/config.toml`):

```toml
notify = ["node", "/abs/path/to/codex-notify.mjs"]
```

Codex prepends Codex's executable to the argv it spawns? No — it uses the argv
verbatim, then **appends a single JSON string as the final argument**. Stdin,
stdout, and stderr are all redirected to `null`. The process is spawned and
not awaited (fire-and-forget).

Sole event: `agent-turn-complete`. JSON payload (verbatim from the test
fixture in `legacy_notify.rs`):

```json
{
  "type": "agent-turn-complete",
  "thread-id": "b5f6c1c2-1111-2222-3333-444455556666",
  "turn-id": "12345",
  "cwd": "/Users/example/project",
  "client": "codex-tui",
  "input-messages": ["Rename `foo` to `bar` and update the callsites."],
  "last-assistant-message": "Rename complete and verified `cargo build` succeeds."
}
```

Field notes:

- Keys are kebab-cased (`thread-id`, `turn-id`, etc.) — different from the
  modern hooks' snake_case.
- `client` is omitted when unknown; otherwise it identifies which Codex front
  end fired the event (`codex-tui`, `codex-exec`, ...).
- `input-messages` and `last-assistant-message` are content fields; for
  privacy parity with the existing Claude adapter, the Musclemon `notify`
  shim MUST ignore them.

Because the payload arrives in argv (not stdin), the Musclemon legacy-notify
shim can't reuse `runClaudeStop`'s stdin-reading code path verbatim. The plan
is for the shared adapter to accept either an `argv: string[]` or a `stdin:
string` payload source and dispatch on it.

---

## 6. Configuration

Codex layers config the same way Claude Code does:

1. System-level — bundled defaults.
2. User-level — `~/.codex/`.
3. Project-level — `.codex/` in the workspace, only loaded when the project
   layer is **trusted** (untrusted projects fall back to user/system layers).

Inside each layer, hooks can be declared:

- Inline in `config.toml`:

  ```toml
  [hooks]
  Stop = [
    { hooks = [
      { type = "command", command = "node /abs/path/to/codex-stop.mjs" }
    ] }
  ]
  UserPromptSubmit = [
    { hooks = [
      { type = "command", command = "node /abs/path/to/codex-prompt-submit.mjs" }
    ] }
  ]
  ```

- Or as a side file at `<layer>/hooks.json` mirroring Claude Code's shape:

  ```json
  {
    "hooks": {
      "Stop": [
        {
          "hooks": [
            { "type": "command", "command": "node /abs/path/to/codex-stop.mjs" }
          ]
        }
      ],
      "UserPromptSubmit": [
        {
          "hooks": [
            { "type": "command", "command": "node /abs/path/to/codex-prompt-submit.mjs" }
          ]
        }
      ]
    }
  }
  ```

This is intentionally the same outer shape as the file we already ship at
`.claude/settings.json` for Claude Code. The Codex docs explicitly state this
is to allow the same `hooks.json` to be reused across CLIs.

Plugins can also bundle a `hooks/hooks.json` and Codex will load them if the
plugin is trusted, with `PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT` env vars
injected.

---

## 7. Mapping Codex → existing Claude Code hook contract

The Musclemon adapter pattern (`packages/cli-hooks/src/adapters/`) already
exposes two hooks:

- `runClaudeStop(deps)` — closes a backend session
  (`POST /v1/sessions/{id}/end`).
- `runClaudePromptSubmit(deps)` — heartbeats a backend session
  (`PATCH /v1/sessions/{id}` with `status: "active"`, `last_activity_at`,
  `turn_count`).

Each one already reads its event from stdin, ignores any prompt/transcript
content, resolves a Claude session id → Musclemon UUID via
`packages/cli-hooks/src/state.ts`, and writes through `wire.ts` /
`post-end.ts` / `patch-heartbeat.ts`. The Codex adapters need to do the same
two backend calls; only the input parsing changes.

### 7.1 Codex `Stop` ↔ existing `Stop`/`runClaudeStop`

| Adapter input | Claude `Stop` | Codex `Stop` (modern) | Codex `agent-turn-complete` (legacy notify) |
| --- | --- | --- | --- |
| Source of payload | stdin (JSON object) | stdin (JSON object) | argv last arg (JSON string) |
| CLI session id key | `session_id` | `session_id` | `thread-id` |
| Turn id (optional) | — | `turn_id` | `turn-id` |
| Timestamp on payload | not present | not present | not present |
| Other fields (must ignore) | `transcript_path`, etc. | `transcript_path`, `cwd`, `model`, `permission_mode`, `stop_hook_active`, `last_assistant_message` | `cwd`, `client`, `input-messages`, `last-assistant-message` |
| Resulting backend call | `POST /v1/sessions/{musclemon}/end` with `ended_at = now()` | identical | identical |

Adapter contract: a thin Codex `runCodexStop` reads either stdin (modern) or
the last argv arg (legacy notify), pulls `session_id` (or `thread-id`), and
calls into the same `postSessionEnd` core. The first registered Codex
adapter should be the modern `Stop` one; the legacy notify shim is a v2
fallback.

### 7.2 Codex `UserPromptSubmit` ↔ existing `UserPromptSubmit`/`runClaudePromptSubmit`

| Adapter input | Claude `UserPromptSubmit` | Codex `UserPromptSubmit` |
| --- | --- | --- |
| Source of payload | stdin (JSON object) | stdin (JSON object) |
| CLI session id key | `session_id` | `session_id` |
| Turn id | not present | `turn_id` (string) |
| Timestamp on payload | not present | not present |
| Privacy-sensitive fields | `prompt` | `prompt`, `transcript_path` |
| Resulting backend call | `PATCH /v1/sessions/{musclemon}` `{ last_activity_at: now(), status: "active", turn_count: <local++> }` | identical |

Adapter contract: a thin Codex `runCodexPromptSubmit` reads stdin, pulls
`session_id`, advances the local `turn-counts.json` counter exactly as the
Claude adapter does, and calls into the existing `patchSessionHeartbeat`
core. Codex's authoritative `turn_id` is recorded only locally if at all —
the backend's `turn_count` stays as a monotonic local counter so the
heartbeat shape stays identical across CLIs.

### 7.3 No-op / deferred mappings

| Codex event | Musclemon usage |
| --- | --- |
| `SessionStart` | Optional. Could let the desktop companion learn about a new session without polling, but the desktop app already opens the session via `POST /v1/sessions` and writes the `sessions.json` mapping. Not needed for the demo loop. |
| `PreToolUse` / `PostToolUse` | Not relevant. Could be wired later if we add a "tool-use count" exercise trigger; ignored for now per the constraint that turn-count is disabled by default. |
| `PermissionRequest` | Not relevant. |
| Legacy `notify` `agent-turn-complete` | Optional fallback for users who can't or won't enable the modern hooks engine. Lower priority than the modern `Stop` adapter. |

---

## 8. Implementation guidance for follow-on ACs

When the Codex adapter is implemented, it should:

1. Live alongside the Claude adapters under
   `packages/cli-hooks/src/adapters/codex-cli-stop.ts` and
   `codex-cli-prompt-submit.ts`, with `bin/` shims that invoke them. Reuse
   `config.ts`, `wire.ts`, `state.ts`, `post-end.ts`, and
   `patch-heartbeat.ts` unchanged — those modules are already adapter-neutral.
2. Defensively accept both modern (snake_case, stdin) and legacy
   (kebab-case, argv) payload shapes in a single shared `parseCodexEvent`
   helper. Detect by source: if stdin is non-empty, parse as modern; else
   look at `process.argv[2]`.
3. Continue to read only the fields the adapter needs (`session_id` /
   `thread-id`). Never read `prompt`, `last_assistant_message`,
   `last-assistant-message`, `input-messages`, `tool_input`, `tool_response`,
   or `transcript_path`. Mirror the existing Claude adapter's privacy
   posture and call this out in the Codex section of the README.
4. Use the same `MUSCLEMON_*` env vars (`MUSCLEMON_API_BASE`,
   `MUSCLEMON_AUTH_TOKEN`, `MUSCLEMON_STATE_DIR`, `MUSCLEMON_HOOK_STRICT`).
5. Write the same retry queues (`queue/end-events.ndjson`,
   `queue/heartbeat-events.ndjson`) — the queue entries are keyed by
   Musclemon session id, not CLI source, so a single replayer handles both.
6. Resolve the Codex session id (`session_id` for modern, `thread-id` for
   legacy) the same way the Claude adapter resolves the Claude session id:
   look it up in `~/.musclemon/sessions.json`, falling back to treating the
   id itself as a Musclemon UUID v4 if the mapping is missing. The desktop
   companion is responsible for writing the mapping when it opens the
   Codex-side session, exactly as it already does for Claude.

---

## 9. Source references

- `codex-rs/hooks/src/lib.rs` — `HOOK_EVENT_NAMES` (canonical event list).
- `codex-rs/hooks/src/types.rs` — internal `HookPayload` / `HookEvent` types.
- `codex-rs/hooks/src/schema.rs` — wire-format input/output schemas
  (`SessionStartCommandInput`, `UserPromptSubmitCommandInput`,
  `StopCommandInput`, `PreToolUseCommandInput`, `PostToolUseCommandInput`,
  `PermissionRequestCommandInput`, plus their output counterparts).
- `codex-rs/hooks/src/legacy_notify.rs` — `agent-turn-complete` payload and
  argv-based delivery.
- `codex-rs/hooks/src/events/{session_start,user_prompt_submit,stop,
  pre_tool_use,post_tool_use,permission_request}.rs` — per-event request
  structs and parse rules.
- `codex-rs/hooks/src/events/common.rs` — matcher semantics and which events
  honor matchers.
- `codex-rs/hooks/src/engine/command_runner.rs` — invocation rules
  (stdin delivery, shell wrapping, timeout).
- `codex-rs/hooks/src/engine/discovery.rs` — config layering and where
  `hooks.json` / `[hooks]` are loaded from.
- `developers.openai.com/codex/hooks` — user-facing summary of the same
  contract.
