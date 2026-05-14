/**
 * Minimal hash-based router for the PWA.
 *
 * Why hash, not History API:
 *   The PWA is served as a static SPA from the same origin as the API. Hash
 *   routing means deep links work without server-side rewrite rules — we
 *   can drop the bundle behind any static host (or Vite preview) and the
 *   `#/dashboard` route still resolves. When the API gateway lands and we
 *   have proper SPA fallback, swapping to History API is a one-file change.
 */

export type Route =
  | "dashboard"
  | "friends"
  | "friends-battle"
  | "not-found";

export interface RouteMatch {
  route: Route;
  /** The raw normalized path (e.g. "/dashboard") for diagnostics. */
  path: string;
}

/** Normalize a `location.hash` value to a leading-slash path. */
export function normalizeHash(hash: string): string {
  if (!hash || hash === "#" || hash === "#/") return "/";
  // Strip leading '#', then ensure a single leading '/'.
  let path = hash.startsWith("#") ? hash.slice(1) : hash;
  if (!path.startsWith("/")) path = "/" + path;
  // Trailing slash collapse so /dashboard and /dashboard/ both match.
  if (path.length > 1 && path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

export function matchRoute(hash: string): RouteMatch {
  const path = normalizeHash(hash);
  switch (path) {
    case "/":
    case "/dashboard":
      return { route: "dashboard", path };
    case "/friends":
      return { route: "friends", path };
    case "/friends/battle":
      // Deep-link route that lands on the Friends page with the battle
      // invitation modal pre-opened. Useful for the dashboard's
      // "Start a battle" entry point and for shared URLs.
      return { route: "friends-battle", path };
    default:
      return { route: "not-found", path };
  }
}

export type RouteHandler = (match: RouteMatch) => void;

/**
 * Mount the router. Calls `onRoute` immediately for the current hash, then
 * again on every `hashchange`. Returns a teardown function.
 */
export function mountRouter(onRoute: RouteHandler): () => void {
  const fire = () => onRoute(matchRoute(window.location.hash));
  // Default to /dashboard on first load if no hash is present, so the user
  // lands on the dashboard route (the AC's target page).
  if (!window.location.hash || window.location.hash === "#") {
    // replaceState avoids polluting the back stack on first paint.
    window.history.replaceState(null, "", "#/dashboard");
  }
  window.addEventListener("hashchange", fire);
  fire();
  return () => window.removeEventListener("hashchange", fire);
}
