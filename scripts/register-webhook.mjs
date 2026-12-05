#!/usr/bin/env node
/**
 * Registra el webhook del bot en una instancia de Evolution API.
 *
 * Uso:
 *   EVOLUTION_API_URL=https://evo.midominio.com \
 *   EVOLUTION_API_KEY=xxxx \
 *   EVOLUTION_INSTANCE=eurocasas \
 *   WEBHOOK_URL=https://bot.midominio.com/webhook/evolution \
 *   WEBHOOK_TOKEN=secreto-compartido \
 *   node scripts/register-webhook.mjs
 *
 * Las variables también se pueden dejar en un archivo .env (no versionado).
 */

import { readFileSync } from "node:fs";

function loadDotEnv() {
  try {
    const content = readFileSync(new URL("../.env", import.meta.url), "utf8");
    for (const line of content.split("\n")) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const [, key, raw] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = raw.replace(/^["']|["']$/g, "");
    }
  } catch {
    /* sin .env */
  }
}

loadDotEnv();

const base = (process.env.EVOLUTION_API_URL ?? "").replace(/\/+$/, "");
const apiKey = process.env.EVOLUTION_API_KEY ?? "";
const instance = process.env.EVOLUTION_INSTANCE ?? "eurocasas";
const webhookUrl = process.env.WEBHOOK_URL ?? (process.env.PUBLIC_BASE_URL ? `${process.env.PUBLIC_BASE_URL.replace(/\/+$/, "")}/webhook/evolution` : "");
const token = process.env.WEBHOOK_TOKEN ?? "";

if (!base || !apiKey || !webhookUrl) {
  console.error("Faltan EVOLUTION_API_URL, EVOLUTION_API_KEY o WEBHOOK_URL/PUBLIC_BASE_URL.");
  process.exit(1);
}

const webhook = {
  enabled: true,
  url: webhookUrl,
  byEvents: false,
  base64: false,
  events: ["MESSAGES_UPSERT", "CONNECTION_UPDATE"],
};
if (token) webhook.headers = { "x-webhook-token": token };

const response = await fetch(`${base}/webhook/set/${encodeURIComponent(instance)}`, {
  method: "POST",
  headers: { "Content-Type": "application/json", apikey: apiKey },
  body: JSON.stringify({ webhook }),
});

const body = await response.text();
console.log(`POST /webhook/set/${instance} → ${response.status}`);
console.log(body.slice(0, 1500));
process.exit(response.ok ? 0 : 1);
