#!/usr/bin/env bash
# Installs ffmpeg for apps/api's tests, from a cache of the .deb files when the job restored one.
#
#   bash scripts/install-ffmpeg.sh <deb-dir>
#
# Every test-api shard needs ffmpeg (motionJoin, creativeMotion, creativePictures, transcode and their
# neighbours shell out to it), and every shard used to run `apt-get update && apt-get install ffmpeg`
# against Azure's Ubuntu mirror. Measured over the 55 newest successful test-api jobs on 2026-12-08: a
# median of 19 s, but 846 s, 1,118 s and 1,348 s in the tail, the time spent silently in update and
# download (the unpack itself takes ~15 s). The run waits for its slowest shard, so one slow mirror
# fetch set a 19½-minute run on #3149, whose four test shards had finished their tests in at most 425 s.
# A retry does not help: install-chromium.sh learnt that a slow mirror is slow for every attempt.
#
# So the job caches the .deb files ci.yml's "ffmpeg's packages" step keys by runner image version, and
# this script installs them with dpkg, offline. The packages were downloaded on the same image they are
# installed on, so they agree with what is already there. When there is no cache (a new runner image,
# about weekly, and the nightly run on main is what saves it for every PR) this script fetches from the
# mirror as before and leaves the .deb files in <deb-dir> for actions/cache to save. A cache that does
# not install falls back to the mirror too, so a bad cache costs time, never a red run.
set -uo pipefail
dir="${1:?usage: install-ffmpeg.sh <deb-dir>}"

show() { ffmpeg -hide_banner -version | head -1; }

if command -v ffmpeg >/dev/null; then
  show
  exit 0
fi
if ! command -v apt-get >/dev/null; then
  echo "::error::ffmpeg is missing and this runner has no apt-get; install ffmpeg on the runner itself."
  exit 1
fi

if compgen -G "$dir/*.deb" >/dev/null; then
  echo "Installing ffmpeg from $(compgen -G "$dir/*.deb" | wc -l) cached packages"
  if sudo dpkg -i "$dir"/*.deb >/dev/null && command -v ffmpeg >/dev/null; then
    show
    exit 0
  fi
  # A failed dpkg -i leaves packages unpacked but unconfigured, and apt then refuses any install until
  # `install -f` with NO package names has repaired them (it refuses `-f ffmpeg` with "Unmet dependencies").
  # Nothing is written back to <deb-dir>: actions/cache does not save over a key it restored.
  echo "::warning::The cached ffmpeg packages did not install, so ffmpeg comes from the mirror."
  sudo apt-get update -qq &&
    sudo apt-get install -y -qq -f --no-install-recommends &&
    sudo apt-get install -y -qq --no-install-recommends ffmpeg || exit 1
  show
  exit 0
fi

sudo apt-get update -qq || exit 1
sudo apt-get install -y -qq --no-install-recommends --download-only ffmpeg || exit 1
mkdir -p "$dir"
# Copied before the install: an apt hook that cleans the archive after dpkg runs would otherwise empty it.
cp /var/cache/apt/archives/*.deb "$dir"/
sudo apt-get install -y -qq --no-install-recommends ffmpeg || exit 1
show
