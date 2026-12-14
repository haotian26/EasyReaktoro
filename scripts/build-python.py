"""Build two independently installable wheels from the same checked-in runtime sources."""
import argparse
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]
BRIDGE = ROOT / "bridge"
READER = ("__init__", "loader", "record_checks", "repository", "models", "errors", "converted", "converted_equations")


def build(out, reader):
    with TemporaryDirectory() as tmp:
        stage = Path(tmp)
        shutil.copy(ROOT / "LICENSE", stage)
        source = BRIDGE / "easyreaktoro_runtime"
        if reader:
            name = "easyreaktoro-rtdb"
            packages = ["rtdb"]
            (stage / "rtdb").mkdir()
            for module in READER:
                shutil.copy(source / (module+".py"), stage / "rtdb")
        else:
            name = "easyreaktoro"
            packages = ["easyreaktoro_runtime", "easyreaktoro"]
            for pkg in packages:
                shutil.copytree(BRIDGE / pkg, stage / pkg, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".*"))
        version = next(line.split('"')[1] for line in (source/"__init__.py").read_text().splitlines()
                       if line.startswith('__version__ ='))
        settings = f"""[build-system]
requires = ["setuptools>=68", "wheel"]
build-backend = "setuptools.build_meta"
[project]
name = "{name}"
version = "{version}"
requires-python = ">=3.10"
description = "EasyReaktoro {'RTDB data reader' if reader else 'simulation API'} for an existing Reaktoro environment"
[tool.setuptools]
packages = {packages!r}
"""
        if not reader:
            settings += """
[project.scripts]
easyreaktoro = "easyreaktoro_runtime.__main__:main"
[tool.setuptools.package-data]
easyreaktoro_runtime = ["result_explorer.html"]
"""
        (stage/"pyproject.toml").write_text(settings)
        subprocess.run([sys.executable, "-B", "-m", "pip", "wheel", "--no-index", "--no-build-isolation",
                        "--no-deps", "-w", str(out), "."], cwd=stage, check=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=ROOT / "release")
    out = parser.parse_args().out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    for reader in (True, False):
        build(out, reader)
