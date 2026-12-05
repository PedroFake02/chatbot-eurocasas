#!/usr/bin/env node
/**
 * Diagnóstico del bot EUROCASAS con TUS claves y tokens.
 *
 * Revisa el estado real (instancia de Evolution, webhook registrado, token,
 * modo del agente y últimos eventos), puede corregir el webhook y ejecutar la
 * batería completa de pruebas contra el bot desplegado.
 *
 * Uso:
 *   node scripts/probar.mjs
 *   node scripts/probar.mjs --fix
 *   node scripts/probar.mjs --enviar=51999888777
 *   node scripts/probar.mjs --webhook=51999888777
 *   node scripts/probar.mjs --no-bateria --verbose
 *
 * Variables (también se leen de un .env en la raíz del proyecto):
 *   BASE               URL del bot. Por defecto PUBLIC_BASE_URL o http://127.0.0.1:3000
 *   ADMIN_USER / ADMIN_PASSWORD   credenciales del panel /admin
 *   WEBHOOK_TOKEN      secreto del webhook
 *   PUBLIC_BASE_URL    se usa para calcular la URL esperada del webhook
 *
 * Requiere Node 20 o superior (usa fetch nativo).
 */

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function loadDotEnv() {
  try {
    const content = readFileSync(new URL("../.env", import.meta.url), "utf8");
    for (const line of content.split("\n")) {
      const match = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (!match) continue;
      const [, key, raw] = match;
      if (process.env[key] !== undefined) continue;
      process.env[key] = raw.replace(/^["']|["']$/g, "");
    }
  } catch {
    /* sin .env: se usan las variables del entorno */
  }
}

loadDotEnv();

const args = process.argv.slice(2);
const flag = (name) => args.find((item) => item === `--${name}`) !== undefined;
const option = (name) => {
  const found = args.find((item) => item.startsWith(`--${name}=`));
  return found ? found.slice(name.length + 3).trim() : null;
};

const BASE = (process.env.BASE ?? process.env.PUBLIC_BASE_URL ?? "http://127.0.0.1:3000").replace(/\/+$/, "");
const USER = process.env.ADMIN_USER ?? "admin";
const PASS = process.env.ADMIN_PASSWORD ?? "";
const TOKEN = process.env.WEBHOOK_TOKEN ?? "";
const AUTH = "Basic " + Buffer.from(`${USER}:${PASS}`).toString("base64");
const VERBOSE = flag("verbose");

let passed = 0;
let failed = 0;
let warned = 0;

function ok(name, detail) {
  passed += 1;
  console.log(`  ✅ ${name}${detail ? ` — ${detail}` : ""}`);
}
function bad(name, detail) {
  failed += 1;
  console.log(`  ❌ ${name}${detail ? `\n     → ${detail}` : ""}`);
}
function warn(name, detail) {
  warned += 1;
  console.log(`  ⚠️  ${name}${detail ? `\n     → ${detail}` : ""}`);
}
const mask = (value) => (value ? `${value.slice(0, 4)}…${value.slice(-2)}` : "(vacío)");

async function call(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    ...options,
    headers: { Accept: "application/json", Authorization: AUTH, ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  let json = null;
  try {
    json = JSON.parse(body);
  } catch {
    json = null;
  }
  return { status: response.status, body, json };
}

async function postForm(path, fields) {
  return call(path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
}

function printDiagnostics(diag) {
  const evo = diag.evolution;
  console.log("\nEstado del servicio");
  ok("El bot responde", `/health · base de datos: ${diag.db}`);
  ok(
    "Agente",
    `modo ${diag.agent.mode}${diag.agent.llmActive ? ` · LLM ${diag.agent.model}` : " · reglas (sin OPENAI_API_KEY)"}${
      diag.agent.apiKeyConfigured ? "" : " · sin clave"
    }`,
  );

  console.log("\nEvolution API");
  if (!evo.urlConfigured || !evo.keyConfigured) {
    bad("Evolution sin configurar", "Faltan EVOLUTION_API_URL y/o EVOLUTION_API_KEY en el entorno del bot.");
  } else {
    const state = evo.connection.state;
    if (evo.connection.ok && state === "open") ok("Instancia conectada", evo.instance);
    else if (evo.connection.ok) bad("Instancia no conectada", `estado: ${state ?? "desconocido"} · escanea el QR en Evolution`);
    else bad("No se pudo consultar la instancia", evo.connection.detail);
  }

  if (evo.instances.length > 0) {
    console.log("  Instancias de Evolution:");
    for (const item of evo.instances) {
      console.log(
        `    · ${item.name}${item.name === evo.instance ? "  ← la configurada" : ""} · ${item.state ?? "sin estado"}${
          item.number ? ` · +${item.number}` : ""
        }`,
      );
    }
    if (!evo.instances.some((item) => item.name === evo.instance)) {
      bad(
        "EVOLUTION_INSTANCE no coincide con ninguna instancia",
        `Configurada "${evo.instance}". Usa el nombre exacto de la lista (mayúsculas y espacios incluidos).`,
      );
    }
  } else if (evo.instancesError) {
    warn("No se pudo listar instancias", evo.instancesError);
  }

  console.log("\nWebhook");
  if (!evo.webhook.ok) {
    bad("No se pudo leer el webhook", evo.webhook.raw.slice(0, 200));
  } else if (!evo.webhook.url) {
    bad("La instancia no tiene webhook", "Sin webhook los mensajes entrantes nunca llegan al bot. Usa --fix.");
  } else {
    console.log(`  · URL registrada: ${evo.webhook.url}`);
    console.log(`  · URL esperada:   ${diag.expectedWebhookUrl ?? "(falta PUBLIC_BASE_URL)"}`);
    console.log(`  · Eventos:        ${(evo.webhook.events ?? []).join(", ") || "(sin eventos)"}`);
    console.log(`  · Header token:   ${Object.keys(evo.webhook.headers ?? {}).join(", ") || "(ninguno)"}`);
    if (evo.webhookMatches) ok("El webhook coincide con la URL pública");
    else bad("El webhook apunta a otra URL", "Los mensajes se pierden. Usa --fix para registrarlo de nuevo.");
    if (evo.webhook.enabled === false) bad("El webhook está desactivado");
    if (!(evo.webhook.events ?? []).includes("MESSAGES_UPSERT")) {
      warn("Falta el evento MESSAGES_UPSERT", "El webhook no recibirá los mensajes nuevos. Usa --fix.");
    }
    if (TOKEN && Object.keys(evo.webhook.headers ?? {}).every((key) => key.toLowerCase() !== "x-webhook-token")) {
      warn("Evolution no reenvía el header del token", "El bot también acepta la API key global; si sigue fallando, usa --fix.");
    }
  }
  if (!TOKEN) warn("WEBHOOK_TOKEN vacío", "El webhook acepta cualquier origen.");

  if (diag.lastEvents?.length) {
    console.log("\nÚltimos eventos recibidos");
    for (const item of diag.lastEvents.slice(0, 8)) {
      const detail = (item.error ?? item.motivo ?? item.respuesta ?? "").replace(/\s+/g, " ").slice(0, 90);
      console.log(`  · ${item.creado_en.slice(0, 19)} · ${item.telefono ?? "—"} · ${item.estado}${detail ? ` · ${detail}` : ""}`);
    }
    const lastReply = diag.lastEvents.find((item) => item.estado === "procesado");
    if (lastReply?.respuesta) {
      console.log(`\n  Última respuesta del bot: ${lastReply.respuesta.replace(/\s+/g, " ").slice(0, 200)}`);
    }
    const lastError = diag.lastEvents.find((item) => item.estado === "error" || item.estado === "error_envio");
    if (lastError) {
      console.log(`\n  Último error: ${(lastError.error ?? "").slice(0, 300)}`);
    }
    const human = diag.lastEvents.find((item) => /atención humana/.test(item.motivo ?? ""));
    if (human) {
      warn("Hay mensajes ignorados porque el chat está en atención humana", "En /admin → Conversación → «Devolver al bot».");
    }
  } else {
    warn(
      "Todavía no llegó ningún mensaje al bot",
      "Escribe al número de la instancia y actualiza esta prueba. Si nada aparece: webhook, instancia o token.",
    );
  }

  for (const problem of diag.warnings ?? []) {
    console.log(`  → ${problem}`);
  }
}

async function sendTest(phone) {
  console.log(`\nEnvío de WhatsApp de prueba a ${phone}`);
  const result = await postForm("/admin/evolution/prueba", { phone });
  if (result.status === 401) return bad("Credenciales del panel incorrectas", "Revisa ADMIN_USER y ADMIN_PASSWORD.");
  const body = result.json ?? {};
  if (result.status >= 300 && result.status < 400) {
    return warn("El panel respondió con redirección", "Abre /admin para ver el resultado del envío.");
  }
  if (body.ok) ok("Evolution aceptó el mensaje", "Revisa el WhatsApp del número indicado.");
  else bad("Evolution rechazó el envío", body.mensaje ?? result.body.slice(0, 200));
}

async function simulateInbound(phone) {
  console.log(`\nMensaje entrante simulado desde ${phone} (el bot responderá por WhatsApp)`);
  const payload = {
    event: "messages.upsert",
    instance: process.env.EVOLUTION_INSTANCE ?? "eurocasas",
    data: {
      key: { remoteJid: `${phone}@s.whatsapp.net`, fromMe: false, id: `PRB-${Date.now()}` },
      pushName: "Prueba de despliegue",
      message: { conversation: "Hola, quiero ver el catálogo" },
    },
  };
  const url = `${BASE}/webhook/evolution${TOKEN ? `?token=${encodeURIComponent(TOKEN)}` : ""}`;
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    return bad("No se pudo enviar el webhook simulado", error.message);
  }
  const body = await response.text();
  if (response.status === 401) {
    return bad("El webhook rechazó el token", "WEBHOOK_TOKEN no coincide con el del bot. Corrige la variable y usa --fix.");
  }
  if (!response.ok) return bad("El webhook devolvió error", `HTTP ${response.status}: ${body.slice(0, 200)}`);
  ok("Webhook aceptado", body.slice(0, 120));

  console.log("  Esperando la respuesta del bot…");
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    const diag = await call("/admin/evolution/diagnostico");
    const event = diag.json?.lastEvents?.find((item) => item.telefono === phone && item.estado !== "recibido");
    if (!event) continue;
    if (event.estado === "procesado") {
      ok("El bot respondió", (event.respuesta ?? "").replace(/\s+/g, " ").slice(0, 220));
      return;
    }
    if (event.estado === "ignorado") {
      return warn("El bot ignoró el mensaje", `${event.motivo ?? "sin motivo"} (revisa el modo de la conversación)`);
    }
    return bad("El bot no pudo responder", `${event.estado}: ${event.error ?? event.motivo ?? "sin detalle"}`);
  }
  bad("Sin respuesta en 20 s", "El webhook llegó pero no se registró respuesta; revisa los logs del contenedor.");
}

async function fixWebhook(diag) {
  console.log("\nCorrigiendo el webhook");
  const url = diag.expectedWebhookUrl;
  if (!url) return bad("No se puede corregir", "Define PUBLIC_BASE_URL con tu dominio público.");
  if (!url.startsWith("https://")) return bad("PUBLIC_BASE_URL debe ser https", url);
  const result = await postForm("/admin/evolution/webhook", { url });
  if (result.status === 401) return bad("Credenciales del panel incorrectas");
  if (result.status >= 300 && result.status < 400) {
    const again = await call("/admin/evolution/diagnostico");
    if (again.json?.evolution?.webhookMatches) ok("Webhook registrado", url);
    else bad("Sigue sin coincidir", "Revisa la respuesta de Evolution en el panel /admin.");
    return;
  }
  if (result.json?.ok) ok("Webhook registrado", url);
  else bad("No se pudo registrar", result.body.slice(0, 300));
}

function runBattery() {
  console.log("\nBatería completa de pruebas del flujo");
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["scripts/test-flujo.mjs", ...(VERBOSE ? ["--verbose"] : [])], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, BASE, ADMIN_USER: USER, ADMIN_PASSWORD: PASS, WEBHOOK_TOKEN: TOKEN },
      stdio: "inherit",
    });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", (error) => {
      bad("No se pudo ejecutar la batería", error.message);
      resolve(1);
    });
  });
}

