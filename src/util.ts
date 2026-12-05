const dayFmt = new Intl.DateTimeFormat("es-PE", {
  timeZone: process.env.TZ ?? "America/Lima",
  weekday: "short",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const dayFmtUtc = new Intl.DateTimeFormat("es-PE", {
  timeZone: "UTC",
  weekday: "short",
  day: "2-digit",
  month: "short",
  year: "numeric",
});

const timeFmt = new Intl.DateTimeFormat("es-PE", {
  timeZone: process.env.TZ ?? "America/Lima",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const moneyFmt = new Intl.NumberFormat("es-PE", {
  style: "currency",
  currency: "PEN",
  minimumFractionDigits: 2,
});

export const money = (value: number | string, currency = "PEN"): string => {
  const amount = typeof value === "string" ? Number(value) : value;
  if (currency !== "PEN") return `${currency} ${amount.toFixed(2)}`;
  return moneyFmt.format(Number.isFinite(amount) ? amount : 0);
};

export const humanDate = (date: string | Date): string => {
  // Las fechas de calendario (AAAA-MM-DD) se muestran tal cual, sin corrimiento por zona horaria.
  if (typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return dayFmtUtc.format(new Date(`${date}T12:00:00Z`));
  }
  return dayFmt.format(new Date(date));
};
export const humanTime = (date: string | Date): string => timeFmt.format(new Date(date));

export const isoDay = (date: Date): string => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.TZ ?? "America/Lima",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
};

export const todayIso = (): string => isoDay(new Date());

export const addDaysIso = (iso: string, days: number): string => {
  const date = new Date(`${iso}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

export const nightsBetween = (checkin: string, checkout: string): number => {
  const a = Date.parse(`${checkin}T00:00:00Z`);
  const b = Date.parse(`${checkout}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
};

export const isIsoDate = (value: unknown): value is string =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));

/** 51987654321 → 51987654321; ignora sufijos de JID y caracteres de formato. */
export const normalizePhone = (jid: string): string => jid.split("@")[0]?.replace(/\D/g, "") ?? "";

export const isGroupJid = (jid: string): boolean =>
  jid.includes("@g.us") || jid.includes("@broadcast") || jid === "status@broadcast";

export const truncate = (text: string, max = 260): string =>
  text.length <= max ? text : `${text.slice(0, max - 1)}…`;

export const slugify = (text: string): string =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const reservationCode = (): string => {
  let out = "";
  for (let i = 0; i < 6; i += 1) {
    out += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  }
  return `EC-${out}`;
};

export const maskSecret = (value: string): string => (value ? `${value.slice(0, 4)}***` : "(vacío)");

export const log = (...args: unknown[]): void => {
  console.log(new Date().toISOString(), ...args);
};

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);
