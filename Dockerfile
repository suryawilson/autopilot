# Autopilot server image. Multi-arch: builds on the ARM64 (Ampere) VMs of Oracle Cloud Always Free as well as x86.
FROM node:22-bookworm-slim

# git/ssh for repo tasks, ripgrep for fast search, python3 for MCP servers and scripts.
# Java 17 + Maven so tasks can build and test Java services (set WITH_JAVA=0 for a smaller image).
ARG WITH_JAVA=1
RUN apt-get update && apt-get install -y --no-install-recommends git openssh-client ca-certificates curl ripgrep python3 tini \
 && if [ "$WITH_JAVA" = "1" ]; then apt-get install -y --no-install-recommends openjdk-17-jdk-headless maven; fi \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .

# Listen inside the container network only; Caddy in front of it does HTTPS.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4747 TRUST_PROXY=1 \
    CONNECTORS_ENV_FILE=/app/secrets/connectors.env HOME=/app/data/home
EXPOSE 4747
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.mjs"]
