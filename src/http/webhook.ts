import type { FastifyInstance } from "fastify";
import { config } from "../config.js";
import { one, query } from "../db.js";
import { ensureConversation, insertInboundOnce, recordMessage, runAgent } from "../agent/run.js";
import { runTool } from "../tools/index.js";
import { parseEvolutionPayload, shouldProcess, type Inbound } from "../evolution/inbound.js";
import { sendImage, sendText } from "../evolution/client.js";
import { recordEvent } from "../evolution/diagnostics.js";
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

type TokenCheck = { ok: boolean; reason?: string };

function tokenOk(headers: Record<string, unknown>, queryToken: unknown): TokenCheck {
  if (!config.webhookToken) return { ok: true };
  const token = config.webhookToken;
  const header = headers["x-webhook-token"] ?? headers["X-Webhook-Token"];
  if (header === token || queryToken === token) return { ok: true };
  // Algunas versiones de Evolution no reenvían headers personalizados. En ese caso
  // solo Evolución conoce la API key global, así que también se acepta.
  if (config.evolution.apiKey && headers.apikey === config.evolution.apiKey) return { ok: true };
  return {
    ok: false,
    reason: header || queryToken ? "token distinto al configurado" : "la petición no trae x-webhook-token",
  };
}

/** Procesa un mensaje entrante. Devuelve lo que se respondió (útil para simulación). */
export async function handleInbound(
  inbound: Inbound,
  options: { dryRun?: boolean } = {},
): Promise<{ replies: string[]; media: number; skipped?: string }> {
  const deliveries: string[] = [];
  try {
    const result = await processInbound(inbound, options, deliveries);
    if (!options.dryRun) {
      await recordEvent({
        evento: inbound.event,
        jid: inbound.jid,
        telefono: inbound.phone,
        tipo: inbound.tipo,
        estado: result.skipped ? "ignorado" : deliveries.length > 0 ? "error_envio" : "procesado",
        motivo: result.skipped ?? null,
        respuesta: result.replies.join("\n---\n") || null,
        error: deliveries.join(" | ") || null,
      });
    }
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!options.dryRun) {
      await recordEvent({
        evento: inbound.event,
        jid: inbound.jid,
        telefono: inbound.phone,
        tipo: inbound.tipo,
        estado: "error",
        error: message,
      });
    }
    throw error;
  }
}

