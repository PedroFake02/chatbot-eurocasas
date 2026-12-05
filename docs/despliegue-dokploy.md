# Despliegue en Dokploy v0.31.6 y conexión del webhook

Esta guía cubre el camino completo: subir el código a un repositorio Git, desplegar el
`docker-compose.yml` en Dokploy y registrar la URL del webhook en Evolution API.

---

## 1. De dónde sale la URL del webhook

La URL **no** la entrega Evolution ni el panel: la forman **el dominio público que le
asignes a la app en Dokploy** más la ruta fija `/webhook/evolution`.

```
https://<dominio-del-bot>/webhook/evolution
```

Ejemplo, si en Dokploy el dominio es `bot.eurocasas.net`:

```
https://bot.eurocasas.net/webhook/evolution
```

Reglas:

- Es **HTTPS** y sin barra final.
- El dominio debe apuntar (DNS tipo `A`) a la IP del VPS donde corre Dokploy **antes**
  de pedir el certificado Let's Encrypt.
- La app escucha en el puerto **3000** dentro del contenedor: es el puerto interno que
  se pone en el dominio de Dokploy.
- `PUBLIC_BASE_URL` en las variables de entorno debe ser ese mismo dominio, sin barra
  final. El script de registro lo usa para armar la URL.

### Cómo comprobar que la URL responde

```bash
curl -i https://bot.eurocasas.net/webhook/evolution
```

Debe devolver `200` y:

```json
{"ok":true,"service":"eurocasas-bot"}
```

El `GET` no pide token; el `POST` sí. Si devuelve `502`/`404` el problema es de dominio,
red de Dokploy o de que la app no arrancó: revisa los logs del servicio `app`.

### Cómo registrar la URL en Evolution

Hay dos caminos; usa uno solo.

**A. Manager de Evolution (el más simple para pruebas)**

1. Abre `https://evolution-api.pedrovega.space/manager`.
2. Entra a la instancia **Euro Tienda** → pestaña **Webhook** (o *Integrations*).
3. Activa el webhook y pon:
   - **URL**: `https://bot.eurocasas.net/webhook/evolution`
   - **Eventos**: `MESSAGES_UPSERT` (el bot ignora el resto; opcionalmente
     `CONNECTION_UPDATE`).
   - **Headers**: `x-webhook-token: <el mismo WEBHOOK_TOKEN que pusiste en Dokploy>`
   - **Base64**: desactivado. **By events**: desactivado.
4. Guarda y envía un mensaje de WhatsApp al número de la instancia para probar.

**B. Script incluido (reproducible)**

Desde el VPS o desde tu máquina, con las variables de Evolution:

```bash
EVOLUTION_API_URL=https://evolution-api.pedrovega.space \
EVOLUTION_API_KEY=<AUTHENTICATION_API_KEY> \
EVOLUTION_INSTANCE="Euro Tienda" \
WEBHOOK_URL=https://bot.eurocasas.net/webhook/evolution \
WEBHOOK_TOKEN=<el mismo de Dokploy> \
node scripts/register-webhook.mjs
```

Debe imprimir `POST /webhook/set/Euro%20Tienda → 200`.

Notas:

- El nombre de la instancia se escribe **exacto**, con espacios y mayúsculas
  (`Euro Tienda`); la app y el script lo codifican al llamar a la API.
- La app **no** registra el webhook sola al arrancar: se registra una vez con el
  manager o con el script, y queda guardado en Evolution.
- Si `WEBHOOK_TOKEN` queda vacío, el endpoint acepta cualquier origen. No lo dejes
  vacío en un servidor público.

---

## 2. Subir el código a un repositorio Git

Dokploy despliega desde un repositorio. El proyecto no tiene remoto configurado, así
que el primer paso es crear el repositorio y subir el contenido.

1. En GitHub: **New repository** → nombre `eurocasas-bot` → **Private** → sin README
   ni .gitignore (el proyecto ya trae `.gitignore`).
