"""Run via stdin inside the backend image, using its dependencies and generated CT."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys

import httpx
from PIL import Image
from websockets.sync.client import connect


WORKSPACE = "X-DicomVision-Workspace-Id"
THUMBNAIL = "/api/v1/dicom/thumbnail"
STATS = "/api/v1/workspace/stats"
SOCKET = "/socket.io/?EIO=4&transport="
FOREIGN = "https://unlisted.invalid"


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def private(reply, statuses=(200,)):
    check(reply.status_code in statuses, f"{reply.request.url.path} returned {reply.status_code}")
    check(reply.headers.get_list("cache-control") == ["no-store"], "Viewer response can be cached")
    return reply


def gateway(client, origin):
    desktop = client.get("/").raise_for_status()
    mobile = client.get("/m").raise_for_status()
    check(b'id="app"' in desktop.content and desktop.content == mobile.content, "Missing desktop or mobile shell")
    entry = re.search(r'<script[^>]* src="(/assets/[-\w.]+\.js)"', desktop.text)
    check(entry, "No entry script in HTML")
    bundle = client.get(entry[1]).raise_for_status()
    check(bundle.content and "javascript" in bundle.headers["content-type"], "Missing entry bundle")
    check(client.get("/health").raise_for_status().json() == {"status": "ok"}, "Backend not healthy")
    check(client.get("/openapi.json").status_code == 404, "Public API docs enabled")
    private(client.post("/api/v1/dicom/upload", headers={"Origin": FOREIGN}), (403,))
    private(client.post("/api/v1/dicom/loadFolder", json={"folderPath": "/app/generated-demo"}), (403,))
    for protocol in ("dimse", "dicomweb"):
        private(client.post(f"/api/v1/pacs/{protocol}/test"), (403,))

    handshake = private(client.get(SOCKET + "polling")).text
    check(handshake.startswith("0") and "websocket" in json.loads(handshake[1:])["upgrades"],
          "Missing Engine.IO polling handshake")
    private(client.get(SOCKET + "polling", headers={"Origin": FOREIGN}), (400,))
    with connect(origin.replace("http://", "ws://") + SOCKET + "websocket", origin=origin,
                 proxy=None, open_timeout=10, close_timeout=3) as ws:
        check(ws.recv(timeout=10).startswith("0{"), "Missing WebSocket handshake")
        ws.send('40{"workspaceId":"dv-socket"}')
        packets = [ws.recv(timeout=10) for _ in range(2)]
        event, = (json.loads(packet[2:]) for packet in packets if packet.startswith("42"))
        check(any(packet.startswith("40") for packet in packets) and event[0] == "connected" and
              event[1]["workspaceId"] == "dv-socket", "Socket.IO workspace was not bound")
        ws.send("41")


def thumbnail(client, workspace, series, count):
    check(series["instanceCount"] == count and series["patientId"] == "SYNTHETIC" and
          series["modality"] == "CT", "Unexpected series summary")
    params = {"seriesId": series["seriesId"]}
    result = private(client.get(THUMBNAIL, params=params, headers={WORKSPACE: workspace}))
    check(result.headers["content-type"] == "image/png", "Missing PNG thumbnail")
    with Image.open(BytesIO(result.content)) as image:
        check(image.format == "PNG" and image.size == (96, 96) and image.mode == "L" and
              image.getextrema()[0] == 0 and image.getextrema()[1] > 180, "Invalid synthetic CT thumbnail")
        return sha256(image.tobytes()).hexdigest()


def probe(origin, demo, data, phase, project):
    marker = data / "verify-web.json"
    with httpx.Client(base_url=origin, headers={"Origin": origin}, trust_env=False, timeout=20) as client:
        gateway(client, origin)
        owners = ("dv-demo", "dv-upload")
        for owner in owners:
            stats = private(client.get(STATS, headers={WORKSPACE: owner})).json()
            check(stats["series"]["total"] == 0, "A fresh process reused a workspace")
        if phase == "recreated":
            previous = json.loads(marker.read_text())
            check(previous["project"] == project, "Wrong data volume")
            for owner, identifier in zip(owners, previous["ids"], strict=True):
                private(client.get(THUMBNAIL, params={"seriesId": identifier},
                                   headers={WORKSPACE: owner}), (403, 404))
        # The three files span the middle image of the 27-slice generated demo.
        # Check the actual upload on the volume before creating a second copy.
        files = []
        for index in (13, 14, 15):
            path = demo / f"phantom-{index:02}.dcm"
            payload = path.read_bytes()
            if phase == "recreated":
                saved, = (data / "uploads").glob("*/" + path.name)
                check(saved.read_bytes() == payload, "Upload changed after container recreation")
            files.append(("files", (path.name, payload, "application/dicom")))

        sample, = private(client.post("/api/v1/dicom/loadSample",
                                      headers={WORKSPACE: owners[0]})).json()["seriesList"]
        upload, = private(client.post("/api/v1/dicom/upload", files=files,
                                      headers={WORKSPACE: owners[1]})).json()["seriesList"]
        digest = thumbnail(client, owners[0], sample, 27)
        check(thumbnail(client, owners[1], upload, 3) == digest, "Middle CT thumbnails differ")
        ids = [sample["seriesId"], upload["seriesId"]]
        for owner, other_id in zip(owners, reversed(ids)):
            private(client.get(THUMBNAIL, params={"seriesId": other_id},
                               headers={WORKSPACE: owner}), (403, 404))
        if phase == "initial":
            with marker.open("x") as output:
                json.dump({"project": project, "ids": ids, "pixels": digest}, output)
        else:
            check(previous["pixels"] == digest, "Reopened thumbnail pixels changed")
        return {"demo_slices": 27, "upload_slices": 3, "thumbnail_sha256": digest,
                "isolated_workspaces": 2, "socket_io": "polling and websocket"}


if __name__ == "__main__":
    phase, project = sys.argv[1:]
    check(phase in ("initial", "recreated") and re.fullmatch(r"dv361-[0-9a-f]{32}", project),
          "Expected an isolated verification project")
    print(json.dumps(probe("http://web", Path("/app/generated-demo"), Path("/data"), phase, project)))
