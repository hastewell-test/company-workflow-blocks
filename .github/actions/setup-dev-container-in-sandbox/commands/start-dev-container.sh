#!/bin/bash
set -euo pipefail

commands_folder=$(dirname "$0")
dev_containers_tool_path=$commands_folder/devcontainer
git_config_of_runner_user_path=$commands_folder/git-config-of-runner-user
bring_working_directory_into_volume_path=$(< "$commands_folder/bring-working-directory-into-sandbox-volume-path")
git_config_without_credentials_path=$(< "$commands_folder/git-config-without-credentials-path")
sandbox_docker_path=$(< "$commands_folder/sandbox-docker-path")
dev_containers_tool_user=$(< "$commands_folder/dev-containers-tool-user")
workspace_volume=$(< "$commands_folder/workspace-volume")
started_dev_container_path=$commands_folder/started-dev-container.json
dev_container_user_owner_path=$commands_folder/dev-container-user-owner
git_config_brought_in_path=$commands_folder/git-config-brought-into-dev-container
dev_container_image=${1:?}
git_config_check=("${@:2}")
workspace_folder_in_dev_container=/workspaces/${PWD##*/}
dev_container_definition=$(
  jq --null-input --arg image "$dev_container_image" --arg volume "$workspace_volume" \
    --arg folder "$workspace_folder_in_dev_container" '{
      image: $image,
      workspaceMount: "type=volume,source=\($volume),\"target=\($folder | gsub("\""; "\"\""))\",volume-nocopy",
      workspaceFolder: $folder
    }'
)

log() {
  echo "start-dev-container: $1" >&2
}

run_in_dev_container() {
  "$dev_containers_tool_path" exec --container-id "$container_id" "$@"
}

run_as_root_in_dev_container() {
  "$dev_containers_tool_path" exec --container-id "$container_id" --override-config /dev/stdin "$@" \
    <<< '{"remoteUser": "root"}'
}

wait_for_start_turn() {
  exec {start_lock}> "$commands_folder/start-lock"
  flock "$start_lock"
}

bring_working_directory_into_workspace() {
  local owner=$1
  "$bring_working_directory_into_volume_path" "$workspace_volume" "$owner" < /dev/null
}

pull_image_if_missing() {
  if ! "$sandbox_docker_path" image inspect "$dev_container_image" < /dev/null > /dev/null 2>&1; then
    "$sandbox_docker_path" pull --quiet "$dev_container_image" < /dev/null
  fi
}

bring_up_dev_container() {
  if ! start_report=$(
    "$dev_containers_tool_path" up --workspace-folder "$PWD" \
      --id-label "dev-container-start-folder=$commands_folder" --override-config /dev/stdin --no-lockfile \
      --skip-post-create <<< "$dev_container_definition"
  ); then
    echo "$start_report"
    exit 1
  fi
  container_id=$(jq --raw-output .containerId <<< "$start_report")
  container_user=$(jq --raw-output .remoteUser <<< "$start_report")
  container_workspace_folder=$(jq --raw-output .remoteWorkspaceFolder <<< "$start_report")
}

hand_workspace_folder_to_dev_container_user() {
  run_as_root_in_dev_container sh -c '
    set -e
    folder_owner=$(stat -c %u:%g "$1")
    user_id=$(id -u "$2" 2> /dev/null || echo "$2")
    group_id=$(id -g "$2" 2> /dev/null || echo "${folder_owner#*:}")
    if [ "$user_id:$group_id" != "$folder_owner" ]; then
      chown -h -R "$user_id:$group_id" "$1"
    fi
    echo "$user_id:$group_id"
  ' sh "$container_workspace_folder" "$container_user" < /dev/null > "$dev_container_user_owner_path"
}

run_user_commands_in_dev_container() {
  "$dev_containers_tool_path" run-user-commands --workspace-folder "$PWD" \
    --id-label "dev-container-start-folder=$commands_folder" --override-config /dev/stdin \
    <<< "$dev_container_definition"
}

make_home_folder_of_dev_container_user_if_missing() {
  local home_folder
  home_folder=$(run_in_dev_container sh -c 'printf "%s\n" "$HOME"' < /dev/null)
  run_as_root_in_dev_container sh -c '
    if [ -n "$1" ] && [ ! -e "$1" ]; then
      mkdir -p "$1" && chown "$2" "$1"
    fi
  ' sh "$home_folder" "$(< "$dev_container_user_owner_path")"
}

remember_dev_container() {
  jq --compact-output '{containerId, remoteUser, remoteWorkspaceFolder}' <<< "$start_report" \
    > "$started_dev_container_path"
}

read_started_dev_container() {
  container_id=$(jq --raw-output .containerId "$started_dev_container_path")
}

