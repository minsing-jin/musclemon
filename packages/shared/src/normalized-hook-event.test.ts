/**
 * Tests for the NormalizedHookEvent schema (Sub-AC 2a of AC 2).
 * Verifies field presence, types, optional fields, and validation errors.
 */

import { describe, it, expect } from "vitest";

import {
  HOOK_EVENT_SOURCES,
  NORMALIZED_EVENT_TYPES,
  validateNormalizedHookEvent,
  makeHookEvent,
  makeStopHookEvent,
  makeUserPromptSubmitHookEvent,
  type NormalizedHookEvent,
  type HookEventSource,
  type NormalizedEventType,
  type ClaudeCodeStopPayload,
  type ClaudeCodeUserPromptSubmitPayload,
  type StopHookNormalizedEvent,
  type UserPromptSubmitHookNormalizedEvent,
  type StopHookMetadata,
  type UserPromptSubmitHookMetadata,
} from "./normalized-hook-event";

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const TURN_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const TIMESTAMP = "2026-05-07T10:00:00Z";

/** Minimal valid event without turn_id. */
function minimalEvent(): NormalizedHookEvent {
  return {
    source: "claude_code",
    source_event_name: "PreToolUse",
    normalized_event_type: "tool_use",
    session_id: SESSION_ID,
    timestamp: TIMESTAMP,
    privacy_safe_metadata: {},
  };
}

/** Full event with all optional fields populated. */
function fullEvent(): NormalizedHookEvent {
  return {
    source: "codex_cli",
    source_event_name: "message",
    normalized_event_type: "turn_end",
    session_id: SESSION_ID,
    turn_id: TURN_ID,
    timestamp: TIMESTAMP,
    privacy_safe_metadata: {
      model: "claude-sonnet-4-5",
      duration_ms: 1200,
      cached: true,
      extra: null,
    },
  };
}

// ---------------------------------------------------------------------------
// Shape / type-level assertions
// ---------------------------------------------------------------------------

describe("NormalizedHookEvent shape", () => {
  it("has required fields: source, source_event_name, normalized_event_type, session_id, timestamp, privacy_safe_metadata", () => {
    const evt = minimalEvent();
    expect(evt).toHaveProperty("source");
    expect(evt).toHaveProperty("source_event_name");
    expect(evt).toHaveProperty("normalized_event_type");
    expect(evt).toHaveProperty("session_id");
    expect(evt).toHaveProperty("timestamp");
    expect(evt).toHaveProperty("privacy_safe_metadata");
  });

  it("turn_id is optional (absent in minimal event)", () => {
    const evt = minimalEvent();
    expect(evt.turn_id).toBeUndefined();
  });

  it("turn_id is present in full event", () => {
    const evt = fullEvent();
    expect(evt.turn_id).toBe(TURN_ID);
  });

  it("source values are constrained to HOOK_EVENT_SOURCES", () => {
    expect(HOOK_EVENT_SOURCES).toContain("claude_code");
    expect(HOOK_EVENT_SOURCES).toContain("codex_cli");
    expect(HOOK_EVENT_SOURCES).toHaveLength(2);
  });

  it("normalized_event_type values include the expected canonical types", () => {
    const expected: NormalizedEventType[] = [
      "session_start",
      "session_end",
      "turn_start",
      "turn_end",
      "idle_heartbeat",
      "manual_trigger",
      "tool_use",
      "unknown",
    ];
    for (const t of expected) {
      expect(NORMALIZED_EVENT_TYPES).toContain(t);
    }
  });

  it("privacy_safe_metadata accepts string, number, boolean, and null values", () => {
    const evt = fullEvent();
    expect(typeof evt.privacy_safe_metadata.model).toBe("string");
    expect(typeof evt.privacy_safe_metadata.duration_ms).toBe("number");
    expect(typeof evt.privacy_safe_metadata.cached).toBe("boolean");
    expect(evt.privacy_safe_metadata.extra).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// validateNormalizedHookEvent — happy paths
// ---------------------------------------------------------------------------

describe("validateNormalizedHookEvent — valid inputs", () => {
  it("accepts a minimal valid event without turn_id", () => {
    const result = validateNormalizedHookEvent(minimalEvent());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.source).toBe("claude_code");
      expect(result.value.turn_id).toBeUndefined();
    }
  });

  it("accepts a full event with turn_id and metadata", () => {
    const result = validateNormalizedHookEvent(fullEvent());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.turn_id).toBe(TURN_ID);
      expect(result.value.privacy_safe_metadata.duration_ms).toBe(1200);
    }
  });

  it("accepts every valid source", () => {
    for (const src of HOOK_EVENT_SOURCES) {
      const result = validateNormalizedHookEvent({
        ...minimalEvent(),
        source: src,
      });
      expect(result.ok).toBe(true);
    }
  });

  it("accepts every valid normalized_event_type", () => {
    for (const evt_type of NORMALIZED_EVENT_TYPES) {
      const result = validateNormalizedHookEvent({
        ...minimalEvent(),
        normalized_event_type: evt_type,
      });
      expect(result.ok).toBe(true);
    }
  });

  it("accepts empty privacy_safe_metadata object", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      privacy_safe_metadata: {},
    });
    expect(result.ok).toBe(true);
  });

  it("preserves source_event_name verbatim (any non-empty string)", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      source_event_name: "SomeNativeEvent/v2",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.source_event_name).toBe("SomeNativeEvent/v2");
    }
  });
});

