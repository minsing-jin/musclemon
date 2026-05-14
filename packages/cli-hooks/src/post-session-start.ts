import {
  buildSessionStartUrl,
  formatIsoUtc,
  type WireSessionStartRequest,
} from "./wire.js";
import type { Clock, FetchFn, Logger } from "./post-end.js";

export interface PostSessionStartInput {
  musclemonSessionId: string;
  source: "codex_cli" | "claude_code";
  clientVersion: string;
  platform: "macos" | "windows" | "linux";
  startedAt: string;
  workspaceLabel?: string | null;
}

export interface PostSessionStartDeps {
  apiBase: string;
  authToken: string;
  fetch: FetchFn;
  clock: Clock;
  log: Logger;
  timeoutMs?: number;
}

export type PostSessionStartResult =
  | { status: "sent" }
  | { status: "conflict" }
  | { status: "dropped"; httpStatus: number }
  | { status: "error"; reason: string };

/**
 * POST /v1/sessions — register a new coding_session with the backend.
 *
 * 409 Conflict is treated as a soft success (backend already has this session,
 * e.g. due to a resume). 4xx other than 409 is dropped without retry. 5xx and
 * network errors are returned as "error" — callers may surface them in strict
 * mode but should not fail the user's CLI.
 *
 * Camera data / prompt content is never sent. Only the session UUID,
 * timestamps, platform, and source slug leave the device.
 */
export async function postSessionStart(
  input: PostSessionStartInput,
  deps: PostSessionStartDeps,
): Promise<PostSessionStartResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), deps.timeoutMs ?? 3000);
  const url = buildSessionStartUrl(deps.apiBase);

  const body: WireSessionStartRequest = {
    session_id: input.musclemonSessionId,
    source: input.source,
    client_version: input.clientVersion,
    platform: input.platform,
    started_at: input.startedAt,
    workspace_label: input.workspaceLabel ?? null,
  };

  try {
    const response = await deps.fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (response.ok) return { status: "sent" };

    if (response.status === 409) {
      // Session already exists (e.g. resume) — not an error.
      return { status: "conflict" };
    }

    if (response.status >= 400 && response.status < 500) {
      deps.log.warn(
        `Musclemon: session start POST returned ${response.status}; dropping without retry.`,
      );
      return { status: "dropped", httpStatus: response.status };
    }

    deps.log.warn(
      `Musclemon: session start POST returned ${response.status}; will retry on next heartbeat.`,
    );
    return { status: "error", reason: `http_${response.status}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log.warn(
      `Musclemon: session start POST failed: ${message}; will retry on next heartbeat.`,
    );
    return { status: "error", reason: "network_error" };
  } finally {
    clearTimeout(timeout);
  }
}
