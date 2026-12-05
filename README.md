# EUROCASAS · chatbot de WhatsApp

Esqueleto funcional del asistente de atención, ventas y pre-reservas de EUROCASAS, listo para correr en **Dokploy** con Docker Compose.

- Recibe mensajes por **webhook de Evolution API**.
- Ejecuta las **11 herramientas de negocio** contra Postgres (catálogo, fotos, cotización, disponibilidad, pre-reserva, pagos, cancelación, derivación…).
- Responde por Evolution API (`sendText` / `sendMedia`).
- Incluye un **panel de operación** (`/admin`) para tomar conversaciones, validar pagos y configurar métodos de pago.
- Funciona **sin LLM** en modo demo por reglas, y usa un LLM compatible con OpenAI si se configura la clave.

---

> Guía paso a paso (repositorio, dominio, webhook y pruebas): [`docs/despliegue-dokploy.md`](docs/despliegue-dokploy.md).

## 1. Arranque rápido en Dokploy

1. Sube este repositorio a tu Git (o usa el proveedor que ya tengas conectado a Dokploy).
2. En Dokploy: **Create Project → Compose**.
3. Apunta al repositorio y usa el `docker-compose.yml` incluido.
4. Carga las variables de entorno (sección 3). Como mínimo:
   - `POSTGRES_PASSWORD`
   - `ADMIN_PASSWORD`
   - `WEBHOOK_TOKEN`
   - `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE`
   - `PUBLIC_BASE_URL`
5. En **Domains**, agrega tu dominio apuntando al servicio `app`, puerto **3000**, con HTTPS.
6. Deploy. El contenedor aplica el esquema al arrancar, sincroniza el **catálogo real** (6 departamentos, fotos y métodos de pago) y descarga los calendarios iCal de Airbnb/Booking/Eurocasas cada 30 minutos.

Prueba que respondió:

```bash
curl https://bot.tudominio.com/health
# {"ok":true,"db":"postgres","evolution":{...}}
```

El panel queda en `https://bot.tudominio.com/admin` con `ADMIN_USER` / `ADMIN_PASSWORD`.

---

## 2. Conectar WhatsApp (Evolution API)

El webhook se registra **en la instancia** de Evolution que ya tienes conectada al WhatsApp de EUROCASAS.

`EVOLUTION_INSTANCE` debe ser el nombre exacto de esa instancia, con espacios y mayúsculas: si en Evolution se llama `Euro Tienda`, escribe `Euro Tienda`. La app lo codifica al llamar a la API. `EVOLUTION_API_URL` es la URL base de tu Evolution (por ejemplo `https://evo.tudominio.com`), y `EVOLUTION_API_KEY` es su `AUTHENTICATION_API_KEY`.

### Opción A: script incluido

```bash
EVOLUTION_API_URL=https://evo.tudominio.com \
EVOLUTION_API_KEY=tu_api_key \
EVOLUTION_INSTANCE=eurocasas \
WEBHOOK_URL=https://bot.tudominio.com/webhook/evolution \
WEBHOOK_TOKEN=el-mismo-de-la-app \
node scripts/register-webhook.mjs
```

### Opción B: curl

```bash
curl -X POST "https://evo.tudominio.com/webhook/set/eurocasas" \
  -H "apikey: TU_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "webhook": {
      "enabled": true,
      "url": "https://bot.tudominio.com/webhook/evolution",
      "byEvents": false,
      "base64": false,
      "events": ["MESSAGES_UPSERT", "CONNECTION_UPDATE"],
      "headers": { "x-webhook-token": "el-mismo-de-la-app" }
    }
  }'
```

Notas:

- El evento que importa es `MESSAGES_UPSERT`. El bot ignora grupos, estados y mensajes propios (`fromMe`).
- El header `x-webhook-token` se valida contra `WEBHOOK_TOKEN`. Si `WEBHOOK_TOKEN` queda vacío, el webhook acepta cualquier origen: úsalo solo en pruebas.
- La app responde `200` de inmediato y procesa en segundo plano, con deduplicación por `wa_message_id` (Evolution puede reintentar).

---

## 3. Variables de entorno

