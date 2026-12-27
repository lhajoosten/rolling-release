#!/bin/sh
# Print a Docker Buildx Bake definition for exactly this checkout.
set -eu
rev=$(git rev-parse --verify HEAD)
case "$rev" in ''|*[!0-9a-f]*) exit 1 ;; esac
test "${#rev}" = 40
test "$#" -eq 0
test -z "$(git status --porcelain --untracked-files=no)"
cat <<RECIPE
{
  "group": {
    "default": {
      "targets": [
        "cli"
      ]
    }
  },
  "target": {
    "cli": {
      "context": ".",
      "dockerfile": "container/Dockerfile",
      "platforms": [
        "linux/amd64"
      ],
      "tags": [
        "docker.io/lhajoosten/rolling-release:sha-$rev"
      ],
      "labels": {
        "org.opencontainers.image.title": "Rolling Release",
        "org.opencontainers.image.description": "Prepare reviewed version changes, changelogs and release notes from merged pull requests.",
        "org.opencontainers.image.source": "https://source.tanstack.com/@lhajoosten/rolling-release",
        "org.opencontainers.image.revision": "$rev",
        "org.opencontainers.image.version": "sha-$rev"
      },
      "args": {
        "TOOL_VERSION": "sha-$rev",
        "SOURCE_REVISION": "$rev",
        "SOURCE_URL": "https://source.tanstack.com/@lhajoosten/rolling-release"
      }
    }
  }
}
RECIPE
