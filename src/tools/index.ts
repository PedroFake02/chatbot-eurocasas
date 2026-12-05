import { one, query } from "../db.js";
import { config } from "../config.js";
import { checkAvailability, findApartment, quoteStay } from "../domain/availability.js";
import { humanDate, humanTime, money, reservationCode } from "../util.js";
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
  turno: number;
  lastUserText: string;
  context: ConversationContext;
  saveContext: (next: ConversationContext) => Promise<void>;
};

/** Normaliza tildes y mayúsculas para comparar palabras sin depender del flag Unicode de \b. */
const normalizeText = (text: string): string =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

const AFFIRMATIVE =
  /\b(si|claro|confirmo|confirmado|dale|ok|okay|de acuerdo|adelante|procede|reservalo|reservala|quiero reservar|reserva)\b/;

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
  if (/^\d{1,2}$/.test(ref) && ctx.context.lastCatalog?.length) {
    const option = ctx.context.lastCatalog.find((item) => item.n === Number(ref));
    return option ? findApartment(option.slug) : null;
  }
  return findApartment(ref);
}

async function saveSelected(ctx: ToolContext, apartment: Apartment): Promise<void> {
  ctx.context.selectedSlug = apartment.slug;
  await ctx.saveContext(ctx.context);
}

const NO_SELECTION =
  "Todavía no hay un departamento seleccionado. Pide al cliente que elija una opción del catálogo o un código (por ejemplo EC-001).";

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

function detailLines(apartment: Apartment): string {
  const parts = [
    `${apartment.nombre} (${apartment.codigo}) — ${apartment.distrito}`,
    apartment.descripcion ? `Descripción: ${apartment.descripcion}` : "",
    `Capacidad máxima: ${apartment.capacidad} huéspedes`,
    apartment.habitaciones ? `Habitaciones: ${apartment.habitaciones}` : "",
    apartment.camas ? `Camas: ${apartment.camas}` : "",
    apartment.banos ? `Baños: ${apartment.banos}` : "",
    apartment.amenidades.length ? `Servicios: ${apartment.amenidades.join(", ")}` : "",
    apartment.referencia ? `Referencia: ${apartment.referencia}` : "",
    apartment.mapa_url ? `Ubicación (mapa): ${apartment.mapa_url}` : "",
    apartment.web_url ? `Ficha con fotos en la web: ${apartment.web_url}` : "",
    `Precio referencial: ${money(apartment.precio_base, apartment.moneda)} por noche`,
    Number(apartment.limpieza) > 0 ? `Limpieza: ${money(apartment.limpieza, apartment.moneda)} por estadía` : "",
    `Estadía mínima: ${apartment.estadia_minima} noche(s)`,
  ];
  return parts.filter(Boolean).join("\n");
}

