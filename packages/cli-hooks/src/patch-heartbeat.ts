import {
  buildSessionHeartbeatUrl,
  formatIsoUtc,
  heartbeatToWire,
  type ActiveSessionStatus,
  type SessionHeartbeatRequest,
} from "./wire.js";
import type { QueuedSessionHeartbeat } from "./state.js";
import type { Clock, FetchFn, Logger } from "./post-end.js";

export type QueueHeartbeatAppend = (
  event: QueuedSessionHeartbeat,
) => Promise<void>;

export interface PatchSessionHeartbeatInput extends SessionHeartbeatRequest {
  musclemonSessionId: string;
}

export interface PatchSessionHeartbeatDeps {
  apiBase: string;
  authToken: string;
  fetch: FetchFn;
  clock: Clock;
  queueAppend: QueueHeartbeatAppend;
  log: Logger;
  timeoutMs?: number;
}

export type PatchSessionHeartbeatResult =
  | { status: "sent" }
  | { status: "dropped"; httpStatus: number }
  | { status: "queued"; reason: "server_error" | "network_error" }
  | { status: "queue_failed"; reason: "server_error" | "network_error" };

async function queueHeartbeat(
  input: PatchSessionHeartbeatInput,
  deps: PatchSessionHeartbeatDeps,
  reason: "server_error" | "network_error",
): Promise<PatchSessionHeartbeatResult> {
  const event: QueuedSessionHeartbeat = {
    musclemonSessionId: input.musclemonSessionId,
    lastActivityAt: input.lastActivityAt,
    status: input.status,
    turnCount: input.turnCount,
    promptHash: input.promptHash,
    queuedAt: formatIsoUtc(deps.clock.now()),
  };
  try {
    await deps.queueAppend(event);
    return { status: "queued", reason };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log.error(
      `Musclemon: failed to queue session heartbeat event: ${message}`,
    );
    return { status: "queue_failed", reason };
  }
}

export async function patchSessionHeartbeat(
  input: PatchSessionHeartbeatInput,
  deps: PatchSessionHeartbeatDeps,
): Promise<PatchSessionHeartbeatResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), deps.timeoutMs ?? 3000);
  const url = buildSessionHeartbeatUrl(deps.apiBase, input.musclemonSessionId);

  try {
    const response = await deps.fetch(url, {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${deps.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(
        heartbeatToWire({
          lastActivityAt: input.lastActivityAt,
          status: input.status,
          turnCount: input.turnCount,
          promptHash: input.promptHash,
        }),
      ),
      signal: controller.signal,
    });

    if (response.ok) return { status: "sent" };

    if (response.status >= 400 && response.status < 500) {
      deps.log.warn(
        `Musclemon: session heartbeat PATCH returned ${response.status}; dropping without retry.`,
      );
      return { status: "dropped", httpStatus: response.status };
    }

    deps.log.warn(
      `Musclemon: session heartbeat PATCH returned ${response.status}; queued for retry.`,
    );
    return queueHeartbeat(input, deps, "server_error");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log.warn(
      `Musclemon: session heartbeat PATCH failed; queued for retry: ${message}`,
    );
    return queueHeartbeat(input, deps, "network_error");
  } finally {
    clearTimeout(timeout);
  }
}

export type { ActiveSessionStatus };
