import { one, query } from "../db.js";
import { config } from "../config.js";
import { addDaysIso, isIsoDate, nightsBetween, todayIso } from "../util.js";
import type { Apartment } from "../types.js";

export type Quote = {
  apartment: Apartment;
  checkin: string;
  checkout: string;
  noches: number;
  precioNoche: number;
  limpieza: number;
  total: number;
  minNoches: number;
};

export type QuoteError = { error: string };

export async function findApartment(reference: string): Promise<Apartment | null> {
  const ref = reference.trim();
  if (!ref) return null;
  const numeric = Number(ref.replace(/^#/, ""));
  if (Number.isInteger(numeric) && String(numeric) === ref.replace(/^#/, "")) {
    return one<Apartment>("SELECT * FROM apartments WHERE id = $1 AND activo = TRUE", [numeric]);
  }
  return one<Apartment>(
    `SELECT * FROM apartments
      WHERE activo = TRUE AND (lower(slug) = lower($1) OR upper(codigo) = upper($1) OR lower(nombre) = lower($1))
      LIMIT 1`,
    [ref],
  );
}

function nightsInRange(checkin: string, checkout: string, rateStart: string, rateEnd: string): boolean {
  return checkin >= rateStart.slice(0, 10) && checkout <= rateEnd.slice(0, 10);
}

export async function quoteStay(
  apartment: Apartment,
  checkin: string,
  checkout: string,
): Promise<Quote | QuoteError> {
  if (!isIsoDate(checkin) || !isIsoDate(checkout)) {
    return { error: "Las fechas deben tener formato AAAA-MM-DD." };
  }
  if (checkin < todayIso()) {
    return { error: "La fecha de ingreso ya pasó." };
  }
  if (checkout <= checkin) {
    return { error: "La fecha de salida debe ser posterior a la de ingreso." };
  }

  const noches = nightsBetween(checkin, checkout);
  if (noches <= 0) return { error: "El rango de fechas no genera noches de estadía." };

  const rates = await query<{ desde: string; hasta: string; precio_noche: string; min_noches: number }>(
    `SELECT desde::text AS desde, hasta::text AS hasta, precio_noche, min_noches
       FROM rates WHERE apartment_id = $1 ORDER BY desde`,
    [apartment.id],
  );

  const applicable = rates.find((rate) => nightsInRange(checkin, checkout, rate.desde, rate.hasta));
  const precioNoche = Number(applicable?.precio_noche ?? apartment.precio_base);
  const minNoches = Math.max(apartment.estadia_minima ?? 1, applicable?.min_noches ?? 1, config.minNightsDefault);

  if (noches < minNoches) {
    return { error: `La estadía mínima de este departamento es de ${minNoches} noches.` };
  }

  const limpieza = Number(apartment.limpieza ?? 0);
  const total = Number((noches * precioNoche + limpieza).toFixed(2));

  return {
    apartment,
    checkin,
    checkout,
    noches,
    precioNoche,
    limpieza,
    total,
    minNoches,
  };
}

export type Availability = {
  available: boolean;
  reason?: string;
  verified: boolean;
  sources: string[];
};

export async function checkAvailability(
  apartment: Apartment,
  checkin: string,
  checkout: string,
  huespedes: number,
): Promise<Availability> {
  if (!Number.isInteger(huespedes) || huespedes < 1) {
    return { available: false, verified: false, reason: "La cantidad de huéspedes no es válida.", sources: [] };
  }
  if (huespedes > 2 || huespedes > apartment.capacidad) {
    return {
      available: false,
      verified: true,
      reason: `La capacidad máxima es de ${Math.min(2, apartment.capacidad)} huéspedes.`,
      sources: [],
    };
  }
  if (!isIsoDate(checkin) || !isIsoDate(checkout) || checkout <= checkin) {
    return { available: false, verified: false, reason: "Las fechas no son válidas.", sources: [] };
  }

  const reservations = await query<{ codigo: string }>(
    `SELECT codigo FROM reservations
      WHERE apartment_id = $1
        AND estado IN ('pendiente_pago','revision_pago','confirmada')
        AND checkin < $3 AND checkout > $2
      LIMIT 1`,
    [apartment.id, checkin, checkout],
  );
  if (reservations.length > 0) {
    return { available: false, verified: true, reason: "El departamento ya tiene una reserva en esas fechas.", sources: ["reservas_internas"] };
  }

  const blocks = await query<{ fuente: string }>(
    `SELECT fuente FROM calendar_blocks
      WHERE apartment_id = $1 AND reservation_id IS NULL
        AND inicio < $3 AND fin > $2
      LIMIT 1`,
    [apartment.id, checkin, checkout],
  );
  if (blocks.length > 0) {
    return { available: false, verified: true, reason: "El calendario del departamento está bloqueado en esas fechas.", sources: ["calendario"] };
  }

  const sources = await query<{ fuente: string; ultima_sync: string | null; ultimo_estado: string | null }>(
    `SELECT fuente, ultima_sync::text AS ultima_sync, ultimo_estado FROM ical_sources
      WHERE apartment_id = $1 AND activo = TRUE`,
    [apartment.id],
  );

  // ALLOW_INTERNAL_ONLY=true significa exactamente eso: validar solo contra
  // reservas y bloqueos internos, sin exigir que los iCal externos estén frescos.
  if (config.allowInternalOnly) {
    return { available: true, verified: true, sources: ["solo_calendario_interno"] };
  }

  if (sources.length === 0) {
    return {
      available: false,
      verified: false,
      reason: "No hay calendarios externos sincronizados para este departamento.",
      sources: [],
    };
  }

  const staleLimit = Date.now() - 6 * 60 * 60 * 1000;
  const stale = sources.find((source) => {
    if (!source.ultima_sync) return true;
    if (source.ultimo_estado && source.ultimo_estado !== "ok") return true;
    return Date.parse(source.ultima_sync) < staleLimit;
  });

  if (stale) {
    return {
      available: false,
      verified: false,
      reason: `No se pudo verificar el calendario de ${stale.fuente}.`,
      sources: sources.map((source) => source.fuente),
    };
  }

  return { available: true, verified: true, sources: sources.map((source) => source.fuente) };
}

export async function activeReservationForApartment(apartmentId: number): Promise<{ codigo: string } | null> {
  return one<{ codigo: string }>(
    `SELECT codigo FROM reservations
      WHERE apartment_id = $1 AND estado IN ('pendiente_pago','revision_pago','confirmada')
        AND checkout >= $2
      ORDER BY checkin LIMIT 1`,
    [apartmentId, todayIso()],
  );
}

export const nextDay = addDaysIso;