2. En tu máquina, dentro de la carpeta del proyecto:

```bash
git init -b main
git add .
git commit -m "Chatbot EUROCASAS: catálogo real, iCal y despliegue Docker"
git remote add origin https://github.com/<usuario>/eurocasas-bot.git
git push -u origin main
```

3. La URL del repositorio es la que muestra el botón verde **Code → HTTPS**:

```
https://github.com/<usuario>/eurocasas-bot.git
```

Esa es la que se pega en Dokploy si usas el proveedor **Git**. No subas `.env`: ya está
en `.gitignore`, y las claves van en el panel de Dokploy.

---

## 3. Crear el servicio en Dokploy v0.31.6

1. **Projects** → abre o crea un proyecto (por ejemplo `eurocasas`).
2. **Create Service** → **Compose**.
3. Pestaña **General**:
   - **Name**: `eurocasas-bot`
   - **Provider**: `GitHub` (si conectaste la GitHub App de Dokploy) o `Git`
     (cualquier repo por HTTPS/SSH).
   - **Repository**: `https://github.com/<usuario>/eurocasas-bot.git`
   - **Branch**: `main`
   - **Compose Path**: `./docker-compose.yml`
   - **Compose Type**: **Docker Compose** (no *Stack*: la imagen se construye desde el
     `Dockerfile`).
4. **Save**.

Si el repositorio es privado y usas el proveedor **Git**, Dokploy necesita una **SSH
Key** (Settings → SSH Keys → Generate, y esa clave pública se agrega en GitHub →
Settings → SSH and GPG keys). Con la GitHub App no hace falta.

---

## 4. Variables de entorno

Pestaña **Environment** del servicio. Pega y completa:

```env
POSTGRES_USER=eurocasas
POSTGRES_PASSWORD=<clave-larga>
POSTGRES_DB=eurocasas

EVOLUTION_API_URL=https://evolution-api.pedrovega.space
EVOLUTION_API_KEY=<AUTHENTICATION_API_KEY de Evolution>
EVOLUTION_INSTANCE=Euro Tienda
WEBHOOK_TOKEN=<secreto-compartido>
PUBLIC_BASE_URL=https://bot.eurocasas.net

ADMIN_USER=admin
ADMIN_PASSWORD=<clave-del-panel>

AGENT_MODE=demo
OPENAI_API_KEY=
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_MODEL=gpt-4o-mini

PAYMENT_HOLD_HOURS=12
ALLOW_INTERNAL_ONLY=false
ICAL_SYNC_ENABLED=true
ICAL_SYNC_MINUTES=30
ICAL_TIMEOUT_MS=12000
TZ=America/Lima
```

- Arranca con `AGENT_MODE=demo` para probar el flujo sin gastar créditos ni depender
  del LLM. Cuando el flujo esté validado, pon `AGENT_MODE=auto` y la `OPENAI_API_KEY`.
- Las claves que se compartieron por chat conviene **rotarlas** antes de producción
  (OpenAI, Evolution y las de n8n).
- Dokploy escribe estas variables en un `.env` junto al compose y el compose las
  inyecta con `${VAR}`. No hace falta subir `.env` al repositorio.

---

## 5. Dominio

1. En tu DNS, crea un registro `A`: `bot.eurocasas.net` → IP del VPS.
2. En Dokploy, servicio → pestaña **Domains** → **Add Domain**:
   - **Host**: `bot.eurocasas.net`
   - **Path**: `/`
   - **Service Name**: `app` (la clave del servicio en el compose)
   - **Port**: `3000` (puerto interno del contenedor)
   - **HTTPS**: activado
   - **Certificate Provider**: `Let's Encrypt`
3. **Save** y vuelve a desplegar: en Compose los cambios de dominio se aplican al
   reconstruir, no en caliente.