async function expireIfNeeded(reservation: Reservation): Promise<Reservation> {
  if (reservation.estado === "pendiente_pago" && Date.parse(reservation.expira_en) < Date.now()) {
    const updated = await one<Reservation>(
      `UPDATE reservations
          SET estado = 'vencida', motivo_estado = 'plazo de pago vencido', actualizado_en = now()
        WHERE id = $1 AND estado = 'pendiente_pago'
        RETURNING *`,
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
  await query(`INSERT INTO handoffs (conversation_id, motivo, resumen) VALUES ($1, $2, $3)`, [
    ctx.conversationId,
    motivo,
    resumen,
  ]);
  if (pausarBot) {
    await query(`UPDATE conversations SET estado = 'humano' WHERE id = $1`, [ctx.conversationId]);
  }
  await audit(`cliente:${ctx.customerPhone}`, "derivar_asesor", "conversation", ctx.conversationId, { motivo });
}

/* 1. Catálogo -------------------------------------------------------------- */
export async function buscarCatalogo(
  ctx: ToolContext,
  args: { distrito?: string; huespedes?: number },
): Promise<ToolResult> {
  const params: unknown[] = [];
  const conditions = ["activo = TRUE"];
  if (args.distrito) {
    params.push(`%${args.distrito.trim()}%`);
    conditions.push(`distrito ILIKE $${params.length}`);
  }
  if (args.huespedes) {
    params.push(Math.min(Number(args.huespedes), 2));
    conditions.push(`capacidad >= $${params.length}`);
  }
  const rows = await query<Apartment>(
    `SELECT * FROM apartments WHERE ${conditions.join(" AND ")} ORDER BY precio_base, nombre LIMIT 12`,
    params,
  );

  if (rows.length === 0) {
    return {
      ok: true,
      text: `No hay departamentos activos para mostrar${args.distrito ? ` en ${args.distrito}` : ""}. No inventes alternativas: ofrece consultar el catálogo general o derivar a un asesor.`,
      data: { total: 0 },
    };
  }

  const catalog = rows.map((apartment, index) => ({
    n: index + 1,
    slug: apartment.slug,
    nombre: apartment.nombre,
    distrito: apartment.distrito,
    precio: Number(apartment.precio_base),
  }));
  ctx.context.lastCatalog = catalog;
  await ctx.saveContext(ctx.context);

  const lines = rows.map(
    (apartment, index) =>
      `${index + 1}. ${apartment.nombre} (${apartment.codigo}) — ${apartment.distrito} — ${money(
        apartment.precio_base,
        apartment.moneda,
      )} por noche`,
  );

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
  return { ok: true, text: detailLines(apartment), data: { slug: apartment.slug, codigo: apartment.codigo } };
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

  if (photos.length === 0) {
    return {
      ok: true,
      text: `No hay fotografías registradas de ${apartment.nombre}. Informa que no hay imágenes disponibles por el momento y ofrece continuar con la información del departamento. No envíes enlaces inventados.`,
      data: { enviadas: 0 },
    };
  }

  const media: ToolMedia[] = photos.map((photo, index) => ({
    url: photo.url,
    caption: photo.descripcion ?? `${apartment.nombre} — foto ${index + 1}`,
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

  const quote = await quoteStay(apartment, args.checkin, args.checkout);
  if ("error" in quote) return { ok: false, text: quote.error };

  await saveSelected(ctx, apartment);
  ctx.context.lastQuote = {
    slug: apartment.slug,
    checkin: quote.checkin,
    checkout: quote.checkout,
    huespedes: 0,
    noches: quote.noches,
    precioNoche: quote.precioNoche,
    limpieza: quote.limpieza,
    total: quote.total,
  };
  await ctx.saveContext(ctx.context);

  const lines = [
    `Cotización de ${apartment.nombre} (${apartment.codigo})`,
    `Ingreso: ${humanDate(quote.checkin)}`,
    `Salida: ${humanDate(quote.checkout)}`,
    `Noches: ${quote.noches}`,
    `Tarifa: ${money(quote.precioNoche, apartment.moneda)} por noche`,
    quote.limpieza > 0 ? `Limpieza: ${money(quote.limpieza, apartment.moneda)}` : "",
    `Total: ${money(quote.total, apartment.moneda)}`,
    "",
    "Es una cotización sujeta a disponibilidad. No incluye cargos no registrados ni descuentos: no los inventes.",
  ];
  return { ok: true, text: lines.filter(Boolean).join("\n"), data: quote };
}

/* 5. Disponibilidad -------------------------------------------------------- */
export async function consultarDisponibilidad(
  ctx: ToolContext,
  args: { referencia?: string; checkin: string; checkout: string; huespedes: number },
): Promise<ToolResult> {
  const apartment = await apartmentFromArgs(ctx, args.referencia);
  if (!apartment) return { ok: false, text: NO_SELECTION };

  const guests = Number(args.huespedes);
  if (!Number.isInteger(guests) || guests < 1) {
    return { ok: false, text: "Indica la cantidad de huéspedes (1 o 2)." };
  }
  if (guests > apartment.capacidad || guests > 2) {
    return {
      ok: false,
      handoff: true,
      text: `La capacidad máxima de ${apartment.nombre} es de ${Math.min(2, apartment.capacidad)} huéspedes. No continúes con la reserva automática: informa el límite y deriva a un asesor para evaluar alternativas.`,
    };
  }

  const quote = await quoteStay(apartment, args.checkin, args.checkout);
  if ("error" in quote) return { ok: false, text: quote.error };

  const availability = await checkAvailability(apartment, args.checkin, args.checkout, guests);
  if (!availability.verified) {
    return {
      ok: false,
      handoff: true,
      text: `No fue posible verificar la disponibilidad (${availability.reason ?? "calendarios no disponibles"}). No afirmes que está disponible: informa que no se pudo confirmar y ofrece derivar a un asesor.`,
      data: availability,
    };
  }
  if (!availability.available) {
    return {
      ok: true,
      text: `No disponible: ${availability.reason ?? "fechas ocupadas"}. Ofrece otras fechas o departamentos; no generes pre-reserva.`,
      data: availability,
    };
  }

  const token = `conf_${Math.random().toString(36).slice(2, 10)}`;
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
  };
  await saveSelected(ctx, apartment);
  await ctx.saveContext(ctx.context);

  const lines = [
    `Disponible (fuentes: ${availability.sources.join(", ")}).`,
    `Departamento: ${apartment.nombre} (${apartment.codigo})`,
    `Ingreso: ${humanDate(quote.checkin)}`,
    `Salida: ${humanDate(quote.checkout)}`,
    `Noches: ${quote.noches} — Huéspedes: ${guests}`,
    `Total: ${money(quote.total, apartment.moneda)}`,
    "",
    `Antes de generar la pre-reserva presenta este resumen y pide confirmación expresa. Si el cliente confirma, llama crear_prereserva con confirmation_token="${token}" y su nombre completo. Una pregunta o un mensaje ambiguo no son confirmación.`,
  ];
  return { ok: true, text: lines.join("\n"), data: { ...quote, token, sources: availability.sources } };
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
    return { ok: false, text: "La verificación de disponibilidad caducó. Vuelve a consultarla antes de generar la pre-reserva." };
  }
  if (!AFFIRMATIVE.test(normalizeText(ctx.lastUserText))) {
    return {
      ok: false,
      text: "El último mensaje del cliente no es una confirmación inequívoca. No generes la pre-reserva: pide confirmación expresa.",
    };
  }

  const nombre = (args.nombre ?? "").trim();
  if (nombre.length < 5 || !nombre.includes(" ")) {
    return { ok: false, text: "Falta el nombre y apellidos del cliente. Pídelos antes de generar la pre-reserva." };
  }

  const apartment = await findApartment(pending.slug);
  if (!apartment || !apartment.activo) {
    return { ok: false, text: "El departamento ya no está activo para gestión automática. Ofrece derivar a un asesor." };
  }

  const availability = await checkAvailability(apartment, pending.checkin, pending.checkout, pending.huespedes);
  if (!availability.verified || !availability.available) {
    return {
      ok: false,
      handoff: true,
      text: "La disponibilidad cambió o no pudo verificarse. No generes la pre-reserva: informa el inconveniente y ofrece derivar a un asesor.",
    };
  }

  const expires = new Date(Date.now() + config.paymentHoldHours * 3_600_000);
  const quote = await quoteStay(apartment, pending.checkin, pending.checkout);
  if ("error" in quote) return { ok: false, text: quote.error };

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const codigo = reservationCode();
    try {
      const reservation = await one<Reservation & { checkin_txt: string; checkout_txt: string }>(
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
      if (!reservation) throw new Error("sin fila devuelta");

      delete ctx.context.pendingConfirmation;
      ctx.context.lastReservationCode = reservation.codigo;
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
          "Informa que es una PRE-RESERVA, no una reserva confirmada, y que el plazo es limitado. Indica que puede pedir los métodos de pago.",
        ].join("\n"),
        data: { codigo: reservation.codigo, total: reservation.total, expira_en: reservation.expira_en },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/duplicate|unique|23505/i.test(message)) {
        return { ok: false, text: "No se pudo registrar la pre-reserva. No inventes un código: ofrece reintentar o derivar a un asesor." };
      }
    }
  }
  return { ok: false, text: "No se pudo registrar la pre-reserva. No inventes un código: ofrece derivar a un asesor." };
}

/* 7. Consulta de reserva --------------------------------------------------- */
export async function consultarReserva(ctx: ToolContext, args: { codigo: string }): Promise<ToolResult> {
  const codigo = (args.codigo ?? "").trim().toUpperCase();
  if (!codigo)
    return {
      ok: false,
      text: "Pide el código de la pre-reserva (formato EC-XXXXXX).",
      customerText: "¿Me compartes tu código de pre-reserva (formato EC-XXXXXX)?",
    };

  let reservation = await one<Reservation & { checkin_txt?: string; checkout_txt?: string }>(
    `SELECT r.*, r.checkin::text AS checkin_txt, r.checkout::text AS checkout_txt
       FROM reservations r WHERE upper(r.codigo) = $1`,
    [codigo],
  );
  if (!reservation) {
    return {
      ok: false,
      text: "No se encontró una reserva con ese código. No inventes estados: pide verificar el código y ofrece atención de un asesor si el problema continúa.",
      customerText:
        "No encontré una reserva con ese código. ¿Puedes verificarlo? Si el problema continúa, te paso con un asesor.",
    };
  }
  reservation = await expireIfNeeded(reservation);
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
    hint = `Motivo: ${reservation.motivo_estado ?? "no registrado"}.`;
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
  args: { codigo: string; confirmado?: boolean },
): Promise<ToolResult> {
  const codigo = (args.codigo ?? "").trim().toUpperCase();
  let reservation = await one<Reservation>(`SELECT * FROM reservations WHERE upper(codigo) = $1`, [codigo]);
  if (!reservation) {
    return { ok: false, text: "No se encontró el código. Pide verificarlo antes de cualquier cambio." };
  }
  reservation = await expireIfNeeded(reservation);

  if (reservation.estado === "revision_pago" || reservation.estado === "confirmada") {
    await createHandoff(
      ctx,
      "cancelacion_requiere_asesor",
      `Cliente solicita cancelar ${reservation.codigo} en estado ${reservation.estado}.`,
    );
    return {
      ok: false,
      handoff: true,
      text: `No canceles automáticamente: la reserva ${reservation.codigo} está en estado ${reservation.estado}. Informa que un asesor revisará las condiciones aplicables y deriva el caso.`,
      customerText: `La pre-reserva ${reservation.codigo} está en estado ${statusLabel[reservation.estado] ?? reservation.estado}. Un asesor revisará las condiciones aplicables y te escribirá por este chat.`,
    };
  }
  if (reservation.estado !== "pendiente_pago") {
    return {
      ok: true,
      text: `La pre-reserva ${reservation.codigo} ya está en estado ${reservation.estado}. Informa el estado real; no la reactives.`,
      customerText: `Tu pre-reserva ${reservation.codigo} ya está en estado ${statusLabel[reservation.estado] ?? reservation.estado}. No es necesario cancelarla.`,
    };
  }
  if (!args.confirmado) {
    return {
      ok: false,
      text: `Antes de cancelar ${reservation.codigo} pide confirmación expresa al cliente y vuelve a llamar con confirmado=true.`,
      customerText: `Para cancelar la pre-reserva ${reservation.codigo} necesito que me lo confirmes. ¿Confirmas la cancelación?`,
    };
  }
  if (!AFFIRMATIVE.test(normalizeText(ctx.lastUserText))) {
    return {
      ok: false,
      text: "El último mensaje no confirma la cancelación. Pide confirmación expresa.",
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
export async function metodosPago(): Promise<ToolResult> {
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

  if (methods.length === 0) {
    return {
      ok: false,
      handoff: true,
      text: "No hay métodos de pago configurados. No inventes cuentas, titulares ni números: informa que un asesor enviará las instrucciones y deriva el caso.",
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
  args: { codigo: string; referencia?: string },
): Promise<ToolResult> {
  const codigo = (args.codigo ?? "").trim().toUpperCase();
  let reservation = await one<Reservation>(`SELECT * FROM reservations WHERE upper(codigo) = $1`, [codigo]);
  if (!reservation) {
    return {
      ok: false,
      handoff: true,
      text: "No se pudo asociar el comprobante a una reserva existente. No modifiques reservas: pide el código y ofrece derivar a un asesor.",
    };
  }
  reservation = await expireIfNeeded(reservation);

  if (reservation.estado === "revision_pago") {
    return { ok: true, text: "El comprobante ya fue recibido y está pendiente de validación. No afirmes que el pago fue aprobado." };
  }
  if (reservation.estado !== "pendiente_pago") {
    return {
      ok: false,
      handoff: true,
      text: `La pre-reserva ${reservation.codigo} está en estado ${reservation.estado}; no se puede registrar un comprobante automáticamente. Deriva a un asesor.`,
    };
  }

  await query(
    `INSERT INTO payments (reservation_id, monto, metodo, comprobante_ref, estado)
     VALUES ($1, $2, $3, $4, 'en_revision')`,
    [reservation.id, reservation.total, "por_definir", args.referencia ?? "media_recibida"],
  );
  const updated = await one<Reservation>(
    `UPDATE reservations SET estado = 'revision_pago', actualizado_en = now()
      WHERE id = $1 AND estado = 'pendiente_pago' RETURNING *`,
    [reservation.id],
  );
  await createHandoff(
    ctx,
    "pago_por_revisar",
    `Comprobante recibido para ${reservation.codigo}. Total: ${reservation.total}. Revisar pago y confirmar o rechazar.`,
    false,
  );
  await audit(`cliente:${ctx.customerPhone}`, "registrar_comprobante", "reservation", reservation.id, {
    referencia: args.referencia ?? "media_recibida",
  });

  if (!updated) {
    return { ok: false, text: "No se pudo actualizar la pre-reserva. No informes éxito; deriva a un asesor." };
  }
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
  const resumen = [
    args.resumen ?? "",
    `Cliente: ${ctx.customerName ?? "sin nombre"} — ${ctx.customerPhone}`,
    ctx.context.selectedSlug ? `Departamento: ${ctx.context.selectedSlug}` : "",
    ctx.context.lastQuote
      ? `Fechas: ${ctx.context.lastQuote.checkin} a ${ctx.context.lastQuote.checkout} (${ctx.context.lastQuote.huespedes} huéspedes)`
      : "",
    ctx.context.lastReservationCode ? `Reserva: ${ctx.context.lastReservationCode}` : "",
  ]
    .filter(Boolean)
    .join("\n");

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
      return metodosPago();
    case "registrar_comprobante":
      return registrarComprobante(ctx, a);
    case "derivar_asesor":
      return derivarAsesor(ctx, a);
    default:
      return { ok: false, text: `Herramienta desconocida: ${String(name)}` };
  }
}
