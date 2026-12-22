#!/usr/bin/env bash
# Publish the tested image of each processor type, then one shared name for both.
# Usage: publish-image.sh <image> <version> <channel> <directory of image-ARCH.tar files>
set -euo pipefail
image=$1 version=$2 channel=$3 directory=$4

sources=()
for arch in amd64 arm64; do
  docker image load -i "$directory/image-$arch.tar"
  actual=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "konga-reborn:tested-$arch")
  if [[ $actual != "linux/$arch" ]]; then
    echo "image-$arch.tar holds $actual" >&2
    exit 1
  fi
  docker image tag "konga-reborn:tested-$arch" "$image:$version-$arch"
  sources+=("$image:$version-$arch")
done
for source in "${sources[@]}"; do docker push "$source"; done

# Users only see the new version once every processor type is in the registry.
docker buildx imagetools create -t "$image:$version" -t "$image:$channel" "${sources[@]}"

for tag in "$version" "$channel"; do
  platforms=$(docker buildx imagetools inspect --raw "$image:$tag" | node -e '
    const { manifests } = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    const names = manifests.map(({ platform: p }) => p.os + "/" + p.architecture)
    console.log(names.filter((name) => !name.startsWith("unknown")).sort().join(" "))')
  if [[ $platforms != 'linux/amd64 linux/arm64' ]]; then
    echo "$image:$tag has unexpected platforms: $platforms" >&2
    exit 1
  fi
  echo "Published $image:$tag for $platforms"
done
