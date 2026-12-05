import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { one, query } from "../db.js";
import { ensureConversation, insertInboundOnce, recordMessage, runAgent } from "../agent/run.js";
import { runTool } from "../tools/index.js";
import { parseEvolutionPayload, shouldProcess, type Inbound } from "../evolution/inbound.js";
import { sendImage, sendText } from "../evolution/client.js";
import { log } from "../util.js";
import type { ConversationContext } from "../types.js";

const chains = new Map<string, Promise<void>>();

function schedule(key: string, task: () => Promise<void>): void {
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(task).catch((error: unknown) => {
    log(`[webhook] error procesando ${key}:`, error instanceof Error ? error.message : error);
  });
  const tracked = run.finally(() => {
    if (chains.get(key) === tracked) chains.delete(key);
  });
  chains.set(key, tracked);
}

function tokenOk(headers: Record<string, unknown>, queryToken: unknown): boolean {
  if (!config.webhookToken) return true;
  const header = headers["x-webhook-token"] ?? headers["X-Webhook-Token"];
  return header === config.webhookToken || queryToken === config.webhookToken;
}

/** Procesa un mensaje entrante. Devuelve lo que se respondió (útil para simulación). */
export async function handleInbound(
  inbound: Inbound,
  options: { dryRun?: boolean } = {},
): Promise<{ replies: string[]; media: number; skipped?: string }> {
  const check = shouldProcess(inbound);
  if (!check.ok) return { replies: [], media: 0, skipped: check.reason };

  const { customer, conversation } = await ensureConversation(inbound.jid, inbound.phone, inbound.name);
  const fresh = await insertInboundOnce(
    conversation.id,
    inbound.waMessageId,
    inbound.text || `[${inbound.tipo}]`,
    inbound.tipo,
    inbound.mediaRef,
    inbound,
  );
  if (!fresh) return { replies: [], media: 0, skipped: "duplicado" };

  const turn = await one<{ turno: number }>(
    `UPDATE conversations SET turno = turno + 1, ultimo_mensaje_en = now() WHERE id = $1 RETURNING turno`,
    [conversation.id],
  );

  if (conversation.estado === "humano") {
    return { replies: [], media: 0, skipped: "conversación en atención humana" };
  }

  const reply = async (text: string): Promise<void> => {
    await recordMessage(conversation.id, "out", "assistant", text);
    if (!options.dryRun) await sendText(customer.telefono, text);
  };

  const ctx = {
    conversationId: conversation.id,
    customerId: customer.id,
    customerPhone: customer.telefono,
    customerName: customer.nombre,
    turno: turn?.turno ?? 1,
    lastUserText: inbound.text,
    context: (conversation.contexto ?? {}) as ConversationContext,
    saveContext: async (next: ConversationContext) => {
      await query(`UPDATE conversations SET contexto = $1 WHERE id = $2`, [JSON.stringify(next), conversation.id]);
    },
  };

  if (inbound.tipo === "image" || inbound.tipo === "document") {
    const code = ctx.context.lastReservationCode;
    if (!code) {
      const text =
        "Recibí tu archivo. Para asociarlo a tu pre-reserva indícame el código (formato EC-XXXXXX), por favor.";
      await reply(text);
      return { replies: [text], media: 0 };
    }
    const result = await runTool(ctx, "registrar_comprobante", { codigo: code, referencia: `wa:${inbound.mediaRef}` });
    const text = result.ok
      ? `Recibí tu comprobante para la pre-reserva ${code}. Queda pendiente de validación; te confirmo por aquí en cuanto el pago sea aprobado.`
      : "No pude asociar el comprobante a una pre-reserva. Un asesor revisará tu caso y te contactará por este chat.";
    await reply(text);
    return { replies: [text], media: 0 };
  }

  if ((inbound.tipo === "audio" || inbound.tipo === "video" || inbound.tipo === "unsupported") && !inbound.text) {
    const text = "Por ahora solo puedo leer mensajes de texto. ¿Me escribes tu consulta?";
    await reply(text);
    return { replies: [text], media: 0 };
  }

  if (!inbound.text) return { replies: [], media: 0, skipped: "sin texto" };

  const history = await query<{ direccion: string; contenido: string }>(
    `SELECT direccion, contenido FROM messages
      WHERE conversation_id = $1 AND id < (SELECT max(id) FROM messages WHERE conversation_id = $1)
      ORDER BY id DESC LIMIT 20`,
    [conversation.id],
  );

  const output = await runAgent({
    conversationId: conversation.id,
    turno: turn?.turno ?? 1,
    contexto: ctx.context,
    customerId: customer.id,
    customerPhone: customer.telefono,
    customerName: customer.nombre,
    text: inbound.text,
    history: history.reverse(),
  });

  for (const item of output.media) {
    if (options.dryRun) continue;
    const sent = await sendImage(customer.telefono, item.url, item.caption);
    if (!sent.ok) log(`[webhook] no se pudo enviar imagen a ${customer.telefono}`);
  }

  for (const text of output.replies) {
    await reply(text);
  }

  log(`[webhook] ${customer.telefono} (${output.mode}) → ${output.replies.join(" | ").slice(0, 160)}`);
  return { replies: output.replies, media: output.media.length };
}

export function registerWebhook(app: FastifyInstance): void {
  app.get("/webhook/evolution", async (_request, reply) => reply.send({ ok: true, service: "eurocasas-bot" }));

  app.post("/webhook/evolution", async (request, reply) => {
    if (!tokenOk(request.headers as Record<string, unknown>, (request.query as Record<string, unknown>)?.token)) {
      return reply.code(401).send({ ok: false, error: "token inválido" });
    }

    const inbound = parseEvolutionPayload(request.body);
    if (!inbound) return reply.send({ ok: true, ignored: "evento sin mensaje" });

    const check = shouldProcess(inbound);
    if (!check.ok) return reply.send({ ok: true, ignored: check.reason });

    const accepted = { ok: true, received: true };
    schedule(inbound.phone, async () => {
      await handleInbound(inbound);
    });
    return reply.send(accepted);
  });
}
