ARG NODE_VERSION=24.24.0
ARG ALPINE_VERSION=3.24
ARG PNPM_VERSION=12.25.1

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS install
WORKDIR /app

# --- build deps for node-gyp & canvas on Alpine ---
RUN apk add --no-cache \
  python3 \
  build-base \
  pkgconfig \
  cairo-dev pango-dev pixman-dev \
  libjpeg-turbo-dev giflib-dev librsvg-dev

# make sure node-gyp sees python
ENV PYTHON=/usr/bin/python3
# canvas has no musl prebuild, so pnpm builds it with node-gyp. The node-gyp
# bundled in pnpm 12.25.1 crashes while it unpacks the Node headers it
# downloads ("extract needs input or file"). The Node image ships the headers
# in /usr/local/include/node, so node-gyp reads them from there.
ENV npm_config_nodedir=/usr/local

ENV PATH=/app/node_modules/.bin:$PATH

# https://pnpm.io/installation#using-corepack
ARG PNPM_VERSION
RUN corepack enable \
 && corepack prepare pnpm@${PNPM_VERSION} --activate

# Copy manifests + lockfile first for layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY server/package.json server/

RUN pnpm install --frozen-lockfile

FROM install AS development
ENV INLINE_RUNTIME_CHUNK=false

FROM install AS build
COPY src src
COPY public public
COPY server server
COPY tsconfig.json ./
COPY index.html ./
COPY vite.config.js ./
COPY LICENSE ./
# only links to public websites
COPY .env ./
COPY arasaac-pictogram-viewer.php ./

ENV INLINE_RUNTIME_CHUNK=false
ENV VITE_API=/arasaac/api
ENV VITE_API_IMAGES=/arasaac/images

RUN pnpm run build:app

# Copies the server and only its own runtime dependencies to /server.
RUN pnpm --filter pictosearch-server deploy --prod --legacy /server

# The frontend is deployed as a bundle, so the image contains no package.json
# of its packages and the SBOM scanner misses them. pnpm writes the app and its
# runtime dependencies to a CycloneDX file, which the scanner reads from the
# image. strip-emails.jq removes the email addresses that pnpm copies from each
# package.json author, and fails the build if one remains.
COPY .github/scripts/sbom/strip-emails.jq /tmp/strip-emails.jq
RUN apk add --no-cache jq \
 && pnpm sbom --prod --sbom-format cyclonedx --sbom-type application \
  --out /tmp/pictosearch-frontend.cdx.json \
 && jq -f /tmp/strip-emails.jq /tmp/pictosearch-frontend.cdx.json \
  > /app/pictosearch-frontend.cdx.json

FROM node:${NODE_VERSION}-alpine${ALPINE_VERSION} AS production
WORKDIR /app
ENV NODE_ENV=production

# zlib, OpenSSL and BusyBox are upgraded because the base image can contain
# the releases before their security fixes. The server needs node only, so the
# package managers of the base image are removed.
RUN apk upgrade --no-cache zlib libssl3 libcrypto3 busybox busybox-binsh ssl_client \
 && rm -rf /usr/local/lib/node_modules /opt/yarn-* \
  /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
  /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=build /server ./
COPY --from=build /app/build ./public
COPY --from=build /app/pictosearch-frontend.cdx.json /usr/share/pictosearch/

# The numeric UID of the node user: with runAsNonRoot, Kubernetes refuses to
# start an image whose user is a name, because it cannot check that the name
# maps to a UID other than 0.
USER 1000
EXPOSE 8080

CMD ["node", "index.js"]
