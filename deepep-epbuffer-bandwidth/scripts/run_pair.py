"""Prepare, or run, two isolated copies of the pinned EPBuffer EP8 benchmark."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
from datetime import datetime, timezone

REV = "e13baf7407c5f7f066a13559680d04ad6242156f"
ENTRY = "moe_train_test_epbuffer.py"
MODES = {"off": "async", "on": "deferred_same"}
FILES = [ENTRY, "toolss.py", "cache.py", "compare.py", "golden.py"]


def case(mode):
    return dict(dispatch_event_mode=mode, combine_event_mode=mode,
                performance_overlap_compute=True, is_performance=True,
                num_tokens=4096, num_max_tokens_per_rank=4096, hidden=7168,
                num_topk=8, num_experts=256, rank_per_dev=8, x_dtype="bfloat16",
                allow_multiple_reduction=True, combine_with_topk_weights=False,
                dispatch_with_handle=False, is_topk_balance=False,
                is_topk_idx_with_invalid=0)


def snapshot(repo):
    # Read pinned Git objects, never modify an existing checkout or reuse its profiles.
    files = {name: subprocess.check_output(
        ["git", "-C", str(repo), "show", REV + ":" + name]) for name in FILES}
    source = files[ENTRY].decode("utf-8")
    for old, new in [("loop = 105", "loop = 11"),
                     ("performance_tail_count = 50", "performance_tail_count = 6")]:
        if source.count("\n" + old + "\n") != 1:
            raise ValueError("Unexpected source assignment: " + old)
        source = source.replace("\n" + old + "\n", "\n" + new + "\n")
    # Catch different route tables even if the aggregate byte counts happen to match.
    marker = '    report_combine_communication(case_data)\n'
    if source.count(marker) != 1:
        raise ValueError("Expected one volume report")
    source = source.replace(marker, marker + (
        '    _ids = case_data["topk_idx_per_rank"]\n'
        '    _digest = hashlib.sha256()\n'
        '    for _t in _ids:\n'
        '        _digest.update(_t.contiguous().cpu().numpy().tobytes())\n'
        '    (SCRIPT_DIR / "route.sha256").write_text(_digest.hexdigest() + "\\n")\n'))
    files[ENTRY] = source.encode()
    for name, data in files.items():
        compile(data, name, "exec")
    return files


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("repo", type=Path, help="Git checkout containing pinned epbuf_reduce revision")
    ap.add_argument("output", type=Path, help="New directory, must not already exist")
    ap.add_argument("--run", action="store_true", help="Use eight previously allocated devices")
    args = ap.parse_args()
    files = snapshot(args.repo)
    devices = os.environ.get("ASCEND_RT_VISIBLE_DEVICES", "").split(",")
    if args.run and (len(devices) != 8 or not all(x.isdecimal() for x in devices)
                     or len(set(map(int, devices))) != 8):
        ap.error("Expose exactly eight assigned devices via ASCEND_RT_VISIBLE_DEVICES")
    root = args.output.resolve()
    root.mkdir(parents=True, exist_ok=False)
    manifest = dict(revision=REV, devices=list(map(int, devices)) if args.run else [],
                    hashes={n: hashlib.sha256(data).hexdigest() for n, data in files.items()},
                    env={k: os.environ.get(k) for k in ("HCCL_OP_EXPANSION_MODE",
                         "CANN_OPS_TRANSFORMER_EPBUFFER_ONLY", "ASCEND_RT_VISIBLE_DEVICES")},
                    loop=11, warmup=5, samples=6, cases={})

    def save():
        (root / "pair.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    for arm, mode in MODES.items():
        folder = root / arm
        folder.mkdir()
        for name, data in files.items():
            (folder / name).write_bytes(data)
        overrides = case(mode)
        manifest["cases"][arm] = dict(overrides=overrides, status="prepared")
        (folder / "overrides.json").write_text(json.dumps(overrides, indent=2) + "\n")
    save()
    if not args.run:
        print("Prepared only. No devices used.", root)
        return
    for arm in MODES:
        rec = manifest["cases"][arm]
        env = dict(os.environ, EP_CASE_OVERRIDES=json.dumps(rec["overrides"]),
                   EP_COMBINE_ASYNC_COMPUTE="1", EP_TEST_ORIGINAL_COMBINE="0",
                   EP_COMBINE_BITWISE="0")
        rec.update(status="running", start=datetime.now(timezone.utc).isoformat())
        save()
        print("Starting", arm, root / arm, flush=True)
        with (root / arm / "run.log").open("wb") as log:
            result = subprocess.run([sys.executable, "-u", ENTRY], cwd=root / arm,
                                    env=env, stdout=log, stderr=subprocess.STDOUT)
        rec.update(status="passed" if result.returncode == 0 else "failed",
                   exit_code=result.returncode, end=datetime.now(timezone.utc).isoformat())
        save()
        result.check_returncode()
    print("Next: python bandwidth.py", root)


if __name__ == "__main__":
    main()
