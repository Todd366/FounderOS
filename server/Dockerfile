FROM node:24-alpine AS build
WORKDIR /app
COPY package.json ./
COPY server/package.json ./server/package.json
RUN npm install
COPY server ./server
RUN npm run build -w server
RUN npm prune --omit=dev

FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/server/package.json ./server/package.json
COPY --from=build --chown=node:node /app/server/dist ./server/dist
COPY --from=build --chown=node:node /app/server/migrations ./server/migrations
WORKDIR /app/server
RUN mkdir -p /data/documents && chown node:node /data/documents
USER node
EXPOSE 4000
CMD ["node", "dist/server.js"]
