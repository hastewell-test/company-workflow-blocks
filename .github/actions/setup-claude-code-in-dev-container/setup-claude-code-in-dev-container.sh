#!/bin/bash
set -euo pipefail

wrapper_folder=$(mktemp --directory "$RUNNER_TEMP/claude-code-wrapper.XXXXXX")

install_wrapper() {
  install --mode 755 "$GITHUB_ACTION_PATH/claude-code-wrapper.sh" "$wrapper_folder/claude"
  cp --recursive "$GITHUB_ACTION_PATH/claude-code-feature" "$wrapper_folder/claude-code-feature"
  cp --recursive "$GITHUB_ACTION_PATH/tool-relay" "$wrapper_folder/tool-relay"
  cp --recursive "$GITHUB_ACTION_PATH/secret-detection" "$wrapper_folder/secret-detection"
  cp --recursive "$GITHUB_ACTION_PATH/claude-code-action-tool-servers" "$wrapper_folder/claude-code-action-tool-servers"
}

write_settings_of_wrapper() {
  echo "$DEV_CONTAINERS_TOOL_PATH" > "$wrapper_folder/dev-containers-tool-path"
  echo "$START_DEV_CONTAINER_PATH" > "$wrapper_folder/start-dev-container-path"
  echo "$CLAUDE_CODE_VERSION" > "$wrapper_folder/claude-code-version"
  echo "$BUN_PATH" > "$wrapper_folder/bun-path"
  touch "$wrapper_folder/time-of-last-picture-copy"
}

write_outputs() {
  echo "claude-code-path=$wrapper_folder/claude" >> "$GITHUB_OUTPUT"
  echo "tool-relay-log-path=$wrapper_folder/tool-relay.log" >> "$GITHUB_OUTPUT"
}

install_wrapper
write_settings_of_wrapper
write_outputs
