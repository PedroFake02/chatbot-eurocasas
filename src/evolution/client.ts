import { config } from "../config.js";
import { errorMessage, log } from "../util.js";

type SendResult = { ok: boolean; error?: string; skipped?: boolean };

const configured = (): boolean => Boolean(config.evolution.url && config.evolution.apiKey);

async function request(path: string, body: unknown): Promise<Response> {
  return fetch(`${config.evolution.url}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: config.evolution.apiKey,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
}

export async function sendText(phone: string, text: string): Promise<SendResult> {
  if (!configured()) {
    log(`[evolution] sin configurar; texto no enviado a ${phone}: ${text.slice(0, 80)}`);
    return { ok: false, skipped: true, error: "EVOLUTION_API_URL/EVOLUTION_API_KEY no configurados" };
  }
  try {
    const response = await request(`/message/sendText/${encodeURIComponent(config.evolution.instance)}`, {
      number: phone,
      text,
      options: { delay: 800, presence: "composing", linkPreview: false },
    });
    if (!response.ok) {
      const body = await response.text();
      log(`[evolution] error ${response.status} enviando texto a ${phone}`, body.slice(0, 300));
      return { ok: false, error: `HTTP ${response.status}` };
    }
    return { ok: true };
  } catch (error) {
    log("[evolution] error de red enviando texto:", errorMessage(error));
    return { ok: false, error: errorMessage(error) };
  }
}

export async function sendImage(phone: string, url: string, caption?: string): Promise<SendResult> {
  if (!configured()) {
    log(`[evolution] sin configurar; imagen no enviada a ${phone}: ${url}`);
    return { ok: false, skipped: true, error: "Evolution no configurado" };
  }
  try {
    const response = await request(`/message/sendMedia/${encodeURIComponent(config.evolution.instance)}`, {
      number: phone,
      mediatype: "image",
      media: url,
      caption: caption ?? "",
      options: { delay: 600 },
    });
    if (!response.ok) {
      const body = await response.text();
      log(`[evolution] error ${response.status} enviando imagen a ${phone}`, body.slice(0, 300));
      return { ok: false, error: `HTTP ${response.status}` };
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

export async function setWebhook(options: WebhookConfig): Promise<{ ok: boolean; body: string }> {
  if (!configured()) return { ok: false, body: "EVOLUTION_API_URL / EVOLUTION_API_KEY no configurados" };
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
  const response = await request(`/webhook/set/${encodeURIComponent(config.evolution.instance)}`, { webhook });
  return { ok: response.ok, body: (await response.text()).slice(0, 800) };
}

export async function fetchWebhook(timeoutMs = 6_000): Promise<{ ok: boolean; body: string }> {
  if (!configured()) return { ok: false, body: "EVOLUTION_API_URL / EVOLUTION_API_KEY no configurados" };
  try {
    const response = await fetch(
      `${config.evolution.url}/webhook/find/${encodeURIComponent(config.evolution.instance)}`,
      { headers: { apikey: config.evolution.apiKey }, signal: AbortSignal.timeout(timeoutMs) },
    );
    return { ok: response.ok, body: (await response.text()).slice(0, 800) };
  } catch (error) {
    return { ok: false, body: errorMessage(error) };
  }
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

export function evolutionStatus(): { urlConfigured: boolean; keyConfigured: boolean; instance: string } {
  return {
    urlConfigured: Boolean(config.evolution.url),
    keyConfigured: Boolean(config.evolution.apiKey),
    instance: config.evolution.instance,
  };
}
