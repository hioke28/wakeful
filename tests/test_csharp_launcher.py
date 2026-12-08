"""Exercise the compiled launcher, including assets and port fallback."""
import os
from pathlib import Path
import queue
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen

import serve


class CsharpLauncherTests(unittest.TestCase):
    def test_compiled_launcher_outside_project_with_an_occupied_port(self):
        root = Path(__file__).resolve().parent.parent
        user_host = Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft" / "dotnet" / "dotnet.exe"
        host = str(user_host) if user_host.is_file() else shutil.which("dotnet")
        builds = [root / "bin" / configuration / "net8.0" / "WakefulServer.dll" for configuration in ["Release", "Debug"]]
        binary = next((build for build in builds if build.is_file()), None)
        if not host or not binary:
            self.skipTest("Build the optional C# launcher and install .NET 8 to run this check")
        runtimes = subprocess.run([host, "--list-runtimes"], capture_output=True, text=True, timeout=10)
        if "Microsoft.AspNetCore.App 8." not in runtimes.stdout:
            self.skipTest("The selected dotnet host needs the ASP.NET Core 8 runtime")
        environment = {**os.environ, "DOTNET_CLI_TELEMETRY_OPTOUT": "1"}
        with serve.create_server(0) as occupied, tempfile.TemporaryDirectory(prefix="wakeful-launcher-test-") as outside:
            process = subprocess.Popen(
                [host, str(binary), "--no-browser", "--port", str(occupied.server_port)],
                cwd=outside, env=environment, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            )
            messages = queue.Queue()
            threading.Thread(target=lambda: [messages.put(line) for line in process.stdout], daemon=True).start()
            try:
                deadline = time.monotonic() + 15
                url = None
                while time.monotonic() < deadline:
                    line = messages.get(timeout=max(0.1, deadline - time.monotonic()))
                    if line.startswith("Wakeful is running at "):
                        url = line.strip().split(" at ", 1)[1]
                        break
                self.assertIsNotNone(url, "The compiled launcher did not become ready")
                self.assertNotEqual(urlsplit(url).port, occupied.server_port)
                self.assertEqual(occupied.socket.getsockname()[1], occupied.server_port)
                for resource in ["/", *sorted(serve.PUBLIC_FILES)]:
                    with self.subTest(resource=resource), urlopen(url + resource, timeout=5) as response:
                        filename = "index.html" if resource == "/" else resource[1:]
                        self.assertEqual(response.read(), (root / filename).read_bytes())
                        self.assertEqual(response.headers["Cache-Control"], "no-store")
                with urlopen(Request(url + "/", method="HEAD"), timeout=5) as response:
                    self.assertEqual(response.read(), b"")
                for resource in ["/README.md", "/WakefulServer.cs", "/tests/app.test.cjs", "/../serve.py"]:
                    with self.subTest(resource=resource), self.assertRaises(HTTPError) as error:
                        urlopen(url + resource, timeout=5)
                    self.assertEqual(error.exception.code, 404)
            finally:
                if process.poll() is None:
                    process.terminate()
                process.wait(timeout=10)
                process.stdout.close()


if __name__ == "__main__":
    unittest.main()
