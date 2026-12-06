import { query } from "../db.js";
import { findApartment } from "../domain/availability.js";
import { humanDate, humanTime, isIsoDate, isStrictAffirmative, money, normalizeText, todayIso } from "../util.js";
import { runTool, type ToolContext } from "../tools/index.js";
import type { Apartment, ToolMedia } from "../types.js";

export type DemoResult = { replies: string[]; media: ToolMedia[]; handoff: boolean };

function customerToolText(result: { ok: boolean; text: string; customerText?: string }): string {
  if (result.customerText) return result.customerText;
  const safeText = result.text
    .split("\n")
    .flatMap((line) => line.split(/(?<=\.)\s+/))
    .filter((line) => !/^\s*(?:no inventes|informa al cliente|informa que|no afirmes|no comuniques|antes de generar|si el cliente|ofrece otras fechas|llama crear_prereserva|pide al cliente)/i.test(line))
    .join("\n")
    .trim();
  return safeText || "No pude completar la consulta con la información disponible. ¿Quieres que te comunique con un asesor?";
}

const has = (text: string, pattern: RegExp): boolean => pattern.test(text);

function pendingGuestCount(text: string): number | null {
  const normalized = normalizeText(text).replace(/^solo\s+/, "").trim();
  const values: Record<string, number> = { "1": 1, uno: 1, una: 1, un: 1, "2": 2, dos: 2 };
  return values[normalized] ?? null;
}

export function isCriticalAvailabilityTurn(context: ToolContext["context"], text: string, turno?: number): boolean {
  const msg = normalizeText(text);
  const dates = parseDates(text);
  const guests = guestsFrom(text);
  const affirmative = isStrictAffirmative(text);
  const wantsReservation = /\b(reserv\w*|apartar|separar)\b/.test(msg);
  const explicitlyRefersToPriorDates = /\bya te (?:di|dije|habia dado|pase|indique) (?:las )?fechas\b/.test(msg);
  const lastQuote = context.lastQuote;
  const quoteContinuation = Boolean(lastQuote && lastQuote.slug === context.selectedSlug &&
    ((lastQuote.turno !== undefined && turno === lastQuote.turno + 1) || explicitlyRefersToPriorDates));
  if (wantsReservation && quoteContinuation) return true;
  const direction = /\b(antes|previa|anterior|despues|posterior|siguiente)\b/.test(msg);
  const pendingAlternative = context.pendingAvailabilityAlternative;
  if (pendingAlternative && pendingAlternative.slug === context.selectedSlug && dates.length === 0 && (affirmative || direction)) return true;
  if (context.awaitingPhotoQuote && dates.length === 2) return true;
  const pendingDates = context.pendingAvailabilityDates;
  if (
    pendingDates && pendingDates.slug === context.selectedSlug &&
    dates.length === 0 &&
    (guests.explicit !== null || pendingGuestCount(text) !== null)
  ) return true;
  return Boolean(context.selectedSlug && (mentionsDates(text) && dates.length === 0 || dates.length === 2 && guests.explicit === null));
}

const MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  setiembre: 9,
  septiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

const KNOWN_LIMA_DISTRICTS = [
  "san isidro",
  "miraflores",
  "lince",
  "barranco",
  "san borja",
  "santiago de surco",
  "surco",
  "jesus maria",
  "magdalena del mar",
  "magdalena",
  "pueblo libre",
  "san miguel",
  "la molina",
  "chorrillos",
  "surquillo",
  "brena",
  "la victoria",
  "los olivos",
  "san luis",
  "rimac",
  "cercado de lima",
  "callao",
];

const WORD_NUMBERS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
};

const NON_NAME_WORDS =
  /\b(departamento|depto|lince|san|isidro|miraflores|barranco|surco|foto|fotos|imagen|catalogo|precio|cotiza\w*|disponib\w*|reserv\w*|cancel\w*|pago|yape|plin|hola|buenas|gracias|quiero|busco|necesito|tienen|hay)\b/;

/** Fechas escritas con nombre de mes: «del 20 al 23 de diciembre de 2026». */
function monthDates(raw: string): string[] {
  const text = normalizeText(raw);
  const names = Object.keys(MONTHS).join("|");
  const pattern = new RegExp(
    `(\\d{1,2})(?:\\s*(?:al|hasta|-|y)\\s*(\\d{1,2}))?\\s*(?:de\\s+|del\\s+)?(${names})(?:\\s*(?:de|del)?\\s*(\\d{4}))?`,
    "g",
  );
  const found: Array<{ day: number; month: number; year?: number }> = [];
  for (const match of text.matchAll(pattern)) {
    const month = MONTHS[match[3] ?? ""];
    if (!month) continue;
    const year = match[4] ? Number(match[4]) : undefined;
    found.push({ day: Number(match[1]), month, year });
    if (match[2]) found.push({ day: Number(match[2]), month, year });
  }
  if (found.length === 0) return [];

  const today = todayIso();
  const currentYear = Number(today.slice(0, 4));
  const explicitYear = found.find((item) => item.year !== undefined)?.year;

  const years = found.slice(0, 2).map((item, idx) => {
    if (item.year !== undefined) return item.year;
    if (explicitYear !== undefined) {
      if (idx === 0 && found[1]?.year !== undefined && item.month > found[1].month) {
        return explicitYear - 1;
      }
      return explicitYear;
    }
    return currentYear;
  });

  const iso = found.slice(0, 2).map((item, idx) => {
    const y = years[idx] ?? currentYear;
    return `${y}-${String(item.month).padStart(2, "0")}-${String(item.day).padStart(2, "0")}`;
  });

  // Rango que cruza de año: «28 de diciembre al 3 de enero».
  if (iso.length === 2 && iso[1]! < iso[0]! && found[1]!.month < found[0]!.month && !found[1]!.year) {
    const [y, m, d] = (iso[1] as string).split("-");
    iso[1] = `${Number(y) + 1}-${m}-${d}`;
  }

  // Si no se especificó año y la fecha de ingreso ya pasó este año (ej. en diciembre piden enero),
  // se interpreta como el año siguiente.
  if (explicitYear === undefined && iso[0] && iso[0] < today) {
    return iso.map((dateStr) => {
      const [y, m, d] = dateStr.split("-");
      return `${Number(y) + 1}-${m}-${d}`;
    });
  }

  return iso;
}

