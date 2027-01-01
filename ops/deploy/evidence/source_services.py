"""Single-use guarded sockets for the offline evidence sources."""

from . import listener_source, manager_source, source_endpoint


def serve_listener(path, *, owner, reader, group, deadline, ready):
    def handle(conn, bound):
        listener_source.serve(conn, owner=owner, reader=reader, deadline=bound)

    source_endpoint.serve_once(path, local=owner, reader=reader, group=group,
                               deadline=deadline, ready=ready, handle=handle)


def serve_manager(path, *, recorder, reader, group, deadline, ready):
    def handle(conn, bound):
        manager_source.serve(conn, recorder=recorder, reader=reader, deadline=bound)

    source_endpoint.serve_once(path, local=recorder, reader=reader, group=group,
                               deadline=deadline, ready=ready, handle=handle)
