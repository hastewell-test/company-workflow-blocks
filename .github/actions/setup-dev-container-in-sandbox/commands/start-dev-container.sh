#!/bin/bash
set -euo pipefail

commands_folder=$(dirname "$0")
dev_containers_tool_path=$commands_folder/devcontainer
copy_working_directory_into_sandbox_path=$(< "$commands_folder/copy-working-directory-into-sandbox-path")
sandbox_docker_path=$(< "$commands_folder/sandbox-docker-path")
dev_containers_tool_user=$(< "$commands_folder/dev-containers-tool-user")
dev_container_image=$(< "$commands_folder/dev-container-image")
started_dev_container_path=$commands_folder/started-dev-container.json
feature_folder=${1:?}
feature_options=${2:?}
feature_id=$(jq --exit-status --raw-output .id "$feature_folder/devcontainer-feature.json")

run_as_root_in_dev_container() {
  "$dev_containers_tool_path" exec --container-id "$container_id" --override-config /dev/stdin "$@" \
    <<< '{"remoteUser": "root"}'
}

add_dev_container_definition_to_working_directory() {
  if [[ -e .devcontainer ]]; then
    feature_parent_folder=$(mktemp --directory .devcontainer/dev-container-start.XXXXXX)
    folder_added_to_working_directory=$feature_parent_folder
  else
    mkdir .devcontainer
    feature_parent_folder=$(mktemp --directory .devcontainer/dev-container-start.XXXXXX)
    folder_added_to_working_directory=.devcontainer
  fi
  trap 'rm --recursive "$folder_added_to_working_directory"' EXIT
  cp --recursive "$feature_folder" "$feature_parent_folder/$feature_id"
  dev_container_definition=$(jq --null-input --arg image "$dev_container_image" '{image: $image}')
  echo "$dev_container_definition" > "$feature_parent_folder/devcontainer.json"
}

copy_working_directory() {
  "$copy_working_directory_into_sandbox_path" "$dev_containers_tool_user"
}

pull_image_if_missing() {
  if ! "$sandbox_docker_path" image inspect "$dev_container_image" < /dev/null > /dev/null 2>&1; then
    "$sandbox_docker_path" pull --quiet "$dev_container_image" < /dev/null
  fi
}

bring_up_dev_container() {
  local features
  features=$(
    jq --null-input --compact-output --arg name "./$feature_id" --argjson options "$feature_options" \
      '{($name): $options}'
  )
  if ! start_report=$(
    "$dev_containers_tool_path" up --workspace-folder "$PWD" \
      --config "$PWD/$feature_parent_folder/devcontainer.json" \
      --id-label "dev-container-start-folder=$commands_folder" --no-lockfile \
      --additional-features "$features" --skip-post-create < /dev/null
  ); then
    echo "$start_report"
    exit 1
  fi
  container_id=$(jq --raw-output .containerId <<< "$start_report")
  container_user=$(jq --raw-output .remoteUser <<< "$start_report")
  container_workspace_folder=$(jq --raw-output .remoteWorkspaceFolder <<< "$start_report")
}

remove_folder_added_to_working_directory() {
  rm --recursive "$folder_added_to_working_directory"
  trap - EXIT
}

hand_workspace_folder_to_dev_container_user() {
  run_as_root_in_dev_container sh -c '
    set -e
    rm -rf "$1/$2"
    user_id=$(id -u "$3" 2> /dev/null || echo "$3")
    if [ "$user_id" != "$(stat -c %u "$1")" ]; then
      chown -h -R "$user_id" "$1"
    fi
  ' sh "$container_workspace_folder" "$folder_added_to_working_directory" "$container_user"
}

run_user_commands_in_dev_container() {
  "$dev_containers_tool_path" run-user-commands --workspace-folder "$PWD" \
    --id-label "dev-container-start-folder=$commands_folder" --override-config /dev/stdin \
    <<< "$dev_container_definition"
}

remember_dev_container() {
  jq --compact-output '{containerId, remoteUser, remoteWorkspaceFolder}' <<< "$start_report" \
    > "$started_dev_container_path"
}

start_dev_container() {
  add_dev_container_definition_to_working_directory
  copy_working_directory
  pull_image_if_missing
  bring_up_dev_container
  remove_folder_added_to_working_directory
  hand_workspace_folder_to_dev_container_user
  run_user_commands_in_dev_container
  remember_dev_container
}

if [[ ! -e $started_dev_container_path ]]; then
  start_dev_container >&2
fi
cat "$started_dev_container_path"
