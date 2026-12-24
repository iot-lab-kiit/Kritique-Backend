/** Chosen in docs/moderation-model.md. */
export const AI_MODEL = "gemma4:e4b";

/**
 * Asks a model on our own Ollama server for a JSON answer, so student text
 * never leaves it. Errors never quote the text or the answer. The options are
 * the ones the model was scored with; every caller shares the context size,
 * because changing it makes Ollama load the model again.
 */
export async function askOllama(
  url: string,
  request: {
    model?: string;
    system: string;
    /** Sent as JSON, so its text can't pass for instructions. */
    data: unknown;
    format: object;
    maxTokens: number;
    timeoutMs?: number;
  },
): Promise<unknown> {
  const response = await fetch(new URL("/api/chat", url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      model: request.model ?? AI_MODEL,
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: JSON.stringify(request.data) },
      ],
      stream: false,
      think: false,
      format: request.format,
      keep_alive: "10m",
      options: {
        temperature: 0,
        num_thread: 8,
        num_gpu: 0,
        num_ctx: 4096,
        num_predict: request.maxTokens,
      },
    }),
    signal: AbortSignal.timeout(request.timeoutMs ?? 60_000),
  });
  if (!response.ok) throw new Error(`Ollama answered ${response.status}`);
  const body = (await response.json()) as { message?: { content?: string } };
  try {
    return JSON.parse(body.message?.content ?? "");
  } catch {
    throw new Error("Ollama gave an invalid answer");
  }
}
