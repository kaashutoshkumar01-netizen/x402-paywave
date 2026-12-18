FROM ghcr.io/foundry-rs/foundry:latest AS foundry
FROM node:22-slim
COPY --from=foundry /usr/local/bin/anvil /usr/local/bin/anvil
WORKDIR /app
COPY deploy.mjs start.mjs MockUSDC.json ./
CMD ["node", "start.mjs"]
