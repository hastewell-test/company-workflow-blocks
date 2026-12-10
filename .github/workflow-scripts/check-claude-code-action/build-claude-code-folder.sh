#!/bin/bash
set -euo pipefail

version=${1:?}
folder=${2:?}
dockerfile_path=.github/actions/setup-claude-code-in-dev-container/image-with-claude-code/Dockerfile

docker build --progress plain --target claude-code-folder --build-arg IMAGE=scratch --build-arg C_LIBRARY=glibc \
  --build-arg CLAUDE_CODE_VERSION="$version" --build-arg CLAUDE_CODE_FOLDER="$folder" \
  --output "type=local,dest=$folder" - < "$dockerfile_path"
