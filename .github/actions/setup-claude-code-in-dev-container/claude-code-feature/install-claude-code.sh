#!/bin/sh
set -eu

if command -v claude > /dev/null || [ -x "$HOME/.local/bin/claude" ]; then
  exit 0
fi

version=$(cat /usr/local/share/claude-code-feature/version)
install_command='curl --fail --silent --show-error --location https://claude.ai/install.sh | bash -s -- "$1"'

for attempt in 1 2 3; do
  if command -v timeout > /dev/null; then
    timeout -k 10 120 sh -c "$install_command" sh "$version" || true
  else
    sh -c "$install_command" sh "$version" || true
  fi
  if [ -x "$HOME/.local/bin/claude" ]; then
    exit 0
  fi
  echo "Attempt $attempt to install Claude Code $version failed." >&2
  if [ "$attempt" != 3 ]; then
    sleep 5
  fi
done
exit 1
