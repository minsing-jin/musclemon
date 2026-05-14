/**
 * Adapter Boundary Filter
 *
 * Pure function that accepts a raw hook payload (Record<string, unknown>) and
 * an allowlist specification, and returns:
 *   - `fields`: only the allowlisted, type-validated field values
 *   - `dropped`: every key that was stripped and the reason it was removed
 *   - `valid`: true if all required fields are present and passed validation
 *
 * Stripping rules (applied in this order):
 *  1. Any key in `PROHIBITED_RAW_FIELDS` is silently dropped with reason
 *     "prohibited", even if it somehow appears in the allowlist.
 *  2. Any key present in `raw` but absent from `allowlist` is dropped with
 *     reason "not_allowlisted".
 *  3. Any key present in `allowlist` that is missing from `raw` is dropped with
 *     reason "required_missing" (only when `spec.required` is true; optional
 *     absent fields are simply omitted from `fields` with no drop entry).
 *  4. Present allowlisted keys are type-validated against their `HookFieldSpec`:
 *       - `string_nonempty`: must be a non-empty string
 *       - `string_iso_utc`: must pass `isIsoUtcTimestamp` (wire.ts)
 *       - `string_enum`: must be a string in `spec.enumValues`
 *       - `string`: must be a string (any content, including empty)
 *     Validation failures produce reason "invalid_type" or "invalid_enum_value".
 *  5. String values that exceed `spec.maxLength` are dropped with reason
 *     "exceeds_max_length".
 *
 * Privacy note: `privacySensitive` fields pass through `fields` as their raw
 * string value so that the adapter can immediately call `hashPromptText`
 * (wire.ts). The filter itself never hashes or logs sensitive values.
 *
 * Related files:
 *  - `packages/cli-hooks/src/hook-event-allowlist.ts` — allowlist constants
 *  - `packages/cli-hooks/src/wire.ts` — `isIsoUtcTimestamp`, `hashPromptText`
 *  - `packages/cli-hooks/test/adapter-boundary-filter.test.ts` — unit tests
 */

import type { HookFieldSpec } from "./hook-event-allowlist.js";
import { isProhibitedField } from "./hook-event-allowlist.js";
import { isIsoUtcTimestamp } from "./wire.js";

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

/**
 * Reason a field was stripped from the raw payload.
 *
 * - `prohibited`          field key is in `PROHIBITED_RAW_FIELDS`
 * - `not_allowlisted`     field key is not in the supplied allowlist
 * - `required_missing`    allowlisted field is required but absent from raw
 * - `invalid_type`        value does not match the spec's `type` constraint
 * - `invalid_enum_value`  value is a string but not in `spec.enumValues`
 * - `exceeds_max_length`  string value length > `spec.maxLength`
 */
export type DropReason =
  | "prohibited"
  | "not_allowlisted"
  | "required_missing"
  | "invalid_type"
  | "invalid_enum_value"
  | "exceeds_max_length";

/** A single field that was stripped from the payload, with an explanation. */
export interface DroppedField {
  readonly key: string;
  readonly reason: DropReason;
}

/**
 * The result returned by `filterHookPayload`.
 *
 * `fields` contains only the allowlisted, type-validated values.
 * `dropped` records every key that was removed and the reason.
 * `valid` is `true` iff no required field was missing or invalid.
 */
export interface BoundaryFilterResult {
  /** Allowed, validated key/value pairs extracted from the raw payload. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Every key that was stripped, with the reason. */
  readonly dropped: readonly DroppedField[];
  /** `true` when all `required` allowlist fields are present and valid. */
  readonly valid: boolean;
}

// ---------------------------------------------------------------------------
// Internal validation helper
// ---------------------------------------------------------------------------

type ValidationOk = { ok: true; value: unknown };
type ValidationFail = { ok: false; reason: DropReason };

/**
 * Validate a single field value against its `HookFieldSpec`.
 * Returns the validated value on success, or a reason string on failure.
 */
