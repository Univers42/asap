#!/bin/sh
# Installs ASAP Local (the osionos desktop app) on macOS and Linux from this repository's
# newest asap-local release:
#
#   curl -fsSL https://raw.githubusercontent.com/Univers42/asap/main/install.sh | sh
#
# Windows has install.ps1. POSIX sh on purpose: the script arrives on a pipe and Ubuntu's sh
# is dash.
#
#   ASAP_VERSION=0.6.92          install that release instead of the newest
#   ASAP_FORMAT=appimage         Linux: one file in ~/.local/bin, no sudo (default: the .deb
#                                where apt-get exists)
#   ASAP_APP_DIR=~/Applications  macOS: the folder osionos.app goes in (default /Applications)
#
# Caveat: the SHA-256 check proves the download is the file the release lists, not who built
# it. `gh attestation verify <file> -R Univers42/asap` proves that, and this script does not
# run it.
# Caveat: "newest" comes from the repository's release feed, which holds its 10 latest
# releases. If 10 releases of other products follow the last asap-local one, no version is
# found: set ASAP_VERSION.
set -eu

REPO=Univers42/asap

die() {
	printf 'install: %s\n' "$*" >&2
	exit 1
}

fetch() {
	curl --proto '=https' --tlsv1.2 -fL --retry 3 "$@"
}

newest_version() {
	fetch -sS "https://github.com/$REPO/releases.atom" |
		sed -n 's|.*releases/tag/asap-local-v\([0-9][0-9.]*\)".*|\1|p' |
		sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1
}

sha256_of() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1"
	else
		shasum -a 256 "$1"
	fi | cut -d' ' -f1
}

# Leaves the release file $1 in $tmp, or stops before anything is installed.
download() {
	base="https://github.com/$REPO/releases/download/asap-local-v$version"
	printf 'Downloading %s\n' "$1"
	fetch --progress-bar -o "$tmp/$1" "$base/$1" || die "release $version has no $1"
	want=$(fetch -sS "$base/SHA256SUMS.txt" | awk -v name="$1" '$2 == name { print $1 }')
	[ -n "$want" ] || die "SHA256SUMS.txt of release $version does not list $1"
	[ "$(sha256_of "$tmp/$1")" = "$want" ] ||
		die "$1 does not match its SHA-256 in the release; nothing was installed"
}

as_root() {
	if [ "$(id -u)" = 0 ]; then
		"$@"
	elif command -v sudo >/dev/null 2>&1; then
		sudo "$@"
	else
		die "the .deb needs root and there is no sudo here; run again with ASAP_FORMAT=appimage"
	fi
}

install_mac() {
	[ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] ||
		die "ASAP Local has no build for Intel Macs"
	dest=${ASAP_APP_DIR:-/Applications}
	if [ ! -d "$dest" ] || [ ! -w "$dest" ]; then
		die "$dest is not a folder you can write; set ASAP_APP_DIR to one"
	fi
	if pgrep -f "^$dest/osionos.app/" >/dev/null 2>&1; then
		die "osionos is running from $dest; quit it and run this again"
	fi
	archive="osionos-$version-arm64-mac.zip"
	download "$archive"
	ditto -x -k "$tmp/$archive" "$tmp/unpacked"
	[ -d "$tmp/unpacked/osionos.app" ] || die "$archive holds no osionos.app"
	rm -rf "$dest/osionos.app"
	mv "$tmp/unpacked/osionos.app" "$dest/osionos.app"
	printf 'ASAP Local %s is installed: %s/osionos.app\n' "$version" "$dest"
}

install_deb() {
	package="osionos-desktop_${version}_amd64.deb"
	download "$package"
	# WHY: apt reads the file as its own _apt user, and mktemp made the folder owner-only.
	chmod 755 "$tmp"
	as_root apt-get install -y "$tmp/$package"
	printf 'ASAP Local %s is installed. Start it from your applications menu: osionos\n' "$version"
}

install_appimage() {
	bin=${XDG_BIN_HOME:-$HOME/.local/bin}
	image="osionos-$version.AppImage"
	download "$image"
	mkdir -p "$bin"
	chmod +x "$tmp/$image"
	mv "$tmp/$image" "$bin/osionos"
	printf 'ASAP Local %s is installed. Start it with: %s/osionos\n' "$version" "$bin"
}

install_linux() {
	[ "$(uname -m)" = x86_64 ] || die "ASAP Local for Linux is x86-64 only; this is $(uname -m)"
	format=${ASAP_FORMAT:-}
	if [ -z "$format" ]; then
		if command -v apt-get >/dev/null 2>&1; then format=deb; else format=appimage; fi
	fi
	case $format in
	deb) install_deb ;;
	appimage) install_appimage ;;
	*) die "ASAP_FORMAT is deb or appimage, not $format" ;;
	esac
}

# Everything runs from main, called on the last line, so a download cut short runs nothing.
main() {
	command -v curl >/dev/null 2>&1 || die "curl is required"
	version=${ASAP_VERSION:-$(newest_version)}
	case $version in
	[0-9]*.[0-9]*.[0-9]*) ;;
	*) die "no asap-local release found (got '$version'); set ASAP_VERSION=x.y.z" ;;
	esac
	case $version in
	*[!0-9.]*) die "ASAP_VERSION must be digits and dots, like 0.6.92" ;;
	esac
	tmp=$(mktemp -d)
	trap 'rm -rf "$tmp"' EXIT
	trap 'exit 130' INT TERM HUP
	case $(uname -s) in
	Darwin) install_mac ;;
	Linux) install_linux ;;
	*) die "no build for $(uname -s). On Windows, in PowerShell: irm https://raw.githubusercontent.com/$REPO/main/install.ps1 | iex" ;;
	esac
}

main "$@"
