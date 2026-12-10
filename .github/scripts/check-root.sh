#!/usr/bin/env bash
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

[[ "$(head -n 1 README.md)" == '[日本語](README-ja.md)' ]] ||
  fail 'README.md must link to README-ja.md on its first line.'
[[ "$(head -n 1 README-ja.md)" == '[English](README.md)' ]] ||
  fail 'README-ja.md must link to README.md on its first line.'

ignored_tracked=$(git ls-files --cached --ignored --exclude-per-directory=.gitignore)
if [[ -n "$ignored_tracked" ]]; then
  printf 'Tracked paths matched by .gitignore:\n%s\n' "$ignored_tracked" >&2
  exit 1
fi

check_ignore() {
  local expected="$1" path="$2" status=0
  git -c core.excludesFile=/dev/null check-ignore --no-index --quiet -- "$path" ||
    status=$?
  [[ "$status" == "$expected" ]] || fail "Unexpected ignore status for $path: $status"
}

check_ignore 0 'docs/example.md'
check_ignore 0 '.local/inputs/example.txt'
check_ignore 0 'web/.env.local'
check_ignore 0 'web/.dev.vars.preview'
check_ignore 0 'target/debug/example'
check_ignore 1 'crates/engine/docs/example.md'
check_ignore 1 'web/.env.example'
check_ignore 1 'web/.dev.vars.example'
check_ignore 1 'Cargo.lock'

printf 'Root checks passed.\n'
