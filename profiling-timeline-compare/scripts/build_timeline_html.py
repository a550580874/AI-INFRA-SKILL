"""Assemble one offline timeline HTML from a data JSON and the fixed template.

Usage:
  python build_timeline_html.py DATA.json [-o OUT.html] [--title T] [--subtitle S]
                                        [--h1 H] [--report REPORT.html]

The template under ../template is fixed. Only the JSON data, the title texts and
the optional report fragment vary between runs. Output is deterministic: the
same inputs always produce byte-identical HTML.
"""
import argparse
import json
import sys
from html import escape
from pathlib import Path

TRACK_COUNT = 4
HERE = Path(__file__).resolve().parent
TEMPLATE = HERE.parent / "template"


def fail(message):
    sys.exit("data error: " + message)


def check_data(data):
    required = ["traceRanges", "devices", "phases", "pairs"]
    for key in required:
        if key not in data:
            fail("missing top-level key " + key)
    devices = data["devices"]
    if not isinstance(devices, list) or len(devices) != 2:
        fail("devices must contain exactly two sides: side 0 is the GPU trace, side 1 is the NPU trace")
    ranges = data["traceRanges"]
    if not isinstance(ranges, list) or len(ranges) != 2:
        fail("traceRanges must contain one [start, end] pair per side, in integer nanoseconds")
    for side, (device, span) in enumerate(zip(devices, ranges)):
        for key in ["name", "names", "events"]:
            if key not in device:
                fail(f"devices[{side}] missing {key}")
        names = device["names"]
        events = device["events"]
        # Optional lookups default to "no record" so the page never reads undefined.
        device.setdefault("collectives", {})
        device.setdefault("labels", {})
        device.setdefault("shapeDefs", [])
        device.setdefault("shapeIds", [-1] * len(events))
        if len(device["shapeIds"]) != len(events):
            fail(f"devices[{side}].shapeIds must have one entry per event; use -1 when no Shape is known")
        if not isinstance(span, list) or len(span) != 2 or not all(isinstance(v, int) for v in span):
            fail(f"traceRanges[{side}] must be two integers")
        previous_start = span[0]
        for index, event in enumerate(events):
            if not isinstance(event, list) or len(event) < 6:
                fail(f"devices[{side}].events[{index}] needs [start, end, name, track, stream, runtime id]")
            start, end, name, track = event[:4]
            if not all(isinstance(v, int) for v in (start, end, name, track)):
                fail(f"devices[{side}].events[{index}] start, end, name and track must be integers")
            if start >= end:
                fail(f"devices[{side}].events[{index}] needs start < end")
            if not isinstance(event[4], str) or not isinstance(event[5], str):
                fail(f"devices[{side}].events[{index}] stream and runtime id must be strings")
            if not 0 <= name < len(names):
                fail(f"devices[{side}].events[{index}] name index is out of range")
            if not 0 <= track < TRACK_COUNT:
                fail(f"devices[{side}].events[{index}] track must be 0..{TRACK_COUNT - 1}")
            if start < previous_start:
                fail(f"devices[{side}].events must be sorted by start; event {index} starts before event {index - 1}")
            previous_start = start
            # An event may start inside the step and end after the step boundary.
            if not span[0] <= start < span[1]:
                fail(f"devices[{side}].events[{index}] starts outside traceRanges[{side}]")
    phases = data["phases"]
    if not isinstance(phases, list) or not phases:
        fail("phases must be a non-empty list")
    ids = set()
    for phase in phases:
        for key in ["id", "title", "ranges"]:
            if key not in phase:
                fail(f"phase missing {key}: {phase}")
        if phase["id"] in ids:
            fail("duplicate phase id " + str(phase["id"]))
        ids.add(phase["id"])
        if len(phase["ranges"]) != 2 or not all(len(r) == 2 and r[0] < r[1] for r in phase["ranges"]):
            fail("phase " + str(phase["id"]) + " needs two [start, end] ranges with start < end")
    roots = [p for p in phases if p.get("parent") is None]
    if len(roots) != 1:
        fail("exactly one phase must have parent null and cover the whole step")
    for side in range(2):
        if [list(roots[0]["ranges"][side])] != [list(ranges[side])]:
            fail(f"root phase range on side {side} must equal traceRanges[{side}]")
    for phase in phases:
        if phase.get("parent") is not None and phase["parent"] not in ids:
            fail("phase " + str(phase["id"]) + " has an unknown parent")
    for index, pair in enumerate(data["pairs"]):
        if not isinstance(pair, list) or len(pair) < 3:
            fail(f"pairs[{index}] needs [gpu event or events, npu events, evidence level, label]")
        left = pair[0] if isinstance(pair[0], list) else [pair[0]]
        for event in left:
            if not 0 <= event < len(devices[0]["events"]):
                fail(f"pairs[{index}] references a missing GPU event")
        for event in pair[1]:
            if not 0 <= event < len(devices[1]["events"]):
                fail(f"pairs[{index}] references a missing NPU event")
        if pair[2] not in (0, 1, 2, 3):
            fail(f"pairs[{index}] evidence level must be 0, 1, 2 or 3")
    for rule in data.get("initialRules", []):
        if not rule.get("h") or not rule.get("n"):
            fail("each rule in initialRules needs non-empty h and n")
    for side, label in enumerate(data.get("sideLabels", [])):
        if not isinstance(label, str) or not label:
            fail(f"sideLabels[{side}] must be a non-empty string")
    scopes = data.get("eventQuery", {}).get("scopes", []) if isinstance(data.get("eventQuery", {}), dict) else None
    if scopes is None:
        fail("eventQuery must be an object with an optional scopes list")
    if not isinstance(scopes, list):
        fail("eventQuery.scopes must be a list of {label, tracks}")
    for index, scope in enumerate(scopes):
        if not isinstance(scope, dict) or not isinstance(scope.get("label"), str) or not scope["label"]:
            fail(f"eventQuery.scopes[{index}] needs a non-empty label")
        tracks = scope.get("tracks")
        if not isinstance(tracks, list) or not tracks or not all(isinstance(t, int) and 0 <= t < TRACK_COUNT for t in tracks):
            fail(f"eventQuery.scopes[{index}].tracks must be a non-empty list of lane numbers 0..{TRACK_COUNT - 1}")
        if len(set(tracks)) != len(tracks):
            fail(f"eventQuery.scopes[{index}].tracks has duplicates")
    if "sourceNote" in data and not isinstance(data["sourceNote"], str):
        fail("sourceNote must be a string")