| Variable | Obligatoria | Descripción |
|---|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | sí | Credenciales del contenedor Postgres. |
| `DATABASE_URL` | sí | Se arma solo en el compose; fuera de Docker puedes definirla a mano. |
| `EVOLUTION_API_URL` | sí | URL base de Evolution, sin barra final. |
| `EVOLUTION_API_KEY` | sí | `AUTHENTICATION_API_KEY` global de Evolution. |
| `EVOLUTION_INSTANCE` | sí | Nombre exacto de la instancia conectada. |
| `WEBHOOK_TOKEN` | recomendado | Secreto compartido del webhook. |
| `PUBLIC_BASE_URL` | recomendado | Dominio público del bot. |
| `ADMIN_USER` / `ADMIN_PASSWORD` | sí | Credenciales del panel. |
| `AGENT_MODE` | no | `auto` (LLM si hay clave), `llm` o `demo`. Por defecto `auto`. |
| `OPENAI_API_KEY` | no | Si existe, el agente razona con LLM; si no, corre el modo demo por reglas. |
| `OPENAI_BASE_URL` / `OPENAI_MODEL` | no | Endpoint compatible OpenAI y modelo. |
| `PAYMENT_HOLD_HOURS` | no | Horas para pagar una pre-reserva. Por defecto 12. |
| `ALLOW_INTERNAL_ONLY` | no | Con `false` (por defecto en el compose) la disponibilidad se valida contra Airbnb/Booking/Eurocasas. `true` deja solo el calendario interno, para probar sin internet. |
| `ICAL_SYNC_ENABLED` | no | Activa la descarga de calendarios iCal. Por defecto `true`. |
| `ICAL_SYNC_MINUTES` | no | Frecuencia de sincronización iCal. Por defecto `30`. |
| `ICAL_TIMEOUT_MS` | no | Timeout por descarga de calendario. Por defecto `12000`. |
| `TZ` | no | Zona horaria (`America/Lima`). |
| `APP_PORT` | no | Puerto del host para el compose (por defecto `3000`). Con Dokploy y dominio no hace falta. |

Copia de referencia: `.env.example`.

---

## 4. Probar sin WhatsApp

En `/admin` hay un formulario **“Probar el bot sin WhatsApp”**: simula un mensaje entrante con el mismo pipeline del webhook (no envía nada a Evolution). También por API:

```bash
curl -u admin:TU_CLAVE -H 'Content-Type: application/json' -H 'Accept: application/json' \
  -X POST https://bot.tudominio.com/admin/simular \
  -d '{"phone":"51999888777","nombre":"Cliente Prueba","text":"Hola, busco departamento en Barranco"}'
```

Secuencia de prueba recomendada:

1. `Hola` → catálogo.
2. `1` → ficha del departamento.
3. `fotos` → envío de imágenes.
4. `Hay disponibilidad del 2027-01-10 al 2027-01-13 para 2 personas` → verificación + resumen.
5. `Sí, Juan Pérez` → pre-reserva con código `EC-XXXXXX`.
6. `Mi reserva EC-XXXXXX` → estado real.
7. `Quiero cancelar EC-XXXXXX` → pide confirmación; al confirmar, cancela solo si está `pendiente_pago`.
8. `Somos 3 personas` → deriva a asesor (capacidad máxima 2).

### Probar con WhatsApp real y diagnosticar

1. En `/admin`, tarjeta **WhatsApp · Evolution API**: la conexión debe decir `open` y el webhook debe mostrar **coincide**.
2. Pulsa **Registrar / actualizar webhook** y escribe desde otro celular al número de la instancia.
3. En **Últimos mensajes entrantes** el mensaje debe pasar de `recibido` a `respondido` en segundos; ahí mismo se ve el motivo cuando algo se ignora o el error exacto de Evolution.
4. Si no aparece nada, ejecuta el diagnóstico (lee las claves del entorno o de un `.env` en la raíz):

```bash
npm run probar                              # estado + batería de 44 comprobaciones
npm run probar -- --fix                     # vuelve a registrar el webhook
npm run probar -- --enviar=51999888777      # prueba el envío desde tu instancia
npm run probar -- --webhook=51999888777     # simula un entrante firmado y espera la respuesta
```

El script revisa instancia, conexión, webhook, token, modo del agente y últimos eventos, y después corre `scripts/test-flujo.mjs` contra el bot desplegado.

---

## 5. Qué hace el backend

### Herramientas (única vía de datos)

`buscar_catalogo`, `ver_departamento`, `enviar_fotos`, `cotizar`, `consultar_disponibilidad`, `crear_prereserva`, `consultar_reserva`, `cancelar_prereserva`, `metodos_pago`, `registrar_comprobante`, `derivar_asesor`.

El LLM solo interpreta y redacta: no puede inventar precios, disponibilidad ni estados porque todo dato sale de estas funciones.

### Reglas duras implementadas

