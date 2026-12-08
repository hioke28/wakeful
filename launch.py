"""Desktop entry point: reuse Wakeful or start its local source server."""

import argparse
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
import msvcrt
import os
from pathlib import Path
import sys
import threading
import time

import serve

# Keep the address used by the existing Wakeful setup when it is available.
DEFAULT_PORT = 8767
DISCOVERY_PORTS = range(8765, 8786)
ASSETS = ("index.html", "app.js", "styles.css", "favicon.svg")


@contextmanager
def startup_lock(directory):
    """Serialize double clicks without holding a lock for the server's lifetime."""
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "launch.lock").open("a+b") as lock:
        lock.seek(0, 2)
        if lock.tell() == 0:
            lock.write(b"0")
            lock.flush()
        deadline = time.monotonic() + 10
        while True:
            lock.seek(0)
            try:
                msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise RuntimeError("Wakeful is still starting. Try the shortcut again.")
                time.sleep(0.1)
        try:
            yield
        finally:
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_UNLCK, 1)


def is_wakeful(port, assets):
    """Only reuse a loopback server serving this project's current public files."""
    connection = HTTPConnection(serve.ADDRESS, port, timeout=0.35)
    try:
        for filename, expected in assets.items():
            connection.request("GET", "/" + filename)
            response = connection.getresponse()
            if response.status != 200 or response.read(len(expected) + 1) != expected:
                return False
        return True
    except (OSError, HTTPException):
        return False
    finally:
        connection.close()


def run(*, state_dir=None, preferred_port=None, open_browser=True):
    from desktop_session import run_session
    directory = Path(state_dir) if state_dir is not None else Path(os.environ["LOCALAPPDATA"]) / "Wakeful"
    port_file = directory / "port.txt"
    owned = None
    serving = False

    def start(job):
        nonlocal owned, serving
        try:
            saved = int(port_file.read_text().strip())
        except (OSError, ValueError):
            saved = DEFAULT_PORT
        preferred = preferred_port if preferred_port is not None else (saved if 0 < saved <= 65535 else DEFAULT_PORT)
        assets = {name: (serve.ROOT / name).read_bytes() for name in ASSETS}
        with startup_lock(directory):
            candidates = [preferred] if preferred_port is not None else dict.fromkeys([preferred, *DISCOVERY_PORTS])
            for port in candidates:
                if port and is_wakeful(port, assets):
                    return f"http://127.0.0.1:{port}/"
            owned = serve.create_server(preferred)
            port_file.write_text(str(owned.server_port))
            if open_browser:
                threading.Thread(target=owned.serve_forever, daemon=True).start()
                serving = True
            return f"http://127.0.0.1:{owned.server_port}/"

    def stop():
        if owned:
            if serving:
                owned.shutdown()
            owned.server_close()

    try:
        if open_browser:
            return run_session("Wakeful", directory, start, stop=stop)
        url = start(None)
        print("Wakeful is running at " + url, flush=True)
        if owned:
            try:
                owned.serve_forever()
            except KeyboardInterrupt:
                pass
    finally:
        if owned and not serving:
            owned.server_close()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=serve.port_number, help="Preferred local port")
    parser.add_argument("--state-dir", type=Path, help="Use a separate launcher profile")
    parser.add_argument("--no-browser", action="store_true", help="Run the loopback server without a browser window")
    args = parser.parse_args(argv)
    try:
        run(state_dir=args.state_dir, preferred_port=args.port, open_browser=not args.no_browser)
    except (RuntimeError, OSError) as error:
        if args.no_browser:
            print(str(error), file=sys.stderr)
        else:
            import ctypes
            ctypes.windll.user32.MessageBoxW(None, str(error), "Wakeful", 0x10)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
