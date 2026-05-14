import { describe, expect, it } from "vitest";

import {
  CLAUDE_CODE_STOP_PERMITTED_FIELDS,
  CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
  CODEX_MODERN_PERMITTED_FIELDS,
  CODEX_LEGACY_PERMITTED_FIELDS,
  PROHIBITED_RAW_FIELDS,
  NORMALIZED_EVENT_TYPES,
  HOOK_ADAPTER_SOURCES,
  extractPermittedFields,
  isPermittedField,
  isProhibitedField,
} from "../src/hook-event-allowlist";

// ---------------------------------------------------------------------------
// Field presence: ensure each required field is defined and has a spec
// ---------------------------------------------------------------------------

describe("CLAUDE_CODE_STOP_PERMITTED_FIELDS", () => {
  it("declares session_id as required string_nonempty", () => {
    const spec = CLAUDE_CODE_STOP_PERMITTED_FIELDS.session_id;
    expect(spec.type).toBe("string_nonempty");
    expect(spec.required).toBe(true);
    expect(spec.maxLength).toBeGreaterThan(0);
  });

  it("declares ended_at as optional string_iso_utc", () => {
    const spec = CLAUDE_CODE_STOP_PERMITTED_FIELDS.ended_at;
    expect(spec.type).toBe("string_iso_utc");
    expect(spec.required).toBe(false);
  });

  it("declares endedAt as optional string_iso_utc (camelCase variant)", () => {
    const spec = CLAUDE_CODE_STOP_PERMITTED_FIELDS.endedAt;
    expect(spec.type).toBe("string_iso_utc");
    expect(spec.required).toBe(false);
  });
});

describe("CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS", () => {
  it("declares session_id as required", () => {
    expect(CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS.session_id.required).toBe(true);
  });

  it("declares submitted_at as optional string_iso_utc", () => {
    const spec = CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS.submitted_at;
    expect(spec.type).toBe("string_iso_utc");
    expect(spec.required).toBe(false);
  });

  it("does NOT include a prompt field (raw prompt must never be read)", () => {
    expect(
      Object.prototype.hasOwnProperty.call(
        CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
        "prompt",
      ),
    ).toBe(false);
  });
});

describe("CODEX_MODERN_PERMITTED_FIELDS", () => {
  it("declares hook_event_name as string_enum", () => {
    const spec = CODEX_MODERN_PERMITTED_FIELDS.hook_event_name;
    expect(spec.type).toBe("string_enum");
    expect(spec.enumValues).toContain("SessionStart");
    expect(spec.enumValues).toContain("UserPromptSubmit");
    expect(spec.enumValues).toContain("Stop");
  });

  it("declares session_id as optional string_nonempty", () => {
    const spec = CODEX_MODERN_PERMITTED_FIELDS.session_id;
    expect(spec.type).toBe("string_nonempty");
    expect(spec.required).toBe(false);
  });

  it("declares turn_id as optional string_nonempty", () => {
    const spec = CODEX_MODERN_PERMITTED_FIELDS.turn_id;
    expect(spec.type).toBe("string_nonempty");
    expect(spec.required).toBe(false);
  });

  it("marks prompt as privacySensitive (client-side hash only)", () => {
    const spec = CODEX_MODERN_PERMITTED_FIELDS.prompt;
    expect(spec.privacySensitive).toBe(true);
  });

  it("declares source as string_enum with startup/resume/clear", () => {
    const spec = CODEX_MODERN_PERMITTED_FIELDS.source;
    expect(spec.type).toBe("string_enum");
    expect(spec.enumValues).toContain("startup");
    expect(spec.enumValues).toContain("resume");
    expect(spec.enumValues).toContain("clear");
  });
});

