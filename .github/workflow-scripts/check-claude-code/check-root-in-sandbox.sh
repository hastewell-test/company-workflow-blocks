#!/bin/bash
set -euo pipefail

claude_code_path=$1
refusal_text="cannot be used with root/sudo privileges"

output_of_claude_code_as_root_in_bypass_mode() {
  local home
  home=$(mktemp --directory)
  sudo env --ignore-environment PATH=/usr/bin:/bin HOME="$home" "$@" \
    timeout 60 "$claude_code_path" --print ok --dangerously-skip-permissions < /dev/null 2>&1 || true
  sudo rm --recursive --force "$home"
}

output_outside_sandbox=$(output_of_claude_code_as_root_in_bypass_mode)
output_in_sandbox=$(output_of_claude_code_as_root_in_bypass_mode IS_SANDBOX=1)

if [[ $output_outside_sandbox != *"$refusal_text"* ]]; then
  echo "::error::Claude Code no longer refuses bypass mode as root, so IS_SANDBOX may no longer be needed:" \
    "$output_outside_sandbox"
  exit 1
fi
if [[ $output_in_sandbox == *"$refusal_text"* ]]; then
  echo "::error::Claude Code refuses bypass mode as root even with IS_SANDBOX=1, which the dev container in the" \
    "sandbox relies on"
  exit 1
fi
