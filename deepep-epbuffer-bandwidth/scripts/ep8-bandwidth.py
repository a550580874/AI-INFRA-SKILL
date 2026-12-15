import csv
import json
import sys
from collections import defaultdict
from pathlib import Path
from statistics import mean

OPS = ("MoeEpDispatch", "MoeEpCombine")
PACKET_BF16 = 7168 * 2
ITERATIONS = 6

def read_case(case, ranks):
    if (case / "case.exit").read_text().strip() != "0":
        raise ValueError(f"{case}: nonzero exit")
    if list(case.glob("invalid.*")):
        raise ValueError(f"{case}: isolation check failed")
    idle = (case / "npu-before.txt").read_text().count("No running processes found in NPU")
    observation = (case / "exclusivity.log").read_text()
    if idle != 16 or len(observation.splitlines()) < 2 or "OTHER_NPU_PROCESS" in observation:
        raise ValueError(f"{case}: incomplete exclusive-device evidence")
    names = {op + tail for op in OPS for tail in ("", "Epilogue")}
    rows = defaultdict(set)
    for file in case.rglob("op_summary*.csv"):
        with file.open(encoding="utf-8-sig", newline="") as stream:
            for item in csv.DictReader(stream):
                op = item.get("OP Type")
                if op not in names:
                    op = item.get("Op Name")
                if op in names:
                    key = (int(item["Device_id"]), op)
                    rows[key].add((float(item["Task Start Time(us)"]), float(item["Task Duration(us)"])))
    actual = sorted({rank for rank, _ in rows})
    if actual != ranks:
        raise ValueError(f"{case}: expected {ranks}, saw {actual}")
    times = {}
    for key in [(rank, name) for rank in ranks for name in names]:
        samples = sorted(rows[key])[-ITERATIONS:]
        if len(samples) != ITERATIONS:
            raise ValueError(f"{case}: only {len(samples)} samples for {key}")
        times[key] = mean(duration for _, duration in samples)
    return json.loads((case / "combine_communication_volume.json").read_text()), times

def summarize(root, start):
    ranks = list(range(start, start + 8))
    tag = f"{start}-{ranks[-1]}"
    off_vol, off = read_case(root / f"devices-{tag}-async", ranks)
    on_vol, on = read_case(root / f"devices-{tag}-deferred_same", ranks)
    if off_vol != on_vol or not off_vol["allow_multiple_reduction"]:
        raise ValueError(f"{root}: defer runs did not share the deduplicated route")
    sent = off_vol["sent_bytes_per_rank"]
    received = off_vol["received_bytes_per_rank"]
    packets, size = off_vol["remote_packets"], off_vol["packet_bytes"]
    if len(sent) != 8 or len(received) != 8 or sum(sent) != sum(received) or sum(sent) != packets * size:
        raise ValueError(f"{root}: inconsistent route counters")
    if any(value % size for value in sent + received):
        raise ValueError(f"{root}: route counters do not align to payload rows")
    payload_bytes = {
        "MoeEpDispatch": ([value // size * PACKET_BF16 for value in received],
                           [value // size * PACKET_BF16 for value in sent]),
        "MoeEpCombine": (sent, received),
    }
    results = {}
    for op, (tx, rx) in payload_bytes.items():
        epilogue = op + "Epilogue"
        parts = []
        for i, rank in enumerate(ranks):
            t_off, t_on = off[rank, epilogue], on[rank, epilogue]
            delta = t_off - t_on
            if delta <= 0:
                raise ValueError(f"{root}: {epilogue} device {rank} has nonpositive delta")
            parts.append({
                "device": rank,
                "tx_bytes": tx[i],
                "rx_bytes": rx[i],
                "main_off_us": off[rank, op],
                "main_on_us": on[rank, op],
                "epilogue_off_us": t_off,
                "epilogue_on_us": t_on,
                "delta_us": delta,
                "bandwidth_gbs": max(tx[i], rx[i]) / (1000 * delta),
            })
        bw = [row["bandwidth_gbs"] for row in parts]
        results[op] = {
            **{field: mean(row[field] for row in parts)
               for field in ("main_off_us", "main_on_us", "epilogue_off_us", "epilogue_on_us", "delta_us")},
            "mean_gbs": mean(bw), "min_gbs": min(bw), "max_gbs": max(bw),
            "per_device": parts,
        }
        print(f"{tag} {op}: delta {results[op]['delta_us']:.3f} us, "
              f"{mean(bw):.4f} GB/s [{min(bw):.4f}, {max(bw):.4f}]", flush=True)
    return {"device_group": tag, "case_path": str(root), "remote_packets": packets,
            "samples_per_rank_per_mode": ITERATIONS, "operations": results}

if __name__ == "__main__":
    output = Path(sys.argv[1])
    work = summarize(Path(sys.argv[2]), int(sys.argv[3]))
    output.write_text(json.dumps(work, indent=2) + "\n")
