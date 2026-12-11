#!/bin/bash
set -euo pipefail

wrapper_folder=$(dirname "$0")
working_directory=$(realpath .)
dev_containers_tool_path=$(< "$wrapper_folder/dev-containers-tool-path")
start_dev_container_path=$(< "$wrapper_folder/start-dev-container-path")
docker_path=$(< "$wrapper_folder/docker-path")
dev_container_image=$(< "$wrapper_folder/dev-container-image")
claude_code_version=$(< "$wrapper_folder/claude-code-version")
build_image_with_claude_code_path=$wrapper_folder/image-with-claude-code/build-image-with-claude-code.sh
built_image_path=$wrapper_folder/image-with-claude-code.json
home_folder_made_path=$wrapper_folder/home-folder-made
bun_path=$(< "$wrapper_folder/bun-path")
tool_relay_path=$wrapper_folder/claude-code-action-tool-servers/claude-code-action-tool-relay.js
secret_check_path=$wrapper_folder/secret-detection/fail-if-text-holds-secret.js
tool_relay_log_path=$(< "$wrapper_folder/tool-relay-log-path")
dev_container_error_output_path=$(< "$wrapper_folder/dev-container-error-output-path")
runner_pictures_folder=/tmp/github-images
runner_claude_code_settings_path=$HOME/.claude/settings.json
names_of_variables_for_claude_code='^(ANTHROPIC|CLAUDE)_|^(MCP_TIMEOUT|MCP_TOOL_TIMEOUT|MAX_MCP_OUTPUT_TOKENS)$'
names_of_secret_variables='TOKEN|SECRET|PASSWORD'

run_in_dev_container() {
  "$dev_containers_tool_path" exec --container-id "$container_id" "$@"
}

run_as_root_in_dev_container() {
  "$dev_containers_tool_path" exec --container-id "$container_id" --override-config /dev/stdin "$@" \
    <<< '{"remoteUser": "root"}'
}

copy_files_into_dev_container() {
  local folder=$1
  run_as_root_in_dev_container sh -c 'mkdir -p "$1" && chown "$2" "$1"' sh "$folder" "$container_user"
  tar --create --directory "$folder" "${@:2}" |
    run_in_dev_container tar --extract --no-same-owner --directory "$folder"
}

fail_if_text_holds_secret() {
  local text_description=$1
  "$bun_path" "$secret_check_path" "$text_description" "$names_of_secret_variables" \
    "$names_of_variables_for_claude_code" 2>&"$wrapper_error_output"
}

build_image_with_claude_code_or_read_it() {
  if [[ ! -e $built_image_path ]]; then
    bash "$build_image_with_claude_code_path" "$docker_path" "$dev_container_image" "$claude_code_version" \
      < /dev/null > "$built_image_path.new"
    mv "$built_image_path.new" "$built_image_path"
  fi
  built_image=$(jq --raw-output .image "$built_image_path")
  claude_code_path=$(jq --raw-output .claudeCodePath "$built_image_path")
  bash_for_claude_code_path=$(jq --raw-output .bashForClaudeCodePath "$built_image_path")
}

start_dev_container_or_read_it() {
  local dev_container
  dev_container=$("$start_dev_container_path" "$built_image" < /dev/null)
  container_id=$(jq --raw-output .containerId <<< "$dev_container")
  container_user=$(jq --raw-output .remoteUser <<< "$dev_container")
  container_workspace_folder=$(jq --raw-output .remoteWorkspaceFolder <<< "$dev_container")
}

make_home_folder_of_dev_container_user_if_missing() {
  local home_folder
  if [[ -e $home_folder_made_path ]]; then
    return
  fi
  home_folder=$(run_in_dev_container sh -c 'printf "%s\n" "$HOME"' < /dev/null)
  run_as_root_in_dev_container sh -c '
    if [ -n "$1" ] && [ ! -e "$1" ]; then
      mkdir -p "$1" && chown "$(id -u "$2"):$(id -g "$2")" "$1"
    fi
  ' sh "$home_folder" "$container_user"
  touch "$home_folder_made_path"
}

