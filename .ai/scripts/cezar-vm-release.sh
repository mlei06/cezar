#!/usr/bin/env bash
set -euo pipefail

host_root="${CEZ_HOST_ROOT:-$HOME/cezar-host}"
export CEZ_HOME="${CEZ_HOME:-$host_root/state}"
export PATH="$host_root/tools/node/bin:$PATH"
versions="$CEZ_HOME/versions"
launcher="$CEZ_HOME/bin/cezar"
service=cezar-workspace.service
package=@open-mercato/cezar
health_url="${CEZ_HEALTH_URL:-http://127.0.0.1:7373/api/v1/health}"

case "${1:-}" in
  list) exec "$launcher" versions ;;
  stage|use)
    action=$1
    id="${2:-}"
    [[ "$id" =~ ^[[:alnum:]][[:alnum:].+-]*$ && "$id" != *..* ]] || { echo 'Invalid release ID' >&2; exit 2; }
    ;;
  *) echo "Usage: cezar-release list | stage <id> <local-tarball> | use <id>" >&2; exit 2 ;;
esac

umask 077
exec 9>"$CEZ_HOME/.cezar-release.lock"
flock 9

if [[ "$action" == stage ]]; then
  archive=$(realpath -- "${3:?Provide a local tarball}")
  [[ -f "$archive" && ! -e "$versions/$id" ]] || { echo 'Tarball missing or release already staged' >&2; exit 1; }
  scratch=$(mktemp -d "$versions/.stage.XXXXXXXX")
  trap 'if [[ -n "${scratch:-}" ]]; then rm -r -- "$scratch"; fi' EXIT
  npm install --prefix "$scratch" --no-audit --no-fund "$archive"
  node --input-type=module - "$scratch" "$package" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const [folder, pkg] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(join(folder, 'node_modules', pkg, 'package.json'), 'utf8'));
writeFileSync(join(folder, '.cezar-install.json'), JSON.stringify({ version, source: 'local', installedAt: new Date().toISOString() }));
JS
  test -f "$scratch/node_modules/$package/dist/index.js"
  mv -T -- "$scratch" "$versions/$id"
  scratch=
  exit 0
fi

previous=$(readlink "$versions/current")
if [[ "$id" == "$previous" ]]; then
  curl --retry 4 --retry-connrefused --retry-delay 1 --max-time 3 -fsS "$health_url" >/dev/null
  printf 'Active and healthy: %s\n' "$id"
  exit 0
fi

"$launcher" use "$id"
if systemctl --user restart "$service" &&
   curl --retry 8 --retry-connrefused --retry-delay 1 --max-time 3 -fsS "$health_url" >/dev/null; then
  printf 'Active and healthy: %s\n' "$id"
else
  printf 'Release %s failed health checks. Restoring %s.\n' "$id" "$previous" >&2
  "$launcher" use "$previous"
  systemctl --user restart "$service"
  curl --retry 8 --retry-connrefused --retry-delay 1 --max-time 3 -fsS "$health_url" >/dev/null
  exit 1
fi
