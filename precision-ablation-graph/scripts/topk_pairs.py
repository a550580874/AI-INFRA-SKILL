"""Stream three sorted Top-K CSVs. See references/topk-workflow.md for the contract."""
import argparse
import csv
import gzip
from collections import Counter, defaultdict
from contextlib import ExitStack
from itertools import zip_longest
from pathlib import Path

KEY = ("step", "layer", "mb", "seq", "pos")


def read_rows(path, k):
    opener = gzip.open if path.suffix == ".gz" else open
    last = None
    with opener(path, "rt", newline="", encoding="utf-8-sig") as f:
        for i, row in enumerate(csv.DictReader(f), 2):
            key = tuple(int(row[x]) for x in KEY)
            if last is not None and key <= last:
                raise ValueError(f"{path}:{i}: duplicate or unsorted {key}")
            last = key
            valid = int(row["valid"])
            fingerprint = row["fingerprint"].strip()
            if valid not in (0, 1) or not fingerprint:
                raise ValueError(f"{path}:{i}: invalid mask or fingerprint")
            ids = tuple(map(int, row["ids"].split())) if valid else ()
            if valid and (len(ids) != k or len(set(ids)) != k or min(ids) < 0):
                raise ValueError(f"{path}:{i}: invalid expert ids")
            yield key, fingerprint, valid, frozenset(ids)


def pct(n, d):
    return round(100 * n / d, 9) if d else ""


def summarize(key, c, k):
    r = dict(zip(KEY, key))
    n = r["valid"] = c["valid"]
    for side in ("old", "new"):
        d = r[side + "_D"] = n - c[side, 0]
        r[side + "_set_pct"] = pct(n - d, n)
        missed = sum(j * c[side, j] for j in range(k + 1))
        r[side + "_missed_slots"] = missed
        r[side + "_slot_pct"] = pct(n * k - missed, n * k)
        for j in range(k + 1):
            r[f"{side}_missing_{j}"] = c[side, j]
    for name in ("recovered", "added", "both_wrong_changed"):
        r[name] = c[name]
    if r["new_D"] != r["old_D"] - r["recovered"] + r["added"]:
        raise ValueError(f"transition check failed at {key}")
    return r


def compare(a):
    if a.k <= 0:
        raise ValueError("K must be positive")
    groups = defaultdict(Counter)
    hashes = {}
    layers, batches = defaultdict(set), defaultdict(set)
    streams = [read_rows(path, a.k) for path in (a.ref, a.old, a.new)]
    a.out.mkdir(parents=True, exist_ok=False)
    with ExitStack() as stack:
        diff = csv.writer(stack.enter_context(gzip.open(
            a.out / "differences.csv.gz", "wt", newline="", encoding="utf-8")))
        diff.writerow([*KEY, "ref_set", "old_set", "new_set", "class"])
        for rows in zip_longest(*streams):
            if None in rows or not (rows[0][:3] == rows[1][:3] == rows[2][:3]):
                raise ValueError(f"missing row or different keys, fingerprint, mask: {rows}")
            key, fp, valid, ref = rows[0]
            batch = key[:3]
            if hashes.setdefault(batch, fp) != fp:
                raise ValueError(f"input fingerprint drift at {key}")
            layers[key[0]].add(key[1])
            batches[key[:2]].add(key[2])
            g = groups[batch]
            if not valid:
                continue
            old, new = rows[1][3], rows[2][3]
            g["valid"] += 1
            g["old", len(ref - old)] += 1
            g["new", len(ref - new)] += 1
            if ref == old == new:
                continue
            label = ("added" if old == ref else "recovered" if new == ref
                     else "both_wrong_changed" if old != new else "both_wrong_same")
            g[label] += 1
            diff.writerow([*key, *(" ".join(map(str, sorted(x))) for x in (ref, old, new)), label])
    if not groups or (a.layers and any(len(v) != a.layers for v in layers.values())):
        raise ValueError("empty or missing layers")
    if a.microbatches and any(len(v) != a.microbatches for v in batches.values()):
        raise ValueError("unexpected microbatch count")
    sums = defaultdict(Counter)
    for key, counts in groups.items():
        sums[key[:2]].update(counts)
        sums[()].update(counts)
    n = sums[()]["valid"]
    if not n or (a.expected_valid is not None and a.expected_valid != n):
        raise ValueError(f"unexpected valid count: {n}")
    for width, name in [(3, "per-microbatch"), (2, "per-layer"), (0, "summary")]:
        items = groups if width == 3 else sums
        result = [summarize(key, c, a.k) for key, c in sorted(items.items()) if len(key) == width]
        with (a.out / (name + ".csv")).open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, list(result[0]))
            writer.writeheader()
            writer.writerows(result)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("ref", "old", "new"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--k", type=int, required=True)
    parser.add_argument("--layers", type=int)
    parser.add_argument("--microbatches", type=int)
    parser.add_argument("--expected-valid", type=int)
    parser.add_argument("--out", type=Path, required=True)
    compare(parser.parse_args())
