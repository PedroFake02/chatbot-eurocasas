import { one, query, withApartmentLock } from "../db.js";
import { config } from "../config.js";
import { checkAvailability, findApartment, findNearbyAvailableRanges, quoteStay } from "../domain/availability.js";
import { humanDate, humanTime, isStrictAffirmative, money, normalizeText, reservationCode } from "../util.js";
import type {
  Apartment,
  ConversationContext,
  Reservation,
  ReservationStatus,
  ToolMedia,
  ToolResult,
} from "../types.js";

export type ToolContext = {
  conversationId: number;
  customerId: number;
  customerPhone: string;
  customerName: string | null;
  contactName?: string | null;
  turno: number;
  lastUserText: string;
  context: ConversationContext;
  saveContext: (next: ConversationContext) => Promise<void>;
};

const statusLabel: Record<ReservationStatus, string> = {
  pendiente_pago: "pre-reserva pendiente de pago",
  revision_pago: "comprobante recibido, en revisión",
  confirmada: "reserva confirmada",
  vencida: "pre-reserva vencida",
  cancelada: "pre-reserva cancelada",
  rechazada: "solicitud rechazada",
};

async function audit(
  actor: string,
  accion: string,
  entidad: string,
  entidadId: string | number,
  payload: unknown,
): Promise<void> {
  await query(
    `INSERT INTO audit_log (actor, accion, entidad, entidad_id, payload) VALUES ($1, $2, $3, $4, $5)`,
    [actor, accion, entidad, String(entidadId), JSON.stringify(payload)],
  );
}

async function apartmentFromArgs(ctx: ToolContext, referencia?: string): Promise<Apartment | null> {
  const ref = (referencia ?? "").trim();
  if (!ref) {
    return ctx.context.selectedSlug ? findApartment(ctx.context.selectedSlug) : null;
  }
  if (/^\d{1,2}$/.test(ref)) {
    if (!ctx.context.lastCatalog?.length) return null;
    const option = ctx.context.lastCatalog.find((item) => item.n === Number(ref));
    return option ? findApartment(option.slug) : null;
  }
  const ordinalRefs: Record<string, number> = {
    primero: 1, primera: 1, primer: 1, segundo: 2, segunda: 2, tercero: 3, tercera: 3, tercer: 3,
    cuarto: 4, cuarta: 4, quinto: 5, quinta: 5, sexto: 6, sexta: 6, septimo: 7, septima: 7,
    octavo: 8, octava: 8, noveno: 9, novena: 9, decimo: 10, decima: 10, undecimo: 11,
    undecima: 11, duodecimo: 12, duodecima: 12,
  };
  const normalizedRef = normalizeText(ref).replace(/[¿?¡!,.;]/g, " ").replace(/\s+/g, " ").trim();
  const ordinalMatch = normalizedRef.match(/^(?:(?:me interesa|quiero|escojo|elijo|selecciono)\s+)?(?:(?:el|la)\s+)?(primero|primera|primer|segundo|segunda|tercero|tercera|tercer|cuarto|cuarta|quinto|quinta|sexto|sexta|septimo|septima|octavo|octava|noveno|novena|decimo|decima|undecimo|undecima|duodecimo|duodecima)(?:\s+por favor)?$/);
  if (ordinalMatch) {
    const option = ctx.context.lastCatalog?.find((item) => item.n === ordinalRefs[ordinalMatch[1] ?? ""]);
    if (option) return findApartment(option.slug);
  }
  return findApartment(ref);
}

async function saveSelected(ctx: ToolContext, apartment: Apartment): Promise<void> {
  if (ctx.context.selectedSlug && ctx.context.selectedSlug !== apartment.slug) {
    delete ctx.context.pendingConfirmation;
    delete ctx.context.lastQuote;
    delete ctx.context.pendingAvailabilityDates;
    delete ctx.context.pendingAvailabilityAlternative;
    delete ctx.context.awaitingPhotoQuote;
  }
  delete ctx.context.pendingPaymentOffer;
  ctx.context.selectedSlug = apartment.slug;
  await ctx.saveContext(ctx.context);
}

const NO_SELECTION =
  "Todavía no hay un departamento seleccionado. Pide al cliente que elija una opción del catálogo o un código (por ejemplo EC-LIN-606).";

const VALID_GUEST_NAME = /^[\p{L}][\p{L}'’.-]+(?:\s+[\p{L}][\p{L}'’.-]+)+$/u;

