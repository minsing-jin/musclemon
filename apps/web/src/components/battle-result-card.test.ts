/** @vitest-environment happy-dom */
import { describe, expect, it } from "vitest";

import { renderBattleResultCard } from "./battle-result-card";

describe("renderBattleResultCard", () => {
  it("renders the latest battle result and delivery surfaces", async () => {
    const root = renderBattleResultCard({
      fetcher: async () => ({
        battle_id: "battle-1",
        opponent_user_id: "bob",
        winner_user_id: "alice",
        user_score: 42,
        opponent_score: 37,
        notification_channels: ["desktop", "mobile", "web", "cli_statusline"],
        created_at: "2026-05-07T12:00:00Z",
      }),
    });
    await Promise.resolve();
    expect(root.textContent).toContain("vs bob: 42-37");
    expect(root.textContent).toContain("cli_statusline");
  });

  it("renders an empty state when no battle exists", async () => {
    const root = renderBattleResultCard({ fetcher: async () => null });
    await Promise.resolve();
    expect(root.textContent).toContain("No battles yet");
  });
});
