#!/bin/bash
set -euo pipefail

bun --no-env-file --config="$CLAUDE_CODE_ACTION_PATH/bunfig.toml" \
  run "$GITHUB_ACTION_PATH/report-failure-in-unfinished-claude-comment.js"
