# Nexuzy PMS container image.
#
# Two real stages: `deps` installs production dependencies (with the toolchain
# sqlite3 needs when no prebuilt binary matches this platform), and `runtime`
# carries only the application plus those modules. sqlite3 is a native addon,
# so the image uses Debian slim (glibc) instead of Alpine/musl, where a matching
# prebuilt binary is not published for every version and npm install would
# silently try to compile it.

FROM node:20-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:20-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=5056
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --chown=node:node . .
RUN mkdir -p /app/data /app/backups && chown -R node:node /app/data /app/backups

# The server writes only to /app/data and /app/backups, so it runs unprivileged.
# The built-in DNS server binds port 53 later from Settings and needs the
# container to be allowed to use that port (see docker-compose.yml).
USER node

# Staff application, guest QR portal, built-in DNS (opt-in).
EXPOSE 5056 3030 53/udp
VOLUME ["/app/data", "/app/backups"]
CMD ["node", "server/index.js"]
