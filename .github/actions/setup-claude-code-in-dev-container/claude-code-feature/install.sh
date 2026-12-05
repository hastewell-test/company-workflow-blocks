#!/bin/sh
set -eu

version=${VERSION:-latest}
feature_folder=/usr/local/share/claude-code-feature

fail_unless_version_is_valid() {
  case $version in
    *[!0-9A-Za-z.+-]*)
      echo "Claude Code cannot be installed: $version is no version of Claude Code." >&2
      exit 1
      ;;
  esac
}

make_home_folder_of_container_user_if_missing() {
  if [ -n "$_REMOTE_USER_HOME" ] && [ ! -e "$_REMOTE_USER_HOME" ]; then
    mkdir -p "$_REMOTE_USER_HOME"
    chown "$_REMOTE_USER:$(id -g "$_REMOTE_USER")" "$_REMOTE_USER_HOME"
  fi
}

keep_installer_for_dev_container_creation() {
  install -D -m 755 install-claude-code.sh "$feature_folder/install-claude-code.sh"
  echo "$version" > "$feature_folder/version"
}

run_as_container_user() {
  local command=$1
  if [ "$_REMOTE_USER" = root ]; then
    sh -c "$command"
  else
    su "$_REMOTE_USER" -c "$command"
  fi
}

container_user_has_claude_code() {
  local finds_claude_code="${container_user_shell:-sh} -lic 'command -v claude'"
  local has_installed_claude_code='test -x "$HOME/.local/bin/claude"'
  command -v claude > /dev/null ||
    run_as_container_user "$finds_claude_code || $has_installed_claude_code" < /dev/null > /dev/null 2>&1
}

add_bash_and_curl_if_missing() {
  if command -v bash > /dev/null && command -v curl > /dev/null; then
    return
  fi
  if command -v apk > /dev/null; then
    apk add --no-cache bash curl
  elif command -v apt-get > /dev/null; then
    apt-get update
    DEBIAN_FRONTEND=noninteractive apt-get install --yes --no-install-recommends bash curl ca-certificates
    rm -rf /var/lib/apt/lists/*
  else
    echo "Claude Code cannot be installed: the image has no bash or curl, and neither apk nor apt-get to add them." >&2
    exit 1
  fi
}

fail_unless_version_is_valid
make_home_folder_of_container_user_if_missing
keep_installer_for_dev_container_creation
container_user_shell=$(awk -F : -v user="$_REMOTE_USER" '$1 == user { print $7 }' /etc/passwd)
if container_user_has_claude_code; then
  echo "The dev container's user already has Claude Code."
  exit 0
fi
add_bash_and_curl_if_missing
