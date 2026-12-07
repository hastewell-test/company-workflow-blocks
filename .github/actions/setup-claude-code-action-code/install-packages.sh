#!/bin/bash
set -euo pipefail

cd "$CLAUDE_CODE_ACTION_PATH"
bun install --production