/** Prefiere el texto de la columna DATE; si solo hay Date, lo normaliza a AAAA-MM-DD. */
function dayText(text: string | undefined, value: string | Date): string {
  if (typeof text === "string" && /^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  if (value instanceof Date) {
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(
      value.getDate(),
    ).padStart(2, "0")}`;
  }
  return value;
}

function detailLines(apartment: Apartment, lastUserText: string): string {
  const parts = [
    `🏠 *${apartment.nombre}* · ${apartment.codigo} · ${apartment.distrito}`,
    apartment.descripcion ? `✨ ${apartment.descripcion}` : "",
    `👥 Hasta ${apartment.capacidad} huéspedes${apartment.habitaciones ? ` · 🛏️ ${apartment.habitaciones} habitación(es)` : ""}${apartment.camas ? ` · ${apartment.camas} cama(s)` : ""}${apartment.banos ? ` · 🚿 ${apartment.banos} baño(s)` : ""}`,
    apartment.amenidades.length ? `🌟 ${apartment.amenidades.slice(0, 7).join(" · ")}` : "",
    apartment.referencia ? `📍 ${apartment.referencia}` : "",
    apartment.mapa_url ? `🗺️ Ubicación en Google Maps: ${apartment.mapa_url}` : "",
    /precio|cuesta|tarifa|costo|limpieza/i.test(lastUserText)
      ? `Precio referencial: ${money(apartment.precio_base, apartment.moneda)} por noche`
      : "",
    /limpieza/i.test(lastUserText) && Number(apartment.limpieza) > 0
      ? `Limpieza: ${money(apartment.limpieza, apartment.moneda)} por estadía`
      : "",
    `🌙 Estadía mínima: ${apartment.estadia_minima} noche(s)`,
  ];
  return parts.filter(Boolean).join("\n");
}

function catalogHighlights(apartment: Apartment): string[] {
  const features = apartment.amenidades.join(" ").toLocaleLowerCase("es");
  const labels: Array<[RegExp, string]> = [
    [/piscina/, "piscina"],
    [/cochera|estacionamiento/, "cochera"],
    [/balc[oó]n/, "balcón"],
    [/gimnasio/, "gimnasio"],
    [/terraza/, "terraza"],
  ];
  return labels.filter(([pattern]) => pattern.test(features)).slice(0, 2).map(([, label]) => label);
}

function explicitGuestCount(text: string): number | null {
  const normalized = normalizeText(text);
  const combo = normalized.match(/(?<![-\d])(\d+)\s*(?:adultos?|personas?|huespedes?)\s*(?:y|\+|con)\s*(?<![-\d])(\d+)\s*(?:ninos?|menores?|bebes?|adultos?|personas?|huespedes?)/);
  if (combo) return Number(combo[1]) + Number(combo[2]);
  const unit = normalized.match(/(?<![-\d])(\d+)\s*(?:huesped(?:es)?|personas?|adultos?|ninos?|menores?|bebes?|invitados?)\b/);
  if (unit) return Number(unit[1]);
  const words: Record<string, number> = { uno: 1, una: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5 };
  const wordUnit = normalized.match(/\b(uno|una|un|dos|tres|cuatro|cinco)\s+(?:huesped(?:es)?|personas?|adultos?|ninos?|menores?|bebes?|invitados?)\b/);
  if (wordUnit) return words[wordUnit[1] ?? ""] ?? null;
  const prefix = normalized.match(/\b(?:somos|vamos|iremos|para)\s+(?<![-\d])(\d+)\b(?!\s*(?:de|del|al|noches?|dias?|soles?|\/|-))/);
  if (prefix) return Number(prefix[1]);
  const wordPrefix = normalized.match(/\b(?:somos|vamos|iremos|para)\s+(uno|una|un|dos|tres|cuatro|cinco)\b(?!\s*(?:de|del|al|noches?|dias?))/);
  return wordPrefix ? words[wordPrefix[1] ?? ""] ?? null : null;
}

async function expireIfNeeded<T extends Reservation>(reservation: T): Promise<T> {
  if (reservation.estado === "pendiente_pago" && Date.parse(reservation.expira_en) < Date.now()) {
    const updated = await one<T>(
      `UPDATE reservations
          SET estado = 'vencida', motivo_estado = 'plazo de pago vencido', actualizado_en = now()
        WHERE id = $1 AND estado = 'pendiente_pago'
        RETURNING *, checkin::text AS checkin_txt, checkout::text AS checkout_txt`,
      [reservation.id],
    );
    return updated ?? reservation;
  }
  return reservation;
}

async function createHandoff(
  ctx: ToolContext,
  motivo: string,
  resumen: string,
  pausarBot = true,
): Promise<void> {
  const existing = await one<{ id: number }>(
    `SELECT id FROM handoffs
      WHERE conversation_id = $1 AND estado = 'abierto' AND motivo = $2
        AND creado_en > now() - interval '5 minutes'
      LIMIT 1`,
    [ctx.conversationId, motivo],
  );
  if (!existing) {
    await query(`INSERT INTO handoffs (conversation_id, motivo, resumen) VALUES ($1, $2, $3)`, [
      ctx.conversationId,
      motivo,
      resumen,
    ]);
  }
  if (pausarBot) {
    await query(`UPDATE conversations SET estado = 'humano' WHERE id = $1`, [ctx.conversationId]);
  }
  await audit(`cliente:${ctx.customerPhone}`, "derivar_asesor", "conversation", ctx.conversationId, { motivo });
}

function handoffSummary(ctx: ToolContext, extra = ""): string {
  return [
    extra,
    `Cliente: ${ctx.customerName ?? "sin nombre"} — ${ctx.customerPhone}`,
    ctx.context.selectedSlug ? `Departamento: ${ctx.context.selectedSlug}` : "",
    ctx.context.lastQuote
      ? `Fechas: ${ctx.context.lastQuote.checkin} a ${ctx.context.lastQuote.checkout} (${ctx.context.lastQuote.huespedes} huéspedes)`
      : "",
    ctx.context.lastReservationCode ? `Reserva: ${ctx.context.lastReservationCode}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

/* 1. Catálogo -------------------------------------------------------------- */
export async function buscarCatalogo(
  ctx: ToolContext,
  args: { distrito?: string; huespedes?: number },
): Promise<ToolResult> {
  if (args.huespedes !== undefined && Number(args.huespedes) > 2) {
    const guests = Number(args.huespedes);
    await createHandoff(
      ctx,
      "capacidad_excedida",
      handoffSummary(ctx, `Cliente solicitó catálogo para ${guests} huéspedes (máximo 2).`),
    );
    return {
      ok: false,
      handoff: true,
      text: `La capacidad máxima de nuestros departamentos es de 2 huéspedes, así que no podemos gestionar automáticamente una solicitud para ${guests} personas. Informa el límite y comunica que un asesor humano revisará alternativas.`,
      customerText: `Nuestros departamentos tienen una capacidad máxima de 2 huéspedes, así que no puedo generar una reserva automática para ${guests} personas. Ya derivé tu caso a un asesor para que evalúe alternativas y te escriba por este chat.`,
    };
  }

  const params: unknown[] = [];
  const conditions = ["activo = TRUE"];
  if (args.huespedes && Number(args.huespedes) >= 1) {
    params.push(Number(args.huespedes));
    conditions.push(`capacidad >= $${params.length}`);
  }
  const allRows = await query<Apartment>(
    `SELECT * FROM apartments WHERE ${conditions.join(" AND ")} ORDER BY precio_base, nombre`,
    params,
  );
  const districtQuery = args.distrito ? normalizeText(args.distrito) : "";
  const rows = (
    districtQuery
      ? allRows.filter((apt) => normalizeText(apt.distrito).includes(districtQuery))
      : allRows
  ).slice(0, 12);

  if (rows.length === 0) {
    return {
      ok: true,
      text: `No hay departamentos activos para mostrar${args.distrito ? ` en ${args.distrito}` : ""}. No inventes alternativas: informa que no encontraste departamentos en ese distrito y ofrece consultar el catálogo general o derivar a un asesor.`,
      data: { total: 0 },
    };
  }

  delete ctx.context.pendingPaymentOffer;
  const catalog = rows.map((apartment, index) => ({
    n: index + 1,
    slug: apartment.slug,
    nombre: apartment.nombre,
    distrito: apartment.distrito,
    codigo: apartment.codigo,
    destacados: catalogHighlights(apartment),
  }));
  ctx.context.lastCatalog = catalog;
  await ctx.saveContext(ctx.context);

  const lines = rows.map((apartment, index) => {
    const highlights = catalogHighlights(apartment);
    return `${index + 1}. ${apartment.codigo} · ${apartment.nombre} — ${apartment.distrito}${highlights.length ? ` · ${highlights.join(" · ")}` : ""}`;
  });

  return {
    ok: true,
    text: `Catálogo vigente (usa estos números para la selección del cliente):\n${lines.join("\n")}`,
    data: { catalog },
  };
}

/* 2. Ficha ----------------------------------------------------------------- */
export async function verDepartamento(ctx: ToolContext, args: { referencia?: string }): Promise<ToolResult> {
  const apartment = await apartmentFromArgs(ctx, args.referencia);
  if (!apartment) {
    return {
      ok: false,
      text: "No se encontró un departamento activo con esa referencia. Pide un código válido del último catálogo mostrado.",
    };
  }
  await saveSelected(ctx, apartment);
  return {
    ok: true,
    text: detailLines(apartment, ctx.lastUserText),
    data: { slug: apartment.slug, codigo: apartment.codigo, mapa_url: apartment.mapa_url },
  };
}

/* 3. Fotografías ----------------------------------------------------------- */
export async function enviarFotos(ctx: ToolContext, args: { referencia?: string }): Promise<ToolResult> {
  const apartment = await apartmentFromArgs(ctx, args.referencia);
  if (!apartment) return { ok: false, text: NO_SELECTION };

  const photos = await query<{ url: string; descripcion: string | null }>(
    `SELECT url, descripcion FROM apartment_photos WHERE apartment_id = $1 ORDER BY orden, id`,
    [apartment.id],
  );
  await saveSelected(ctx, apartment);

  const normalizedRequest = normalizeText(ctx.lastUserText);
  const suppliedDateRange =
    /\b\d{4}-\d{2}-\d{2}\b.*\b\d{4}-\d{2}-\d{2}\b/.test(normalizedRequest) ||
    /\b\d{1,2}\s*(?:al|hasta|y|-|a)\s*\d{1,2}\s*(?:de\s+)?(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|setiembre|septiembre|octubre|noviembre|diciembre)\b/.test(normalizedRequest) ||
    /\b\d{1,2}[/-]\d{1,2}\b.*\b\d{1,2}[/-]\d{1,2}\b/.test(normalizedRequest);
  if (photos.length > 0 && !suppliedDateRange) {
    ctx.context.awaitingPhotoQuote = true;
    await ctx.saveContext(ctx.context);
  }

  if (photos.length === 0) {
    return {
      ok: true,
      text: `No hay fotografías registradas de ${apartment.nombre}. Informa que no hay imágenes disponibles por el momento y ofrece continuar con la información del departamento. No envíes enlaces inventados.`,
      data: { enviadas: 0 },
    };
  }

  const media: ToolMedia[] = photos.map((photo, index) => ({
    url: photo.url,
    caption: "",
  }));

  return {
    ok: true,
    text: `Se enviarán ${media.length} fotografía(s) de ${apartment.nombre} en orden, antes de tu mensaje. Luego cierra con información comercial breve y una pregunta.`,
    media,
    data: { enviadas: media.length },
  };
}

/* 4. Cotización ------------------------------------------------------------ */
export async function cotizar(
  ctx: ToolContext,
  args: { referencia?: string; checkin: string; checkout: string },
): Promise<ToolResult> {
  const apartment = await apartmentFromArgs(ctx, args.referencia);
  if (!apartment) return { ok: false, text: NO_SELECTION };

  if (ctx.context.selectedSlug !== apartment.slug) await saveSelected(ctx, apartment);
  delete ctx.context.awaitingPhotoQuote;
  delete ctx.context.pendingConfirmation;
  delete ctx.context.pendingPaymentOffer;

  const quote = await quoteStay(apartment, args.checkin, args.checkout);
  if ("error" in quote) {
    await ctx.saveContext(ctx.context);
    return { ok: false, text: quote.error, customerText: `⚠️ ${quote.error} Si quieres, revisamos otras fechas.` };
  }

  ctx.context.selectedSlug = apartment.slug;
  ctx.context.lastQuote = {
    slug: apartment.slug,
    checkin: quote.checkin,
    checkout: quote.checkout,
    huespedes: 0,
    noches: quote.noches,
    precioNoche: quote.precioNoche,
    limpieza: quote.limpieza,
    total: quote.total,
    turno: ctx.turno,
  };
  await ctx.saveContext(ctx.context);

  const customerText = [
    `🧾 *Cotización · ${apartment.nombre} (${apartment.codigo})*`,
    `📅 Ingreso: ${humanDate(quote.checkin)}`,
    `📅 Salida: ${humanDate(quote.checkout)}`,
    `🌙 Estadía: ${quote.noches} noches`,
    `💵 Tarifa: ${money(quote.precioNoche, apartment.moneda)} por noche · subtotal ${money(quote.subtotalNoches, apartment.moneda)}`,
    quote.limpieza > 0 ? `🧹 Limpieza: ${money(quote.limpieza, apartment.moneda)}` : "",
    `💰 *Total: ${money(quote.total, apartment.moneda)}*`,
    "",
    "✨ Cotización sujeta a disponibilidad. ¿Quieres que verifique estas fechas para tu reserva?",
  ].filter(Boolean).join("\n");
  return { ok: true, text: customerText, customerText, data: quote };
}

/* 5. Disponibilidad -------------------------------------------------------- */
export async function consultarDisponibilidad(
  ctx: ToolContext,
  args: { referencia?: string; checkin: string; checkout: string; huespedes: number },
): Promise<ToolResult> {
  const apartment = await apartmentFromArgs(ctx, args.referencia);
  if (!apartment) return { ok: false, text: NO_SELECTION };

  if (ctx.context.selectedSlug !== apartment.slug) await saveSelected(ctx, apartment);
  delete ctx.context.pendingConfirmation;
  delete ctx.context.pendingPaymentOffer;

  const guests = Number(args.huespedes);
  if (!Number.isInteger(guests) || guests < 1) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(args.checkin) && /^\d{4}-\d{2}-\d{2}$/.test(args.checkout)) {
      ctx.context.pendingAvailabilityDates = { slug: apartment.slug, checkin: args.checkin, checkout: args.checkout };
    }
    await ctx.saveContext(ctx.context);
    return { ok: false, text: "Indica la cantidad de huéspedes (1 o 2).", customerText: "Para revisar la disponibilidad necesito la cantidad de huéspedes (1 o 2). ¿Cuántas personas se hospedarán?" };
  }
  const directlySpecifiedGuests = explicitGuestCount(ctx.lastUserText);
  const pendingDates = ctx.context.pendingAvailabilityDates;
  const bareGuestResponse = normalizeText(ctx.lastUserText).replace(/^solo\s+/, "").trim();
  const repliedWithBareCount = pendingDates?.slug === apartment.slug
    ? ({ "1": 1, uno: 1, una: 1, un: 1, "2": 2, dos: 2 } as Record<string, number>)[bareGuestResponse] ?? null
    : null;
  const pendingAlternative = ctx.context.pendingAvailabilityAlternative;
  const alternativeConfirmed = pendingAlternative?.slug === apartment.slug &&
    pendingAlternative.huespedes === guests &&
    pendingAlternative.options.some((option) => option.checkin === args.checkin && option.checkout === args.checkout) &&
    (isStrictAffirmative(ctx.lastUserText) || /\b(antes|previa|anterior|despues|posterior|siguiente)\b/.test(normalizeText(ctx.lastUserText)));
  const explicitlySpecified = directlySpecifiedGuests ?? repliedWithBareCount ?? (alternativeConfirmed ? guests : null);
  if (explicitlySpecified === null || explicitlySpecified !== guests) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(args.checkin) && /^\d{4}-\d{2}-\d{2}$/.test(args.checkout)) {
      ctx.context.pendingAvailabilityDates = { slug: apartment.slug, checkin: args.checkin, checkout: args.checkout };
      await ctx.saveContext(ctx.context);
    }
    return {
      ok: false,
      text: "No verifiques disponibilidad hasta que el cliente indique expresamente cuántas personas se hospedarán. No deduzcas ni uses un valor predeterminado.",
      customerText: "Ya tengo las fechas. Para verificar el calendario, ¿cuántas personas se hospedarán? (1 o 2)",
      data: { awaitingGuests: true },
    };
  }
  delete ctx.context.pendingAvailabilityDates;
  if (guests > apartment.capacidad || guests > 2) {
    await ctx.saveContext(ctx.context);
    await createHandoff(
      ctx,
      "capacidad_excedida",
      handoffSummary(
        ctx,
        `Cliente solicitó ${apartment.codigo} del ${args.checkin} al ${args.checkout} para ${guests} huéspedes (máximo ${Math.min(2, apartment.capacidad)}).`,
      ),
    );
    return {
      ok: false,
      handoff: true,
      text: `La capacidad máxima de ${apartment.nombre} es de ${Math.min(2, apartment.capacidad)} huéspedes. No continúes con la reserva automática: informa el límite y comunica que ya se derivó a un asesor para evaluar alternativas.`,
      customerText: `Nuestros departamentos tienen una capacidad máxima de ${Math.min(2, apartment.capacidad)} huéspedes, así que no puedo generar una reserva automática para ${guests} personas. Ya derivé tu caso a un asesor para que evalúe alternativas y te escriba por este chat.`,
    };
  }

  const quote = await quoteStay(apartment, args.checkin, args.checkout);
  if ("error" in quote) {
    await ctx.saveContext(ctx.context);
    return { ok: false, text: quote.error };
  }

  const availability = await checkAvailability(apartment, args.checkin, args.checkout, guests);
  if (!availability.verified) {
    await ctx.saveContext(ctx.context);
    await createHandoff(
      ctx,
      "disponibilidad_no_verificable",
      handoffSummary(
        ctx,
        `No se pudo verificar disponibilidad de ${apartment.codigo} (${args.checkin} a ${args.checkout}): ${availability.reason ?? "calendario inaccesible"}.`,
      ),
      false,
    );
    const customerReason = availability.reason?.startsWith("No hay calendarios externos")
      ? "este departamento no tiene un calendario externo conectado"
      : `el calendario de ${apartment.nombre} no se ha actualizado correctamente`;
    return {
      ok: false,
      handoff: true,
      text: `No fue posible verificar la disponibilidad (${availability.reason ?? "calendarios no disponibles"}). No afirmes que está disponible: informa que no se pudo confirmar y que un asesor te atenderá.`,
      customerText: `⚠️ No pude confirmar esas fechas porque ${customerReason}. No marcaré la reserva como disponible. Ya derivé la consulta a un asesor para que la valide y te escriba por este chat.`,
      data: availability,
    };
  }
  if (!availability.available) {
    const alternatives = await findNearbyAvailableRanges(apartment, args.checkin, args.checkout, guests);
    const suggestions = alternatives.map(
      (range) =>
        `${range.relation === "antes" ? "Antes" : "Después"}: ingreso ${humanDate(range.checkin)} y salida ${humanDate(range.checkout)}.`,
    );
    const customerText = [
      `📅 El departamento está ocupado del ${humanDate(args.checkin)} al ${humanDate(args.checkout)}.`,
      suggestions.length
        ? `✨ Fechas libres cercanas para ${quote.noches} noches:\n${suggestions.map((suggestion) => `• ${suggestion}`).join("\n")}`
        : "No encontré otras fechas cercanas que pueda verificar.",
      "¿Cuál opción prefieres? 😊",
    ].join("\n\n");
    ctx.context.pendingAvailabilityAlternative = alternatives.length
      ? { slug: apartment.slug, huespedes: guests, options: alternatives }
      : undefined;
    await ctx.saveContext(ctx.context);
    return {
      ok: true,
      text: `Fechas ocupadas (${availability.reason ?? "calendario consolidado"}). No continúes con una pre-reserva. Alternativas de calendario verificadas:\n${suggestions.join("\n")}`,
      customerText,
      data: { ...availability, alternatives },
    };
  }

  const token = `conf_${Math.random().toString(36).slice(2, 10)}`;
  delete ctx.context.pendingAvailabilityAlternative;
  delete ctx.context.pendingAvailabilityDates;
  ctx.context.pendingConfirmation = {
    token,
    slug: apartment.slug,
    checkin: quote.checkin,
    checkout: quote.checkout,
    huespedes: guests,
    noches: quote.noches,
    total: quote.total,
    creadoEn: new Date().toISOString(),
    turno: ctx.turno,
  };
  ctx.context.lastQuote = {
    slug: apartment.slug,
    checkin: quote.checkin,
    checkout: quote.checkout,
    huespedes: guests,
    noches: quote.noches,
    precioNoche: quote.precioNoche,
    limpieza: quote.limpieza,
    total: quote.total,
    turno: ctx.turno,
  };
  await ctx.saveContext(ctx.context);

  const lines = [
    `✅ *Fechas disponibles · ${apartment.codigo}*`,
    `📅 Ingreso: ${humanDate(quote.checkin)}`,
    `📅 Salida: ${humanDate(quote.checkout)}`,
    `🌙 ${quote.noches} noches · 👥 ${guests} huésped(es)`,
    quote.limpieza > 0 ? `🧹 Limpieza: ${money(quote.limpieza, apartment.moneda)}` : "",
    `💰 *Total: ${money(quote.total, apartment.moneda)}*`,
    `⏳ Plazo para pagar después de crear la pre-reserva: ${config.paymentHoldHours} horas.`,
    "",
    `Antes de generar la pre-reserva presenta este resumen y pide confirmación expresa (junto con nombre y apellidos si aún no los dio). Si el cliente confirma inequívocamente, llama crear_prereserva con confirmation_token="${token}" y su nombre completo. Una pregunta o un mensaje ambiguo no son confirmación.`,
  ].filter(Boolean);
  const customerText = [
    `✅ *Fechas disponibles · ${apartment.codigo}*`,
    `📅 ${humanDate(quote.checkin)} al ${humanDate(quote.checkout)} · ${quote.noches} noches`,
    `👥 ${guests} huésped(es) · 💰 *Total: ${money(quote.total, apartment.moneda)}*`,
    quote.limpieza > 0 ? `🧹 Limpieza incluida: ${money(quote.limpieza, apartment.moneda)}` : "",
    "¿Confirmas que prepare la pre-reserva?",
  ].filter(Boolean).join("\n");
  return { ok: true, text: lines.join("\n"), customerText, data: { ...quote, token, sources: availability.sources } };
}

