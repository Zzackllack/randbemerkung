#!/bin/sh
set -eu

# The only real process inside the fixture worker is our assertion script.
# Use the same local daemon as the isolated bridge, without user credentials.
export DOCKER_HOST=unix:///var/run/docker.sock
unset DOCKER_CONTEXT
# Keep Docker Desktop usable with an empty credential directory. Production
# still calls the fixed Linux CLI path in the dedicated runner.
FIXTURE_DOCKER=$(command -v docker)
export FIXTURE_DOCKER
DOCKER_CONFIG=$(mktemp -d)
export DOCKER_CONFIG
export FIXTURE_IMAGE="randbemerkung-worker-fixture:smoke-$$"
cleanup() {
  docker image rm "$FIXTURE_IMAGE" >/dev/null 2>&1 || true
  rm -rf "$DOCKER_CONFIG"
}
trap cleanup EXIT
if ! docker compose version >/dev/null 2>&1 && command -v docker-compose >/dev/null 2>&1; then
  mkdir -p "$DOCKER_CONFIG/cli-plugins"
  ln -s "$(command -v docker-compose)" "$DOCKER_CONFIG/cli-plugins/docker-compose"
fi
docker build --network=none --tag "$FIXTURE_IMAGE" test/worker
GH_TOKEN=ghp_fake_personal node --import tsx --test test/compose.test.ts test/container.test.ts