Si el dominio responde `404` o `502` con la app arriba, revisa que el servicio `app`
esté en la red de Traefik. En Dokploy reciente se agrega sola; si tu instalación no lo
hace, añade al servicio `app` del compose:

```yaml
    networks:
      - dokploy-network

networks:
  dokploy-network:
    external: true
```

---

## 6. Deploy y verificación

1. Botón **Deploy**. La primera vez construye la imagen (`npm ci` + `tsc`) y puede
   tardar varios minutos.
2. Revisa los **logs** del servicio. Un arranque sano se ve así:

```
[seed] catálogo real sincronizado: 6 departamentos, 18 fotos, 16 fuentes iCal, 4 métodos de pago nuevos
[ical] 14/16 fuentes sincronizadas, 10 eventos vigentes, 2 errores
[boot] webhook: POST /webhook/evolution · panel: /admin
```

3. Comprueba salud y panel:

```bash
curl https://bot.eurocasas.net/health
# {"ok":true,"db":"postgres","evolution":{...}}

curl -I https://bot.eurocasas.net/admin   # 401 sin credenciales: correcto
```

4. Prueba el flujo sin WhatsApp, desde el panel (`/admin` → *Probar el bot sin
   WhatsApp*) o por API:

```bash
curl -u admin:<ADMIN_PASSWORD> -H 'Content-Type: application/json' \
  -H 'Accept: application/json' -X POST https://bot.eurocasas.net/admin/simular \
  -d '{"phone":"51999888777","nombre":"Cliente Prueba","text":"Hola, busco departamento en Barranco"}'
```

5. Recién entonces registra el webhook en Evolution (sección 1) y escribe desde un
   WhatsApp real.

---

## 7. Detalles del compose que conviene revisar en el VPS

- **Puerto publicado**: el compose usa `expose: ["3000"]`, no `ports:`. En Dokploy el
  tráfico entra por Traefik y el puerto `3000` del **host** es el del panel de Dokploy:
  publicarlo con `ports: - "3000:3000"` falla con `port is already allocated`. Si
  necesitas el puerto para depurar, usa `APP_PORT` con un valor libre (por ejemplo
  `3131`) y solo en un compose local.
- **Postgres**: usa el volumen `postgres_data`. No borres el volumen al redesplegar o
  perderás reservas y conversaciones.
- **Healthcheck**: el servicio `app` se marca sano con `GET /health`; si el contenedor
  se reinicia en bucle, mira los logs de `db` (credenciales) antes que los de `app`.
- **Una sola réplica**: el scheduler de vencimientos e iCal corre dentro del proceso.
  No escales `app` a más de una instancia sin separar el worker.

---

## 8. Errores frecuentes

**`failed to calculate checksum ... "/prompts": not found` o `failed to compute cache key`**

El repositorio no tiene todo el proyecto: solo se subieron los archivos de la raíz y
faltan las carpetas (`src/`, `db/`, `prompts/`, `scripts/`). Comprueba en GitHub que la
raíz muestre esas carpetas. Para arreglarlo, desde tu máquina:

```bash
cd <carpeta-con-el-proyecto-completo>   # la que trae src/, db/, prompts/, scripts/
git clone https://github.com/<usuario>/chatbot-eurocasas.git repo
cp -r Dockerfile docker-compose.yml package.json package-lock.json tsconfig.json \
      .dockerignore .gitignore .env.example README.md src db prompts scripts docs repo/
cd repo
git add -A
git commit -m "Agrega src, db, prompts y scripts"
git push origin main
```

O en la web de GitHub: **Add file → Upload files** y arrastra las **carpetas**
completas (Chrome permite arrastrar carpetas; Safari/Firefox no). Después vuelve a
pulsar **Deploy**. El aviso de capas `CACHED` es normal: son capas reutilizadas del
intento anterior; cuando cambia el contexto se reconstruyen solas.

**`bind for 0.0.0.0:3000 failed: port is already allocated`**

