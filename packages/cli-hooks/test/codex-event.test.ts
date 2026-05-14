import { describe, expect, it } from "vitest";

import { parseCodexEvent } from "../src/adapters/codex-event";

describe("parseCodexEvent", () => {
  it("parses a modern hooks Stop payload from stdin", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        session_id: "thread-1",
        turn_id: "turn-1",
        hook_event_name: "Stop",
        cwd: "/tmp",
        model: "gpt-5",
        permission_mode: "default",
        stop_hook_active: false,
        last_assistant_message: "secret",
      }),
      argv: ["node", "codex-stop.mjs"],
    });

    expect(event).toEqual({
      source: "modern",
      eventName: "Stop",
      sessionId: "thread-1",
      turnId: "turn-1",
      model: "gpt-5",
      codexSessionSource: undefined,
    });
  });

  it("parses a modern hooks UserPromptSubmit payload", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        session_id: "thread-1",
        turn_id: "turn-2",
        hook_event_name: "UserPromptSubmit",
        prompt: "secret",
      }),
      argv: ["node", "codex-prompt-submit.mjs"],
    });

    expect(event?.source).toBe("modern");
    expect(event?.eventName).toBe("UserPromptSubmit");
    expect(event?.sessionId).toBe("thread-1");
    expect(event?.turnId).toBe("turn-2");
  });

  it("parses a legacy notify payload from the last argv element", () => {
    const event = parseCodexEvent({
      stdinText: "",
      argv: [
        "node",
        "codex-notify.mjs",
        JSON.stringify({
          type: "agent-turn-complete",
          "thread-id": "thread-1",
          "turn-id": "12345",
          cwd: "/tmp",
          client: "codex-tui",
        }),
      ],
    });

    expect(event).toEqual({
      source: "legacy_notify",
      eventName: "agent-turn-complete",
      sessionId: "thread-1",
      turnId: "12345",
    });
  });

  it("returns undefined when neither stdin nor argv carries an event", () => {
    expect(
      parseCodexEvent({ stdinText: "", argv: ["node", "codex-stop.mjs"] }),
    ).toBeUndefined();
  });

  it("returns undefined for malformed JSON on stdin", () => {
    expect(
      parseCodexEvent({
        stdinText: "{not valid",
        argv: ["node", "codex-stop.mjs"],
      }),
    ).toBeUndefined();
  });

  it("returns undefined for non-object JSON (arrays, primitives)", () => {
    expect(
      parseCodexEvent({
        stdinText: "[1, 2, 3]",
        argv: ["node", "codex-stop.mjs"],
      }),
    ).toBeUndefined();
    expect(
      parseCodexEvent({
        stdinText: "\"just-a-string\"",
        argv: ["node", "codex-stop.mjs"],
      }),
    ).toBeUndefined();
  });

  it("prefers stdin over argv when both are present", () => {
    const event = parseCodexEvent({
      stdinText: JSON.stringify({
        session_id: "from-stdin",
        hook_event_name: "Stop",
      }),
      argv: [
        "node",
        "codex-stop.mjs",
        JSON.stringify({
          type: "agent-turn-complete",
          "thread-id": "from-argv",
        }),
      ],
    });

    expect(event?.source).toBe("modern");
    expect(event?.sessionId).toBe("from-stdin");
  });
});
