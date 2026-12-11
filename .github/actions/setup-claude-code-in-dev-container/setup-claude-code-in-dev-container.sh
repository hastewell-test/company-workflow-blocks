#!/bin/bash
set -euo pipefail

wrapper_folder=$(mktemp --directory "$RUNNER_TEMP/claude-code-wrapper.XXXXXX")
tool_relay_log_path=$wrapper_folder/tool-relay.log
dev_container_error_output_path=$wrapper_folder/dev-container-error-output.log

install_wrapper() {
  install --mode 755 "$GITHUB_ACTION_PATH/claude-code-wrapper.sh" "$wrapper_folder/claude"
  cp --recursive "$GITHUB_ACTION_PATH/tool-relay" "$wrapper_folder/tool-relay"
  cp --recursive "$GITHUB_ACTION_PATH/secret-detection" "$wrapper_folder/secret-detection"
  cp --recursive "$GITHUB_ACTION_PATH/claude-code-action-tool-servers" "$wrapper_folder/claude-code-action-tool-servers"
  cp --recursive "$GITHUB_ACTION_PATH/image-with-claude-code" "$wrapper_folder/image-with-claude-code"
}

write_settings_of_wrapper() {
  echo "$DEV_CONTAINERS_TOOL_PATH" > "$wrapper_folder/dev-containers-tool-path"
  echo "$START_DEV_CONTAINER_PATH" > "$wrapper_folder/start-dev-container-path"
  echo "$DOCKER_PATH" > "$wrapper_folder/docker-path"
  echo "$DEV_CONTAINER_IMAGE" > "$wrapper_folder/dev-container-image"
  echo "$CLAUDE_CODE_VERSION" > "$wrapper_folder/claude-code-version"
  echo "$BUN_PATH" > "$wrapper_folder/bun-path"
  echo "$tool_relay_log_path" > "$wrapper_folder/tool-relay-log-path"
  echo "$dev_container_error_output_path" > "$wrapper_folder/dev-container-error-output-path"
  touch "$wrapper_folder/time-of-last-picture-copy"
}

write_outputs() {
  echo "claude-code-path=$wrapper_folder/claude" >> "$GITHUB_OUTPUT"
  echo "tool-relay-log-path=$tool_relay_log_path" >> "$GITHUB_OUTPUT"
  echo "dev-container-error-output-path=$dev_container_error_output_path" >> "$GITHUB_OUTPUT"
}

install_wrapper
write_settings_of_wrapper
write_outputs
