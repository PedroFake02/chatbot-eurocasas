import { config } from "../config.js";
import { query } from "../db.js";
import { addDaysIso, log, todayIso } from "../util.js";

type Source = {
  id: number;
  apartment_id: number;
  fuente: string;
  url: string;
  apartamento: string;
};

type IcsEvent = { uid: string; start: string; end: string };

/** Convierte 20261210 / 20261210T150000Z / 2026-12-10 a AAAA-MM-DD. */
function icsDate(value: string): string | null {
  const match = value.trim().match(/(\d{4})-?(\d{2})-?(\d{2})/);
  if (!match) return null;
  return `${match[1]}-${match[2]}-${match[3]}`;
}

/** Parser iCal mínimo: desdobla líneas y extrae UID / DTSTART / DTEND de cada VEVENT. */
export function parseIcs(text: string): IcsEvent[] {
  const lines = text
    .replace(/\r\n/g, "\n")
    .replace(/\n[ \t]/g, "")
    .split("\n");

  const events: IcsEvent[] = [];
  let current: { uid?: string; start?: string; end?: string } | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "BEGIN:VEVENT") {
      current = {};
      continue;
    }
    if (line === "END:VEVENT") {
      const start = current?.start;
      if (start) {
        const end = current?.end && current.end > start ? current.end : addDaysIso(start, 1);
        const uid = current?.uid?.trim() || `${start}-${end}`;
        events.push({ uid, start, end });
      }
      current = null;
      continue;
    }
    if (!current) continue;

    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = (line.slice(0, colon).split(";")[0] ?? "").toUpperCase();
    const value = line.slice(colon + 1);
    if (key === "UID") current.uid = value;
    else if (key === "DTSTART") current.start = icsDate(value) ?? undefined;
    else if (key === "DTEND") current.end = icsDate(value) ?? undefined;
  }

  return events;
}

async function fetchIcs(url: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.ical.timeoutMs);
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: { "user-agent": "EUROCASAS-Bot/1.0 (+ical sync)", accept: "text/calendar,*/*" },
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.text();
  } finally {
    clearTimeout(timer);
  }
}

async function syncSource(source: Source): Promise<{ events: number }> {
  const startedAt = new Date();
  const calendar = await fetchIcs(source.url);
  if (!calendar.includes("BEGIN:VCALENDAR")) {
    throw new Error("la respuesta no es un calendario iCal");
  }

  const today = todayIso();
  const events = parseIcs(calendar).filter((event) => event.end > today);

  for (const event of events) {
    await query(
      `INSERT INTO calendar_blocks (apartment_id, fuente, inicio, fin, uid_externo, sincronizado_en)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (apartment_id, fuente, uid_externo) WHERE uid_externo IS NOT NULL
       DO UPDATE SET inicio = EXCLUDED.inicio, fin = EXCLUDED.fin, sincronizado_en = now()`,
      [source.apartment_id, source.fuente, event.start, event.end, event.uid],
    );
  }

  await query(
    `DELETE FROM calendar_blocks
      WHERE apartment_id = $1 AND fuente = $2 AND uid_externo IS NOT NULL AND sincronizado_en < $3`,
    [source.apartment_id, source.fuente, startedAt.toISOString()],
  );

  await query(
    `UPDATE ical_sources SET ultima_sync = now(), ultimo_estado = $2 WHERE id = $1`,
    [source.id, "ok"],
  );

  return { events: events.length };
}

export type IcalSyncSummary = { total: number; ok: number; errores: number; eventos: number };

/** Sincroniza todas las fuentes activas. Un fallo por fuente no detiene al resto. */
export async function syncIcalSources(): Promise<IcalSyncSummary> {
  const sources = await query<Source>(
    `SELECT s.id, s.apartment_id, s.fuente, s.url, a.codigo AS apartamento
       FROM ical_sources s
       JOIN apartments a ON a.id = s.apartment_id
      WHERE s.activo = TRUE AND s.url <> '' AND a.activo = TRUE
      ORDER BY s.id`,
  );

  let ok = 0;
  let errores = 0;
  let eventos = 0;

  for (const source of sources) {
    try {
      const result = await syncSource(source);
      ok += 1;
      eventos += result.events;
    } catch (error) {
      errores += 1;
      const message = error instanceof Error ? error.message : String(error);
      log(`[ical] ${source.apartamento}/${source.fuente}: ${message}`);
      await query(
        `UPDATE ical_sources SET ultima_sync = now(), ultimo_estado = $2 WHERE id = $1`,
        [source.id, `error: ${message}`.slice(0, 200)],
      ).catch(() => undefined);
    }
  }

  if (sources.length > 0) {
    log(`[ical] ${ok}/${sources.length} fuentes sincronizadas, ${eventos} eventos vigentes, ${errores} errores`);
  }
  return { total: sources.length, ok, errores, eventos };
}
