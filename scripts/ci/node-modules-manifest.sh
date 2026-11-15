#!/bin/sh
# Print one sha256 over every file below the image's global node_modules
# (and dshmarket's tree in the market image), for build reproducibility.
#   sh scripts/ci/node-modules-manifest.sh IMAGE
set -eu
image="${1:?image}"
docker run --rm --entrypoint sh "${image}" -c '
  cd /usr/local/lib/node_modules
  find . -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
'
