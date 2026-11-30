# Paywave: plan analysis, reference-architecture analysis and AWS decision

## 1. What the plan (text file) asks for, and what is built

| # | Innovation in the plan | Status in this pack | Where |
|---|---|---|---|
| 1 | Intent-based discovery | **Built: free-language LLM planner with a rule-based fallback.** Rules cover 8 request types (distance, weather, currency, statistics, validation, translation, text/document analysis, CSV). LLM output is validated against the catalog. | `src/llm-planner.ts`, `src/intent.ts` |
| 2 | Multi-provider composition | **Built for built-in services**, with step chaining (`geocode -> geocode -> distance`). Not yet across third-party gateway providers. | `src/orchestrator.ts` |
| 3 | Proof of delivery, 5 trust levels | **Levels and signed receipts built.** Ed25519-signed receipt with request/response hashes, no user data. Levels L1-L5 computed from evidence. Providers' levels L3/L4 (schema, functional tests) are not automated for gateway APIs yet. | `src/trust.ts`, `src/delivery.ts` |
| 4 | Spending-policy engine | **Built and core.** Budget, per-call cap, step limit, category/service allow and block lists, approval above a threshold. Checked before every step. | `src/policy.ts` |
| 5 | Outcome-based payment | **Partly.** One task = one budget, deliverables, step records, status (completed/partial/halted). Failed task = 502 = not charged. **Escrow contract built and tested (`docs/ESCROW.md`), not yet connected to the payment flow.** | `src/services-tasks.ts` |
| 6 | Universal compatibility layer | **Descriptor format and validation built**; only REST executes. | `src/descriptor.ts` |
| 7 | Reputation engine | **Built.** Weighted evidence score, shrinks toward 0.5 with little data, price is not an input. Settlement and ratings feeds are empty until a database feed exists. | `src/trust.ts`, `/trust` |

Second round (all four earlier limits addressed):
- **Free language:** with `ANTHROPIC_API_KEY` an LLM plans any request; its output is untrusted and fully re-validated (only catalog services, no task-service recursion, only known parameters, references only to earlier steps, step cap). Invalid, down, or over the per-minute cap: the rule planner answers. Tested with a fake model, **not with the live API**.
- **Fee by size:** `/v1/tasks/run` (up to 3 steps, $0.01) and `/v1/tasks/large` (up to 6 steps, $0.02). x402 route prices here are static, so size is expressed as two routes. `GET /tasks/plan` says which one a request needs; an oversized request is refused (not charged).
- **Escrow:** `contracts/TaskEscrow.sol`, 25 Foundry tests, see `docs/ESCROW.md`. Wired into the task routes and tested on a real local chain; not deployed to a public testnet.
- **Signing key:** a key file persists across restarts in development; in production `DELIVERY_SIGNING_KEY` is mandatory (server refuses to start).

Remaining limits: the LLM path is unproven against the real API; escrow has not run on Base Sepolia; the verifier key decides disputes; routes tested with a fake app object (express could not be installed here).

New endpoints: paid `GET /v1/tasks/run?intent=...&maxBudgetUsd=0.05` and `/v1/tasks/large`; free `GET /tasks/plan`, `GET /tasks/pubkey`, `POST /tasks/verify`, `GET /trust`, `GET /descriptors`.

## 2. What each of the 12 diagrams teaches