def fill(page, values):
    for token, value in values.items():
        marker = "{{" + token + "}}"
        if page.count(marker) != 1:
            sys.exit("template error: expected exactly one " + marker)
        before, after = page.split(marker)
        page = before + value + after
    return page


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("data", help="timeline data JSON")
    parser.add_argument("-o", "--output", help="output HTML; default: DATA stem + .html")
    parser.add_argument("--title", help="browser tab title")
    parser.add_argument("--h1", help="page heading")
    parser.add_argument("--subtitle", help="one line under the heading")
    parser.add_argument("--report", help="HTML fragment with analysis tables, placed before the timeline")
    args = parser.parse_args()

    data = json.loads(Path(args.data).read_text(encoding="utf-8"))
    check_data(data)
    data.setdefault("profile", {
        "id": Path(args.data).stem,
        "label": Path(args.data).stem,
        "file": Path(args.output).name if args.output else Path(args.data).with_suffix(".html").name,
    })
    sides = data.get("sideLabels") or [device["name"] for device in data["devices"]]
    title = args.title or data.get("title") or sides[0] + " 与 " + sides[1] + " 设备时间线"
    h1 = args.h1 or sides[0] + " 与 " + sides[1] + " 设备时间线"
    subtitle = args.subtitle or data.get("subtitle") or ""
    report = ""
    if args.report:
        report_path = Path(args.report)
        if not report_path.is_file():
            sys.exit("input error: report fragment not found: " + args.report)
        report = report_path.read_text(encoding="utf-8")

    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    script = (TEMPLATE / "timeline.js").read_text(encoding="utf-8")
    if "</script" in script.lower():
        sys.exit("template error: timeline.js must not contain </script")
    page = (TEMPLATE / "timeline.html").read_text(encoding="utf-8")
    page = fill(page, {
        "TITLE": escape(title),
        "H1": escape(h1),
        "SUBTITLE": escape(subtitle),
        "CSS": (TEMPLATE / "timeline.css").read_text(encoding="utf-8").rstrip("\n"),
        "REPORT": report.rstrip("\n"),
        "DATA": payload,
        "JS": script.rstrip("\n"),
    })
    output = Path(args.output) if args.output else Path(args.data).with_suffix(".html")
    output.write_text(page, encoding="utf-8", newline="\n")
    print(f"wrote {output} ({len(page.encode('utf-8')) / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