/* 6. Pre-reserva ----------------------------------------------------------- */
export async function crearPrereserva(
  ctx: ToolContext,
  args: { confirmation_token: string; nombre: string },
): Promise<ToolResult> {
  const pending = ctx.context.pendingConfirmation;
  if (!pending) {
    return {
      ok: false,
      text: "No hay una verificación de disponibilidad pendiente. Vuelve a consultar disponibilidad y presenta el resumen antes de pedir confirmación.",
    };
  }
  if (pending.token !== args.confirmation_token) {
    return {
      ok: false,
      text: "La confirmación no corresponde a la última cotización verificada. Vuelve a presentar el resumen.",
    };
  }
  if (pending.turno >= ctx.turno) {
    return {
      ok: false,
      text: "La confirmación debe ser posterior al resumen. Pide al cliente que confirme explícitamente el resumen enviado.",
    };
  }
  if ((Date.now() - Date.parse(pending.creadoEn)) / 60_000 > config.confirmationTtlMinutes) {
    delete ctx.context.pendingConfirmation;
    await ctx.saveContext(ctx.context);
    return { ok: false, text: "La verificación de disponibilidad caducó. Vuelve a consultarla antes de generar la pre-reserva." };
  }
  if (!isStrictAffirmative(ctx.lastUserText)) {
    return {
      ok: false,
      text: "El último mensaje del cliente no es una confirmación inequívoca. No generes la pre-reserva: pide confirmación expresa.",
    };
  }

  const nombre = (args.nombre ?? "").replace(/\s+/g, " ").trim();
  if (nombre.length < 5 || !VALID_GUEST_NAME.test(nombre)) {
    return { ok: false, text: "Falta el nombre y apellidos reales del cliente. Pídelos antes de generar la pre-reserva." };
  }

  const apartment = await findApartment(pending.slug);
  if (!apartment || !apartment.activo) {
    delete ctx.context.pendingConfirmation;
    await ctx.saveContext(ctx.context);
    return { ok: false, text: "El departamento ya no está activo para gestión automática. Ofrece derivar a un asesor." };
  }

  const quote = await quoteStay(apartment, pending.checkin, pending.checkout);
  if ("error" in quote) return { ok: false, text: quote.error };

  const outcome = await withApartmentLock(apartment.id, async (txQuery) => {
    const availability = await checkAvailability(apartment, pending.checkin, pending.checkout, pending.huespedes, txQuery);
    if (!availability.verified || !availability.available) {
      return { kind: "unavailable" as const, availability };
    }

    const expires = new Date(Date.now() + config.paymentHoldHours * 3_600_000);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const codigo = reservationCode();
      try {
        const rows = await txQuery<Reservation & { checkin_txt: string; checkout_txt: string }>(
          `INSERT INTO reservations
             (codigo, apartment_id, customer_id, conversation_id, huesped_nombre, checkin, checkout,
              huespedes, noches, precio_noche, limpieza, total, moneda, estado, expira_en)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pendiente_pago',$14)
           RETURNING *, checkin::text AS checkin_txt, checkout::text AS checkout_txt`,
          [
            codigo,
            apartment.id,
            ctx.customerId,
            ctx.conversationId,
            nombre,
            quote.checkin,
            quote.checkout,
            pending.huespedes,
            quote.noches,
            quote.precioNoche,
            quote.limpieza,
            quote.total,
            apartment.moneda,
            expires.toISOString(),
          ],
        );
        if (!rows[0]) throw new Error("sin fila devuelta");
        return { kind: "created" as const, reservation: rows[0] };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!/duplicate|unique|23505/i.test(message)) {
          return { kind: "error" as const };
        }
      }
    }
    return { kind: "error" as const };
  });

  if (outcome.kind === "unavailable") {
    delete ctx.context.pendingConfirmation;
    await ctx.saveContext(ctx.context);
    await createHandoff(
      ctx,
      "disponibilidad_cambio_al_reservar",
      handoffSummary(ctx, `Disponibilidad cambió antes de crear pre-reserva para ${apartment.codigo}.`),
    );
    return {
      ok: false,
      handoff: true,
      text: "La disponibilidad cambió o no pudo verificarse al intentar registrar la pre-reserva. No se creó ningún registro: informa el inconveniente y comunica que un asesor te ayudará.",
      customerText:
        "La disponibilidad de esas fechas acaba de cambiar y no pude completar la pre-reserva. No se generó ningún cobro ni registro; ya derivé tu caso a un asesor para ayudarte.",
    };
  }
  if (outcome.kind === "error") {
    return {
      ok: false,
      text: "No se pudo registrar la pre-reserva. No inventes un código: ofrece reintentar o derivar a un asesor.",
    };
  }

  const { reservation } = outcome;
  delete ctx.context.pendingConfirmation;
  ctx.context.lastReservationCode = reservation.codigo;
  ctx.context.pendingPaymentOffer = true;
  await ctx.saveContext(ctx.context);
  await audit(`cliente:${ctx.customerPhone}`, "crear_prereserva", "reservation", reservation.id, {
    codigo: reservation.codigo,
    total: reservation.total,
  });

  return {
    ok: true,
    text: [
      `Pre-reserva registrada: ${reservation.codigo} (estado: pendiente de pago)`,
      `Departamento: ${apartment.nombre} (${apartment.codigo})`,
      `Ingreso: ${humanDate(dayText(reservation.checkin_txt, reservation.checkin))}`,
      `Salida: ${humanDate(dayText(reservation.checkout_txt, reservation.checkout))}`,
      `Huéspedes: ${reservation.huespedes}`,
      `Total: ${money(reservation.total, reservation.moneda)}`,
      `Pagar antes de: ${humanDate(reservation.expira_en)} ${humanTime(reservation.expira_en)} (${config.paymentHoldHours} h)`,
      "",
      "Informa que es una PRE-RESERVA (aún no es una reserva confirmada), que tiene plazo limitado para pagar y pregunta si desea conocer los métodos de pago.",
    ].join("\n"),
    customerText: `🎉 *Pre-reserva registrada: ${reservation.codigo}*\n🏠 ${apartment.nombre} (${apartment.codigo})\n📅 ${humanDate(dayText(reservation.checkin_txt, reservation.checkin))} al ${humanDate(dayText(reservation.checkout_txt, reservation.checkout))}\n👥 ${reservation.huespedes} huésped(es) · 💰 ${money(reservation.total, reservation.moneda)}\n⏳ Paga antes del ${humanDate(reservation.expira_en)} a las ${humanTime(reservation.expira_en)}.\n\nEs una pre-reserva, todavía no está confirmada. ¿Te envío los métodos de pago? 😊`,
    data: { codigo: reservation.codigo, total: reservation.total, expira_en: reservation.expira_en },
  };
}

