import { stdout, stderr } from "node:process";

import { readConfig, type Env } from "./config.js";
import { readCurrentSessionState } from "./state.js";
import type { Logger } from "./post-end.js";

export interface CliStatuslineBattle {
  battle_id: string;
  opponent_user_id: string;
  winner_user_id: string;
  result: "win" | "loss";
  user_score: number;
  opponent_score: number;
  created_at: string;
}

export interface CliStatuslineSnapshot {
  pet_name: string;
  species: string;
  xp: number;
  level: number;
  evolution_stage: "hatchling" | "trainee" | "champion";
  latest_battle: CliStatuslineBattle | null;
  text: string;
}

export interface RunStatuslineDeps {
  env?: Env;
  fetch?: StatuslineFetchFn;
  log?: Logger;
  write?: (text: string) => void;
  timeoutMs?: number;
}

export type StatuslineFetchFn = (
  input: string,
  init: {
    method: "GET";
    headers: Record<string, string>;
    signal: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

const stderrLogger: Logger = {
  error: (message) => {
    stderr.write(`${message}\n`);
  },
  warn: (message) => {
    stderr.write(`${message}\n`);
  },
};

function isCliStatuslineSnapshot(value: unknown): value is CliStatuslineSnapshot {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  const battle = v["latest_battle"];
  return (
    typeof v["pet_name"] === "string" &&
    typeof v["species"] === "string" &&
    typeof v["xp"] === "number" &&
    Number.isFinite(v["xp"]) &&
    typeof v["level"] === "number" &&
    Number.isFinite(v["level"]) &&
    typeof v["evolution_stage"] === "string" &&
    ["hatchling", "trainee", "champion"].includes(v["evolution_stage"]) &&
    (battle === null || isCliStatuslineBattle(battle)) &&
    typeof v["text"] === "string"
  );
}

function isCliStatuslineBattle(value: unknown): value is CliStatuslineBattle {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  return (
    typeof v["battle_id"] === "string" &&
    typeof v["opponent_user_id"] === "string" &&
    typeof v["winner_user_id"] === "string" &&
    (v["result"] === "win" || v["result"] === "loss") &&
    typeof v["user_score"] === "number" &&
    typeof v["opponent_score"] === "number" &&
    typeof v["created_at"] === "string"
  );
}

export function renderStatusline(snapshot: CliStatuslineSnapshot): string {
  return `Musclemon ${snapshot.text}`;
}

export async function fetchStatuslineSnapshot(
  deps: Required<Pick<RunStatuslineDeps, "fetch" | "log">> & {
    apiBase: string;
    authToken: string;
    timeoutMs?: number;
  },
): Promise<CliStatuslineSnapshot | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), deps.timeoutMs ?? 1500);
  const url = `${deps.apiBase.replace(/\/+$/, "")}/v1/cli/statusline`;
  try {
    const response = await deps.fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${deps.authToken}`,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      deps.log.warn(`Musclemon: statusline GET returned ${response.status}.`);
      return null;
    }
    const payload = await response.json();
    if (!isCliStatuslineSnapshot(payload)) {
      deps.log.warn("Musclemon: statusline GET returned malformed JSON.");
      return null;
    }
    return payload;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    deps.log.warn(`Musclemon: statusline GET failed: ${message}.`);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function localFallback(stateDir: string): Promise<string> {
  const state = await readCurrentSessionState(stateDir);
  if (!state || state.status === "ended") return "Musclemon offline";
  return `Musclemon session ${state.source} · ${state.turnCount} turns`;
}

export async function runStatusline(
  deps: RunStatuslineDeps = {},
): Promise<number> {
  const config = readConfig(deps.env);
  const log = deps.log ?? stderrLogger;
  const write = deps.write ?? ((text: string) => stdout.write(`${text}\n`));
  const fetchImpl = (deps.fetch ?? globalThis.fetch) as StatuslineFetchFn;

  if (config.authToken) {
    const snapshot = await fetchStatuslineSnapshot({
      apiBase: config.apiBase,
      authToken: config.authToken,
      fetch: fetchImpl,
      log,
      timeoutMs: deps.timeoutMs,
    });
    if (snapshot) {
      write(renderStatusline(snapshot));
      return 0;
    }
  }

  write(await localFallback(config.stateDir));
  return 0;
}
