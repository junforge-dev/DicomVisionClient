"""Stage the original 3.6.0 Web assets with a cache-safe worker. Never deploy."""
from argparse import ArgumentParser
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

# Only the reviewed release asset has a known entry point and worker contract.
OFFICIAL_WEB_360 = "76bb11f3004b374b62f82203a8484d68a54682c6a33ee912443e071364297562"
WORKER = Path(__file__).resolve().parents[1] / "src/renderer/public/sw.js"


def prepare(archive, target):
    payload = archive.read_bytes()
    if sha256(payload).hexdigest() != OFFICIAL_WEB_360:
        raise ValueError("Expected the original DicomVision-web-v3.6.0.zip release asset")
    worker = WORKER.read_bytes()
    with ZipFile(BytesIO(payload)) as source:
        source.getinfo("sw.js")
        source.getinfo("index.html")
        target.mkdir()
        for item in source.infolist():
            if item.filename != "sw.js":
                source.extract(item, target)
        with (target / "sw.js").open("xb") as output:
            output.write(worker)
    return sha256(worker).hexdigest()


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("target", type=Path, help="New staging directory outside the served site")
    args = parser.parse_args()
    digest = prepare(args.archive, args.target)
    print(f"Staged 3.6.0 with replacement sw.js (SHA-256 {digest}). No deployment performed.")