- Capacidad máxima 2 huéspedes: por encima, no se reserva y se deriva.
- `crear_prereserva` exige: token de una verificación de disponibilidad del turno anterior, menos de 30 minutos de antigüedad, mensaje afirmativo del cliente y nombre completo. No se crea nada con un “sí” ambiguo.
- Disponibilidad = reservas internas + bloqueos de calendario + estado de sincronización de los iCal. Si una fuente externa está vencida o con error, responde **“no verificable”** y deriva; nunca asume disponible.
- Estados: `pendiente_pago → revision_pago → confirmada`, más `vencida`, `cancelada` y `rechazada`. La cancelación automática solo aplica a `pendiente_pago`; `revision_pago` y `confirmada` se derivan.
- El comprobante recibido pasa a `revision_pago`, no confirma el pago. La confirmación la hace una persona desde `/admin` (o desde la base, si se integra otro flujo).
- Vencimiento automático del plazo de pago cada minuto; el aviso al cliente solo se envía si la ventana de 24 h de WhatsApp sigue abierta.
- Toda operación sensible queda en `audit_log`; las solicitudes humanas, en `handoffs`.

### Panel `/admin`

- Resumen: reservas por estado, derivaciones abiertas, últimas conversaciones, estado de Evolution.
- Conversaciones: historial, contexto guardado, reservas del cliente, tomar/devolver el control humano, simular respuestas.
- Reservas: validar o rechazar pagos, cancelar.
- Catálogo: vista de departamentos, fotos y reservas activas.
- Pagos: alta y activación de métodos de pago (el bot solo comparte los activos).

---

## 6. Estructura

```
src/
  index.ts              arranque HTTP + scheduler
  config.ts             variables de entorno
  db.ts                 Postgres (pg) o PGlite embebido para pruebas
  types.ts              tipos de dominio
  domain/availability.ts cotización, capacidad y disponibilidad
  tools/index.ts        las 11 herramientas y sus validaciones
  agent/                LLM, modo demo por reglas, prompt del sistema
  evolution/            cliente HTTP y parser de webhooks
  http/webhook.ts       endpoint de Evolution + procesamiento
  http/admin.ts         panel de operación
  jobs/scheduler.ts     vencimiento de pre-reservas
db/schema.sql           esquema idempotente
prompts/prompt-maestro-eurocasas.txt   reglas de negocio (system prompt)
scripts/register-webhook.mjs
Dockerfile / docker-compose.yml
```

### Desarrollo local

```bash
npm install
DATABASE_URL=pglite://memory:// PORT=3000 ADMIN_PASSWORD=dev npm run dev
# o con Postgres:
DATABASE_URL=postgres://eurocasas:clave@localhost:5432/eurocasas npm run dev
```

`pglite://memory://` levanta base embebida en memoria, útil para probar sin Postgres (los datos se pierden al reiniciar).

---

## 7. Pendientes antes de producción

Esto es un esqueleto operativo, no el sistema terminado:

1. **Fotografías.** Se cargaron los enlaces de Google Drive de la hoja de fotos. WhatsApp/Evolution necesita URLs públicas y directas; si Drive devuelve una página de aviso en vez de la imagen, mueve las fotos a un bucket o a `eurocasas.net` y actualiza `apartment_photos`.
2. **Capacidad.** La hoja “Departamentos” dice 4 huéspedes, pero la ficha publicada (`Capacidad_confirmada`) y el prompt maestro fijan 2. El catálogo usa 2; si el dato correcto es otro, se cambia en `src/data/catalog.ts`.
3. **Calendarios iCal.** Se descargan y bloquean fechas cada 30 minutos; el estado por fuente se ve en `/admin/catalogo`. Si tu VPS no tiene salida a internet, pon `ALLOW_INTERNAL_ONLY=true` temporalmente.
4. **Comprobantes.** Se registra la referencia del mensaje de WhatsApp (`wa:<id>`), no se descarga ni almacena el archivo. Para conservar la imagen hay que usar el endpoint de media de Evolution y un bucket (R2/S3).
5. **Seguimiento comercial proactivo.** La ventana de 24 h impide escribir libremente pasado ese plazo: hace falta crear y aprobar plantillas de WhatsApp para los recordatorios de pago.
6. **Panel.** Es HTML server-rendered a propósito, para que el esqueleto despliegue rápido y sin build aparte. Si necesitas edición completa de catálogo, fotos y tarifas, el siguiente paso natural es un panel Next.js sobre la misma base.
7. **Escalado.** El scheduler corre dentro del mismo proceso; con más de una réplica conviene separarlo en un worker y usar `jobs` (la tabla ya existe) con bloqueo.
8. **LLM.** Sin `OPENAI_API_KEY` el bot responde con reglas (entiende saludos, catálogo, selección, fotos, fechas en formatos comunes, pagos, estados y cancelaciones). Para conversación abierta, configura la clave y prueba con mensajes reales.
9. **Verificación en Meta.** Si más adelante migras de Evolution a la Cloud API oficial, necesitas número verificado, plantillas y ventana de 24 h. Evolution evita ese trámite mientras uses una instancia con sesión de WhatsApp.
