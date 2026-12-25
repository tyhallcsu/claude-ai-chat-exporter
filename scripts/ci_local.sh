#!/usr/bin/env bash
# Local CI gate: runs the same steps as .github/workflows/test.yml.
# GitHub Actions is billing-blocked, so this script is the real gate.
# Node 22+, no install, no browser, no network. The Playwright e2e
# harness (npm run e2e) stays separate; see README "Testing".
set -euo pipefail
cd "$(dirname "$0")/.."

node --check claude-ai-chat-exporter.user.js
npm test

echo "ci_local: all checks passed"
