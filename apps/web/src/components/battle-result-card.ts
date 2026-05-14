import {
  fetchLatestBattle,
  type FetchLatestBattleOptions,
  type LatestBattle,
} from "../api";

export interface BattleResultCardOptions {
  fetcher?: (options?: FetchLatestBattleOptions) => Promise<LatestBattle | null>;
}

export function renderBattleResultCard(
  options: BattleResultCardOptions = {},
): HTMLElement {
  const fetcher = options.fetcher ?? fetchLatestBattle;
  const root = document.createElement("section");
  root.className = "battle-result-card";
  root.setAttribute("aria-label", "Latest battle result");

  const title = document.createElement("h2");
  title.className = "battle-result-card__title";
  title.textContent = "Latest battle";

  const body = document.createElement("div");
  body.className = "battle-result-card__body";
  body.setAttribute("role", "status");
  body.setAttribute("aria-live", "polite");
  body.textContent = "Loading latest battle…";
  root.append(title, body);

  void fetcher()
    .then((battle) => {
      if (!battle) {
        body.textContent = "No battles yet. Match with a friend to start one.";
        return;
      }
      body.replaceChildren(renderBattle(battle));
    })
    .catch((error) => {
      body.textContent = `Couldn't load latest battle: ${(error as Error)?.message ?? String(error)}`;
    });

  return root;
}

function renderBattle(battle: LatestBattle): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "battle-result-card__result";
  wrap.dataset.battleId = battle.battle_id;

  const score = document.createElement("p");
  score.className = "battle-result-card__score";
  score.textContent = `vs ${battle.opponent_user_id}: ${battle.user_score}-${battle.opponent_score}`;

  const delivery = document.createElement("p");
  delivery.className = "battle-result-card__delivery";
  delivery.textContent = `Delivered to ${battle.notification_channels.join(", ")}`;

  wrap.append(score, delivery);
  return wrap;
}
