"""A stand-in for an Ollama of the user's own, for tests/e2e/run.sh (standard library only, JON-859).

It answers on 127.0.0.1, on a port the kernel picks, as Ollama does: GET /api/version, /api/ps (one model loaded) and
/api/tags. Anything else is refused (404 for another GET, 405 for any other method, HEAD and OPTIONS too). Every
request it gets is logged as "METHOD PATH", one per line, so the check can tell that DevOS ADE only read those three.

Usage: python3 -I fake-ollama.py PORT_FILE LOG_FILE
The port is written to PORT_FILE once the server listens (written to a temporary name, then renamed)."""
import json
import os
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

VERSION = "0.0.0-e2e"
MODEL = "e2e-standin:latest"
ANSWERS = {
    "/api/version": {"version": VERSION},
    "/api/ps": {"models": [{"name": MODEL, "model": MODEL, "size": 1048576, "size_vram": 0}]},
    "/api/tags": {"models": [{"name": MODEL, "model": MODEL, "size": 1048576}]},
}
PORT_FILE, LOG_FILE = sys.argv[1], sys.argv[2]


class H(BaseHTTPRequestHandler):
    def _log(self):
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(f"{self.command} {self.path[:200]}\n")

    def _send(self, code, body):
        raw = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(raw)

    def do_GET(self):
        self._log()
        body = ANSWERS.get(self.path.split("?", 1)[0])
        self._send(200, body) if body is not None else self._send(404, {"error": "not found"})

    def _refuse(self):
        self._log()
        self._send(405, {"error": "the stand-in changes nothing"})

    do_POST = do_PUT = do_DELETE = do_PATCH = do_HEAD = do_OPTIONS = _refuse

    def log_message(self, *args):
        pass


def main():
    server = ThreadingHTTPServer(("127.0.0.1", 0), H)
    tmp = PORT_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(str(server.server_address[1]))
    os.replace(tmp, PORT_FILE)
    server.serve_forever()


if __name__ == "__main__":
    main()
