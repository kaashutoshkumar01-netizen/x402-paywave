# Runs the Paywave seller (Node 22 runs the .ts files directly via type stripping + tsx).
FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm install --omit=dev && npm install tsx
COPY . .
ENV PORT=4021
EXPOSE 4021
CMD ["npx", "tsx", "seller.ts"]
ENV BIND_HOST=0.0.0.0
