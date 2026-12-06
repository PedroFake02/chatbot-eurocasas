export type Apartment = {
  id: number;
  codigo: string;
  slug: string;
  nombre: string;
  distrito: string;
  direccion: string | null;
  referencia: string | null;
  descripcion: string | null;
  capacidad: number;
  habitaciones: number | null;
  camas: number | null;
  banos: number | null;
  precio_base: string;
  limpieza: string;
  moneda: string;
  estadia_minima: number;
  amenidades: string[];
  activo: boolean;
  es_demo: boolean;
  mapa_url: string | null;
  web_url: string | null;
};

export type Reservation = {
  id: number;
  codigo: string;
  apartment_id: number;
  customer_id: number;
  conversation_id: number | null;
  huesped_nombre: string;
  checkin: string;
  checkout: string;
  huespedes: number;
  noches: number;
  precio_noche: string;
  limpieza: string;
  total: string;
  moneda: string;
  estado: ReservationStatus;
  expira_en: string;
  motivo_estado: string | null;
  creado_en: string;
  actualizado_en: string;
};

export type ReservationStatus =
  | "pendiente_pago"
  | "revision_pago"
  | "confirmada"
  | "vencida"
  | "cancelada"
  | "rechazada";

export type ConversationContext = {
  lastCatalog?: Array<{ n: number; slug: string; nombre: string; distrito: string; codigo?: string; destacados?: string[] }>;
  pendingAvailabilityDates?: { slug: string; checkin: string; checkout: string };
  pendingAvailabilityAlternative?: {
    slug: string;
    huespedes: number;
    options: Array<{ checkin: string; checkout: string; relation: "antes" | "después" }>;
  };
  selectedSlug?: string;
  lastQuote?: {
    slug: string;
    checkin: string;
    checkout: string;
    huespedes: number;
    noches: number;
    precioNoche: number;
    limpieza: number;
    total: number;
    /** Turno en que se emitió la cotización; permite solo continuarla en el turno inmediato. */
    turno?: number;
  };
  pendingConfirmation?: {
    token: string;
    slug: string;
    checkin: string;
    checkout: string;
    huespedes: number;
    noches: number;
    total: number;
    creadoEn: string;
    turno: number;
  };
  lastReservationCode?: string;
  lastIntent?: string;
  awaitingName?: boolean;
  draftName?: string;
  pendingCancelCode?: string;
  /** Turno en el que se preguntó la confirmación de cancelación. */
  pendingCancelTurno?: number;
  /** Referencia de un comprobante enviado antes de indicar el código de pre-reserva. */
  pendingReceiptRef?: string;
  /** True justo después de crear una pre-reserva ofreciendo los métodos de pago. */
  pendingPaymentOffer?: boolean;
  /** True mientras esperamos que un contacto nuevo indique su nombre al iniciar. */
  awaitingContactName?: boolean;
  /** Consulta inicial del cliente guardada mientras se solicita su nombre. */
  pendingInitialText?: string;
  pendingInitialMediaType?: "image" | "document";
  pendingInitialMediaRef?: string | null;
  /** El cliente pidió fotos; si aporta fechas en el siguiente mensaje, se prepara una cotización. */
  awaitingPhotoQuote?: boolean;
};

export type ToolMedia = { url: string; caption?: string };

export type ToolResult = {
  ok: boolean;
  /** Texto que el modelo usa para redactar; incluye datos verificados. */
  text: string;
  /** Versión lista para enviar tal cual al cliente (sin instrucciones internas). */
  customerText?: string;
  /** Contenido estructurado para depuración / auditoría. */
  data?: unknown;
  /** Imágenes que el runtime debe enviar antes del texto. */
  media?: ToolMedia[];
  /** La conversación pasa a atención humana. */
  handoff?: boolean;
};
