FROM oven/bun:1
ARG REPO
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
RUN git clone --depth=1 "https://github.com/${REPO}.git" . && bun install --frozen-lockfile || bun install
# Goop's own small additions for some services (see services/patches/). Never fails the build.
COPY services/patches/ /goop-patches/
RUN name=$(basename "$REPO"); if [ -f "/goop-patches/$name.mjs" ]; then bun "/goop-patches/$name.mjs" || echo "Goop patch for $name skipped"; fi
CMD ["bun","start"]
