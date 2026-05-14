/**
 * NormalizedHookEvent schema — the canonical event contract shared between
 * Claude Code and Codex CLI hook adapters and the Musclemon backend.
 *
 * Why this lives in `packages/shared`:
 *   Both CLI hook adapters (packages/cli-hooks) emit this shape before
 *   posting to the backend. The backend validates the same shape on ingress.
 *   Keeping one source of truth here ensures the wire format stays coherent
 *   across all surfaces.
 *
 * Design principles (from the Seed ontology):
 *   * `source` + `sourceEventName` preserve the vendor's event vocabulary
 *     verbatim — the adapter must never rename or discard source event names.
 *   * `normalizedEventType` maps vendor events to Musclemon's domain
 *     vocabulary. Both must be present so the backend can route on the
 *     canonical type while retaining the original for debugging.
 *   * `metadata` holds only privacy-safe, derived fields (counts, hashes,
 *     model slugs). Raw prompt text, CWDs, tool inputs, and biometric data
 *     are explicitly prohibited.
 *   * `musclemonSessionId` is the server-assigned session identifier (uuid v4).
 *     `vendorSessionId` and `vendorTurnId` are vendor-side strings retained
 *     for correlation but never treated as authoritative by the backend.
 *
 * Validation:
 *   - `NormalizedHookEventSchema` is the Zod validator (Zod 3.x).
 *   - `validateNormalizedHookEvent` wraps Zod in the project's standard
 *     `ValidationResult<T>` shape so callers don't need to know about Zod.
 *   - `HOOK_EVENT_SCHEMA_VERSION` is bumped on every breaking field change;
 *     consumers may reject events with an unsupported version.
 *
 * Privacy:
 *   Prohibited from `metadata`:
 *     - Raw prompt / response text
 *     - Absolute file paths or CWDs
 *     - Tool inputs / outputs
 *     - Any data that can reconstruct a user's prompt or coding content
 *   Allowed in `metadata`:
 *     - One-way hashes (e.g. promptHash: "sha256:<hex>")
 *     - Counts (turnIndex, toolCallCount)
 *     - Model slugs (e.g. "claude-sonnet-4-5")
 *     - Durations in ms
 *     - Boolean flags
 */

import { z } from "zod";

// Re-export for callers that don't want to import session.ts separately.
export { type ValidationIssue, type ValidationResult } from "./session";
import type { ValidationResult } from "./session";

// ---------------------------------------------------------------------------
// Schema version
// ---------------------------------------------------------------------------

/**
 * Semver-style schema version for the NormalizedHookEvent wire format.
 * Bump the minor component for additive changes; bump the major component
 * for breaking field changes (rename, removal, type narrowing).
 */
export const HOOK_EVENT_SCHEMA_VERSION = "1.0" as const;
export type HookEventSchemaVersion = typeof HOOK_EVENT_SCHEMA_VERSION;

// ---------------------------------------------------------------------------
// Enums
// ---------------------------------------------------------------------------

/**
 * Sources that can emit hook events. Mirrors SESSION_SOURCES in session.ts
 * but is kept local so this module can be imported without session.ts
 * (e.g. from a tiny CLI entrypoint).
 */
export const HOOK_EVENT_SOURCES = ["claude_code", "codex_cli"] as const;
export type HookEventSource = (typeof HOOK_EVENT_SOURCES)[number];

/**
 * Canonical Musclemon event vocabulary. Every source-specific event name
 * must map to one of these types in the adapter layer.
 *
 * - `session_start`  — hook fired when a new CLI session opens
 * - `session_end`    — hook fired when a CLI session closes (Stop / Quit)
 * - `prompt_submit`  — hook fired when the user submits a prompt
 * - `turn_complete`  — hook fired when an assistant turn finishes
 * - `tool_use`       — hook fired before/after a tool call
 * - `idle_no_action` — synthesized by the session tracker after idle threshold
 * - `manual_command` — user explicitly invoked /musclemon or equivalent
 */
export const NORMALIZED_EVENT_TYPES = [
  "session_start",
  "session_end",
  "prompt_submit",
  "turn_complete",
  "tool_use",
  "idle_no_action",
  "manual_command",
] as const;
export type NormalizedEventType = (typeof NORMALIZED_EVENT_TYPES)[number];

