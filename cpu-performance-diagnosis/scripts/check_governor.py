#!/usr/bin/env python3
"""Report the CPUFreq governor of every online logical CPU. Read-only, stdlib."""
import json
import re
import socket
import sys
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path


def cpu_set(text):
    ids = set()
    for item in text.strip().split(","):
        match = re.fullmatch(r"([0-9]+)(?:-([0-9]+))?", item)
        if not match:
            raise ValueError("empty or malformed online CPU list")
        first = int(match[1])
        last = int(match[2] or first)
        if first > last:
            raise ValueError("descending CPU range")
        ids.update(range(first, last + 1))
    return ids


def ranges(ids):
    result = []
    for n in sorted(ids):
        if result and result[-1][1] + 1 == n:
            result[-1][1] = n
        else:
            result.append([n, n])
    return ",".join(str(a) if a == b else "{}-{}".format(a, b) for a, b in result)


def read(path):
    return path.read_text(encoding="ascii").strip()


def check(root=Path("/sys/devices/system/cpu"), reader=read):
    info = dict(host=socket.gethostname(), utc=datetime.now(timezone.utc).isoformat(),
                status="UNKNOWN", online_count=None, valid_count=0,
                performance_count=0, by_governor={}, missing=[])
    try:
        before = cpu_set(reader(root / "online"))
    except (OSError, ValueError) as exc:
        info["error"] = "online before: " + str(exc)
        return info, 2
    info.update(online=ranges(before), online_count=len(before))
    groups = defaultdict(list)
    missing = defaultdict(list)
    for n in sorted(before):
        path = root / ("cpu%d" % n) / "cpufreq" / "scaling_governor"
        try:
            value = reader(path).strip()
            if not value or len(value.split()) != 1:
                raise ValueError("empty or malformed scaling_governor")
            groups[value].append(n)
        except (OSError, ValueError) as exc:
            reason = exc.strerror if isinstance(exc, OSError) and exc.strerror else str(exc)
            missing[reason].append(n)
    info["by_governor"] = {k: dict(count=len(v), cpus=ranges(v)) for k, v in sorted(groups.items())}
    info["missing"] = [dict(reason=k, cpus=ranges(v), count=len(v)) for k, v in sorted(missing.items())]
    info["valid_count"] = sum(map(len, groups.values()))
    info["performance_count"] = len(groups.get("performance", []))
    try:
        after = cpu_set(reader(root / "online"))
    except (OSError, ValueError) as exc:
        info["error"] = "online after: " + str(exc)
        return info, 2
    if before != after:
        info.update(online_after=ranges(after), error="online CPU set changed during collection")
        return info, 2
    if set(groups) - {"performance"}:
        info["status"] = "NOT_ALL_PERFORMANCE"
        return info, 1
    if missing or not info["valid_count"]:
        return info, 2
    info["status"] = "ALL_PERFORMANCE"
    return info, 0


if __name__ == "__main__":
    report, exit_code = check()
    print(json.dumps(report, sort_keys=True))
    sys.exit(exit_code)
