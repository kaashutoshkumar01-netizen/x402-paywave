# Paywave Hosted Architecture Preparation

## Current payment configuration — preserve unchanged

- Payment network: private Hardhat
- Chain ID: 31338
- MockUSDC: 0x5FbDB2315678afecb367f032d93F642f64180aa3
- Local RPC: http://127.0.0.1:8545
- Local facilitator: http://127.0.0.1:4022
- Local seller: http://127.0.0.1:4021

Do not replace this configuration with Base Sepolia or a real-money network.

## Proposed application layout

### Frontend — Vercel
- GitHub repository: kaashutoshkumar01-netizen/x402-paywave
- Root directory: dapp
- Framework: Vite
- Build command: npm run build
- Output directory: dist
- Future environment variable: VITE_SELLER_URL
- VITE_SELLER_URL must point to a reachable hosted API, not localhost.

### Backend — Railway
- GitHub repository: kaashutoshkumar01-netizen/x402-paywave
- Root directory: repository root
- Build/deployment: root Dockerfile
- Database: Railway PostgreSQL
- DATABASE_URL: <REDACTED> Railway's private variable reference.
- PORT: use the port supplied by Railway.
- CORS_ORIGIN: set to the final Vercel frontend domain.

### Important payment-network boundary

The existing Hardhat RPC and facilitator bind to the local machine.
A Railway-hosted backend cannot reach 127.0.0.1 on the user's Ubuntu computer.
A public Vercel visitor also cannot use that visitor's localhost to reach the user's
Hardhat network.

Therefore, hosting the frontend and database does not make the private Hardhat
payment network publicly accessible.

Keep the current payment services local until a secure remote private-chain
architecture is deliberately designed and tested.

Never expose the Hardhat RPC publicly: it provides development RPC functionality
and can expose unlocked development accounts. Do not create a public tunnel to
the RPC or the unauthenticated facilitator.

## Safe deployment sequence

1. Verify local Hardhat, MockUSDC, facilitator, seller and tests.
2. Keep the existing local payment configuration unchanged.
3. Prepare and build the Vercel frontend.
4. Prepare Railway PostgreSQL and backend deployment separately.
5. Do not enable public payment traffic until the backend has a secure,
   reachable chain and facilitator architecture.
6. Keep private keys and signing secrets in the hosting provider's secret
   variables; never commit them to GitHub.

## Current limitation

This document prepares the hosting architecture. It does not claim that public
hosted payments can settle on the private Hardhat chain.
