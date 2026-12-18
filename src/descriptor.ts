// Universal service description: one common format for built-in services and provider APIs (REST today; GraphQL/MCP/custom are described, not yet executed).
import type { Service } from "./services.ts";
import { verificationLevel, type Evidence } from "./trust.ts";

export type ServiceDescriptor = {
  id: string; name: string; industry: string; protocol: "rest" | "graphql" | "mcp" | "custom";
  capabilities: string[]; inputSchema: Record<string, { type: "string"; example: string }>;
  pricing: { currency: "USDC"; perCallMicro: number }; auth: "x402"; networks: string[];
  verification: { level: number; name: string }; available: boolean;
};
export const PROTOCOLS = ["rest", "graphql", "mcp", "custom"] as const;

export function describeService(s: Service, networks: string[], evidence?: Partial<Evidence>): ServiceDescriptor {
  const e: Evidence = { httpsResponds: true, ownershipProven: true, schemaValidated: s.validate(s.example) === null, functionalTestsPassed: false, paidExecutions: 0, ...evidence };
  const v = verificationLevel(e);
  return {
    id: s.path, name: s.name, industry: s.category, protocol: "rest",
    capabilities: s.description.split(/[,;:]| or | and /).map((x) => x.trim().toLowerCase()).filter((x) => x.length > 2).slice(0, 8),
    inputSchema: Object.fromEntries(Object.entries(s.example).map(([k, ex]) => [k, { type: "string" as const, example: String(ex).slice(0, 80) }])),
    pricing: { currency: "USDC", perCallMicro: s.baseMicro }, auth: "x402", networks, verification: v, available: true,
  };
}
// Checks a provider-submitted description before it is accepted into the registry.
export function validateDescriptor(d: any): string | null {
  if (!d || typeof d !== "object") return "descriptor must be an object";
  if (typeof d.name !== "string" || d.name.trim().length < 3) return "name is required";
  if (!PROTOCOLS.includes(d.protocol)) return `protocol must be one of ${PROTOCOLS.join(", ")}`;
  if (typeof d.industry !== "string" || !d.industry) return "industry is required";
  if (!Array.isArray(d.capabilities) || !d.capabilities.length) return "capabilities must be a non-empty list";
  if (!d.inputSchema || typeof d.inputSchema !== "object") return "inputSchema is required";
  if (!(d.pricing?.perCallMicro >= 1)) return "pricing.perCallMicro must be >= 1";
  if (!Array.isArray(d.networks) || !d.networks.length) return "networks must be a non-empty list";
  return null;
}
