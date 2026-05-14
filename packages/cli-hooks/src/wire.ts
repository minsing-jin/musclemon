import { createHash } from "node:crypto";

// packages/shared has no npm entrypoint yet, so this NodeNext package keeps
// these tiny helpers local while matching packages/shared/src/session.ts.
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ISO_UTC_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d{1,6})?Z$/;

export interface SessionEndRequest {
  endedAt: string;
}

export interface WireSessionEndRequest {
  ended_at: string;
}

// Mirror of session_schemas.SessionStatus, minus "ended" — heartbeats can
// never set status="ended"; that transition belongs to /end.
export type ActiveSessionStatus = "active" | "idle";

export interface SessionHeartbeatRequest {
  lastActivityAt: string;
  status: ActiveSessionStatus;
  turnCount?: number;
  /** Privacy-safe SHA-256 hash of the prompt text. Never contains raw prompt. */
  promptHash?: string | null;
}

export interface WireSessionHeartbeatRequest {
  last_activity_at: string;
  status: ActiveSessionStatus;
  turn_count?: number;
  /** Wire: privacy-safe SHA-256 hash of the prompt text. */
  prompt_hash?: string | null;
}

export function isUuidV4(value: unknown): value is string {
  return typeof value === "string" && UUID_V4_RE.test(value);
}

export function isIsoUtcTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if (value.length > 40) return false;
  const match = ISO_UTC_RE.exec(value);
  if (!match) return false;
  const [, y, mo, d, h, mi, s] = match;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = Number(s);
  if (month < 1 || month > 12) return false;
  if (hour > 23 || minute > 59 || second > 59) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day < 1 || day > lastDay) return false;
  return Number.isFinite(Date.parse(value));
}

export function formatIsoUtc(epochMs: number): string {
  return new Date(epochMs).toISOString();
}

/**
 * Compute a one-way SHA-256 hash of a prompt string for privacy-safe
 * per-turn event capture. Returns `sha256:<hex>` or `null` for empty/missing input.
 * Raw prompt text is never forwarded — only this hash leaves the device.
 */
export function hashPromptText(text: string | undefined | null): string | null {
  if (!text || text.trim().length === 0) return null;
  return `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
}

export function toWire(request: SessionEndRequest): WireSessionEndRequest {
  return { ended_at: request.endedAt };
}

export function fromWire(request: WireSessionEndRequest): SessionEndRequest {
  return { endedAt: request.ended_at };
}

export function heartbeatToWire(
  request: SessionHeartbeatRequest,
): WireSessionHeartbeatRequest {
  // Pydantic's _StrictModel forbids unknown keys, so only emit turn_count
  // when the caller has a value to send.
  const wire: WireSessionHeartbeatRequest = {
    last_activity_at: request.lastActivityAt,
    status: request.status,
  };
  if (request.turnCount !== undefined) {
    wire.turn_count = request.turnCount;
  }
  if (request.promptHash != null) {
    wire.prompt_hash = request.promptHash;
  }
  return wire;
}

export function buildSessionEndUrl(apiBase: string, musclemonSessionId: string): string {
  const base = apiBase.replace(/\/+$/, "");
  return `${base}/v1/sessions/${encodeURIComponent(musclemonSessionId)}/end`;
}

export function buildSessionHeartbeatUrl(
  apiBase: string,
  musclemonSessionId: string,
): string {
  const base = apiBase.replace(/\/+$/, "");
  return `${base}/v1/sessions/${encodeURIComponent(musclemonSessionId)}`;
}

/** Wire shape for POST /v1/sessions (snake_case). */
export interface WireSessionStartRequest {
  session_id: string;
  source: "codex_cli" | "claude_code";
  client_version: string;
  platform: "macos" | "windows" | "linux";
  started_at: string;
  workspace_label: string | null;
}

export function buildSessionStartUrl(apiBase: string): string {
  return `${apiBase.replace(/\/+$/, "")}/v1/sessions`;
}

/** Detect the current OS and normalize to the Musclemon wire platform enum. */
export function detectPlatform(): "macos" | "windows" | "linux" {
  if (process.platform === "darwin") return "macos";
  if (process.platform === "win32") return "windows";
  return "linux";
}
