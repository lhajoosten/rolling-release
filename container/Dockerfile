FROM node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5 AS build
WORKDIR /app
RUN set -eu; \
    npm pack --ignore-scripts pnpm@12.31.0 @pnpm/exe.linux-x64-musl@12.31.0 @oven/bun-linux-x64-musl@1.5.0; \
    node -e 'const check=(file,hash)=>{if(require("node:crypto").createHash("sha512").update(require("node:fs").readFileSync(file)).digest("base64")!==hash)process.exit(1)};check("pnpm-12.31.0.tgz","kM3+6MZe+YIIFSUmk7DKFNFrsVKD+1cp2Cs33DPEb2mg3CU5wMyop/c3paHiCjUdYwYRzggJUE+CTap+NvS50A==");check("pnpm-exe.linux-x64-musl-12.31.0.tgz","50WiKd0HLE2qx21OzK+l1WBGOxJJlyE7d/Cg++UH6WLxIxptK7RNbHbF7pgz0qXtOtZP5pUKLf/W1CpK3iRlMg==");check("oven-bun-linux-x64-musl-1.5.0.tgz","GMoAjsyAqgmE/8oOvyzs836TnfCbdzm3lH1ydY8W3SfttCw8WyfgrN/NSGep9umWH9wNYsjxHNv/IBXpDgTarA==")'; \
    npm install --offline --ignore-scripts --no-audit --global ./pnpm-12.31.0.tgz ./oven-bun-linux-x64-musl-1.5.0.tgz; \
    tar -xzf pnpm-exe.linux-x64-musl-12.31.0.tgz --strip-components=1 -C /usr/local/lib/node_modules/pnpm package/pnpm package/LICENSE package/THIRD-PARTY-NOTICES.md; \
    pnpm --version
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.json tsconfig.build.json ./
COPY scripts/build.ts ./scripts/build.ts
COPY src/ ./src/
RUN pnpm install --frozen-lockfile --ignore-scripts && node node_modules/typescript/bin/tsc -p tsconfig.build.json && chmod 755 dist/src/cli.js && pnpm prune --prod --ignore-scripts

FROM node:26.13.1-alpine3.24@sha256:6bd9ab43c0ec0190ca7b2d193906cb8b7edf6e7f4afa43ddeccd6452710bffb5
COPY container/PNPM-LICENSE container/BUN-LICENSE container/NOTICES /usr/local/share/rolling-release/
COPY container/validators.apks /usr/local/share/rolling-release/validators.apks
RUN set -eu; \
    apk add --no-cache git=2.54.1-r0 libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 zlib=1.4-r0 python3=3.14.11-r0 uv=0.11.19-r2 poetry=2.3.3-r0 cargo=1.96.1-r0 rust=1.96.1-r0; \
    apk list --installed | sort > /tmp/installed; \
    cmp /tmp/installed /usr/local/share/rolling-release/validators.apks
COPY --from=build /usr/local/lib/node_modules/ /usr/local/lib/node_modules/
RUN ln -s ../lib/node_modules/pnpm/pnpm /usr/local/bin/pnpm && \
    ln -s ../lib/node_modules/@oven/bun-linux-x64-musl/bin/bun /usr/local/bin/bun && \
    npm --version && pnpm --version && bun --version && poetry --version && uv --version && cargo --version && rustc --version
WORKDIR /app
COPY --from=build /app/dist/ ./dist/
COPY --from=build /app/node_modules/ ./node_modules/
COPY --from=build /app/package.json ./package.json
RUN chmod 0644 /app/package.json /usr/local/share/rolling-release/*
ARG TOOL_VERSION
ARG SOURCE_REVISION
ARG SOURCE_URL
LABEL org.opencontainers.image.source="${SOURCE_URL}" \
      org.opencontainers.image.version="${TOOL_VERSION}" \
      org.opencontainers.image.revision="${SOURCE_REVISION}"
ENV HOME=/tmp GIT_TERMINAL_PROMPT=0 GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
USER 1000:1000
RUN --network=none --mount=type=tmpfs,target=/tmp set -eu; \
    cd /tmp; \
    test "$(pnpm --version)" = 12.31.0; \
    test "$(bun --version)" = 1.5.0; \
    node /app/dist/src/cli.js --version; \
    test -r /usr/local/share/rolling-release/validators.apks; \
    mkdir -p packages/example; \
    echo '{"name":"example","version":"1.0.0"}' > packages/example/package.json; \
    echo '{"name":"offline-fixture","version":"1.0.0","private":true,"workspaces":["packages/*"]}' > package.json; \
    bun install --lockfile-only --save-text-lockfile --offline --ignore-scripts; \
    grep -q '"lockfileVersion": 2' bun.lock; \
    bun install --frozen-lockfile --offline --ignore-scripts
ENTRYPOINT ["node", "/app/dist/src/cli.js"]
CMD ["--help"]
