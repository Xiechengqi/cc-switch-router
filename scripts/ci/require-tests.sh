#!/usr/bin/env bash
# Keep a renamed Rust filter from silently passing after matching zero tests.
set -euo pipefail

expected=
if [[ ${1:-} == --expect ]]; then
  if [[ ! ${2:-} =~ ^[1-9][0-9]*$ ]]; then
    echo '--expect requires a positive test count' >&2
    exit 2
  fi
  expected=$2
  shift 2
fi
if (( $# == 0 )); then
  echo 'usage: require-tests.sh [--expect COUNT] COMMAND [ARGUMENTS...]' >&2
  exit 2
fi

test_log=$(mktemp)
trap 'rm -f "$test_log"' EXIT
"$@" | tee "$test_log"
passed_count=$(awk '/^test result: ok\./ { total += $4 } END { print total + 0 }' "$test_log")
if (( passed_count == 0 )); then
  echo 'Rust filter did not execute any passing tests; refusing an empty gate.' >&2
  exit 1
fi
if [[ -n $expected && $passed_count != "$expected" ]]; then
  echo "Expected $expected passing Rust tests, observed $passed_count." >&2
  exit 1
fi
printf 'Rust filter executed %s passing tests.\n' "$passed_count"
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then
  if [[ -n $expected ]]; then
    label=${1##*/}
  else
    label=$*
  fi
  printf -- '- Rust filter (%s): %s passed\n' "$label" "$passed_count" >> "$GITHUB_STEP_SUMMARY"
fi
