import { config, startWarnings, useLlm } from "../config.js";
import { dbKind, query } from "../db.js";
import { log } from "../util.js";
import {
  evolutionStatus,
  fetchConnectionState,
  fetchWebhookState,
  listInstances,
  type ConnectionState,
  type WebhookState,
  type InstanceInfo,
} from "./client.js";

export type EventState = "recibido" | "procesado" | "ignorado" | "rechazado" | "error" | "error_envio";

export type EventRow = {
  id: number;
  evento: string | null;
  jid: string | null;
  telefono: string | null;
  tipo: string | null;
  estado: EventState | string;
  motivo: string | null;
  respuesta: string | null;
  error: string | null;
  creado_en: string;
};

/** Guarda un evento del webhook para poder verlo en el panel. Nunca rompe el flujo. */
export async function recordEvent(input: {
  evento?: string | null;
  jid?: string | null;
  telefono?: string | null;
  tipo?: string | null;
  estado: EventState;
  motivo?: string | null;
  respuesta?: string | null;
  error?: string | null;
}): Promise<void> {
  try {
    await query(
      `INSERT INTO webhook_events (evento, jid, telefono, tipo, estado, motivo, respuesta, error)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [
        input.evento ?? null,
        input.jid ?? null,
        input.telefono ?? null,
        input.tipo ?? null,
        input.estado,
        input.motivo ?? null,
        input.respuesta ? input.respuesta.slice(0, 1500) : null,
        input.error ? input.error.slice(0, 1500) : null,
      ],
    );
    // Poda barata: conserva una semana de eventos.
    await query(`DELETE FROM webhook_events WHERE creado_en < now() - interval '7 days'`);
  } catch (error) {
    log("[diagnostico] no se pudo registrar el evento:", error instanceof Error ? error.message : error);
  }
}

export async function recentEvents(limit = 15): Promise<EventRow[]> {
  return query<EventRow>(
    `SELECT id, evento, jid, telefono, tipo, estado, motivo, respuesta, error, creado_en::text AS creado_en
       FROM webhook_events ORDER BY id DESC LIMIT $1`,
    [limit],
  );
}

export type Diagnostics = {
  ok: boolean;
  generatedAt: string;
  baseUrl: string;
  expectedWebhookUrl: string | null;
  db: string;
  agent: { mode: string; llmActive: boolean; model: string; apiKeyConfigured: boolean };
  evolution: {
    urlConfigured: boolean;
    keyConfigured: boolean;
    instance: string;
    connection: ConnectionState;
    webhook: WebhookState;
    instances: InstanceInfo[];
    instancesError?: string;
    tokenConfigured: boolean;
    webhookMatches: boolean;
  };
  lastEvents: EventRow[];
  warnings: string[];
};

/** Foto completa del estado real: la usa el panel y el script scripts/probar.mjs. */
export async function diagnostics(baseUrl: string): Promise<Diagnostics> {
  const evo = evolutionStatus();
  const [connection, webhook, instances, lastEvents] = await Promise.all([
    fetchConnectionState(8_000),
    fetchWebhookState(8_000),
    listInstances(8_000),
    recentEvents(15),
  ]);

  const publicBase = (config.publicBaseUrl || baseUrl).replace(/\/+$/, "");
  const expectedWebhookUrl = publicBase ? `${publicBase}/webhook/evolution` : null;
  const webhookMatches =
    Boolean(expectedWebhookUrl) && webhook.url.replace(/\/+$/, "") === expectedWebhookUrl;

  const problems: string[] = [...startWarnings()];
  if (!evo.urlConfigured || !evo.keyConfigured) {
    problems.push("Evolution sin configurar: el bot no puede enviar ni recibir nada por WhatsApp.");
  }
  if (connection.ok && connection.state !== "open") {
    problems.push(
      `La instancia "${evo.instance}" no está conectada (estado: ${connection.state ?? "desconocido"}). Escanea el QR en el manager de Evolution.`,
    );
  }
  if (instances.instances.length > 0 && !instances.instances.some((item) => item.name === evo.instance)) {
    problems.push(
      `No existe una instancia llamada "${evo.instance}". Instancias disponibles: ${instances.instances
        .map((item) => item.name)
        .join(", ")}. Corrige EVOLUTION_INSTANCE.`,
    );
  }
  if (!webhook.ok) {
    problems.push(`No se pudo leer el webhook de Evolution: ${webhook.raw.slice(0, 160)}`);
  } else if (!webhook.url) {
    problems.push("La instancia no tiene webhook registrado: los mensajes entrantes nunca llegan al bot.");
  } else if (!webhookMatches) {
    problems.push(`El webhook apunta a ${webhook.url} y debería apuntar a ${expectedWebhookUrl}.`);
  }
  if (webhook.url && webhook.enabled === false) {
    problems.push("El webhook está registrado pero desactivado.");
  }

  return {
    ok: problems.filter((item) => /sin configurar|no está conectada|no existe|no tiene webhook|desactivado|debería apuntar/.test(item)).length === 0,
    generatedAt: new Date().toISOString(),
    baseUrl,
    expectedWebhookUrl,
    db: dbKind(),
    agent: {
      mode: config.agent.mode,
      llmActive: useLlm(),
      model: config.agent.model,
      apiKeyConfigured: config.agent.apiKey.length > 0,
    },
    evolution: {
      urlConfigured: evo.urlConfigured,
      keyConfigured: evo.keyConfigured,
      instance: evo.instance,
      connection,
      webhook,
      instances: instances.instances,
      instancesError: instances.error,
      tokenConfigured: config.webhookToken.length > 0,
      webhookMatches,
    },
    lastEvents,
    warnings: problems,
  };
}
