"""Windows desktop session owner. Keep the web UI in the user's browser profile."""
import contextlib
import ctypes as C
from ctypes import wintypes as W
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import msvcrt
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import threading
import time
from urllib.parse import urlsplit, urlunsplit


def _api(dll, name, args, result):
    fn = getattr(dll, name)
    fn.argtypes, fn.restype = args, result
    return fn


kernel = C.WinDLL("kernel32", use_last_error=True)
handle, ptr, size = W.HANDLE, C.c_void_p, C.c_size_t
create_job = _api(kernel, "CreateJobObjectW", [ptr, W.LPCWSTR], handle)
set_job = _api(kernel, "SetInformationJobObject", [handle, C.c_int, ptr, W.DWORD], W.BOOL)
close_handle = _api(kernel, "CloseHandle", [handle], W.BOOL)
init_attrs = _api(kernel, "InitializeProcThreadAttributeList", [ptr, W.DWORD, W.DWORD, C.POINTER(size)], W.BOOL)
set_attr = _api(kernel, "UpdateProcThreadAttribute", [ptr, W.DWORD, size, ptr, size, ptr, ptr], W.BOOL)
free_attrs = _api(kernel, "DeleteProcThreadAttributeList", [ptr], None)
spawn = _api(kernel, "CreateProcessW", [W.LPCWSTR, W.LPWSTR, ptr, ptr, W.BOOL, W.DWORD, ptr, W.LPCWSTR, ptr, ptr], W.BOOL)
wait_handle = _api(kernel, "WaitForSingleObject", [handle, W.DWORD], W.DWORD)
exit_code = _api(kernel, "GetExitCodeProcess", [handle, C.POINTER(W.DWORD)], W.BOOL)
kill = _api(kernel, "TerminateProcess", [handle, W.UINT], W.BOOL)


class JobLimits(C.Structure):
    _fields_ = [("process_time", C.c_int64), ("job_time", C.c_int64), ("flags", W.DWORD),
                ("min_ws", size), ("max_ws", size), ("active", W.DWORD), ("affinity", size),
                ("priority", W.DWORD), ("scheduling", W.DWORD)]


class ExtendedLimits(C.Structure):
    _fields_ = [("basic", JobLimits), ("io_counters", C.c_uint64 * 6), ("memory", size * 4)]


class Startup(C.Structure):
    _fields_ = [("cb", W.DWORD), ("reserved", ptr), ("desktop", ptr), ("title", ptr),
                ("position_and_size", W.DWORD * 7), ("flags", W.DWORD), ("show", W.WORD),
                ("reserved_size", W.WORD), ("reserved_data", ptr), ("stdin", handle),
                ("stdout", handle), ("stderr", handle), ("attrs", ptr)]


class ProcInfo(C.Structure):
    _fields_ = [("process", handle), ("thread", handle), ("pid", W.DWORD), ("tid", W.DWORD)]


def checked(result):
    if not result:
        raise C.WinError(C.get_last_error())
    return result


class Child:
    def __init__(self, info):
        self.pid, self.handle = info.pid, info.process

    def wait(self, timeout=None):
        result = wait_handle(self.handle, 0xffffffff if timeout is None else max(0, int(timeout * 1000)))
        if result == 258:
            raise subprocess.TimeoutExpired(str(self.pid), timeout)
        if result != 0:
            raise C.WinError(C.get_last_error())
        code = W.DWORD()
        checked(exit_code(self.handle, C.byref(code)))
        return code.value

    def poll(self):
        try:
            return self.wait(0)
        except subprocess.TimeoutExpired:
            return None

    @property
    def returncode(self):
        return self.poll()

    def terminate(self):
        if self.poll() is None:
            checked(kill(self.handle, 1))


