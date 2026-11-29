#!/usr/bin/env bash
# Read-only checks for the n8n server. Nothing is changed or written.
# It prints settings, yes/no answers and counts, never secret values, request
# data or log lines. Run it from your own computer; it isn't copied over:
#
#   ssh YOUR_USER@YOUR_SERVER 'bash -s' < n8n/check-server-readonly.sh
#
# "unknown" means it couldn't be checked; treat it as not verified. Keep the
# output private: don't commit it.
set -u
export LC_ALL=C

say() { printf '%-44s %s\n' "$1" "${2:-unknown}"; }
section() { printf '\n== %s\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }

# Reads that need root use sudo without a password prompt, or are skipped.
if [ "$(id -u)" = "0" ]; then
  as_root() { "$@"; }
  say "Signed in as root" "YES (use a non-root account)"
else
  as_root() { sudo -n "$@" 2>/dev/null; }
  say "Signed in as root" "no"
  sudo -n true 2>/dev/null || say "Root-only checks" "unknown (sudo needs a password)"
fi

section "SSH"
sshd_config="$(as_root sshd -T 2>/dev/null || as_root /usr/sbin/sshd -T 2>/dev/null || true)"
for key in permitrootlogin passwordauthentication kbdinteractiveauthentication; do
  say "$key" "$(printf '%s\n' "$sshd_config" | awk -v k="$key" '$1 == k { print $2; exit }')"
done

section "Server"
say "Firewall" "$(as_root ufw status 2>/dev/null | awk '/^Status:/ { print $2; exit }')"
say "Open firewall ports" "$(as_root ufw status 2>/dev/null | awk '/ALLOW/ { print $1 }' | sort -u | tr '\n' ' ')"
say "Clock synchronised" "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)"
say "Automatic security updates" "$(apt-config dump 2>/dev/null | awk -F'"' '/^APT::Periodic::Unattended-Upgrade / { print ($2 == "0" ? "off" : "on"); exit }')"
say "Restart needed for updates" "$([ -f /var/run/reboot-required ] && echo YES || echo no)"
say "Docker starts at boot" "$(systemctl is-enabled docker 2>/dev/null)"
say "Disk used" "$(df -P / 2>/dev/null | awk 'NR == 2 { print $5 }')"
say "Memory available (MB)" "$(free -m 2>/dev/null | awk '/^Mem:/ { print $7 }')"

docker_cmd=""
if have docker; then
  if docker ps >/dev/null 2>&1; then
    docker_cmd="docker"
  elif sudo -n docker ps >/dev/null 2>&1; then
    docker_cmd="sudo -n docker"
  fi
fi
if [ -z "$docker_cmd" ]; then
  section "Docker"
  say "Docker" "unknown (no permission to read it)"
  exit 0
fi
# Word splitting of $docker_cmd is intended. Standard input is closed so a
# command can't read the rest of this script.
d() { $docker_cmd "$@" </dev/null 2>/dev/null; }
label() { d inspect -f "{{ index .Config.Labels \"$2\" }}" "$1"; }

n8n="$(d ps --format '{{.ID}} {{.Image}}' | awk '$2 ~ /n8nio\/n8n/ { print $1; exit }')"
project="$([ -n "$n8n" ] && label "$n8n" com.docker.compose.project)"
find_container() {
  d ps --filter "label=com.docker.compose.project=$project" \
    --format '{{.ID}} {{.Image}}' |
    awk -v image="$1" '$2 ~ image { print $1; exit }'
}
if [ -z "$n8n" ] || [ -z "$project" ]; then
  section "Docker"
  say "n8n container" "unknown (no running n8n Compose project found)"
  exit 0
fi
# "none" only when Docker really answered; addresses aren't printed.
published_ports() {
  local ports
  if [ "$(d inspect -f '{{.HostConfig.NetworkMode}}' "$1")" = "host" ]; then
    echo "HOST NETWORK (every port is exposed)"
    return
  fi
  ports="$(d port "$1")" || return
  if [ -z "$ports" ]; then
    echo none
    return
  fi
  printf '%s\n' "$ports" | awk '{
    print $1 ($3 ~ /^(127\.|\[::1\])/ ? " (this server only)" : " (PUBLIC)")
  }' | sort -u | tr '\n' ' '
}
postgres="$(find_container 'postgres')"
caddy="$(find_container 'caddy')"

section "Containers"
for item in "n8n:$n8n" "PostgreSQL:$postgres" "Caddy:$caddy"; do
  name="${item%%:*}"
  id="${item#*:}"
  if [ -z "$id" ]; then
    say "$name" "unknown (not found)"
    continue
  fi
  say "$name published ports" "$(published_ports "$id")"
  say "$name restart policy" "$(d inspect -f '{{.HostConfig.RestartPolicy.Name}}' "$id")"
  say "$name health check" "$(d inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}NOT SET{{end}}' "$id")"
  say "$name memory limit" "$(d inspect -f '{{.HostConfig.Memory}}' "$id" | awk '{ print ($1 == 0 ? "NOT SET" : int($1 / 1048576) " MB") }')"
  say "$name log limit (max-size)" "$(d inspect -f '{{with index .HostConfig.LogConfig.Config "max-size"}}{{.}}{{else}}NOT SET{{end}}' "$id")"
