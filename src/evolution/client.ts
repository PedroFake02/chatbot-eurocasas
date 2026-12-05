import { config } from "../config.js";
import { errorMessage, log } from "../util.js";

type SendResult = { ok: boolean; error?: string; skipped?: boolean };

const configured = (): boolean => Boolean(config.evolution.url && config.evolution.apiKey);

async function request(path: string, body: unknown, timeoutMs = 20_000): Promise<Response> {
  return fetch(`${config.evolution.url}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: config.evolution.apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

/** Reintenta una vez los fallos transitorios (red o 5xx) de Evolution. */
async function requestWithRetry(path: string, body: unknown, timeoutMs = 20_000): Promise<Response> {
  try {
    const first = await request(path, body, timeoutMs);
    if (first.ok || first.status < 500) return first;
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    return await request(path, body, timeoutMs);
  } catch (error) {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    return await request(path, body, timeoutMs);
  }
}

/** WhatsApp rechaza textos muy largos; se parten en varios mensajes. */
function chunks(text: string, size = 3_000): string[] {
  if (text.length <= size) return [text];
  const parts: string[] = [];
  let rest = text;
  while (rest.length > size) {
    const cut = rest.lastIndexOf("\n", size);
    const index = cut > size * 0.5 ? cut : size;
    parts.push(rest.slice(0, index).trim());
    rest = rest.slice(index).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export async function sendText(phone: string, text: string): Promise<SendResult> {
  if (!configured()) {
    log(`[evolution] sin configurar; texto no enviado a ${phone}: ${text.slice(0, 80)}`);
    return { ok: false, skipped: true, error: "EVOLUTION_API_URL/EVOLUTION_API_KEY no configurados" };
  }
  for (const part of chunks(text)) {
    try {
      const response = await requestWithRetry(`/message/sendText/${encodeURIComponent(config.evolution.instance)}`, {
        number: phone,
        text: part,
        options: { delay: 800, presence: "composing", linkPreview: false },
      });
      if (!response.ok) {
        const body = await response.text();
        log(`[evolution] error ${response.status} enviando texto a ${phone}`, body.slice(0, 300));
        return { ok: false, error: `HTTP ${response.status}: ${body.slice(0, 200)}` };
      }
    } catch (error) {
      log("[evolution] error de red enviando texto:", errorMessage(error));
      return { ok: false, error: errorMessage(error) };
    }
  }
  return { ok: true };
}

export async function sendImage(phone: string, url: string, caption?: string): Promise<SendResult> {
  if (!configured()) {
    log(`[evolution] sin configurar; imagen no enviada a ${phone}: ${url}`);
    return { ok: false, skipped: true, error: "Evolution no configurado" };
  }
  try {
    const response = await requestWithRetry(`/message/sendMedia/${encodeURIComponent(config.evolution.instance)}`, {
      number: phone,
      mediatype: "image",
      media: url,
      caption: caption ?? "",
      options: { delay: 600 },
    });
    if (!response.ok) {
      const body = await response.text();
      log(`[evolution] error ${response.status} enviando imagen a ${phone}`, body.slice(0, 300));
      return { ok: false, error: `HTTP ${response.status}: ${body.slice(0, 200)}` };
    }
    return { ok: true };
  } catch (error) {
    log("[evolution] error de red enviando imagen:", errorMessage(error));
    return { ok: false, error: errorMessage(error) };
  }
}

export type WebhookConfig = {
  url: string;
  token?: string;
  events?: string[];
};

function webhookBody(options: WebhookConfig): Record<string, unknown> {
  const webhook: Record<string, unknown> = {
    enabled: true,
    url: options.url,
    byEvents: false,
    base64: false,
    events: options.events ?? ["MESSAGES_UPSERT", "CONNECTION_UPDATE"],
  };
  if (options.token) {
    webhook.headers = { "x-webhook-token": options.token };
  }
  return webhook;
}

/**
 * Registra el webhook. Evolution v2.3+ espera { webhook: {...} } y versiones
 * anteriores el objeto plano; se prueban ambas para no depender de la versión.
 */
export async function setWebhook(options: WebhookConfig): Promise<{ ok: boolean; body: string }> {
  if (!configured()) return { ok: false, body: "EVOLUTION_API_URL / EVOLUTION_API_KEY no configurados" };
  const webhook = webhookBody(options);
  let lastBody = "";
  for (const payload of [{ webhook }, webhook]) {
    try {
      const response = await request(`/webhook/set/${encodeURIComponent(config.evolution.instance)}`, payload, 15_000);
      const body = (await response.text()).slice(0, 800);
      if (response.ok) return { ok: true, body };
      lastBody = `HTTP ${response.status}: ${body}`;
    } catch (error) {
      lastBody = errorMessage(error);
    }
  }
  return { ok: false, body: lastBody };
}

export type WebhookState = {
  ok: boolean;
  url: string;
  enabled: boolean | null;
  events: string[];
  headers: Record<string, string>;
  raw: string;
};

function parseWebhook(payload: unknown): {
  url: string;
  enabled: boolean | null;
  events: string[];
  headers: Record<string, string>;
} {
  const unwrap = (value: unknown): Record<string, unknown> | null => {
    if (!value || typeof value !== "object") return null;
    if (Array.isArray(value)) return unwrap(value[0]);
    const record = value as Record<string, unknown>;
    if (record.webhook && typeof record.webhook === "object") return unwrap(record.webhook);
    return record;
  };
  const record = unwrap(payload);
  if (!record) return { url: "", enabled: null, events: [], headers: {} };
  const events = Array.isArray(record.events) ? record.events.map((item) => String(item)) : [];
  const headers =
    record.headers && typeof record.headers === "object"
      ? Object.fromEntries(Object.entries(record.headers as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
      : {};
  return {
    url: typeof record.url === "string" ? record.url : "",
    enabled: typeof record.enabled === "boolean" ? record.enabled : null,
    events,
    headers,
  };
}

export async function fetchWebhookState(timeoutMs = 6_000): Promise<WebhookState> {
  if (!configured()) {
    return { ok: false, url: "", enabled: null, events: [], headers: {}, raw: "Evolution no configurado" };
  }
  try {
    const response = await fetch(
      `${config.evolution.url}/webhook/find/${encodeURIComponent(config.evolution.instance)}`,
      { headers: { apikey: config.evolution.apiKey }, signal: AbortSignal.timeout(timeoutMs) },
    );
    const raw = (await response.text()).slice(0, 800);
    if (!response.ok) return { ok: false, url: "", enabled: null, events: [], headers: {}, raw: `HTTP ${response.status}: ${raw}` };
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    return { ok: true, raw, ...parseWebhook(parsed) };
  } catch (error) {
    return { ok: false, url: "", enabled: null, events: [], headers: {}, raw: errorMessage(error) };
  }
}

export async function fetchWebhook(timeoutMs = 6_000): Promise<{ ok: boolean; body: string }> {
  const state = await fetchWebhookState(timeoutMs);
  return { ok: state.ok, body: state.raw };
}

export type ConnectionState = { ok: boolean; state: string | null; detail: string };

/** Estado de la sesión de WhatsApp de la instancia: "open" = conectada, "close" = hay que escanear QR. */
export async function fetchConnectionState(timeoutMs = 6_000): Promise<ConnectionState> {
  if (!configured()) return { ok: false, state: null, detail: "Evolution no configurado" };
  try {
    const response = await fetch(
      `${config.evolution.url}/instance/connectionState/${encodeURIComponent(config.evolution.instance)}`,
      { headers: { apikey: config.evolution.apiKey }, signal: AbortSignal.timeout(timeoutMs) },
    );
    const body = await response.text();
    if (!response.ok) return { ok: false, state: null, detail: `HTTP ${response.status}` };
    let state: string | null = null;
    try {
      const parsed = JSON.parse(body) as { instance?: { state?: string }; state?: string };
      state = parsed.instance?.state ?? parsed.state ?? null;
    } catch {
      state = null;
    }
    return { ok: true, state, detail: body.slice(0, 200) };
  } catch (error) {
    return { ok: false, state: null, detail: errorMessage(error) };
  }
}

export type InstanceInfo = { name: string; state: string | null; number: string | null; profile: string | null };

/** Lista las instancias de Evolution para detectar un EVOLUTION_INSTANCE equivocado. */
export async function listInstances(
  timeoutMs = 8_000,
): Promise<{ ok: boolean; instances: InstanceInfo[]; error?: string }> {
  if (!configured()) return { ok: false, instances: [], error: "Evolution no configurado" };
  try {
    const response = await fetch(`${config.evolution.url}/instance/fetchInstances`, {
      headers: { apikey: config.evolution.apiKey },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = await response.text();
    if (!response.ok) return { ok: false, instances: [], error: `HTTP ${response.status}: ${body.slice(0, 200)}` };
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(body);
    } catch {
      return { ok: false, instances: [], error: "respuesta no JSON" };
    }
    const list = Array.isArray(parsed) ? parsed : [];
    const instances = list
      .map((item) => {
        const record = (item ?? {}) as Record<string, unknown>;
        const nested = (record.instance ?? {}) as Record<string, unknown>;
        const name = String(record.name ?? record.instanceName ?? nested.instanceName ?? nested.name ?? "");
        const state = record.connectionStatus ?? record.state ?? nested.state ?? null;
        const owner = record.ownerJid ?? record.owner ?? nested.ownerJid ?? null;
        return {
          name,
          state: state === null ? null : String(state),
          number: owner === null ? null : String(owner).split("@")[0]?.replace(/\D/g, "") ?? null,
          profile: record.profileName ? String(record.profileName) : nested.profileName ? String(nested.profileName) : null,
        };
      })
      .filter((item) => item.name);
    return { ok: true, instances };
  } catch (error) {
    return { ok: false, instances: [], error: errorMessage(error) };
  }
}

export function evolutionStatus(): { urlConfigured: boolean; keyConfigured: boolean; instance: string } {
  return {
    urlConfigured: Boolean(config.evolution.url),
    keyConfigured: Boolean(config.evolution.apiKey),
    instance: config.evolution.instance,
  };
}
