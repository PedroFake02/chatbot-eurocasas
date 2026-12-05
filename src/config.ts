const bool = (value: string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "si", "sí"].includes(value.toLowerCase());
};

const num = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export const config = {
  port: num(process.env.PORT, 3000),
  databaseUrl: process.env.DATABASE_URL ?? "pglite://memory://",

  evolution: {
    url: (process.env.EVOLUTION_API_URL ?? "").replace(/\/+$/, ""),
    apiKey: process.env.EVOLUTION_API_KEY ?? "",
    instance: process.env.EVOLUTION_INSTANCE ?? "eurocasas",
  },

  webhookToken: process.env.WEBHOOK_TOKEN ?? "",
  publicBaseUrl: (process.env.PUBLIC_BASE_URL ?? "").replace(/\/+$/, ""),

  agent: {
    mode: (process.env.AGENT_MODE ?? "auto").toLowerCase() as "auto" | "llm" | "demo",
    apiKey: process.env.OPENAI_API_KEY ?? "",
    baseUrl: (process.env.OPENAI_BASE_URL ?? "https://api.openai.com/v1").replace(/\/+$/, ""),
    model: process.env.OPENAI_MODEL ?? "gpt-4o-mini",
  },

  admin: {
    user: process.env.ADMIN_USER ?? "admin",
    password: process.env.ADMIN_PASSWORD ?? "admin",
  },

  ical: {
    enabled: bool(process.env.ICAL_SYNC_ENABLED, true),
    syncMinutes: num(process.env.ICAL_SYNC_MINUTES, 30),
    timeoutMs: num(process.env.ICAL_TIMEOUT_MS, 12_000),
  },

  paymentHoldHours: num(process.env.PAYMENT_HOLD_HOURS, 12),
  allowInternalOnly: bool(process.env.ALLOW_INTERNAL_ONLY, true),
  minNightsDefault: num(process.env.MIN_NIGHTS_DEFAULT, 1),
  timezone: process.env.TZ ?? "America/Lima",
  confirmationTtlMinutes: 30,
} as const;

export function useLlm(): boolean {
  if (config.agent.mode === "demo") return false;
  if (config.agent.mode === "llm") return true;
  return config.agent.apiKey.length > 0;
}

export function startWarnings(): string[] {
  const warnings: string[] = [];
  if (!config.evolution.url || !config.evolution.apiKey) {
    warnings.push("EVOLUTION_API_URL / EVOLUTION_API_KEY sin configurar: los envíos se registran pero no salen a WhatsApp.");
  }
  if (!config.webhookToken) {
    warnings.push("WEBHOOK_TOKEN vacío: el webhook acepta cualquier origen. Configúralo antes de exponerlo a internet.");
  }
  if (config.admin.password === "admin" || config.admin.password === "cambia-esta-clave") {
    warnings.push("ADMIN_PASSWORD por defecto: cambia las credenciales del panel /admin.");
  }
  if (config.allowInternalOnly) {
    warnings.push("ALLOW_INTERNAL_ONLY=true: la disponibilidad solo considera el calendario interno (modo demo).");
  }
  if (!config.ical.enabled) {
    warnings.push("ICAL_SYNC_ENABLED=false: los calendarios de Airbnb/Booking no se sincronizan.");
  }
  if (!useLlm()) {
    warnings.push("Sin OPENAI_API_KEY: el agente corre en modo demo (reglas), no con LLM.");
  }
  return warnings;
}