// ---------------------------------------------------------------------------
// Metadata — privacy-safe, per-event fields
// ---------------------------------------------------------------------------

/**
 * Privacy-safe metadata that travels with a hook event.
 *
 * All fields are optional at the type level so adapters can emit only what
 * they have. The Zod schema validates individual field types when present.
 *
 * PROHIBITED values (must be stripped by the adapter before populating):
 *   - Raw prompt or response text (use `promptHash` instead)
 *   - Absolute file system paths or CWDs
 *   - Tool call inputs or outputs
 *   - Any content that can reconstruct user activity
 */
export interface HookEventMetadata {
  /** SHA-256 hash of the prompt text, prefixed "sha256:". Never raw text. */
  promptHash?: string | null;
  /** Turn counter within the session (monotonic, integer >= 0). */
  turnIndex?: number | null;
  /** Number of tool calls in the turn (integer >= 0). */
  toolCallCount?: number | null;
  /** Model slug from the CLI (e.g. "claude-sonnet-4-5"). 1-128 chars. */
  model?: string | null;
  /** Wall-clock duration of the turn in milliseconds (integer >= 0). */
  durationMs?: number | null;
  /**
   * Source-specific event subtype preserved verbatim for debugging.
   * Example: Codex legacy notify emits `"agent-turn-complete"` under
   * `source_event_name = "agent-turn-complete"` and this field holds any
   * additional sub-discriminator from the vendor payload.
   */
  vendorSubtype?: string | null;
  /**
   * Codex SessionStart discriminator: "startup" | "resume" | "clear".
   * Present only when normalizedEventType === "session_start" and
   * source === "codex_cli".
   */
  codexSessionSource?: string | null;
}

// ---------------------------------------------------------------------------
// Top-level event type
// ---------------------------------------------------------------------------

/**
 * The canonical normalized hook event emitted by both the Claude Code and
 * Codex CLI adapters. This is the authoritative wire shape for the
 * POST /v1/hook-events backend endpoint.
 */
export interface NormalizedHookEvent {
  /**
   * Schema version. Validated by the backend before processing.
   * Always equals `HOOK_EVENT_SCHEMA_VERSION` for events produced by this
   * version of the shared package.
   */
  schemaVersion: HookEventSchemaVersion;

  /** Which CLI produced this event. */
  source: HookEventSource;

  /**
   * The raw event name from the vendor hook system, preserved verbatim.
   * Examples: "Stop", "UserPromptSubmit", "agent-turn-complete".
   * Must not be renamed or omitted — the backend may log or route on it.
   */
  sourceEventName: string;

  /** Canonical Musclemon event type for domain routing and trigger evaluation. */
  normalizedEventType: NormalizedEventType;

  /**
   * Server-assigned Musclemon session ID (uuid v4, lower-cased).
   * The adapter retrieves this from local state after the session is
   * registered with the backend.
   */
  musclemonSessionId: string;

  /**
   * The vendor-side session identifier (Codex `session_id` / Claude Code
   * internal id). Retained for cross-system correlation; never used as a
   * primary key by the backend.
   */
  vendorSessionId?: string | null;

  /**
   * The vendor-side turn identifier (Codex `turn_id` / Claude Code turn id).
   * Retained for debugging; nullable when the source event predates turns.
   */
  vendorTurnId?: string | null;

  /**
   * ISO 8601 UTC timestamp of when the hook fired (ends in "Z").
   * Produced by the adapter from `Date.now()` or the vendor payload timestamp.
   */
  occurredAt: string;

  /** Privacy-safe per-event metadata. See `HookEventMetadata` for constraints. */
  metadata: HookEventMetadata;
}

// ---------------------------------------------------------------------------
// Zod schema (Zod 3.x)
// ---------------------------------------------------------------------------

const HookEventMetadataSchema = z.object({
  promptHash: z
    .string()
    .regex(/^sha256:[0-9a-f]{64}$/, "must be 'sha256:<64 hex chars>'")
    .nullable()
    .optional(),
  turnIndex: z.number().int().nonnegative().nullable().optional(),
  toolCallCount: z.number().int().nonnegative().nullable().optional(),
  model: z.string().min(1).max(128).nullable().optional(),
  durationMs: z.number().int().nonnegative().nullable().optional(),
  vendorSubtype: z.string().min(1).max(128).nullable().optional(),
  codexSessionSource: z.string().min(1).max(64).nullable().optional(),
});

