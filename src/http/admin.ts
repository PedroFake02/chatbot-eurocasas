import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import formbody from "@fastify/formbody";
import { config, useLlm } from "../config.js";
import { one, query } from "../db.js";
import { notifyCustomer } from "../notify.js";
import { handleInbound } from "./webhook.js";
import { evolutionStatus, fetchConnectionState, fetchWebhookState, sendText, setWebhook } from "../evolution/client.js";
import { diagnostics, recentEvents } from "../evolution/diagnostics.js";
import { dbKind } from "../db.js";
import { humanDate, humanTime, log, money } from "../util.js";
import type { Inbound } from "../evolution/inbound.js";

const esc = (value: unknown): string =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const EVENT_LABEL: Record<string, string> = {
  recibido: "recibido",
  procesado: "respondido",
  ignorado: "ignorado",
  rechazado: "rechazado (token)",
  error: "error al procesar",
  error_envio: "no se pudo enviar",
};

const agentStatus = config.agent.mode === "demo"
  ? "modo demo · reglas (IA apagada)"
  : config.agent.mode === "llm" && !config.agent.apiKey
    ? "LLM solicitado · falta OPENAI_API_KEY (puede caer a reglas)"
    : useLlm()
      ? "LLM activo"
      : "modo reglas · sin OPENAI_API_KEY";

const EVENT_CLASS: Record<string, string> = {
  procesado: "confirmada",
  recibido: "bot",
  ignorado: "",
  rechazado: "rechazada",
  error: "rechazada",
  error_envio: "rechazada",
};

const STATUS_LABEL: Record<string, string> = {
  pendiente_pago: "Pendiente de pago",
  revision_pago: "En revisión de pago",
  confirmada: "Confirmada",
  vencida: "Vencida",
  cancelada: "Cancelada",
  rechazada: "Rechazada",
};