/* 7. Consulta de reserva --------------------------------------------------- */
export async function consultarReserva(ctx: ToolContext, args: { codigo?: string }): Promise<ToolResult> {
  const codigo = (args.codigo ?? ctx.context.lastReservationCode ?? "").trim().toUpperCase();
  if (!codigo)
    return {
      ok: false,
      text: "Pide el código de la pre-reserva (formato EC-XXXXXX).",
      customerText: "¿Me compartes tu código de pre-reserva (formato EC-XXXXXX)?",
    };

  let reservation = await one<Reservation & { checkin_txt?: string; checkout_txt?: string }>(
    `SELECT r.*, r.checkin::text AS checkin_txt, r.checkout::text AS checkout_txt
       FROM reservations r WHERE upper(r.codigo) = $1 AND r.customer_id = $2`,
    [codigo, ctx.customerId],
  );
  if (!reservation) {
    return {
      ok: false,
      text: "No se encontró una reserva asociada a tu número con ese código. No inventes estados: pide verificar el código y ofrece atención de un asesor si el problema continúa.",
      customerText:
        "No encontré una reserva asociada a tu número con ese código. ¿Puedes verificarlo? Si el problema continúa, te paso con un asesor.",
    };
  }
  reservation = await expireIfNeeded(reservation);
  delete ctx.context.pendingPaymentOffer;
  ctx.context.lastReservationCode = reservation.codigo;
  await ctx.saveContext(ctx.context);

  const apartment = await one<{ nombre: string; codigo: string }>(
    `SELECT nombre, codigo FROM apartments WHERE id = $1`,
    [reservation.apartment_id],
  );

  const base = [
    `Código: ${reservation.codigo}`,
    `Estado: ${statusLabel[reservation.estado]}`,
    apartment ? `Departamento: ${apartment.nombre} (${apartment.codigo})` : "",
    `Ingreso: ${humanDate(dayText(reservation.checkin_txt, reservation.checkin))} — Salida: ${humanDate(
      dayText(reservation.checkout_txt, reservation.checkout),
    )}`,
    `Huéspedes: ${reservation.huespedes}`,
    `Total: ${money(reservation.total, reservation.moneda)}`,
  ].filter(Boolean);

  let hint = "";
  if (reservation.estado === "pendiente_pago") {
    hint = `Pago pendiente. Plazo: ${humanDate(reservation.expira_en)} ${humanTime(reservation.expira_en)}.`;
  } else if (reservation.estado === "revision_pago") {
    hint = "El comprobante fue recibido y está pendiente de validación.";
  } else if (reservation.estado === "confirmada") {
    hint = "Pago validado: la reserva está confirmada.";
  } else if (reservation.estado === "vencida") {
    hint = "El plazo de pago terminó: la pre-reserva venció y no está vigente.";
  } else if (reservation.estado === "cancelada") {
    hint = "La pre-reserva fue cancelada.";
  } else {
    hint = `Motivo: ${reservation.motivo_estado ?? "no registrado"}. Si necesitas otra gestión, puedo derivarte con un asesor.`;
  }
  const statusText = [...base, hint].join("\n");

  return {
    ok: true,
    text: `${statusText}\n\nNo inventes estados ni fechas distintas a estas.`,
    customerText: statusText,
    data: { codigo: reservation.codigo, estado: reservation.estado, statusText },
  };
}

