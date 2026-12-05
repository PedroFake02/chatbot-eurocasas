import { pathToFileURL } from "node:url";
import { closeDb, initDb, one, query } from "./db.js";
import { CATALOG, PAYMENT_METHODS } from "./data/catalog.js";
import { log } from "./util.js";

export type SeedSummary = {
  departamentos: number;
  fotos: number;
  fuentesIcal: number;
  metodosPago: number;
  demoDesactivados: number;
};

/**
 * Sincroniza el catálogo real (idempotente). Se ejecuta en cada arranque:
 * - crea o actualiza los departamentos por código;
 * - reemplaza sus fotos;
 * - crea o actualiza las fuentes iCal de Airbnb / Booking / Eurocasas;
 * - agrega los métodos de pago que falten;
 * - desactiva cualquier catálogo DEMO anterior sin borrar sus reservas.
 */
export async function syncCatalog(): Promise<SeedSummary> {
  let fotos = 0;
  let fuentesIcal = 0;

  for (const item of CATALOG) {
    const apartment = await one<{ id: number }>(
      `INSERT INTO apartments
        (codigo, slug, nombre, distrito, direccion, referencia, descripcion, capacidad, habitaciones,
         camas, banos, precio_base, limpieza, moneda, estadia_minima, amenidades, activo, es_demo,
         mapa_url, web_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,TRUE,FALSE,$17,$18)
       ON CONFLICT (codigo) DO UPDATE SET
         slug = EXCLUDED.slug,
         nombre = EXCLUDED.nombre,
         distrito = EXCLUDED.distrito,
         direccion = EXCLUDED.direccion,
         referencia = EXCLUDED.referencia,
         descripcion = EXCLUDED.descripcion,
         capacidad = EXCLUDED.capacidad,
         habitaciones = EXCLUDED.habitaciones,
         camas = EXCLUDED.camas,
         banos = EXCLUDED.banos,
         precio_base = EXCLUDED.precio_base,
         limpieza = EXCLUDED.limpieza,
         moneda = EXCLUDED.moneda,
         estadia_minima = EXCLUDED.estadia_minima,
         amenidades = EXCLUDED.amenidades,
         activo = TRUE,
         es_demo = FALSE,
         mapa_url = EXCLUDED.mapa_url,
         web_url = EXCLUDED.web_url
       RETURNING id`,
      [
        item.codigo,
        item.slug,
        item.nombre,
        item.distrito,
        item.direccion,
        item.referencia,
        item.descripcion,
        item.capacidad,
        item.habitaciones,
        item.camas,
        item.banos,
        item.precio,
        item.limpieza,
        item.moneda,
        item.minNoches,
        JSON.stringify(item.amenidades),
        item.mapaUrl,
        item.webUrl,
      ],
    );
    if (!apartment) continue;

    await query(`DELETE FROM apartment_photos WHERE apartment_id = $1`, [apartment.id]);
    for (const [index, url] of item.fotos.entries()) {
      await query(
        `INSERT INTO apartment_photos (apartment_id, url, orden, descripcion) VALUES ($1, $2, $3, $4)`,
        [apartment.id, url, index, `${item.nombre} — foto ${index + 1}`],
      );
      fotos += 1;
    }

    for (const source of item.fuentes) {
      await query(
        `INSERT INTO ical_sources (apartment_id, fuente, url, activo)
         VALUES ($1, $2, $3, TRUE)
         ON CONFLICT (apartment_id, fuente) DO UPDATE SET url = EXCLUDED.url, activo = TRUE`,
        [apartment.id, source.fuente, source.url],
      );
      fuentesIcal += 1;
    }
  }

  let metodosPago = 0;
  for (const method of PAYMENT_METHODS) {
    const existing = await one<{ id: number }>(
      `SELECT id FROM payment_methods WHERE metodo = $1 AND numero = $2 LIMIT 1`,
      [method.metodo, method.numero],
    );
    if (existing) continue;
    await query(
      `INSERT INTO payment_methods (metodo, entidad, titular, numero, instrucciones, moneda, activo, orden)
       VALUES ($1, $2, $3, $4, $5, $6, TRUE, $7)`,
      [
        method.metodo,
        method.entidad,
        method.titular,
        method.numero,
        method.instrucciones,
        method.moneda,
        method.orden,
      ],
    );
    metodosPago += 1;
  }

  const codigos = CATALOG.map((item) => item.codigo);
  const placeholders = codigos.map((_, index) => `$${index + 1}`).join(", ");
  const demo = await query<{ codigo: string }>(
    `UPDATE apartments SET activo = FALSE
      WHERE es_demo = TRUE AND codigo NOT IN (${placeholders})
      RETURNING codigo`,
    codigos,
  );

  const summary: SeedSummary = {
    departamentos: CATALOG.length,
    fotos,
    fuentesIcal,
    metodosPago,
    demoDesactivados: demo.length,
  };
  log(
    `[seed] catálogo real sincronizado: ${summary.departamentos} departamentos, ` +
      `${summary.fotos} fotos, ${summary.fuentesIcal} fuentes iCal, ` +
      `${summary.metodosPago} métodos de pago nuevos` +
      (summary.demoDesactivados ? `, ${summary.demoDesactivados} DEMO desactivados` : ""),
  );
  return summary;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  initDb()
    .then(syncCatalog)
    .then(() => log("[seed] listo"))
    .finally(closeDb)
    .catch((error: unknown) => {
      console.error(error);
      process.exit(1);
    });
}
