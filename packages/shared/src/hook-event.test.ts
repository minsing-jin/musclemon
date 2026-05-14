/**
 * Tests for the NormalizedHookEvent schema (hook-event.ts).
 *
 * Covers:
 *   1. HOOK_EVENT_SCHEMA_VERSION constant is the string "1.0"
 *   2. NormalizedHookEventSchema (Zod) accepts a fully-valid event
 *   3. validateNormalizedHookEvent returns the project-standard
 *      ValidationResult shape on success and failure
 *   4. Every required field is enforced (missing fields → issues)
 *   5. Enum fields reject unknown values
 *   6. schemaVersion literal is enforced
 *   7. musclemonSessionId must be a uuid v4
 *   8. occurredAt must be ISO 8601 UTC ending in Z
 *   9. metadata fields are individually validated
 *  10. buildHookEvent produces a valid event and throws on invalid input
 */

import { describe, expect, it } from "vitest";

import {
  HOOK_EVENT_SCHEMA_VERSION,
  HOOK_EVENT_SOURCES,
  NORMALIZED_EVENT_TYPES,
  NormalizedHookEventSchema,
  buildHookEvent,
  validateNormalizedHookEvent,
  type NormalizedHookEvent,
} from "./hook-event";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const VALID_SESSION_ID = "11111111-2222-4333-8444-555555555555";
const VALID_TIMESTAMP = "2026-05-07T10:00:00.000Z";

