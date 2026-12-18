#!/usr/bin/env bash
set -euo pipefail

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$repo"
set -a
source "${WORKSPACE_TEST_ENV:-apps/web/.env.example}"
set +a

logs=$(mktemp -d)
chain_pid=
web_pid=
indexer_pid=
cleanup() {
  for pid in "$indexer_pid" "$web_pid" "$chain_pid"; do
    if [[ -n $pid ]]; then kill "$pid" 2>/dev/null || true; fi
  done
  printf 'Workspace process logs: %s\n' "$logs"
}
trap cleanup EXIT

wait_for() {
  local process=$1
  shift
  for ((attempt = 0; attempt < 60; attempt++)); do
    kill -0 "$process" 2>/dev/null || return 1
    if curl -fsS "$@" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  return 1
}

node_modules/.bin/hardhat node --port "${RPC_URL##*:}" >"$logs/chain.log" 2>&1 &
chain_pid=$!
wait_for "$chain_pid" -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","method":"eth_chainId","params":[],"id":1}' "$RPC_URL"

cd apps/web
npm run services:setup
node_modules/.bin/next start --hostname 127.0.0.1 --port "${APP_ORIGIN##*:}" >"$logs/web.log" 2>&1 &
web_pid=$!
wait_for "$web_pid" "$APP_ORIGIN/api/auth/session"
npm run test:integration

if [[ ${API_ONLY:-0} != 1 ]]; then
  node --import tsx scripts/index.ts >"$logs/indexer.log" 2>&1 &
  indexer_pid=$!
  npm run test:e2e
fi
