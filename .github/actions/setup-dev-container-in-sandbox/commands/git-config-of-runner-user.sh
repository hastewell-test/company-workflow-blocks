#!/bin/bash
set -euo pipefail

global_git_config_files() {
  if [[ -n ${GIT_CONFIG_GLOBAL:-} ]]; then
    printf '%s\n' "$GIT_CONFIG_GLOBAL"
  else
    printf '%s\n' "$HOME/.gitconfig" "${XDG_CONFIG_HOME:-$HOME/.config}/git/config"
  fi
}

runner_user_has_git_config() {
  local file
  command -v git > /dev/null || return 1
  while IFS= read -r file; do
    if [[ -e $file ]]; then
      return 0
    fi
  done < <(global_git_config_files)
  return 1
}

if runner_user_has_git_config; then
  git config --global --includes --list --null
fi
