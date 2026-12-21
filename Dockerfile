# syntax=docker/dockerfile:1
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
# Pinned Cloudflare Tunnel client; the upstream image publishes native amd64 and arm64 static binaries.
COPY --from=cloudflare/cloudflared:2026.12.0 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
# Optional corporate/proxy CA for networked build steps (docker build --secret id=extra_ca,src=ca.pem); never kept in a layer.
# Add `npm ci --omit=dev` here once the app has dependencies:
# RUN --mount=type=secret,id=extra_ca \
#     if [ -f /run/secrets/extra_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca; fi; \
#     npm ci --omit=dev
COPY lib ./lib
COPY server ./server
COPY docker/crowdsec ./docker/crowdsec
COPY scripts/trip-db-scheduler.ts ./scripts/trip-db-scheduler.ts
COPY web ./web
# The app runs as the unprivileged "node" user, so it must own the data folders (a fresh named volume copies this ownership).
RUN mkdir -p /data /backups && chown node:node /data /backups && chmod 0700 /backups
ARG VERSION=dev
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATA_DIR=/data BACKUP_DIR=/backups APP_VERSION=$VERSION
USER node
EXPOSE 3000
VOLUME ["/data", "/backups"]
# Uses node itself, so it works on any base image (slim images have no wget or curl).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server/index.ts"]
