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
  for command in devcontainer start-dev-container; do
    install --mode 755 "$GITHUB_ACTION_PATH/commands/$command.sh" "$commands_folder/$command"
  done
}

write_settings_of_commands() {
  echo "$SANDBOX_DOCKER_PATH" > "$commands_folder/sandbox-docker-path"
  echo "$COPY_WORKING_DIRECTORY_INTO_SANDBOX_PATH" > "$commands_folder/copy-working-directory-into-sandbox-path"
  echo "$DEV_CONTAINERS_TOOL_IMAGE" > "$commands_folder/dev-containers-tool-image"
  echo "$DEV_CONTAINER_IMAGE" > "$commands_folder/dev-container-image"
  sandbox_docker run --rm --entrypoint sh "$DEV_CONTAINERS_TOOL_IMAGE" -c 'echo "$(id -u):$(id -g)"' \
    > "$commands_folder/dev-containers-tool-user"
  sandbox_docker run --rm --volume /var/run/docker.sock:/var/run/docker.sock \
    --entrypoint stat "$DEV_CONTAINERS_TOOL_IMAGE" -c %g /var/run/docker.sock \
    > "$commands_folder/sandbox-docker-socket-group-id"
}

write_outputs() {
  echo "dev-containers-tool-path=$commands_folder/devcontainer" >> "$GITHUB_OUTPUT"
  echo "start-dev-container-path=$commands_folder/start-dev-container" >> "$GITHUB_OUTPUT"
}

use_pulled_image_or_build_it
commands_folder=$(mktemp --directory "$RUNNER_TEMP/dev-container-in-sandbox.XXXXXX")
install_commands
write_settings_of_commands
write_outputs