| Diagram | What it shows | Take for Paywave | Skip |
|---|---|---|---|
| MCP server in a TEE with attestation report | Agent tools run in a trusted enclave, auditors verify measurements | The *idea*: verifiable execution. Paywave's equivalent today is the signed delivery receipt. | TEE hardware and BLS attester networks: far beyond a course project |
| Atlas-MCP dispatch pipeline + 4-agent copilot | Auth, policy deny-by-default, validation, rate limit, circuit breaker, cache, audit, tenant isolation | Same layering as ours (validate, policy, rate limit, audit, metrics). Next worth adding: circuit breaker per provider, per-tenant isolation | Four-agent LLM orchestrator, Elastic/Qdrant/MinIO, Grafana stack |
| Singularity-style marketplace (registry, multi-party escrow channels, IPFS, daemons) | Payment channels, on-chain registry, off-chain metadata | On-chain registry + escrow is the model for a future conditional-payout contract | Payment channels, IPFS, multi-region daemons |
| Kalypso (requestors, generators, matching engine) | On-chain marketplace with matching and TEE generators | Matching providers to a request = our intent planner plus reputation ranking | Proof generation, Oyster |
| OfferHub + Trustless Work (milestones, escrow, disputes) | Escrow per order with milestone states, disputes, release/refund | Closest match to plan item 5 and to our disputes flow. Use as the design for an escrow contract | Stellar rails |
| Gateway + price oracle + workers | Deposit tokens, query workers, oracle-priced | Oracle-based pricing for dynamic prices (later) | Worker network |
| Control plane + message queue + decentralized agents | Orchestrator decides next step, queue, agent nodes | Our orchestrator is the control plane. A queue (Redis already present) is needed only when tasks get long-running | Decentralised agent network |
| GAIA-X federated catalogue and trust | Registered providers, catalogue, trust verification before access | Matches our registry + ownership proof + verification levels | Federation between operators |
| ApiCharge proxy | Reverse proxy, rate limiter, pricing evaluation, payment, QoS tiers | This is exactly our gateway (`/gw/:id`). QoS tiers (free/basic/premium rate limits) are a cheap add | Stellar |
| Enterprise agent platform | Orchestrator, specialist agents, tool registry, policy guard, audit, human-in-the-loop | Policy guard, audit and approval-above-threshold are implemented | Specialist agent fleet |
| AWS Bedrock AgentCore reference | Cognito, ALB+WAF, Fargate agents, Bedrock, Aurora/Dynamo, CloudWatch | Shows what a managed cloud version looks like (section 3) | Bedrock AgentCore, Systems Manager, CloudFormation, VPC Lattice, Snowflake/Mongo |
| PingPay | x402 pay-per-request gateway, Flow/Rootstock | Direct competitor/peer. Confirms the idea is not unique; our differences are provider ownership proof, disputes, reconciliation, policy-controlled multi-service tasks | Flow/Rootstock chains |

Pattern across all 12: nobody combines *plain-language task -> several services -> spending policy -> signed delivery evidence* on x402 with non-custodial providers. That combination is the defensible claim. Each part alone already exists.

## 3. AWS: needed in the initial phase vs later

**You do not need AWS to finish and present the project.** Render (already configured in `render.yaml`) runs the seller, PostgreSQL and the classifier. Move to AWS only if your institute requires it or you want a production story.

| Service | Phase | Reason |
|---|---|---|
| ECS Fargate (or App Runner) | **Initial, if on AWS** | Runs the Node seller and the classifier container (Dockerfiles exist) |
| RDS PostgreSQL | **Initial** | `DATABASE_URL`; schema is auto-created |
| Secrets Manager | **Initial** | `SESSION_SECRET`, `SIGNING_PRIVATE_KEY`, `DELIVERY_SIGNING_KEY`, CDP keys, never in the image |
| Application Load Balancer + ACM certificate | **Initial** | HTTPS is required for x402 and for provider endpoint checks |
| CloudWatch Logs | **Initial** | Log collection; `/metrics` can stay as is |
| ElastiCache Redis | Later | Needed only with more than one server (shared rate limits) |
| WAF | Later | After public launch |
| S3 | Later | Database backups (`npm run backup` output) |
| EventBridge Scheduler | Later | Nightly backup (GitHub Action already does it) |
| Cognito | Not needed | Paywave has its own accounts and wallet-based payment |
| Bedrock (LLM planner) | Later, optional | Only when replacing the rule-based planner; keep the same `Plan` type |
| Bedrock AgentCore, CloudFormation/Systems Manager, VPC Lattice, Aurora/Dynamo, Snowflake/Mongo | Not needed | Solve problems this project does not have |

Rough rule: initial = Fargate + RDS + Secrets Manager + ALB/ACM + CloudWatch. Costs real money, set a billing alarm first.

## 4. Escrow
Built as `contracts/TaskEscrow.sol` (see `docs/ESCROW.md`): buyer deposit, verifier-confirmed delivery hash, challenge window, dispute split, and refund paths so funds can never be stuck. x402 `exact` itself still pays at once; connecting the two is the next step.
