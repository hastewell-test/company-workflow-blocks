#!/bin/bash
set -euo pipefail

commands_folder=$(dirname "$0")
sandbox_docker_path=$(< "$commands_folder/sandbox-docker-path")
dev_containers_tool_image=$(< "$commands_folder/dev-containers-tool-image")
sandbox_docker_socket_group_id=$(< "$commands_folder/sandbox-docker-socket-group-id")
working_directory_in_mount=${PWD//\"/\"\"}

exec "$sandbox_docker_path" run --rm --interactive \
  --group-add "$sandbox_docker_socket_group_id" --volume /var/run/docker.sock:/var/run/docker.sock \
  --mount "type=bind,\"source=$working_directory_in_mount\",\"target=$working_directory_in_mount\"" --workdir "$PWD" \
  "$dev_containers_tool_image" "$@"
