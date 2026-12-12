# One container for a whole inbox: the Matrix server (Tuwunel), the WhatsApp and LinkedIn bridges
# (mautrix), and the backend, which also serves the web app. boot starts and watches all of them.
#   docker run -d -v ./data:/data -p 8080:8080 imprint-ainbox
# Pinned versions: change the digests here (checked 2026-12-11).
FROM ghcr.io/matrix-construct/tuwunel@sha256:d63ce59869f341c09ee89e3a4e355147b18488f9293cc78bc9ab14ff2036f2b5 AS tuwunel
FROM dock.mau.dev/mautrix/whatsapp@sha256:0f44d561ea591072182ea99bebd463fa8acd0af8400eb3f9c88a90a8cc569805 AS whatsapp
FROM dock.mau.dev/mautrix/linkedin@sha256:46a8317871f73046a3634ec74f52c80046af7d4addfd34d65d2750b92dac3b2c AS linkedin

FROM node:24-alpine AS build
WORKDIR /app
RUN npm install -g pnpm@10.24.0
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
COPY web/package.json web/
COPY boot/package.json boot/
COPY remote/package.json remote/
COPY desktop/package.json desktop/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @ainbox/backend build && pnpm --filter @ainbox/web build
# Each program gets its own plain node_modules with only what it needs to run.
RUN pnpm --filter @ainbox/backend deploy --prod --offline /out/backend && pnpm --filter @ainbox/boot deploy --prod --offline /out/boot

FROM node:24-alpine
RUN apk add --no-cache su-exec tini ca-certificates tzdata
COPY --from=tuwunel /usr/bin/tuwunel /usr/bin/tuwunel
COPY --from=whatsapp /usr/bin/mautrix-whatsapp /usr/bin/mautrix-whatsapp
COPY --from=linkedin /usr/bin/mautrix-linkedin /usr/bin/mautrix-linkedin
WORKDIR /app
COPY --from=build /out/backend/package.json backend/
COPY --from=build /out/backend/node_modules backend/node_modules
COPY --from=build /app/backend/dist backend/dist
COPY --from=build /out/boot/package.json boot/
COPY --from=build /out/boot/node_modules boot/node_modules
COPY --from=build /app/boot/src boot/src
COPY --from=build /app/web/dist web/dist
COPY docker-entrypoint.sh /usr/local/bin/
ENV NODE_ENV=production AINBOX_DATA=/data PORT=8080 DRY_RUN=true
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5m CMD wget -qO- http://127.0.0.1:8080/health >/dev/null || exit 1
ENTRYPOINT ["/sbin/tini", "--", "docker-entrypoint.sh"]
