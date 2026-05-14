import { buildSessionEndUrl, formatIsoUtc, toWire, type SessionEndRequest } from "./wire.js";
import type { QueuedSessionEnd } from "./state.js";

export interface FetchResponse {
  ok: boolean;
  status: number;
  statusText?: string;
}

export type FetchFn = (
  input: string,
  init: {
    method: "POST" | "PATCH";
    headers: Record<string, string>;
    body: string;
    signal: AbortSignal;
  },
) => Promise<FetchResponse>;

export interface Clock {
  now(): number;
}

export interface Logger {
  error(message: string): void;
  warn(message: string): void;
}

export type QueueAppend = (event: QueuedSessionEnd) => Promise<void>;

export interface PostSessionEndInput extends SessionEndRequest {
  musclemonSessionId: string;
}

export interface PostSessionEndDeps {
  apiBase: string;
  authToken: string;
  fetch: FetchFn;
  clock: Clock;
  queueAppend: QueueAppend;
  log: Logger;
  timeoutMs?: number;
}

export type PostSessionEndResult =
  | { status: "sent" }
  | { status: "dropped"; httpStatus: number }
  | { status: "queued"; reason: "server_error" | "network_error" }
  | { status: "queue_failed"; reason: "server_error" | "network_error" };

async function queueEnd(
  input: PostSessionEndInput,
  deps: PostSessionEndDeps,
  reason: "server_error" | "network_error",
): Promise<PostSessionEndResult> {
  const event: QueuedSessionEnd = {
    musclemonSessionId: input.musclemonSessionId,
    endedAt: input.endedAt,
    queuedAt: formatIsoUtc(deps.clock.now()),
  };
  try {
    await deps.queueAppend(event);
    return { status: "queued", reason };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log.error(`Musclemon: failed to queue session end event: ${message}`);
    return { status: "queue_failed", reason };
  }
}

export async function postSessionEnd(
  input: PostSessionEndInput,
  deps: PostSessionEndDeps,
): Promise<PostSessionEndResult> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), deps.timeoutMs ?? 3000);
  const url = buildSessionEndUrl(deps.apiBase, input.musclemonSessionId);

  try {
    const response = await deps.fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${deps.authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(toWire({ endedAt: input.endedAt })),
      signal: controller.signal,
    });

    if (response.ok) return { status: "sent" };

    if (response.status >= 400 && response.status < 500) {
      deps.log.warn(
        `Musclemon: session end POST returned ${response.status}; dropping without retry.`,
      );
      return { status: "dropped", httpStatus: response.status };
    }

    deps.log.warn(
      `Musclemon: session end POST returned ${response.status}; queued for retry.`,
    );
    return queueEnd(input, deps, "server_error");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log.warn(`Musclemon: session end POST failed; queued for retry: ${message}`);
    return queueEnd(input, deps, "network_error");
  } finally {
    clearTimeout(timeout);
  }
}
