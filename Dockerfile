# The SyncDAW server, with the web app and the files studios download while they're being built.
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
COPY desktop/package.json desktop/
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build -w web && npm run build -w server && npm run pack:agent -w desktop \
 && mkdir -p /out/downloads \
 && cp desktop/release/studio-agent.tgz /out/downloads/ \
 && tar -czf /out/downloads/studio-linux.tgz -C studio/linux . \
 && cp studio/windows/setup.ps1 /out/downloads/studio-windows.ps1

# Only what the server itself needs to run.
FROM node:22-bookworm-slim AS packages
WORKDIR /src
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
COPY desktop/package.json desktop/
RUN npm ci --omit=dev --workspace server --no-audit --no-fund && rm -rf node_modules/@syncdaw && mkdir -p server/node_modules \
 && find . -name '*.map' -delete

FROM node:22-bookworm-slim
ENV NODE_ENV=production PORT=8080 WEB_DIR=/app/web DOWNLOADS_DIR=/app/downloads NODE_OPTIONS=--enable-source-maps
WORKDIR /app/server
COPY --from=packages /src/node_modules /app/node_modules
COPY --from=packages /src/server/node_modules /app/server/node_modules
COPY --from=build /src/server/package.json /app/server/
COPY --from=build /src/server/dist /app/server/dist
COPY --from=build /src/server/migrations /app/server/migrations
COPY --from=build /src/web/dist /app/web
COPY --from=build /out/downloads /app/downloads
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
