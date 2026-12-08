"""Build Wakeful's self-contained Windows desktop ZIP with PyInstaller."""

import argparse
import hashlib
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[1]
PUBLIC_FILES = ("index.html", "app.js", "styles.css", "favicon.svg")


def build(destination):
    if sys.platform != "win32" or sys.maxsize <= 2**32:
        raise SystemExit("Build the Windows x64 release with 64-bit Python on Windows.")
    from PyInstaller.__main__ import run

    destination = destination.resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="wakeful-build-") as temp:
        work = Path(temp)
        assets = [f"--add-data={ROOT / name}:." for name in PUBLIC_FILES]
        run([
            str(ROOT / "launch.py"), "--name=WakefulServer", "--onefile", "--hide-console=hide-early",
            "--noconfirm", "--noupx", f"--icon={ROOT / 'wakeful.ico'}",
            f"--distpath={work}", f"--workpath={work / 'analysis'}", f"--specpath={work}", *assets,
        ])
        with TemporaryDirectory(prefix=".wakeful-release-", dir=destination.parent) as staging:
            archive = Path(staging) / destination.name
            with ZipFile(archive, "w", compression=ZIP_DEFLATED) as package:
                package.write(work / "WakefulServer.exe", "Wakeful-Windows-x64/WakefulServer.exe")
                package.write(ROOT / "README.md", "Wakeful-Windows-x64/README.md")
                package.write(ROOT / "LICENSE", "Wakeful-Windows-x64/LICENSE")
            archive.replace(destination)
    with destination.open("rb") as package:
        print(hashlib.file_digest(package, "sha256").hexdigest(), destination)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT / "dist/Wakeful-Windows-x64.zip")
    build(parser.parse_args().output)
