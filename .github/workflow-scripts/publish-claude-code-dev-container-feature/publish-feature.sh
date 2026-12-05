#!/bin/bash
set -euo pipefail

feature_folder=.github/actions/setup-claude-code-in-dev-container/claude-code-feature
dockerfile=.github/actions/setup-dev-container-in-sandbox/Dockerfile
tool_version=$(sed --quiet --regexp-extended 's/.*@devcontainers\/cli@([0-9.]+).*/\1/p' "$dockerfile")
if [[ -z $tool_version ]]; then
  echo "::error::The Dockerfile does not name the version of the Dev Containers tool"
  exit 1
fi
namespace=${GITHUB_REPOSITORY_OWNER,,}/dev-container-features
feature_id=$(jq --exit-status --raw-output .id "$feature_folder/devcontainer-feature.json")
feature_version=$(jq --exit-status --raw-output .version "$feature_folder/devcontainer-feature.json")
publish_report=$(
  npx --yes "@devcontainers/cli@$tool_version" features publish "$feature_folder" --namespace "$namespace"
)
if ! digest=$(jq --exit-status --raw-output --arg id "$feature_id" '.[$id].digest' <<< "$publish_report"); then
  echo "::error::Version $feature_version of the feature is published already, so nothing was published"
  exit 1
fi
feature=ghcr.io/$namespace/$feature_id:$feature_version@$digest
echo "$feature"
echo "The Claude Code dev container feature is published as \`$feature\`." >> "$GITHUB_STEP_SUMMARY"