function authOk(header: string | undefined): boolean {
  if (!header?.startsWith("Basic ")) return false;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const index = decoded.indexOf(":");
  const user = decoded.slice(0, index);
  const pass = decoded.slice(index + 1);
  return user === config.admin.user && pass === config.admin.password;
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · EUROCASAS</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f5f6f8; color: #17202a; }
  header { background: #0f2e43; color: #fff; padding: 14px 22px; display: flex; align-items: center; gap: 18px; flex-wrap: wrap; }
  header strong { font-size: 16px; letter-spacing: .4px; }
  header nav a { color: #cfe3ef; text-decoration: none; font-size: 14px; margin-right: 14px; }
  header nav a:hover { color: #fff; text-decoration: underline; }
  main { max-width: 1120px; margin: 22px auto 60px; padding: 0 18px; }
  h1 { font-size: 21px; margin: 0 0 16px; }
  h2 { font-size: 16px; margin: 26px 0 10px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px; }
  .card { background: #fff; border: 1px solid #e2e6ea; border-radius: 10px; padding: 14px; }
  .card .n { font-size: 26px; font-weight: 700; margin-top: 4px; }
  .muted { color: #6b7785; font-size: 13px; }
  table { width: 100%; border-collapse: collapse; background: #fff; border: 1px solid #e2e6ea; border-radius: 10px; overflow: hidden; font-size: 14px; }
  th, td { text-align: left; padding: 9px 11px; border-bottom: 1px solid #eef1f4; vertical-align: top; }
  th { background: #f0f3f6; font-weight: 600; font-size: 12px; text-transform: uppercase; letter-spacing: .4px; color: #4a5a6a; }
  tr:last-child td { border-bottom: none; }
  .tag { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 12px; background: #eef1f4; }
  .tag.humano, .tag.revision_pago { background: #fff2d6; color: #7a4b00; }
  .tag.bot, .tag.confirmada { background: #e2f6e6; color: #1b5e20; }
  .tag.vencida, .tag.rechazada { background: #fde7e7; color: #8a1f1f; }
  .msg { background: #fff; border: 1px solid #e2e6ea; border-radius: 10px; padding: 10px 13px; margin-bottom: 8px; max-width: 78%; white-space: pre-wrap; }
  .msg.in { background: #eef4fb; }
  .msg.out { margin-left: auto; background: #e9f7ee; }
  .msg .meta { font-size: 11px; color: #6b7785; margin-bottom: 4px; }
  form.inline { display: inline; }
  button { background: #0f2e43; color: #fff; border: none; border-radius: 7px; padding: 7px 12px; font-size: 13px; cursor: pointer; }
  button.alt { background: #5b6b7b; }
  button.danger { background: #a32424; }
  input, textarea, select { width: 100%; padding: 8px 10px; border: 1px solid #ccd4dc; border-radius: 7px; font-size: 14px; font-family: inherit; }
  .row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
  .notice { background: #fff8e1; border: 1px solid #f2dfa0; padding: 12px 14px; border-radius: 10px; font-size: 13px; margin-bottom: 16px; }
  pre { background: #0f2e43; color: #d7e6f0; padding: 14px; border-radius: 10px; overflow-x: auto; font-size: 12px; }
</style>
</head>
<body>
<header>
  <strong>EUROCASAS · operación</strong>
  <nav>
    <a href="/admin">Resumen</a>
    <a href="/admin/conversaciones">Conversaciones</a>
    <a href="/admin/reservas">Reservas</a>
    <a href="/admin/catalogo">Catálogo</a>
    <a href="/admin/pagos">Pagos</a>
  </nav>
</header>
<main>${body}</main>
</body>
</html>`;
}

async function dashboard(request: FastifyRequest): Promise<string> {
  const states = await query<{ estado: string; total: string | number }>(
    `SELECT estado, count(*) AS total FROM reservations GROUP BY estado`,
  );
  const handoffs = await query<{ id: number; motivo: string; resumen: string | null; creado_en: string; telefono: string; nombre: string | null; conversation_id: number }>(
    `SELECT h.id, h.motivo, h.resumen, h.creado_en::text AS creado_en, c.telefono, c.nombre, h.conversation_id
       FROM handoffs h
       JOIN conversations conv ON conv.id = h.conversation_id
       JOIN customers c ON c.id = conv.customer_id
      WHERE h.estado = 'abierto' ORDER BY h.creado_en DESC LIMIT 15`,
  );
  const conversations = await query<{
    id: number;
    telefono: string;
    nombre: string | null;
    estado: string;
    ultimo: string | null;
    ultimo_en: string;
  }>(
    `SELECT conv.id, c.telefono, c.nombre, conv.estado, conv.ultimo_mensaje_en::text AS ultimo_en,
            (SELECT contenido FROM messages m WHERE m.conversation_id = conv.id ORDER BY m.id DESC LIMIT 1) AS ultimo
       FROM conversations conv JOIN customers c ON c.id = conv.customer_id
      ORDER BY conv.ultimo_mensaje_en DESC LIMIT 12`,
  );
  const demoCount = await one<{ total: string | number }>(`SELECT count(*) AS total FROM apartments WHERE es_demo`);
  const evo = evolutionStatus();
  const base = (config.publicBaseUrl || `${request.protocol}://${request.headers.host ?? ""}`).replace(/\/+$/, "");
  const targetWebhook = `${base}/webhook/evolution`;
  const [hook, connection, events] = await Promise.all([
    fetchWebhookState(),
    fetchConnectionState(),
    recentEvents(12),
  ]);
  const hookUrl = hook.url;
  const hookEnabled = hook.enabled;
  const hookMatches = Boolean(hookUrl) && hookUrl.replace(/\/+$/, "") === targetWebhook;
  const everReceived = events.some((item) => ["recibido", "procesado", "error_envio"].includes(item.estado));
  const flash = (request.query ?? {}) as { wa?: string; msg?: string };

  const stateCards = ["pendiente_pago", "revision_pago", "confirmada", "vencida", "cancelada", "rechazada"]
    .map((state) => {
      const found = states.find((row) => row.estado === state);
      return `<div class="card"><div class="muted">${esc(STATUS_LABEL[state])}</div><div class="n">${Number(found?.total ?? 0)}</div></div>`;
    })
    .join("");

  return `
<h1>Resumen de operación</h1>
${Number(demoCount?.total ?? 0) > 0 ? `<div class="notice"><strong>Catálogo de demostración:</strong> hay ${Number(demoCount?.total)} departamentos marcados como DEMO y fotos de relleno. Reemplázalos por el catálogo real antes de atender clientes.</div>` : ""}
<div class="notice">
  Evolution API: ${evo.urlConfigured ? "URL configurada" : "<strong>falta EVOLUTION_API_URL</strong>"} ·
  API key: ${evo.keyConfigured ? "configurada" : "<strong>falta EVOLUTION_API_KEY</strong>"} ·
  instancia: <strong>${esc(evo.instance)}</strong> · base de datos: <strong>${esc(dbKind())}</strong>
</div>
<div class="grid">${stateCards}</div>

<h2>Derivaciones abiertas (${handoffs.length})</h2>
${
  handoffs.length === 0
    ? `<p class="muted">Sin derivaciones pendientes.</p>`
    : `<table><thead><tr><th>Cliente</th><th>Motivo</th><th>Resumen</th><th>Cuándo</th><th></th></tr></thead><tbody>
      ${handoffs
        .map(
          (row) => `<tr>
            <td>${esc(row.nombre ?? "Sin nombre")}<br><span class="muted">${esc(row.telefono)}</span></td>
            <td>${esc(row.motivo)}</td>
            <td class="muted">${esc(row.resumen ?? "")}</td>
            <td class="muted">${esc(humanDate(row.creado_en))} ${esc(humanTime(row.creado_en))}</td>
            <td><a href="/admin/conversaciones/${row.conversation_id}">Abrir</a></td>
          </tr>`,
        )
        .join("")}
    </tbody></table>`
}

<h2>Últimas conversaciones</h2>
<table><thead><tr><th>Cliente</th><th>Estado</th><th>Último mensaje</th><th>Actualizado</th><th></th></tr></thead><tbody>
${conversations
  .map(
    (row) => `<tr>
      <td>${esc(row.nombre ?? "Sin nombre")}<br><span class="muted">${esc(row.telefono)}</span></td>
      <td><span class="tag ${esc(row.estado)}">${esc(row.estado)}</span></td>
      <td class="muted">${esc((row.ultimo ?? "").slice(0, 110))}</td>
      <td class="muted">${esc(humanDate(row.ultimo_en))} ${esc(humanTime(row.ultimo_en))}</td>
      <td><a href="/admin/conversaciones/${row.id}">Abrir</a></td>
    </tr>`,
  )
  .join("") || `<tr><td colspan="5" class="muted">Todavía no hay conversaciones.</td></tr>`}
</tbody></table>

<h2>WhatsApp · Evolution API</h2>
${flash.wa ? `<div class="notice"><strong>${flash.wa === "ok" ? "Listo:" : "Atención:"}</strong> ${esc(flash.msg ?? "")}</div>` : ""}
<div class="card">
  <p class="muted">Instancia: <strong>${esc(evo.instance)}</strong> · conexión: <strong>${connection.state ? esc(connection.state) : "no disponible"}</strong>${
    connection.ok ? "" : ` (${esc(connection.detail)})`
  } · agente: <strong>${esc(config.agent.mode)}</strong> · <strong>${esc(agentStatus)}</strong></p>
  <p class="muted">Webhook actual: ${
    hookUrl
      ? `<strong>${esc(hookUrl)}</strong>${hookEnabled === false ? " (desactivado)" : ""}${
          hookMatches ? " · <span class=\"tag confirmada\">coincide</span>" : ` · esperado <strong>${esc(targetWebhook)}</strong>`
        }`
      : hook.ok
        ? "<strong>sin registrar</strong>"
        : `no se pudo consultar (${esc(hook.raw.slice(0, 120))})`
  }</p>
  <p class="muted">Token del webhook: <strong>${config.webhookToken ? "configurado" : "vacío (acepta cualquier origen)"}</strong> · header registrado en Evolution: <strong>${
    Object.keys(hook.headers).some((key) => key.toLowerCase() === "x-webhook-token") ? "x-webhook-token" : "ninguno"
  }</strong></p>
  ${config.webhookToken && hookUrl && !Object.keys(hook.headers).some((key) => key.toLowerCase() === "x-webhook-token") ? '<div class="notice"><strong>Evolution no tiene registrado el header del token.</strong> Vuelve a registrar el webhook con el botón de abajo; si tu versión de Evolution no reenvía headers, el webhook también acepta la API key global.</div>' : ""}
  ${config.webhookToken ? "" : '<div class="notice"><strong>WEBHOOK_TOKEN vacío:</strong> el webhook acepta cualquier origen. Define uno en las variables de entorno antes de atender clientes.</div>'}
  <form method="post" action="/admin/evolution/webhook" class="row">
    <div><label class="muted">URL pública del webhook</label><input name="url" value="${esc(targetWebhook)}" required></div>
    <div style="display:flex;align-items:flex-end"><button type="submit">Registrar / actualizar webhook</button></div>
  </form>
  <p class="muted" style="margin:10px 0 0">Se registra en Evolution con el evento <code>MESSAGES_UPSERT</code> y el header <code>x-webhook-token</code> tomado de tu variable de entorno. Si la conexión dice <code>close</code>, escanea el QR en el manager de Evolution.</p>
  <form method="post" action="/admin/evolution/prueba" class="row" style="margin-top:14px">
    <div><label class="muted">Enviar mensaje de prueba a un WhatsApp (con código de país)</label><input name="phone" placeholder="51999888777" required></div>
    <div style="display:flex;align-items:flex-end"><button type="submit" class="alt">Enviar por WhatsApp</button></div>
  </form>
  <p class="muted" style="margin:8px 0 0">Prueba el envío con tu propia instancia. Si este mensaje no llega, el problema es de conexión o de la API key de Evolution, no del bot.</p>
</div>

<h2>Últimos mensajes entrantes</h2>
${!everReceived && hookMatches && (connection.state ?? "") === "open" ? '<div class="notice"><strong>Todavía no llega ningún mensaje al bot.</strong> Si ya escribiste desde tu celular: confirma que lo enviaste al número de la instancia (no a otro), que el webhook coincide y que Evolution muestra el evento <code>MESSAGES_UPSERT</code> en su log. Con el webhook bien registrado el mensaje debe aparecer aquí en segundos.</div>' : ""}
<div class="card">
  ${
    events.length === 0
      ? '<p class="muted">Sin eventos del webhook todavía.</p>'
      : `<table><thead><tr><th>Cuándo</th><th>Teléfono</th><th>Tipo</th><th>Estado</th><th>Detalle</th></tr></thead><tbody>${events
          .map(
            (item) => `<tr>
              <td class="muted">${esc(humanDate(item.creado_en))} ${esc(humanTime(item.creado_en))}</td>
              <td>${esc(item.telefono ?? "—")}</td>
              <td class="muted">${esc(item.tipo ?? item.evento ?? "—")}</td>
              <td><span class="tag ${EVENT_CLASS[item.estado] ?? ""}">${esc(EVENT_LABEL[item.estado] ?? item.estado)}</span></td>
              <td class="muted">${esc((item.error ?? item.motivo ?? item.respuesta ?? "").slice(0, 160))}</td>
            </tr>`,
          )
          .join("")}</tbody></table>`
  }
  <p class="muted" style="margin:10px 0 0">Un mensaje real aparece como <strong>recibido</strong> y luego <strong>respondido</strong>. <strong>Ignorado</strong> indica grupos, mensajes propios o duplicados. <strong>No se pudo enviar</strong> muestra el error exacto de Evolution. <a href="/admin/evolution/diagnostico">Ver diagnóstico JSON</a></p>
</div>

<h2>Probar el bot sin WhatsApp</h2>
<div class="card">
  <p class="muted">Simula un mensaje entrante con el mismo flujo del webhook. No envía nada a Evolution.</p>
  <form method="post" action="/admin/simular">
    <div class="row">
      <div><label class="muted">Teléfono (con código de país)</label><input name="phone" value="51999888777" required></div>
      <div><label class="muted">Nombre</label><input name="nombre" value="Cliente Prueba"></div>
    </div>
    <p><label class="muted">Mensaje</label><textarea name="text" rows="2" required>Hola, busco departamento en Miraflores</textarea></p>
    <button type="submit">Simular mensaje</button>
  </form>
</div>`;
}

async function conversationsPage(): Promise<string> {
  const rows = await query<{
    id: number;
    telefono: string;
    nombre: string | null;
    estado: string;
    turno: number;
    ultimo_en: string;
    ultimo: string | null;
  }>(
    `SELECT conv.id, c.telefono, c.nombre, conv.estado, conv.turno, conv.ultimo_mensaje_en::text AS ultimo_en,
            (SELECT contenido FROM messages m WHERE m.conversation_id = conv.id ORDER BY m.id DESC LIMIT 1) AS ultimo
       FROM conversations conv JOIN customers c ON c.id = conv.customer_id
      ORDER BY conv.ultimo_mensaje_en DESC LIMIT 100`,
  );
  return `<h1>Conversaciones</h1>
<table><thead><tr><th>Cliente</th><th>Modo</th><th>Último mensaje</th><th>Actualizado</th><th></th></tr></thead><tbody>
${rows
  .map(
    (row) => `<tr>
      <td>${esc(row.nombre ?? "Sin nombre")}<br><span class="muted">${esc(row.telefono)}</span></td>
      <td><span class="tag ${esc(row.estado)}">${esc(row.estado)}</span></td>
      <td class="muted">${esc((row.ultimo ?? "").slice(0, 100))}</td>
      <td class="muted">${esc(humanDate(row.ultimo_en))} ${esc(humanTime(row.ultimo_en))}</td>
      <td><a href="/admin/conversaciones/${row.id}">Abrir</a></td>
    </tr>`,
  )
  .join("") || `<tr><td colspan="5" class="muted">Sin conversaciones todavía.</td></tr>`}
</tbody></table>`;
}

async function conversationDetail(id: number): Promise<string> {
  const conversation = await one<{
    id: number;
    estado: string;
    turno: number;
    contexto: unknown;
    telefono: string;
    nombre: string | null;
    wa_jid: string;
    customer_id: number;
    creado_en: string;
  }>(
    `SELECT conv.id, conv.estado, conv.turno, conv.contexto, conv.creado_en::text AS creado_en,
            c.telefono, c.nombre, c.wa_jid, c.id AS customer_id
       FROM conversations conv JOIN customers c ON c.id = conv.customer_id WHERE conv.id = $1`,
    [id],
  );
  if (!conversation) return `<h1>Conversación no encontrada</h1><p><a href="/admin/conversaciones">Volver</a></p>`;

  const messages = await query<{ direccion: string; contenido: string; creado_en: string; tipo: string }>(
    `SELECT direccion, contenido, creado_en::text AS creado_en, tipo FROM messages
      WHERE conversation_id = $1 ORDER BY id LIMIT 200`,
    [id],
  );
  const reservations = await query<{
    codigo: string;
    estado: string;
    checkin: string;
    checkout: string;
    total: string;
    huesped_nombre: string;
  }>(
    `SELECT codigo, estado, checkin::text AS checkin, checkout::text AS checkout, total, huesped_nombre
       FROM reservations WHERE customer_id = $1 ORDER BY id DESC LIMIT 10`,
    [conversation.customer_id],
  );

  return `<h1>Conversación con ${esc(conversation.nombre ?? conversation.telefono)}</h1>
<p class="muted">${esc(conversation.telefono)} · modo actual: <span class="tag ${esc(conversation.estado)}">${esc(
    conversation.estado,
  )}</span> · turno ${conversation.turno} · desde ${esc(humanDate(conversation.creado_en))}</p>
<div style="display:flex; gap:8px; margin-bottom:14px; flex-wrap:wrap">
  <form class="inline" method="post" action="/admin/conversaciones/${id}/modo">
    <input type="hidden" name="estado" value="${conversation.estado === "humano" ? "bot" : "humano"}">
    <button type="submit">${conversation.estado === "humano" ? "Devolver al bot" : "Tomar control humano"}</button>
  </form>
  <a class="muted" href="/admin/conversaciones">Volver</a>
</div>

<div style="margin-bottom:18px">
  ${messages
    .map(
      (message) => `<div class="msg ${message.direccion === "in" ? "in" : "out"}">
        <div class="meta">${message.direccion === "in" ? "Cliente" : "Bot"} · ${esc(humanDate(message.creado_en))} ${esc(
          humanTime(message.creado_en),
        )}${message.tipo !== "text" ? ` · ${esc(message.tipo)}` : ""}</div>${esc(message.contenido)}</div>`,
    )
    .join("") || `<p class="muted">Sin mensajes.</p>`}
</div>

<h2>Reservas del cliente</h2>
<table><thead><tr><th>Código</th><th>Estado</th><th>Fechas</th><th>Total</th></tr></thead><tbody>
${reservations
  .map(
    (row) => `<tr><td>${esc(row.codigo)}</td><td><span class="tag ${esc(row.estado)}">${esc(
      STATUS_LABEL[row.estado] ?? row.estado,
    )}</span></td><td>${esc(humanDate(row.checkin))} → ${esc(humanDate(row.checkout))}</td><td>${esc(
      money(row.total),
    )}</td></tr>`,
  )
  .join("") || `<tr><td colspan="4" class="muted">Sin reservas.</td></tr>`}
</tbody></table>

<h2>Contexto guardado</h2>
<pre>${esc(JSON.stringify(conversation.contexto, null, 2))}</pre>

<h2>Simular respuesta del cliente</h2>
<form method="post" action="/admin/simular">
  <input type="hidden" name="phone" value="${esc(conversation.telefono)}">
  <input type="hidden" name="nombre" value="${esc(conversation.nombre ?? "")}">
  <p><textarea name="text" rows="2" required></textarea></p>
  <button type="submit">Simular</button>
</form>`;
}

async function reservationsPage(): Promise<string> {
  const rows = await query<{
    id: number;
    codigo: string;
    estado: string;
    huesped_nombre: string;
    telefono: string;
    apartment: string;
    checkin: string;
    checkout: string;
    total: string;
    expira_en: string;
    creado_en: string;
  }>(
    `SELECT r.id, r.codigo, r.estado, r.huesped_nombre, c.telefono, a.nombre AS apartment,
            r.checkin::text AS checkin, r.checkout::text AS checkout, r.total, r.expira_en::text AS expira_en,
            r.creado_en::text AS creado_en
       FROM reservations r
       JOIN apartments a ON a.id = r.apartment_id
       JOIN customers c ON c.id = r.customer_id
      ORDER BY r.id DESC LIMIT 100`,
  );

  return `<h1>Reservas</h1>
<table><thead><tr><th>Código</th><th>Cliente</th><th>Departamento</th><th>Fechas</th><th>Total</th><th>Estado</th><th>Acciones</th></tr></thead><tbody>
${rows
  .map(
    (row) => `<tr>
      <td><strong>${esc(row.codigo)}</strong><br><span class="muted">${esc(humanDate(row.creado_en))}</span></td>
      <td>${esc(row.huesped_nombre)}<br><span class="muted">${esc(row.telefono)}</span></td>
      <td>${esc(row.apartment)}</td>
      <td>${esc(humanDate(row.checkin))}<br><span class="muted">→ ${esc(humanDate(row.checkout))}</span></td>
      <td>${esc(money(row.total))}</td>
      <td><span class="tag ${esc(row.estado)}">${esc(STATUS_LABEL[row.estado] ?? row.estado)}</span></td>
      <td>
        ${
          row.estado === "revision_pago"
            ? `<form class="inline" method="post" action="/admin/reservas/${row.id}/confirmar"><button type="submit">Validar pago</button></form>
               <form class="inline" method="post" action="/admin/reservas/${row.id}/rechazar"><button class="danger" type="submit">Rechazar</button></form>`
            : ""
        }
        ${
          ["pendiente_pago", "confirmada", "revision_pago"].includes(row.estado)
            ? `<form class="inline" method="post" action="/admin/reservas/${row.id}/cancelar"><button class="alt" type="submit">Cancelar</button></form>`
            : ""
        }
      </td>
    </tr>`,
  )
  .join("") || `<tr><td colspan="7" class="muted">Sin reservas.</td></tr>`}
</tbody></table>`;
}

async function catalogPage(): Promise<string> {
  const rows = await query<{
    id: number;
    codigo: string;
    nombre: string;
    distrito: string;
    precio_base: string;
    capacidad: number;
    activo: boolean;
    es_demo: boolean;
    fotos: string | number;
    reservas_activas: string | number;
  }>(
    `SELECT a.id, a.codigo, a.nombre, a.distrito, a.precio_base, a.capacidad, a.activo, a.es_demo,
            (SELECT count(*) FROM apartment_photos p WHERE p.apartment_id = a.id) AS fotos,
            (SELECT count(*) FROM reservations r WHERE r.apartment_id = a.id
              AND r.estado IN ('pendiente_pago','revision_pago','confirmada')) AS reservas_activas
       FROM apartments a ORDER BY a.codigo`,
  );
  const sources = await query<{
    codigo: string;
    fuente: string;
    activo: boolean;
    ultima_sync: string | null;
    ultimo_estado: string | null;
  }>(
    `SELECT a.codigo, s.fuente, s.activo, s.ultima_sync::text AS ultima_sync, s.ultimo_estado
       FROM ical_sources s JOIN apartments a ON a.id = s.apartment_id
      WHERE a.activo = TRUE ORDER BY a.codigo, s.fuente`,
  );
  const icalTable = sources.length
    ? `<table><thead><tr><th>Departamento</th><th>Fuente</th><th>Activa</th><th>Última sincronización</th><th>Estado</th></tr></thead><tbody>
${sources
  .map(
    (row) => `<tr>
      <td>${esc(row.codigo)}</td>
      <td>${esc(row.fuente)}</td>
      <td>${row.activo ? "Sí" : "No"}</td>
      <td>${row.ultima_sync ? `${esc(humanDate(row.ultima_sync))} ${esc(humanTime(row.ultima_sync))}` : "—"}</td>
      <td>${row.ultimo_estado === "ok" ? '<span class="tag confirmada">ok</span>' : esc(row.ultimo_estado ?? "sin sincronizar")}</td>
    </tr>`,
  )
  .join("")}
</tbody></table>`
    : `<p class="muted">Sin fuentes iCal configuradas.</p>`;

  return `<h1>Catálogo</h1>
<p class="muted">Catálogo real de EUROCASAS. La disponibilidad se valida contra estas fuentes iCal.</p>
<table><thead><tr><th>Código</th><th>Nombre</th><th>Distrito</th><th>Precio/noche</th><th>Fotos</th><th>Reservas activas</th><th></th></tr></thead><tbody>
${rows
  .map(
    (row) => `<tr>
      <td>${esc(row.codigo)}</td>
      <td>${esc(row.nombre)}${row.es_demo ? ' <span class="tag">DEMO</span>' : ""}</td>
      <td>${esc(row.distrito)}</td>
      <td>${esc(money(row.precio_base))}</td>
      <td>${Number(row.fotos)}</td>
      <td>${Number(row.reservas_activas)}</td>
      <td>${row.activo ? "Activo" : "Inactivo"}</td>
    </tr>`,
  )
  .join("") || `<tr><td colspan="7" class="muted">Sin departamentos.</td></tr>`}
</tbody></table>

<h2>Calendarios iCal</h2>
${icalTable}`;
}

async function paymentsPage(): Promise<string> {
  const methods = await query<{
    id: number;
    metodo: string;
    entidad: string | null;
    titular: string | null;
    numero: string | null;
    instrucciones: string | null;
    activo: boolean;
  }>(`SELECT id, metodo, entidad, titular, numero, instrucciones, activo FROM payment_methods ORDER BY orden, id`);

  return `<h1>Métodos de pago</h1>
<div class="notice">El bot solo comparte los métodos con <strong>activo = sí</strong>. No inventes cuentas: completa los datos reales y activa los que correspondan.</div>
<table><thead><tr><th>Método</th><th>Entidad</th><th>Titular</th><th>Número</th><th>Activo</th><th></th></tr></thead><tbody>
${methods
  .map(
    (row) => `<tr>
      <td>${esc(row.metodo)}</td>
      <td>${esc(row.entidad ?? "")}</td>
      <td>${esc(row.titular ?? "")}</td>
      <td>${esc(row.numero ?? "")}</td>
      <td>${row.activo ? '<span class="tag confirmada">Sí</span>' : '<span class="tag">No</span>'}</td>
      <td><form class="inline" method="post" action="/admin/pagos/${row.id}/toggle"><button class="alt" type="submit">${
        row.activo ? "Desactivar" : "Activar"
      }</button></form></td>
    </tr>`,
  )
  .join("") || `<tr><td colspan="6" class="muted">Sin métodos registrados.</td></tr>`}
</tbody></table>

<h2>Agregar método</h2>
<form method="post" action="/admin/pagos" class="card">
  <div class="row">
    <div><label class="muted">Método</label><input name="metodo" placeholder="Yape" required></div>
    <div><label class="muted">Entidad</label><input name="entidad" placeholder="BCP"></div>
  </div>
  <div class="row">
    <div><label class="muted">Titular</label><input name="titular"></div>
    <div><label class="muted">Número / cuenta</label><input name="numero"></div>
  </div>
  <p><label class="muted">Instrucciones</label><textarea name="instrucciones" rows="2"></textarea></p>
  <button type="submit">Guardar (inactivo)</button>
</form>`;
}

function idParam(request: FastifyRequest): number {
  return Number((request.params as { id?: string }).id);
}

export function registerAdmin(app: FastifyInstance): void {
  app.register(formbody);

  app.addHook("onRequest", async (request: FastifyRequest, reply: FastifyReply) => {
    if (!request.url.startsWith("/admin")) return;
    if (authOk(request.headers.authorization)) return;
    await reply.header("WWW-Authenticate", 'Basic realm="EUROCASAS admin"').code(401).send("Autenticación requerida");
  });

  app.get("/", async (_request, reply) => reply.redirect("/admin"));
  app.get("/health", async (_request, reply) =>
    reply.send({ ok: true, db: dbKind(), evolution: evolutionStatus(), date: new Date().toISOString() }),
  );

  app.get("/admin", async (request, reply) => reply.type("text/html").send(layout("Resumen", await dashboard(request))));
  app.get("/admin/conversaciones", async (_request, reply) =>
    reply.type("text/html").send(layout("Conversaciones", await conversationsPage())),
  );
  app.get("/admin/conversaciones/:id", async (request, reply) =>
    reply.type("text/html").send(layout("Conversación", await conversationDetail(idParam(request)))),
  );
  app.get("/admin/reservas", async (_request, reply) =>
    reply.type("text/html").send(layout("Reservas", await reservationsPage())),
  );
  app.get("/admin/catalogo", async (_request, reply) =>
    reply.type("text/html").send(layout("Catálogo", await catalogPage())),
  );
  app.get("/admin/pagos", async (_request, reply) =>
    reply.type("text/html").send(layout("Pagos", await paymentsPage())),
  );

  app.post("/admin/conversaciones/:id/modo", async (request, reply) => {
    const body = request.body as { estado?: string };
    const estado = body.estado === "humano" ? "humano" : "bot";
    await query(`UPDATE conversations SET estado = $1 WHERE id = $2`, [estado, idParam(request)]);
    return reply.redirect(`/admin/conversaciones/${idParam(request)}`, 303);
  });

  app.post("/admin/reservas/:id/confirmar", async (request, reply) => {
    const id = idParam(request);
    const reservation = await one<{ codigo: string; conversation_id: number | null }>(
      `UPDATE reservations SET estado = 'confirmada', actualizado_en = now()
        WHERE id = $1 AND estado = 'revision_pago' RETURNING codigo, conversation_id`,
      [id],
    );
    if (reservation) {
      await query(
        `UPDATE payments SET estado = 'aprobado', revisado_por = $2, revisado_en = now()
          WHERE reservation_id = $1 AND estado = 'en_revision'`,
        [id, config.admin.user],
      );
      await query(
        `INSERT INTO audit_log (actor, accion, entidad, entidad_id, payload) VALUES ($1,'pago_aprobado','reservation',$2,$3)`,
        [config.admin.user, String(id), JSON.stringify({ codigo: reservation.codigo })],
      );
      if (reservation.conversation_id) {
        await notifyCustomer(
          reservation.conversation_id,
          `¡Buenas noticias! Validamos tu pago y tu reserva ${reservation.codigo} quedó CONFIRMADA. Te esperamos. 🙌`,
        ).catch((error: unknown) => log("[admin] no se pudo notificar:", error));
        await query(`UPDATE handoffs SET estado = 'atendido' WHERE conversation_id = $1 AND motivo = 'pago_por_revisar'`, [
          reservation.conversation_id,
        ]);
      }
    }
    return reply.redirect("/admin/reservas", 303);
  });

  app.post("/admin/reservas/:id/rechazar", async (request, reply) => {
    const id = idParam(request);
    const reservation = await one<{ codigo: string; conversation_id: number | null }>(
      `UPDATE reservations SET estado = 'rechazada', motivo_estado = 'pago observado por el equipo', actualizado_en = now()
        WHERE id = $1 AND estado = 'revision_pago' RETURNING codigo, conversation_id`,
      [id],
    );
    if (reservation) {
      await query(
        `UPDATE payments SET estado = 'rechazado', revisado_por = $2, revisado_en = now()
          WHERE reservation_id = $1 AND estado = 'en_revision'`,
        [id, config.admin.user],
      );
      await query(
        `INSERT INTO audit_log (actor, accion, entidad, entidad_id, payload) VALUES ($1,'pago_rechazado','reservation',$2,$3)`,
        [config.admin.user, String(id), JSON.stringify({ codigo: reservation.codigo })],
      );
      if (reservation.conversation_id) {
        await notifyCustomer(
          reservation.conversation_id,
          `Revisamos el comprobante de tu pre-reserva ${reservation.codigo} y no pudimos validarlo. Un asesor te contactará para regularizar el pago.`,
        ).catch(() => false);
      }
    }
    return reply.redirect("/admin/reservas", 303);
  });

  app.post("/admin/reservas/:id/cancelar", async (request, reply) => {
    const id = idParam(request);
    const reservation = await one<{ codigo: string; conversation_id: number | null }>(
      `UPDATE reservations SET estado = 'cancelada', motivo_estado = 'cancelada por el equipo', actualizado_en = now()
        WHERE id = $1 AND estado IN ('pendiente_pago','revision_pago','confirmada') RETURNING codigo, conversation_id`,
      [id],
    );
    if (reservation) {
      await query(
        `INSERT INTO audit_log (actor, accion, entidad, entidad_id, payload) VALUES ($1,'cancelacion_manual','reservation',$2,$3)`,
        [config.admin.user, String(id), JSON.stringify({ codigo: reservation.codigo })],
      );
    }
    return reply.redirect("/admin/reservas", 303);
  });

  app.post("/admin/pagos", async (request, reply) => {
    const body = request.body as Record<string, string | undefined>;
    if (body.metodo) {
      await query(
        `INSERT INTO payment_methods (metodo, entidad, titular, numero, instrucciones, activo, orden)
         VALUES ($1,$2,$3,$4,$5,FALSE,(SELECT coalesce(max(orden),0)+1 FROM payment_methods))`,
        [body.metodo, body.entidad ?? null, body.titular ?? null, body.numero ?? null, body.instrucciones ?? null],
      );
    }
    return reply.redirect("/admin/pagos", 303);
  });

  app.post("/admin/pagos/:id/toggle", async (request, reply) => {
    await query(`UPDATE payment_methods SET activo = NOT activo WHERE id = $1`, [idParam(request)]);
    return reply.redirect("/admin/pagos", 303);
  });

  app.get("/admin/evolution/diagnostico", async (request, reply) => {
    const base = (config.publicBaseUrl || `${request.protocol}://${request.headers.host ?? ""}`).replace(/\/+$/, "");
    return reply.send(await diagnostics(base));
  });

  app.post("/admin/evolution/prueba", async (request, reply) => {
    const body = request.body as { phone?: string; text?: string };
    const phone = (body.phone ?? "").replace(/\D/g, "");
    const text =
      (body.text ?? "").trim() ||
      "Prueba de EUROCASAS: si recibes este mensaje, el envío de WhatsApp funciona correctamente.";
    const wantsJson = String(request.headers.accept ?? "").includes("application/json");
    const back = (ok: boolean, msg: string): FastifyReply => {
      if (wantsJson) return reply.send({ ok, mensaje: msg });
      return reply.redirect(`/admin?wa=${ok ? "ok" : "fail"}&msg=${encodeURIComponent(msg)}`, 303);
    };
    if (!phone) return back(false, "Indica un teléfono con código de país, por ejemplo 51999888777.");
    const result = await sendText(phone, text);
    return result.ok
      ? back(true, `Mensaje enviado a ${phone} por WhatsApp.`)
      : back(false, `Evolution rechazó el envío a ${phone}: ${result.error ?? "sin detalle"}`);
  });

  app.post("/admin/evolution/webhook", async (request, reply) => {
    const body = request.body as { url?: string };
    const base = (config.publicBaseUrl || `${request.protocol}://${request.headers.host ?? ""}`).replace(/\/+$/, "");
    const url = (body.url ?? "").trim() || `${base}/webhook/evolution`;
    const back = (ok: boolean, msg: string): FastifyReply =>
      reply.redirect(`/admin?wa=${ok ? "ok" : "fail"}&msg=${encodeURIComponent(msg)}`, 303);
    if (!url.startsWith("https://")) return back(false, "La URL del webhook debe empezar con https://");
    const result = await setWebhook({ url, token: config.webhookToken || undefined });
    return result.ok
      ? back(true, `Webhook registrado en ${url}`)
      : back(false, `Evolution rechazó el registro: ${result.body.slice(0, 200)}`);
  });

  app.post("/admin/simular", async (request, reply) => {
    const body = request.body as { phone?: string; text?: string; nombre?: string; tipo?: string; mediaRef?: string };
    const phone = (body.phone ?? "").replace(/\D/g, "");
    const text = (body.text ?? "").trim();
    const tipo =
      body.tipo === "image" || body.tipo === "document" || body.tipo === "audio" || body.tipo === "video"
        ? body.tipo
        : "text";
    if (!phone || (!text && tipo === "text")) {
      return reply.code(400).send({ ok: false, error: "phone y text son obligatorios" });
    }

    const msgId = `sim-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const inbound: Inbound = {
      event: "messages.upsert",
      jid: `${phone}@s.whatsapp.net`,
      phone,
      name: body.nombre?.trim() || null,
      waMessageId: msgId,
      text,
      tipo,
      mediaRef: tipo === "text" ? null : (body.mediaRef?.trim() || msgId),
      fromMe: false,
      isGroup: false,
    };
    const result = await handleInbound(inbound, { dryRun: true });
    const wantsJson = String(request.headers.accept ?? "").includes("application/json");
    if (wantsJson) return reply.send({ ok: true, ...result });
    return reply.redirect("/admin", 303);
  });
}
