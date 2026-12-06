import { isGroupJid, normalizePhone } from "../util.js";

export type Inbound = {
  event: string;
  jid: string;
  phone: string;
  name: string | null;
  waMessageId: string;
  text: string;
  tipo: "text" | "image" | "document" | "audio" | "video" | "unsupported";
  mediaRef: string | null;
  fromMe: boolean;
  isGroup: boolean;
};

type AnyRecord = Record<string, unknown>;

const asRecord = (value: unknown): AnyRecord | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as AnyRecord) : null;

function unwrapMessage(message: AnyRecord | null): AnyRecord | null {
  let current = message;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const inner =
      asRecord(asRecord(current.ephemeralMessage)?.message) ??
      asRecord(asRecord(current.viewOnceMessage)?.message) ??
      asRecord(asRecord(current.viewOnceMessageV2)?.message) ??
      asRecord(asRecord(current.viewOnceMessageV2Extension)?.message) ??
      asRecord(asRecord(current.documentWithCaptionMessage)?.message) ??
      asRecord(asRecord(asRecord(asRecord(current.editedMessage)?.message)?.protocolMessage)?.editedMessage);
    if (!inner) break;
    current = inner;
  }
  return current;
}

function textFromMessage(rawMessage: AnyRecord | null): { text: string; tipo: Inbound["tipo"] } {
  const message = unwrapMessage(rawMessage);
  if (!message) return { text: "", tipo: "unsupported" };

  if (typeof message.conversation === "string") {
    return { text: message.conversation, tipo: "text" };
  }
  const extended = asRecord(message.extendedTextMessage);
  if (extended && typeof extended.text === "string") {
    return { text: extended.text, tipo: "text" };
  }
  const image = asRecord(message.imageMessage);
  if (image) {
    return { text: typeof image.caption === "string" ? image.caption : "", tipo: "image" };
  }
  const document = asRecord(message.documentMessage);
  if (document) {
    return { text: typeof document.caption === "string" ? document.caption : "", tipo: "document" };
  }
  const audio = asRecord(message.audioMessage);
  if (audio) return { text: "", tipo: "audio" };
  const video = asRecord(message.videoMessage);
  if (video) {
    return { text: typeof video.caption === "string" ? video.caption : "", tipo: "video" };
  }
  const buttons = asRecord(message.buttonsResponseMessage);
  if (buttons && typeof buttons.selectedDisplayText === "string") {
    return { text: buttons.selectedDisplayText, tipo: "text" };
  }
  const list = asRecord(message.listResponseMessage);
  if (list) {
    const single = asRecord(list.singleSelectReply);
    const title = typeof list.title === "string" ? list.title : "";
    const selected = single && typeof single.selectedRowId === "string" ? single.selectedRowId : "";
    return { text: title || selected, tipo: "text" };
  }
  return { text: "", tipo: "unsupported" };
}

export function parseEvolutionPayload(body: unknown): Inbound | null {
  const root = asRecord(Array.isArray(body) ? body[0] : body);
  if (!root) return null;

  const event = String(root.event ?? root.type ?? "");
  const data = asRecord(Array.isArray(root.data) ? root.data[0] : root.data) ?? root;
  const key = asRecord(data.key);
  if (!key) return null;

  const jid = String(key.remoteJid ?? "");
  if (!jid) return null;
  const altJid = typeof key.remoteJidAlt === "string" ? key.remoteJidAlt : "";
  const phoneSource = jid.endsWith("@lid") && altJid ? altJid : jid;

  const fromMe = Boolean(key.fromMe);
  const isGroup = isGroupJid(jid);
  const message = asRecord(data.message);
  const { text, tipo } = textFromMessage(message);
  const waMessageId = String(key.id ?? "");

  return {
    event,
    jid,
    phone: normalizePhone(phoneSource),
    name: typeof data.pushName === "string" ? data.pushName : null,
    waMessageId: waMessageId || `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    text: text.trim(),
    tipo,
    mediaRef: tipo === "text" ? null : waMessageId || null,
    fromMe,
    isGroup,
  };
}

export function shouldProcess(inbound: Inbound): { ok: boolean; reason?: string } {
  if (inbound.event && !/messages[._]upsert/i.test(inbound.event)) {
    return { ok: false, reason: `evento ${inbound.event}` };
  }
  if (inbound.isGroup) return { ok: false, reason: "mensaje de grupo" };
  if (inbound.fromMe) return { ok: false, reason: "mensaje propio" };
  if (!inbound.phone) return { ok: false, reason: "jid sin teléfono" };
  if (inbound.tipo === "unsupported" && !inbound.text) return { ok: false, reason: "tipo no soportado" };
  return { ok: true };
}
