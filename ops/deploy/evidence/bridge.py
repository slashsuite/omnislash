"""One private reconciliation per invocation. No filesystem fallback."""

import json

from .reconcile import reconcile


def reconcile_bytes(sha, **dependencies):
    try:
        result = reconcile(sha, **dependencies)
        if type(result) is not dict or result.keys() != {"attempt", "decision", "runId", "sha"}:
            return b""
        return json.dumps(result, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii") + b"\n"
    except Exception:
        return b""
