# syntax=docker/dockerfile:1
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
# The app never runs npm, yarn or corepack: remove them after installing so their bundled packages don't ship.
RUN npm ci --omit=dev --no-audit --no-fund \
 && apk upgrade --no-cache \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg /root/.npm
# Pinned Cloudflare Tunnel client; the upstream image publishes native amd64 and arm64 static binaries.
COPY --from=cloudflare/cloudflared:2026.12.2 /usr/local/bin/cloudflared /usr/local/bin/cloudflared
# Optional corporate/proxy CA for networked build steps (docker build --secret id=extra_ca,src=ca.pem); never kept in a layer.
COPY lib ./lib
COPY server ./server
COPY docker/crowdsec ./docker/crowdsec
COPY web ./web
# The app runs as "node", so it must own every folder a volume is mounted on: a new named volume copies this ownership.
# /crowdsec-logs and /fail2ban are the shared folders of the CrowdSec and Fail2Ban stacks.
RUN mkdir -p /data /backups /crowdsec-logs /fail2ban && chown node:node /data /backups /crowdsec-logs /fail2ban && chmod 0700 /backups
ARG VERSION=dev
ENV NODE_ENV=production PORT=3000 HOST=0.0.0.0 DATA_DIR=/data BACKUP_DIR=/backups APP_VERSION=$VERSION
USER node
EXPOSE 3000
VOLUME ["/data", "/backups"]
# Uses node itself, so it works on any base image (slim images have no wget or curl).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "server/index.ts"]
