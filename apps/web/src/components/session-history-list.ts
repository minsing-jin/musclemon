/**
 * Session history list — verified workout sessions.
 *
 * Render strategy:
 *   The component returns a single `<section>` element that owns its own
 *   loading / error / empty / populated state. It accepts a `fetcher`
 *   callback (defaulting to the real API client) so the dashboard can
 *   compose it without knowing how data arrives, and so tests can stub
 *   the network. The element re-renders its body in place, never blowing
 *   away the outer section — this keeps the dashboard layout stable while
 *   the data resolves.
 *
 * Accessibility:
 *   The list is announced as "Workout history". The status row uses
 *   `role="status"` with `aria-live="polite"` so the loading → resolved
 *   transition is announced without interrupting the user.
 *
 * Privacy:
 *   The list shows verification *method* labels (Timer / Camera / Wearable)
 *   but never any media — camera frames stay on-device per the Seed
 *   privacy policy. The labels exist so the user can audit what kind of
 *   proof grew their pet's XP.
 */

import {
  fetchVerifiedWorkoutSessions,
  type FetchVerifiedWorkoutSessionsOptions,
} from "../api";
import {
  exerciseGlyph,
  exerciseLabel,
  formatCompletedAt,
  formatDuration,
  verificationLabel,
  type VerifiedWorkoutSession,
} from "../workout-session";

export interface SessionHistoryListOptions {
  /** Override the data source. Defaults to the real API client. */
  fetcher?: (
    opts?: FetchVerifiedWorkoutSessionsOptions,
  ) => Promise<VerifiedWorkoutSession[]>;
  /** Maximum number of rows to request. Defaults to 10 — the dashboard
   *  surface budget for this sub-AC. */
  limit?: number;
}

/**
 * Build the session history list and kick off its initial fetch. The
 * returned element is safe to drop into the dashboard immediately; it
 * will swap its inner body when the fetch resolves.
 */
export function renderSessionHistoryList(
  options: SessionHistoryListOptions = {},
): HTMLElement {
  const { fetcher = fetchVerifiedWorkoutSessions, limit = 10 } = options;

  const root = document.createElement("section");
  root.className = "session-history";
  root.setAttribute("aria-label", "Workout history");

  // ---- Header -------------------------------------------------------------
  const header = document.createElement("header");
  header.className = "session-history__header";

  const heading = document.createElement("h2");
  heading.className = "session-history__title";
  heading.textContent = "Workout history";

  const subtitle = document.createElement("p");
  subtitle.className = "session-history__subtitle";
  subtitle.textContent = "Verified workouts, newest first.";

  header.append(heading, subtitle);

  // ---- Body (swappable) ---------------------------------------------------
  // The body is a separate child so we can replace it atomically without
  // touching the header or the surrounding shell. `aria-live="polite"`
  // means screen readers announce the transition once it settles.
  const body = document.createElement("div");
  body.className = "session-history__body";
  body.setAttribute("role", "status");
  body.setAttribute("aria-live", "polite");
  body.setAttribute("aria-busy", "true");
  body.append(renderLoading());

  root.append(header, body);

  // Kick off the fetch. We deliberately don't `await` here — the caller
  // gets a usable element back synchronously, and the body upgrades when
  // the network resolves. Failures are caught and rendered as an error
  // banner; we never let an unhandled rejection bubble out.
  void load();

  async function load(): Promise<void> {
    body.setAttribute("aria-busy", "true");
    try {
      const sessions = await fetcher({ limit });
      body.setAttribute("aria-busy", "false");
      if (sessions.length === 0) {
        body.replaceChildren(renderEmpty());
        return;
      }
      body.replaceChildren(renderList(sessions));
    } catch (cause) {
      body.setAttribute("aria-busy", "false");
      body.replaceChildren(
        renderError((cause as Error)?.message ?? String(cause), () => {
          // Reset to loading and re-fire the fetch.
          body.replaceChildren(renderLoading());
          void load();
        }),
      );
    }
  }

  return root;
}

// ---------------------------------------------------------------------------
// State renderers — each returns a fresh element. Callers swap them in.
// ---------------------------------------------------------------------------

function renderLoading(): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "session-history__placeholder";
  wrap.textContent = "Loading workout history…";
  return wrap;
}

function renderEmpty(): HTMLElement {
  const wrap = document.createElement("p");
  wrap.className = "session-history__placeholder";
  wrap.textContent =
    "No verified workouts yet. Finish a prompted exercise and it will show up here.";
  return wrap;
}

function renderError(message: string, onRetry: () => void): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "session-history__error";
  wrap.setAttribute("role", "alert");

  const text = document.createElement("p");
  text.className = "session-history__error-text";
  text.textContent = `Couldn't load workout history: ${message}`;

  const retry = document.createElement("button");
  retry.type = "button";
  retry.className = "session-history__retry";
  retry.textContent = "Retry";
  retry.addEventListener("click", onRetry);

  wrap.append(text, retry);
  return wrap;
}

function renderList(sessions: VerifiedWorkoutSession[]): HTMLElement {
  const list = document.createElement("ul");
  list.className = "session-history__list";

  // Defensive sort: render newest first regardless of server order. We
  // use string compare because completedAt is fixed-width Z-suffixed UTC.
  const sorted = [...sessions].sort((a, b) =>
    a.completedAt < b.completedAt ? 1 : a.completedAt > b.completedAt ? -1 : 0,
  );

  for (const session of sorted) {
    list.append(renderRow(session));
  }
  return list;
}

function renderRow(session: VerifiedWorkoutSession): HTMLLIElement {
  const item = document.createElement("li");
  item.className = "session-history__item";
  item.dataset.sessionId = session.id;

  // ---- Glyph -------------------------------------------------------------
  const glyph = document.createElement("span");
  glyph.className = "session-history__glyph";
  glyph.setAttribute("aria-hidden", "true"); // decorative — type label below
  glyph.textContent = exerciseGlyph(session.exerciseType);

  // ---- Identity (label + count/duration) ---------------------------------
  const identity = document.createElement("div");
  identity.className = "session-history__identity";

  const label = document.createElement("p");
  label.className = "session-history__label";
  label.textContent = exerciseLabel(session.exerciseType);

  const meta = document.createElement("p");
  meta.className = "session-history__meta";
  // Plank reads more naturally as "1m 30s" alone; rep-based exercises lead
  // with the rep count.
  meta.textContent =
    session.exerciseType === "plank"
      ? formatDuration(session.durationMs)
      : `${session.reps} reps · ${formatDuration(session.durationMs)}`;

  identity.append(label, meta);

  // ---- Trailing column: XP + verification badge --------------------------
  const trailing = document.createElement("div");
  trailing.className = "session-history__trailing";

  const xp = document.createElement("p");
  xp.className = "session-history__xp";
  xp.textContent = `+${session.xpAwarded} XP`;

  const stamp = document.createElement("p");
  stamp.className = "session-history__stamp";
  stamp.textContent = formatCompletedAt(session.completedAt);

  const badge = document.createElement("span");
  badge.className = `session-history__badge session-history__badge--${session.verification}`;
  badge.textContent = verificationLabel(session.verification);
  // Make the verification method screen-reader-friendly without leaning on
  // the visual badge color alone.
  badge.setAttribute(
    "aria-label",
    `Verified by ${verificationLabel(session.verification).toLowerCase()}`,
  );

  trailing.append(xp, stamp, badge);

  item.append(glyph, identity, trailing);
  return item;
}
