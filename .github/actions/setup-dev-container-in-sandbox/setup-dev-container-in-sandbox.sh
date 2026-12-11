#!/bin/bash
set -euo pipefail

sandbox_docker() {
  "$SANDBOX_DOCKER_PATH" "$@"
}

use_pulled_image_or_build_it() {
  if
    ! sandbox_docker image inspect "$DEV_CONTAINERS_TOOL_IMAGE" > /dev/null 2>&1 &&
      ! sandbox_docker pull --quiet "$DEV_CONTAINERS_TOOL_IMAGE" > /dev/null
  then
    echo "::notice::Could not pull the image of the Dev Containers tool, so the sandbox's Docker builds it"
    DEV_CONTAINERS_TOOL_IMAGE=dev-containers-tool
    sandbox_docker build --quiet --tag "$DEV_CONTAINERS_TOOL_IMAGE" - < "$GITHUB_ACTION_PATH/Dockerfile"
  fi
}

install_commands() {
  local command
  for command in devcontainer start-dev-container git-config-of-runner-user; do
    install --mode 755 "$GITHUB_ACTION_PATH/commands/$command.sh" "$commands_folder/$command"
  done
}

write_settings_of_commands() {
  echo "$SANDBOX_DOCKER_PATH" > "$commands_folder/sandbox-docker-path"
  echo "$BRING_WORKING_DIRECTORY_INTO_SANDBOX_VOLUME_PATH" \
    > "$commands_folder/bring-working-directory-into-sandbox-volume-path"
  echo "$GIT_CONFIG_WITHOUT_CREDENTIALS_PATH" > "$commands_folder/git-config-without-credentials-path"
  echo "workspace-of-${commands_folder##*/}" > "$commands_folder/workspace-volume"
  "$commands_folder/git-config-of-runner-user" > "$commands_folder/git-config-brought-into-dev-container"
  echo "$DEV_CONTAINERS_TOOL_IMAGE" > "$commands_folder/dev-containers-tool-image"
  sandbox_docker run --rm --entrypoint sh "$DEV_CONTAINERS_TOOL_IMAGE" -c 'echo "$(id -u):$(id -g)"' \
    > "$commands_folder/dev-containers-tool-user"
  sandbox_docker run --rm --volume /var/run/docker.sock:/var/run/docker.sock \
    --entrypoint stat "$DEV_CONTAINERS_TOOL_IMAGE" -c %g /var/run/docker.sock \
    > "$commands_folder/sandbox-docker-socket-group-id"
}

write_outputs() {
  echo "docker-path=$SANDBOX_DOCKER_PATH" >> "$GITHUB_OUTPUT"
  echo "dev-containers-tool-path=$commands_folder/devcontainer" >> "$GITHUB_OUTPUT"
  echo "start-dev-container-path=$commands_folder/start-dev-container" >> "$GITHUB_OUTPUT"
}

use_pulled_image_or_build_it
commands_folder=$(mktemp --directory "$RUNNER_TEMP/dev-container-in-sandbox.XXXXXX")
install_commands
write_settings_of_commands
write_outputs
