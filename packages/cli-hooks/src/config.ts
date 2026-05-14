import { homedir } from "node:os";
import { resolve } from "node:path";

export interface Env {
  [key: string]: string | undefined;
}

export interface HookConfig {
  apiBase: string;
  authToken?: string;
  stateDir: string;
  strict: boolean;
}

function cleanEnvValue(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === "" ? undefined : trimmed;
}

function resolveHomePath(path: string, home: string): string {
  if (path === "~") return home;
  if (path.startsWith("~/")) return resolve(home, path.slice(2));
  return resolve(path);
}

export function resolveStateDir(env: Env = process.env, home = homedir()): string {
  const override = cleanEnvValue(env.MUSCLEMON_STATE_DIR);
  return resolveHomePath(override ?? "~/.musclemon", home);
}

export function readConfig(env: Env = process.env, home = homedir()): HookConfig {
  return {
    apiBase: cleanEnvValue(env.MUSCLEMON_API_BASE) ?? "http://127.0.0.1:8000",
    authToken: cleanEnvValue(env.MUSCLEMON_AUTH_TOKEN),
    stateDir: resolveStateDir(env, home),
    strict: env.MUSCLEMON_HOOK_STRICT === "1",
  };
}
