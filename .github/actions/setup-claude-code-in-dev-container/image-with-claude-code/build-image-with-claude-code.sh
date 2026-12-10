#!/bin/bash
set -euo pipefail

docker_path=${1:?}
image=${2:?}
claude_code_version=${3:?}
dockerfile_path=$(dirname "$0")/Dockerfile
claude_code_folder=/opt/pinned-claude-code
claude_code_path=$claude_code_folder/bin/claude
bash_for_claude_code_path=$claude_code_folder/shell/bash

run_docker() {
  "$docker_path" "$@" < /dev/null
}

fail() {
  echo "Could not add Claude Code $claude_code_version to the image $image, because $1" >&2
  exit 1
}

fail_unless_version_is_exact() {
  if [[ ! $claude_code_version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    fail "the version is not one exact version such as 2.1.325."
  fi
}

pull_image_if_missing() {
  if ! run_docker image inspect "$image" > /dev/null 2>&1; then
    run_docker pull --quiet "$image" > /dev/null || fail "it could not be pulled."
  fi
}

read_platform_and_id_of_image() {
  platform=$(run_docker image inspect --format '{{.Os}}/{{.Architecture}}{{with .Variant}}/{{.}}{{end}}' "$image")
  image_id=$(run_docker image inspect --format '{{.Id}}' "$image")
}

read_c_library_of_image() {
  c_library=$(
    run_docker run --rm --network none --platform "$platform" --entrypoint sh "$image" -c '
      for loader in /lib/ld-musl-*.so.1; do
        if [ -e "$loader" ]; then
          echo musl
          exit
        fi
      done
      for loader in /lib64/ld-linux-*.so.2 /lib/ld-linux-*.so.*; do
        if [ -e "$loader" ]; then
          echo glibc
          exit
        fi
      done
    '
  ) || fail "its sh could not be run to find its C library."
  if [[ -z $c_library ]]; then
    fail "it has neither glibc nor musl, one of which Claude Code needs."
  fi
}

name_built_image() {
  built_image=image-with-claude-code:$(
    {
      cat "$dockerfile_path"
      printf '%s\n' "$image_id" "$platform" "$c_library" "$claude_code_version" "$claude_code_folder"
    } | sha256sum | cut --characters 1-32
  )
}

build_image() {
  if
    ! "$docker_path" build --progress plain --platform "$platform" --tag "$built_image" --build-arg IMAGE="$image" \
      --build-arg C_LIBRARY="$c_library" --build-arg CLAUDE_CODE_VERSION="$claude_code_version" \
      --build-arg CLAUDE_CODE_FOLDER="$claude_code_folder" - < "$dockerfile_path" >&2
  then
    fail "the build above failed."
  fi
}

fail_unless_claude_code_runs_in_built_image() {
  local reported_version
  if ! reported_version=$(
    run_docker run --rm --network none --platform "$platform" --entrypoint "$claude_code_path" \
      --env DISABLE_UPDATES=1 "$built_image" --version 2>&1
  ); then
    fail "Claude Code does not run in it: $reported_version"
  fi
  if [[ $reported_version != "$claude_code_version (Claude Code)" ]]; then
    fail "Claude Code reports $reported_version in it."
  fi
}

fail_unless_bash_for_claude_code_runs_in_built_image() {
  local output
  if ! output=$(
    run_docker run --rm --network none --platform "$platform" --entrypoint "$bash_for_claude_code_path" \
      "$built_image" -c true 2>&1
  ); then
    fail "the bash for Claude Code does not run in it: $output"
  fi
}

write_built_image() {
  jq --null-input --compact-output --arg image "$built_image" --arg claudeCodePath "$claude_code_path" \
    --arg bashForClaudeCodePath "$bash_for_claude_code_path" '{$image, $claudeCodePath, $bashForClaudeCodePath}'
}

fail_unless_version_is_exact
pull_image_if_missing
read_platform_and_id_of_image
read_c_library_of_image
name_built_image
build_image
fail_unless_claude_code_runs_in_built_image
fail_unless_bash_for_claude_code_runs_in_built_image
write_built_image
