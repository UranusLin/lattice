#!/usr/bin/env bash
# Re-creates the vendored third-party code under lib/ at the pinned commits.
set -euo pipefail
cd "$(dirname "$0")"
clone() { # url dir commit
  if [ -e "$2" ] && [ ! -d "$2/.git" ]; then echo "skip $2 (exists, not a git clone)"; return; fi
  [ -d "$2/.git" ] || git clone -q "$1" "$2"
  git -C "$2" fetch -q origin "$3" 2>/dev/null || git -C "$2" fetch -q origin
  git -C "$2" checkout -q "$3"
}
clone https://github.com/ZKNoxHQ/ETHDILITHIUM lib/ETHDILITHIUM d46aa70004de4ef9cd39c37a14154189d258495a
git -C lib/ETHDILITHIUM submodule update --init -q
clone https://github.com/foundry-rs/forge-std lib/forge-std f3dae6e6ee381f25eb6a246f7da9b85c91a68219 # tag v1.17.0
(cd fixtures-gen && pnpm install --frozen-lockfile)
