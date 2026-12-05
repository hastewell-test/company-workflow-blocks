#!/bin/bash
set -euo pipefail

dockerfile=.github/actions/setup-dev-container-in-sandbox/Dockerfile
tool_version=$(sed --quiet --regexp-extended 's/.*@devcontainers\/cli@([0-9.]+).*/\1/p' "$dockerfile")
alpine_version=$(sed --quiet --regexp-extended 's/^FROM alpine:([0-9.]+).*/\1/p' "$dockerfile")
if [[ -z $tool_version || -z $alpine_version ]]; then
  echo "::error::The Dockerfile does not name the versions of the Dev Containers tool and of Alpine"
  exit 1
fi
image=ghcr.io/${GITHUB_REPOSITORY_OWNER,,}/dev-containers-tool:$tool_version-alpine$alpine_version
docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin <<< "$TOKEN"
docker build --provenance=false --tag "$image-$PROCESSOR" - < "$dockerfile"
docker push "$image-$PROCESSOR"
echo "image=$image" >> "$GITHUB_OUTPUT"
