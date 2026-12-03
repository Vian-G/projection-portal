#!/bin/bash
set -euo pipefail
PORTAL_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
export PORTAL_ROOT

simulate=0
for option in "$@"; do
    if [[ "$option" == --simulate ]]; then simulate=1; fi
done
if [[ "$simulate" == 0 ]]; then
    printf 'macOS administrator authorization is required for D435 USB capture.\n'
    /usr/bin/sudo -v
    export PORTAL_USE_SUDO=1
fi
if [[ -n "${PORTAL_LOG:-}" ]]; then
    exec > >(/usr/bin/tee "$PORTAL_LOG") 2>&1
fi
exec "$PORTAL_ROOT/bin/portal-host" "$@"
