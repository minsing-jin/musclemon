/**
 * Friend & user-discovery wire forms used by the Friends page.
 *
 * Why this lives in `apps/web/src` (not `packages/shared`):
 *   The canonical cross-language friend / matching schema will land
 *   alongside the FastAPI backend in a later AC. The Friends UI sub-AC
 *   only needs view-side shapes to render the list and the search
 *   results. Once the shared schema exists, this file becomes a thin
 *   re-export — keeping the components untouched. Mirrors the pattern
 *   set by `pet.ts` and `workout-session.ts`.
 *
 * Seed mapping (from `MusclemonDomain` ontology):
 *   * `friend_relationship` → Friend.relationship
 *   * `user`                → Friend.user / UserSearchResult
 *   * `pet` (battle stub)   → Friend.companion (compact summary used to
 *     decide whether to issue a battle invite — full pet details live on
 *     the dashboard pet card and in the eventual /v1/pets endpoint).
 *
 * Privacy:
 *   These types carry only the fields needed to render a row and start a
 *   battle. No email, no auth provider id, no workout history.
 */

/**
 * Lifecycle states for a friend relationship per the Seed
 * `friend_relationship` ontology entry: invitation → acceptance → active.
 *
 * `pending_outgoing` and `pending_incoming` are both rendered in the same
 * list (separated visually) so the user can see invites they've sent and
 * invites awaiting their response without route hopping.
 */
export const FRIEND_RELATIONSHIP_STATUSES = [
  "active",
  "pending_outgoing",
  "pending_incoming",
] as const;
export type FriendRelationshipStatus =
  (typeof FRIEND_RELATIONSHIP_STATUSES)[number];

/**
 * Online presence for a friend. Drives the dot color in the row header.
 *
 * `idle` is distinct from `offline` because Musclemon care about coding
 * sessions specifically — an idle friend may still receive a battle
 * notification on their desktop companion.
 */
export const PRESENCE_STATES = ["online", "idle", "offline"] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

/**
 * Compact pet summary used by the friend row to label the "Battle"
 * button (e.g. "Battle vs Sprout (Lv 4)"). Full pet detail lives on the
 * dashboard.
 */
export interface FriendCompanion {
  /** Pet id (for the eventual battle initiation request). */
  id: string;
  /** Display name as set by the friend. */
  name: string;
  /** Level at which the friend's pet currently sits. */
  level: number;
  /** Tier-1 species slug; lets the row pick a glyph until sprites land. */
  species: string;
}

/**
 * One row in the friend list. The minimum viable shape for the UI: who
 * they are, what their relationship is, are they reachable, and which
 * pet is in the ring.
 */
export interface Friend {
  /** Stable backend friendship id (NOT the user id). Used as the React-
   *  style key and as the path id when accepting / declining invites. */
  id: string;
  /** Display handle the user picked at sign-up. ASCII, max 32 chars by
   *  contract. */
  handle: string;
  /** Optional pretty name. Falls back to handle in the row header. */
  displayName?: string;
  /** Lifecycle. Drives section placement and which actions are wired. */
  relationship: FriendRelationshipStatus;
  /** Online presence; absent for pending rows where presence is gated
   *  behind acceptance. */
  presence?: PresenceState;
  /** Active companion. Optional because pending invites may not yet have
   *  picked a default pet. The "Battle" button is only enabled when this
   *  is present and the relationship is `active`. */
  companion?: FriendCompanion;
}

/**
 * One row in the user-search results panel. Shaped like a `Friend` row
 * but with no `relationship` of its own — instead, the backend tells us
 * whether *we* already have a relationship with this user, so the UI can
 * show "Add friend" vs "Pending" vs "Already friends".
 */
export interface UserSearchResult {
  /** Stable user id used as the path id for `POST /v1/friends`. */
  userId: string;
  handle: string;
  displayName?: string;
  /**
   * Existing relationship with the searcher, if any:
   *   - undefined: no relationship (show "Add friend")
   *   - "pending_outgoing": invite already sent (show "Pending")
   *   - "pending_incoming": this user invited us (show "Accept")
   *   - "active": already friends (show "Friends" disabled)
   */
  existingRelationship?: FriendRelationshipStatus;
  /** Optional companion preview, mirrors `Friend.companion`. */
  companion?: FriendCompanion;
}

