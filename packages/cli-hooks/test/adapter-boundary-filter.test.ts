/**
 * Unit tests for the adapter boundary filter (Sub-AC 3.1.2).
 *
 * Each test group targets one stripping rule:
 *   1. Prohibited fields are dropped regardless of allowlist presence.
 *   2. Unrecognized (not_allowlisted) fields are stripped.
 *   3. Required fields that are absent produce "required_missing" and valid=false.
 *   4. Type validation: string_nonempty, string_iso_utc, string_enum, string.
 *   5. maxLength enforcement.
 *   6. enumValues enforcement.
 *   7. Happy-path: valid payloads pass through intact.
 *   8. Integration: real allowlist constants from hook-event-allowlist.ts.
 */

import { describe, expect, it } from "vitest";

import {
  filterHookPayload,
  type BoundaryFilterResult,
} from "../src/adapter-boundary-filter";
import {
  CLAUDE_CODE_STOP_PERMITTED_FIELDS,
  CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
  CODEX_MODERN_PERMITTED_FIELDS,
  CODEX_LEGACY_PERMITTED_FIELDS,
  type HookFieldSpec,
} from "../src/hook-event-allowlist";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeAllowlist(
  specs: Record<string, HookFieldSpec>,
): Record<string, HookFieldSpec> {
  return specs;
}

function droppedReasons(result: BoundaryFilterResult): Record<string, string> {
  return Object.fromEntries(result.dropped.map((d) => [d.key, d.reason]));
}

// ---------------------------------------------------------------------------
// 1. Prohibited fields
// ---------------------------------------------------------------------------

describe("prohibited fields", () => {
  const allowlist = makeAllowlist({
    session_id: {
      type: "string_nonempty",
      required: true,
      maxLength: 256,
      description: "session identifier",
    },
  });

  it("drops cwd (workspace path) with reason 'prohibited'", () => {
    const result = filterHookPayload(
      { session_id: "abc", cwd: "/home/user/project" },
      allowlist,
    );
    expect(result.fields).not.toHaveProperty("cwd");
    expect(droppedReasons(result)).toMatchObject({ cwd: "prohibited" });
  });

  it("drops transcript_path with reason 'prohibited'", () => {
    const result = filterHookPayload(
      { session_id: "abc", transcript_path: "/tmp/t.json" },
      allowlist,
    );
    expect(result.fields).not.toHaveProperty("transcript_path");
    expect(droppedReasons(result)).toMatchObject({
      transcript_path: "prohibited",
    });
  });

  it("drops all media/biometric fields with reason 'prohibited'", () => {
    const raw = {
      session_id: "abc",
      video: "base64data",
      image: "base64data",
      frame: "base64data",
      camera_frame: "base64data",
      landmark: "[]",
      pose_data: "{}",
      biometric: "{}",
      raw_media: "base64data",
    };
    const result = filterHookPayload(raw, allowlist);
    const reasons = droppedReasons(result);
    for (const prohibited of [
      "video", "image", "frame", "camera_frame",
      "landmark", "pose_data", "biometric", "raw_media",
    ]) {
      expect(reasons[prohibited]).toBe("prohibited");
      expect(result.fields).not.toHaveProperty(prohibited);
    }
  });

  it("drops tool_input and tool_response with reason 'prohibited'", () => {
    const result = filterHookPayload(
      { session_id: "abc", tool_input: "{}", tool_response: "{}" },
      allowlist,
    );
    expect(droppedReasons(result)).toMatchObject({
      tool_input: "prohibited",
      tool_response: "prohibited",
    });
  });

  it("defence-in-depth: drops a prohibited key even if listed in the allowlist", () => {
    const badAllowlist = makeAllowlist({
      session_id: {
        type: "string_nonempty",
        required: false,
        description: "session",
      },
      // Intentionally polluting the allowlist with a prohibited field:
      cwd: {
        type: "string",
        required: false,
        description: "should never appear",
      },
    });
    const result = filterHookPayload({ session_id: "abc", cwd: "/tmp" }, badAllowlist);
    expect(result.fields).not.toHaveProperty("cwd");
    expect(droppedReasons(result)).toMatchObject({ cwd: "prohibited" });
  });
});

// ---------------------------------------------------------------------------
// 2. Unrecognized (not_allowlisted) fields
// ---------------------------------------------------------------------------