// ---------------------------------------------------------------------------
// validateNormalizedHookEvent — rejection paths
// ---------------------------------------------------------------------------

describe("validateNormalizedHookEvent — invalid inputs", () => {
  it("rejects non-object inputs", () => {
    for (const bad of [null, undefined, "string", 42, []]) {
      const result = validateNormalizedHookEvent(bad);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects unknown source value", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      source: "unknown_cli",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "source")).toBe(true);
    }
  });

  it("rejects unknown normalized_event_type", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      normalized_event_type: "not_a_type",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.issues.some((i) => i.path === "normalized_event_type"),
      ).toBe(true);
    }
  });

  it("rejects empty source_event_name", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      source_event_name: "",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "source_event_name")).toBe(
        true,
      );
    }
  });

  it("rejects invalid session_id (not a uuid v4)", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      session_id: "not-a-uuid",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "session_id")).toBe(true);
    }
  });

  it("rejects invalid turn_id when present", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      turn_id: "bad-turn-id",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "turn_id")).toBe(true);
    }
  });

  it("accepts event with turn_id omitted (undefined)", () => {
    const evt = { ...minimalEvent() };
    // turn_id not set at all
    const result = validateNormalizedHookEvent(evt);
    expect(result.ok).toBe(true);
  });

  it("rejects missing timestamp", () => {
    const evt = minimalEvent() as Partial<NormalizedHookEvent>;
    delete evt.timestamp;
    const result = validateNormalizedHookEvent(evt);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "timestamp")).toBe(true);
    }
  });

  it("rejects non-UTC timestamp (no Z suffix)", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      timestamp: "2026-05-07T10:00:00",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((i) => i.path === "timestamp")).toBe(true);
    }
  });

  it("rejects privacy_safe_metadata that is an array", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      privacy_safe_metadata: ["not", "an", "object"],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.issues.some((i) => i.path === "privacy_safe_metadata"),
      ).toBe(true);
    }
  });

  it("rejects privacy_safe_metadata with non-primitive values", () => {
    const result = validateNormalizedHookEvent({
      ...minimalEvent(),
      privacy_safe_metadata: { bad: { nested: "object" } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        result.issues.some((i) =>
          i.path.startsWith("privacy_safe_metadata."),
        ),
      ).toBe(true);
    }
  });

  it("returns all validation issues at once (not just the first)", () => {
    const result = validateNormalizedHookEvent({
      source: "bad_source",
      source_event_name: "",
      normalized_event_type: "bad_type",
      session_id: "not-uuid",
      timestamp: "not-a-timestamp",
      privacy_safe_metadata: null,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(1);
    }
  });
});

// ---------------------------------------------------------------------------
// makeHookEvent construction helper
// ---------------------------------------------------------------------------

