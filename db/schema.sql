-- Esquema EUROCASAS. Idempotente: se ejecuta en cada arranque.

CREATE TABLE IF NOT EXISTS apartments (
  id              BIGSERIAL PRIMARY KEY,
  codigo          TEXT NOT NULL UNIQUE,
  slug            TEXT NOT NULL UNIQUE,
  nombre          TEXT NOT NULL,
  distrito        TEXT NOT NULL,
  direccion       TEXT,
  referencia      TEXT,
  descripcion     TEXT,
  capacidad       INTEGER NOT NULL DEFAULT 2,
  habitaciones    INTEGER,
  camas           INTEGER,
  banos           INTEGER,
  precio_base     NUMERIC(10,2) NOT NULL,
  limpieza        NUMERIC(10,2) NOT NULL DEFAULT 0,
  moneda          TEXT NOT NULL DEFAULT 'PEN',
  estadia_minima  INTEGER NOT NULL DEFAULT 1,
  amenidades      JSONB NOT NULL DEFAULT '[]'::jsonb,
  activo          BOOLEAN NOT NULL DEFAULT TRUE,
  es_demo         BOOLEAN NOT NULL DEFAULT FALSE,
  mapa_url        TEXT,
  web_url         TEXT,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Migración para bases creadas antes del catálogo real.
ALTER TABLE apartments ADD COLUMN IF NOT EXISTS mapa_url TEXT;
ALTER TABLE apartments ADD COLUMN IF NOT EXISTS web_url TEXT;

CREATE TABLE IF NOT EXISTS apartment_photos (
  id            BIGSERIAL PRIMARY KEY,
  apartment_id  BIGINT NOT NULL REFERENCES apartments(id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  orden         INTEGER NOT NULL DEFAULT 0,
  descripcion   TEXT
);
CREATE INDEX IF NOT EXISTS idx_photos_apartment ON apartment_photos(apartment_id, orden);

-- Tarifas por rango de fechas (si no hay rango aplicable se usa precio_base).
CREATE TABLE IF NOT EXISTS rates (
  id            BIGSERIAL PRIMARY KEY,
  apartment_id  BIGINT NOT NULL REFERENCES apartments(id) ON DELETE CASCADE,
  desde         DATE NOT NULL,
  hasta         DATE NOT NULL,
  precio_noche  NUMERIC(10,2) NOT NULL,
  min_noches    INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_rates_apartment ON rates(apartment_id, desde, hasta);

-- Bloqueos de calendario: reservas internas y eventos importados de iCal.
CREATE TABLE IF NOT EXISTS calendar_blocks (
  id            BIGSERIAL PRIMARY KEY,
  apartment_id  BIGINT NOT NULL REFERENCES apartments(id) ON DELETE CASCADE,
  fuente        TEXT NOT NULL DEFAULT 'interna',
  inicio        DATE NOT NULL,
  fin           DATE NOT NULL,
  uid_externo   TEXT,
  reservation_id BIGINT,
  sincronizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_calendar_block_external
  ON calendar_blocks(apartment_id, fuente, uid_externo)
  WHERE uid_externo IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_calendar_blocks_dates ON calendar_blocks(apartment_id, inicio, fin);

-- Fuentes iCal externas (Airbnb, Booking, Google Calendar).
CREATE TABLE IF NOT EXISTS ical_sources (
  id            BIGSERIAL PRIMARY KEY,
  apartment_id  BIGINT NOT NULL REFERENCES apartments(id) ON DELETE CASCADE,
  fuente        TEXT NOT NULL,
  url           TEXT NOT NULL,
  ultima_sync   TIMESTAMPTZ,
  ultimo_estado TEXT,
  activo        BOOLEAN NOT NULL DEFAULT TRUE,
  UNIQUE (apartment_id, fuente)
);

CREATE TABLE IF NOT EXISTS customers (
  id          BIGSERIAL PRIMARY KEY,
  wa_jid      TEXT NOT NULL UNIQUE,
  telefono    TEXT NOT NULL,
  nombre      TEXT,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Base de datos de contactos comerciales (nombre real, teléfono y fecha de ingreso).
CREATE TABLE IF NOT EXISTS contacts (
  id             BIGSERIAL PRIMARY KEY,
  customer_id    BIGINT UNIQUE REFERENCES customers(id) ON DELETE CASCADE,
  telefono       TEXT NOT NULL UNIQUE,
  nombre         TEXT NOT NULL,
  fecha_ingreso  TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_contacts_fecha ON contacts(fecha_ingreso DESC);

CREATE TABLE IF NOT EXISTS conversations (
  id                BIGSERIAL PRIMARY KEY,
  customer_id       BIGINT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  estado            TEXT NOT NULL DEFAULT 'bot'
                    CHECK (estado IN ('bot', 'humano', 'cerrada')),
  contexto          JSONB NOT NULL DEFAULT '{}'::jsonb,
  turno             INTEGER NOT NULL DEFAULT 0,
  ultimo_mensaje_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  creado_en         TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (customer_id)
);

CREATE TABLE IF NOT EXISTS messages (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  wa_message_id   TEXT UNIQUE,
  direccion       TEXT NOT NULL CHECK (direccion IN ('in', 'out')),
  rol             TEXT NOT NULL CHECK (rol IN ('user', 'assistant', 'system', 'tool')),
  contenido       TEXT NOT NULL DEFAULT '',
  tipo            TEXT NOT NULL DEFAULT 'text',
  media_ref       TEXT,
  crudo           JSONB,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, id);

CREATE TABLE IF NOT EXISTS reservations (
  id            BIGSERIAL PRIMARY KEY,
  codigo        TEXT NOT NULL UNIQUE,
  apartment_id  BIGINT NOT NULL REFERENCES apartments(id),
  customer_id   BIGINT NOT NULL REFERENCES customers(id),
  conversation_id BIGINT REFERENCES conversations(id),
  huesped_nombre TEXT NOT NULL,
  checkin       DATE NOT NULL,
  checkout      DATE NOT NULL,
  huespedes     INTEGER NOT NULL,
  noches        INTEGER NOT NULL,
  precio_noche  NUMERIC(10,2) NOT NULL,
  limpieza      NUMERIC(10,2) NOT NULL DEFAULT 0,
  total         NUMERIC(10,2) NOT NULL,
  moneda        TEXT NOT NULL DEFAULT 'PEN',
  estado        TEXT NOT NULL DEFAULT 'pendiente_pago'
                CHECK (estado IN ('pendiente_pago','revision_pago','confirmada','vencida','cancelada','rechazada')),
  expira_en     TIMESTAMPTZ NOT NULL,
  motivo_estado TEXT,
  creado_en     TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_reservations_dates ON reservations(apartment_id, checkin, checkout);
CREATE INDEX IF NOT EXISTS idx_reservations_estado ON reservations(estado, expira_en);

CREATE TABLE IF NOT EXISTS payments (
  id              BIGSERIAL PRIMARY KEY,
  reservation_id  BIGINT NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
  monto           NUMERIC(10,2),
  metodo          TEXT,
  comprobante_ref TEXT,
  estado          TEXT NOT NULL DEFAULT 'en_revision'
                  CHECK (estado IN ('en_revision','aprobado','observado','rechazado')),
  revisado_por    TEXT,
  revisado_en     TIMESTAMPTZ,
  nota            TEXT,
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payment_methods (
  id          BIGSERIAL PRIMARY KEY,
  metodo      TEXT NOT NULL,
  entidad     TEXT,
  titular     TEXT,
  numero      TEXT,
  instrucciones TEXT,
  moneda      TEXT NOT NULL DEFAULT 'PEN',
  activo      BOOLEAN NOT NULL DEFAULT FALSE,
  orden       INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS handoffs (
  id              BIGSERIAL PRIMARY KEY,
  conversation_id BIGINT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  motivo          TEXT NOT NULL,
  resumen         TEXT,
  estado          TEXT NOT NULL DEFAULT 'abierto'
                  CHECK (estado IN ('abierto','atendido','cerrado')),
  creado_en       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_handoffs_estado ON handoffs(estado, creado_en);

CREATE TABLE IF NOT EXISTS audit_log (
  id          BIGSERIAL PRIMARY KEY,
  actor       TEXT NOT NULL DEFAULT 'sistema',
  accion      TEXT NOT NULL,
  entidad     TEXT,
  entidad_id  TEXT,
  payload     JSONB,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ical_sources_sync ON ical_sources(activo, ultima_sync);

CREATE TABLE IF NOT EXISTS jobs (
  id          BIGSERIAL PRIMARY KEY,
  tipo        TEXT NOT NULL,
  payload     JSONB NOT NULL DEFAULT '{}'::jsonb,
  ejecutar_en TIMESTAMPTZ NOT NULL DEFAULT now(),
  estado      TEXT NOT NULL DEFAULT 'pendiente'
              CHECK (estado IN ('pendiente','corriendo','hecho','error')),
  intentos    INTEGER NOT NULL DEFAULT 0,
  ultimo_error TEXT,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_jobs_pending ON jobs(estado, ejecutar_en);

-- Diagnóstico del webhook: qué llegó, qué se ignoró y qué se respondió.
CREATE TABLE IF NOT EXISTS webhook_events (
  id          BIGSERIAL PRIMARY KEY,
  evento      TEXT,
  jid         TEXT,
  telefono    TEXT,
  tipo        TEXT,
  estado      TEXT NOT NULL,
  motivo      TEXT,
  respuesta   TEXT,
  error       TEXT,
  creado_en   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_created ON webhook_events(creado_en DESC);
