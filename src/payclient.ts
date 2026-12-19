// One place that builds the paying client, following the CURRENT official buyer quickstart
// (docs.x402.org/getting-started/quickstart-for-buyers): x402Client from @x402/core/client,
// ExactEvmScheme from @x402/evm/exact/client, wrapFetchWithPayment + x402HTTPClient from @x402/fetch.
//
// Two layers of spending protection:
//  1. SDK spendControls: maxAmountPerPayment (the SDK default is $1; we lower it to MAX_PER_CALL_USD).
//  2. Our SpendingGuard in client.onBeforePaymentCreation (lifecycle hook): also enforces the DAILY budget
//     using the price in the 402 itself, so a price that rose after /price was read cannot slip through.
import { wrapFetchWithPayment, x402HTTPClient } from "@x402/fetch";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { privateKeyToAccount } from "viem/accounts";
import type { SpendingGuard } from "./guard.ts";
import { formatUsd } from "./pricing.ts";
import { validateChallenge, type AgentPolicy } from "./agent-guard.ts";

// agent: optional rules for an autonomous buyer (src/agent-guard.ts). policy = what a 402 challenge must look like before anything is signed;
// onSigned = called right before the signature is made (the caller uses it to detect "signed, but no answer came back").
export type AgentHooks = { policy?: AgentPolicy; onSigned?: (r: any) => void };

// privateKey: your Base/EVM test wallet (omit it to pay only with extraSchemes).
// extraSchemes: e.g. the Solana scheme from solana-client.ts, registered for "solana:*".
export function createPayer(privateKey: `0x${string}` | undefined, guard: SpendingGuard, maxPerCallUsd: string, extraSchemes: { network: string; client: unknown }[] = [], agent: AgentHooks = {}) {
  const signer = privateKey ? privateKeyToAccount(privateKey) : undefined;
  const client = x402Client.fromConfig({
    schemes: [...(signer ? [{ network: "eip155:*", client: new ExactEvmScheme(signer) }] : []), ...extraSchemes] as any,
    spendControls: {
      maxAmountPerPayment: `$${maxPerCallUsd}`,
      allowedAssets: process.env.LOCAL_USDC ? [{
        network: (process.env.NETWORK || "eip155:31338") as `${string}:${string}`,
        asset: process.env.LOCAL_USDC,
        maxAmountPerPayment: String(Math.floor(Number(maxPerCallUsd) * 1000000)),
      }] : [],
    },
  });

  // Lifecycle hook: runs before the payment is signed. USDC has 6 decimals, so atomic units = micro-USD.
  client.onBeforePaymentCreation(async (ctx: any) => {
    if (agent.policy && ctx?.selectedRequirements) {
      const v = validateChallenge(ctx.selectedRequirements, agent.policy);
      if (!v.ok) return { abort: true, reason: `Agent policy: ${v.reason}` };
    }
    const micro = Number(ctx?.selectedRequirements?.amount);
    if (!Number.isFinite(micro)) return; // unknown shape: SDK spendControls still apply
    const d = guard.check(micro);
    if (!d.ok) return { abort: true, reason: `Spending guard: ${d.reason} (${formatUsd(micro)})` };
    agent.onSigned?.(ctx.selectedRequirements);
  });

  return {
    signer,
    client,
    httpClient: new x402HTTPClient(client),
    fetchWithPayment: wrapFetchWithPayment(fetch, client),
  };
}

// Read the settlement result (status + transaction hash) from a paid response without consuming it.
export async function settlementOf(httpClient: x402HTTPClient, res: Response): Promise<{ status: string; transaction?: string; payer?: string; network?: string }> {
  try {
    const r: any = await httpClient.processResponse(res.clone());
    const h = r?.header ?? {};
    return { status: String(r?.paymentStatus ?? "unknown"), transaction: h.transaction || undefined, payer: h.payer, network: h.network };
  } catch {
    return { status: "unknown" };
  }
}
