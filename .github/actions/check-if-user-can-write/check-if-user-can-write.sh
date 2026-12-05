#!/bin/bash
set -euo pipefail

answer_file=$(mktemp "$RUNNER_TEMP/permission-answer.XXXXXX")

ask_github_for_permission() {
  local status
  status=$(
    curl --silent --show-error --max-time 60 --retry 3 --retry-max-time 60 --globoff --config - \
      --output "$answer_file" --write-out '%{http_code}' \
      --header "Accept: application/vnd.github+json" \
      "$GITHUB_API_URL/repos/$REPOSITORY/collaborators/$USER_LOGIN/permission" \
      <<< "header = \"Authorization: Bearer $TOKEN\""
  )
  if [[ $status == 200 ]]; then
    permission=$(jq --exit-status --raw-output .permission "$answer_file")
  elif [[ $status == 404 ]]; then
    permission=none
  else
    echo "::error::GitHub did not tell the permission of $USER_LOGIN (it answered $status)"
    exit 1
  fi
}

ask_github_for_permission
if [[ $permission == admin || $permission == write ]]; then
  echo "can-write=true" >> "$GITHUB_OUTPUT"
else
  echo "can-write=false" >> "$GITHUB_OUTPUT"
  if [[ $FAIL_WHEN_USER_CANNOT_WRITE == true ]]; then
    echo "::error::Actor does not have write permissions to the repository"
    exit 1
  fi
fi
