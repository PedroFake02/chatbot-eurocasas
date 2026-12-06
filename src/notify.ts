import { one, query } from "./db.js";
import { sendText } from "./evolution/client.js";
import { log } from "./util.js";

const WINDOW_MS = 24 * 60 * 60 * 1000;

/** Envía un aviso al cliente solo si la ventana de 24 h de WhatsApp sigue abierta, y lo guarda en el historial. */
export async function notifyCustomer(conversationId: number, text: string): Promise<boolean> {
  const row = await one<{ wa_jid: string; telefono: string; ultimo_mensaje_en: string }>(
    `SELECT c.wa_jid, c.telefono, conv.ultimo_mensaje_en::text AS ultimo_mensaje_en
       FROM conversations conv JOIN customers c ON c.id = conv.customer_id
      WHERE conv.id = $1`,
    [conversationId],
  );
  if (!row) return false;
  if (Date.now() - Date.parse(row.ultimo_mensaje_en) > WINDOW_MS) {
    log(`[notify] conversación ${conversationId} fuera de la ventana de 24 h; no se envía aviso`);
    return false;
  }
  const result = await sendText(row.telefono, text);
  if (result.ok) {
    await query(
      `INSERT INTO messages (conversation_id, direccion, rol, contenido, tipo) VALUES ($1, 'out', 'assistant', $2, 'text')`,
      [conversationId, text],
    ).catch((error: unknown) => log("[notify] no se pudo guardar mensaje:", error));
  }
  return result.ok;
}
