import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

/**
 * Загружает локальный .env файл, если он есть (без перезаписи уже заданных переменных окружения).
 */
export function loadDotEnv(cwd = process.cwd()) {
  for (const name of [".env.local", ".env"]) {
    const filePath = resolve(cwd, name);
    if (!existsSync(filePath)) continue;
    const raw = readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) {
        process.env[key] = val;
      }
    }
  }
}

function parseList(raw = "") {
  return String(raw)
    .split(/[\s,;]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function deriveSecret(seed, salt) {
  return createHash("sha256")
    .update(`${seed || "local-dev"}:${salt}`)
    .digest("hex")
    .slice(0, 48);
}

export function loadConfig(env = process.env) {
  const botToken = (env.BOT_TOKEN || env.TELEGRAM_BOT_TOKEN || "").trim();
  const publicUrl = (
    env.PUBLIC_URL ||
    env.RENDER_EXTERNAL_URL ||
    ""
  )
    .trim()
    .replace(/\/+$/, "");

  const allowedUsernames = parseList(env.ALLOWED_USERNAMES || "").map((u) =>
    u.replace(/^@/, "").toLowerCase(),
  );
  const allowedUserIds = parseList(env.ALLOWED_USER_IDS || "")
    .map((id) => Number(id))
    .filter((n) => Number.isSafeInteger(n) && n > 0);

  return {
    botToken,
    publicUrl,
    useWebhook: Boolean(publicUrl && publicUrl.startsWith("https://")),
    port: Number(env.PORT || 8080),
    host: env.HOST || "0.0.0.0",
    dbPath: resolve(env.DB_PATH || "./data/orders.db"),
    supabaseUrl: (env.SUPABASE_URL || "").trim().replace(/\/+$/, ""),
    supabaseServiceKey: (env.SUPABASE_SERVICE_KEY || "").trim(),
    webhookSecret:
      (env.WEBHOOK_SECRET || "").trim() || deriveSecret(botToken, "webhook-v1"),
    tableSecret:
      (env.TABLE_SECRET || "").trim() || deriveSecret(botToken, "table-v1"),
    allowedUsernames,
    allowedUserIds,
    autoBindOwner: String(env.AUTO_BIND_OWNER || "").toLowerCase() === "true",
    timezone: (env.TIMEZONE || "Europe/Kyiv").trim(),
  };
}
