#!/bin/sh
set -eu

# The only real process inside the fixture worker is our assertion script.
# Use the same local daemon as the isolated bridge, without user credentials.
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
DOCKER_CONFIG=$(mktemp -d)
export DOCKER_CONFIG
export FIXTURE_IMAGE="randbemerkung-worker-fixture:smoke-$$"
cleanup() {
  docker image rm "$FIXTURE_IMAGE" >/dev/null 2>&1 || true
  rm -rf "$DOCKER_CONFIG"
}
trap cleanup EXIT
docker build --network=none --tag "$FIXTURE_IMAGE" test/worker
GH_TOKEN=ghp_fake_personal node --import tsx --test test/compose.test.ts test/container.test.ts
