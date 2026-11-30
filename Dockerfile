# Stage 1: extended trades archive (Montelibero/MTLHistory), data/trades only (~18 MB):
# 15-minute trade aggregations that Horizon no longer serves.
# A failure here is not fatal: at runtime the viewer falls back to GitHub.
FROM caddy:2-alpine AS history
ARG MTLHISTORY_REF=main
RUN mkdir -p /out/trades \
 && ( ( apk add --no-cache git \
      && git clone --depth 1 --filter=blob:none --sparse --branch "${MTLHISTORY_REF}" \
           https://github.com/Montelibero/MTLHistory.git /tmp/mtlhistory \
      && cd /tmp/mtlhistory \
      && git sparse-checkout set data/trades \
      && cp -R /tmp/mtlhistory/data/trades/. /out/trades/ ) \
   || echo "WARNING: could not fetch Montelibero/MTLHistory; the viewer will use GitHub at runtime" )

# Stage 2: site
# Use the official Caddy image
FROM caddy:2-alpine

# Copy the Caddyfile
COPY Caddyfile /etc/caddy/Caddyfile

# Copy the website files
COPY site/ /srv/

# Copy the trades archive next to the site (served from /data/trades/)
COPY --from=history /out/trades/ /srv/data/trades/

# Expose the port Caddy listens on
EXPOSE 80

LABEL org.opencontainers.image.source="https://github.com/Montelibero/viewer"
