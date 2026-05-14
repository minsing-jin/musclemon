/**
 * Tests for `parseClaudeCodeUserPromptSubmit` and
 * `parseCodexCliUserPromptSubmit`.
 *
 * Coverage goals:
 *  - Happy path: valid payload → correct NormalizedHookEvent fields
 *  - Timestamp fallback: absent/invalid timestamp → clock.now()
 *  - Prompt privacy: Claude adapter never sets promptHash; Codex hashes only
 *  - Missing session_id: returns undefined for both adapters
 *  - Prohibited fields: stripped before producing the event
 *  - sourceEventName preservation: vendor name carried through verbatim
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  parseClaudeCodeUserPromptSubmit,
  parseCodexCliUserPromptSubmit,
} from "../src/parsers/user-prompt-submit";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const NOW_ISO = "2026-05-06T12:30:00.000Z";
const NOW_EPOCH = Date.parse(NOW_ISO);

const fixedClock = { now: () => NOW_EPOCH };

function sha256(text: string): string {
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

// ---------------------------------------------------------------------------
// parseClaudeCodeUserPromptSubmit
// ---------------------------------------------------------------------------

describe("parseClaudeCodeUserPromptSubmit", () => {
  it("returns a valid NormalizedHookEvent with heartbeat type", () => {
    const raw = {
      session_id: "claude-session-abc",
      hook_event_name: "UserPromptSubmit",
      submitted_at: "2026-05-06T12:00:00Z",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("claude_code");
    expect(event!.sourceEventName).toBe("UserPromptSubmit");
    expect(event!.normalizedEventType).toBe("heartbeat");
    expect(event!.sourceSessionId).toBe("claude-session-abc");
    expect(event!.timestamp).toBe("2026-05-06T12:00:00Z");
    expect(event!.promptHash).toBeNull();
    expect(event!.model).toBeNull();
    expect(event!.codexSessionSource).toBeNull();
  });

  it("uses submittedAt (camelCase) when submitted_at is absent", () => {
    const raw = {
      session_id: "claude-session-xyz",
      submittedAt: "2026-05-06T11:00:00Z",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.timestamp).toBe("2026-05-06T11:00:00Z");
  });

  it("falls back to clock.now() when no timestamp is present", () => {
    const raw = {
      session_id: "claude-session-notimestamp",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.timestamp).toBe(NOW_ISO);
  });

  it("prefers submitted_at over submittedAt", () => {
    const raw = {
      session_id: "claude-session-both",
      submitted_at: "2026-05-06T10:00:00Z",
      submittedAt: "2026-05-06T09:00:00Z",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.timestamp).toBe("2026-05-06T10:00:00Z");
  });

  it("returns undefined when session_id is absent", () => {
    const raw = {
      hook_event_name: "UserPromptSubmit",
      submitted_at: "2026-05-06T12:00:00Z",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("returns undefined when session_id is empty", () => {
    const raw = {
      session_id: "",
      submitted_at: "2026-05-06T12:00:00Z",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("never sets promptHash even when raw payload contains a prompt field", () => {
    // Claude Code may include `prompt` in the payload, but the adapter
    // deliberately does not read it — it is not in the allowlist.
    const raw = {
      session_id: "claude-session-prompt",
      prompt: "some sensitive user prompt",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.promptHash).toBeNull();
    // The raw prompt must not appear anywhere in the event.
    expect(JSON.stringify(event)).not.toContain("some sensitive user prompt");
  });

  it("strips prohibited fields (cwd, transcript_path) from the output", () => {
    const raw = {
      session_id: "claude-session-pii",
      cwd: "/home/user/secret-project",
      transcript_path: "/tmp/transcript.jsonl",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("cwd");
    expect(serialized).not.toContain("/home/user/secret-project");
    expect(serialized).not.toContain("transcript_path");
  });

  it("preserves vendor sourceEventName from hook_event_name field", () => {
    const raw = {
      session_id: "claude-session-eventname",
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event!.sourceEventName).toBe("UserPromptSubmit");
  });

  it("defaults sourceEventName to 'UserPromptSubmit' when hook_event_name absent", () => {
    const raw = {
      session_id: "claude-session-noname",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event!.sourceEventName).toBe("UserPromptSubmit");
  });

  it("ignores submitted_at values that are not valid ISO UTC", () => {
    const raw = {
      session_id: "claude-session-badts",
      submitted_at: "not-a-timestamp",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    // Falls back to clock.now() because submitted_at failed type validation.
    expect(event!.timestamp).toBe(NOW_ISO);
  });

  it("returns undefined when session_id is a non-string type (number)", () => {
    // The allowlist enforces string_nonempty; a number value must be rejected.
    const raw = {
      session_id: 12345 as unknown as string,
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("returns undefined when session_id exceeds maxLength (256 chars)", () => {
    // session_id has maxLength: 256; a 257-char string should be rejected.
    const raw = {
      session_id: "a".repeat(257),
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("ignores submitted_at with an invalid calendar date (e.g. 2026-02-30)", () => {
    // Feb 30 doesn't exist; the timestamp is syntactically valid ISO but
    // semantically invalid. The parser must fall back to clock.now().
    const raw = {
      session_id: "claude-session-baddate",
      submitted_at: "2026-02-30T12:00:00Z",
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.timestamp).toBe(NOW_ISO);
  });

  it("returns undefined when session_id is null", () => {
    const raw = {
      session_id: null as unknown as string,
    };

    const event = parseClaudeCodeUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// parseCodexCliUserPromptSubmit
// ---------------------------------------------------------------------------

describe("parseCodexCliUserPromptSubmit", () => {
  it("returns a valid NormalizedHookEvent with heartbeat type", () => {
    const raw = {
      hook_event_name: "UserPromptSubmit",
      session_id: "codex-session-abc",
      model: "gpt-5",
      prompt: "write me a test",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceEventName).toBe("UserPromptSubmit");
    expect(event!.normalizedEventType).toBe("heartbeat");
    expect(event!.sourceSessionId).toBe("codex-session-abc");
    expect(event!.timestamp).toBe(NOW_ISO);
    expect(event!.model).toBe("gpt-5");
    expect(event!.codexSessionSource).toBeNull();
  });

  it("always uses clock.now() as timestamp (Codex does not emit one)", () => {
    const raw = {
      session_id: "codex-session-ts",
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event!.timestamp).toBe(NOW_ISO);
  });

  it("hashes the prompt text and never includes it raw", () => {
    const promptText = "write me a REST API";
    const raw = {
      session_id: "codex-session-hash",
      hook_event_name: "UserPromptSubmit",
      prompt: promptText,
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.promptHash).toBe(sha256(promptText));
    // Raw prompt must never appear in the event.
    expect(JSON.stringify(event)).not.toContain(promptText);
  });

  it("sets promptHash to null when prompt is absent", () => {
    const raw = {
      session_id: "codex-session-noprompt",
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.promptHash).toBeNull();
  });

  it("sets promptHash to null when prompt is an empty string", () => {
    const raw = {
      session_id: "codex-session-emptyprompt",
      prompt: "",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    // hashPromptText returns null for empty/whitespace-only strings.
    expect(event!.promptHash).toBeNull();
  });

  it("sets model to null when model field is absent", () => {
    const raw = {
      session_id: "codex-session-nomodel",
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event!.model).toBeNull();
  });

  it("returns undefined when session_id is absent", () => {
    const raw = {
      hook_event_name: "UserPromptSubmit",
      model: "gpt-5",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("strips prohibited fields (cwd, transcript_path, tool_input)", () => {
    const raw = {
      session_id: "codex-session-pii",
      hook_event_name: "UserPromptSubmit",
      cwd: "/home/user/project",
      transcript_path: "/tmp/codex.jsonl",
      tool_input: "{ 'secret': 'value' }",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("cwd");
    expect(serialized).not.toContain("/home/user/project");
    expect(serialized).not.toContain("transcript_path");
    expect(serialized).not.toContain("tool_input");
  });

  it("preserves vendor hook_event_name as sourceEventName", () => {
    const raw = {
      session_id: "codex-session-name",
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event!.sourceEventName).toBe("UserPromptSubmit");
  });

  it("defaults sourceEventName to 'UserPromptSubmit' when hook_event_name absent", () => {
    const raw = {
      session_id: "codex-session-noname",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event!.sourceEventName).toBe("UserPromptSubmit");
  });

  it("codexSessionSource is always null for UserPromptSubmit events", () => {
    const raw = {
      session_id: "codex-session-src",
      hook_event_name: "UserPromptSubmit",
      // `source` is a SessionStart discriminator; should not bleed into
      // UserPromptSubmit events even if the field is present.
      source: "startup",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.codexSessionSource).toBeNull();
  });

  it("returns undefined when session_id is a non-string type (number)", () => {
    const raw = {
      session_id: 42 as unknown as string,
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("returns undefined when session_id exceeds maxLength (256 chars)", () => {
    const raw = {
      session_id: "x".repeat(257),
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });

  it("sets promptHash to null for whitespace-only prompt", () => {
    // hashPromptText returns null for whitespace-only strings (trim check).
    const raw = {
      session_id: "codex-session-whitespace",
      hook_event_name: "UserPromptSubmit",
      prompt: "   \t\n  ",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.promptHash).toBeNull();
  });

  it("sets model to null when model exceeds maxLength (128 chars)", () => {
    // The adapter treats an overlong model as invalid and falls back to null.
    const raw = {
      session_id: "codex-session-longmodel",
      hook_event_name: "UserPromptSubmit",
      model: "m".repeat(129),
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.model).toBeNull();
  });

  it("ignores unknown hook_event_name values (not in enum)", () => {
    // An unrecognised hook_event_name is dropped by the allowlist filter
    // but the event is still produced (session_id is the only required field).
    const raw = {
      session_id: "codex-session-badevent",
      hook_event_name: "UnknownEventType",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    // The event is still produced (session_id present); sourceEventName defaults.
    expect(event).toBeDefined();
    expect(event!.sourceEventName).toBe("UserPromptSubmit");
  });

  it("returns undefined when session_id is null", () => {
    const raw = {
      session_id: null as unknown as string,
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliUserPromptSubmit(raw, fixedClock);

    expect(event).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Cross-adapter contract
// ---------------------------------------------------------------------------

describe("NormalizedHookEvent contract — UserPromptSubmit (both adapters)", () => {
  it("Claude and Codex both emit normalizedEventType: heartbeat", () => {
    const claudeEvent = parseClaudeCodeUserPromptSubmit(
      { session_id: "c-id" },
      fixedClock,
    );
    const codexEvent = parseCodexCliUserPromptSubmit(
      { session_id: "x-id" },
      fixedClock,
    );

    expect(claudeEvent!.normalizedEventType).toBe("heartbeat");
    expect(codexEvent!.normalizedEventType).toBe("heartbeat");
  });

  it("all required NormalizedHookEvent fields are present and non-undefined", () => {
    const events = [
      parseClaudeCodeUserPromptSubmit(
        {
          session_id: "c-id",
          submitted_at: "2026-05-06T12:00:00Z",
        },
        fixedClock,
      )!,
      parseCodexCliUserPromptSubmit(
        {
          session_id: "x-id",
          hook_event_name: "UserPromptSubmit",
          prompt: "hello",
          model: "gpt-5",
        },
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
});
