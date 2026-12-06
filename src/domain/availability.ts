import { one, query, type QueryFn } from "../db.js";
import { config } from "../config.js";
import { addDaysIso, isIsoDate, nightsBetween, normalizeText, todayIso } from "../util.js";
import type { Apartment } from "../types.js";

export type Quote = {
  apartment: Apartment;
  checkin: string;
  checkout: string;
  noches: number;
  precioNoche: number;
  subtotalNoches: number;
  limpieza: number;
  total: number;
  minNoches: number;
};

export type QuoteError = { error: string };

/**
 * Busca un departamento activo por código, slug o nombre.
 * No resuelve por ID numérico para no asumir posiciones fijas fuera del último catálogo.
 */
export async function findApartment(reference: string): Promise<Apartment | null> {
  const ref = reference.trim();
  if (!ref) return null;
  const exact = await one<Apartment>(
    `SELECT * FROM apartments
      WHERE activo = TRUE AND (lower(slug) = lower($1) OR upper(codigo) = upper($1) OR lower(nombre) = lower($1))
      LIMIT 1`,
    [ref],
  );
  if (exact) return exact;

  const normRef = normalizeText(ref);
  if (normRef.length < 3) return null;
  const all = await query<Apartment>(`SELECT * FROM apartments WHERE activo = TRUE`);
  return (
    all.find(
      (item) =>
        normalizeText(item.codigo) === normRef ||
        normalizeText(item.slug) === normRef ||
        normalizeText(item.nombre) === normRef,
    ) ?? null
  );
}

export async function quoteStay(
  apartment: Apartment,
  checkin: string,
  checkout: string,
): Promise<Quote | QuoteError> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkin) || !/^\d{4}-\d{2}-\d{2}$/.test(checkout)) {
    return { error: "Las fechas deben tener formato AAAA-MM-DD." };
  }
  if (!isIsoDate(checkin) || !isIsoDate(checkout)) {
    return { error: "Alguna de las fechas indicadas no existe en el calendario. Verifica el día y el mes." };
  }
  if (checkin < todayIso()) {
    return { error: "La fecha de ingreso ya pasó. Indica una fecha actual o futura." };
  }
  if (checkout <= checkin) {
    return { error: "La fecha de salida debe ser posterior a la de ingreso." };
  }

  const noches = nightsBetween(checkin, checkout);
  if (noches <= 0) return { error: "El rango de fechas no genera noches de estadía." };
  if (noches > 365) return { error: "Para estadías mayores a 365 noches, un asesor debe evaluar las condiciones." };

  const rates = await query<{ desde: string; hasta: string; precio_noche: string; min_noches: number }>(
    `SELECT desde::text AS desde, hasta::text AS hasta, precio_noche, min_noches
       FROM rates WHERE apartment_id = $1 ORDER BY desde`,
    [apartment.id],
  );

  // Calcula noche por noche por si la estadía cruza distintos rangos de tarifa.
  let subtotalNoches = 0;
  let minNoches = Math.max(apartment.estadia_minima ?? 1, config.minNightsDefault);
  for (let i = 0; i < noches; i += 1) {
    const night = addDaysIso(checkin, i);
    const rate = rates.find((r) => night >= r.desde.slice(0, 10) && night <= r.hasta.slice(0, 10));
    subtotalNoches += Number(rate?.precio_noche ?? apartment.precio_base);
    if (rate?.min_noches) {
      minNoches = Math.max(minNoches, rate.min_noches);
    }
  }
  subtotalNoches = Number(subtotalNoches.toFixed(2));
  const precioNoche = Number((subtotalNoches / noches).toFixed(2));

  if (noches < minNoches) {
    return { error: `La estadía mínima de este departamento es de ${minNoches} noches.` };
  }

  const limpieza = Number(apartment.limpieza ?? 0);
  const total = Number((subtotalNoches + limpieza).toFixed(2));

  return {
    apartment,
    checkin,
    checkout,
    noches,
    precioNoche,
    subtotalNoches,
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
  q: QueryFn = query,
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

  const reservations = await q<{ codigo: string }>(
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

  const blocks = await q<{ fuente: string }>(
    `SELECT fuente FROM calendar_blocks
      WHERE apartment_id = $1 AND reservation_id IS NULL
        AND inicio < $3 AND fin > $2
      LIMIT 1`,
    [apartment.id, checkin, checkout],
  );
  if (blocks.length > 0) {
    return { available: false, verified: true, reason: "El calendario del departamento está bloqueado en esas fechas.", sources: ["calendario"] };
  }

  const sources = await q<{ fuente: string; ultima_sync: string | null; ultimo_estado: string | null }>(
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
    const detail = stale.ultimo_estado && stale.ultimo_estado !== "ok"
      ? `último resultado: ${stale.ultimo_estado.replace(/^error:\s*/i, "").slice(0, 180)}`
      : stale.ultima_sync
        ? `última sincronización: ${stale.ultima_sync}`
        : "todavía no registra una sincronización correcta";
    return {
      available: false,
      verified: false,
      reason: `el calendario ${stale.fuente} no está actualizado (${detail})`,
      sources: sources.map((source) => source.fuente),
    };
  }

  return { available: true, verified: true, sources: sources.map((source) => source.fuente) };
}

export type NearbyAvailableRange = {
  checkin: string;
  checkout: string;
  relation: "antes" | "después";
};

/** Busca la primera estadía libre antes y después, validando cada opción con el mismo calendario consolidado. */
export async function findNearbyAvailableRanges(
  apartment: Apartment,
  checkin: string,
  checkout: string,
  guests: number,
  maxDays = 90,
): Promise<NearbyAvailableRange[]> {
  if (!isIsoDate(checkin) || !isIsoDate(checkout) || checkout <= checkin) return [];
  const nights = nightsBetween(checkin, checkout);
  if (nights < 1) return [];

  const found: NearbyAvailableRange[] = [];
  let beforeDone = false;
  let afterDone = false;
  let beforeVerifiable = true;
  let afterVerifiable = true;

  for (let offset = 1; offset <= maxDays && (!beforeDone || !afterDone); offset += 1) {
    const candidates: Array<{ relation: "antes" | "después"; checkin: string; checkout: string }> = [];
    const beforeCheckin = addDaysIso(checkin, -offset);
    const beforeCheckout = addDaysIso(checkout, -offset);
    if (!beforeDone && beforeCheckin >= todayIso()) {
      candidates.push({ relation: "antes", checkin: beforeCheckin, checkout: beforeCheckout });
    } else if (beforeCheckin < todayIso()) {
      beforeDone = true;
    }
    if (!afterDone) {
      candidates.push({
        relation: "después",
        checkin: addDaysIso(checkin, offset),
        checkout: addDaysIso(checkout, offset),
      });
    }

    for (const candidate of candidates) {
      const quote = await quoteStay(apartment, candidate.checkin, candidate.checkout);
      if ("error" in quote) continue;
      const availability = await checkAvailability(
        apartment,
        candidate.checkin,
        candidate.checkout,
        guests,
      );
      if (!availability.verified) {
        if (candidate.relation === "antes") {
          beforeDone = true;
          beforeVerifiable = false;
        } else {
          afterDone = true;
          afterVerifiable = false;
        }
      } else if (availability.available) {
        found.push(candidate);
        if (candidate.relation === "antes") beforeDone = true;
        else afterDone = true;
      }
    }
  }

  return found.filter((range) =>
    range.relation === "antes" ? beforeVerifiable : afterVerifiable,
  );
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