class Job:
    """Atomically place new processes in a private kill-on-close Windows Job."""
    def __init__(self, origin):
        self.origin = origin
        self.children = []
        self.handle = checked(create_job(None, None))
        limits = ExtendedLimits()
        limits.basic.flags = 0x2000
        try:
            checked(set_job(self.handle, 9, C.byref(limits), C.sizeof(limits)))
        except BaseException:
            self.close()
            raise

    def popen(self, command, *, cwd=None, env=None, stdin=None, stdout=None, stderr=None, creationflags=0):
        import _winapi
        environment = dict(os.environ if env is None else env)
        environment["PROJECT_DESKTOP_ORIGIN"] = self.origin
        block = C.create_unicode_buffer("\0".join(f"{k}={v}" for k, v in sorted(environment.items(), key=lambda kv: kv[0].upper())) + "\0\0")
        command = list(map(str, command))
        exe = shutil.which(command[0], path=environment.get("PATH")) or command[0]
        args = C.create_unicode_buffer(subprocess.list2cmdline(command))
        with contextlib.ExitStack() as stack:
            null = stack.enter_context(open(os.devnull, "r+b", buffering=0))
            def duplicate(stream):
                if stream is None or stream == subprocess.DEVNULL:
                    stream = null
                src = msvcrt.get_osfhandle(stream if isinstance(stream, int) else stream.fileno())
                current = _winapi.GetCurrentProcess()
                value = _winapi.DuplicateHandle(current, src, current, 0, True, 2)
                stack.callback(close_handle, value)
                return value
            inp, out = duplicate(stdin), duplicate(stdout)
            err = out if stderr == subprocess.STDOUT else duplicate(stderr)
            handles = list(dict.fromkeys([inp, out, err]))
            inherited = (handle * len(handles))(*handles)
            length = size()
            init_attrs(None, 2, 0, C.byref(length))
            attrs = C.create_string_buffer(length.value)
            checked(init_attrs(attrs, 2, 0, C.byref(length)))
            stack.callback(free_attrs, attrs)
            jobs = (handle * 1)(self.handle)
            for key, value in ((0x2000D, jobs), (0x20002, inherited)):
                checked(set_attr(attrs, 0, key, value, C.sizeof(value), None, None))
            startup = Startup()
            startup.cb = C.sizeof(startup)
            startup.flags = 0x100
            startup.stdin, startup.stdout, startup.stderr = inp, out, err
            startup.attrs = C.addressof(attrs)
            info = ProcInfo()
            checked(spawn(exe, args, None, None, True, creationflags | 0x08080400,
                          block, str(cwd) if cwd else None, C.byref(startup), C.byref(info)))
            close_handle(info.thread)
            child = Child(info)
            self.children.append(child)
            return child

    def close(self):
        if self.handle:
            close_handle(self.handle)
            self.handle = None
        for child in self.children:
            close_handle(child.handle)
        self.children.clear()


def brave():
    rel = "BraveSoftware/Brave-Browser/Application/brave.exe"
    for key in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        if os.environ.get(key):
            candidate = Path(os.environ[key]) / rel
            if candidate.is_file():
                return str(candidate)
    return shutil.which("brave.exe")


def open_browser(url, profile=None):
    executable = brave()
    if executable:
        args = [executable, "--app=" + url, "--no-first-run", "--no-default-browser-check"]
        if profile:
            args += ["--user-data-dir=" + str(profile), "--disable-background-mode"]
        subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        os.startfile(url)


def marked_window(marker):
    user = C.windll.user32
    matches = []
    callback = C.WINFUNCTYPE(W.BOOL, W.HWND, W.LPARAM)
    @callback
    def visit(hwnd, _):
        title = C.create_unicode_buffer(512)
        user.GetWindowTextW(W.HWND(hwnd), title, len(title))
        if marker in title.value and user.IsWindowVisible(W.HWND(hwnd)):
            matches.append(hwnd)
        return True
    user.EnumWindows(visit, 0)
    return matches[0] if len(matches) == 1 else None


