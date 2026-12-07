#!/bin/bash
set -euo pipefail

commit=$(
  sed --quiet --regexp-extended \
    --expression 's/.*uses: anthropics\/claude-code-action@([0-9a-f]{40}).*/\1/p' \
    --expression 's/^ +commit: ([0-9a-f]{40})( .*)?$/\1/p' \
    .github/workflows/run-claude.yml | sort --unique
)
if [[ ! $commit =~ ^[0-9a-f]{40}$ ]]; then
  echo "::error::run-claude.yml does not pin Claude Code Action to one commit everywhere it uses its code"
  exit 1
fi
echo "commit=$commit" >> "$GITHUB_OUTPUT"
