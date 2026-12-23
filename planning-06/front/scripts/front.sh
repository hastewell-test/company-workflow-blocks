#!/usr/bin/env bash
# The script of the front action. It lies in the folder of the action.
# P06-MARK-SCRIPT-COMMENT
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
never_printed="P06-MARK-SCRIPT-VARIABLE"

# A script of another folder of the same repository.
source "$here/../../shared/lib.sh"

p06_say "front.sh runs from the folder of the action. P06-MARK-SCRIPT-ECHO"
p06_say "front.sh: the data file has $(wc -c < "$here/../data/note.txt") bytes"
p06_say "front.sh: the input greeting has ${#GREETING} characters"
p06_say "RESULT front-script-and-shared-script: ok"

# An error on purpose, to see what an error message shows.
p06_missing_command "P06-MARK-ERROR-ARGUMENT" || true

echo "front-result=ok" >> "$GITHUB_OUTPUT"
