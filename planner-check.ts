// Checks the free-language planner against the REAL Anthropic API (needs ANTHROPIC_API_KEY). Run: npm run planner-check
// It sends 4 requests, one of which has no matching service, and prints what the model planned and whether the plan passed validation.
import { BASE_SERVICES, llmConfig } from "./src/catalog.ts";
import { makePlanner } from "./src/llm-planner.ts";

if (!llmConfig) { console.error("ANTHROPIC_API_KEY is not set. Put it in .env or the environment and run again."); process.exit(1); }
const planner = makePlanner(BASE_SERVICES, { ...llmConfig, perMinute: 100 });
const cases: { intent: string; expect: "plan" | "none" }[] = [
  { intent: "I am flying out of Mumbai next week and want to know how far London is from there", expect: "plan" },
  { intent: "What is 250 dollars in euros and what is the weather like in Paris right now?", expect: "plan" },
  { intent: "Here are my monthly sales: 120, 135, 128, 150, 142. What is the typical value and how spread out are they?", expect: "plan" },
  { intent: "Write me a poem about the ocean", expect: "none" },
];
let bad = 0;
for (const c of cases) {
  const plan = await planner(c.intent, 6);
  const ok = c.expect === "none" ? plan.steps.length === 0 : plan.source === "llm" && plan.steps.length > 0;
  if (!ok) bad++;
  console.log(`${ok ? "PASS" : "FAIL"}  [${plan.source}] ${c.intent.slice(0, 70)}\n      -> ${plan.steps.map((s) => s.service.replace("/v1/", "")).join(" -> ") || "(no steps)"}`);
}
console.log(bad ? `\n${bad} of ${cases.length} failed. "rules-fallback" means the API call failed or its answer was rejected: check the key, the model name (PLANNER_MODEL) and network access.` : "\nAll planner checks passed against the real API.");
process.exit(bad ? 1 : 0);
