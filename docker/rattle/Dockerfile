# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.
#
# Reproducible minimal image packaging the 31 standalone, statically linked
# Rattle Linux x86-64 binaries, compiled IFC4/IFC4X3 rule and MVD bundles
# (.wherebin, .where.json, .typebin, mvd/*.mvdbin), and SHA256SUMS manifest.
#
# Build (from a directory containing the release artifacts in ./dist):
#   docker build --platform=linux/amd64 \
#     -f docker/rattle/Dockerfile \
#     -t ghcr.io/ltplus-ag/ifc-lite-rattle:v0.3.0 \
#     /path/to/rattle-release-dist
#
# Publish: .github/workflows/rattle-containers.yml builds, tests and pushes this
# image. See "Publish the images" in apps/certify-service/README.md.
#
# Run (Linux, macOS Intel/Apple Silicon, Windows Docker Desktop / WSL2):
#   ifc-lite validate model.ifc --verified \
#     --rattle-docker ghcr.io/ltplus-ag/ifc-lite-rattle:v0.3.0

FROM --platform=linux/amd64 alpine:3.21 AS verify

WORKDIR /stage

# Copy all 31 standalone verified Linux x86-64 binaries.
COPY \
  ifc-scan ifc-parse ifc-check ifc-objects ifc-columns ifc-segments \
  ifc-exact ifc-big ifc-decimal ifc-frame ifc-layout ifc-conform \
  ifc-aggregate ifc-required ifc-positive ifc-negative ifc-project \
  ifc-scale ifc-logic ifc-compose ifc-bind ifc-exp ifc-rel \
  ifc-type ifc-where ifc-place ifc-schema-check ifc-str \
  ifc-exptype ifc-expwhere ifc-mvd \
  /stage/

# Copy the compiled IFC4 and IFC4X3 rule/type bundles and SHA256SUMS manifest.
COPY \
  ifc4.wherebin ifc4.where.json ifc4.typebin \
  ifc4x3.wherebin ifc4x3.where.json ifc4x3.typebin \
  SHA256SUMS \
  /stage/

COPY mvd/*.mvdbin /stage/mvd/

# Fail the image build if any binary or bundle is missing from SHA256SUMS or does
# not match it. The manifest also lists release files that the image leaves out
# (the source bundle and the build log), so only the lines of copied files are checked.
RUN set -eu; for file in ifc* mvd/*.mvdbin; do grep -E "^[0-9a-f]{64}  $file\$" SHA256SUMS; done > /tmp/copied.sums \
  && test "$(wc -l < /tmp/copied.sums)" -eq 51 \
  && sha256sum -c /tmp/copied.sums \
  && chmod 0555 /stage/ifc-* \
  && chmod 0444 /stage/mvd/*.mvdbin /stage/*.wherebin /stage/*.where.json /stage/*.typebin /stage/SHA256SUMS

FROM scratch

LABEL org.opencontainers.image.title="ifc-lite-rattle" \
      org.opencontainers.image.description="Rattle IFC validation binaries with proved checking libraries (static Linux x86-64)" \
      org.opencontainers.image.source="https://github.com/LTplus-AG/ifc-lite" \
      org.opencontainers.image.licenses="MPL-2.0"

COPY --from=verify /stage/ifc-* /usr/local/bin/
COPY --from=verify /stage/*.wherebin /stage/*.where.json /stage/*.typebin /stage/SHA256SUMS /usr/local/share/rattle/
COPY --from=verify /stage/mvd/ /usr/local/share/rattle/mvd/

# Not an ENTRYPOINT: `--rattle-docker` names the program to run as the command.
CMD ["/usr/local/bin/ifc-schema-check"]
