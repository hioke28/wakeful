"""Real HTTP checks for static assets and occupied-port recovery."""
import threading
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import serve


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.server = serve.create_server(0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.url = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def test_public_assets_and_cache_headers(self):
        for resource in ["/", *sorted(serve.PUBLIC_FILES)]:
            with self.subTest(resource=resource), urlopen(self.url + resource, timeout=3) as response:
                filename = "index.html" if resource == "/" else resource[1:]
                self.assertEqual(response.read(), (serve.ROOT / filename).read_bytes())
                self.assertEqual(response.headers["Cache-Control"], "no-store")

    def test_head_returns_headers_without_a_body(self):
        with urlopen(Request(self.url + "/", method="HEAD"), timeout=3) as response:
            self.assertEqual(response.read(), b"")
            self.assertEqual(int(response.headers["Content-Length"]), (serve.ROOT / "index.html").stat().st_size)

    def test_internal_files_and_traversal_are_not_served(self):
        for resource in ["/README.md", "/serve.py", "/tests/app.test.cjs", "/../serve.py", "/%2e%2e/serve.py"]:
            with self.subTest(resource=resource), self.assertRaises(HTTPError) as error:
                urlopen(self.url + resource, timeout=3)
            self.assertEqual(error.exception.code, 404)

    def test_occupied_port_falls_back_without_replacing_the_existing_server(self):
        with serve.create_server(self.server.server_port) as second:
            self.assertNotEqual(second.server_port, self.server.server_port)
        with urlopen(self.url + "/", timeout=3) as response:
            self.assertEqual(response.status, 200)


if __name__ == "__main__":
    unittest.main()
