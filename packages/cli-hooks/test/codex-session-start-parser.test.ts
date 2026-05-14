/**
 * Unit tests for `parseCodexCliSessionStart`.
 *
 * Coverage goals:
 *  - Happy path: valid payload → correct NormalizedHookEvent fields
 *  - Codex-specific fields: codexSessionSource ("startup" | "resume" | "clear")
 *  - Codex-specific fields: model slug extraction and nullability
 *  - Codex-specific fields: hook_event_name preservation / default fallback
 *  - Missing/invalid session_id: returns undefined
 *  - session_id boundary: exactly 256 chars accepted, 257 rejected
 *  - Prohibited fields: cwd, transcript_path, permission_mode stripped
 *  - promptHash: always null (SessionStart carries no prompt)
 *  - normalizedEventType: always "session_start"
 *  - source: always "codex_cli"
 *  - timestamp: always stamped from clock.now() (no payload timestamp)
 *  - codexSessionSource: null for absent / invalid enum values
 *  - model: null when absent or empty string
 *  - Full cross-adapter NormalizedHookEvent shape contract
 *  - Realistic full Codex SessionStart payload
 */

import { describe, expect, it } from "vitest";

import { parseCodexCliSessionStart } from "../src/parsers/session-start";

// ---------------------------------------------------------------------------
// Test helpers
// ---------------------------------------------------------------------------

const NOW_ISO = "2026-05-07T09:00:00.000Z";
const NOW_EPOCH = Date.parse(NOW_ISO);

const fixedClock = { now: () => NOW_EPOCH };