class Presence:
    def __init__(self):
        self.lock = threading.RLock()
        self.changed = threading.Event()
        self.token = secrets.token_urlsafe(32)
        self.activation_key = secrets.token_urlsafe(32)
        self.marker = "[desktop-" + secrets.token_hex(8) + "]"
        self.clients = self.focus = self.acknowledged = 0
        self.last_hide_ms = self.activation_ms = 0
        self.activate = self.reopen = self.closing = self.seen = False
        self.deadline = 0.
        self.app_origin = ""

    def handler(self):
        session = self
        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                # A browser close may race a second shortcut click. Compare the
                # pagehide time with the click, even when TCP teardown arrives later.
                if (self.headers.get("Origin") == session.app_origin and session.app_origin
                        and self.headers.get("Host") == self.server.authority):
                    parts = self.path.split("/")
                    if (len(parts) == 4 and parts[1] in ("hidden", "focused")
                            and secrets.compare_digest(parts[2], session.token)
                            and parts[3].isascii() and parts[3].isdigit() and len(parts[3]) <= 15):
                        with session.lock:
                            value = int(parts[3])
                            if parts[1] == "hidden":
                                session.last_hide_ms = max(session.last_hide_ms, min(value, time.time_ns() // 1_000_000))
                            elif value == session.focus:
                                session.acknowledged = value
                            session.changed.set()
                        self.send_response(204)
                        self.send_header("Access-Control-Allow-Origin", session.app_origin)
                        self.end_headers()
                        return
                if (self.path != "/activate/" + session.activation_key or self.headers.get("Origin")
                        or self.headers.get("Host") != self.server.authority):
                    self.send_error(403)
                    return
                with session.lock:
                    if session.closing:
                        self.send_error(409)
                        return
                    generation = session.focus + 1 if session.clients else None
                    if not session.clients and session.seen:
                        session.reopen = True
                    session.activation_ms = time.time_ns() // 1_000_000
                    session.activate = True
                    session.changed.set()
                # Complete hand-off before the repeat launcher exits. Otherwise
                # a subsequent user close can be mistaken for a stale socket
                # which had already gone away before the repeat launch.
                until = time.monotonic() + 1.5
                while (generation and session.clients and session.acknowledged < generation
                       and time.monotonic() < until):
                    time.sleep(.04)
                with session.lock:
                    if (generation and not session.clients and session.acknowledged < generation
                            and session.last_hide_ms < session.activation_ms):
                        session.reopen = True
                        session.changed.set()
                self.send_response(204)
                self.send_header("X-Desktop-Owner", str(os.getpid()))
                self.end_headers()

            def do_GET(self):
                if (self.path != "/presence/" + session.token or not session.app_origin
                        or self.headers.get("Origin") != session.app_origin
                        or self.headers.get("Host") != self.server.authority):
                    self.send_error(403)
                    return
                with session.lock:
                    if session.closing:
                        self.send_error(410)
                        return
                    session.clients += 1
                    session.reopen = False
                    session.seen = True
                try:
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream")
                    self.send_header("Cache-Control", "no-store")
                    self.send_header("Access-Control-Allow-Origin", session.app_origin)
                    self.end_headers()
                    sent = -1
                    while not session.closing:
                        version = session.focus
                        payload = (f"id: {version}\ndata: {session.marker}\n\n" if sent != version else ": open\n\n")
                        self.wfile.write(payload.encode())
                        self.wfile.flush()
                        sent = version
                        time.sleep(.35)
                except (ConnectionError, OSError):
                    pass
                finally:
                    with session.lock:
                        session.clients -= 1
                        session.deadline = time.monotonic() + 4
                        session.changed.set()
        return Handler


@contextlib.contextmanager
def claim(path):
    with path.open("a+b") as file:
        file.seek(0)
        try:
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as error:
            if error.errno not in (13, 36):
                raise
            yield False
        else:
            try:
                yield True
            finally:
                file.seek(0)
                msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1)


def _activate(path):
    try:
        port, token = json.loads(path.read_text(encoding="utf-8"))
        conn = http.client.HTTPConnection("127.0.0.1", int(port), timeout=3)
        try:
            conn.request("POST", "/activate/" + token, body=b"")
            response = conn.getresponse()
            if response.status != 204:
                return False
            owner = int(response.getheader("X-Desktop-Owner", "0"))
            if owner > 0:
                C.windll.user32.AllowSetForegroundWindow(W.DWORD(owner))
            return True
        finally:
            conn.close()
    except (ValueError, OSError, http.client.HTTPException):
        return False


def run_session(name, state_dir, start, *, busy=None, stop=None, on_browser=None, profile=None, alive=None):
    directory = Path(state_dir)
    directory.mkdir(parents=True, exist_ok=True)
    receipt = directory / "browser-session.json"
    wait_until = time.monotonic() + 180
    while True:
        with claim(directory / "browser-session.lock") as owned:
            if owned:
                return _run(receipt, start, busy, stop, on_browser, profile, alive)
            if _activate(receipt):
                return
        if time.monotonic() >= wait_until:
            raise RuntimeError(f"{name} is still starting or closing.")
        time.sleep(.15)


def _run(receipt, start, busy, stop, on_browser, profile, alive):
    session = Presence()
    with ThreadingHTTPServer(("127.0.0.1", 0), session.handler()) as broker:
        broker.authority = f"127.0.0.1:{broker.server_port}"
        job = Job("http://" + broker.authority)
        started = False
        try:
            threading.Thread(target=broker.serve_forever, daemon=True).start()
            tmp = receipt.with_suffix(".tmp")
            tmp.write_text(json.dumps([broker.server_port, session.activation_key]), encoding="utf-8")
            tmp.replace(receipt)
            url = start(job)
            started = True
            parts = urlsplit(url)
            if parts.scheme != "http" or parts.hostname != "127.0.0.1":
                raise ValueError("Desktop server must use loopback HTTP.")
            session.app_origin = f"http://{parts.netloc}"
            ticket = f"{broker.server_port}.{session.token}"
            fragment = "__desktop_session=" + ticket + ("&" + parts.fragment if parts.fragment else "")
            launch_url = urlunsplit(parts._replace(fragment=fragment))
            session.activate = False
            session.deadline = time.monotonic() + 90
            open_browser(launch_url, profile)
            focus_until, branded = 0., False
            ever_connected = False
            while True:
                session.changed.wait(.2)
                session.changed.clear()
                with session.lock:
                    activate, session.activate = session.activate, False
                    now = time.monotonic()
                    ever_connected |= session.seen
                    if activate and session.seen:
                        session.focus += 1
                        focus_until = now + 8
                    expired = not session.clients and now >= session.deadline
                    if expired and session.reopen:
                        session.reopen = False
                        # A repeat click may race the last stale socket. Give a
                        # reloading page its four seconds before opening again.
                        session.seen = False
                        session.deadline = now + 90
                        focus_until = 0.
                        open_browser(launch_url, profile)
                        expired = False
                    if alive and not alive():
                        session.closing = True
                        break
                    if expired:
                        try:
                            working = busy and busy()
                        except (OSError, ValueError, RuntimeError, http.client.HTTPException):
                            working = True  # An unavailable status is not proof that work finished.
                        if not working:
                            session.closing = True
                            if not ever_connected:
                                raise RuntimeError("The browser did not connect to the desktop session. Close any older manually started server and reopen the shortcut.")
                            break
                        session.deadline = time.monotonic() + 1
                need_focus = time.monotonic() < focus_until
                if session.clients and (need_focus or (on_browser and not branded)):
                    hwnd = marked_window(session.marker)
                    if hwnd:
                        if need_focus:
                            user = C.windll.user32
                            if user.IsIconic(W.HWND(hwnd)):
                                user.ShowWindowAsync(W.HWND(hwnd), 9)
                            user.SetForegroundWindow(W.HWND(hwnd))
                            focus_until = 0.
                        if on_browser and not branded:
                            branded = True
                            try:
                                on_browser(url, hwnd)
                            except (OSError, RuntimeError):
                                pass  # Cosmetic window branding cannot invalidate a live session.
        finally:
            session.closing = True
            try:
                if started and stop:
                    stop()
            finally:
                job.close()
                broker.shutdown()
                receipt.unlink(missing_ok=True)
