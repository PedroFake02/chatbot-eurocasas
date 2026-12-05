import { query } from "../db.js";
import { humanDate, humanTime, money, todayIso } from "../util.js";
import { runTool, type ToolContext } from "../tools/index.js";
import type { ToolMedia } from "../types.js";

export type DemoResult = { replies: string[]; media: ToolMedia[]; handoff: boolean };

const normalize = (text: string): string =>
  text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();

const has = (text: string, pattern: RegExp): boolean => pattern.test(text);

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

/** Fechas escritas con nombre de mes: «del 20 al 23 de diciembre de 2026». */
function monthDates(raw: string): string[] {
  const text = normalize(raw);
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

  const currentYear = Number(todayIso().slice(0, 4));
  const iso = found.slice(0, 2).map((item) => {
    const year = item.year ?? currentYear;
    return `${year}-${String(item.month).padStart(2, "0")}-${String(item.day).padStart(2, "0")}`;
  });
  if (iso.length === 2 && iso[1]! < iso[0]! && found[1]!.month < found[0]!.month) {
    // Rango que cruza de año: «28 de diciembre al 3 de enero». Un rango invertido
    // dentro del mismo mes («23 al 20 de diciembre») se deja tal cual para que la
    // validación de fechas lo rechace.
    const [y, m, d] = (iso[1] as string).split("-");
    iso[1] = `${Number(y) + 1}-${m}-${d}`;
  }
  return iso;
}

function parseDates(text: string): string[] {
  const iso = [...text.matchAll(/(\d{4}-\d{2}-\d{2})/g)].map((match) => match[1] as string);
  if (iso.length >= 2) return iso.slice(0, 2);

  const named = monthDates(text);
  if (named.length === 2) return named;

  const found: string[] = [];
  const year = Number(todayIso().slice(0, 4));
  for (const match of text.matchAll(/(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?/g)) {
    const day = Number(match[1]);
    const month = Number(match[2]);
    let y = match[3] ? Number(match[3]) : year;
    if (y < 100) y += 2000;
    if (month < 1 || month > 12 || day < 1 || day > 31) continue;
    const candidate = `${y}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (candidate < todayIso() && !match[3]) {
      found.push(`${y + 1}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
    } else {
      found.push(candidate);
    }
  }
  return found.slice(0, 2);
}

const guestsFrom = (text: string): number => {
  const match = text.match(/(\d+)\s*(huesped|huespedes|persona|personas|adulto|adultos)/i);
  return match ? Number(match[1]) : 1;
};

const codeFrom = (text: string): string | null => {
  const match = text.toUpperCase().match(/EC-[A-Z0-9]+(?:-[A-Z0-9]+)*/);
  return match ? match[0] : null;
};

