#!/bin/bash
set -eu
unset CDPATH

die() { echo "install: $*" >&2; exit 1; }
[[ $# == 2 && -n $1 && -n $2 ]] || die "usage: $0 BIN_DIR RULES_DIR"

root=$(cd -P -- "$(dirname "$0")/../.." && pwd -P)
entry=$root/apps/cli/src/index.ts
[[ -f $entry && -r $entry && -f $root/.bun-version ]] || die "incomplete OmniSlash checkout"
rules=$(cd -P -- "$2/." && pwd -P) || die "expected an existing rules directory"
floor=$(cat "$root/.bun-version")
[[ $floor =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "invalid .bun-version"
bun -e 'if (!Bun.semver.satisfies(Bun.version, ">=" + process.argv[1])) process.exit(1)' "$floor" ||
  die "Bun $floor or newer is required on PATH"

mkdir -p -- "$1"
bin=$(cd -P -- "$1" && pwd -P)
target=$bin/ob
marker='# Managed by OmniSlash ops/client/install.sh'
if [[ -L $target || -e $target ]]; then
  [[ ! -L $target && -f $target && $(head -n 2 "$target") == "#!/bin/bash"$'\n'"$marker" ]] ||
    die "refusing to replace unmanaged $target"
fi

alias_path=$bin/jasper
if [[ -L $alias_path || -e $alias_path ]]; then
  [[ -L $alias_path ]] && bun -e 'if (require("node:fs").readlinkSync(process.argv[1]) !== "ob") process.exit(1)' "$alias_path" ||
    die "refusing to replace unmanaged $alias_path"
fi

tmp=$(mktemp "$bin/.ob.XXXXXXXX")
trap 'rm -f "$tmp"' EXIT
{
  printf '%s\n' '#!/bin/bash' "$marker"
  printf 'if [[ -z ${OB_REPOS_DIR:-} ]]; then export OB_REPOS_DIR=%q; fi\n' "$rules"
  printf 'exec bun %q "$@"\n' "$entry"
} > "$tmp"
chmod 755 "$tmp"
# A relative link follows atomic upgrades and preserves machine-specific launcher settings.
if [[ ! -L $alias_path ]]; then
  bun -e 'require("node:fs").symlinkSync("ob", process.argv[1])' "$alias_path"
fi
mv -f "$tmp" "$target"