done

section "n8n settings (these names aren't secrets)"
can_exec=""
d exec "$n8n" true && can_exec="yes"
for name in DB_TYPE N8N_PROTOCOL N8N_SECURE_COOKIE N8N_DIAGNOSTICS_ENABLED \
  N8N_BLOCK_ENV_ACCESS_IN_NODE EXECUTIONS_DATA_PRUNE EXECUTIONS_DATA_MAX_AGE \
  EXECUTIONS_DATA_PRUNE_HARD_DELETE_INTERVAL \
  EXECUTIONS_DATA_HARD_DELETE_BUFFER N8N_EXECUTION_DATA_STORAGE_MODE \
  N8N_LOG_LEVEL; do
  if [ -z "$can_exec" ]; then
    say "$name"
    continue
  fi
  value="$(d exec "$n8n" printenv "$name")"
  say "$name" "${value:-not set (n8n default)}"
done
say "N8N_ENCRYPTION_KEY in the environment" "$(d exec "$n8n" sh -c 'if [ -n "${N8N_ENCRYPTION_KEY:-}" ] || [ -n "${N8N_ENCRYPTION_KEY_FILE:-}" ]; then echo yes; else echo "no (may be in the data volume)"; fi')"
folder="$(label "$n8n" com.docker.compose.project.working_dir)"
say ".env permissions (expect 600)" "$([ -n "$folder" ] && { stat -c '%a' "$folder/.env" 2>/dev/null || as_root stat -c '%a' "$folder/.env"; })"

section "n8n database (read-only queries, counts only)"
sql() {
  [ -n "$postgres" ] || return 0
  # Each query runs in a read-only transaction.
  d exec -e PGOPTIONS='-c default_transaction_read_only=on' "$postgres" \
    sh -c 'psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atqc "$1"' _ "$1"
}
say "Workflows stored in PostgreSQL" "$(sql 'select count(*) from workflow_entity')"
say "Users" "$(sql 'select count(*) from "user"')"
say "Users with 2FA on" "$(sql 'select count(*) from "user" where "mfaEnabled"')"
say "Saved run rows" "$(sql 'select count(*) from execution_entity')"
# These only cover run data kept in PostgreSQL. If the storage mode above
# isn't the database, run data is elsewhere and these counts prove nothing.
say "Run rows with a request signature" "$(sql "select count(*) from execution_data where data ilike '%x-lendloop-signature%'")"
say "Run rows with a Bearer token" "$(sql "select count(*) from execution_data where data ilike '%bearer ey%'")"

section "Proxy and logs (counts only)"
if [ -n "$caddy" ]; then
  caddyfile="$(d exec "$caddy" cat /etc/caddy/Caddyfile)"
  if [ -n "$caddyfile" ]; then
    say "Caddy IP restriction rules" "$(printf '%s\n' "$caddyfile" | grep -cE '^[^#]*(remote_ip|client_ip)')"
    say "Caddy password rules" "$(printf '%s\n' "$caddyfile" | grep -cE '^[^#]*basic_?auth')"
    say "Caddy access log settings" "$(printf '%s\n' "$caddyfile" | grep -cE '^[[:space:]]*log([[:space:]]|\{|$)')"
    say "Caddy logs credentials (expect 0)" "$(printf '%s\n' "$caddyfile" | grep -cE '^[^#]*log_credentials')"
  else
    say "Caddy configuration"
  fi
fi
for item in "n8n:$n8n" "Caddy:$caddy"; do
  id="${item#*:}"
  [ -n "$id" ] || continue
  # A failed read must not look like a clean result.
  if d logs --tail 1 "$id" >/dev/null; then
    matches="$($docker_cmd logs --since 24h "$id" </dev/null 2>&1 | grep -ciE 'x-lendloop-signature|bearer ey')"
  else
    matches="unknown (logs can't be read)"
  fi
  say "${item%%:*} log lines with request secrets, 24 h" "$matches"
done

section "Backups (a script can't prove that a restore works)"
if as_root true; then
  say "Scheduled jobs that mention pg_dump" "$(as_root grep -rlsE 'pg_dump' /etc/cron.d /etc/cron.daily /etc/crontab /etc/systemd/system /var/spool/cron 2>/dev/null | wc -l | tr -d ' ')"
else
  say "Scheduled jobs that mention pg_dump"
fi
printf '\nDone. Nothing was changed.\n'
