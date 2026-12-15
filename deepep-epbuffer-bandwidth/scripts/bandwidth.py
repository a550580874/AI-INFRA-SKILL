"""Estimate paired EP8 payload GB/s from per-device Epilogue durations in us."""
import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import re
from statistics import fmean

from run_pair import FILES, MODES, REV, case

OPS = ("Dispatch", "Combine")
PROFILE = "Profiling_Result_epbuffer_continue"


def check(ok, what):
    if not ok:
        raise ValueError(what)


def field(row, names):
    return next((row[n] for n in names if row.get(n)), "")


def durations(folder, devices, kind):
    # Each exported time series must belong to exactly one rank and one arm.
    found = {}
    pattern = "op_summary*.csv" if kind == "summary" else "kernel_details*.csv"
    for file in sorted((folder / PROFILE).rglob(pattern)):
        series = {}
        with file.open(encoding="utf-8-sig", newline="") as f:
            for raw in csv.DictReader(f):
                row = {k.strip(): v.strip() for k, v in raw.items() if k and v}
                names = [row.get(n, "") for n in ("OP Type", "Op Type", "Name", "Op Name")]
                ops = [op for op in OPS if any(re.search(
                    r"(?:^|_)(?:aclnn)?MoeEp" + op + r"Epilogue(?:$|[_\s.])", x) for x in names)]
                if not ops:
                    continue
                check(len(ops) == 1, f"Ambiguous Epilogue in {file}")
                dev = field(row, ("Device_id", "Device ID", "DeviceId", "Device ID/Rank ID"))
                check(dev.isdecimal(), f"Missing numeric device ID in {file}")
                us = field(row, ("Task Duration(us)", "Duration(us)", "Task Duration(μs)",
                                 "Duration(μs)", "Task Duration(µs)", "Duration(µs)"))
                check(us, f"Missing microsecond duration in {file}")
                value = float(us)
                check(math.isfinite(value) and value > 0, f"Invalid duration in {file}")
                series.setdefault((int(dev), ops[0]), []).append(value)
        for key, values in series.items():
            check(key not in found, f"Duplicate device/operator export {key}: {file}")
            check(len(values) == 6, f"{file}: {key} has {len(values)} records, expected 6")
            found[key] = (values, str(file.relative_to(folder)))
    ids = {dev for dev, op in found}
    if ids == set(devices):
        check(ids != set(range(8)) or devices == list(range(8)),
              "Ambiguous logical/physical permutation of 0..7")
        ordered = devices
    else:
        check(ids == set(range(8)), f"{folder}: unexpected or missing device IDs {ids}")
        ordered = list(range(8))
    check(len(found) == 16, f"Expected both Epilogues on eight devices in {folder}")
    return {(r, op): found[dev, op] for r, dev in enumerate(ordered) for op in OPS}


def volume(path):
    v = json.loads(path.read_text(encoding="utf-8"))
    check(v["allow_multiple_reduction"] is True and v["packet_bytes"] == 14336,
          "Requires BF16 H=7168, unweighted Combine with multiple reduction")
    sent, recv = v["sent_bytes_per_rank"], v["received_bytes_per_rank"]
    for side in (sent, recv):
        check(len(side) == 8 and all(type(b) is int and b > 0 and b % 14336 == 0 for b in side),
              "Invalid per-rank packet counts")
    check(sum(sent) == sum(recv) == v["total_remote_sent_bytes"] == v["remote_packets"] * 14336,
          "Remote volume does not balance")
    return sent, recv


def evaluate(root, kind):
    meta = json.loads((root / "pair.json").read_text(encoding="utf-8"))
    dev = meta["devices"]
    check(meta["revision"] == REV and len(dev) == len(set(dev)) == 8, "Check revision/devices")
    check((meta["loop"], meta["warmup"], meta["samples"]) == (11, 5, 6), "Check sampling")
    data, payloads, hashes = {}, {}, set()
    for arm, mode in MODES.items():
        folder = root / arm
        record = meta["cases"][arm]
        check(record["status"] == "passed" and record["exit_code"] == 0, f"{arm} incomplete")
        check(record["overrides"] == case(mode), f"Unexpected parameters in {arm}")
        for name in FILES:
            check(hashlib.sha256((folder / name).read_bytes()).hexdigest() == meta["hashes"][name],
                  f"{arm}/{name} source hash mismatch")
        route = (folder / "route.sha256").read_text().strip()
        check(re.fullmatch("[0-9a-f]{64}", route), f"{arm}: missing routing fingerprint")
        hashes.add(route)
        payloads[arm] = volume(folder / "combine_communication_volume.json")
        data[arm] = durations(folder, dev, kind)
    check(len(hashes) == 1 and payloads["off"] == payloads["on"], "Routing/volume differs")
    sent, recv = payloads["off"]  # Combine direction; Dispatch reverses it.
    rows, summary = [], []
    for op in OPS:
        group = []
        for rank in range(8):
            tx, rx = (sent[rank], recv[rank]) if op == "Combine" else (recv[rank], sent[rank])
            off, on = (data[arm][rank, op] for arm in ("off", "on"))
            t0, t1 = fmean(off[0]), fmean(on[0])
            delta = t0 - t1
            rate = max(tx, rx) / (1000 * delta) if delta > 0 else None
            group.append(dict(op=op, rank=rank, device=dev[rank], sent_B=tx, received_B=rx,
                              payload_B=max(tx, rx), off_us=t0, on_us=t1, delta_us=delta,
                              GB_per_s=rate, status="ok" if rate else "nonpositive_delta",
                              off_samples_us=json.dumps(off[0]), on_samples_us=json.dumps(on[0]),
                              off_file=off[1], on_file=on[1]))
        rows.extend(group)
        rates = [r["GB_per_s"] for r in group if r["GB_per_s"] is not None]
        valid = len(rates) == 8
        summary.append(dict(op=op, ranks_valid=len(rates), samples_per_rank_per_arm=6,
                            off_us=fmean(r["off_us"] for r in group),
                            on_us=fmean(r["on_us"] for r in group),
                            delta_us=fmean(r["delta_us"] for r in group),
                            mean_GB_per_s=fmean(rates) if valid else None,
                            min_GB_per_s=min(rates) if valid else None,
                            max_GB_per_s=max(rates) if valid else None))
    return rows, summary


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("root", type=Path, help="Completed pair from run_pair.py")
    ap.add_argument("--format", choices=["summary", "kernel"], default="summary",
                    help="Choose one export family: op_summary or kernel_details")
    args = ap.parse_args()
    ranks, summary = evaluate(args.root, args.format)
    for filename, items in (("rank-bandwidth.csv", ranks), ("summary.csv", summary)):
        with (args.root / filename).open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=items[0].keys())
            writer.writeheader()
            writer.writerows(items)
    print(json.dumps(summary, indent=2))
    if any(r["ranks_valid"] != 8 for r in summary):
        raise SystemExit("Nonpositive time difference. Check rank-bandwidth.csv. No group estimate.")


if __name__ == "__main__":
    main()