describe("CODEX_LEGACY_PERMITTED_FIELDS", () => {
  it("declares type as required string_enum with agent-turn-complete", () => {
    const spec = CODEX_LEGACY_PERMITTED_FIELDS.type;
    expect(spec.type).toBe("string_enum");
    expect(spec.required).toBe(true);
    expect(spec.enumValues).toContain("agent-turn-complete");
  });

  it("declares thread-id as required (legacy session identifier)", () => {
    const spec = CODEX_LEGACY_PERMITTED_FIELDS["thread-id"];
    expect(spec.type).toBe("string_nonempty");
    expect(spec.required).toBe(true);
  });

  it("declares turn-id as optional", () => {
    const spec = CODEX_LEGACY_PERMITTED_FIELDS["turn-id"];
    expect(spec.required).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Prohibited fields deny list
// ---------------------------------------------------------------------------

describe("PROHIBITED_RAW_FIELDS", () => {
  const prohibited = PROHIBITED_RAW_FIELDS as readonly string[];

  it("includes cwd (workspace path PII)", () => {
    expect(prohibited).toContain("cwd");
  });

  it("includes transcript_path", () => {
    expect(prohibited).toContain("transcript_path");
  });

  it("includes tool_input and tool_response", () => {
    expect(prohibited).toContain("tool_input");
    expect(prohibited).toContain("tool_response");
  });

  it("includes video, image, frame, and biometric (camera privacy)", () => {
    expect(prohibited).toContain("video");
    expect(prohibited).toContain("image");
    expect(prohibited).toContain("frame");
    expect(prohibited).toContain("biometric");
  });

  it("includes last_assistant_message", () => {
    expect(prohibited).toContain("last_assistant_message");
  });
});

// ---------------------------------------------------------------------------
// Normalized event type and source enums
// ---------------------------------------------------------------------------

describe("NORMALIZED_EVENT_TYPES", () => {
  it("includes session_start, session_end, and heartbeat", () => {
    expect(NORMALIZED_EVENT_TYPES).toContain("session_start");
    expect(NORMALIZED_EVENT_TYPES).toContain("session_end");
    expect(NORMALIZED_EVENT_TYPES).toContain("heartbeat");
  });
});

describe("HOOK_ADAPTER_SOURCES", () => {
  it("includes claude_code and codex_cli", () => {
    expect(HOOK_ADAPTER_SOURCES).toContain("claude_code");
    expect(HOOK_ADAPTER_SOURCES).toContain("codex_cli");
  });
});

// ---------------------------------------------------------------------------
// extractPermittedFields runtime helper
// ---------------------------------------------------------------------------

describe("extractPermittedFields", () => {
  it("keeps only keys present in the allowlist", () => {
    const raw = {
      session_id: "abc",
      ended_at: "2026-01-01T00:00:00Z",
      cwd: "/home/user/secret",          // not in allowlist → stripped
      transcript_path: "/tmp/t.json",    // not in allowlist → stripped
    };
    const result = extractPermittedFields(
      raw as Record<string, unknown>,
      CLAUDE_CODE_STOP_PERMITTED_FIELDS,
    );
    expect(Object.keys(result).sort()).toEqual(["ended_at", "session_id"]);
    expect(result["cwd"]).toBeUndefined();
    expect(result["transcript_path"]).toBeUndefined();
  });

  it("does not include keys absent from the raw payload", () => {
    const raw = { session_id: "abc" };
    const result = extractPermittedFields(
      raw as Record<string, unknown>,
      CLAUDE_CODE_STOP_PERMITTED_FIELDS,
    );
    expect(result).toEqual({ session_id: "abc" });
    expect(Object.prototype.hasOwnProperty.call(result, "ended_at")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(result, "endedAt")).toBe(false);
  });

  it("strips prohibited fields even if they somehow appeared in the allowlist (defence-in-depth)", () => {
    // Build a synthetic allowlist that mistakenly includes "cwd"
    const syntheticAllowlist = {
      session_id: CLAUDE_CODE_STOP_PERMITTED_FIELDS.session_id,
      // We have to cast here because "cwd" is prohibited and TypeScript knows it
    } as Record<string, (typeof CLAUDE_CODE_STOP_PERMITTED_FIELDS)[keyof typeof CLAUDE_CODE_STOP_PERMITTED_FIELDS]>;
    // Manually insert the key to simulate the mistake
    (syntheticAllowlist as Record<string, unknown>)["cwd"] =
      CLAUDE_CODE_STOP_PERMITTED_FIELDS.session_id;

    const raw = { session_id: "abc", cwd: "/secret" };
    const result = extractPermittedFields(
      raw as Record<string, unknown>,
      syntheticAllowlist as Record<string, (typeof CLAUDE_CODE_STOP_PERMITTED_FIELDS)[keyof typeof CLAUDE_CODE_STOP_PERMITTED_FIELDS]>,
    );
    // "cwd" is in PROHIBITED_RAW_FIELDS so defence-in-depth strips it
    expect(result["cwd"]).toBeUndefined();
    expect(result["session_id"]).toBe("abc");
  });
});

// ---------------------------------------------------------------------------
// isPermittedField and isProhibitedField helpers
// ---------------------------------------------------------------------------

describe("isPermittedField", () => {
  it("returns true for known allowed keys", () => {
    expect(
      isPermittedField(CODEX_MODERN_PERMITTED_FIELDS, "session_id"),
    ).toBe(true);
    expect(
      isPermittedField(CODEX_MODERN_PERMITTED_FIELDS, "hook_event_name"),
    ).toBe(true);
  });

  it("returns false for unknown keys", () => {
    expect(
      isPermittedField(CODEX_MODERN_PERMITTED_FIELDS, "cwd"),
    ).toBe(false);
    expect(
      isPermittedField(CODEX_MODERN_PERMITTED_FIELDS, "__proto__"),
    ).toBe(false);
  });
});

describe("isProhibitedField", () => {
  it("returns true for denied field names", () => {
    expect(isProhibitedField("cwd")).toBe(true);
    expect(isProhibitedField("transcript_path")).toBe(true);
    expect(isProhibitedField("biometric")).toBe(true);
    expect(isProhibitedField("video")).toBe(true);
  });

  it("returns false for allowed field names", () => {
    expect(isProhibitedField("session_id")).toBe(false);
    expect(isProhibitedField("hook_event_name")).toBe(false);
    expect(isProhibitedField("ended_at")).toBe(false);
  });
});
