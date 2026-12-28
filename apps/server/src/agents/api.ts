import type { AgentAdapter, AgentEventSink, AgentRunInput, AgentRunResult } from "@viocode/core";

export interface ApiAdapterOptions {
  id: string;
  label: string;
  kind: "anthropic" | "openai";
  defaultModel: string;
  defaultBaseUrl: string;
  getConfig: () => Promise<{ apiKey: string | null; baseUrl: string | null; model: string | null }>;
  fetchImpl?: typeof fetch;
}

export function createApiAdapter(options: ApiAdapterOptions): AgentAdapter {
  const fetchImpl = options.fetchImpl ?? fetch;
  return {
    id: options.id,
    label: options.label,
    async available() {
      const config = await options.getConfig();
      return Boolean(config.apiKey);
    },
    async run(input, sink) {
      const config = await options.getConfig();
      const apiKey = input.apiKey ?? config.apiKey;
      if (!apiKey) {
        const message = `${options.label} has no API key. Add one in Settings.`;
        sink.emit({ type: "error", message });
        return { status: "failed", output: message };
      }
      const model = input.model ?? config.model ?? options.defaultModel;
      const baseUrl = (input.baseUrl ?? config.baseUrl ?? options.defaultBaseUrl).replace(/\/$/, "");
      const prompt = composePrompt(input);
      try {
        if (options.kind === "anthropic") {
          return await streamAnthropic({ fetchImpl, apiKey, baseUrl, model, prompt, input, sink });
        }
        return await streamOpenAi({ fetchImpl, apiKey, baseUrl, model, prompt, input, sink });
      } catch (error) {
        const message = error instanceof Error ? error.message : `${options.label} request failed.`;
        sink.emit({ type: "error", message });
        return { status: "failed", output: message };
      }
    },
  };
}

function composePrompt(input: AgentRunInput): string {
  const parts: string[] = [];
  if (input.instructions?.trim()) parts.push(input.instructions.trim());
  if (input.memories && input.memories.length > 0) {
    parts.push(`Relevant memories:\n${input.memories.map((item) => `- ${item}`).join("\n")}`);
  }
  parts.push(input.prompt);
  return parts.join("\n\n");
}

async function streamAnthropic(options: {
  fetchImpl: typeof fetch;
  apiKey: string;
  baseUrl: string;
  model: string;
  prompt: string;
  input: AgentRunInput;
  sink: AgentEventSink;
}): Promise<AgentRunResult> {
  const response = await options.fetchImpl(`${options.baseUrl}/v1/messages`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": options.apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: options.model,
      max_tokens: 2048,
      stream: true,
      system: options.input.instructions || undefined,
      messages: [{ role: "user", content: options.prompt }],
    }),
    signal: options.input.signal,
  });
  if (!response.ok || !response.body) {
    const detail = await response.text();
    throw new Error(`Anthropic API failed (${response.status}): ${detail.slice(0, 400)}`);
  }
  const output = await readSse(response.body, (payload) => {
    if (payload.type === "content_block_delta") {
      const delta = payload.delta as { text?: string } | undefined;
      return delta?.text ?? "";
    }
    return "";
  }, options.sink);
  return { status: "succeeded", output };
}

async function streamOpenAi(options: {
  fetchImpl: typeof fetch;
  apiKey: string;
  baseUrl: string;
  model: string;
  prompt: string;
  input: AgentRunInput;
  sink: AgentEventSink;
}): Promise<AgentRunResult> {
  const chat = await options.fetchImpl(`${options.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${options.apiKey}`,
    },
    body: JSON.stringify({
      model: options.model,
      stream: true,
      messages: [
        ...(options.input.instructions ? [{ role: "system", content: options.input.instructions }] : []),
        { role: "user", content: options.prompt },
      ],
    }),
    signal: options.input.signal,
  });
  if (chat.ok && chat.body) {
    const output = await readSse(chat.body, (payload) => {
      const choices = payload.choices as Array<{ delta?: { content?: string } }> | undefined;
      return choices?.[0]?.delta?.content ?? "";
    }, options.sink);
    return { status: "succeeded", output };
  }

  const responses = await options.fetchImpl(`${options.baseUrl}/responses`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${options.apiKey}`,
    },
    body: JSON.stringify({
      model: options.model,
      stream: true,
      input: options.prompt,
    }),
    signal: options.input.signal,
  });
  if (!responses.ok || !responses.body) {
    const detail = await responses.text();
    throw new Error(`OpenAI API failed (${responses.status}): ${detail.slice(0, 400)}`);
  }
  const output = await readSse(responses.body, (payload) => {
    if (typeof payload.delta === "string") return payload.delta;
    const delta = payload.delta as { text?: string } | undefined;
    return delta?.text ?? "";
  }, options.sink);
  return { status: "succeeded", output };
}

async function readSse(
  body: ReadableStream<Uint8Array>,
  pick: (payload: Record<string, unknown>) => string,
  sink: AgentEventSink,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let output = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split("\n");
    buffer = chunks.pop() ?? "";
    for (const line of chunks) {
      const trimmed = line.trim();
      if (!trimmed.startsWith("data:")) continue;
      const data = trimmed.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const payload = JSON.parse(data) as Record<string, unknown>;
        const text = pick(payload);
        if (text) {
          output += text;
          sink.emit({ type: "token", text });
        }
      } catch {
        /* ignore malformed sse lines */
      }
    }
  }
  return output;
}