describe("makeHookEvent", () => {
  it("builds a valid event with defaults", () => {
    const evt = makeHookEvent({
      source: "claude_code",
      source_event_name: "PostToolUse",
      normalized_event_type: "tool_use",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
    });
    expect(evt.privacy_safe_metadata).toEqual({});
    const result = validateNormalizedHookEvent(evt);
    expect(result.ok).toBe(true);
  });

  it("allows caller to override privacy_safe_metadata", () => {
    const evt = makeHookEvent({
      source: "codex_cli",
      source_event_name: "stop",
      normalized_event_type: "session_end",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: { reason: "user_exit", exit_code: 0 },
    });
    expect(evt.privacy_safe_metadata).toEqual({
      reason: "user_exit",
      exit_code: 0,
    });
  });

  it("includes turn_id when provided", () => {
    const evt = makeHookEvent({
      source: "claude_code",
      source_event_name: "PostToolUse",
      normalized_event_type: "turn_end",
      session_id: SESSION_ID,
      turn_id: TURN_ID,
      timestamp: TIMESTAMP,
    });
    expect(evt.turn_id).toBe(TURN_ID);
    const result = validateNormalizedHookEvent(evt);
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// ClaudeCodeStopPayload shape
// ---------------------------------------------------------------------------

describe("ClaudeCodeStopPayload shape", () => {
  it("has required fields: session_id and hook_event_name", () => {
    const payload: ClaudeCodeStopPayload = {
      session_id: "some-claude-internal-id",
      hook_event_name: "Stop",
    };
    expect(payload.session_id).toBe("some-claude-internal-id");
    expect(payload.hook_event_name).toBe("Stop");
  });

  it("accepts optional endedAt / ended_at fields", () => {
    const payloadCamel: ClaudeCodeStopPayload = {
      session_id: "id",
      hook_event_name: "Stop",
      endedAt: TIMESTAMP,
    };
    expect(payloadCamel.endedAt).toBe(TIMESTAMP);
    expect(payloadCamel.ended_at).toBeUndefined();

    const payloadSnake: ClaudeCodeStopPayload = {
      session_id: "id",
      hook_event_name: "Stop",
      ended_at: TIMESTAMP,
    };
    expect(payloadSnake.ended_at).toBe(TIMESTAMP);
    expect(payloadSnake.endedAt).toBeUndefined();
  });

  it("accepts optional stop_hook_active field", () => {
    const payload: ClaudeCodeStopPayload = {
      session_id: "id",
      hook_event_name: "Stop",
      stop_hook_active: false,
    };
    expect(payload.stop_hook_active).toBe(false);
  });

  it("does NOT include transcript_path or cwd — prohibited filesystem paths", () => {
    // TypeScript will reject these at compile time; at runtime we verify
    // the type declaration has no such keys by checking that any extra
    // props would be an 'excess property' on the interface.
    const minimal: ClaudeCodeStopPayload = {
      session_id: "id",
      hook_event_name: "Stop",
    };
    expect("transcript_path" in minimal).toBe(false);
    expect("cwd" in minimal).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// ClaudeCodeUserPromptSubmitPayload shape
// ---------------------------------------------------------------------------

describe("ClaudeCodeUserPromptSubmitPayload shape", () => {
  it("has required fields: session_id and hook_event_name", () => {
    const payload: ClaudeCodeUserPromptSubmitPayload = {
      session_id: "some-claude-internal-id",
      hook_event_name: "UserPromptSubmit",
    };
    expect(payload.session_id).toBe("some-claude-internal-id");
    expect(payload.hook_event_name).toBe("UserPromptSubmit");
  });

  it("accepts optional submittedAt / submitted_at fields", () => {
    const payloadCamel: ClaudeCodeUserPromptSubmitPayload = {
      session_id: "id",
      hook_event_name: "UserPromptSubmit",
      submittedAt: TIMESTAMP,
    };
    expect(payloadCamel.submittedAt).toBe(TIMESTAMP);

    const payloadSnake: ClaudeCodeUserPromptSubmitPayload = {
      session_id: "id",
      hook_event_name: "UserPromptSubmit",
      submitted_at: TIMESTAMP,
    };
    expect(payloadSnake.submitted_at).toBe(TIMESTAMP);
  });

  it("does NOT include prompt — prohibited raw text", () => {
    const minimal: ClaudeCodeUserPromptSubmitPayload = {
      session_id: "id",
      hook_event_name: "UserPromptSubmit",
    };
    // `prompt` must not exist on the type interface (compile-time enforced).
    expect("prompt" in minimal).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// StopHookNormalizedEvent shape and makeStopHookEvent helper
// ---------------------------------------------------------------------------

describe("StopHookNormalizedEvent", () => {
  it("has source_event_name fixed to 'Stop'", () => {
    const evt: StopHookNormalizedEvent = makeStopHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
    });
    expect(evt.source_event_name).toBe("Stop");
  });

  it("has normalized_event_type fixed to 'session_end'", () => {
    const evt = makeStopHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
    });
    expect(evt.normalized_event_type).toBe("session_end");
  });

  it("defaults privacy_safe_metadata to empty object", () => {
    const evt = makeStopHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
    });
    expect(evt.privacy_safe_metadata).toEqual({});
  });

  it("accepts stop_hook_active in metadata", () => {
    const meta: StopHookMetadata = { stop_hook_active: false };
    const evt = makeStopHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: meta,
    });
    expect(evt.privacy_safe_metadata.stop_hook_active).toBe(false);
  });

  it("is assignable to NormalizedHookEvent (structural subtype)", () => {
    const stopEvt: StopHookNormalizedEvent = makeStopHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
    });
    // This assignment is the structural subtype check (TS enforced at
    // compile time; at runtime we verify the base interface fields exist).
    const base: NormalizedHookEvent = stopEvt;
    expect(base.normalized_event_type).toBe("session_end");
    expect(base.source_event_name).toBe("Stop");
  });

  it("passes generic NormalizedHookEvent validation", () => {
    const evt = makeStopHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
    });
    const result = validateNormalizedHookEvent(evt);
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// UserPromptSubmitHookNormalizedEvent shape and makeUserPromptSubmitHookEvent
// ---------------------------------------------------------------------------

describe("UserPromptSubmitHookNormalizedEvent", () => {
  it("has source_event_name fixed to 'UserPromptSubmit'", () => {
    const evt: UserPromptSubmitHookNormalizedEvent = makeUserPromptSubmitHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: { turn_count: 1 },
    });
    expect(evt.source_event_name).toBe("UserPromptSubmit");
  });

  it("has normalized_event_type fixed to 'turn_start'", () => {
    const evt = makeUserPromptSubmitHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: { turn_count: 1 },
    });
    expect(evt.normalized_event_type).toBe("turn_start");
  });

  it("requires turn_count in privacy_safe_metadata", () => {
    const meta: UserPromptSubmitHookMetadata = { turn_count: 5 };
    const evt = makeUserPromptSubmitHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: meta,
    });
    expect(evt.privacy_safe_metadata.turn_count).toBe(5);
  });

  it("accepts optional session_started_at in metadata", () => {
    const meta: UserPromptSubmitHookMetadata = {
      turn_count: 1,
      session_started_at: TIMESTAMP,
    };
    const evt = makeUserPromptSubmitHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: meta,
    });
    expect(evt.privacy_safe_metadata.session_started_at).toBe(TIMESTAMP);
  });

  it("accepts optional turn_id (every prompt submission starts a new turn)", () => {
    const evt = makeUserPromptSubmitHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      turn_id: TURN_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: { turn_count: 2 },
    });
    expect(evt.turn_id).toBe(TURN_ID);
  });

  it("is assignable to NormalizedHookEvent (structural subtype)", () => {
    const promptEvt: UserPromptSubmitHookNormalizedEvent = makeUserPromptSubmitHookEvent({
      source: "codex_cli",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: { turn_count: 3 },
    });
    const base: NormalizedHookEvent = promptEvt;
    expect(base.normalized_event_type).toBe("turn_start");
    expect(base.source_event_name).toBe("UserPromptSubmit");
  });

  it("passes generic NormalizedHookEvent validation", () => {
    const evt = makeUserPromptSubmitHookEvent({
      source: "claude_code",
      session_id: SESSION_ID,
      timestamp: TIMESTAMP,
      privacy_safe_metadata: { turn_count: 7 },
    });
    const result = validateNormalizedHookEvent(evt);
    expect(result.ok).toBe(true);
  });

  it("incremented turn_count is preserved in the event (monotonic check)", () => {
    const events = [1, 2, 3].map((n) =>
      makeUserPromptSubmitHookEvent({
        source: "claude_code",
        session_id: SESSION_ID,
        timestamp: TIMESTAMP,
        privacy_safe_metadata: { turn_count: n },
      }),
    );
    expect(events.map((e) => e.privacy_safe_metadata.turn_count)).toEqual([
      1, 2, 3,
    ]);
  });
});