copy_new_pictures_into_dev_container() {
  local -a pictures_not_yet_copied
  touch "$wrapper_folder/time-of-this-picture-copy"
  mapfile -d '' pictures_not_yet_copied < <(
    find "$runner_pictures_folder" -maxdepth 1 -type f -newer "$wrapper_folder/time-of-last-picture-copy" \
      -printf './%f\0' 2> /dev/null
  )
  if (( ${#pictures_not_yet_copied[@]} > 0 )); then
    copy_files_into_dev_container "$runner_pictures_folder" "${pictures_not_yet_copied[@]}"
  fi
  mv "$wrapper_folder/time-of-this-picture-copy" "$wrapper_folder/time-of-last-picture-copy"
}

is_in_working_directory() {
  local path=$1
  [[ $path == "$working_directory" || $path == "$working_directory"/* ]]
}

is_name_of_same_or_parent_folder() {
  local name=$1
  [[ $name == "" || $name == . || $name == .. ]]
}

path_in_dev_container_when_reached_through_working_directory() {
  local path=$1 reached_folder=$working_directory name link_target rest_of_path
  local -a names_left names_of_link_target
  if [[ $path == /* ]]; then
    reached_folder=/
  fi
  mapfile -d / -t names_left < <(printf '%s' "$path")
  while (( ${#names_left[@]} > 0 )); do
    name=${names_left[0]}
    if is_in_working_directory "$reached_folder" && ! is_name_of_same_or_parent_folder "$name"; then
      break
    fi
    names_left=("${names_left[@]:1}")
    if [[ $name == "" || $name == . ]]; then
      continue
    elif [[ $name == .. ]]; then
      reached_folder=${reached_folder%/*}
      reached_folder=${reached_folder:-/}
    elif [[ -L $reached_folder/$name ]]; then
      IFS= read -r -d '' link_target < <(readlink --zero "$reached_folder/$name") || return
      if [[ $link_target == /* ]]; then
        reached_folder=/
      fi
      mapfile -d / -t names_of_link_target < <(printf '%s' "$link_target")
      names_left=("${names_of_link_target[@]}" "${names_left[@]}")
    else
      reached_folder=${reached_folder%/}/$name
    fi
  done
  if is_in_working_directory "$reached_folder"; then
    rest_of_path=$(IFS=/ && printf '%s' "${names_left[*]}")
    printf '%s\n' "$container_workspace_folder${reached_folder#"$working_directory"}${rest_of_path:+/$rest_of_path}"
  fi
}

make_added_plugin_marketplace_reachable_in_dev_container() {
  local marketplace_folder=${claude_code_arguments[3]:-} path_in_dev_container
  if [[
    ${claude_code_arguments[0]:-} == plugin &&
    ${claude_code_arguments[1]:-} == marketplace &&
    ${claude_code_arguments[2]:-} == add &&
    -d $marketplace_folder
  ]]; then
    path_in_dev_container=$(path_in_dev_container_when_reached_through_working_directory "$marketplace_folder")
    if [[ -n $path_in_dev_container ]]; then
      claude_code_arguments[3]=$path_in_dev_container
    else
      claude_code_arguments[3]=$(realpath "$marketplace_folder")
      copy_files_into_dev_container "${claude_code_arguments[3]}" .
    fi
  fi
}

send_changed_claude_code_settings_into_dev_container() {
  local settings_already_in_dev_container merged_settings
  if
    [[ ! -f $runner_claude_code_settings_path ]] ||
    cmp --silent "$runner_claude_code_settings_path" "$wrapper_folder/sent-claude-code-settings.json"
  then
    return
  fi
  fail_if_text_holds_secret "the Claude Code settings file" < "$runner_claude_code_settings_path"
  settings_already_in_dev_container=$(
    run_in_dev_container sh -c 'cat "$HOME/.claude/settings.json" 2> /dev/null || true' < /dev/null
  )
  if
    ! merged_settings=$(
      jq --slurp '(.[0] // {}) + .[1]' \
        <(echo "$settings_already_in_dev_container") "$runner_claude_code_settings_path"
    )
  then
    merged_settings=$(< "$runner_claude_code_settings_path")
  fi
  run_in_dev_container sh -c 'mkdir -p "$HOME/.claude" && cat > "$HOME/.claude/settings.json"' \
    <<< "$merged_settings"
  cp "$runner_claude_code_settings_path" "$wrapper_folder/sent-claude-code-settings.json"
}

end_call() {
  if [[ -n $call_folder_in_dev_container ]]; then
    run_in_dev_container sh -c '
      kill "$(cat "$1/claude-code-process-id" 2> /dev/null)" 2> /dev/null
      rm -rf "$1"
    ' sh "$call_folder_in_dev_container" < /dev/null || true
  fi
  if [[ -n $claude_code_process_id ]]; then
    kill "$claude_code_process_id" 2> /dev/null || true
  fi
  if [[ -n $tool_relay_process_id ]]; then
    kill "$tool_relay_process_id" 2> /dev/null || true
    wait "$tool_relay_process_id" 2> /dev/null || true
  fi
  if [[ -n $call_folder ]]; then
    rm --recursive --force "$call_folder"
  fi
}

claude_code_arguments_name_tool_servers() {
  local argument
  for argument in "${claude_code_arguments[@]}"; do
    if [[ $argument == --mcp-config || $argument == --mcp-config=* ]]; then
      return 0
    fi
  done
  return 1
}

start_tool_relay() {
  call_folder=$(mktemp --directory "$wrapper_folder/call.XXXXXX")
  printf '%s\0' "${claude_code_arguments[@]}" > "$call_folder/claude-code-arguments"
  "$bun_path" "$tool_relay_path" "$call_folder" "$dev_containers_tool_path" "$container_id" \
    "$container_workspace_folder" "$wrapper_folder/tool-server-programs" "$names_of_secret_variables" \
    "$names_of_variables_for_claude_code" < /dev/null >> "$tool_relay_log_path" 2>&1 {wrapper_error_output}>&- &
  tool_relay_process_id=$!
}

environment_for_claude_code() {
  local single_quote="'" name value
  for name in $(compgen -A export | grep --extended-regexp "$names_of_variables_for_claude_code"); do
    value=${!name}
    printf '%s\n' "export $name='${value//$single_quote/$single_quote\\$single_quote$single_quote}'"
  done
  printf '%s\n' "export IS_SANDBOX=1"
}

send_environment_into_dev_container() {
  call_folder_in_dev_container=$(
    environment_for_claude_code |
      run_in_dev_container sh -c '
        set -e
        umask 077
        call_folder=$(mktemp -d)
        cat > "$call_folder/environment"
        echo "$call_folder"
      '
  )
}

wait_for_tool_relay() {
  until [[ -e $call_folder/tool-relay-ready ]]; do
    if ! kill -0 "$tool_relay_process_id" 2> /dev/null && [[ ! -e $call_folder/tool-relay-ready ]]; then
      echo "Could not start Claude Code, because the tool relay ended before it was ready" \
        "(its log: $tool_relay_log_path)." >&"$wrapper_error_output"
      exit 1
    fi
    sleep 0.1
  done
  mapfile -d '' claude_code_arguments < "$call_folder/rewritten-claude-code-arguments"
}

run_claude_code() {
  "$dev_containers_tool_path" exec --container-id "$container_id" sh -c '
    set -e
    call_folder=$1
    remove_call_folder() {
      rm -rf "$call_folder"
    }
    trap remove_call_folder EXIT
    . "$call_folder/environment"
    rm -f "$call_folder/environment"
    cd "$2"
    claude_code_path=$3
    bash_for_claude_code_path=$4
    shift 4
    if [ ! -x "$claude_code_path" ]; then
      echo "The dev container has no Claude Code at $claude_code_path." >&2
      exit 1
    fi
    if [ -z "${CLAUDE_CODE_SHELL:-}" ] && ! command -v bash > /dev/null && ! command -v zsh > /dev/null; then
      export CLAUDE_CODE_SHELL="$bash_for_claude_code_path"
    fi
    export PATH="${claude_code_path%/*}:$PATH"
    export DISABLE_UPDATES=1
    exec 3<&0
    "$claude_code_path" "$@" <&3 &
    echo "$!" > "$call_folder/claude-code-process-id" || kill "$!"
    exit_code=0
    wait "$!" || exit_code=$?
    exit "$exit_code"
  ' sh "$call_folder_in_dev_container" "$container_workspace_folder" "$claude_code_path" "$bash_for_claude_code_path" \
    "${claude_code_arguments[@]}" <&0 {wrapper_error_output}>&- &
  claude_code_process_id=$!
  exit_code=0
  wait "$claude_code_process_id" || exit_code=$?
  claude_code_process_id=""
  call_folder_in_dev_container=""
}

keep_error_output_of_dev_container_apart() {
  exec {wrapper_error_output}>&2 2>> "$dev_container_error_output_path"
}

end_wrapper() {
  local wrapper_exit_code=$?
  end_call
  if (( wrapper_exit_code != 0 )); then
    echo "The Claude Code wrapper ended with exit code $wrapper_exit_code" \
      "(the error output of the dev container: $dev_container_error_output_path)." >&"$wrapper_error_output"
  fi
}

claude_code_arguments=("$@")
claude_code_process_id=""
tool_relay_process_id=""
call_folder=""
call_folder_in_dev_container=""

keep_error_output_of_dev_container_apart
trap end_wrapper EXIT
build_image_with_claude_code_or_read_it
start_dev_container_or_read_it
make_home_folder_of_dev_container_user_if_missing
copy_new_pictures_into_dev_container
make_added_plugin_marketplace_reachable_in_dev_container
send_changed_claude_code_settings_into_dev_container

trap 'exit 143' TERM
if claude_code_arguments_name_tool_servers; then
  start_tool_relay
else
  printf '%s\n' "${claude_code_arguments[@]}" | fail_if_text_holds_secret "an argument of Claude Code"
fi
send_environment_into_dev_container
if [[ -n $call_folder ]]; then
  wait_for_tool_relay
fi
run_claude_code
exit "$exit_code"
