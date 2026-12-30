"""Export audit-friendly CSVs without image, view, request or workspace identifiers."""
import argparse
import csv
import json
from math import ceil
from pathlib import Path
from statistics import median
import sys


def values(items, key):
    return " ".join(str(item.get(key, "-")) for item in items)


def export(root, rows):
    # Keep older reports reproducible. Earlier runs recorded only decoded bytes.
    has_encoded = any("encoded" in t for row in rows for draw in [row, *row.get("steps", [])]
                      for t in draw.get("requests", []))
    with (root / "open.csv").open("w", newline="") as f, (root / "draw.csv").open("w", newline="") as g:
        opens = csv.writer(f, lineterminator="\n")
        draws = csv.writer(g, lineterminator="\n")
        opens.writerow(["run", "build", "round", "flow", "later_mbps", "click_ms", "gray", "binds", "revisions",
                        "layers", "center_hu", "pixel_bytes", "same_id_and_pixels", "window_gray", "failure"])
        draws.writerow(["run", "flow", "target", "gray", "hover_hu", "span_ms", "last_wheel_ms", "painted",
                        "requested", "outcomes", "body_bytes", "center_hu"] +
                       (["encoded_body_bytes", "content_coding"] if has_encoded else []))
        for run, row in enumerate(rows, 1):
            opened = row.get("open", {})
            ws = row["pixels"]
            opens.writerow([run, "base" if row["baseline"] else "new", row["round"], row["kind"], row["mbps"],
                            opened.get("ms"), opened.get("gray"), " ".join(row["binds"]), values(ws, "revision"),
                            values(ws, "layer"), values(ws, "hu"), values(ws, "bytes"),
                            values(ws, "repeated"), row.get("windowGray"), row.get("failure")])
            for i, draw in enumerate(row.get("steps", [row.get("burst")])):
                requests = (draw or {}).get("requests", row.get("requests", []))
                if not draw:
                    continue
                flow = "burst" if "burst" in row else "forward" if i < 24 else "back"
                draws.writerow([run, flow, draw["target"], draw["gray"], draw.get("hover"), draw["span"],
                                draw["ms"], " ".join(map(str, draw["painted"])), values(requests, "target"),
                                values(requests, "state"), values(requests, "received"), values(requests, "hu")] +
                               ([values(requests, "encoded"), values(requests, "coding")] if has_encoded else []))


def p95(times):
    return sorted(times)[ceil(len(times) * .95) - 1]


def describe(times):
    if not times:
        return "—"
    return f"{len(times)} × {median(times):.1f} / {p95(times)} / {max(times)}"


def summary(rows):
    print("n × median / P95 / max (ms)")
    for baseline in [True, False]:
        group = [r for r in rows if r["baseline"] == baseline]
        if not group:
            continue
        print("base" if baseline else "new", "sessions", len(group),
              "failures", sum(bool(r.get("failure")) for r in group))
        for mobile in [False, True]:
            opens = [r for r in group if (r["kind"] == "mobile") == mobile and "open" in r]
            if not opens:
                continue
            print("mobile" if mobile else "desktop", describe([r["open"]["ms"] for r in opens]),
                  "WS pixels", sum(len(r["pixels"]) for r in opens))
        readings = [d for r in group for d in r.get("steps", [r.get("burst")]) if d and d.get("hover") is not None]
        if readings:
            print("stationary cursor HU", len(readings), "mismatches",
                  sum(d["hover"] != (d["target"] - 33) * 24 for d in readings))
        for mbps in [0, 100, 20]:
            network = [r for r in group if r["mbps"] == mbps and r["kind"] != "mobile"]
            if not network:
                continue
            burst = [r for r in network if "burst" in r]
            transfers = [req for r in burst for req in r["requests"]]
            print(mbps or "local", "burst", describe([r["burst"]["ms"] for r in burst]),
                  "HTTP", len(transfers), "complete", sum(t["state"] == "complete" for t in transfers),
                  "canceled", sum(t["state"] == "canceled" for t in transfers),
                  "decoded", sum(t["received"] for t in transfers),
                  "including canceled", sum(t["received"] for t in transfers if t["state"] == "canceled"))
            if transfers and all("encoded" in t for t in transfers):
                print("  encoded body", sum(t["encoded"] for t in transfers),
                      "including canceled", sum(t["encoded"] for t in transfers if t["state"] == "canceled"))
            for offset in [0, 24]:
                steps = [s for r in network for s in r.get("steps", [])[offset:offset+24]]
                print("  back" if offset else "  forward", describe([s["ms"] for s in steps]))