describe("not_allowlisted fields", () => {
  const allowlist = makeAllowlist({
    session_id: {
      type: "string_nonempty",
      required: true,
      maxLength: 256,
      description: "session",
    },
  });

  it("strips unrecognized keys with reason 'not_allowlisted'", () => {
    const result = filterHookPayload(
      { session_id: "abc", cost_usd: 0.05, num_turns: 10 },
      allowlist,
    );
    expect(result.fields).not.toHaveProperty("cost_usd");
    expect(result.fields).not.toHaveProperty("num_turns");
    expect(droppedReasons(result)).toMatchObject({
      cost_usd: "not_allowlisted",
      num_turns: "not_allowlisted",
    });
  });

  it("returns only the allowlisted key in fields", () => {
    const result = filterHookPayload(
      { session_id: "abc", extra: "ignored" },
      allowlist,
    );
    expect(Object.keys(result.fields)).toEqual(["session_id"]);
  });
});

// ---------------------------------------------------------------------------
// 3. Required-missing fields
// ---------------------------------------------------------------------------

describe("required_missing fields", () => {
  const allowlist = makeAllowlist({
    session_id: {
      type: "string_nonempty",
      required: true,
      maxLength: 256,
      description: "required session",
    },
    ended_at: {
      type: "string_iso_utc",
      required: false,
      description: "optional timestamp",
    },
  });

  it("produces required_missing and valid=false when a required field is absent", () => {
    const result = filterHookPayload({}, allowlist);
    expect(result.valid).toBe(false);
    expect(droppedReasons(result)).toMatchObject({ session_id: "required_missing" });
  });

  it("does not create a drop entry for absent optional fields", () => {
    const result = filterHookPayload({ session_id: "abc" }, allowlist);
    expect(result.valid).toBe(true);
    expect(result.dropped.find((d) => d.key === "ended_at")).toBeUndefined();
  });

  it("valid=false when a required field fails type validation", () => {
    const result = filterHookPayload({ session_id: 42 }, allowlist);
    expect(result.valid).toBe(false);
    expect(droppedReasons(result)).toMatchObject({ session_id: "invalid_type" });
  });
});

// ---------------------------------------------------------------------------
// 4. Type validation
// ---------------------------------------------------------------------------

describe("type: string_nonempty", () => {
  const allowlist = makeAllowlist({
    field: { type: "string_nonempty", required: false, description: "x" },
  });

  it("accepts a non-empty string", () => {
    const r = filterHookPayload({ field: "hello" }, allowlist);
    expect(r.fields.field).toBe("hello");
  });

  it("rejects an empty string", () => {
    const r = filterHookPayload({ field: "" }, allowlist);
    expect(r.fields).not.toHaveProperty("field");
    expect(droppedReasons(r)).toMatchObject({ field: "invalid_type" });
  });

  it("rejects a number", () => {
    const r = filterHookPayload({ field: 123 }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ field: "invalid_type" });
  });

  it("rejects null", () => {
    const r = filterHookPayload({ field: null }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ field: "invalid_type" });
  });

  it("rejects an array", () => {
    const r = filterHookPayload({ field: [] }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ field: "invalid_type" });
  });
});

describe("type: string_iso_utc", () => {
  const allowlist = makeAllowlist({
    ts: { type: "string_iso_utc", required: false, description: "timestamp" },
  });

  it("accepts a valid ISO UTC timestamp", () => {
    const r = filterHookPayload({ ts: "2026-05-07T12:00:00.000Z" }, allowlist);
    expect(r.fields.ts).toBe("2026-05-07T12:00:00.000Z");
  });

  it("rejects a local ISO timestamp (no Z suffix)", () => {
    const r = filterHookPayload({ ts: "2026-05-07T12:00:00" }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ ts: "invalid_type" });
  });

  it("rejects a date-only string", () => {
    const r = filterHookPayload({ ts: "2026-05-07" }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ ts: "invalid_type" });
  });

  it("rejects a Unix epoch number", () => {
    const r = filterHookPayload({ ts: 1234567890000 }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ ts: "invalid_type" });
  });

  it("rejects an invalid date (month 13)", () => {
    const r = filterHookPayload({ ts: "2026-13-07T12:00:00Z" }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ ts: "invalid_type" });
  });
});

describe("type: string_enum", () => {
  const allowlist = makeAllowlist({
    status: {
      type: "string_enum",
      required: false,
      enumValues: ["active", "idle", "ended"],
      description: "status enum",
    },
  });

  it("accepts a value that is in enumValues", () => {
    const r = filterHookPayload({ status: "active" }, allowlist);
    expect(r.fields.status).toBe("active");
  });

  it("rejects a value that is not in enumValues", () => {
    const r = filterHookPayload({ status: "unknown_status" }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ status: "invalid_enum_value" });
  });

  it("rejects a non-string value", () => {
    const r = filterHookPayload({ status: 1 }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ status: "invalid_type" });
  });

  it("accepts any string when enumValues is absent (open enum)", () => {
    const openAllowlist = makeAllowlist({
      event: {
        type: "string_enum",
        required: false,
        description: "open enum — no enumValues specified",
      },
    });
    const r = filterHookPayload({ event: "anything" }, openAllowlist);
    expect(r.fields.event).toBe("anything");
  });
});

