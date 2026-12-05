#!/bin/bash
set -euo pipefail

docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin <<< "$TOKEN"
docker buildx imagetools create --tag "$IMAGE" "$IMAGE-amd64" "$IMAGE-arm64"
digest=$(
  docker buildx imagetools inspect --format '{{json .Manifest}}' "$IMAGE" |
    jq --exit-status --raw-output .digest
)
echo "$IMAGE@$digest"
echo "The image of the Dev Containers tool is published as \`$IMAGE@$digest\`." >> "$GITHUB_STEP_SUMMARY"
