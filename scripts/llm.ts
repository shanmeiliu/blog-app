import axios from "axios";
export type LlmMessage = { role: "system" | "user"; content: string };

// With no selector, retain the existing OPENAI_* configuration and endpoint.
export function llmConfig() {
  const provider = (process.env.LLM_PROVIDER || "legacy").toLowerCase();
  if (!["legacy", "openai", "private"].includes(provider)) throw new Error("LLM_PROVIDER must be openai or private (or unset for legacy configuration).");
  const isPrivate = provider === "private";
  const url = isPrivate ? process.env.PRIVATE_LLM_API_URL || process.env.OPENAI_API_URL : provider === "openai" ? "https://api.openai.com/v1/chat/completions" : process.env.OPENAI_API_URL || "https://api.openai.com/v1/chat/completions";
  const key = isPrivate ? (process.env.PRIVATE_LLM_API_KEY || (process.env.PRIVATE_LLM_API_URL ? undefined : process.env.OPENAI_API_KEY)) : process.env.OPENAI_API_KEY;
  const model = isPrivate ? process.env.PRIVATE_LLM_MODEL || process.env.OPENAI_MODEL : process.env.OPENAI_MODEL || "gpt-4o-mini";
  if (!url || !model) throw new Error("Private provider requires PRIVATE_LLM_API_URL and PRIVATE_LLM_MODEL (or the existing OPENAI_API_URL and OPENAI_MODEL).");
  if (!key && !isPrivate) throw new Error("Missing OPENAI_API_KEY for OpenAI.");
  return { provider, url, key, model };
}
export async function requestLlm(messages: LlmMessage[], temperature: number): Promise<string> {
  const config = llmConfig();
  const response = await axios.post(config.url, { model: config.model, messages, temperature }, {
    headers: { ...(config.key ? { Authorization: `Bearer ${config.key}` } : {}), "Content-Type": "application/json" }, timeout: 120000,
  });
  const text = response.data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) throw new Error("Empty AI response content");
  return text;
}
