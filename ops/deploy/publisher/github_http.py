"""One isolated request from the trusted publisher adapter."""
import http.client
import json
import re
import ssl
import sys

HOST = "api.github.com"
LIMIT = 2 * 1024 * 1024


def require(ok):
    if not ok:
        raise ValueError()


def unique(pairs):
    obj = dict(pairs)
    require(len(obj) == len(pairs))
    return obj


def invalid(_):
    raise ValueError()


def decode(data):
    return json.loads(data.decode("utf-8"), object_pairs_hook=unique,
                      parse_constant=invalid)


def encode(value):
    return json.dumps(value, allow_nan=False, ensure_ascii=False,
                      separators=(",", ":")).encode("utf-8")


def pagination(headers, path, repository_id):
    links = headers.get_all("Link", [])
    if not links:
        return False
    require(len(links) == 1)
    resource, query = path.split("?")
    require(resource == "/installation/repositories" or resource.endswith("/statuses"))
    numeric = resource.replace("/repos/slashsuite/omnislash", f"/repositories/{repository_id}")
    page = int(query.split("page=")[-1]) if "&page=" in query else 1
    pages = {}
    for part in links[0].split(","):
        match = re.fullmatch(
            r' *<https://api\.github\.com(/[^?<> ]+)\?(?:per_page=100&page=([1-9][0-9]*)'
            r'|page=([1-9][0-9]*)&per_page=100)>; *rel="(next|prev|first|last)" *', part)
        require(match and match[1] in (resource, numeric))
        rel = match[4]
        require(rel not in pages)
        pages[rel] = int(match[2] or match[3])
    require(pages.get("next", page + 1) == page + 1)
    require(pages.get("prev", page - 1) == page - 1)
    require("first" not in pages or pages["first"] == 1 < page)
    require("last" not in pages or ("next" in pages and pages["last"] > page))
    return "next" in pages


def read_chunks(stream):
    # HTTPResponse.read tolerates EOF before the trailer terminator. Accept
    # only simple chunks with exact delimiters and an empty trailer section.
    data = bytearray()
    while True:
        line = stream.readline(32)
        require(re.fullmatch(rb"[0-9a-fA-F]+\r\n", line))
        size = int(line, 16)
        require(size <= LIMIT - len(data))
        chunk = stream.read(size)
        require(len(chunk) == size and stream.read(2) == b"\r\n")
        if not size:
            return data
        data.extend(chunk)


def fetch(request):
    path = request["path"]
    headers = {"Accept": "application/vnd.github+json",
               "User-Agent": "omnislash-deploy",
               "X-GitHub-Api-Version": "2022-11-28"}
    if "bearer" in request:
        headers["Authorization"] = "Bearer " + request["bearer"]
    data = None
    if "body" in request:
        data = encode(request["body"])
        headers["Content-Type"] = "application/json"
    connection = http.client.HTTPSConnection(HOST, timeout=10, context=ssl.create_default_context())
    try:
        connection.request("POST" if data else "GET", path, data, headers)
        with connection.getresponse() as response:
            require(response.status == (201 if data else 200))
            h = response.headers
            require(not h.defects and not h.get_all("Content-Encoding"))
            more = pagination(h, path, request["repositoryId"])
            lengths = h.get_all("Content-Length", [])
            transfers = h.get_all("Transfer-Encoding", [])
            if lengths:
                require(not transfers and len(lengths) == 1 and re.fullmatch("[0-9]+", lengths[0]))
                size = int(lengths[0])
                require(0 < size <= LIMIT)
                raw = response.read(size)
                require(len(raw) == size)
            else:
                require(transfers == ["chunked"] and response.chunked)
                raw = read_chunks(response.fp)
            return {"status": response.status, "more": more, "body": decode(raw)}
    finally:
        connection.close()


def main():
    raw = sys.stdin.buffer.read(4097)
    require(len(raw) <= 4096)
    payload = encode(fetch(decode(raw)))
    require(len(payload) + 4 <= LIMIT)
    sys.stdout.buffer.write(len(payload).to_bytes(4, "big") + payload)
    sys.stdout.buffer.flush()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
