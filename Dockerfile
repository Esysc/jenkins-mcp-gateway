FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
COPY services/mcp-gateway/package.json services/mcp-gateway/package.json
RUN npm ci
COPY services/mcp-gateway services/mcp-gateway
COPY config config
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/services/mcp-gateway/dist ./services/mcp-gateway/dist
COPY --from=build /app/services/mcp-gateway/package.json ./services/mcp-gateway/package.json
COPY config/gateway.example.yaml ./config/gateway.example.yaml
USER node
EXPOSE 8080
CMD ["node", "services/mcp-gateway/dist/src/main.js"]