start_dev_container() {
  bring_working_directory_into_workspace "$dev_containers_tool_user"
  pull_image_if_missing
  bring_up_dev_container
  hand_workspace_folder_to_dev_container_user
  run_user_commands_in_dev_container
  make_home_folder_of_dev_container_user_if_missing
  remember_dev_container
}

entries_only_in_first() {
  LC_ALL=C comm --zero-terminated -23 <(LC_ALL=C sort --zero-terminated "$1") <(LC_ALL=C sort --zero-terminated "$2")
}

in_order_of_listing() {
  local listing_file=$1 entry
  local -A count_of_entry=()
  while IFS= read -r -d '' entry; do
    count_of_entry[$entry]=$((${count_of_entry[$entry]:-0} + 1))
  done
  while IFS= read -r -d '' entry; do
    if (( ${count_of_entry[$entry]:-0} > 0 )); then
      printf '%s\0' "$entry"
      count_of_entry[$entry]=$((count_of_entry[$entry] - 1))
    fi
  done < "$listing_file"
}

write_entries_into_git_config_file() {
  local config_file=$1 entry
  : > "$config_file"
  while IFS= read -r -d '' entry; do
    if [[ $entry == *$'\n'* ]]; then
      git config --file "$config_file" --add "${entry%%$'\n'*}" "${entry#*$'\n'}"
    else
      git config --file "$config_file" --add "$entry" true
    fi
  done
}

entries_without_credentials() {
  local entries_file=$1 config_file=$call_folder/entries.config
  write_entries_into_git_config_file "$config_file" < "$entries_file"
  "$git_config_without_credentials_path" < "$config_file" > "$config_file.without-credentials"
  if (( ${#git_config_check[@]} > 0 )); then
    "${git_config_check[@]}" < "$config_file.without-credentials"
  fi
  git config --file "$config_file.without-credentials" --list --null
}

value_pattern() {
  local value=$1 pattern='^' index character
  for (( index = 0; index < ${#value}; index++ )); do
    character=${value:index:1}
    case $character in
      [][\\.*^\$+?\(\){}\|]) pattern+="\\$character" ;;
      *) pattern+=$character ;;
    esac
  done
  printf '%s$' "$pattern"
}

arguments_of_git_config_changes() {
  local change entry value
  for change in remove add; do
    while IFS= read -r -d '' entry; do
      value=${entry#*$'\n'}
      printf '%s\0%s\0%s\0' "$change" "${entry%%$'\n'*}" "$value"
      if [[ $change == remove ]]; then
        printf '%s\0' "$(value_pattern "$value")"
      fi
    done < "$call_folder/$change"
  done
}

apply_git_config_changes_in_dev_container() {
  local -a changes
  mapfile -d '' changes < <(arguments_of_git_config_changes)
  if (( ${#changes[@]} == 0 )); then
    return
  fi
  run_in_dev_container sh -c '
    set -e
    remove_value() {
      count=$(git config --global --null --get-all "$1" "$3" | tr -cd "\0" | wc -c)
      if [ "$count" -gt 0 ]; then
        git config --global --unset-all "$1" "$3"
      fi
      while [ "$count" -gt 1 ]; do
        git config --global --add "$1" "$2"
        count=$((count - 1))
      done
    }
    if ! command -v git > /dev/null; then
      exit 0
    fi
    while [ "$#" -gt 0 ]; do
      if [ "$1" = remove ]; then
        remove_value "$2" "$3" "$4"
        shift 4
      else
        git config --global --add "$2" "$3"
        shift 3
      fi
    done
  ' sh "${changes[@]}" < /dev/null
}

bring_changed_git_config_of_runner_user_into_dev_container() {
  "$git_config_of_runner_user_path" > "$call_folder/git-config-now"
  if cmp --silent "$git_config_brought_in_path" "$call_folder/git-config-now"; then
    return
  fi
  entries_only_in_first "$git_config_brought_in_path" "$call_folder/git-config-now" > "$call_folder/removed-entries"
  entries_only_in_first "$call_folder/git-config-now" "$git_config_brought_in_path" |
    in_order_of_listing "$call_folder/git-config-now" > "$call_folder/added-entries"
  entries_without_credentials "$call_folder/removed-entries" > "$call_folder/remove"
  entries_without_credentials "$call_folder/added-entries" > "$call_folder/add"
  apply_git_config_changes_in_dev_container
  mv "$call_folder/git-config-now" "$git_config_brought_in_path"
}

wait_for_start_turn
call_folder=$(mktemp --directory "$commands_folder/call.XXXXXX")
trap 'rm --recursive --force "$call_folder"' EXIT
if [[ ! -e $started_dev_container_path ]]; then
  start_dev_container >&2
else
  read_started_dev_container
  bring_working_directory_into_workspace "$(< "$dev_container_user_owner_path")" >&2
fi
bring_changed_git_config_of_runner_user_into_dev_container >&2
cat "$started_dev_container_path"
