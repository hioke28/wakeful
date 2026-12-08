"""Serve Wakeful on loopback; choose a nearby port if the preferred one is busy."""

import argparse
import errno
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import socket
import sys
import threading
from urllib.parse import unquote, urlsplit
import webbrowser

ROOT = Path(__file__).resolve().parent
ADDRESS = "127.0.0.1"
PORT = 8765
PUBLIC_FILES = {"/index.html", "/styles.css", "/app.js", "/favicon.svg"}


class WakefulHandler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        if sys.stderr is not None:  # The desktop shortcut uses pythonw.
            super().log_message(format, *args)

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def public_request(self):
        path = unquote(urlsplit(self.path).path)
        if path == "/":
            path = "/index.html"
        if path not in PUBLIC_FILES:
            self.send_error(404, "Not found")
            return False
        self.path = path
        return True

    def do_GET(self):
        if self.public_request():
            super().do_GET()

    def do_HEAD(self):
        if self.public_request():
            super().do_HEAD()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class WakefulServer(ThreadingHTTPServer):
    allow_reuse_address = False
    daemon_threads = True

    def server_bind(self):
        if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def create_server(preferred_port=PORT):
    candidates = [0] if preferred_port == 0 else [
        *range(preferred_port, min(preferred_port + 21, 65536)), 0
    ]
    for port in candidates:
        try:
            return WakefulServer((ADDRESS, port), WakefulHandler)
        except OSError as error:
            if error.errno != errno.EADDRINUSE and getattr(error, "winerror", None) != 10048:
                raise
    raise OSError("No local port is available")


def port_number(value):
    number = int(value)
    if not 0 <= number <= 65535:
        raise argparse.ArgumentTypeError("Port must be between 0 and 65535")
    return number


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=port_number, default=PORT, help="Preferred port (0 selects an available port)")
    parser.add_argument("--no-browser", action="store_true", help="Print the URL without opening a browser")
    args = parser.parse_args()
    with create_server(args.port) as server:
        url = f"http://{ADDRESS}:{server.server_port}"
        if args.port and server.server_port != args.port:
            print(f"Port {args.port} is occupied; using port {server.server_port}.", flush=True)
        print(f"Wakeful is running at {url}", flush=True)
        print("Press Ctrl+C to stop it.", flush=True)
        if not args.no_browser:
            opener = threading.Timer(0.5, lambda: webbrowser.open(url))
            opener.daemon = True
            opener.start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print("\nStopping Wakeful.")


if __name__ == "__main__":
    main()