async function main() {
  console.log(`\n🔎 Diagnóstico de EUROCASAS en ${BASE}`);
  console.log(`   panel: ${USER} · token webhook: ${mask(TOKEN)} · Evolution: ${mask(process.env.EVOLUTION_API_KEY ?? "")}`);

  let diag;
  try {
    const health = await call("/health");
    if (!health.json?.ok) {
      bad("El bot no responde en /health", health.body.slice(0, 200));
      console.log("\nRevisa que el contenedor esté arriba y que BASE/PUBLIC_BASE_URL sea correcto.");
      process.exitCode = 1;
      return;
    }
    const response = await call("/admin/evolution/diagnostico");
    if (response.status === 401) {
      bad("Credenciales del panel incorrectas", "Define ADMIN_USER y ADMIN_PASSWORD iguales a los del despliegue.");
      process.exitCode = 1;
      return;
    }
    if (!response.json) {
      bad("El panel no devolvió diagnóstico", `HTTP ${response.status}: ${response.body.slice(0, 160)}`);
      process.exitCode = 1;
      return;
    }
    diag = response.json;
  } catch (error) {
    bad("No se pudo conectar", `${error.message}\n     Revisa BASE y que el despliegue esté arriba.`);
    process.exitCode = 1;
    return;
  }

  printDiagnostics(diag);

  if (flag("fix")) {
    await fixWebhook(diag);
    const again = await call("/admin/evolution/diagnostico");
    if (again.json) diag = again.json;
  }

  const sendTo = option("enviar");
  if (sendTo) await sendTest(sendTo.replace(/\D/g, ""));

  const inboundFrom = option("webhook");
  if (inboundFrom) await simulateInbound(inboundFrom.replace(/\D/g, ""));

  let batteryCode = 0;
  if (!flag("no-bateria")) batteryCode = await runBattery();

  console.log("\n───────────────────────────────");
  console.log(`Diagnóstico: ${passed} correctas, ${failed} fallidas, ${warned} avisos`);
  console.log(
    "Siguiente paso: en /admin revisa «Últimos mensajes entrantes». Un mensaje real debe pasar de «recibido» a «respondido».",
  );
  if (failed > 0 || batteryCode !== 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("Error del diagnóstico:", error);
  process.exitCode = 1;
});
