import dotenv from "dotenv";
import path from "path";
import axios from "axios";
import { llmConfig, requestLlm } from "./llm";
dotenv.config({ path: path.join(process.cwd(), "blog/.env") });
async function main() {
  const { provider, model } = llmConfig();
  console.log(`Testing ${provider} provider with model ${model}...`);
  const reply = await requestLlm([{ role: "user", content: "Reply with a short greeting." }], 0.4);
  console.log("Response:", reply);
}
main().catch((error) => {
  if (axios.isAxiosError(error)) console.error(`LLM request failed${error.response ? ` (HTTP ${error.response.status})` : ": no response"}.`);
  else console.error("LLM request failed:", error instanceof Error ? error.message : "Unknown error");
  process.exitCode = 1;
});
