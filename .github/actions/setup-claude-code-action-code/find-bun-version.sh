#!/bin/bash
set -euo pipefail

version=$(sed --quiet --regexp-extended 's/^ +bun-version: ([0-9.]+)$/\1/p' "$CLAUDE_CODE_ACTION_PATH/action.yml")
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::The action.yml of Claude Code Action does not name one Bun version"
  exit 1
fi
echo "version=$version" >> "$GITHUB_OUTPUT"
