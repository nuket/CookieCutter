#!/usr/bin/env bash
# Bundles the extension for the Chrome Web Store and addons.mozilla.org.
# package.py does the work (see its header); this runs it with whichever
# Python 3 this machine has. On Windows there is package.ps1 as well.
set -euo pipefail

cd "$(dirname "$0")"

# "python3" can be a stub that only points at an app store, so each
# candidate is tried rather than merely looked up.
for py in python3 python py; do
    if "$py" -c 'import sys; sys.exit(sys.version_info < (3, 7))' >/dev/null 2>&1; then
        exec "$py" package.py "$@"
    fi
done

echo "error: Python 3 not found" >&2
exit 1
