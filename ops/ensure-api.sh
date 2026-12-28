#!/usr/bin/env bash
set -Eeuo pipefail
APP=/var/www/flowsee-studio
STATE=/var/lib/flowsee-studio-preview
STUDIO_PORT="${STUDIO_PORT:-3010}"
[[ $STUDIO_PORT =~ ^[0-9]+$ && $STUDIO_PORT -ge 1024 && $STUDIO_PORT -le 65535 ]] || { echo 'Invalid STUDIO_PORT.' >&2; exit 1; }
[[ $EUID -eq 0 ]] || { echo 'Run as root.' >&2; exit 1; }
NODE=$(command -v node)
[[ $NODE != /root/* ]] || { echo 'Studio needs a system Node 22+ executable accessible to its service user.' >&2; exit 1; }
"$NODE" -e 'if(Number(process.versions.node.split(".")[0])<22) throw Error("Studio requires Node 22+. Run the production deployment script.")'
command -v python3 >/dev/null || { echo 'python3 is required to update the Studio nginx proxy safely.' >&2; exit 1; }
cd "$APP"
DATA_DIR=$("$NODE" --env-file-if-exists=.env --input-type=module -e 'import {resolve} from "node:path"; console.log(resolve(process.env.STUDIO_DATA_DIR || ".local"))')
[[ $DATA_DIR == "$APP/.local" || $DATA_DIR == /var/lib/flowsee-studio || $DATA_DIR == "$STATE/.local" ]] || { echo 'Unrecognized data directory; refusing to change it.' >&2; exit 1; }
[[ -f "$DATA_DIR/db.json" && ! -L "$DATA_DIR" ]] || { echo 'Existing Studio database is required; refusing to create an empty replacement.' >&2; exit 1; }
# Read only the user count. Never print account records, hashes, tokens or environment values.
"$NODE" --input-type=module -e 'import {readFileSync} from "node:fs"; const db=JSON.parse(readFileSync(process.argv[1])); if(!Array.isArray(db.users)||db.users.length===0) throw Error("Existing Studio user directory is missing");' "$DATA_DIR/db.json"
install -d -m 700 "$STATE/backups"
BACKUP="$STATE/backups/api-$(date +%Y%m%d-%H%M%S)"
cp -a "$DATA_DIR" "$BACKUP"
id flowsee-studio >/dev/null 2>&1 || useradd --system --user-group --no-create-home --shell /usr/sbin/nologin flowsee-studio
chown -R --no-dereference flowsee-studio:flowsee-studio "$DATA_DIR"
chmod 700 "$DATA_DIR"
[[ ! -f "$APP/.env" ]] || chmod 600 "$APP/.env"
UNIT=/etc/systemd/system/flowsee-studio-api.service
[[ ! -f "$UNIT" ]] || cp -p "$UNIT" "$BACKUP.service"
if command -v ss >/dev/null; then
  STUDIO_MAIN_PID=$(systemctl show -p MainPID --value flowsee-studio-api.service 2>/dev/null || echo 0)
  PORT_LISTENERS=$(ss -lntpH "sport = :$STUDIO_PORT" 2>/dev/null || true)
  if [[ -n "$PORT_LISTENERS" ]] && { [[ "$STUDIO_MAIN_PID" == "0" || -z "$STUDIO_MAIN_PID" ]] || ! grep -q "pid=${STUDIO_MAIN_PID}," <<<"$PORT_LISTENERS"; }; then
    echo "Port $STUDIO_PORT is already in use by another process:" >&2
    echo "$PORT_LISTENERS" >&2
    exit 1
  fi
fi
cat > "$UNIT" <<EOF
[Unit]
Description=Flowsee Studio API
After=network.target
[Service]
Type=simple
User=flowsee-studio
Group=flowsee-studio
WorkingDirectory=$APP
EnvironmentFile=-$APP/.env
ExecStart=/usr/bin/env HOST=127.0.0.1 PORT=$STUDIO_PORT STUDIO_DATA_DIR=$DATA_DIR $NODE $APP/backend/server.mjs
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=$DATA_DIR
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now flowsee-studio-api.service
systemctl restart flowsee-studio-api.service
HEALTHY=0
for attempt in $(seq 1 20); do
  if curl --fail --silent --max-time 2 "http://127.0.0.1:$STUDIO_PORT/api/health" | grep -q '"status":"ok"'; then
    HEALTHY=1
    break
  fi
  sleep 1
done
if [[ $HEALTHY -ne 1 ]]; then
  echo "Studio API did not become healthy on port $STUDIO_PORT. Check journalctl -u flowsee-studio-api.service." >&2
  exit 1
fi
python3 "$APP/ops/update_studio_proxy.py" "$STUDIO_PORT"
echo "Studio API is healthy on port $STUDIO_PORT; existing data was preserved."
exit 0
