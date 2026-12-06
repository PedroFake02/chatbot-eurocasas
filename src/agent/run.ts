import { one, query } from "../db.js";
import { config, useLlm } from "../config.js";
import { errorMessage, log } from "../util.js";
import { runLlm } from "./llm.js";
import { isCriticalAvailabilityTurn, runDemo } from "./demo.js";
import type { ConversationContext, ToolMedia } from "../types.js";

export type AgentTurnInput = {
  conversationId: number;
  turno: number;
  contexto: ConversationContext;
  customerId: number;
  customerPhone: string;
  customerName: string | null;
  contactName: string | null;
  text: string;
  history: Array<{ direccion: string; contenido: string }>;
};

export type AgentTurnOutput = {
  replies: string[];
  media: ToolMedia[];
  handoff: boolean;
  mode: "llm" | "demo" | "demo_fallback";
};

export async function runAgent(input: AgentTurnInput): Promise<AgentTurnOutput> {
  const context: ConversationContext = { ...input.contexto };

  const saveContext = async (next: ConversationContext): Promise<void> => {
    context.lastIntent = next.lastIntent;
    await query(`UPDATE conversations SET contexto = $1 WHERE id = $2`, [
      JSON.stringify(next),
      input.conversationId,
    ]);
  };

  const toolContext = {
    conversationId: input.conversationId,
    customerId: input.customerId,
    customerPhone: input.customerPhone,
    customerName: input.customerName,
    contactName: input.contactName,
    turno: input.turno,
    lastUserText: input.text,
    context,
    saveContext,
  };

  if (useLlm()) {
    if (isCriticalAvailabilityTurn(context, input.text, input.turno)) {
      const guarded = await runDemo(toolContext, input.text);
      return { ...guarded, mode: "demo" };
    }
    try {
      const result = await runLlm(toolContext, input.text, input.history);
      return { ...result, mode: "llm" };
    } catch (error) {
      log("LLM no disponible, se usa modo demo:", errorMessage(error));
    }
  }

  const result = await runDemo(toolContext, input.text);
  return { ...result, mode: useLlm() ? "demo_fallback" : "demo" };
}

export async function recordMessage(
  conversationId: number,
  direccion: "in" | "out",
  rol: "user" | "assistant" | "system" | "tool",
  contenido: string,
  options: { waMessageId?: string | null; tipo?: string; mediaRef?: string | null; crudo?: unknown } = {},
): Promise<void> {
  await query(
    `INSERT INTO messages (conversation_id, wa_message_id, direccion, rol, contenido, tipo, media_ref, crudo)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (wa_message_id) DO NOTHING`,
    [
      conversationId,
      options.waMessageId ?? null,
      direccion,
      rol,
      contenido,
      options.tipo ?? "text",
      options.mediaRef ?? null,
      options.crudo ? JSON.stringify(options.crudo) : null,
    ],
  );
}

/** Inserta el entrante solo si no existía; devuelve true si es nuevo (idempotencia del webhook). */
export async function insertInboundOnce(
  conversationId: number,
  waMessageId: string,
  contenido: string,
  tipo: string,
  mediaRef: string | null,
  crudo: unknown,
): Promise<boolean> {
  const rows = await query<{ id: number }>(
    `INSERT INTO messages (conversation_id, wa_message_id, direccion, rol, contenido, tipo, media_ref, crudo)
     VALUES ($1, $2, 'in', 'user', $3, $4, $5, $6)
     ON CONFLICT (wa_message_id) DO NOTHING
     RETURNING id`,
    [conversationId, waMessageId, contenido, tipo, mediaRef, JSON.stringify(crudo)],
  );
  return rows.length > 0;
}

export async function ensureConversation(jid: string, phone: string, name: string | null) {
  const customer = await one<{ id: number; nombre: string | null; telefono: string; wa_jid: string }>(
    `INSERT INTO customers (wa_jid, telefono, nombre) VALUES ($1, $2, $3)
     ON CONFLICT (wa_jid) DO UPDATE SET nombre = COALESCE(NULLIF(customers.nombre, ''), EXCLUDED.nombre)
     RETURNING id, nombre, telefono, wa_jid`,
    [jid, phone, name],
  );
  if (!customer) throw new Error("No se pudo registrar el cliente");

  const conversation = await one<{
    id: number;
    turno: number;
    contexto: ConversationContext;
    estado: string;
  }>(
    `INSERT INTO conversations (customer_id) VALUES ($1)
     ON CONFLICT (customer_id) DO UPDATE SET ultimo_mensaje_en = now()
     RETURNING id, turno, contexto, estado`,
    [customer.id],
  );
  if (!conversation) throw new Error("No se pudo registrar la conversación");

  const contact = await one<{ id: number; nombre: string; telefono: string; fecha_ingreso: string }>(
    `SELECT id, nombre, telefono, fecha_ingreso::text AS fecha_ingreso
       FROM contacts
      WHERE customer_id = $1 OR telefono = $2
      LIMIT 1`,
    [customer.id, customer.telefono],
  );
  if (contact) {
    await query(`UPDATE contacts SET customer_id = COALESCE(customer_id, $1) WHERE id = $2`, [
      customer.id,
      contact.id,
    ]);
  }

  return {
    customer,
    contact,
    conversation: {
      ...conversation,
      contexto: (conversation.contexto ?? {}) as ConversationContext,
    },
  };
}

export const agentConfig = config;
