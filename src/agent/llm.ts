import { config } from "../config.js";
import { buildSystemPrompt } from "./system-prompt.js";
import { toolSchemas } from "./tool-schemas.js";
import { runTool, type ToolContext, type ToolName } from "../tools/index.js";
import { errorMessage, log, todayIso } from "../util.js";
import type { ToolMedia } from "../types.js";

type ChatMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string | null;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
};

export type LlmResult = { replies: string[]; media: ToolMedia[]; handoff: boolean };

export async function runLlm(
  ctx: ToolContext,
  userText: string,
  history: Array<{ direccion: string; contenido: string }>,
): Promise<LlmResult> {
  const system = await buildSystemPrompt(ctx.context, ctx.customerName);
  const messages: ChatMessage[] = [{ role: "system", content: system }];

  for (const item of history.slice(-20)) {
    if (!item.contenido.trim()) continue;
    messages.push({ role: item.direccion === "in" ? "user" : "assistant", content: item.contenido });
  }
  messages.push({ role: "user", content: userText });

  const media: ToolMedia[] = [];
  let handoff = false;
  let finalText = "";
  let fallbackCustomerText = "";

  // Tope global: si el proveedor se cuelga, el modo demo responde igual en el webhook.
  const deadline = Date.now() + 50_000;
  for (let step = 0; step < 6; step += 1) {
    const remaining = deadline - Date.now();
    if (remaining < 5_000) throw new Error("El LLM no respondió dentro del tiempo máximo");
    const response = await fetch(`${config.agent.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.agent.apiKey}`,
      },
      body: JSON.stringify({
        model: config.agent.model,
        messages,
        tools: toolSchemas,
        tool_choice: "auto",
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(Math.min(45_000, remaining)),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`LLM ${response.status}: ${body.slice(0, 500)}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: ChatMessage & { tool_calls?: ChatMessage["tool_calls"] } }>;
    };
    const message = payload.choices?.[0]?.message;
    if (!message) throw new Error("El LLM no devolvió mensaje");

    const calls = message.tool_calls ?? [];
    if (calls.length === 0) {
      finalText = (message.content ?? "").trim();
      break;
    }

    messages.push({ role: "assistant", content: message.content ?? "", tool_calls: calls });

    for (const call of calls) {
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(call.function.arguments || "{}") as Record<string, unknown>;
      } catch {
        args = {};
      }
      const name = call.function.name as ToolName;
      let result;
      try {
        result = await runTool(ctx, name, args);
      } catch (error) {
        log("tool error", name, errorMessage(error));
        result = { ok: false, text: `No se pudo ejecutar ${name}. Informa el inconveniente y ofrece derivar a un asesor.` };
      }
      if (result.media?.length) media.push(...result.media);
      if (result.handoff) handoff = true;
      if (result.customerText) fallbackCustomerText = result.customerText;

      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: JSON.stringify({ ok: result.ok, resultado: result.text }),
      });
    }
  }

  if (!finalText) {
    finalText =
      fallbackCustomerText ||
      "Disculpa, no pude completar la consulta en este momento. ¿Quieres que te comunique con un asesor?";
  }

  return { replies: [finalText], media, handoff };
}

export const llmGuardDate = todayIso;