/* 8. Cancelación ----------------------------------------------------------- */
export async function cancelarPrereserva(
  ctx: ToolContext,
  args: { codigo?: string; confirmado?: boolean },
): Promise<ToolResult> {
  const codigo = (args.codigo ?? ctx.context.lastReservationCode ?? "").trim().toUpperCase();
  if (!codigo) {
    return {
      ok: false,
      text: "Pide el código de la pre-reserva (formato EC-XXXXXX) antes de cancelar.",
      customerText: "Para revisar la cancelación necesito tu código de pre-reserva (formato EC-XXXXXX).",
    };
  }
  let reservation = await one<Reservation>(
    `SELECT * FROM reservations WHERE upper(codigo) = $1 AND customer_id = $2`,
    [codigo, ctx.customerId],
  );
  if (!reservation) {
    return {
      ok: false,
      text: "No se encontró el código asociado a este cliente. Pide verificarlo antes de cualquier cambio.",
      customerText: "No encontré una reserva asociada a tu número con ese código. ¿Puedes verificarlo?",
    };
  }
  reservation = await expireIfNeeded(reservation);

  if (reservation.estado === "revision_pago" || reservation.estado === "confirmada") {
    await createHandoff(
      ctx,
      "cancelacion_requiere_asesor",
      handoffSummary(ctx, `Cliente solicita cancelar ${reservation.codigo} en estado ${reservation.estado}.`),
    );
    return {
      ok: false,
      handoff: true,
      text: `No canceles automáticamente: la reserva ${reservation.codigo} está en estado ${reservation.estado}. Informa que un asesor revisará las condiciones aplicables y deriva el caso.`,
      customerText: `La pre-reserva ${reservation.codigo} está en estado ${statusLabel[reservation.estado] ?? reservation.estado}. Un asesor revisará las condiciones aplicables y te escribirá por este chat.`,
    };
  }
  if (reservation.estado !== "pendiente_pago") {
    const label = statusLabel[reservation.estado] ?? reservation.estado;
    return {
      ok: true,
      text: `La pre-reserva ${reservation.codigo} ya está en estado ${reservation.estado}. Informa el estado real; no la reactives.`,
      customerText:
        reservation.estado === "rechazada"
          ? `Tu solicitud ${reservation.codigo} figura como ${label}${reservation.motivo_estado ? ` (${reservation.motivo_estado})` : ""}. Si necesitas hacer una nueva consulta o hablar con un asesor, dime.`
          : `Tu pre-reserva ${reservation.codigo} ya figura como ${label}. No es necesario cancelarla.`,
    };
  }
  if (!args.confirmado) {
    return {
      ok: false,
      text: `Antes de cancelar ${reservation.codigo} pide confirmación expresa al cliente y vuelve a llamar con confirmado=true.`,
      customerText: `Para cancelar la pre-reserva ${reservation.codigo} necesito que me lo confirmes. ¿Confirmas la cancelación?`,
    };
  }
  if (!isStrictAffirmative(ctx.lastUserText)) {
    return {
      ok: false,
      text: "El último mensaje no confirma la cancelación de forma inequívoca. Pide confirmación expresa.",
      customerText: `¿Confirmas que quieres cancelar la pre-reserva ${codigo}? Responde «Sí, confirmo».`,
    };
  }

  const updated = await one<Reservation>(
    `UPDATE reservations SET estado = 'cancelada', motivo_estado = 'cancelada por el cliente', actualizado_en = now()
      WHERE id = $1 AND estado = 'pendiente_pago' RETURNING *`,
    [reservation.id],
  );
  if (!updated) {
    return {
      ok: false,
      text: "No se pudo confirmar la cancelación. No informes éxito; ofrece derivar a un asesor.",
      customerText: "No pude completar la cancelación. Un asesor revisará tu caso y te escribirá por este chat.",
    };
  }
  delete ctx.context.pendingPaymentOffer;
  await ctx.saveContext(ctx.context);
  await audit(`cliente:${ctx.customerPhone}`, "cancelar_prereserva", "reservation", updated.id, {
    codigo: updated.codigo,
  });
  return {
    ok: true,
    text: `Pre-reserva ${updated.codigo} cancelada correctamente (estado real: cancelada).`,
    data: { codigo: updated.codigo, estado: "cancelada" },
  };
}

