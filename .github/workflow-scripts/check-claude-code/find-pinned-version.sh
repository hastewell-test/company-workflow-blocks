#!/bin/bash
set -euo pipefail

version=$(
  sed --quiet --regexp-extended 's/^ +claude-code-version: ([0-9][^ ]*).*/\1/p' .github/workflows/run-claude.yml |
    sort --unique
)
if [[ ! $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::run-claude.yml does not pin Claude Code to one version"
  exit 1
fi
echo "version=$version" >> "$GITHUB_OUTPUT"
