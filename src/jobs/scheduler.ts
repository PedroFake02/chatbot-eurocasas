import { config } from "../config.js";
import { query } from "../db.js";
import { notifyCustomer } from "../notify.js";
import { humanDate, humanTime, log } from "../util.js";
import { syncIcalSources } from "./ical.js";

async function expireReservations(): Promise<void> {
  const expired = await query<{ id: number; codigo: string; conversation_id: number | null }>(
    `UPDATE reservations
        SET estado = 'vencida', motivo_estado = 'plazo de pago vencido', actualizado_en = now()
      WHERE estado = 'pendiente_pago' AND expira_en < now()
      RETURNING id, codigo, conversation_id`,
  );

  for (const reservation of expired) {
    log(`[jobs] pre-reserva vencida ${reservation.codigo}`);
    if (!reservation.conversation_id) continue;
    await notifyCustomer(
      reservation.conversation_id,
      `Tu pre-reserva ${reservation.codigo} venció porque no se registró el pago en el plazo indicado (${humanDate(
        new Date(),
      )} ${humanTime(new Date())}). Si sigues interesado, puedo consultar disponibilidad nuevamente.`,
    ).catch((error: unknown) => log("[jobs] no se pudo avisar el vencimiento:", error));
  }
}

export function startScheduler(intervalMs = 60_000): () => void {
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await expireReservations();
    } catch (error) {
      log("[jobs] error en el ciclo:", error instanceof Error ? error.message : error);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), intervalMs);
  void tick();

  let icalRunning = false;
  const icalTick = async (): Promise<void> => {
    if (icalRunning) return;
    icalRunning = true;
    try {
      await syncIcalSources();
    } catch (error) {
      log("[ical] error en el ciclo:", error instanceof Error ? error.message : error);
    } finally {
      icalRunning = false;
    }
  };

  let icalTimer: NodeJS.Timeout | null = null;
  let bootTimer: NodeJS.Timeout | null = null;
  if (config.ical.enabled) {
    icalTimer = setInterval(() => void icalTick(), config.ical.syncMinutes * 60_000);
    // Primera sincronización poco después de arrancar, sin retrasar el listen.
    bootTimer = setTimeout(() => void icalTick(), 3_000);
  }

  return () => {
    clearInterval(timer);
    if (icalTimer) clearInterval(icalTimer);
    if (bootTimer) clearTimeout(bootTimer);
  };
}
