/**
 * Vitest config for the mobile app.
 *
 * The Expo/Metro runtime is *not* loaded here — these tests cover the
 * pure submission state machine and the HTTP-seam API client. Both
 * modules (`src/api/client.ts`, `src/api/workout-submission.ts`) are
 * deliberately RN-free so vitest can run them under Node with no
 * native bridge.
 *
 * The `include` glob is narrow on purpose: we don't want to discover
 * `*.test.tsx` screen tests until React Testing Library or Detox
 * lands. The submission flow's UI surface (CameraScreen) is exercised
 * via the controller-level tests instead.
 */
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
  },
});
