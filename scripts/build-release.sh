#!/usr/bin/env bash
# Builds a release tarball that is byte-identical for the same tag, plus its
# SHA-256 files. Uses only git, tar and sha256sum: no build step, no network.
#
# Usage: scripts/build-release.sh <version> <output-dir>
#   <version> must match TVWEB_VERSION in server/tvweb.js.
set -euo pipefail

version=${1:?version required}
out=${2:?output directory required}
root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root"

source_version=$(sed -n "s/^var TVWEB_VERSION = '\(.*\)';.*/\1/p" server/tvweb.js)
if [ "$source_version" != "$version" ]; then
  echo "version $version does not match server/tvweb.js ($source_version)" >&2
  exit 1
fi

release="marmota-tv-$version"
mkdir -p "$out"
archive="$out/$release.tar.gz"
# Only tracked release files are packed, in a fixed order, with a fixed
# timestamp, owner and mode. gzip then runs without the file name or the
# build time, so the same commit always yields the same bytes.
tar_file="$out/.release-$$.tar"
trap 'rm -f "$tar_file"' EXIT
git ls-files -z -- \
  LICENSE README.md CHANGELOG.md config.example.json \
  server docs examples tests scripts \
  | TZ=UTC LC_ALL=C sort -z \
  | tar --null -T - \
      --transform="s,^,$release/," \
      --mtime='@0' --owner=0 --group=0 --numeric-owner \
      --mode='go=rX,u+rw,a-X' \
      -cf "$tar_file"
gzip -9 -n -c "$tar_file" > "$archive"

( cd "$out" && sha256sum "$release.tar.gz" > "$release.tar.gz.sha256" )
echo "$archive"
