"""Offline reconciliation over two connected evidence channels."""

import os
from contextlib import ExitStack
from time import monotonic

from . import listener_source, manager_source
from .manager_source import remaining
from .reconcile import Evidence, classify, completion, require, stamp


def reconcile(sha, *, listener, manager, reader, owner, recorder, output, now, journal, deadline):
    """Consume both sockets and return a decision only after both acknowledgements."""
    entered = monotonic()
    try:
        with ExitStack() as stack:
            stack.callback(listener.close)
            stack.callback(manager.close)
            require(owner != recorder)
            # Check the original entry bound before either exchange spends time.
            manager_source.authenticate(manager, reader, recorder, deadline, entered)
            remaining(deadline)
            files = stack.enter_context(Evidence())

            def prepare(facts):
                nonlocal expected, result, publish, recorded, finish
                expected = facts
                push, receipt = facts["push"], facts["receipt"]
                invocation = receipt["invocationId"]
                remaining(deadline)
                recorded, finish = stack.enter_context(manager_source.session(
                    manager, invocation, reader=reader, recorder=recorder, deadline=deadline))
                remaining(deadline)
                # Both sources have checked their schemas and local correlations.
                code = receipt["exit"]
                require(recorded["exitStatus"] == code)
                require(recorded["serviceResult"] == ("exit-code" if code == 1 else "success"))
                start, end = stamp(receipt["startedAt"]), stamp(receipt["finishedAt"])
                require(stamp(push["time"]) <= start <= end <= now)
                require(end.replace(microsecond=0) <= stamp(recorded["recordedAt"], "seconds") <= now)
                decision = classify(receipt, sha, start, end)
                remaining(deadline)
                completion(journal, invocation, push["requestId"], code, start, end, now,
                           deadline=deadline)
                remaining(deadline)
                result = dict(sha=sha, runId=push["runId"], attempt=push["attempt"], decision=decision)
                directory = files.root(output, os.geteuid())
                remaining(deadline)
                publish = stack.enter_context(files.prepare_output(directory, result))
                remaining(deadline)
                return True

            def commit():
                remaining(deadline)
                require(publish() is True)
                remaining(deadline)
                require(finish() == recorded)
                remaining(deadline)
                return True

            expected = result = publish = recorded = finish = None
            confirmed = listener_source.read(listener, sha, prepare, commit,
                                             reader=reader, owner=owner, deadline=deadline)
            remaining(deadline)
            require(confirmed == expected)
            files.check()
            remaining(deadline)
        remaining(deadline)
        return result
    except Exception:
        return None
