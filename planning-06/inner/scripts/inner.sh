#!/usr/bin/env bash
# The script of the inner action.
# P06-MARK-INNER-SCRIPT-COMMENT
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$here/../../shared/lib.sh"

p06_say "inner.sh runs. The input note has ${#NOTE} characters."
p06_say "RESULT inner-action: ok"
echo "inner-result=ok" >> "$GITHUB_OUTPUT"
