import { homedir } from "node:os";
import { join } from "node:path";

export const BASE_URLS = {
  prod: "https://api.cdek.ru/v2",
  test: "https://api.edu.cdek.ru/v2",
} as const;

export type Config = {
  clientId: string;
  clientSecret: string;
  baseUrl: string;
  readOnly: boolean;
  /** Optional: where cdek_print_form also writes PDFs. Unset means inline only. */
  downloadDir?: string;
};

function truthy(v: string | undefined): boolean {
  return v !== undefined && ["1", "true", "yes", "on"].includes(v.trim().toLowerCase());
}

function expandHome(p: string): string {
  return p === "~" || p.startsWith("~/") ? join(homedir(), p.slice(1)) : p;
}

/** Reads configuration from environment variables. Throws with a readable message if credentials are missing. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const clientId = env.CDEK_CLIENT_ID?.trim();
  const clientSecret = env.CDEK_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error("CDEK_CLIENT_ID and CDEK_CLIENT_SECRET must be set");
  }

  const cdekEnv = (env.CDEK_ENV ?? "prod").trim().toLowerCase();
  if (cdekEnv !== "prod" && cdekEnv !== "test") {
    throw new Error(`CDEK_ENV must be "prod" or "test", got "${cdekEnv}"`);
  }

  return {
    clientId,
    clientSecret,
    baseUrl: (env.CDEK_BASE_URL?.trim() || BASE_URLS[cdekEnv]).replace(/\/+$/, ""),
    readOnly: truthy(env.CDEK_READ_ONLY),
    downloadDir: env.CDEK_DOWNLOAD_DIR?.trim() ? expandHome(env.CDEK_DOWNLOAD_DIR.trim()) : undefined,
  };
}
