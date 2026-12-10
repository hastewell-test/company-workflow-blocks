# check=skip=InvalidDefaultArgInFrom

ARG IMAGE
ARG C_LIBRARY

FROM node:22.24.0-trixie-slim@sha256:8aab0e10f343ab58893adc2250a47ec2bd1d3bf0d255e2d971a3045abbaea4e1 AS node-for-glibc
FROM node:22.24.0-alpine3.25@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498 AS node-for-musl

FROM node-for-${C_LIBRARY} AS claude-code-install
ARG CLAUDE_CODE_VERSION
ARG CLAUDE_CODE_FOLDER
RUN npm install --global --prefix "$CLAUDE_CODE_FOLDER" --no-audit --no-fund --no-update-notifier \
      "@anthropic-ai/claude-code@$CLAUDE_CODE_VERSION" && \
    reported_version=$(DISABLE_UPDATES=1 "$CLAUDE_CODE_FOLDER/bin/claude" --version) && \
    if [ "$reported_version" != "$CLAUDE_CODE_VERSION (Claude Code)" ]; then \
      echo "The installed Claude Code reports $reported_version instead of $CLAUDE_CODE_VERSION." >&2; \
      exit 1; \
    fi

FROM debian:trixie-20261123-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS bash-install
RUN apt-get update && \
    apt-get install --yes --no-install-recommends bash-static && \
    mkdir /bash-for-claude-code && \
    cp "$(command -v bash-static)" /bash-for-claude-code/bash && \
    /bash-for-claude-code/bash -c true

FROM scratch AS claude-code-folder
ARG CLAUDE_CODE_FOLDER
COPY --from=claude-code-install ${CLAUDE_CODE_FOLDER} /
COPY --from=bash-install /bash-for-claude-code/bash /shell/bash

FROM ${IMAGE}
ARG CLAUDE_CODE_FOLDER
COPY --from=claude-code-folder / ${CLAUDE_CODE_FOLDER}