// ---------------------------------------------------------------------------
// Validators — defensive shape checks for wire payloads. Permissive on
// extra fields, strict on required fields. Malformed rows are dropped, not
// thrown, so a single bad record never blanks the list.
// ---------------------------------------------------------------------------

function isFiniteNonNegativeInteger(n: unknown): n is number {
  return (
    typeof n === "number" &&
    Number.isFinite(n) &&
    Number.isInteger(n) &&
    n >= 0
  );
}

function isCompanion(raw: unknown): raw is FriendCompanion {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id.length === 0) return false;
  if (typeof r.name !== "string" || r.name.length === 0) return false;
  if (!isFiniteNonNegativeInteger(r.level)) return false;
  if (typeof r.species !== "string" || r.species.length === 0) return false;
  return true;
}

export function isFriend(raw: unknown): raw is Friend {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.id !== "string" || r.id.length === 0) return false;
  if (typeof r.handle !== "string" || r.handle.length === 0) return false;
  if (
    typeof r.relationship !== "string" ||
    !(FRIEND_RELATIONSHIP_STATUSES as readonly string[]).includes(
      r.relationship,
    )
  ) {
    return false;
  }
  if (r.displayName !== undefined && typeof r.displayName !== "string") {
    return false;
  }
  if (
    r.presence !== undefined &&
    (typeof r.presence !== "string" ||
      !(PRESENCE_STATES as readonly string[]).includes(r.presence))
  ) {
    return false;
  }
  if (r.companion !== undefined && !isCompanion(r.companion)) return false;
  return true;
}

export function isUserSearchResult(raw: unknown): raw is UserSearchResult {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return false;
  }
  const r = raw as Record<string, unknown>;
  if (typeof r.userId !== "string" || r.userId.length === 0) return false;
  if (typeof r.handle !== "string" || r.handle.length === 0) return false;
  if (r.displayName !== undefined && typeof r.displayName !== "string") {
    return false;
  }
  if (
    r.existingRelationship !== undefined &&
    (typeof r.existingRelationship !== "string" ||
      !(FRIEND_RELATIONSHIP_STATUSES as readonly string[]).includes(
        r.existingRelationship,
      ))
  ) {
    return false;
  }
  if (r.companion !== undefined && !isCompanion(r.companion)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Display helpers
// ---------------------------------------------------------------------------

/** Human label for a relationship state, used in pending-row badges. */
export function relationshipLabel(status: FriendRelationshipStatus): string {
  switch (status) {
    case "active":
      return "Friends";
    case "pending_outgoing":
      return "Invite sent";
    case "pending_incoming":
      return "Invite received";
  }
}

/** Human label for a presence state, used in the dot's aria-label. */
export function presenceLabel(state: PresenceState): string {
  switch (state) {
    case "online":
      return "Online";
    case "idle":
      return "Idle";
    case "offline":
      return "Offline";
  }
}

/** Best label to render for a friend — `displayName` if present, else
 *  the `@handle`. Centralized so both the list and the search result
 *  use identical formatting. */
export function friendLabel(friend: Pick<Friend, "handle" | "displayName">): string {
  return friend.displayName && friend.displayName.trim().length > 0
    ? friend.displayName
    : `@${friend.handle}`;
}

/** Same as `friendLabel` for search results. */
export function userResultLabel(
  result: Pick<UserSearchResult, "handle" | "displayName">,
): string {
  return result.displayName && result.displayName.trim().length > 0
    ? result.displayName
    : `@${result.handle}`;
}

/** Pixel-flavor glyph for a species; matches `pet.ts:speciesGlyph` but
 *  is permissive on unknown species (the friend may run a newer client
 *  with species this build doesn't know about). */
export function companionGlyph(species: string): string {
  switch (species) {
    case "sproutling":
      return "🌱";
    case "emberling":
      return "🔥";
    case "tideling":
      return "🌊";
    case "stoneling":
      return "🪨";
    default:
      return "🐾";
  }
}

/** Normalize a free-text search query: trim, collapse internal whitespace,
 *  drop a leading `@`. Empty after normalization → empty string (caller
 *  should treat as "don't fetch"). */
export function normalizeSearchQuery(input: string): string {
  const trimmed = input.trim().replace(/\s+/g, " ");
  return trimmed.startsWith("@") ? trimmed.slice(1) : trimmed;
}
