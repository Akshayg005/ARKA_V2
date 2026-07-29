#!/usr/bin/env bash
#
# ARKA launcher for macOS, Linux, WSL and Git Bash.
#
#   ./start.sh              start ml-service, backend and frontend
#   ./start.sh --check      verify the environment and exit without starting
#   ./start.sh --no-ml      skip the ML service (recognition returns 503)
#   ./start.sh --install    force a dependency reinstall first
#   ./start.sh --stop       free the ports from a previous run
#
# The logic lives in scripts/start.mjs so that Windows users running PowerShell
# or cmd.exe get exactly the same behaviour via start.cmd / `npm start`.

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

if ! command -v node >/dev/null 2>&1; then
  echo ""
  echo "  Node.js was not found on your PATH."
  echo "  Install Node 18 or newer from https://nodejs.org and run this again."
  echo ""
  exit 1
fi

exec node scripts/start.mjs "$@"
