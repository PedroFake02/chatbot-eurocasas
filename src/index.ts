import Fastify from "fastify";
import { config, startWarnings } from "./config.js";
import { closeDb, initDb } from "./db.js";
import { registerAdmin } from "./http/admin.js";
import { registerWebhook } from "./http/webhook.js";
import { startScheduler } from "./jobs/scheduler.js";
import { syncCatalog } from "./seed.js";
import { log } from "./util.js";

async function main(): Promise<void> {
  await initDb();
  await syncCatalog();

  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024, trustProxy: true });

  registerAdmin(app);
  registerWebhook(app);

  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    log(`[http] ${request.method} ${request.url} → ${error.message}`);
    reply.code(error.statusCode ?? 500).send({ ok: false, error: "Error interno" });
  });

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ ok: false, error: "No encontrado" }));

  await app.listen({ port: config.port, host: "0.0.0.0" });

  for (const warning of startWarnings()) log(`[boot] aviso: ${warning}`);
  log(`[boot] escuchando en 0.0.0.0:${config.port}`);
  log(`[boot] webhook: POST /webhook/evolution · panel: /admin`);

  const stopScheduler = startScheduler();

  const shutdown = async (signal: string): Promise<void> => {
    log(`[boot] cerrando por ${signal}`);
    stopScheduler();
    await app.close();
    await closeDb();
    process.exit(0);
  };

  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  console.error("[boot] error fatal:", error);
  process.exit(1);
});
