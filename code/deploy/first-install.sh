#!/usr/bin/env bash
set -euo pipefail
umask 022

cd "$(dirname "$0")/../.."
base=/opt/jimu-ink
unit=/etc/systemd/system/jimu-ink.service
for path in "$base" "$unit" /etc/jimu-ink.env /var/lib/jimu-ink; do
    if [[ -e "$path" || -L "$path" ]]; then
        echo "Existing installation at $path. Refusing to overwrite it." >&2
        exit 1
    fi
done
if id jimu-ink >/dev/null 2>&1 || getent group jimu-ink >/dev/null; then
    echo "The jimu-ink account or group already exists." >&2
    exit 1
fi
if [[ $EUID == 0 ]] || [[ ! -d /run/systemd/system ]]; then
    echo "Run as a regular user with sudo on a systemd host." >&2
    exit 1
fi
sudo -n true
listener=$(ss -H -ltn 'sport = :14178')
if [[ -n "$listener" ]]; then
    echo "Port 14178 is already in use." >&2
    exit 1
fi

case "$(uname -m)" in
    x86_64) arch=x64; sha=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
    aarch64) arch=arm64; sha=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
    *) echo "Unsupported CPU architecture." >&2; exit 1 ;;
esac

# Only the source archive and locked dependencies enter the release.
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir "$work/node" "$work/site"
file=node-v24.24.0-linux-$arch.tar.xz
if [[ -f "$file" ]]; then
    cp "$file" "$work/node.tar.xz"
else
    curl -fsSL --connect-timeout 10 --max-time 180 --retry 2 \
        "https://nodejs.org/dist/v24.24.0/$file" -o "$work/node.tar.xz"
fi
printf '%s  %s\n' "$sha" "$work/node.tar.xz" | sha256sum -c -
tar -xJf "$work/node.tar.xz" -C "$work/node" --strip-components=1
export PATH="$work/node/bin:$PATH"
"$work/node/bin/node" --version
mkdir "$work/site/code"
cp code/*.{mjs,js,css,html} code/package{,-lock}.json "$work/site/code/"
cp -R code/test code/deploy "$work/site/code/"
npm --prefix "$work/site/code" ci --ignore-scripts --no-audit --no-fund
npm --prefix "$work/site/code" test

sudo -n useradd --system --user-group --home-dir /var/lib/jimu-ink --shell /usr/sbin/nologin jimu-ink
sudo -n install -d -m 0755 "$base"
sudo -n cp -R "$work/node" "$base/node"
sudo -n cp -R "$work/site" "$base/current"
sudo -n chmod -R u=rwX,go=rX "$base/node" "$base/current"
sudo -n install -d -m 0700 -o jimu-ink -g jimu-ink /var/lib/jimu-ink{,/data,/apps}
sudo -n install -m 0644 "$base/current/code/deploy/jimu-ink.service" "$unit"
printf 'PORT=14178\n' | sudo -n tee /etc/jimu-ink.env >/dev/null
sudo -n systemd-analyze verify "$unit"
sudo -n systemctl daemon-reload
sudo -n systemctl enable --now jimu-ink.service
curl --retry 6 --retry-connrefused --retry-delay 1 -fsS -o /dev/null http://127.0.0.1:14178/
echo "Jimu is listening on loopback. Set the site password before signing in."