describe("type: string", () => {
  const allowlist = makeAllowlist({
    prompt: { type: "string", required: false, description: "any string" },
  });

  it("accepts a non-empty string", () => {
    const r = filterHookPayload({ prompt: "hello world" }, allowlist);
    expect(r.fields.prompt).toBe("hello world");
  });

  it("accepts an empty string", () => {
    const r = filterHookPayload({ prompt: "" }, allowlist);
    expect(r.fields.prompt).toBe("");
  });

  it("rejects a number", () => {
    const r = filterHookPayload({ prompt: 42 }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ prompt: "invalid_type" });
  });

  it("rejects an object", () => {
    const r = filterHookPayload({ prompt: { text: "hi" } }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ prompt: "invalid_type" });
  });
});

// ---------------------------------------------------------------------------
// 5. maxLength enforcement
// ---------------------------------------------------------------------------

describe("maxLength enforcement", () => {
  const allowlist = makeAllowlist({
    id: {
      type: "string_nonempty",
      required: false,
      maxLength: 10,
      description: "short id",
    },
  });

  it("accepts a string at exactly maxLength", () => {
    const r = filterHookPayload({ id: "1234567890" }, allowlist);
    expect(r.fields.id).toBe("1234567890");
  });

  it("rejects a string exceeding maxLength", () => {
    const r = filterHookPayload({ id: "12345678901" }, allowlist);
    expect(droppedReasons(r)).toMatchObject({ id: "exceeds_max_length" });
    expect(r.fields).not.toHaveProperty("id");
  });

  it("does not apply maxLength when it is undefined", () => {
    const noLimitAllowlist = makeAllowlist({
      text: { type: "string", required: false, description: "unbounded" },
    });
    const longValue = "x".repeat(10_000);
    const r = filterHookPayload({ text: longValue }, noLimitAllowlist);
    expect(r.fields.text).toBe(longValue);
  });
});

// ---------------------------------------------------------------------------
// 6. Privacy-sensitive fields pass through (adapter must hash them)
// ---------------------------------------------------------------------------

