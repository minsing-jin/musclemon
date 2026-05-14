/**
 * Tests for `parseClaudeCodeStop`, `parseCodexCliModernStop`, and
 * `parseCodexCliLegacyStop`.
 *
 * Coverage goals:
 *  - Happy path: valid payload → correct NormalizedHookEvent fields
 *  - Timestamp resolution: camelCase vs snake_case vs clock fallback
 *  - Missing/invalid session_id: returns undefined for all parsers
 *  - Prohibited fields: stripped before producing the event
 *  - sourceEventName preservation: vendor name carried through verbatim
 *  - Constant null fields: promptHash, model, codexSessionSource always null
 *  - Edge cases: empty strings, too-long values, wrong types, extra fields
 *  - Cross-adapter contract: both adapters emit normalizedEventType "session_end"
 *  - Legacy format: thread-id extraction, type discriminator validation
 */

import { describe, expect, it } from "vitest";

import {
  parseClaudeCodeStop,
  parseCodexCliLegacyStop,
  parseCodexCliModernStop,
} from "../src/parsers/stop";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const NOW_ISO = "2026-05-06T12:30:00.000Z";
const NOW_EPOCH = Date.parse(NOW_ISO);
const ENDED_AT = "2026-05-06T12:00:00Z";
const EARLIER_AT = "2026-05-06T11:00:00Z";

const fixedClock = { now: () => NOW_EPOCH };

// ---------------------------------------------------------------------------
// parseClaudeCodeStop
// ---------------------------------------------------------------------------

