# Build stage: install everything, build the client, then drop dev dependencies.
FROM node:24-slim AS build
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# REL-1: the release workflow passes the version from the tag; plain builds keep package.json's 0.0.0.
ARG VERSION=
RUN if [ -n "$VERSION" ]; then npm pkg set version="$VERSION"; fi
RUN npm run build && npm prune --omit=dev

# Runtime stage: Node 24 runs the TypeScript server directly (no server build step).
FROM node:24-slim
ENV NODE_ENV=production DATA_DIR=/data PORT=3000
# REL-1: /health reports the commit; the image workflows pass it.
ARG GIT_SHA=
ENV GIT_SHA=$GIT_SHA
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./
COPY src/server ./src/server
COPY src/shared ./src/shared
COPY migrations ./migrations
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s \
  CMD node -e "fetch('http://localhost:3000/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"
CMD ["node", "src/server/main.ts"]
