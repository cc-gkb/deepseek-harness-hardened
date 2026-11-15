#!/bin/sh
# Refuse the all-zero placeholder image digest that compose.yaml and the
# variant Dockerfiles use as their default, so a build or start that forgot
# to pass the real image fails here with a clear message instead of later.
# Usage: sh scripts/require-real-digest.sh IMAGE_REFERENCE...
set -eu
placeholder='@sha256:0000000000000000000000000000000000000000000000000000000000000000'
if [ "$#" -eq 0 ]; then
  echo "require-real-digest: no image reference given (failing closed)" >&2
  exit 1
fi
for reference in "$@"; do
  case "${reference}" in
    '')
      echo "require-real-digest: empty image reference" >&2
      exit 1 ;;
    *"${placeholder}")
      echo "require-real-digest: ${reference} is the placeholder digest; set the real image (see README, \"Image digest\")" >&2
      exit 1 ;;
  esac
done
echo "image references are not placeholders: $*"