async function processInbound(
  inbound: Inbound,
  options: { dryRun?: boolean },
  deliveries: string[],
): Promise<{ replies: string[]; media: number; skipped?: string }> {
  const check = shouldProcess(inbound);
  if (!check.ok) return { replies: [], media: 0, skipped: check.reason };

  const { customer, contact, conversation } = await ensureConversation(inbound.jid, inbound.phone, inbound.name);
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
    if (options.dryRun) return;
    const sent = await sendText(customer.telefono, text);
    if (!sent.ok) deliveries.push(sent.error ?? "envío fallido");
  };

  const ctx = {
    conversationId: conversation.id,
    customerId: customer.id,
    customerPhone: customer.telefono,
    customerName: customer.nombre,
    contactName: contact?.nombre ?? null,
    turno: turn?.turno ?? 1,
    lastUserText: inbound.text,
    context: (conversation.contexto ?? {}) as ConversationContext,
    saveContext: async (next: ConversationContext) => {
      await query(`UPDATE conversations SET contexto = $1 WHERE id = $2`, [JSON.stringify(next), conversation.id]);
    },
  };

  let effectiveText = inbound.text;
  let effectiveType = inbound.tipo;
  let effectiveMediaRef = inbound.mediaRef;
  if (
    !contact &&
    !ctx.context.awaitingContactName &&
    ((inbound.tipo === "text" && inbound.text.trim()) || inbound.tipo === "image" || inbound.tipo === "document")
  ) {
    ctx.context.awaitingContactName = true;
    ctx.context.pendingInitialText = inbound.text;
    if (inbound.tipo === "image" || inbound.tipo === "document") {
      ctx.context.pendingInitialMediaType = inbound.tipo;
      ctx.context.pendingInitialMediaRef = inbound.mediaRef;
    }
    await ctx.saveContext(ctx.context);
    const text = "¡Hola! Para atenderte mejor, ¿me indicas tu nombre y apellido?";
    await reply(text);
    return { replies: [text], media: 0 };
  }
  if (ctx.context.awaitingContactName && inbound.tipo === "text") {
    const name = inbound.text
      .replace(/^(mi nombre es|me llamo|soy|hola[,! ]*)\s*/i, "")
      .replace(/[^\p{L}\s'’.-]/gu, " ").replace(/\s+/g, " ").trim();
    if (!/^[\p{L}][\p{L}'’.-]+(?:\s+[\p{L}][\p{L}'’.-]+)+$/u.test(name)) {
      const text = "Para guardar tu contacto, ¿me indicas tu nombre y apellido?";
      await reply(text);
      return { replies: [text], media: 0 };
    }
    await query(`INSERT INTO contacts (customer_id, telefono, nombre) VALUES ($1, $2, $3)
      ON CONFLICT (telefono) DO UPDATE SET customer_id = EXCLUDED.customer_id, nombre = EXCLUDED.nombre, actualizado_en = now()`,
      [customer.id, customer.telefono, name]);
    ctx.contactName = name;
    effectiveText = ctx.context.pendingInitialText ?? "Hola";
    effectiveType = ctx.context.pendingInitialMediaType ?? "text";
    effectiveMediaRef = ctx.context.pendingInitialMediaRef ?? null;
    delete ctx.context.awaitingContactName;
    delete ctx.context.pendingInitialText;
    delete ctx.context.pendingInitialMediaType;
    delete ctx.context.pendingInitialMediaRef;
    await ctx.saveContext(ctx.context);
  }

  if (effectiveType === "image" || effectiveType === "document") {
    const captionCode = effectiveText.toUpperCase().match(/\bEC-[A-Z0-9]{5,10}\b(?!-)/)?.[0];
    const code = captionCode ?? ctx.context.lastReservationCode;
    const ref = `wa:${effectiveMediaRef ?? inbound.waMessageId}`;
    if (!code) {
      ctx.context.pendingReceiptRef = ref;
      await ctx.saveContext(ctx.context);
      const text =
        "Recibí tu archivo. Para asociarlo a tu pre-reserva indícame el código (formato EC-XXXXXX), por favor.";
      await reply(text);
      return { replies: [text], media: 0 };
    }
    const result = await runTool(ctx, "registrar_comprobante", { codigo: code, referencia: ref });
    const text = result.ok
      ? `Recibí tu comprobante para la pre-reserva ${code}. Queda pendiente de validación; te confirmo por aquí en cuanto el pago sea aprobado.`
      : (result.customerText ??
        "No pude asociar el comprobante a una pre-reserva. Un asesor revisará tu caso y te contactará por este chat.");
    await reply(text);
    return { replies: [text], media: 0 };
  }

  if ((effectiveType === "audio" || effectiveType === "video" || effectiveType === "unsupported") && !effectiveText) {
    const text = "Por ahora solo puedo leer mensajes de texto o recibir comprobantes en imagen/PDF. ¿Me escribes tu consulta?";
    await reply(text);
    return { replies: [text], media: 0 };
  }

  if (!effectiveText) return { replies: [], media: 0, skipped: "sin texto" };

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
    contactName: ctx.contactName,
    text: effectiveText,
    history: history.reverse(),
  });

  let failedMedia = 0;
  for (const item of output.media) {
    if (options.dryRun) continue;
    const sent = await sendImage(customer.telefono, item.url, item.caption);
    if (!sent.ok) {
      failedMedia += 1;
      log(`[webhook] no se pudo enviar imagen a ${customer.telefono}`);
      deliveries.push(`imagen: ${sent.error ?? "falló"}`);
    }
  }

  const finalReplies = [...output.replies];
  if (!options.dryRun && output.media.length > 0 && failedMedia > 0) {
    if (failedMedia === output.media.length) {
      finalReplies.splice(
        0,
        finalReplies.length,
        "Hubo un inconveniente al enviar las fotografías en este momento, así que no pude entregártelas. Puedo darte todos los detalles por aquí o comunicarte con un asesor.",
      );
    } else {
      const lastIndex = finalReplies.length - 1;
      if (lastIndex >= 0) {
        finalReplies[lastIndex] =
          `${finalReplies[lastIndex]}\n\nNota: hubo un inconveniente al enviar algunas fotografías, pero te compartí las que sí se pudieron procesar.`;
      }
    }
  }

  for (const text of finalReplies) {
    await reply(text);
  }

  log(`[webhook] ${customer.telefono} (${output.mode}) → ${finalReplies.join(" | ").slice(0, 160)}`);
  return { replies: finalReplies, media: output.media.length };
}

export function registerWebhook(app: FastifyInstance): void {
  app.get("/webhook/evolution", async (_request, reply) => reply.send({ ok: true, service: "eurocasas-bot" }));

  app.post("/webhook/evolution", async (request, reply) => {
    const check = tokenOk(request.headers as Record<string, unknown>, (request.query as Record<string, unknown>)?.token);
    if (!check.ok) {
      log(`[webhook] rechazado: ${check.reason ?? "token inválido"}`);
      await recordEvent({
        evento: "webhook",
        jid: null,
        telefono: null,
        tipo: null,
        estado: "rechazado",
        motivo: check.reason ?? "token inválido",
      });
      return reply.code(401).send({ ok: false, error: "token inválido", motivo: check.reason });
    }

    const inbound = parseEvolutionPayload(request.body);
    if (!inbound) return reply.send({ ok: true, ignored: "evento sin mensaje" });

    const processable = shouldProcess(inbound);
    if (!processable.ok) {
      await recordEvent({
        evento: inbound.event,
        jid: inbound.jid,
        telefono: inbound.phone,
        tipo: inbound.tipo,
        estado: "ignorado",
        motivo: processable.reason ?? "no procesable",
      });
      return reply.send({ ok: true, ignored: processable.reason });
    }

    await recordEvent({
      evento: inbound.event,
      jid: inbound.jid,
      telefono: inbound.phone,
      tipo: inbound.tipo,
      estado: "recibido",
    });

    schedule(inbound.phone, async () => {
      await handleInbound(inbound);
    });
    return reply.send({ ok: true, received: true });
  });
}
