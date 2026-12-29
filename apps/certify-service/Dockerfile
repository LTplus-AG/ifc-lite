# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Build from the repository root:
#   docker build --platform=linux/amd64 -f apps/certify-service/Dockerfile -t certify-service .
# Run read-only. The tmpfs is only used by the optional comparison validator:
#   docker run --read-only --tmpfs /tmp:size=256m,mode=1777 --cap-drop ALL --security-opt no-new-privileges \
#     -e CERTIFY_SIGNING_KEY_PEM -p 3006:3006 certify-service

ARG RATTLE_IMAGE=ghcr.io/ltplus-ag/ifc-lite-rattle:latest
FROM --platform=linux/amd64 ${RATTLE_IMAGE} AS rattle

FROM --platform=linux/amd64 node:24-bookworm-slim AS build
WORKDIR /build
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json tsconfig*.json ./
COPY scripts ./scripts
COPY patches ./patches
COPY packages ./packages
COPY apps ./apps
COPY examples ./examples
# The four packages are built directly: turbo would also build the WASM kernel, which validate needs for its tests only.
RUN pnpm install --frozen-lockfile --ignore-scripts \
    && pnpm --filter=@ifc-lite/encoding --filter=@ifc-lite/validate --filter=@ifc-lite/certify-receipt --filter=@ifc-lite/certify-service run build \
    && pnpm --filter=@ifc-lite/certify-service deploy --legacy --prod /service

FROM --platform=linux/amd64 node:24-bookworm-slim
ENV NODE_ENV=production PORT=3006 RATTLE_BIN_DIR=/rattle SCOREBOARD_PATH=/service/scoreboard-data.json
COPY --from=rattle /usr/local/bin/ /rattle/
COPY --from=rattle /usr/local/share/rattle/ /rattle/
# The service refuses any other release at startup and checks every program again for each file.
RUN cd /rattle && sha256sum -c SHA256SUMS --ignore-missing --strict
WORKDIR /service
COPY --from=build --chown=root:root /service ./
COPY apps/certify-web/public/scoreboard-data.json ./scoreboard-data.json
USER node
EXPOSE 3006
HEALTHCHECK --interval=30s --timeout=5s CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/api/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/bin.js"]