function validEvent(): NormalizedHookEvent {
  return {
    schemaVersion: "1.0",
    source: "claude_code",
    sourceEventName: "Stop",
    normalizedEventType: "session_end",
    musclemonSessionId: VALID_SESSION_ID,
    vendorSessionId: "vendor-abc-123",
    vendorTurnId: null,
    occurredAt: VALID_TIMESTAMP,
    metadata: {
      model: "claude-sonnet-4-5",
      turnIndex: 7,
      toolCallCount: 3,
      durationMs: 4200,
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Schema version constant
// ---------------------------------------------------------------------------

describe("HOOK_EVENT_SCHEMA_VERSION", () => {
  it("is the string '1.0'", () => {
    expect(HOOK_EVENT_SCHEMA_VERSION).toBe("1.0");
  });

  it("is assignable as the schemaVersion field literal", () => {
    const event = validEvent();
    // TypeScript: this must compile without cast (same literal type).
    expect(event.schemaVersion).toBe(HOOK_EVENT_SCHEMA_VERSION);
  });
});

// ---------------------------------------------------------------------------
// 2. Enum constants
// ---------------------------------------------------------------------------

describe("HOOK_EVENT_SOURCES", () => {
  it("contains exactly claude_code and codex_cli", () => {
    expect([...HOOK_EVENT_SOURCES].sort()).toEqual(["claude_code", "codex_cli"]);
  });
});

describe("NORMALIZED_EVENT_TYPES", () => {
  it("contains all expected event types", () => {
    const expected = [
      "idle_no_action",
      "manual_command",
      "prompt_submit",
      "session_end",
      "session_start",
      "tool_use",
      "turn_complete",
    ];
    expect([...NORMALIZED_EVENT_TYPES].sort()).toEqual(expected);
  });
});

// ---------------------------------------------------------------------------
// 3. Zod schema — happy path
// ---------------------------------------------------------------------------

describe("NormalizedHookEventSchema", () => {
  it("accepts a fully valid event", () => {
    const result = NormalizedHookEventSchema.safeParse(validEvent());
    expect(result.success).toBe(true);
  });

  it("accepts an event with no optional fields", () => {
    const minimal: NormalizedHookEvent = {
      schemaVersion: "1.0",
      source: "codex_cli",
      sourceEventName: "UserPromptSubmit",
      normalizedEventType: "prompt_submit",
      musclemonSessionId: VALID_SESSION_ID,
      occurredAt: VALID_TIMESTAMP,
      metadata: {},
    };
    const result = NormalizedHookEventSchema.safeParse(minimal);
    expect(result.success).toBe(true);
  });

  it("accepts a codex_cli session_start event with codexSessionSource", () => {
    const event: NormalizedHookEvent = {
      schemaVersion: "1.0",
      source: "codex_cli",
      sourceEventName: "SessionStart",
      normalizedEventType: "session_start",
      musclemonSessionId: VALID_SESSION_ID,
      occurredAt: VALID_TIMESTAMP,
      metadata: { codexSessionSource: "startup" },
    };
    const result = NormalizedHookEventSchema.safeParse(event);
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 4. validateNormalizedHookEvent — ValidationResult shape
// ---------------------------------------------------------------------------

describe("validateNormalizedHookEvent", () => {
  it("returns { ok: true, value } for a valid event", () => {
    const event = validEvent();
    const result = validateNormalizedHookEvent(event);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.source).toBe("claude_code");
      expect(result.value.schemaVersion).toBe("1.0");
    }
  });

  it("returns { ok: false, issues } for a non-object", () => {
    const result = validateNormalizedHookEvent(null);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it("returns { ok: false, issues } for an empty object", () => {
    const result = validateNormalizedHookEvent({});
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it("issues have a path and message for each bad field", () => {
    const result = validateNormalizedHookEvent({
      schemaVersion: "9.9", // wrong literal
      source: "unknown_cli", // wrong enum
      sourceEventName: "", // too short
      normalizedEventType: "not_a_type",
      musclemonSessionId: "not-a-uuid",
      occurredAt: "2026-13-07T10:00:00Z", // invalid month
      metadata: {},
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      // Each issue must have a non-empty message.
      for (const issue of result.issues) {
        expect(typeof issue.message).toBe("string");
        expect(issue.message.length).toBeGreaterThan(0);
      }
      // We expect issues for: schemaVersion, source, sourceEventName,
      // normalizedEventType, musclemonSessionId, occurredAt at minimum.
      expect(result.issues.length).toBeGreaterThanOrEqual(5);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Required fields
// ---------------------------------------------------------------------------

describe("required fields", () => {
  const REQUIRED_FIELDS: (keyof NormalizedHookEvent)[] = [
    "schemaVersion",
    "source",
    "sourceEventName",
    "normalizedEventType",
    "musclemonSessionId",
    "occurredAt",
    "metadata",
  ];

  for (const field of REQUIRED_FIELDS) {
    it(`rejects an event missing '${field}'`, () => {
      const event = validEvent() as Record<string, unknown>;
      delete event[field];
      const result = validateNormalizedHookEvent(event);
      expect(result.ok).toBe(false);
    });
  }
});

// ---------------------------------------------------------------------------
// 6. Enum fields
// ---------------------------------------------------------------------------

describe("enum validation", () => {
  it("rejects an unknown source", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      source: "vscode_copilot",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects an unknown normalizedEventType", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      normalizedEventType: "realtime_pvp",
    });
    expect(result.ok).toBe(false);
  });

  it("accepts all known sources", () => {
    for (const source of HOOK_EVENT_SOURCES) {
      const result = validateNormalizedHookEvent({ ...validEvent(), source });
      expect(result.ok).toBe(true);
    }
  });

  it("accepts all known normalizedEventTypes", () => {
    for (const normalizedEventType of NORMALIZED_EVENT_TYPES) {
      const result = validateNormalizedHookEvent({
        ...validEvent(),
        normalizedEventType,
      });
      expect(result.ok).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 7. schemaVersion literal
// ---------------------------------------------------------------------------

describe("schemaVersion", () => {
  it("rejects a different version string", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      schemaVersion: "2.0",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a numeric version", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      schemaVersion: 1,
    });
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 8. musclemonSessionId uuid v4 enforcement
// ---------------------------------------------------------------------------

describe("musclemonSessionId", () => {
  it("rejects a non-uuid string", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      musclemonSessionId: "not-a-uuid",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a uuid v1", () => {
    // uuid v1 has '1' in the version nibble position
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      musclemonSessionId: "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
    });
    expect(result.ok).toBe(false);
  });

  it("accepts a valid uuid v4", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      musclemonSessionId: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    });
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 9. occurredAt timestamp validation
// ---------------------------------------------------------------------------

describe("occurredAt", () => {
  it("rejects a timestamp without Z suffix", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      occurredAt: "2026-05-07T10:00:00+00:00",
    });
    expect(result.ok).toBe(false);
  });

  it("rejects an invalid calendar date", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      occurredAt: "2026-13-07T10:00:00Z", // month 13
    });
    expect(result.ok).toBe(false);
  });

  it("accepts a timestamp with fractional seconds", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      occurredAt: "2026-05-07T10:00:00.123456Z",
    });
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 10. metadata field validation
// ---------------------------------------------------------------------------

describe("metadata", () => {
  it("rejects a negative turnIndex", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      metadata: { turnIndex: -1 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const paths = result.issues.map((i) => i.path);
      expect(paths.some((p) => p.includes("turnIndex"))).toBe(true);
    }
  });

  it("rejects a toolCallCount that is not an integer", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      metadata: { toolCallCount: 1.5 },
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a model string longer than 128 chars", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      metadata: { model: "a".repeat(129) },
    });
    expect(result.ok).toBe(false);
  });

  it("rejects a promptHash that isn't sha256:<64 hex>", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      metadata: { promptHash: "raw-prompt-text" },
    });
    expect(result.ok).toBe(false);
  });

  it("accepts a valid promptHash", () => {
    const hash = "sha256:" + "a".repeat(64);
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      metadata: { promptHash: hash },
    });
    expect(result.ok).toBe(true);
  });

  it("accepts null for nullable metadata fields", () => {
    const result = validateNormalizedHookEvent({
      ...validEvent(),
      metadata: {
        promptHash: null,
        turnIndex: null,
        toolCallCount: null,
        model: null,
        durationMs: null,
        vendorSubtype: null,
        codexSessionSource: null,
      },
    });
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 11. buildHookEvent
// ---------------------------------------------------------------------------

describe("buildHookEvent", () => {
  it("produces a valid event with schemaVersion auto-set", () => {
    const event = buildHookEvent({
      source: "claude_code",
      sourceEventName: "Stop",
      normalizedEventType: "session_end",
      musclemonSessionId: VALID_SESSION_ID,
      occurredAt: VALID_TIMESTAMP,
    });
    expect(event.schemaVersion).toBe(HOOK_EVENT_SCHEMA_VERSION);
    expect(event.metadata).toEqual({});
  });

  it("throws on invalid input", () => {
    expect(() =>
      buildHookEvent({
        source: "claude_code",
        sourceEventName: "Stop",
        normalizedEventType: "session_end",
        musclemonSessionId: "not-a-uuid", // invalid
        occurredAt: VALID_TIMESTAMP,
      }),
    ).toThrow(/invalid event/);
  });

  it("merges caller metadata with the default empty object", () => {
    const event = buildHookEvent({
      source: "codex_cli",
      sourceEventName: "UserPromptSubmit",
      normalizedEventType: "prompt_submit",
      musclemonSessionId: VALID_SESSION_ID,
      occurredAt: VALID_TIMESTAMP,
      metadata: { model: "gpt-5", turnIndex: 2 },
    });
    expect(event.metadata.model).toBe("gpt-5");
    expect(event.metadata.turnIndex).toBe(2);
  });
});
