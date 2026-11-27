# OWNER: Noor. RentGuard event indexer (indexer/README.md).
# Built from the repository root by docker-compose.yml:  docker compose up -d
# Installs only what the indexer needs (ethers + ts-node), not Hardhat.
FROM node:22-alpine

WORKDIR /app
RUN npm init -y >/dev/null \
 && npm install --no-audit --no-fund --omit=dev ethers@6.17.0 ts-node@10.9.2 typescript@5.6.3 @types/node@22 \
 && npm cache clean --force

COPY tsconfig.json ./
COPY indexer ./indexer

# contracts.json is mounted read-only from the host at /app/frontend/src/contracts.json,
# so a redeploy on the host is picked up without rebuilding the image.
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    RPC_URL=http://host.docker.internal:8545 \
    CONTRACTS_JSON=/app/frontend/src/contracts.json \
    INDEXER_DB=/data/rentguard.sqlite \
    NODE_NO_WARNINGS=1

# The named volume inherits this ownership, so the non-root user can write the DB.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
EXPOSE 4000
USER node
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s \
  CMD wget -qO- http://127.0.0.1:4000/health >/dev/null || exit 1
CMD ["npx", "ts-node", "--transpile-only", "indexer/index.ts"]