describe("parseClaudeCodeStop", () => {
  it("returns a valid NormalizedHookEvent for a minimal valid payload", () => {
    const raw = { session_id: "claude-session-abc" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("claude_code");
    expect(event!.sourceEventName).toBe("Stop");
    expect(event!.normalizedEventType).toBe("session_end");
    expect(event!.sourceSessionId).toBe("claude-session-abc");
    expect(event!.timestamp).toBe(NOW_ISO);
    expect(event!.promptHash).toBeNull();
    expect(event!.model).toBeNull();
    expect(event!.codexSessionSource).toBeNull();
  });

  it("prefers camelCase endedAt over snake_case ended_at for timestamp", () => {
    const raw = {
      session_id: "claude-session-both",
      endedAt: ENDED_AT,
      ended_at: EARLIER_AT,
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.timestamp).toBe(ENDED_AT);
  });

  it("falls back to snake_case ended_at when camelCase endedAt is absent", () => {
    const raw = {
      session_id: "claude-session-snake",
      ended_at: ENDED_AT,
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.timestamp).toBe(ENDED_AT);
  });

  it("falls back to clock when camelCase endedAt is an invalid timestamp", () => {
    const raw = {
      session_id: "claude-session-badcamel",
      endedAt: "not-a-timestamp",
      ended_at: ENDED_AT,
    };

    // endedAt is invalid → should try ended_at → should use ended_at
    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.timestamp).toBe(ENDED_AT);
  });

  it("falls back to clock when both timestamp fields are invalid", () => {
    const raw = {
      session_id: "claude-session-notimestamp",
      endedAt: "bad-ts",
      ended_at: 99999,
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.timestamp).toBe(NOW_ISO);
  });

  it("falls back to clock when neither timestamp field is present", () => {
    const raw = { session_id: "claude-session-notimestamp" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.timestamp).toBe(NOW_ISO);
  });

  it("accepts a session_id exactly at the 256-char boundary", () => {
    const boundaryId = "x".repeat(256);
    const raw = { session_id: boundaryId };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.sourceSessionId).toBe(boundaryId);
  });

  it("returns undefined when session_id is absent", () => {
    const raw = { ended_at: ENDED_AT };

    expect(parseClaudeCodeStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is an empty string", () => {
    const raw = { session_id: "" };

    expect(parseClaudeCodeStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id exceeds the 256-char max length", () => {
    const raw = { session_id: "x".repeat(257) };

    expect(parseClaudeCodeStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is a number (wrong type)", () => {
    const raw = { session_id: 12345 };

    expect(parseClaudeCodeStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is null", () => {
    const raw = { session_id: null };

    expect(parseClaudeCodeStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is a boolean", () => {
    const raw = { session_id: true };

    expect(parseClaudeCodeStop(raw, fixedClock)).toBeUndefined();
  });

  it("strips prohibited field cwd and still parses successfully", () => {
    const raw = {
      session_id: "claude-session-pii",
      ended_at: ENDED_AT,
      cwd: "/home/user/secret-project",
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("cwd");
    expect(serialized).not.toContain("/home/user/secret-project");
  });

  it("strips prohibited field transcript_path and still parses", () => {
    const raw = {
      session_id: "claude-session-transcript",
      transcript_path: "/tmp/transcript.jsonl",
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("transcript_path");
    expect(serialized).not.toContain("/tmp/transcript.jsonl");
  });

  it("strips non-allowlisted extra fields (hook_event_name, stop_hook_active)", () => {
    const raw = {
      session_id: "claude-session-extra",
      ended_at: ENDED_AT,
      hook_event_name: "Stop",
      stop_hook_active: false,
      num_turns: 42,
      cost_usd: 0.05,
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("hook_event_name");
    expect(serialized).not.toContain("stop_hook_active");
    expect(serialized).not.toContain("num_turns");
    expect(serialized).not.toContain("cost_usd");
  });

  it("always sets promptHash to null (Stop events carry no prompt)", () => {
    const raw = { session_id: "claude-session-noprompt" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.promptHash).toBeNull();
  });

  it("always sets model to null (Stop events carry no model field)", () => {
    const raw = { session_id: "claude-session-nomodel" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.model).toBeNull();
  });

  it("always sets codexSessionSource to null (not applicable to Claude Code)", () => {
    const raw = { session_id: "claude-session-nosrc" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.codexSessionSource).toBeNull();
  });

  it("always produces sourceEventName 'Stop'", () => {
    const raw = { session_id: "claude-session-eventname" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.sourceEventName).toBe("Stop");
  });

  it("always produces normalizedEventType 'session_end'", () => {
    const raw = { session_id: "claude-session-type" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.normalizedEventType).toBe("session_end");
  });

  it("always produces source 'claude_code'", () => {
    const raw = { session_id: "claude-session-src" };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event?.source).toBe("claude_code");
  });

  it("handles a realistic full Claude Code Stop payload", () => {
    const raw = {
      session_id: "claude-real-session-id",
      hook_event_name: "Stop",
      transcript_path: "/Users/user/.claude/projects/proj/transcript.jsonl",
      cwd: "/Users/user/projects/musclemon",
      stop_hook_active: false,
      endedAt: ENDED_AT,
      ended_at: EARLIER_AT,
      num_turns: 7,
      cost_usd: 0.12,
    };

    const event = parseClaudeCodeStop(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("claude_code");
    expect(event!.sourceSessionId).toBe("claude-real-session-id");
    // camelCase wins
    expect(event!.timestamp).toBe(ENDED_AT);
    expect(event!.promptHash).toBeNull();
    expect(event!.model).toBeNull();
    // Prohibited/non-allowlisted fields must be absent from the event
    const s = JSON.stringify(event);
    expect(s).not.toContain("transcript_path");
    expect(s).not.toContain("cwd");
    expect(s).not.toContain("num_turns");
  });
});

// ---------------------------------------------------------------------------
// parseCodexCliModernStop
// ---------------------------------------------------------------------------

describe("parseCodexCliModernStop", () => {
  it("returns a valid NormalizedHookEvent for a minimal valid payload", () => {
    const raw = {
      session_id: "codex-session-abc",
      hook_event_name: "Stop",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceEventName).toBe("Stop");
    expect(event!.normalizedEventType).toBe("session_end");
    expect(event!.sourceSessionId).toBe("codex-session-abc");
    expect(event!.timestamp).toBe(NOW_ISO);
    expect(event!.promptHash).toBeNull();
    expect(event!.model).toBeNull();
    expect(event!.codexSessionSource).toBeNull();
  });

  it("always uses clock.now() as timestamp (Codex Stop omits a timestamp)", () => {
    const raw = { session_id: "codex-session-ts" };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.timestamp).toBe(NOW_ISO);
  });

  it("preserves vendor hook_event_name as sourceEventName", () => {
    const raw = {
      session_id: "codex-session-name",
      hook_event_name: "Stop",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.sourceEventName).toBe("Stop");
  });

  it("defaults sourceEventName to 'Stop' when hook_event_name is absent", () => {
    const raw = { session_id: "codex-session-noname" };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.sourceEventName).toBe("Stop");
  });

  it("preserves an unexpected hook_event_name verbatim in sourceEventName", () => {
    // Codex may fire other event names through this path (e.g. PostToolUse).
    // The parser preserves whatever came in; the adapter layer decides whether
    // to warn.
    const raw = {
      session_id: "codex-session-odd",
      hook_event_name: "PostToolUse",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.sourceEventName).toBe("PostToolUse");
  });

  it("accepts a session_id at the 256-char boundary", () => {
    const boundaryId = "y".repeat(256);
    const raw = { session_id: boundaryId };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.sourceSessionId).toBe(boundaryId);
  });

  it("returns undefined when session_id is absent", () => {
    const raw = { hook_event_name: "Stop" };

    expect(parseCodexCliModernStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is an empty string", () => {
    const raw = { session_id: "", hook_event_name: "Stop" };

    expect(parseCodexCliModernStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id exceeds the 256-char max length", () => {
    const raw = { session_id: "z".repeat(257) };

    expect(parseCodexCliModernStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is a number (wrong type)", () => {
    const raw = { session_id: 99999 };

    expect(parseCodexCliModernStop(raw, fixedClock)).toBeUndefined();
  });

  it("strips prohibited fields (cwd, transcript_path, last_assistant_message)", () => {
    const raw = {
      session_id: "codex-session-pii",
      hook_event_name: "Stop",
      cwd: "/home/user/secret",
      transcript_path: "/tmp/codex.jsonl",
      last_assistant_message: "Final response text",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("cwd");
    expect(serialized).not.toContain("/home/user/secret");
    expect(serialized).not.toContain("transcript_path");
    expect(serialized).not.toContain("last_assistant_message");
    expect(serialized).not.toContain("Final response text");
  });

  it("strips non-allowlisted extra fields (permission_mode, stop_hook_active)", () => {
    const raw = {
      session_id: "codex-session-extra",
      hook_event_name: "Stop",
      permission_mode: "default",
      stop_hook_active: false,
      turn_count: 3,
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("permission_mode");
    expect(serialized).not.toContain("stop_hook_active");
    expect(serialized).not.toContain("turn_count");
  });

  it("always sets promptHash to null (Stop events carry no prompt)", () => {
    const raw = {
      session_id: "codex-session-noprompt",
      // Even if prompt is accidentally included, it must not produce a hash
      prompt: "secret prompt text",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.promptHash).toBeNull();
    // Also verify raw prompt text did not leak into the event.
    expect(JSON.stringify(event)).not.toContain("secret prompt text");
  });

  it("always sets model to null (Stop does not carry a model field)", () => {
    const raw = {
      session_id: "codex-session-model",
      model: "gpt-5",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    // model is in the allowlist but Stop parsers should not expose it
    // (Stop events are session-end markers, not per-turn model indicators).
    expect(event?.model).toBeNull();
  });

  it("always sets codexSessionSource to null (only for SessionStart)", () => {
    const raw = {
      session_id: "codex-session-src",
      source: "startup",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event?.codexSessionSource).toBeNull();
  });

  it("handles a realistic full Codex modern Stop payload", () => {
    const raw = {
      hook_event_name: "Stop",
      session_id: "codex-real-session",
      turn_id: "turn-42",
      model: "gpt-5",
      permission_mode: "default",
      stop_hook_active: true,
      last_assistant_message: "Task complete.",
      cwd: "/home/user/project",
      transcript_path: "/tmp/codex.jsonl",
    };

    const event = parseCodexCliModernStop(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceSessionId).toBe("codex-real-session");
    expect(event!.normalizedEventType).toBe("session_end");
    expect(event!.timestamp).toBe(NOW_ISO);
    const s = JSON.stringify(event);
    expect(s).not.toContain("last_assistant_message");
    expect(s).not.toContain("cwd");
    expect(s).not.toContain("transcript_path");
  });
});

// ---------------------------------------------------------------------------
// parseCodexCliLegacyStop
// ---------------------------------------------------------------------------

describe("parseCodexCliLegacyStop", () => {
  it("returns a valid NormalizedHookEvent for a minimal valid legacy payload", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "legacy-thread-123",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceEventName).toBe("agent-turn-complete");
    expect(event!.normalizedEventType).toBe("session_end");
    expect(event!.sourceSessionId).toBe("legacy-thread-123");
    expect(event!.timestamp).toBe(NOW_ISO);
    expect(event!.promptHash).toBeNull();
    expect(event!.model).toBeNull();
    expect(event!.codexSessionSource).toBeNull();
  });

  it("always uses clock.now() as timestamp (legacy notify omits a timestamp)", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "legacy-thread-ts",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event?.timestamp).toBe(NOW_ISO);
  });

  it("always produces sourceEventName 'agent-turn-complete'", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "legacy-thread-name",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event?.sourceEventName).toBe("agent-turn-complete");
  });

  it("returns undefined when type discriminator is missing", () => {
    const raw = { "thread-id": "legacy-thread-notype" };

    expect(parseCodexCliLegacyStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when type discriminator is the wrong value", () => {
    const raw = {
      type: "something-unexpected",
      "thread-id": "legacy-thread-badtype",
    };

    expect(parseCodexCliLegacyStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when thread-id is absent", () => {
    const raw = { type: "agent-turn-complete" };

    expect(parseCodexCliLegacyStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when thread-id is an empty string", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "",
    };

    expect(parseCodexCliLegacyStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when thread-id is a number (wrong type)", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": 12345,
    };

    expect(parseCodexCliLegacyStop(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when type is null", () => {
    const raw = {
      type: null,
      "thread-id": "legacy-thread-nulltype",
    };

    expect(parseCodexCliLegacyStop(raw, fixedClock)).toBeUndefined();
  });

  it("ignores privacy-sensitive fields (input-messages, last-assistant-message)", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "legacy-thread-privacy",
      "input-messages": ["Rename `foo` to `bar`.", "Also fix the tests."],
      "last-assistant-message": "Rename complete.",
      client: "codex-tui",
      cwd: "/Users/user/project",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("input-messages");
    expect(serialized).not.toContain("Rename `foo` to `bar`");
    expect(serialized).not.toContain("last-assistant-message");
    expect(serialized).not.toContain("Rename complete");
    expect(serialized).not.toContain("cwd");
    expect(serialized).not.toContain("/Users/user/project");
  });

  it("always sets promptHash to null (legacy notify carries no prompt hash)", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "legacy-thread-noprompt",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event?.promptHash).toBeNull();
  });

  it("always sets model to null (legacy notify does not expose a model field)", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "legacy-thread-nomodel",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event?.model).toBeNull();
  });

  it("handles a realistic full legacy notify payload", () => {
    const raw = {
      type: "agent-turn-complete",
      "thread-id": "abc-123-legacy",
      "turn-id": "99",
      cwd: "/Users/example/project",
      client: "codex-tui",
      "input-messages": ["Rename foo to bar."],
      "last-assistant-message": "Rename complete.",
    };

    const event = parseCodexCliLegacyStop(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceSessionId).toBe("abc-123-legacy");
    expect(event!.normalizedEventType).toBe("session_end");
    // Only ended_at in the output body — privacy-sensitive fields must not leak.
    const s = JSON.stringify(event);
    expect(s).not.toContain("input-messages");
    expect(s).not.toContain("last-assistant-message");
    expect(s).not.toContain("Rename");
    expect(s).not.toContain("cwd");
  });
});

// ---------------------------------------------------------------------------
// Cross-adapter contract
// ---------------------------------------------------------------------------

describe("NormalizedHookEvent contract — Stop (all adapters)", () => {
  it("all three parsers emit normalizedEventType: session_end", () => {
    const claudeEvent = parseClaudeCodeStop(
      { session_id: "c-id" },
      fixedClock,
    );
    const codexModernEvent = parseCodexCliModernStop(
      { session_id: "x-modern-id" },
      fixedClock,
    );
    const codexLegacyEvent = parseCodexCliLegacyStop(
      { type: "agent-turn-complete", "thread-id": "x-legacy-id" },
      fixedClock,
    );

    expect(claudeEvent?.normalizedEventType).toBe("session_end");
    expect(codexModernEvent?.normalizedEventType).toBe("session_end");
    expect(codexLegacyEvent?.normalizedEventType).toBe("session_end");
  });

  it("all required NormalizedHookEvent fields are present and non-undefined", () => {
    const events = [
      parseClaudeCodeStop(
        { session_id: "c-id", ended_at: ENDED_AT },
        fixedClock,
      )!,
      parseCodexCliModernStop(
        { session_id: "x-modern-id", hook_event_name: "Stop" },
        fixedClock,
      )!,
      parseCodexCliLegacyStop(
        { type: "agent-turn-complete", "thread-id": "x-legacy-id" },
        fixedClock,
      )!,
    ];

    const REQUIRED_KEYS: (keyof (typeof events)[0])[] = [
      "source",
      "sourceEventName",
      "normalizedEventType",
      "sourceSessionId",
      "timestamp",
      "promptHash",
      "model",
      "codexSessionSource",
    ];

    for (const event of events) {
      for (const key of REQUIRED_KEYS) {
        expect(
          Object.prototype.hasOwnProperty.call(event, key),
          `NormalizedHookEvent missing key: ${key}`,
        ).toBe(true);
        expect(
          event[key],
          `NormalizedHookEvent field ${key} must not be undefined`,
        ).not.toBeUndefined();
      }
    }
  });

  it("Claude Code events always have source 'claude_code'", () => {
    const event = parseClaudeCodeStop({ session_id: "c-src" }, fixedClock);
    expect(event?.source).toBe("claude_code");
  });

  it("Codex CLI modern events always have source 'codex_cli'", () => {
    const event = parseCodexCliModernStop(
      { session_id: "x-modern-src" },
      fixedClock,
    );
    expect(event?.source).toBe("codex_cli");
  });

  it("Codex CLI legacy events always have source 'codex_cli'", () => {
    const event = parseCodexCliLegacyStop(
      { type: "agent-turn-complete", "thread-id": "x-legacy-src" },
      fixedClock,
    );
    expect(event?.source).toBe("codex_cli");
  });

  it("no parser ever produces a non-null promptHash for Stop events", () => {
    const claudeEvent = parseClaudeCodeStop({ session_id: "c-ph" }, fixedClock);
    const codexModernEvent = parseCodexCliModernStop(
      { session_id: "x-modern-ph", prompt: "some prompt" },
      fixedClock,
    );
    const codexLegacyEvent = parseCodexCliLegacyStop(
      { type: "agent-turn-complete", "thread-id": "x-legacy-ph" },
      fixedClock,
    );

    expect(claudeEvent?.promptHash).toBeNull();
    expect(codexModernEvent?.promptHash).toBeNull();
    expect(codexLegacyEvent?.promptHash).toBeNull();
  });
});
