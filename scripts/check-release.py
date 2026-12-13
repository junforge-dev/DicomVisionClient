"""Fail before building when the checked out desktop pair and channel disagree."""
import json
import os
from pathlib import Path
import sys
import tomllib


def check_release(tag, client, server):
    package = json.loads((client / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((client / "package-lock.json").read_text(encoding="utf-8"))
    backend = tomllib.loads((server / "pyproject.toml").read_text(encoding="utf-8"))
    versions = {package["version"], lock["version"], lock["packages"][""]["version"], backend["project"]["version"]}
    if versions != {tag.removeprefix("v")} or not tag.startswith("v"):
        raise ValueError("Client, lock file, Server and tag must have matching versions")
    prerelease = package["release"]["prerelease"]
    if type(prerelease) is not bool:
        raise ValueError("Set release.prerelease explicitly to true or false")
    if not (client / "release-notes" / f"{tag}.md").is_file():
        raise ValueError("Missing release notes for the requested tag")
    return f"prerelease={str(prerelease).lower()}\nlatest={str(not prerelease).lower()}\n"


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[1]
    output = check_release(sys.argv[1], root, root.parent / "DicomVisionServer")
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as stream:
            stream.write(output)
    print(output, end="")
