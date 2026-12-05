ARG NODE_VERSION=24.22.1
ARG ALPINE_VERSION=3.24
ARG PNPM_VERSION=10.33.4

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

ENV PATH=/app/node_modules/.bin:$PATH

# https://pnpm.io/installation#using-corepack
ARG PNPM_VERSION
RUN corepack enable \
 && corepack prepare pnpm@${PNPM_VERSION} --activate

# Copy manifests + lockfile first for layer caching
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./

RUN pnpm install --frozen-lockfile

FROM install AS development
ENV INLINE_RUNTIME_CHUNK=false

FROM install AS build
COPY src src
COPY public public
COPY config config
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

# The frontend ships as a bundle, so its packages leave no package.json in the
# image and the SBOM scanner misses them. Keep only the package.json of the app
# and of each runtime dependency. jq reads the dependency tree. The filter reads
# the `dependencies` of the JSON tree, because the flat `--parseable` list also
# names the dev dependencies of the root. The filter drops typescript and the
# @types packages, optional peers that pnpm resolves from the dev dependencies
# and that the bundle does not contain.
RUN apk add --no-cache jq \
 && set -o pipefail \
 && pnpm list --prod --depth Infinity --json \
  | jq -r 'def paths: select((.from // "") as $n | $n != "typescript" and ($n | startswith("@types/") | not)) | .path, (.dependencies // {} | .[] | paths); .[] | paths' \
  | sed -e 's#^/app/##' -e 's#^/app$#.#' -e 's#$#/package.json#' \
  | sort -u \
  | tar -cf - -T - \
  | (mkdir -p /app/frontend-manifests && tar -xf - -C /app/frontend-manifests)

FROM nginx/nginx-unprivileged:1.30.7-alpine3.24-slim AS production
COPY --from=build /app/build /usr/share/nginx/html
COPY --from=build /app/frontend-manifests/ /usr/share/pictosearch/frontend-manifests/
COPY config/nginx/default.conf /etc/nginx/conf.d/default.conf

CMD ["nginx", "-g", "daemon off;"]
