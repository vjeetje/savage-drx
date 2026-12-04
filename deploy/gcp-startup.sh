#!/usr/bin/env bash
set -euo pipefail

# Savage DRX Cloud WebSocket-to-UDP Bridge — GCP Always Free e2-micro Startup Script
# Installs Caddy (automatic Let's Encrypt HTTPS/WSS via <EXTERNAL_IP>.sslip.io) and
# runs server.py locally on 127.0.0.1:8765 as a hardened systemd service.

export DEBIAN_FRONTEND=noninteractive

apt-get update -y
apt-get install -y --no-install-recommends git python3 ca-certificates curl debian-keyring debian-archive-keyring apt-transport-https

# Install Caddy (official repo) for automatic HTTPS/WSS + auto-renewal
if ! command -v caddy >/dev/null 2>&1; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' | tee /etc/apt/sources.list.d/caddy-stable.list >/dev/null
  apt-get update -y
  apt-get install -y caddy
fi

# Clone or update Savage DRX bridge repo (sparse/shallow to save disk)
APP_DIR="/opt/savage-drx"
if [ ! -d "$APP_DIR/.git" ]; then
  git clone --depth 1 https://github.com/vjeetje/savage-drx.git "$APP_DIR"
else
  git -C "$APP_DIR" pull --ff-only
fi

# Create dedicated unprivileged user
if ! id -u savagedrx >/dev/null 2>&1; then
  useradd --system --no-create-home --shell /usr/sbin/nologin savagedrx
fi
chown -R savagedrx:savagedrx "$APP_DIR"

# Systemd service for Savage DRX Python WebSocket-to-UDP bridge
cat >/etc/systemd/system/savage-drx-bridge.service <<'EOF'
[Unit]
Description=Savage DRX Cloud WebSocket-to-UDP Bridge
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=savagedrx
WorkingDirectory=/opt/savage-drx
Environment=SAVAGE_CLOUD_BRIDGE=1
Environment=SAVAGE_ALLOWED_ORIGIN=https://vjeetje.github.io
Environment=PORT=8765
ExecStart=/usr/bin/python3 /opt/savage-drx/server.py --port 8765
Restart=always
RestartSec=3
NoNewPrivileges=true
ProtectSystem=strict
ReadWritePaths=/opt/savage-drx/public/assets/maps
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now savage-drx-bridge.service

# Fetch VM external IP from GCP metadata server and configure Caddy HTTPS via sslip.io
EXT_IP="$(curl -s -H 'Metadata-Flavor: Google' http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip)"
DOMAIN="${EXT_IP}.sslip.io"

cat >/etc/caddy/Caddyfile <<EOF
${DOMAIN} {
    reverse_proxy 127.0.0.1:8765
}
EOF

systemctl enable --now caddy.service
systemctl reload caddy.service

echo "Savage DRX Bridge live at: https://${DOMAIN}"