Dokploy usa el 3000 del host para su propio panel. El compose ya no publica ese
puerto; si editaste el archivo, deja solo `expose: ["3000"]`.

**`502 Bad Gateway` con el contenedor arriba**

El dominio debe apuntar al servicio `app` (no `db`) y al puerto interno `3000`. Tras
cambiar un dominio en Compose hay que redesplegar. Si usas *Isolated Deployments*,
revisa que la red creada por Dokploy esté asociada al servicio.

---

## 9. Lista de comprobación rápida

- [ ] Repositorio creado y `main` subido **con `src/`, `db/`, `prompts/` y `scripts/`**.
- [ ] Compose creado en Dokploy con `Compose Type = Docker Compose` y path `./docker-compose.yml`.
- [ ] Variables cargadas (sin `WEBHOOK_TOKEN` vacío, `ADMIN_PASSWORD` cambiada).
- [ ] DNS `A` apuntando al VPS y dominio con Let's Encrypt en el servicio `app`, puerto `3000`.
- [ ] `/health` responde y `/admin` pide credenciales.
- [ ] Simulación en `/admin` devuelve catálogo y ficha.
- [ ] Webhook registrado en Evolution con `x-webhook-token` y evento `MESSAGES_UPSERT`.
- [ ] Mensaje real desde WhatsApp responde.

---

## 10. Si el bot no responde en WhatsApp

Abre `/admin` y mira **Últimos mensajes entrantes**. Cada mensaje real deja un
registro con su estado:

| Lo que ves | Qué significa | Qué hacer |
| --- | --- | --- |
| No aparece ningún evento | El webhook no está registrado, apunta a otra URL/instancia o la instancia está desconectada. | `npm run probar -- --fix` y revisa que la conexión diga `open`. |
| `rechazado (token)` | Evolution envía un `x-webhook-token` distinto al `WEBHOOK_TOKEN` del bot. | Corrige la variable, redespliega y vuelve a registrar el webhook. |
| `ignorado · conversación en atención humana` | Un asesor tomó el control de ese chat. | `/admin → Conversaciones → Abrir → Devolver al bot`. |
| `ignorado · mensaje propio / grupo / duplicado` | Filtros normales: el bot no responde a sus propios envíos, a grupos ni repite un mensaje ya procesado. | Nada. |
| `no se pudo enviar` | El bot generó la respuesta pero Evolution la rechazó (API key, instancia o número). | Pulsa **Enviar por WhatsApp** en la tarjeta de Evolution para aislar el envío. |
| `error al procesar` | Falló el pipeline (base de datos, LLM, herramienta). | Revisa los logs del contenedor en Dokploy con la hora del evento. |
| `recibido` sin `respondido` | El mensaje llegó pero la respuesta no terminó. | Espera unos segundos y revisa los logs; el LLM tiene un tope de 50 s y cae a modo reglas. |

El diagnóstico completo, con tus claves:

```bash
npm run probar                              # estado + batería completa
npm run probar -- --fix                     # registra el webhook en la URL pública
npm run probar -- --enviar=51999888777      # envía un WhatsApp de prueba
npm run probar -- --webhook=51999888777     # POST firmado al webhook y espera la respuesta
```

Se puede ejecutar dentro del contenedor (Dokploy → servicio `app` → Terminal) sin
instalar nada, o en tu equipo con un `.env` que tenga `BASE`, `ADMIN_USER`,
`ADMIN_PASSWORD`, `WEBHOOK_TOKEN`, `EVOLUTION_API_URL`, `EVOLUTION_API_KEY`,
`EVOLUTION_INSTANCE` y `PUBLIC_BASE_URL`.

Si el webhook coincide y la instancia está `open` pero el mensaje real nunca
aparece, el problema está en Evolution: revisa en su manager que la instancia sea
la misma que `EVOLUTION_INSTANCE` y que el evento `MESSAGES_UPSERT` esté activo.