// ---------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — happy path", () => {
  it("returns a valid NormalizedHookEvent for a minimal valid payload", () => {
    const raw = {
      session_id: "codex-session-start-abc",
      hook_event_name: "SessionStart",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceEventName).toBe("SessionStart");
    expect(event!.normalizedEventType).toBe("session_start");
    expect(event!.sourceSessionId).toBe("codex-session-start-abc");
    expect(event!.timestamp).toBe(NOW_ISO);
    expect(event!.promptHash).toBeNull();
    expect(event!.model).toBeNull();
    expect(event!.codexSessionSource).toBeNull();
  });

  it("extracts model slug when present", () => {
    const raw = {
      session_id: "codex-session-model",
      hook_event_name: "SessionStart",
      model: "gpt-5",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.model).toBe("gpt-5");
  });

  it("sets model to null when model is absent", () => {
    const raw = {
      session_id: "codex-session-nomodel",
      hook_event_name: "SessionStart",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.model).toBeNull();
  });

  it("sets model to null when model is an empty string", () => {
    const raw = {
      session_id: "codex-session-emptymodel",
      hook_event_name: "SessionStart",
      model: "",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    // Empty string model is not a meaningful value; parser must return null.
    expect(event?.model).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// codexSessionSource (Codex-specific field)
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — codexSessionSource (Codex-specific)", () => {
  it("extracts codexSessionSource 'startup' for a fresh session", () => {
    const raw = {
      session_id: "codex-session-startup",
      hook_event_name: "SessionStart",
      source: "startup",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.codexSessionSource).toBe("startup");
  });

  it("extracts codexSessionSource 'resume' for a resumed session", () => {
    const raw = {
      session_id: "codex-session-resume",
      hook_event_name: "SessionStart",
      source: "resume",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.codexSessionSource).toBe("resume");
  });

  it("extracts codexSessionSource 'clear' for a cleared session", () => {
    const raw = {
      session_id: "codex-session-clear",
      hook_event_name: "SessionStart",
      source: "clear",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.codexSessionSource).toBe("clear");
  });

  it("sets codexSessionSource to null when source field is absent", () => {
    const raw = {
      session_id: "codex-session-nosrc",
      hook_event_name: "SessionStart",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.codexSessionSource).toBeNull();
  });

  it("sets codexSessionSource to null for an unknown source discriminator", () => {
    // The allowlist validates the source enum; unknown values are dropped by
    // filterHookPayload before the parser reads the field.
    const raw = {
      session_id: "codex-session-badsrc",
      hook_event_name: "SessionStart",
      source: "unknown-source",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.codexSessionSource).toBeNull();
  });

  it("sets codexSessionSource to null when source is a number (wrong type)", () => {
    const raw = {
      session_id: "codex-session-numsrc",
      hook_event_name: "SessionStart",
      source: 42,
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.codexSessionSource).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// hook_event_name (Codex-specific: sourceEventName)
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — hook_event_name (sourceEventName)", () => {
  it("preserves hook_event_name 'SessionStart' as sourceEventName", () => {
    const raw = {
      session_id: "codex-session-name",
      hook_event_name: "SessionStart",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.sourceEventName).toBe("SessionStart");
  });

  it("defaults sourceEventName to 'SessionStart' when hook_event_name is absent", () => {
    const raw = { session_id: "codex-session-noname" };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.sourceEventName).toBe("SessionStart");
  });

  it("preserves an unexpected hook_event_name verbatim in sourceEventName", () => {
    // The parser preserves whatever came in; the adapter layer decides whether
    // to warn about unexpected event names.
    const raw = {
      session_id: "codex-session-odd",
      hook_event_name: "UserPromptSubmit",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.sourceEventName).toBe("UserPromptSubmit");
  });
});

// ---------------------------------------------------------------------------
// session_id validation
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — session_id validation", () => {
  it("returns undefined when session_id is absent", () => {
    const raw = { hook_event_name: "SessionStart", source: "startup" };

    expect(parseCodexCliSessionStart(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is an empty string", () => {
    const raw = { session_id: "", hook_event_name: "SessionStart" };

    expect(parseCodexCliSessionStart(raw, fixedClock)).toBeUndefined();
  });

  it("accepts a session_id exactly at the 256-char boundary", () => {
    const boundaryId = "a".repeat(256);
    const raw = { session_id: boundaryId, hook_event_name: "SessionStart" };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.sourceSessionId).toBe(boundaryId);
  });

  it("returns undefined when session_id exceeds the 256-char max length", () => {
    const raw = {
      session_id: "b".repeat(257),
      hook_event_name: "SessionStart",
    };

    expect(parseCodexCliSessionStart(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is a number (wrong type)", () => {
    const raw = { session_id: 12345, hook_event_name: "SessionStart" };

    expect(parseCodexCliSessionStart(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is null", () => {
    const raw = { session_id: null, hook_event_name: "SessionStart" };

    expect(parseCodexCliSessionStart(raw, fixedClock)).toBeUndefined();
  });

  it("returns undefined when session_id is a boolean", () => {
    const raw = { session_id: true, hook_event_name: "SessionStart" };

    expect(parseCodexCliSessionStart(raw, fixedClock)).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Timestamp
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — timestamp", () => {
  it("always uses clock.now() as timestamp (Codex SessionStart omits a timestamp)", () => {
    const raw = { session_id: "codex-session-ts", hook_event_name: "SessionStart" };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.timestamp).toBe(NOW_ISO);
  });

  it("uses the supplied clock, not a global Date.now()", () => {
    const CUSTOM_ISO = "2026-01-15T08:30:00.000Z";
    const customClock = { now: () => Date.parse(CUSTOM_ISO) };
    const raw = { session_id: "codex-session-customclock" };

    const event = parseCodexCliSessionStart(raw, customClock);

    expect(event?.timestamp).toBe(CUSTOM_ISO);
  });
});

// ---------------------------------------------------------------------------
// Privacy: prohibited and non-allowlisted fields
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — privacy (field stripping)", () => {
  it("strips prohibited field cwd and still parses successfully", () => {
    const raw = {
      session_id: "codex-session-pii",
      hook_event_name: "SessionStart",
      cwd: "/home/user/secret-project",
      source: "startup",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("cwd");
    expect(serialized).not.toContain("/home/user/secret-project");
  });

  it("strips prohibited field transcript_path", () => {
    const raw = {
      session_id: "codex-session-transcript",
      hook_event_name: "SessionStart",
      transcript_path: "/tmp/codex-transcript.jsonl",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("transcript_path");
    expect(serialized).not.toContain("/tmp/codex-transcript.jsonl");
  });

  it("strips non-allowlisted field permission_mode", () => {
    const raw = {
      session_id: "codex-session-permmode",
      hook_event_name: "SessionStart",
      permission_mode: "default",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("permission_mode");
    expect(serialized).not.toContain("default");
  });

  it("strips non-allowlisted field turn_id", () => {
    const raw = {
      session_id: "codex-session-turnid",
      hook_event_name: "SessionStart",
      turn_id: "turn-0",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    // turn_id is in the allowlist but should not appear in the NormalizedHookEvent
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("turn-0");
  });
});

// ---------------------------------------------------------------------------
// Constant null fields
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — constant null fields", () => {
  it("always sets promptHash to null (SessionStart carries no prompt text)", () => {
    // Even if a prompt field is accidentally present in the payload, it must
    // not produce a hash (the allowlist strips it for SessionStart contexts).
    const raw = {
      session_id: "codex-session-noprompt",
      hook_event_name: "SessionStart",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.promptHash).toBeNull();
  });

  it("always produces normalizedEventType 'session_start'", () => {
    const raw = { session_id: "codex-session-type" };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.normalizedEventType).toBe("session_start");
  });

  it("always produces source 'codex_cli'", () => {
    const raw = { session_id: "codex-session-src" };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event?.source).toBe("codex_cli");
  });
});

// ---------------------------------------------------------------------------
// Cross-adapter NormalizedHookEvent shape contract
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — NormalizedHookEvent shape contract", () => {
  it("all required NormalizedHookEvent fields are present and non-undefined", () => {
    const raw = {
      session_id: "codex-session-contract",
      hook_event_name: "SessionStart",
      source: "startup",
      model: "gpt-5",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock)!;

    expect(event).toBeDefined();

    const REQUIRED_KEYS = [
      "source",
      "sourceEventName",
      "normalizedEventType",
      "sourceSessionId",
      "timestamp",
      "promptHash",
      "model",
      "codexSessionSource",
    ] as const;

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
  });

  it("serializes to a valid JSON object with exactly the expected keys", () => {
    const raw = {
      session_id: "codex-session-jsonkeys",
      hook_event_name: "SessionStart",
      source: "startup",
      model: "gpt-5",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock)!;
    const keys = Object.keys(event).sort();

    expect(keys).toEqual([
      "codexSessionSource",
      "model",
      "normalizedEventType",
      "promptHash",
      "source",
      "sourceEventName",
      "sourceSessionId",
      "timestamp",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Realistic full payload
// ---------------------------------------------------------------------------

describe("parseCodexCliSessionStart — realistic full payload", () => {
  it("handles a full realistic Codex SessionStart payload (startup)", () => {
    const raw = {
      hook_event_name: "SessionStart",
      session_id: "a1b2c3d4-e5f6-4789-8abc-def012345678",
      source: "startup",
      model: "gpt-5",
      // Privacy-sensitive fields that MUST be stripped:
      cwd: "/Users/developer/projects/musclemon",
      transcript_path: "/Users/developer/.codex/sessions/a1b2c3d4.jsonl",
      permission_mode: "default",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.source).toBe("codex_cli");
    expect(event!.sourceEventName).toBe("SessionStart");
    expect(event!.normalizedEventType).toBe("session_start");
    expect(event!.sourceSessionId).toBe("a1b2c3d4-e5f6-4789-8abc-def012345678");
    expect(event!.timestamp).toBe(NOW_ISO);
    expect(event!.model).toBe("gpt-5");
    expect(event!.codexSessionSource).toBe("startup");
    expect(event!.promptHash).toBeNull();

    // Verify privacy: prohibited and non-allowlisted fields must not leak.
    const s = JSON.stringify(event);
    expect(s).not.toContain("cwd");
    expect(s).not.toContain("/Users/developer/projects");
    expect(s).not.toContain("transcript_path");
    expect(s).not.toContain(".codex/sessions");
    expect(s).not.toContain("permission_mode");
  });

  it("handles a full realistic Codex SessionStart payload (resume)", () => {
    const raw = {
      hook_event_name: "SessionStart",
      session_id: "resume-session-99",
      source: "resume",
      model: "gpt-4o",
      cwd: "/home/user/workspace",
      permission_mode: "auto",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.codexSessionSource).toBe("resume");
    expect(event!.model).toBe("gpt-4o");
    expect(JSON.stringify(event)).not.toContain("cwd");
    expect(JSON.stringify(event)).not.toContain("/home/user/workspace");
  });

  it("handles a full realistic Codex SessionStart payload (clear)", () => {
    const raw = {
      hook_event_name: "SessionStart",
      session_id: "clear-session-42",
      source: "clear",
    };

    const event = parseCodexCliSessionStart(raw, fixedClock);

    expect(event).toBeDefined();
    expect(event!.codexSessionSource).toBe("clear");
    expect(event!.model).toBeNull();
  });
});