function validateFieldValue(
  value: unknown,
  spec: HookFieldSpec,
): ValidationOk | ValidationFail {
  // Type check
  switch (spec.type) {
    case "string_nonempty":
      if (typeof value !== "string" || value.length === 0) {
        return { ok: false, reason: "invalid_type" };
      }
      break;

    case "string_iso_utc":
      if (!isIsoUtcTimestamp(value)) {
        return { ok: false, reason: "invalid_type" };
      }
      break;

    case "string_enum":
      if (typeof value !== "string") {
        return { ok: false, reason: "invalid_type" };
      }
      if (
        spec.enumValues !== undefined &&
        !(spec.enumValues as readonly string[]).includes(value)
      ) {
        return { ok: false, reason: "invalid_enum_value" };
      }
      break;

    case "string":
      if (typeof value !== "string") {
        return { ok: false, reason: "invalid_type" };
      }
      break;

    default: {
      // Exhaustiveness guard — should never happen at runtime.
      const _exhaustive: never = spec.type;
      return { ok: false, reason: "invalid_type" };
    }
  }

  // maxLength check (only string values reach here)
  if (
    spec.maxLength !== undefined &&
    typeof value === "string" &&
    value.length > spec.maxLength
  ) {
    return { ok: false, reason: "exceeds_max_length" };
  }

  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Filter a raw CLI hook payload through an allowlist specification.
 *
 * This is a **pure function**: it reads from `raw` and `allowlist` but never
 * mutates them, has no side-effects, and always returns the same result for
 * the same inputs.
 *
 * @param raw       The unvalidated payload as received from stdin / argv JSON.
 *                  Must be a plain object (non-null, non-array).
 * @param allowlist One of the `*_PERMITTED_FIELDS` constants from
 *                  `hook-event-allowlist.ts` (e.g.
 *                  `CLAUDE_CODE_STOP_PERMITTED_FIELDS`).
 * @returns         A `BoundaryFilterResult` with the safe fields, a drop log,
 *                  and a `valid` flag.
 *
 * @example
 * ```ts
 * import { filterHookPayload } from './adapter-boundary-filter.js';
 * import { CLAUDE_CODE_STOP_PERMITTED_FIELDS } from './hook-event-allowlist.js';
 *
 * const result = filterHookPayload(rawPayload, CLAUDE_CODE_STOP_PERMITTED_FIELDS);
 * if (!result.valid) {
 *   log.error('Payload missing required fields');
 *   return 1;
 * }
 * const sessionId = result.fields['session_id'] as string;
 * ```
 */
export function filterHookPayload(
  raw: Record<string, unknown>,
  allowlist: Record<string, HookFieldSpec>,
): BoundaryFilterResult {
  const fields: Record<string, unknown> = {};
  const dropped: DroppedField[] = [];
  let hasRequiredViolation = false;

  // Pass 1: classify every key present in the raw payload.
  //   - Prohibited keys  → dropped("prohibited")
  //   - Unknown keys     → dropped("not_allowlisted")
  //   - Allowlisted keys → validated in Pass 2
  for (const key of Object.keys(raw)) {
    if (isProhibitedField(key)) {
      dropped.push({ key, reason: "prohibited" });
    } else if (!Object.prototype.hasOwnProperty.call(allowlist, key)) {
      dropped.push({ key, reason: "not_allowlisted" });
    }
    // Allowlisted keys are handled in Pass 2; skip here to avoid duplication.
  }

  // Pass 2: iterate the allowlist to extract, validate, and check required.
  for (const [key, spec] of Object.entries(allowlist)) {
    // Defence-in-depth: never include a prohibited key even if the caller
    // accidentally listed it in the allowlist.
    if (isProhibitedField(key)) {
      dropped.push({ key, reason: "prohibited" });
      if (spec.required) hasRequiredViolation = true;
      continue;
    }

    if (!Object.prototype.hasOwnProperty.call(raw, key)) {
      // Field is absent from the raw payload.
      if (spec.required) {
        dropped.push({ key, reason: "required_missing" });
        hasRequiredViolation = true;
      }
      // Optional absent fields are silently omitted — no drop entry.
      continue;
    }

    const result = validateFieldValue(raw[key], spec);
    if (result.ok) {
      fields[key] = result.value;
    } else {
      dropped.push({ key, reason: result.reason });
      if (spec.required) hasRequiredViolation = true;
    }
  }

  return {
    fields,
    dropped,
    valid: !hasRequiredViolation,
  };
}