describe("privacySensitive fields", () => {
  it("passes raw prompt text through fields (adapter is responsible for hashing)", () => {
    // The filter itself does NOT hash — it leaves that to the adapter.
    // The `prompt` field in CODEX_MODERN_PERMITTED_FIELDS is privacySensitive.
    const result = filterHookPayload(
      { session_id: "s1", prompt: "write me a test" },
      CODEX_MODERN_PERMITTED_FIELDS,
    );
    // The raw value must be present so the adapter can hash it.
    expect(result.fields.prompt).toBe("write me a test");
    // …and it must NOT appear in dropped.
    expect(result.dropped.find((d) => d.key === "prompt")).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 7. Valid payload (no drops) → valid=true
// ---------------------------------------------------------------------------

describe("happy path", () => {
  const allowlist = makeAllowlist({
    session_id: {
      type: "string_nonempty",
      required: true,
      maxLength: 256,
      description: "required",
    },
    ended_at: {
      type: "string_iso_utc",
      required: false,
      description: "optional",
    },
  });

  it("returns valid=true and all fields when payload is clean", () => {
    const result = filterHookPayload(
      { session_id: "abc123", ended_at: "2026-05-07T10:00:00Z" },
      allowlist,
    );
    expect(result.valid).toBe(true);
    expect(result.fields).toEqual({
      session_id: "abc123",
      ended_at: "2026-05-07T10:00:00Z",
    });
    expect(result.dropped).toHaveLength(0);
  });

  it("does not mutate the original raw object", () => {
    const raw = { session_id: "original", extra: "unrelated" };
    filterHookPayload(raw, allowlist);
    expect(raw).toEqual({ session_id: "original", extra: "unrelated" });
  });

  it("returns an empty fields object for an empty payload with no required fields", () => {
    const optionalAllowlist = makeAllowlist({
      ts: { type: "string_iso_utc", required: false, description: "opt" },
    });
    const result = filterHookPayload({}, optionalAllowlist);
    expect(result.valid).toBe(true);
    expect(result.fields).toEqual({});
    expect(result.dropped).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// 8. Integration: real allowlist constants
// ---------------------------------------------------------------------------

describe("CLAUDE_CODE_STOP_PERMITTED_FIELDS (integration)", () => {
  it("accepts a minimal valid Claude Stop payload", () => {
    const result = filterHookPayload(
      { session_id: "claude-abc-123" },
      CLAUDE_CODE_STOP_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(true);
    expect(result.fields.session_id).toBe("claude-abc-123");
  });

  it("accepts session_id + ended_at (snake_case)", () => {
    const result = filterHookPayload(
      { session_id: "s", ended_at: "2026-05-07T00:00:00Z" },
      CLAUDE_CODE_STOP_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(true);
    expect(result.fields).toEqual({
      session_id: "s",
      ended_at: "2026-05-07T00:00:00Z",
    });
  });

  it("strips transcript_path, cost_usd, num_turns from Claude Stop payload", () => {
    const result = filterHookPayload(
      {
        session_id: "s",
        transcript_path: "/tmp/t.json",
        cost_usd: 0.01,
        num_turns: 5,
      },
      CLAUDE_CODE_STOP_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(true);
    const reasons = droppedReasons(result);
    expect(reasons["transcript_path"]).toBe("prohibited");
    expect(reasons["cost_usd"]).toBe("not_allowlisted");
    expect(reasons["num_turns"]).toBe("not_allowlisted");
  });

  it("returns valid=false when session_id is missing", () => {
    const result = filterHookPayload(
      { ended_at: "2026-05-07T00:00:00Z" },
      CLAUDE_CODE_STOP_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(false);
    expect(droppedReasons(result)).toMatchObject({
      session_id: "required_missing",
    });
  });
});

describe("CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS (integration)", () => {
  it("accepts session_id only", () => {
    const result = filterHookPayload(
      { session_id: "s" },
      CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(true);
    expect(result.fields.session_id).toBe("s");
  });

  it("strips raw prompt field (not in allowlist by design)", () => {
    // Claude Code does include 'prompt' in UserPromptSubmit but the adapter
    // deliberately does NOT list it in CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS.
    const result = filterHookPayload(
      { session_id: "s", prompt: "sensitive text" },
      CLAUDE_CODE_PROMPT_SUBMIT_PERMITTED_FIELDS,
    );
    expect(result.fields).not.toHaveProperty("prompt");
    expect(droppedReasons(result)).toMatchObject({
      prompt: "not_allowlisted",
    });
  });
});

describe("CODEX_MODERN_PERMITTED_FIELDS (integration)", () => {
  it("accepts a full valid Codex modern SessionStart payload", () => {
    const result = filterHookPayload(
      {
        hook_event_name: "SessionStart",
        session_id: "codex-session-1",
        turn_id: "turn-1",
        model: "gpt-5",
        source: "startup",
        prompt: "hello",
      },
      CODEX_MODERN_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(true);
    expect(result.fields).toEqual({
      hook_event_name: "SessionStart",
      session_id: "codex-session-1",
      turn_id: "turn-1",
      model: "gpt-5",
      source: "startup",
      prompt: "hello",
    });
  });

  it("drops an unknown hook_event_name value", () => {
    const result = filterHookPayload(
      { hook_event_name: "UnknownEvent", session_id: "s" },
      CODEX_MODERN_PERMITTED_FIELDS,
    );
    expect(droppedReasons(result)).toMatchObject({
      hook_event_name: "invalid_enum_value",
    });
    expect(result.fields).not.toHaveProperty("hook_event_name");
  });

  it("drops cwd and tool_input from a Codex payload", () => {
    const result = filterHookPayload(
      { session_id: "s", cwd: "/home/user", tool_input: "{}" },
      CODEX_MODERN_PERMITTED_FIELDS,
    );
    const reasons = droppedReasons(result);
    expect(reasons["cwd"]).toBe("prohibited");
    expect(reasons["tool_input"]).toBe("prohibited");
  });
});

describe("CODEX_LEGACY_PERMITTED_FIELDS (integration)", () => {
  it("accepts a minimal valid legacy notify payload", () => {
    const result = filterHookPayload(
      { type: "agent-turn-complete", "thread-id": "t1" },
      CODEX_LEGACY_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(true);
    expect(result.fields).toEqual({
      type: "agent-turn-complete",
      "thread-id": "t1",
    });
  });

  it("returns valid=false when type is wrong enum value", () => {
    const result = filterHookPayload(
      { type: "something-else", "thread-id": "t1" },
      CODEX_LEGACY_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(false);
    expect(droppedReasons(result)).toMatchObject({
      type: "invalid_enum_value",
    });
  });

  it("returns valid=false when thread-id is missing", () => {
    const result = filterHookPayload(
      { type: "agent-turn-complete" },
      CODEX_LEGACY_PERMITTED_FIELDS,
    );
    expect(result.valid).toBe(false);
    expect(droppedReasons(result)).toMatchObject({
      "thread-id": "required_missing",
    });
  });
});