function parseDates(text: string): string[] {
  const iso = [...text.matchAll(/(\d{4}-\d{2}-\d{2})/g)].map((match) => match[1] as string);
  if (iso.length >= 2) return iso.slice(0, 2).filter(isIsoDate).length === 2 ? iso.slice(0, 2) : [];

  const named = monthDates(text);
  if (named.length === 2) return named.every(isIsoDate) ? named : [];

  const today = todayIso();
  const currentYear = Number(today.slice(0, 4));
  const rawMatches = [...text.matchAll(/(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?/g)];
  const parsed = rawMatches
    .map((match) => {
      const day = Number(match[1]);
      const month = Number(match[2]);
      let y = match[3] ? Number(match[3]) : undefined;
      if (y !== undefined && y < 100) y += 2000;
      return { day, month, year: y };
    })
    .filter((item) => item.month >= 1 && item.month <= 12 && item.day >= 1 && item.day <= 31);

  const explicitYear = parsed.find((item) => item.year !== undefined)?.year;
  const found: string[] = [];
  for (const item of parsed.slice(0, 2)) {
    const y = item.year ?? explicitYear ?? currentYear;
    const candidate = `${y}-${String(item.month).padStart(2, "0")}-${String(item.day).padStart(2, "0")}`;
    if (candidate < today && item.year === undefined && explicitYear === undefined) {
      found.push(`${y + 1}-${String(item.month).padStart(2, "0")}-${String(item.day).padStart(2, "0")}`);
    } else {
      found.push(candidate);
    }
  }
  return found.length === 2 && found.every(isIsoDate) ? found : [];
}

function mentionsDates(text: string): boolean {
  const msg = normalizeText(text);
  return /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b|\b\d{1,2}\s*(?:al|hasta|y)\s*\d{1,2}\s*(?:de\s+)?(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre)\b/.test(msg);
}

function guestsFrom(raw: string): { explicit: number | null; effective: number | null } {
  const text = normalizeText(raw);

  // Suma explícita: «2 adultos y 1 niño»
  const combo = text.match(
    /(?<![-\d])(\d+)\s*(?:adultos?|personas?|huespedes?)\s*(?:y|\+|con)\s*(?<![-\d])(\d+)\s*(?:ninos?|menores?|bebes?|adultos?|personas?|huespedes?)/,
  );
  if (combo) {
    const total = Number(combo[1]) + Number(combo[2]);
    return { explicit: total, effective: total };
  }

  const unitMatch = text.match(
    /(?<![-\d])(\d+)\s*(?:huesped|huespedes|persona|personas|adulto|adultos|nino|ninos|invitado|invitados)\b/,
  );
  if (unitMatch) {
    const n = Number(unitMatch[1]);
    return { explicit: n, effective: n };
  }

  const prefixMatch = text.match(/(?:somos|vamos|iremos|para)\s+(?<![-\d])(\d+)\b(?!\s*(?:de|del|al|noches?|dias?|soles?|\/|-))/);
  if (prefixMatch) {
    const n = Number(prefixMatch[1]);
    return { explicit: n, effective: n };
  }

  const words = Object.keys(WORD_NUMBERS).join("|");
  const wordMatch = text.match(
    new RegExp(`\\b(${words})\\s*(?:huesped|huespedes|persona|personas|adulto|adultos)\\b`),
  );
  if (wordMatch) {
    const n = WORD_NUMBERS[wordMatch[1] ?? ""] ?? 1;
    return { explicit: n, effective: n };
  }

  const prefixWordMatch = text.match(new RegExp(`\\b(?:somos|vamos|iremos|para)\\s+(${words})\\b(?!\\s*(?:de|del|al|noches?|dias?))`));
  if (prefixWordMatch) {
    const n = WORD_NUMBERS[prefixWordMatch[1] ?? ""] ?? 1;
    return { explicit: n, effective: n };
  }

  return { explicit: null, effective: null };
}

const codeFrom = (text: string): string | null => {
  const match = text.toUpperCase().match(/\bEC-[A-Z0-9]+(?:-[A-Z0-9]+)*\b/);
  return match ? match[0] : null;
};

const nameFrom = (text: string): string | null => {
  const cleaned = text
    .replace(/^(si|sí|claro|confirmo|confirmado|dale|ok|okay|de acuerdo|adelante)[,.\s]+/i, "")
    .replace(/^(mi nombre es|me llamo|soy)\s+/i, "")
    .replace(/[^\p{L}\s'’.-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  if (NON_NAME_WORDS.test(normalizeText(cleaned))) return null;
  const words = cleaned.split(" ").filter((word) => word.length > 1);
  if (words.length < 2 || words.length > 5) return null;
  const candidate = words.join(" ");
  return /^[\p{L}\s'’.-]+$/u.test(candidate) ? candidate : null;
};

function listNumberFrom(msg: string, maxCatalogLen: number): string | null {
  if (/^\d{1,2}$/.test(msg)) return msg;
  const ordinals: Record<string, number> = {
    primero: 1, primera: 1, primer: 1, segundo: 2, segunda: 2, tercer: 3, tercero: 3, tercera: 3,
    cuarto: 4, cuarta: 4, quinto: 5, quinta: 5, sexto: 6, sexta: 6, septimo: 7, septima: 7,
    octavo: 8, octava: 8, noveno: 9, novena: 9, decimo: 10, decima: 10, undecimo: 11,
    undecima: 11, duodecimo: 12, duodecima: 12,
  };
  const ordinalText = msg.replace(/[¿?¡!,.;]/g, " ").replace(/\s+/g, " ").trim();
  const ordinal = ordinalText.match(new RegExp(`^(?:(?:me interesa|quiero|escojo|elijo|selecciono)\\s+)?(?:(?:el|la)\\s+)?(${Object.keys(ordinals).join("|")})(?:\\s+por favor)?$`));
  const ordinalNumber = ordinal ? ordinals[ordinal[1] ?? ""] : undefined;
  if (ordinalNumber && ordinalNumber <= maxCatalogLen) return String(ordinalNumber);
  const names = Object.keys(MONTHS).join("|");
  const withoutDates = msg
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g, " ")
    .replace(
      new RegExp(
        `(?:\\b(?:del|el|desde|al)\\s+)?\\d{1,2}(?:\\s*(?:al|hasta|-|y)\\s*\\d{1,2})?\\s*(?:de\\s+|del\\s+)?(?:${names})(?:\\s*(?:de|del)?\\s*\\d{4})?`,
        "g",
      ),
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  const explicit = withoutDates.match(/(?:opcion|numero|nro)\s*#?(\d{1,2})\b/);
  if (explicit && Number(explicit[1]) >= 1 && Number(explicit[1]) <= Math.max(maxCatalogLen, 12)) {
    return explicit[1] ?? null;
  }
  const article = withoutDates.match(
    /(?:^|\s)(?:el|la|del)\s*#?(\d{1,2})(?!\s*(?:al|hasta|de|del|persona|personas|huesped|huespedes|noche|noches|dia|dias))\b/,
  );
  if (article && maxCatalogLen > 0 && Number(article[1]) >= 1 && Number(article[1]) <= maxCatalogLen) {
    return article[1] ?? null;
  }
  return null;
}

async function districtIn(msg: string): Promise<string | null> {
  const rows = await query<{ distrito: string }>(
    `SELECT DISTINCT distrito FROM apartments WHERE activo = TRUE`,
  );
  const active = rows.find((row) => msg.includes(normalizeText(row.distrito)));
  if (active) return active.distrito;

  const known = KNOWN_LIMA_DISTRICTS.find((d) => new RegExp(`\\b${d}\\b`).test(msg));
  if (!known) return null;
  return known
    .split(" ")
    .map((w) => (w === "de" || w === "del" ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(" ");
}

function specificApartmentInfo(apartment: Apartment, msg: string): string | null {
  if (has(msg, /ubicacion|direccion|donde queda|mapa|como llegar|referencia/)) {
    return [
      `📍 *${apartment.nombre}* · ${apartment.codigo} está en ${apartment.distrito}.`,
      apartment.referencia ? `Referencia: ${apartment.referencia}` : "",
      apartment.mapa_url ? `🗺️ Ubicación en Google Maps: ${apartment.mapa_url}` : "",
      "",
      "¿Te gustaría ver las fotos o revisar fechas? 😊",
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (has(msg, /servicio|amenidad|equipamiento|incluye|tiene|wifi|piscina|cochera|estacionamiento|gimnasio|lavaseca|cocina|balcon/)) {
    return [
      `✨ *${apartment.nombre}* · ${apartment.codigo}`,
      apartment.amenidades.length ? `Servicios: ${apartment.amenidades.slice(0, 8).join(" · ")}` : "Sin detalle adicional registrado.",
      "",
      "¿Quieres ver fotos o revisar disponibilidad para tus fechas? 😊",
    ].join("\n");
  }
  if (has(msg, /limpieza|estadia minima|minimo|noches|tarifa|precio|cuesta|capacidad|cuantas personas/)) {
    const asksPrice = has(msg, /tarifa|precio|cuesta|cuanto|costo/);
    return [
      `ℹ️ *${apartment.nombre}* · ${apartment.codigo}`,
      asksPrice ? `Precio referencial: ${money(apartment.precio_base, apartment.moneda)} por noche` : "",
      has(msg, /limpieza/) && Number(apartment.limpieza) > 0
        ? `Limpieza: ${money(apartment.limpieza, apartment.moneda)} por estadía`
        : "",
      `🌙 Estadía mínima: ${apartment.estadia_minima} noche(s)`,
      `👥 Capacidad máxima: ${Math.min(2, apartment.capacidad)} huéspedes`,
      "",
      "Si me indicas tus fechas de ingreso y salida, te calculo la cotización exacta.",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return null;
}

async function availabilityReply(
  ctx: ToolContext,
  checkin: string,
  checkout: string,
  guests: number,
): Promise<DemoResult> {
  const result = await runTool(ctx, "consultar_disponibilidad", { checkin, checkout, huespedes: guests });
  if (!result.ok) return { replies: [customerToolText(result)], media: [], handoff: Boolean(result.handoff) };
  if ((result.data as { available?: boolean } | undefined)?.available === false) {
    return { replies: [result.customerText ?? "📅 Esas fechas están ocupadas. ¿Quieres que revise otras opciones? 😊"], media: [], handoff: false };
  }
  return {
    replies: [result.customerText ?? "✅ Las fechas están disponibles. ¿Quieres que prepare la pre-reserva?"],
    media: [],
    handoff: Boolean(result.handoff),
  };
}

export async function runDemo(ctx: ToolContext, text: string): Promise<DemoResult> {
  const msg = normalizeText(text);
  const dates = parseDates(text);
  let guests = guestsFrom(text);
  if (
    guests.explicit === null &&
    ctx.context.pendingAvailabilityDates?.slug === ctx.context.selectedSlug &&
    pendingGuestCount(text) !== null
  ) {
    const count = pendingGuestCount(text) as number;
    guests = { explicit: count, effective: count };
  }
  const code = codeFrom(text);
  const affirmative = isStrictAffirmative(text);
  const selected = ctx.context.selectedSlug ?? null;
  const emptyMedia: ToolMedia[] = [];

  if (mentionsDates(text) && dates.length === 0) {
    return { replies: ["⚠️ Esas fechas no parecen válidas. ¿Me indicas el ingreso y la salida con el mes escrito? (Ejemplo: del 10 al 13 de junio)"], media: emptyMedia, handoff: false };
  }
  if (dates.length === 2 && dates[1]! <= dates[0]!) {
    return { replies: ["⚠️ La fecha de salida debe ser posterior al ingreso. ¿Qué fechas deseas consultar? 📅"], media: emptyMedia, handoff: false };
  }
  if (dates.length === 2) delete ctx.context.pendingAvailabilityAlternative;
  const reservationIntent = has(msg, /\b(reserv\w*|apartar|separar)\b/);
  const quote = ctx.context.lastQuote;
  const explicitPriorDates = /\bya te (?:di|dije|habia dado|pase|indique) (?:las )?fechas\b/.test(msg);
  const quoteContinuation = Boolean(quote && quote.slug === ctx.context.selectedSlug &&
    ((quote.turno !== undefined && ctx.turno === quote.turno + 1) || explicitPriorDates));
  if (reservationIntent && quoteContinuation && quote) {
    ctx.context.pendingAvailabilityDates = { slug: quote.slug, checkin: quote.checkin, checkout: quote.checkout };
    await ctx.saveContext(ctx.context);
    if (guests.explicit === null) {
      return {
        replies: [`📅 Sí, conservo las fechas cotizadas: ${humanDate(quote.checkin)} al ${humanDate(quote.checkout)}. Para revisar el calendario, ¿cuántas personas se hospedarán? (1 o 2) 👥`],
        media: emptyMedia,
        handoff: false,
      };
    }
    return availabilityReply(ctx, quote.checkin, quote.checkout, guests.explicit);
  }
  const pendingAlternative = ctx.context.pendingAvailabilityAlternative;
  const alternativeDirection = has(msg, /\b(antes|previa|anterior)\b/) ? "antes" : has(msg, /\b(despues|posterior|siguiente)\b/) ? "después" : null;
  if (
    pendingAlternative && pendingAlternative.slug === ctx.context.selectedSlug &&
    dates.length === 0 &&
    (affirmative || alternativeDirection)
  ) {
    const option = pendingAlternative.options.length === 1
      ? pendingAlternative.options[0]
      : pendingAlternative.options.find((item) => item.relation === alternativeDirection);
    if (!option) {
      return { replies: ["¿Cuál fecha prefieres: la opción anterior o la posterior? 😊"], media: emptyMedia, handoff: false };
    }
    return availabilityReply(ctx, option.checkin, option.checkout, pendingAlternative.huespedes);
  }
  const pendingDates = ctx.context.pendingAvailabilityDates;
  if (
    pendingDates && pendingDates.slug === ctx.context.selectedSlug && dates.length === 0 &&
    guests.explicit === null && reservationIntent
  ) {
    return {
      replies: [`📅 Mantengo las fechas del ${humanDate(pendingDates.checkin)} al ${humanDate(pendingDates.checkout)}. Solo me falta saber cuántas personas se hospedarán (1 o 2). 😊`],
      media: emptyMedia,
      handoff: false,
    };
  }
  if (
    pendingDates && pendingDates.slug === ctx.context.selectedSlug &&
    dates.length === 0 &&
    guests.explicit !== null &&
    !has(msg, /catalogo|foto|imagen|ubicacion|cancel|asesor/)
  ) {
    return availabilityReply(ctx, pendingDates.checkin, pendingDates.checkout, guests.explicit);
  }
  if (ctx.context.awaitingPhotoQuote && dates.length === 2 && !has(msg, /disponib|reserv|apartar|separar/)) {
    delete ctx.context.awaitingPhotoQuote;
    const result = await runTool(ctx, "cotizar", { checkin: dates[0], checkout: dates[1] });
    return { replies: [customerToolText(result)], media: emptyMedia, handoff: Boolean(result.handoff) };
  }
  if (/\b\d{1,2}\/\d{1,2}\b/.test(text)) {
    const slashDates = [...text.matchAll(/\b(\d{1,2})\/(\d{1,2})\b/g)];
    if (slashDates.some((m) => Number(m[1]) <= 12 && Number(m[2]) <= 12)) {
      return { replies: ["Para evitar confusiones con el formato, ¿me escribes las fechas con el mes en palabras? Por ejemplo: del 10 al 13 de junio."], media: emptyMedia, handoff: false };
    }
  }
  const askAdvisor = async (motivo: string): Promise<DemoResult> => {
    await runTool(ctx, "derivar_asesor", { motivo });
    return {
      replies: ["Listo, ya derivé tu caso a un asesor de EUROCASAS, quien te escribirá por este mismo chat. 🙌"],
      media: emptyMedia,
      handoff: true,
    };
  };

  // 1. Comprobante enviado previamente esperando código EC-XXXXXX
  if (ctx.context.pendingReceiptRef && code) {
    const isAptCode = Boolean(await findApartment(code));
    if (!isAptCode) {
      const result = await runTool(ctx, "registrar_comprobante", {
        codigo: code,
        referencia: ctx.context.pendingReceiptRef,
      });
      return {
        replies: [
          result.ok
            ? `Recibí tu comprobante para la pre-reserva ${code}. Queda pendiente de validación; te confirmo por aquí en cuanto el pago sea aprobado.`
            : customerToolText(result),
        ],
        media: emptyMedia,
        handoff: Boolean(result.handoff),
      };
    }
  }

  // 2. Solicitud expresa de atención humana (evitando falsos positivos como «¿eres un agente virtual?»)
  if (
    has(
      msg,
      /asesor|humano|persona real|hablar con alguien|hablar con una persona|atencion personal|operador|con un agente/,
    )
  ) {
    return askAdvisor("solicitud expresa de atención humana");
  }

  // 3. Capacidad máxima 2 huéspedes
  if (guests.explicit !== null && guests.explicit > 2) {
    await runTool(ctx, "derivar_asesor", { motivo: `solicitud para ${guests.explicit} huéspedes (máximo 2)` });
    return {
      replies: [
        `Nuestros departamentos tienen una capacidad máxima de 2 huéspedes, así que no puedo generar una reserva automática para ${guests.explicit} personas. Ya derivé tu caso a un asesor para que evalúe alternativas y te escriba por este chat.`,
      ],
      media: emptyMedia,
      handoff: true,
    };
  }

  // 4. Confirmación de cancelación ya consultada en el turno anterior
  if (
    ctx.context.pendingCancelCode &&
    ctx.context.pendingCancelTurno !== undefined &&
    ctx.turno === ctx.context.pendingCancelTurno + 1 &&
    (!code || code === ctx.context.pendingCancelCode)
  ) {
    const pendiente = ctx.context.pendingCancelCode;
    if (affirmative) {
      const result = await runTool(ctx, "cancelar_prereserva", { codigo: pendiente, confirmado: true });
      delete ctx.context.pendingCancelCode;
      delete ctx.context.pendingCancelTurno;
      await ctx.saveContext(ctx.context);
      return {
        replies: [
          result.ok
            ? `Listo, tu pre-reserva ${pendiente} quedó cancelada. Si deseas, puedo ayudarte a buscar nuevas fechas.`
            : customerToolText(result),
        ],
        media: emptyMedia,
        handoff: Boolean(result.handoff),
      };
    }
    if (has(msg, /^no\b|no quiero|mejor no|dejalo|no cancel/)) {
      delete ctx.context.pendingCancelCode;
      delete ctx.context.pendingCancelTurno;
      await ctx.saveContext(ctx.context);
      return {
        replies: [`De acuerdo, no cancelé tu pre-reserva ${pendiente}. ¿Necesitas algo más con ella?`],
        media: emptyMedia,
        handoff: false,
      };
    }
  }

  // 5. Cancelación de pre-reserva
  if (has(msg, /\bcancel/)) {
    const targetCode = code ?? ctx.context.lastReservationCode ?? null;
    if (!targetCode) {
      return {
        replies: ["Claro, para revisar la cancelación necesito tu código de pre-reserva (formato EC-XXXXXX)."],
        media: emptyMedia,
        handoff: false,
      };
    }
    if (affirmative && ctx.context.pendingCancelCode === targetCode) {
      const result = await runTool(ctx, "cancelar_prereserva", { codigo: targetCode, confirmado: true });
      delete ctx.context.pendingCancelCode;
      delete ctx.context.pendingCancelTurno;
      await ctx.saveContext(ctx.context);
      return {
        replies: [
          result.ok
            ? `Listo, tu pre-reserva ${targetCode} quedó cancelada. Si deseas, puedo ayudarte a buscar nuevas fechas.`
            : (result.customerText ?? "No pude completar la cancelación en este momento. Un asesor revisará tu caso."),
        ],
        media: emptyMedia,
        handoff: Boolean(result.handoff),
      };
    }
    const consulta = await runTool(ctx, "consultar_reserva", { codigo: targetCode });
    if (!consulta.ok) {
      return {
        replies: [consulta.customerText ?? "No encontré una reserva asociada a tu número con ese código. ¿Puedes verificarlo?"],
        media: emptyMedia,
        handoff: false,
      };
    }
    const estado = (consulta.data as { estado?: string } | undefined)?.estado;
    if (estado !== "pendiente_pago") {
      if (estado === "revision_pago" || estado === "confirmada") {
        return askAdvisor(`cancelación de reserva ${targetCode} en estado ${estado}`);
      }
      if (estado === "rechazada") {
        return {
          replies: [`Tu solicitud ${targetCode} figura como rechazada. Si necesitas realizar otra gestión, dime y te comunico con un asesor.`],
          media: emptyMedia,
          handoff: false,
        };
      }
      return {
        replies: [`Tu pre-reserva ${targetCode} ya está ${estado === "vencida" ? "vencida" : "cancelada"}. No es necesario cancelarla.`],
        media: emptyMedia,
        handoff: false,
      };
    }
    ctx.context.pendingCancelCode = targetCode;
    ctx.context.pendingCancelTurno = ctx.turno;
    await ctx.saveContext(ctx.context);
    return {
      replies: [`Tu pre-reserva ${targetCode} está pendiente de pago y sí se puede cancelar. ¿Confirmas la cancelación?`],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 6. Consulta de reserva o estado de pago (con código explícito o usando el último del contexto)
  const codeIsApartment = code ? Boolean(await findApartment(code)) : false;
  if (
    (code && !codeIsApartment && (has(msg, /estado|reserva|pago|comprobante|codigo|mi/) || msg === normalizeText(code))) ||
    (!code &&
      ctx.context.lastReservationCode &&
      has(msg, /mi reserva|mi pre-?reserva|estado de.*reserva|como va.*(reserva|pago)|validaron|aprobaron|revisaron/))
  ) {
    const targetCode = code ?? (ctx.context.lastReservationCode as string);
    const result = await runTool(ctx, "consultar_reserva", { codigo: targetCode });
    const data = result.data as { statusText?: string } | undefined;
    return {
      replies: [data?.statusText ?? customerToolText(result)],
      media: emptyMedia,
      handoff: Boolean(result.handoff),
    };
  }

  // 7. Métodos de pago (explícito o aceptando la oferta tras crear la pre-reserva)
  if (
    (ctx.context.pendingPaymentOffer && affirmative) ||
    has(msg, /metodo.*pago|como pag|donde pag|yape|plin|cuenta|bcp|bbva|interbank|transferencia|transferi|comprobante|voucher|pagar|\bpago\b/)
  ) {
    const result = await runTool(ctx, "metodos_pago", {});
    if (!result.ok) {
      return {
        replies: ["Por el momento no tengo cuentas de pago habilitadas aquí. Ya derivé tu caso a un asesor para enviarte las instrucciones."],
        media: emptyMedia,
        handoff: true,
      };
    }
    return {
      replies: [`${customerToolText(result)}\n\nCuando realices el pago, envíame la foto o PDF del comprobante por aquí indicando tu código de pre-reserva.`],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 8. Cambio de huéspedes sobre una cotización/disponibilidad previa sin repetir fechas
  if (
    guests.explicit !== null &&
    dates.length === 0 &&
    selected &&
    ctx.context.lastQuote?.slug === selected &&
    ctx.context.lastQuote.checkin &&
    ctx.context.lastQuote.checkout &&
    !has(msg, /catalogo|foto|imagen|ubicacion/)
  ) {
    const result = await runTool(ctx, "consultar_disponibilidad", {
      checkin: ctx.context.lastQuote.checkin,
      checkout: ctx.context.lastQuote.checkout,
      huespedes: guests.explicit,
    });
    if (!result.ok) {
      return { replies: [customerToolText(result)], media: emptyMedia, handoff: Boolean(result.handoff) };
    }
    const data = result.data as { available?: boolean; noches?: number; total?: number } | undefined;
    if (data?.available === false) {
      return {
        replies: [result.customerText ?? "El departamento está ocupado para esas fechas. ¿Qué otras fechas deseas consultar?"],
        media: emptyMedia,
        handoff: false,
      };
    }
    return {
      replies: [
        `Actualicé la consulta para ${guests.explicit} huésped(es): sigue disponible (${data?.noches ?? 0} noches, total ${money(
          data?.total ?? 0,
        )}).\n\n¿Confirmas la pre-reserva? Responde «Sí, tu nombre y apellidos».`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 9. Fotografías (acepta referencia en el mismo mensaje; no confunde «ver departamento» con fotos)
  if (has(msg, /\b(foto|fotos|fotografia|fotografias|imagen|imagenes)\b/)) {
    const ref = code ?? listNumberFrom(msg, ctx.context.lastCatalog?.length ?? 0) ?? undefined;
    const result = await runTool(ctx, "enviar_fotos", ref ? { referencia: ref } : {});
    if (!result.ok) {
      return { replies: ["Primero elige un departamento del catálogo y te envío sus fotos. ¿Cuál te interesa?"], media: emptyMedia, handoff: false };
    }
    if (result.media?.length && dates.length === 2 && !has(msg, /disponib|reserv|apartar|separar/)) {
      const quote = await runTool(ctx, "cotizar", { checkin: dates[0], checkout: dates[1] });
      delete ctx.context.awaitingPhotoQuote;
      return { replies: [customerToolText(quote)], media: result.media, handoff: Boolean(quote.handoff) };
    }
    return {
      replies: [
        result.media?.length
          ? (dates.length === 2
              ? "Aquí tienes las fotografías. ¿Quieres que revise la cotización para esas fechas?"
              : "Aquí tienes las fotografías. ¿Qué te parece el departamento?")
          : "Por el momento no tengo fotografías disponibles de ese departamento, pero puedo darte todos sus detalles. ¿Te los comparto?",
      ],
      media: result.media ?? emptyMedia,
      handoff: false,
    };
  }

  // 10. Manejo de confirmación de pre-reserva pendiente (solo si el mensaje no trae nuevas fechas)
  if (dates.length === 0 && ctx.context.pendingConfirmation) {
    const pending = ctx.context.pendingConfirmation;

    if (affirmative) {
      const nombre = nameFrom(text) ?? ctx.context.draftName ?? null;
      if (!nombre) {
        ctx.context.awaitingName = true;
        await ctx.saveContext(ctx.context);
        return {
          replies: [
            "Perfecto. Para generar la pre-reserva necesito tu nombre y apellidos reales. Puedes responder: «Sí, Juan Pérez».",
          ],
          media: emptyMedia,
          handoff: false,
        };
      }
      const result = await runTool(ctx, "crear_prereserva", { confirmation_token: pending.token, nombre });
      const data = result.data as { codigo?: string; expira_en?: string } | undefined;
      if (!result.ok || !data?.codigo) {
        return {
          replies: [
            result.customerText ??
              "No pude generar la pre-reserva en este momento. No se creó ningún registro; ¿quieres que un asesor te ayude?",
          ],
          media: emptyMedia,
          handoff: Boolean(result.handoff),
        };
      }
      delete ctx.context.awaitingName;
      delete ctx.context.draftName;
      await ctx.saveContext(ctx.context);
      return {
        replies: [
          `¡Listo! Tu pre-reserva quedó registrada con el código ${data.codigo}.\n\nEs una pre-reserva, aún no es una reserva confirmada. Tienes hasta el ${humanDate(
            data.expira_en ?? "",
          )} a las ${humanTime(data.expira_en ?? "")} para realizar el pago.\n\n¿Quieres que te envíe los métodos de pago?`,
        ],
        media: emptyMedia,
        handoff: false,
      };
    }

    // Si está esperando nombre y el mensaje no es otro comando/distrito/negación, evalúa nombre
    const possibleDistrict = await districtIn(msg);
    const looksLikeOtherIntent =
      Boolean(possibleDistrict) ||
      Boolean(code) ||
      has(msg, /\b(no|cancel|catalogo|precio|cotiz|disponib|reserv|ubicacion|servicio|limpieza)\b/);
    if (ctx.context.awaitingName && !looksLikeOtherIntent) {
      const draftName = nameFrom(text);
      if (draftName) {
        ctx.context.draftName = draftName;
        ctx.context.awaitingName = false;
        await ctx.saveContext(ctx.context);
        return {
          replies: [
            `Gracias, ${draftName}. ¿Confirmas la pre-reserva con esos datos? Responde «Sí, confirmo» y la genero.`,
          ],
          media: emptyMedia,
          handoff: false,
        };
      }
    }
  }

  // Referencia explícita dentro del mensaje actual (código o número de lista)
  const inlineRef =
    (code && codeIsApartment ? code : null) ?? listNumberFrom(msg, ctx.context.lastCatalog?.length ?? 0);

  // 11. Cotización con fechas
  if (dates.length === 2 && has(msg, /precio|cotiz|cuanto|total|costo|tarifa/) && !has(msg, /disponib|reserv|apartar|separar/)) {
    const targetRef = inlineRef ?? undefined;
    if (!targetRef && !selected) {
      return {
        replies: ["Para cotizarte necesito saber qué departamento te interesa. ¿Cuál de las opciones te gustó?"],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "cotizar", {
      ...(targetRef ? { referencia: targetRef } : {}),
      checkin: dates[0] as string,
      checkout: dates[1] as string,
    });
    if (!result.ok) return { replies: [customerToolText(result)], media: emptyMedia, handoff: false };
    return {
      replies: [customerToolText(result)],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 12. Disponibilidad / intención de reservar con fechas válidas
  if (dates.length === 2) {
    const targetRef = inlineRef ?? undefined;
    if (!targetRef && !selected) {
      return {
        replies: ["Con gusto verifico esas fechas. Primero dime qué departamento del catálogo te interesa."],
        media: emptyMedia,
        handoff: false,
      };
    }
    if (!ctx.context.selectedSlug && targetRef) {
      await runTool(ctx, "ver_departamento", { referencia: targetRef });
    }
    const availabilitySlug = ctx.context.selectedSlug;
    if (guests.explicit === null) {
      if (availabilitySlug) {
        ctx.context.pendingAvailabilityDates = {
          slug: availabilitySlug,
          checkin: dates[0] as string,
          checkout: dates[1] as string,
        };
        await ctx.saveContext(ctx.context);
      }
      return {
        replies: ["📅 Ya tengo las fechas. Para verificar disponibilidad y cotizar necesito saber cuántas personas se hospedarán (1 o 2). ¿Cuántas serán? 👥"],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "consultar_disponibilidad", {
      ...(targetRef ? { referencia: targetRef } : {}),
      checkin: dates[0] as string,
      checkout: dates[1] as string,
      huespedes: guests.explicit,
    });
    const data = result.data as { available?: boolean; noches?: number; total?: number } | undefined;
    if (!result.ok) {
      return { replies: [customerToolText(result)], media: emptyMedia, handoff: Boolean(result.handoff) };
    }
    if (data?.available === false) {
      return {
        replies: [
          result.customerText ?? "El departamento está ocupado para esas fechas. ¿Qué otras fechas deseas consultar?",
        ],
        media: emptyMedia,
        handoff: false,
      };
    }
    return {
      replies: [
        `✅ ¡Buenas noticias! Las fechas están disponibles (${data?.noches ?? "varias"} noches). ¿Quieres que prepare la pre-reserva? 😊`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 13. Consulta de disponibilidad / reserva / cotización SIN fechas completas
  if (has(msg, /\b(disponib\w*|reserv\w*|apartar|separar|cotiz\w*)\b/) && !has(msg, /departamentos disponibles/)) {
    if (inlineRef) {
      await runTool(ctx, "ver_departamento", { referencia: inlineRef });
    }
    if (ctx.context.selectedSlug || inlineRef) {
      return {
        replies: [
          "Para verificar disponibilidad y darte el precio exacto, indícame tus fechas de ingreso y salida (por ejemplo: del 10 al 13 de junio) y cuántas personas se hospedarán (máximo 2).",
        ],
        media: emptyMedia,
        handoff: false,
      };
    }
    return {
      replies: [
        "Con gusto te ayudo. Primero dime qué departamento del catálogo te interesa y tus fechas de ingreso y salida.",
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 14. Preguntas específicas sobre el departamento seleccionado
  if (selected && !inlineRef) {
    const apt = await findApartment(selected);
    if (apt) {
      const specific = specificApartmentInfo(apt, msg);
      if (specific) {
        return { replies: [specific], media: emptyMedia, handoff: false };
      }
    }
  }

  // 15. Selección por código de departamento
  if (code && codeIsApartment) {
    const result = await runTool(ctx, "ver_departamento", { referencia: code });
    if (result.ok) {
      return {
        replies: [`${customerToolText(result)}\n\n¿Te envío las fotos o consultamos disponibilidad para tus fechas?`],
        media: emptyMedia,
        handoff: false,
      };
    }
  }

  // 16. Selección por número del último catálogo
  const chosenNumber = listNumberFrom(msg, ctx.context.lastCatalog?.length ?? 0);
  if (chosenNumber && !has(msg, /persona|huesped|noche|dia/)) {
    if (!ctx.context.lastCatalog?.length) {
      return {
        replies: ["Primero te muestro el catálogo para que elijas una opción válida. Escribe «catálogo» o dime qué distrito buscas."],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "ver_departamento", { referencia: chosenNumber });
    if (result.ok) {
      return {
        replies: [`${customerToolText(result)}\n\n¿Te envío las fotos o consultamos disponibilidad para tus fechas?`],
        media: emptyMedia,
        handoff: false,
      };
    }
    return {
      replies: ["Esa opción no aparece en la lista que te envié. ¿Me indicas un número válido del catálogo o el código del departamento?"],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 17. Búsqueda por distrito (incluye distritos sin departamentos registrados)
  const district = await districtIn(msg);
  if (district) {
    const result = await runTool(ctx, "buscar_catalogo", { distrito: district });
    const data = result.data as { catalog?: Array<{ n: number; nombre: string; distrito: string; codigo?: string; destacados?: string[] }> ; total?: number } | undefined;
    if (!data?.catalog?.length) {
      return {
        replies: [
          `Por el momento no encontramos departamentos disponibles para consulta en ${district}. ¿Te gustaría conocer otras alternativas en Lima?`,
        ],
        media: emptyMedia,
        handoff: false,
      };
    }
    const lines = data.catalog.map((item) => `${item.n}. ${item.codigo ? `${item.codigo} · ` : ""}${item.nombre} — ${item.distrito}${item.destacados?.length ? ` · ${item.destacados.join(" · ")}` : ""}`);
    return {
      replies: [
        `🏠 Opciones disponibles en ${district}:\n\n${lines.join("\n")}\n\n¿Cuál te gustaría conocer? Responde con el número o código. 😊`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 18. Catálogo general o saludo inicial
  if (has(msg, /catalogo|departamento|opciones|disponibles|hola|buenas|buenos dias|buenas tardes|buenas noches|informacion|info/)) {
    const result = await runTool(ctx, "buscar_catalogo", {});
    const data = result.data as { catalog?: Array<{ n: number; nombre: string; distrito: string; codigo?: string; destacados?: string[] }> } | undefined;
    if (!data?.catalog?.length) {
      return { replies: ["No hay departamentos disponibles para mostrar en este momento. ¿Quieres que te comunique con un asesor?"], media: emptyMedia, handoff: false };
    }
    const lines = data.catalog.map((item) => `${item.n}. ${item.codigo ? `${item.codigo} · ` : ""}${item.nombre} — ${item.distrito}${item.destacados?.length ? ` · ${item.destacados.join(" · ")}` : ""}`);
    const saludo = has(msg, /hola|buenas|buenos/) ? "¡Hola! 👋 Bienvenido/a a EUROCASAS.\n\n" : "🏠 ";
    return {
      replies: [
        `${saludo}Estos son nuestros departamentos disponibles:\n\n${lines.join("\n")}\n\n¿Cuál te gustaría conocer? Responde con el número o código, o dime un distrito. 😊`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  // 19. Agradecimiento o cierre cordial
  if (has(msg, /\b(gracias|muchas gracias|excelente|genial|perfecto|ok)\b/)) {
    return {
      replies: [
          selected
          ? "¡Me alegra que te guste! 😊 Si quieres, revisamos el precio o la disponibilidad para tus fechas."
          : "¡Con gusto! Si deseas ver el catálogo o consultar fechas, escríbeme por aquí.",
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  return {
    replies: [
      "Con gusto te ayudo. Puedo mostrarte el catálogo, darte detalles o fotos de un departamento, cotizar tus fechas, verificar disponibilidad o revisar una reserva. ¿Qué necesitas?",
    ],
    media: emptyMedia,
    handoff: false,
  };
}
