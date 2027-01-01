#!/bin/bash
set -eu
exec python3 -I -B - "$0" "$@" <<'PY'
import hashlib
import os
from pathlib import Path
import stat
import sys


def reject_links(path):
    for part in (*reversed(path.parents), path):
        if part.is_symlink():
            sys.exit(f"Symlink in path: {part}")


if len(sys.argv) != 3:
    sys.exit("Usage: stage-evidence.sh /absolute/private-parent/new-directory")
raw = sys.argv[2]
root = Path(raw)
if not root.is_absolute() or not root.name or {".", ".."}.intersection(raw.split("/")):
    sys.exit("Expected an absolute, non-root path without dot components")
reject_links(root)
parent = root.parent.stat()
if not stat.S_ISDIR(parent.st_mode) or parent.st_uid != os.geteuid() or parent.st_mode & 0o077:
    sys.exit("Use a private staging parent owned by the current user")

script = Path(sys.argv[1]).absolute()
reject_links(script)
lib = "usr/local/lib/omnislash-deploy"
units = "etc/systemd/system"
template = "omnislash-deploy-evidence@.service"
reader = "omnislash-deploy-reader.service"
payload = {
    f"{lib}/manager-exit.py": "evidence/manager-exit.py",
    f"{lib}/evidence/bridge.py": "evidence/bridge.py",
    f"{lib}/evidence/listener_source.py": "evidence/listener_source.py",
    f"{lib}/evidence/manager_source.py": "evidence/manager_source.py",
    f"{lib}/evidence/mediated.py": "evidence/mediated.py",
    f"{lib}/evidence/operator.py": "evidence/operator.py",
    f"{lib}/evidence/reader_input.py": "evidence/reader_input.py",
    f"{lib}/evidence/reconcile.py": "evidence/reconcile.py",
    f"{lib}/evidence/source_endpoint.py": "evidence/source_endpoint.py",
    f"{lib}/evidence/source_services.py": "evidence/source_services.py",
    f"{lib}/evidence/supervisor.py": "evidence/supervisor.py",
    f"{lib}/publisher/bridge.ts": "publisher/bridge.ts",
    f"{lib}/publisher/client.py": "publisher/client.py",
    f"{lib}/publisher/github.ts": "publisher/github.ts",
    f"{lib}/publisher/github_http.py": "publisher/github_http.py",
    f"{lib}/publisher/operator.ts": "publisher/operator.ts",
    f"{lib}/publisher/signer.ts": "publisher/signer.ts",
    f"{lib}/publisher/publisher.ts": "publisher/publisher.ts",
    f"{lib}/publisher/runner.ts": "publisher/runner.ts",
    f"{units}/{template}": f"evidence/{template}",
    f"{units}/{reader}": f"evidence/{reader}",
    f"{units}/omnislash-deploy.service.d/manager.conf": "evidence/manager.conf",
}
for name in payload.values():
    source = script.parent / name
    reject_links(source)
    if not source.is_file():
        sys.exit(f"Missing or nonregular source: {source}")

# Default ACLs can override the umask, including on intermediate directories.
root.mkdir()
root.chmod(0o755)
records = []
for relative, name in sorted(payload.items()):
    target = root / relative
    directory = root
    for component in Path(relative).parent.parts:
        directory /= component
        directory.mkdir(exist_ok=True)
        directory.chmod(0o755)
    data = (script.parent / name).read_bytes()
    with target.open("xb") as out:
        out.write(data)
    target.chmod(0o644)
    records.append(f"{hashlib.sha256(data).hexdigest()}  {relative}\n")

pending = root / ".SHA256SUMS.tmp"
with pending.open("x", encoding="ascii") as out:
    out.writelines(records)
pending.chmod(0o644)
pending.rename(root / "SHA256SUMS")
PY
