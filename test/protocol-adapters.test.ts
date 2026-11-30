import test from "node:test";
import assert from "node:assert/strict";
import { executeProvider } from "../src/protocol-adapters.ts";
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("REST adapter sends a bounded JSON execution request", async () => {
  let sent: any;
  const r = await executeProvider({ id: "r", protocol: "rest", endpoint: "https://provider.example/api" }, { input: { city: "Bengaluru" } }, async (_u, init) => { sent = JSON.parse(String(init?.body)); return response({ population: 123 }); });
  assert.equal(r.ok, true); assert.equal(sent.input.city, "Bengaluru");
});
test("GraphQL adapter sends query and variables and rejects execution errors", async () => {
  let sent: any;
  const r = await executeProvider({ id: "g", protocol: "graphql", endpoint: "https://provider.example/graphql" }, { query: "query City($name: String!) { city(name: $name) { population } }", input: { name: "Mysuru" } }, async (_u, init) => { sent = JSON.parse(String(init?.body)); return response({ data: { city: { population: 10 } } }); });
  assert.equal(r.ok, true); assert.equal(sent.variables.name, "Mysuru");
  const failed = await executeProvider({ id: "g", protocol: "graphql", endpoint: "https://provider.example/graphql" }, { query: "query { x }", input: {} }, async () => response({ errors: [{ message: "bad" }] }));
  assert.equal(failed.ok, false);
});
test("MCP adapter invokes named tool via JSON-RPC tools/call", async () => {
  let sent: any;
  const r = await executeProvider({ id: "m", protocol: "mcp", endpoint: "https://provider.example/mcp" }, { operation: "air_quality", input: { city: "Bengaluru" } }, async (_u, init) => { sent = JSON.parse(String(init?.body)); return response({ jsonrpc: "2.0", id: sent.id, result: { content: [{ type: "text", text: "AQI 42" }] } }); });
  assert.equal(r.ok, true); assert.equal(sent.method, "tools/call"); assert.equal(sent.params.name, "air_quality");
});
test("protocol adapters reject unsafe URL forms and malformed GraphQL operations", async () => {
  const unsafe = await executeProvider({ id: "x", protocol: "rest", endpoint: "http://127.0.0.1" }, { input: {} }, fetch);
  assert.equal(unsafe.ok, false);
  const invalid = await executeProvider({ id: "g", protocol: "graphql", endpoint: "https://example.com/graphql" }, { query: "mutationevil", input: {} }, fetch);
  assert.equal(invalid.ok, false);
});
test("provider HTTP failures are surfaced without pretending success", async () => {
  const r = await executeProvider({ id: "r", protocol: "rest", endpoint: "https://example.com" }, { input: {} }, async () => response({ error: "down" }, 503));
  assert.equal(r.ok, false); assert.equal(r.status, 503);
});
