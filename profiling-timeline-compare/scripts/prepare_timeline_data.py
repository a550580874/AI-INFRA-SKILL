"""Prepare two Ascend profiler captures for build_timeline_html.py (Python 3.10+)."""
import argparse
import bisect
import hashlib
import json
import os
import re
import shutil
import sqlite3
import sys
import tempfile
from collections import Counter, defaultdict
from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path

from build_timeline_html import check_data


@dataclass
class Record:
    start: int
    end: int
    name: str
    lane: int
    stream: str
    runtime: str
    shape: tuple | None = None
    payload: tuple | None = None
    types: tuple = ()
    blocks: int | None = None
    complete: bool = False


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def unique(items, label):
    require(len(items) == 1, f"{label}: expected one, found {len(items)}: {items[:5]}")
    return items[0]


def locate(path, options):
    path = path.resolve(strict=True)
    if os.name == "nt" and not str(path).startswith("\\\\"):
        path = Path("\\\\?\\" + str(path))
    if path.is_file():
        return path
    rank = options.get("rank", "*")
    pattern = options.get("dbGlob", "ascend_pytorch_profiler_{rank}.db").format(rank=rank)
    candidates = sorted(f for f in path.rglob(pattern) if f.is_file())
    if not candidates and "dbGlob" not in options and "rank" not in options:
        candidates = sorted(f for f in path.rglob("*.db") if f.name != "analysis.db")
    return unique(candidates, f"{path} (set rank/dbGlob or pass a database file)")


@contextmanager
def database(path):
    # WAL readers can write -shm. Keep auxiliary files and long paths off the source.
    wal = Path(str(path) + "-wal")
    with tempfile.TemporaryDirectory() as tmp:
        if os.name == "nt" and str(path).startswith("\\\\?\\") and len(str(path)) < 240:
            path = Path(str(path)[4:])
        if wal.is_file() or (os.name == "nt" and len(str(path)) >= 240):
            files = [path, wal] if wal.is_file() else [path]

            def stamp():
                return [(p.stat().st_size, p.stat().st_mtime_ns) for p in files]

            before = stamp()
            copy = Path(tmp) / "capture.db"
            for p in files:
                shutil.copyfile(p, copy if p == path else str(copy) + "-wal")
            require(before == stamp() and wal.exists() == (wal in files),
                    "capture changed during copy, use a completed capture")
            path = copy
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            db.execute("PRAGMA query_only=ON")
            yield db


def dimensions(value, fmt):
    if not value or value in fmt["missing"]:
        return None
    result = []
    for part in value.strip().strip('"').split(fmt["tensorSeparator"]):
        part = part.strip()
        if not part or part in fmt["missing"]:
            result.append(None)
        else:
            result.append([int(x) for x in part.split(fmt["axisSeparator"])])
    return result if any(result) else None


def shape_info(inputs, outputs, fmt, host=()):
    x, y = dimensions(inputs, fmt), dimensions(outputs, fmt)
    if x or y:
        return ("device", x, y, "")
    if len(host) == 1:
        api, text = host[0]
        x = dimensions(text, fmt)
        if x:
            return ("host", x, None, api)
    return None


def classify(kind, name, opt):
    for rule in opt["lanes"]:
        if rule["source"] == kind and re.fullmatch(rule["pattern"], name):
            return rule["track"]
    raise ValueError(f"no lane rule for {kind} {name!r}")


def identifier(value):
    return "" if value is None or value == -1 else str(value)


def task(start, end, name, stream, runtime, inputs, outputs, itype, otype, blocks, opt, host=()):
    fmt = opt["shape"]
    return Record(start, end, name, classify("task", name, opt), identifier(stream),
                  identifier(runtime), shape_info(inputs, outputs, fmt, host),
                  types=(itype, otype), blocks=blocks,
                  complete=all(x is not None and x not in fmt["missing"] for x in (inputs, outputs)))


def communication(start, end, name, runtime, group, dtype, ranks, count, opt):
    cfg = opt["communication"]
    name = re.sub(cfg["instanceSuffix"], "", name)
    op = cfg["types"].get(name, name)
    group = opt.get("groupMap", {}).get(group, group)
    require(bool(group and name and dtype) and ranks > 0 and count >= 0,
            f"incomplete communication metadata for {runtime}")
    lane = classify("communication", name, opt)
    require(lane in (1, 2), "communication records must use track 1 or 2")
    return Record(start, end, name, lane, "", str(runtime),
                  payload=(group, op, dtype, ranks, count))