/** ISO 8601 UTC regex: YYYY-MM-DDTHH:MM:SS[.fraction]Z */
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/;

/**
 * Zod schema for `NormalizedHookEvent`.
 *
 * Rules encoded here:
 *   1. `schemaVersion` must equal `HOOK_EVENT_SCHEMA_VERSION` exactly.
 *   2. `source` must be one of the two known CLI sources.
 *   3. `sourceEventName` must be a non-empty string (≤ 128 chars).
 *   4. `normalizedEventType` must be one of the known Musclemon event types.
 *   5. `musclemonSessionId` must be a uuid v4 (lower-cased).
 *   6. `occurredAt` must be ISO 8601 UTC ending in "Z".
 *   7. `metadata` is validated by `HookEventMetadataSchema` above.
 */
export const NormalizedHookEventSchema = z.object({
  schemaVersion: z.literal(HOOK_EVENT_SCHEMA_VERSION),
  source: z.enum(HOOK_EVENT_SOURCES),
  sourceEventName: z.string().min(1).max(128),
  normalizedEventType: z.enum(NORMALIZED_EVENT_TYPES),
  musclemonSessionId: z
    .string()
    .regex(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      "must be a uuid v4 string",
    ),
  vendorSessionId: z.string().min(1).max(256).nullable().optional(),
  vendorTurnId: z.string().min(1).max(256).nullable().optional(),
  occurredAt: z
    .string()
    .regex(ISO_UTC_RE, "must be an ISO 8601 UTC timestamp ending in Z")
    .refine((s) => Number.isFinite(Date.parse(s)), {
      message: "must be a valid calendar date",
    }),
  metadata: HookEventMetadataSchema,
});

// Infer the TypeScript type from the Zod schema so the two stay in sync.
// The interface above is kept for documentation/JSDoc richness; the Zod-
// inferred type is used for strict validation output.
export type NormalizedHookEventParsed = z.infer<typeof NormalizedHookEventSchema>;

// ---------------------------------------------------------------------------
// Validation helper (project-standard ValidationResult shape)
// ---------------------------------------------------------------------------

/**
 * Validate an unknown value as a `NormalizedHookEvent`.
 *
 * Returns the project-standard `ValidationResult<NormalizedHookEvent>` rather
 * than a raw Zod result so callers don't need to import Zod directly.
 * On failure, each Zod issue is mapped to a `{path, message}` pair where
 * `path` is the dot-separated JSON path (e.g. "metadata.turnIndex").
 */
export function validateNormalizedHookEvent(
  raw: unknown,
): ValidationResult<NormalizedHookEvent> {
  const result = NormalizedHookEventSchema.safeParse(raw);
  if (result.success) {
    // The Zod-parsed value satisfies the interface contract.
    return { ok: true, value: result.data as NormalizedHookEvent };
  }
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      path: issue.path.join("."),
      message: issue.message,
    })),
  };
}

// ---------------------------------------------------------------------------
// Construction helper
// ---------------------------------------------------------------------------

/**
 * Build a minimal valid `NormalizedHookEvent`, merging caller-supplied fields
 * over safe defaults. The `schemaVersion` is always set to the current
 * `HOOK_EVENT_SCHEMA_VERSION` so adapters don't have to remember to set it.
 *
 * Throws if the resulting object fails validation — this is intentional:
 * adapters should never silently emit an invalid event.
 */
export function buildHookEvent(
  fields: Omit<NormalizedHookEvent, "schemaVersion" | "metadata"> & {
    metadata?: HookEventMetadata;
  },
): NormalizedHookEvent {
  const candidate: NormalizedHookEvent = {
    schemaVersion: HOOK_EVENT_SCHEMA_VERSION,
    metadata: {},
    ...fields,
  };
  const result = validateNormalizedHookEvent(candidate);
  if (!result.ok) {
    const summary = result.issues
      .map((i) => `${i.path || "<root>"}: ${i.message}`)
      .join("; ");
    throw new Error(`buildHookEvent: invalid event — ${summary}`);
  }
  return result.value;
}