/* 9. Métodos de pago ------------------------------------------------------- */
export async function metodosPago(ctx: ToolContext): Promise<ToolResult> {
  const methods = await query<{
    metodo: string;
    entidad: string | null;
    titular: string | null;
    numero: string | null;
    instrucciones: string | null;
    moneda: string;
  }>(
    `SELECT metodo, entidad, titular, numero, instrucciones, moneda
       FROM payment_methods
      WHERE activo = TRUE
        AND coalesce(numero, '') <> ''
        AND upper(coalesce(numero, '')) NOT LIKE '%PENDIENTE%'
        AND upper(coalesce(titular, '')) NOT LIKE '%PENDIENTE%'
      ORDER BY orden, id`,
  );

  if (ctx.context.pendingPaymentOffer) {
    delete ctx.context.pendingPaymentOffer;
    await ctx.saveContext(ctx.context);
  }

  if (methods.length === 0) {
    await createHandoff(
      ctx,
      "metodos_pago_no_configurados",
      handoffSummary(ctx, "Cliente pidió métodos de pago pero no hay cuentas activas configuradas."),
    );
    return {
      ok: false,
      handoff: true,
      text: "No hay métodos de pago configurados. No inventes cuentas, titulares ni números: informa que un asesor enviará las instrucciones y ya fue derivado.",
    };
  }

  const lines = methods.map((method) =>
    [
      `• ${method.metodo}${method.entidad ? ` — ${method.entidad}` : ""}`,
      method.titular ? `Titular: ${method.titular}` : "",
      method.numero ? `Número/Cuenta: ${method.numero}` : "",
      method.instrucciones ? `Instrucciones: ${method.instrucciones}` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );

  return {
    ok: true,
    text: `Métodos de pago autorizados:\n${lines.join("\n\n")}\n\nRecuerda: la recepción del comprobante no confirma el pago; queda en revisión.`,
    data: { total: methods.length },
  };
}

/* 10. Comprobante ---------------------------------------------------------- */
export async function registrarComprobante(
  ctx: ToolContext,
  args: { codigo?: string; referencia?: string },
): Promise<ToolResult> {
  const codigo = (args.codigo ?? ctx.context.lastReservationCode ?? "").trim().toUpperCase();
  let reservation = codigo
    ? await one<Reservation>(
        `SELECT * FROM reservations WHERE upper(codigo) = $1 AND customer_id = $2`,
        [codigo, ctx.customerId],
      )
    : null;
  if (!reservation) {
    await createHandoff(
      ctx,
      "comprobante_no_asociado",
      handoffSummary(ctx, `Comprobante recibido (${args.referencia ?? "sin ref"}) sin poder asociarse a reserva "${codigo}".`),
    );
    return {
      ok: false,
      handoff: true,
      text: "No se pudo asociar el comprobante a una reserva existente. No modifiques reservas: indica el problema y deriva a un asesor.",
      customerText:
        "No encontré una pre-reserva asociada a tu número con ese código para registrar el comprobante. Ya derivé tu caso a un asesor para que lo revise contigo.",
    };
  }
  reservation = await expireIfNeeded(reservation);
  const ref = args.referencia ?? ctx.context.pendingReceiptRef ?? "media_recibida";

  if (reservation.estado === "revision_pago") {
    const dup = await one<{ id: number }>(
      `SELECT id FROM payments WHERE reservation_id = $1 AND comprobante_ref = $2 LIMIT 1`,
      [reservation.id, ref],
    );
    if (!dup && ref !== "media_recibida") {
      await query(
        `INSERT INTO payments (reservation_id, monto, metodo, comprobante_ref, estado)
         VALUES ($1, $2, $3, $4, 'en_revision')`,
        [reservation.id, reservation.total, "por_definir", ref],
      );
      await audit(`cliente:${ctx.customerPhone}`, "registrar_comprobante_adicional", "reservation", reservation.id, {
        referencia: ref,
      });
    }
    delete ctx.context.pendingReceiptRef;
    delete ctx.context.pendingPaymentOffer;
    await ctx.saveContext(ctx.context);
    return {
      ok: true,
      text: "El comprobante ya fue recibido y continúa pendiente de validación. No afirmes que el pago fue aprobado.",
      data: { codigo: reservation.codigo, estado: reservation.estado },
    };
  }
  if (reservation.estado !== "pendiente_pago") {
    await createHandoff(
      ctx,
      "comprobante_estado_no_valido",
      handoffSummary(
        ctx,
        `Comprobante recibido (${ref}) para ${reservation.codigo} en estado ${reservation.estado}.`,
      ),
    );
    return {
      ok: false,
      handoff: true,
      text: `La pre-reserva ${reservation.codigo} está en estado ${reservation.estado}; no se puede registrar un comprobante automáticamente. Se derivó a un asesor.`,
      customerText: `Tu pre-reserva ${reservation.codigo} está actualmente como ${statusLabel[reservation.estado] ?? reservation.estado}, por lo que no puedo procesarlo automáticamente. Ya derivé tu comprobante a un asesor para ayudarte.`,
    };
  }

  await query(
    `INSERT INTO payments (reservation_id, monto, metodo, comprobante_ref, estado)
     VALUES ($1, $2, $3, $4, 'en_revision')`,
    [reservation.id, reservation.total, "por_definir", ref],
  );
  const updated = await one<Reservation>(
    `UPDATE reservations SET estado = 'revision_pago', actualizado_en = now()
      WHERE id = $1 AND estado = 'pendiente_pago' RETURNING *`,
    [reservation.id],
  );
  await createHandoff(
    ctx,
    "pago_por_revisar",
    handoffSummary(
      ctx,
      `Comprobante recibido para ${reservation.codigo}. Total: ${reservation.total}. Ref: ${ref}. Revisar pago y confirmar o rechazar.`,
    ),
    false,
  );
  await audit(`cliente:${ctx.customerPhone}`, "registrar_comprobante", "reservation", reservation.id, {
    referencia: ref,
  });

  if (!updated) {
    return { ok: false, text: "No se pudo actualizar la pre-reserva. No informes éxito; deriva a un asesor." };
  }
  delete ctx.context.pendingReceiptRef;
  delete ctx.context.pendingPaymentOffer;
  ctx.context.lastReservationCode = updated.codigo;
  await ctx.saveContext(ctx.context);

  return {
    ok: true,
    text: `Comprobante recibido para ${updated.codigo}; queda en revisión. Estado real: comprobante en revisión (revision_pago). No está confirmada todavía.`,
    data: { codigo: updated.codigo, estado: updated.estado },
  };
}

/* 11. Derivación ----------------------------------------------------------- */
export async function derivarAsesor(
  ctx: ToolContext,
  args: { motivo: string; resumen?: string },
): Promise<ToolResult> {
  const motivo = (args.motivo ?? "solicitud del cliente").slice(0, 200);
  const resumen = handoffSummary(ctx, args.resumen ?? "");

  await createHandoff(ctx, motivo, resumen);
  return {
    ok: true,
    handoff: true,
    text: `Derivación registrada. Informa al cliente que su solicitud será atendida por un asesor humano, sin detalles técnicos.`,
    data: { motivo },
  };
}

export type ToolName =
  | "buscar_catalogo"
  | "ver_departamento"
  | "enviar_fotos"
  | "cotizar"
  | "consultar_disponibilidad"
  | "crear_prereserva"
  | "consultar_reserva"
  | "cancelar_prereserva"
  | "metodos_pago"
  | "registrar_comprobante"
  | "derivar_asesor";

export async function runTool(ctx: ToolContext, name: ToolName, args: Record<string, unknown>): Promise<ToolResult> {
  const a = args as never;
  switch (name) {
    case "buscar_catalogo":
      return buscarCatalogo(ctx, a);
    case "ver_departamento":
      return verDepartamento(ctx, a);
    case "enviar_fotos":
      return enviarFotos(ctx, a);
    case "cotizar":
      return cotizar(ctx, a);
    case "consultar_disponibilidad":
      return consultarDisponibilidad(ctx, a);
    case "crear_prereserva":
      return crearPrereserva(ctx, a);
    case "consultar_reserva":
      return consultarReserva(ctx, a);
    case "cancelar_prereserva":
      return cancelarPrereserva(ctx, a);
    case "metodos_pago":
      return metodosPago(ctx);
    case "registrar_comprobante":
      return registrarComprobante(ctx, a);
    case "derivar_asesor":
      return derivarAsesor(ctx, a);
    default:
      return { ok: false, text: `Herramienta desconocida: ${String(name)}` };
  }
}