def host_shapes(db, tables):
    if not {"PYTORCH_API", "CONNECTION_IDS"} <= tables:
        return {}
    cols = {row[1] for row in db.execute("PRAGMA table_info(PYTORCH_API)")}
    if "inputShapes" not in cols:
        return {}
    sources = defaultdict(set)
    for conn, name, dims in db.execute("""
            SELECT k.connectionId, n.value, s.value FROM CONNECTION_IDS k
            JOIN PYTORCH_API p ON p.connectionId=k.id
            JOIN STRING_IDS n ON p.name=n.id JOIN STRING_IDS s ON p.inputShapes=s.id
            WHERE p.inputShapes IS NOT NULL"""):
        if conn is not None and conn >= 0:
            sources[conn].add((name, dims))
    return {key: list(items) for key, items in sources.items() if len(items) == 1}


def from_database(db, opt):
    tables = {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    steps = db.execute("SELECT id,startNs,endNs FROM STEP_TIME ORDER BY startNs").fetchall()
    step, begin, finish = unique([s for s in steps if opt.get("step", s[0]) == s[0]],
                                 "STEP_TIME.id (set step explicitly for multi-step traces)")
    begin, finish = int(begin), int(finish)
    devices = [int(x[0]) for x in db.execute(
        "SELECT DISTINCT deviceId FROM TASK WHERE startNs>=? AND startNs<?", (begin, finish))]
    if "rank" in opt:
        require("RANK_DEVICE_MAP" in tables, "cannot verify rank, supply a device ID instead")
        devices = [row[0] for row in db.execute(
            "SELECT DISTINCT deviceId FROM RANK_DEVICE_MAP WHERE rankId=?", (opt["rank"],))
            if row[0] in devices]
    device = unique([v for v in devices if opt.get("device", v) == v], "device ID")
    bounds = (begin, finish, device)
    host = host_shapes(db, tables) if opt["shape"].get("hostFallback") else {}
    copy_types = set(opt["copyTypes"])
    records = []
    for row in db.execute("""
            SELECT t.startNs,t.endNs,t.streamId,t.globalTaskId,t.connectionId,
                   tt.value,n.value,i.value,o.value,ti.value,oo.value,c.blockNum,c.globalTaskId
            FROM TASK t LEFT JOIN COMPUTE_TASK_INFO c ON c.globalTaskId=t.globalTaskId
            LEFT JOIN STRING_IDS tt ON tt.id=t.taskType
            LEFT JOIN STRING_IDS n ON n.id=c.name
            LEFT JOIN STRING_IDS i ON i.id=c.inputShapes LEFT JOIN STRING_IDS o ON o.id=c.outputShapes
            LEFT JOIN STRING_IDS ti ON ti.id=c.inputDataTypes LEFT JOIN STRING_IDS oo ON oo.id=c.outputDataTypes
            WHERE t.startNs>=? AND t.startNs<? AND t.deviceId=?""", bounds):
        a, b, stream, tid, conn, kind, name, x, y, tx, ty, blocks, compute = row
        if compute is None and kind not in copy_types:
            continue
        name = name if compute is not None else kind
        require(name, f"unresolved compute name for globalTaskId {tid}")
        records.append(task(int(a)-begin, int(b)-begin, name, stream, tid, x, y,
                            tx, ty, blocks, opt, host.get(conn, ())))
    if "COMMUNICATION_OP" in tables:
        for row in db.execute("""
                SELECT c.startNs,c.endNs,n.value,c.opId,g.value,d.name,c.rankSize,c.count
                FROM COMMUNICATION_OP c LEFT JOIN STRING_IDS n ON c.opName=n.id
                LEFT JOIN STRING_IDS g ON c.groupName=g.id
                LEFT JOIN ENUM_HCCL_DATA_TYPE d ON c.dataType=d.id
                WHERE c.startNs>=? AND c.startNs<? AND c.deviceId=?""", bounds):
            a, b, name, oid, group, dtype, ranks, count = row
            records.append(communication(int(a)-begin, int(b)-begin, name, oid,
                                         group, dtype, ranks, count, opt))
    return begin, finish, records, f"SQLite · STEP_TIME.id={step} · device {device}"


def from_export(path, opt):
    """Raw Ascend event-table export only. Never consume saved pairs or phase results."""
    data = read(path)
    require(not {"step", "rank", "device"}.intersection(opt),
            "use exportSide and expectedBounds for an export, not database selectors")
    index = opt["exportSide"]
    require(0 <= index < len(data["sides"]), "exportSide out of range")
    side = data["sides"][index]
    begin, finish = int(side["origin"]), int(side["end"])
    require(finish - begin == side["duration"], "mismatched capture bounds")
    lanes = opt["exportLanes"]
    records = []
    counts = Counter()
    for event in side["events"]:
        a, b, _, lane, stream, runtime, _, meta_id, raw_name = event[:9]
        counts[str(lane)] += 1
        kind = lanes[str(lane)]
        if kind == "skip":
            continue
        require(meta_id >= 0 and raw_name >= 0, "missing event metadata or raw name")
        m = data["meta"][meta_id]
        name = data["names"][raw_name]
        if kind == "mixed":
            kind = "communication" if len(m) == 11 else "task"
        if kind == "communication":
            require(len(m) == 11, "invalid communication record")
            value = re.fullmatch(opt["communication"]["exportCount"], m[3])
            require(value, f"unknown count encoding: {m[3]}")
            records.append(communication(a, b, name, runtime, m[4], m[2], int(m[6]),
                                         int(value.group(1)), opt))
        else:
            require(kind == "task" and len(m) == 15, "invalid task record")
            records.append(task(a, b, name, stream, runtime, *m[:4], m[12], opt))
    require(counts == side["counts"], "event counts do not match the source export")
    return begin, finish, records, f"Ascend 逐事件导出 · sides[{index}]"

def read_capture(path, opt):
    path = locate(path, opt)
    if path.suffix.lower() == ".json":
        start, end, records, note = from_export(path, opt)
    else:
        with database(path) as db:
            start, end, records, note = from_database(db, opt)
    require(end > start and records, f"{path}: no usable events in selected step")
    require(all(r.start >= 0 and r.end > r.start and r.start < end - start for r in records),
            f"{path}: invalid event interval")
    records.sort(key=lambda r: (r.start, r.end, r.runtime, r.name))
    keys = {(r.payload is not None, r.runtime) for r in records}
    require(len(keys) == len(records), f"{path}: duplicate task or communication IDs")
    if "expectedBounds" in opt:
        require([str(start), str(end)] == list(map(str, opt["expectedBounds"])),
                f"{path}: capture bounds differ from configuration")
    return records, [str(start), str(end)], note


def traffic(payload, cfg):
    _, op, dtype, ranks, count = payload
    size = cfg.get("bytesPerElement", {}).get(dtype)
    factor = cfg.get("byteFactors", {}).get(op)
    if not size or factor is None:
        return None
    # [multiplier, exponent of group size] times the number of other ranks.
    multiplier, exponent = factor
    return count * size * multiplier * (ranks - 1) * ranks ** exponent


def make_device(records, opt, group_labels, names):
    shapes, ids, events, collectives, labels, bandwidth = {}, [], [], {}, {}, {}
    definitions = []
    seq = Counter()
    for i, r in enumerate(records):
        events.append([r.start, r.end, names[r.name],
                       r.lane, r.stream, r.runtime])
        if r.shape:
            key = json.dumps(r.shape)
            if key not in shapes:
                shapes[key] = len(definitions)
                definitions.append(r.shape)
            ids.append(shapes[key])
        else:
            ids.append(-1)
        if r.payload:
            group, op, dtype, ranks, count = r.payload
            sequence = seq[group, op]
            seq[group, op] += 1
            collectives[str(i)] = [*r.payload, sequence]
            group_labels.setdefault(group, {"label": f"{ranks} ranks · {group}"})
            labels[str(i)] = f"{op} · {ranks} ranks · 组内第 {sequence + 1} 次"
            size = traffic(r.payload, opt["communication"])
            if size is not None:
                bandwidth[str(i)] = [size, "collective"]
    device = dict(name=opt["name"], names=list(names), events=events, collectives=collectives,
                  labels=labels, shapeDefs=definitions, shapeIds=ids)
    return device, bandwidth


def segment(records, ranges, config):
    phases = [dict(id="whole", title="整步", parent=None, ranges=ranges,
                   note="以各自采集步的原始起止为界。")]
    specs = config.get("segments", [])
    if not specs:
        return phases
    start = [0, 0]
    for pos, spec in enumerate(specs):
        stop = [span[1] for span in ranges]
        if pos == len(specs) - 1:
            require("until" not in spec, "last segment must end at the step boundary")
        else:
            rule = spec["until"]
            require(rule["field"] in ("start", "end"), "boundary must use start or end")
            for k, rows in enumerate(records):
                values = [getattr(r, rule["field"]) for r in rows
                          if re.fullmatch(rule["pattern"], r.name)]
                require(values and rule["occurrence"] in ("first", "last"),
                        f"side {k}: missing or invalid phase boundary {rule}")
                stop[k] = min(values) if rule["occurrence"] == "first" else max(values)
        require(re.fullmatch("[a-z0-9_]+", spec["id"]), "invalid phase ID")
        require(all(start[k] < stop[k] <= ranges[k][1] for k in (0, 1)),
                f"non-monotonic boundaries at {spec['id']}")
        phases.append(dict(id=spec["id"], title=spec["title"], note=spec["note"],
                           parent="whole", ranges=[[a, b] for a, b in zip(start, stop)]))
        start = stop
    return phases


def match(records, devices, phases, rules):
    require(set(rules["compareFields"]) <= {"types", "blocks"}, "unknown candidate match field")
    indices = []
    for k, rows in enumerate(records):
        groups = defaultdict(list)
        starts = [p["ranges"][k][0] for p in phases[1:]]
        ordinal = Counter()
        for i, r in enumerate(rows):
            if r.payload:
                if rules.get("communication"):
                    key = (1, *devices[k]["collectives"][str(i)])
                    groups[key].append((i, None))
                continue
            if (r.lane not in rules["candidateTracks"] or not r.stream or
                    not r.shape or r.shape[0] != "device" or
                    (rules.get("requireBothFields") and not r.complete)):
                continue
            # Reject a within-phase match when the full-trace ordinal would disagree.
            fields = tuple(getattr(r, field) for field in rules["compareFields"])
            base = (r.name, r.lane, json.dumps(r.shape), *fields)
            phase = bisect.bisect_right(starts, r.start)
            groups[2, phase, r.stream, base].append((i, ordinal[base]))
            ordinal[base] += 1
        indices.append(groups)

    pairs = []
    for key, left in indices[0].items():
        right = indices[1].get(key, [])
        if len(left) != len(right):
            continue
        for n, ((a, left_order), (b, right_order)) in enumerate(zip(left, right), 1):
            if key[0] == 1:
                _, group, op, dtype, ranks, size, seq = key
                why = f"{group} · {op} 第 {seq+1} 次 · {ranks} ranks · {dtype} · {size:,} 元素"
            else:
                if rules.get("checkGlobalOrder") and left_order != right_order:
                    continue
                why = (f"{phases[key[1]]['title']} · 同名、同流 {key[2]}、同设备 Shape"
                       f" · 同签名第 {n} 次（候选）")
            pairs.append([a, [b], key[0], why])
    pairs.sort()
    for phase in phases[1:]:
        for idx, (a, (b,), level, _) in enumerate(pairs):
            if level == 1 and all(lo <= records[k][i].start < hi
                                  for k, (i, (lo, hi)) in enumerate(zip((a, b), phase["ranges"]))):
                phase["anchor"] = idx
                break
    return pairs


def presets(records, config):
    rules, subsets, shortcuts = [], {}, []
    for preset in config.get("presets", []):
        key, name, title = preset["id"], preset["kernel"], preset["title"]
        ids = [[i for i, r in enumerate(rows) if r.name == name] for rows in records]
        require(key not in subsets and all(ids), f"duplicate preset or missing kernel: {key}")
        windows = [[[rows[i].start, rows[i].end] for i in side] for rows, side in zip(records, ids)]
        subsets[key] = dict(ids=ids, title=title, evidence=preset["evidence"])
        rules.append(dict(h=[name], n=[name], window=windows, aggregate=True, presetId=key))
        shortcuts.append(dict(label=preset.get("label", "圈选 " + title), kernel=name))
    return dict(initialRules=rules, ruleSubsets=subsets, scopeShortcuts=shortcuts)


def prepare(paths, config):
    require(len(config["sides"]) == 2, "specify exactly two sides")
    options = [{**config, **side} for side in config["sides"]]
    sides = [opt["name"] for opt in options]
    require(all(isinstance(x, str) and x.strip() for x in sides), "specify nonempty side names")
    require(len({o.get("mainStream") is None for o in options}) == 1,
            "set mainStream on both sides or neither")
    records, bounds, notes = zip(*(read_capture(p, opt) for p, opt in zip(paths, options)))
    ranges = [[0, int(b) - int(a)] for a, b in bounds]
    origins = [opt.get("origin", f"{label} · {note} · 采集步起点")
               for label, opt, note in zip(sides, options, notes)]
    group_labels = dict(config.get("collectiveLabels", {}))
    # eqCounts joins sides on (name index, lane), so indices must be shared.
    names = {name: i for i, name in enumerate(dict.fromkeys(r.name for rows in records for r in rows))}
    devices, bandwidth = zip(*(make_device(rows, opt, group_labels, names)
                               for rows, opt in zip(records, options)))
    phases = segment(records, ranges, config)
    pairs = match(records, devices, phases, config["matching"])
    default = config.get("defaultPhase", "whole")
    require(default in {p["id"] for p in phases}, "unknown defaultPhase")
    provenance = "。".join(f"{label}来自 {note}" for label, note in zip(sides, notes))
    data = dict(traceRanges=ranges, captureBounds=bounds, origins=origins, sideLabels=sides,
                devices=list(devices), phases=phases, pairs=pairs, defaultPhase=default,
                collectiveLabels=group_labels, sourceNote=provenance + "。" + config.get("sourceNote", ""),
                **presets(records, config))
    for key in ("eventQuery", "title", "subtitle", "profile"):
        if key in config:
            data[key] = config[key]
    if "profile" not in data:
        fingerprint = hashlib.sha256(json.dumps([bounds, config], sort_keys=True).encode()).hexdigest()
        data["profile"] = dict(id=fingerprint[:24], label=" / ".join(sides), file="")
    if any(bandwidth):
        data["communicationBandwidth"] = list(bandwidth)
    if all(opt.get("mainStream") is not None for opt in options):
        impact = dict(streams=[], copyHost=[{}, {}], tritonNames=[])
        for rows, device, opt in zip(records, devices, options):
            counts = Counter(r.stream for r in rows if r.lane == 0 and r.stream)
            stream = str(opt["mainStream"])
            if stream == "auto" and counts:
                stream = counts.most_common(1)[0][0]
            require(stream in counts, f"{opt['name']}: no compute tasks for stream {stream}")
            impact["streams"].append(stream)
            used = {e[2] for e in device["events"] if e[3] == 0}
            impact["tritonNames"].append([i for i in sorted(used)
                                          if any(re.fullmatch(pat, device["names"][i])
                                                 for pat in opt.get("tritonPatterns", []))])
        data["timelineImpact"] = impact
    check_data(data)
    return data


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("left", type=Path, help="left capture directory or SQLite file")
    parser.add_argument("right", type=Path, help="right capture directory or SQLite file")
    parser.add_argument("--config", type=Path, required=True, help="comparison rules and side selectors")
    parser.add_argument("-o", "--output", type=Path, required=True, help="destination JSON")
    args = parser.parse_args()
    try:
        paths = [args.left, args.right]
        require(args.output.suffix.lower() == ".json" and
                args.output.resolve() not in {p.resolve() for p in paths + [args.config]},
                "choose a separate output JSON")
        data = prepare(paths, read(args.config))
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"),
                                         allow_nan=False) + "\n", encoding="utf-8", newline="\n")
        for device in data["devices"]:
            known = sum(i >= 0 for i in device["shapeIds"])
            print(f"{device['name']}: {len(device['events'])} events, {known} shapes, "
                  f"{len(device['collectives'])} payloads")
        print(f"{len(data['phases'])} phases, {len(data['pairs'])} pairs -> {args.output}")
    except (OSError, sqlite3.Error, ValueError, KeyError, IndexError, TypeError, AttributeError, re.error) as err:
        parser.error(str(err))


if __name__ == "__main__":
    main()