def verify(rows, env):
    mobile_only = env.get("mobileOnly", False)
    if not env.get("paired") or env["rounds"] < 30:
        sys.exit("Thresholds require paired builds and at least 30 rounds")
    if not mobile_only and env["steps"] * 24 < 100:
        sys.exit("Thresholds require 100 steps per direction per profile")
    failures = []
    groups = {}
    for row in rows:
        key = (row["baseline"], row["kind"], row["mbps"])
        samples = groups.setdefault(key, {})
        if row["round"] in samples:
            sys.exit(f"Repeated round for {key}")
        samples[row["round"]] = row
    profiles = [("mobile", [0])]
    if not mobile_only:
        profiles.extend([("steps", [0, 100, 20]), ("burst", [0, 100, 20])])
    for base in [True, False]:
        for flow, speeds in profiles:
            count = env["steps"] if flow == "steps" else env["rounds"]
            for speed in speeds:
                key = (base, flow, speed)
                if set(groups.get(key, {})) != set(range(1, count + 1)):
                    sys.exit(f"Missing or unexpected rounds for {key}")

    for mobile in ([True] if mobile_only else [False, True]):
        old, new = (p95([r["open"]["ms"] for r in rows if r["baseline"] == base
                         and (r["kind"] == "mobile") == mobile]) for base in [True, False])
        if new > old:
            device = "mobile" if mobile else "desktop"
            failures.append(f"{device} opening P95 {new} ms > {old} ms")
    for speed in ([] if mobile_only else [0, 100, 20]):
        bursts = list(groups[False, "burst", speed].values())
        if speed == 20 and median(r["burst"]["ms"] for r in bursts) > 650:
            failures.append("20 Mbps burst median > 650 ms")
        steps = groups[False, "steps", speed].values()
        for offset, limit in [(0, {20: 550, 100: 140}.get(speed)), (24, 16)]:
            timings = [d["ms"] for r in steps for d in r["steps"][offset:offset+24]]
            if len(timings) != 24 * env["steps"]:
                sys.exit(f"Incomplete step series at {speed} Mbps")
            if limit and p95(timings) > limit:
                direction = "cached" if offset else "forward"
                failures.append(f"{speed or 'local'} {direction} P95 {p95(timings)} ms > {limit} ms")
    if failures:
        sys.exit("\n".join(failures))
    print("Mobile opening P95 passed" if mobile_only else "W1/W2 paired latency thresholds passed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--verify", action="store_true", help="Enforce sample sizes and W1/W2 latency thresholds")
    args = parser.parse_args()
    root = args.root
    env = json.loads((root / "environment.json").read_text())
    if env.get("checks"):
        if not (root / "checks.jsonl").exists():
            sys.exit("Recovery checks have not run yet")
        checks = [json.loads(s) for s in (root / "checks.jsonl").read_text().splitlines()]
        print("Checks", [(c["name"], c.get("failure", "ok")) for c in checks])
    else:
        checks = []
    rows = [json.loads(s) for s in (root / "runs.jsonl").read_text().splitlines()] if env["rounds"] or env["steps"] else []
    for row in rows:
        row.setdefault("baseline", env["baseline"])
    export(root, rows)
    summary(rows)
    per_build = env["rounds"] if env.get("mobileOnly") else 4 * env["rounds"] + 3 * env["steps"]
    expected = per_build * (2 if env.get("paired") else 1)
    if any(c.get("failure") for c in checks):
        sys.exit("Review failed recovery checks")
    if env.get("checkNames") and [c["name"] for c in checks] != env["checkNames"]:
        sys.exit("Incomplete or duplicated recovery checks")
    if len(rows) != expected or any(r.get("failure") for r in rows):
        sys.exit(f"Review failed or incomplete runs ({len(rows)} of {expected})")
    if args.verify:
        verify(rows, env)
