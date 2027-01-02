const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";

export function getAiApiKey() {
  return (process.env.AI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim();
}

export function getAiBaseUrl() {
  return process.env.AI_BASE_URL || GEMINI_BASE_URL;
}

export function getModelLineup() {
  const primary = process.env.AI_MODEL || "gemini-3.8-flash";
  const fallbacks = (process.env.AI_FALLBACK_MODELS || "gemini-3.5-flash-lite,gemini-3.1-flash-lite")
    .split(",")
    .map((model) => model.trim())
    .filter(Boolean);

  return Array.from(new Set([primary, ...fallbacks]));
}

export function shouldTryNextModel(status: number, body: string) {
  return status === 404
    || status === 429
    || status >= 500
    || body.includes("capacity_exhausted")
    || body.includes("model_not_deployed")
    || body.includes("model_not_found")
    || body.includes("temporarily at capacity")
    || body.includes("RESOURCE_EXHAUSTED")
    || body.includes("NOT_FOUND")
    || body.includes("UNAVAILABLE");
}

function messageText(content: unknown) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

export function extractJson(text: string) {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(cleaned.slice(start, end + 1));
    }
    throw new Error("The AI returned text instead of valid JSON.");
  }
}

export type CallAiJsonOptions = {
  maxTokens?: number;
  signal?: AbortSignal;
};

export async function callAiJson(
  prompt: string,
  systemPrompt: string,
  validate?: (generated: any) => string | null,
  signalOrOptions?: AbortSignal | CallAiJsonOptions,
) {
  const signal =
    signalOrOptions && "aborted" in signalOrOptions
      ? signalOrOptions
      : signalOrOptions?.signal;
  const options =
    signalOrOptions && !("aborted" in signalOrOptions)
      ? signalOrOptions
      : undefined;

  if (signal?.aborted) {
    return { generated: null, attempts: [] as string[], aborted: true };
  }

  const apiKey = getAiApiKey();
  if (!apiKey) return { generated: null, attempts: ["No AI key configured"] };

  const baseUrl = getAiBaseUrl();
  const models = getModelLineup();
  const defaultMaxTokens = Number(process.env.AI_MAX_TOKENS || 8192);
  const maxTokens =
    typeof options?.maxTokens === "number" && Number.isFinite(options.maxTokens) && options.maxTokens > 0
      ? Math.min(defaultMaxTokens, options.maxTokens)
      : defaultMaxTokens;
  const attempts: string[] = [];
  const gemini = baseUrl.includes("generativelanguage.googleapis.com");

  for (const model of models) {
    if (signal?.aborted) {
      return { generated: null, attempts, aborted: true };
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, 120_000);
    const onCallerAbort = () => controller.abort(signal?.reason);

    if (signal) {
      signal.addEventListener("abort", onCallerAbort, { once: true });
      if (signal.aborted) {
        controller.abort(signal.reason);
      }
    }

    try {
      const payload: Record<string, unknown> = {
        model,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
        temperature: 0.35,
        max_tokens: maxTokens,
      };
      if (gemini) {
        payload.response_format = { type: "json_object" };
        payload.reasoning_effort = process.env.AI_REASONING_EFFORT || "low";
      }

      const aiRes = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(payload),
      });

      if (signal?.aborted) {
        return { generated: null, attempts, aborted: true };
      }

      if (!aiRes.ok) {
        const text = await aiRes.text();
        if (signal?.aborted) {
          return { generated: null, attempts, aborted: true };
        }
        attempts.push(`${model}: ${text.slice(0, 240)}`);
        if (shouldTryNextModel(aiRes.status, text)) continue;
        console.error("AI request failed", { model, status: aiRes.status, body: text.slice(0, 500) });
        return { generated: null, attempts, fatal: "Course generation failed. Check the API key and model settings." };
      }

      const data = await aiRes.json();
      if (signal?.aborted) {
        return { generated: null, attempts, aborted: true };
      }
      const content = messageText(data.choices?.[0]?.message?.content) || "{}";
      try {
        const generated = extractJson(content);
        const validationError = validate?.(generated);
        if (validationError) {
          attempts.push(`${model}: ${validationError}`);
          continue;
        }
        return { generated, attempts, modelUsed: model };
      } catch (err) {
        console.error("AI JSON parse failed", { model, err, content: content.slice(0, 1000) });
        attempts.push(`${model}: malformed JSON`);
      }
    } catch (err) {
      if (signal?.aborted) {
        return { generated: null, attempts, aborted: true };
      }
      const message = timedOut || (err instanceof Error && err.name === "AbortError")
        ? "timed out after 120 seconds"
        : "request could not be completed";
      attempts.push(`${model}: ${message}`);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", onCallerAbort);
    }
  }

  return { generated: null, attempts };
}