const nameFrom = (text: string): string | null => {
  const cleaned = text
    .replace(/^(si|sí|claro|confirmo|confirmado|dale|ok|okay|de acuerdo|adelante)[,.\s]+/i, "")
    .replace(/[^\p{L}\s'.-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  const words = cleaned.split(" ").filter((word) => word.length > 1);
  if (words.length < 2) return null;
  const candidate = words.slice(0, 5).join(" ");
  return /^[\p{L}\s'.-]+$/u.test(candidate) ? candidate : null;
};

async function districtIn(text: string): Promise<string | null> {
  const rows = await query<{ distrito: string }>(
    `SELECT DISTINCT distrito FROM apartments WHERE activo = TRUE`,
  );
  const found = rows.find((row) => text.includes(normalize(row.distrito)));
  return found?.distrito ?? null;
}

export async function runDemo(ctx: ToolContext, text: string): Promise<DemoResult> {
  const msg = normalize(text);
  const dates = parseDates(text);
  const guests = guestsFrom(text);
  const code = codeFrom(text);
  const affirmative = /\b(si|claro|confirmo|confirmado|dale|ok|okay|de acuerdo|adelante)\b/.test(msg);
  const selected = ctx.context.selectedSlug ?? null;
  const emptyMedia: ToolMedia[] = [];

  const askAdvisor = async (motivo: string): Promise<DemoResult> => {
    await runTool(ctx, "derivar_asesor", { motivo });
    return {
      replies: ["Listo, ya derivé tu caso a un asesor de EUROCASAS, quien te escribirá por este mismo chat. 🙌"],
      media: emptyMedia,
      handoff: true,
    };
  };

  if (has(msg, /asesor|humano|persona real|hablar con alguien|agente/)) {
    return askAdvisor("solicitud expresa de atención humana");
  }

  if (guests > 2) {
    await runTool(ctx, "derivar_asesor", { motivo: `solicitud para ${guests} huéspedes (máximo 2)` });
    return {
      replies: [
        `Nuestros departamentos tienen una capacidad máxima de 2 huéspedes, así que no puedo generar una reserva automática para ${guests} personas. Ya derivé tu caso a un asesor para que evalúe alternativas y te escriba por este chat.`,
      ],
      media: emptyMedia,
      handoff: true,
    };
  }

  // Confirmación de una cancelación ya consultada: el cliente responde «Sí, confirmo»
  // sin repetir la palabra «cancelar» ni el código.
  if (
    affirmative &&
    ctx.context.pendingCancelCode &&
    ctx.context.pendingCancelTurno !== undefined &&
    ctx.turno === ctx.context.pendingCancelTurno + 1 &&
    (!code || code === ctx.context.pendingCancelCode)
  ) {
    const pendiente = ctx.context.pendingCancelCode;
    const result = await runTool(ctx, "cancelar_prereserva", { codigo: pendiente, confirmado: true });
    ctx.context.pendingCancelCode = undefined;
    ctx.context.pendingCancelTurno = undefined;
    await ctx.saveContext(ctx.context);
    return {
      replies: [
                  result.ok
            ? `Listo, tu pre-reserva ${pendiente} quedó cancelada. Si deseas, puedo ayudarte a buscar nuevas fechas.`
            : (result.customerText ?? result.text),
      ],
      media: emptyMedia,
      handoff: Boolean(result.handoff),
    };
  }

  if (has(msg, /cancel/)) {
    if (!code) {
      return { replies: ["Claro, para revisar la cancelación necesito tu código de pre-reserva (formato EC-XXXXXX)."], media: emptyMedia, handoff: false };
    }
    if (affirmative && ctx.context.pendingCancelCode === code) {
      const result = await runTool(ctx, "cancelar_prereserva", { codigo: code, confirmado: true });
      ctx.context.pendingCancelCode = undefined;
      ctx.context.pendingCancelTurno = undefined;
      await ctx.saveContext(ctx.context);
      return {
        replies: [
          result.ok
            ? `Listo, tu pre-reserva ${code} quedó cancelada. Si deseas, puedo ayudarte a buscar nuevas fechas.`
            : (result.customerText ?? "No pude completar la cancelación en este momento. Un asesor revisará tu caso."),
        ],
        media: emptyMedia,
        handoff: Boolean(result.handoff),
      };
    }
    const consulta = await runTool(ctx, "consultar_reserva", { codigo: code });
    if (!consulta.ok) {
      return { replies: ["No encontré una reserva con ese código. ¿Puedes verificarlo?"], media: emptyMedia, handoff: false };
    }
    const estado = (consulta.data as { estado?: string } | undefined)?.estado;
    if (estado !== "pendiente_pago") {
      if (estado === "revision_pago" || estado === "confirmada") return askAdvisor("cancelación de reserva con pago en revisión o confirmada");
      return { replies: [`Tu pre-reserva ${code} está en estado ${estado}. No es necesario cancelarla.`], media: emptyMedia, handoff: false };
    }
    ctx.context.pendingCancelCode = code;
    ctx.context.pendingCancelTurno = ctx.turno;
    await ctx.saveContext(ctx.context);
    return {
      replies: [`Tu pre-reserva ${code} está pendiente de pago y sí se puede cancelar. ¿Confirmas la cancelación?`],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (code && has(msg, /estado|reserva|pago|comprobante|mi reserva/)) {
    const result = await runTool(ctx, "consultar_reserva", { codigo: code });
    const data = result.data as { statusText?: string } | undefined;
    return {
      replies: [data?.statusText ?? result.customerText ?? result.text],
      media: emptyMedia,
      handoff: Boolean(result.handoff),
    };
  }

  if (has(msg, /pago|yape|plin|cuenta|bcp|interbank|transferencia|comprobante|voucher/)) {
    const result = await runTool(ctx, "metodos_pago", {});
    if (!result.ok) return askAdvisor("métodos de pago no configurados");
    return { replies: [`${result.text}\n\nCuando lo tengas, envíame el comprobante por aquí indicando tu código de pre-reserva.`], media: emptyMedia, handoff: false };
  }

  if (has(msg, /foto|imagen|ver el depto|ver departamento/)) {
    const result = await runTool(ctx, "enviar_fotos", {});
    if (!result.ok) {
      return { replies: ["Primero elige un departamento del catálogo y te envío sus fotos. ¿Cuál te interesa?"], media: emptyMedia, handoff: false };
    }
    return {
      replies: [
        result.media?.length
          ? "Esas son las fotos del departamento. ¿Quieres que te pase la cotización para tus fechas?"
          : "Por el momento no tengo fotografías disponibles de ese departamento, pero puedo darte todos sus detalles. ¿Te los comparto?",
      ],
      media: result.media ?? emptyMedia,
      handoff: false,
    };
  }

  if (has(msg, /disponib/) && dates.length === 2) {
    if (!selected) {
      return {
        replies: ["Claro, primero elige un departamento del catálogo y verifico esas fechas para ti. ¿Cuál te interesa?"],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "consultar_disponibilidad", {
      checkin: dates[0] as string,
      checkout: dates[1] as string,
      huespedes: guests,
    });
    const data = result.data as { available?: boolean; verified?: boolean; total?: number; noches?: number } | undefined;
    if (!result.ok) {
      if (result.handoff) return askAdvisor("disponibilidad no verificable o capacidad excedida");
      return { replies: [result.text], media: emptyMedia, handoff: false };
    }
    if (data?.available === false) {
      return {
        replies: [
          "Esas fechas no están disponibles para el departamento seleccionado. ¿Quieres que consulte otras fechas o te muestre otras opciones?",
        ],
        media: emptyMedia,
        handoff: false,
      };
    }
    const total = data?.total ? money(data.total) : "";
    return {
      replies: [
        `¡Buenas noticias! Las fechas están disponibles (${data?.noches ?? "varias"} noches${total ? `, total ${total}` : ""}).\n\n¿Confirmas la pre-reserva? Responde «Sí, tu nombre y apellidos» y la genero.`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (
    !affirmative &&
    ctx.context.awaitingName &&
    ctx.context.pendingConfirmation &&
    nameFrom(text)
  ) {
    const draftName = nameFrom(text) as string;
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

  if (affirmative && ctx.context.pendingConfirmation) {
    const pending = ctx.context.pendingConfirmation;
    ctx.context.awaitingName = true;
    await ctx.saveContext(ctx.context);
    const nombre =
      nameFrom(text) ??
      ctx.context.draftName ??
      (ctx.customerName && ctx.customerName.includes(" ") ? ctx.customerName : null);
    if (!nombre) {
      ctx.context.awaitingName = true;
      await ctx.saveContext(ctx.context);
      return {
        replies: [
          "Perfecto. Para generar la pre-reserva necesito tu nombre y apellidos. Puedes responder: «Sí, Juan Pérez».",
        ],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "crear_prereserva", { confirmation_token: pending.token, nombre });
    const data = result.data as { codigo?: string; expira_en?: string } | undefined;
    if (!result.ok || !data?.codigo) {
      return {
        replies: ["No pude generar la pre-reserva en este momento. No se creó ningún registro; ¿quieres que un asesor te ayude?"],
        media: emptyMedia,
        handoff: Boolean(result.handoff),
      };
    }
    ctx.context.awaitingName = false;
    ctx.context.draftName = undefined;
    await ctx.saveContext(ctx.context);
    return {
      replies: [
        `¡Listo! Tu pre-reserva quedó registrada con el código ${data.codigo}.\n\nEs una pre-reserva, aún no es una reserva confirmada. Tienes hasta el ${humanDate(data.expira_en ?? "")} a las ${humanTime(data.expira_en ?? "")} para realizar el pago.\n\n¿Quieres que te envíe los métodos de pago?`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (dates.length === 2 && has(msg, /precio|cotiz|cuanto|cuánto|total|costo/)) {
    if (!selected) {
      return {
        replies: ["Para cotizarte necesito saber qué departamento te interesa. ¿Cuál de las opciones te gustó?"],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "cotizar", { checkin: dates[0] as string, checkout: dates[1] as string });
    if (!result.ok) return { replies: [result.text], media: emptyMedia, handoff: false };
    const quote = result.data as
      | { noches: number; precioNoche: number; limpieza: number; total: number }
      | undefined;
    if (!quote) return { replies: [result.text], media: emptyMedia, handoff: false };
    return {
      replies: [
        `Te comparto la cotización:\n\n${quote.noches} noches x ${money(quote.precioNoche)} = ${money(
          quote.noches * quote.precioNoche,
        )}${quote.limpieza > 0 ? `\nLimpieza: ${money(quote.limpieza)}` : ""}\nTotal: ${money(quote.total)}\n\nEs una cotización sujeta a disponibilidad. ¿Quieres que verifique las fechas?`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (dates.length === 2 && has(msg, /reserv|apartar|separar/)) {
    if (!selected) {
      return {
        replies: ["Con gusto te ayudo con la reserva. Primero dime qué departamento te interesa del catálogo."],
        media: emptyMedia,
        handoff: false,
      };
    }
    const result = await runTool(ctx, "consultar_disponibilidad", {
      checkin: dates[0] as string,
      checkout: dates[1] as string,
      huespedes: guests,
    });
    if (!result.ok) {
      if (result.handoff) return askAdvisor("disponibilidad no verificable");
      return { replies: [result.text], media: emptyMedia, handoff: false };
    }
    const data = result.data as { available?: boolean; noches?: number; total?: number } | undefined;
    if (data?.available === false) {
      return { replies: ["Esas fechas no están disponibles. ¿Probamos con otras fechas?"], media: emptyMedia, handoff: false };
    }
    return {
      replies: [
        `Las fechas están disponibles (${data?.noches ?? 0} noches, total ${money(data?.total ?? 0)}).\n\n¿Confirmas la pre-reserva? Responde «Sí, tu nombre y apellidos».`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (dates.length === 2 && selected && !code) {
    const result = await runTool(ctx, "consultar_disponibilidad", {
      checkin: dates[0] as string,
      checkout: dates[1] as string,
      huespedes: guests,
    });
    const data = result.data as { available?: boolean; noches?: number; total?: number } | undefined;
    if (!result.ok) {
      if (result.handoff) return askAdvisor("disponibilidad no verificable");
      return { replies: [result.text], media: emptyMedia, handoff: false };
    }
    if (data?.available === false) {
      return {
        replies: ["Esas fechas no están disponibles para el departamento seleccionado. ¿Probamos con otras fechas?"],
        media: emptyMedia,
        handoff: false,
      };
    }
    return {
      replies: [
        `Las fechas están disponibles (${data?.noches ?? 0} noches, total ${money(data?.total ?? 0)}).\n\n¿Confirmas la pre-reserva? Responde «Sí, tu nombre y apellidos».`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (code && !has(msg, /cancel|estado|reserva|pago|comprobante/)) {
    const result = await runTool(ctx, "ver_departamento", { referencia: code });
    if (result.ok) {
      return {
        replies: [`${result.text}\n\n¿Te envío las fotos o consultamos disponibilidad para tus fechas?`],
        media: emptyMedia,
        handoff: false,
      };
    }
  }

  if (/^\d{1,2}$/.test(msg)) {
    const result = await runTool(ctx, "ver_departamento", { referencia: msg });
    if (result.ok) {
      return { replies: [`${result.text}\n\n¿Te envío las fotos o consultamos disponibilidad para tus fechas?`], media: emptyMedia, handoff: false };
    }
    return {
      replies: ["Esa opción no aparece en la lista que te envié. ¿Me indicas el número o el código del departamento que te interesa?"],
      media: emptyMedia,
      handoff: false,
    };
  }

  const district = await districtIn(msg);
  if (district) {
    const result = await runTool(ctx, "buscar_catalogo", { distrito: district });
    const data = result.data as { catalog?: Array<{ n: number; nombre: string; distrito: string; precio: number }>; total?: number } | undefined;
    if (!data?.catalog?.length) {
      return {
        replies: [`Por el momento no tenemos departamentos disponibles en ${district}. ¿Te muestro otras opciones en Lima?`],
        media: emptyMedia,
        handoff: false,
      };
    }
    const lines = data.catalog.map((item) => `${item.n}. ${item.nombre} — ${item.distrito} — ${money(item.precio)} por noche`);
    return {
      replies: [`Estos son los departamentos disponibles en ${district}:\n\n${lines.join("\n")}\n\n¿Te gustaría más detalles de alguno? Responde con el número.`],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (has(msg, /catalogo|departamento|opciones|disponibles|hola|buenas|buenos dias|buenas tardes|buenas noches|informacion|info/)) {
    const result = await runTool(ctx, "buscar_catalogo", {});
    const data = result.data as { catalog?: Array<{ n: number; nombre: string; distrito: string; precio: number }> } | undefined;
    if (!data?.catalog?.length) {
      return { replies: ["No puedo mostrar el catálogo en este momento. ¿Quieres que te comunique con un asesor?"], media: emptyMedia, handoff: false };
    }
    const lines = data.catalog.map((item) => `${item.n}. ${item.nombre} — ${item.distrito} — ${money(item.precio)} por noche`);
    const saludo = has(msg, /hola|buenas|buenos/) ? "¡Hola! Bienvenido a EUROCASAS. " : "";
    return {
      replies: [
        `${saludo}Estos son nuestros departamentos disponibles:\n\n${lines.join("\n")}\n\n¿Cuál te gustaría conocer? Responde con el número o pregúntame por un distrito.`,
      ],
      media: emptyMedia,
      handoff: false,
    };
  }

  if (selected) {
    const result = await runTool(ctx, "ver_departamento", {});
    if (result.ok) {
      return {
        replies: [
          `Estoy para ayudarte con el departamento que elegiste.\n\n${result.text}\n\nPuedo enviarte fotos, cotizar tus fechas o consultar disponibilidad. ¿Qué prefieres?`,
        ],
        media: emptyMedia,
        handoff: false,
      };
    }
  }

  return {
    replies: [
      "Con gusto te ayudo. Puedo mostrarte el catálogo, darte detalles de un departamento, enviarte fotos, cotizar tus fechas o revisar tu reserva. ¿Qué necesitas?",
    ],
    media: emptyMedia,
    handoff: false,
  };
}
