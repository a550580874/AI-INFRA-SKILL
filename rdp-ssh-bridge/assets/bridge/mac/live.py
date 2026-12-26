#!/usr/bin/env python3
"""Use consecutive worker heartbeats when RDP delay or clock skew affects timestamps."""
import json
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
import bridge as client


def observe(root, meta):
    deadline = time.monotonic() + 35
    first = None
    while time.monotonic() < deadline:
        try:
            now = client.heartbeat(root, meta)
        except FileNotFoundError:
            time.sleep(.3)
            continue
        if "instance_id" in now:
            client.check(now["state"] in ("idle", "busy") and now["file_channel"] == "ok",
                         "Worker is stopped or its file channel failed.")
            client.check(type(now["heartbeat_at"]) is int and type(now["pid"]) is int,
                         "Invalid heartbeat time or PID.")
            if first:
                client.check(all(now[k] == first[k] for k in ("instance_id", "host", "user", "pid")),
                             "Worker identity changed during observation.")
                delta = now["heartbeat_at"] - first["heartbeat_at"]
                client.check(0 <= delta <= 60, "Worker heartbeat jumped; check the clocks.")
                if delta > 0:
                    client.check(abs(now["age_s"]) <= 120, "Clock or share delay exceeds two minutes.")
                    return now
            else:
                first = now
        time.sleep(.3)
    raise ValueError("No advancing heartbeat observed.")


def run(args, root=client.ROOT):
    if args.action not in ("ssh", "ping") and not (args.action == "status" and not args.id):
        return client.main(args, root)
    meta = client.load_meta(root)
    client.verify(root, meta)
    script = None
    if args.action == "ssh":
        if args.file:
            data = sys.stdin.buffer.read(client.MAX_SCRIPT + 1) if args.file == "-" else client.read(Path(args.file), client.MAX_SCRIPT)
            client.check(len(data) <= client.MAX_SCRIPT, "Script exceeds size limit.")
            script = data.decode("utf-8-sig")
        else:
            script = args.script
        if args.bom_first_line:
            client.check(bool(script.strip()), "Script is empty.")
            script = "\n" + script.lstrip("\r\n")
    beat = observe(root, meta)
    if args.action == "status":
        result = dict(beat, heartbeat_advancing=True)
        result["online_by_mac_clock"] = result.pop("online")
        return result, 0
    client.check(0 <= args.wait <= 3600, "Invalid wait time.")
    client.check(beat["state"] == "idle", "Worker is busy; check the current task before submitting.")
    if args.action == "ssh":
        client.check(args.target in beat["targets"], "Alias not configured for this worker.")
    req = client.new_job(meta, "ssh_exec" if args.action == "ssh" else "ping", args.ttl, args.timeout,
                         getattr(args, "target", None), script, args.id)
    req.update(created_at=beat["heartbeat_at"], expires_at=beat["heartbeat_at"] + args.ttl)
    raw = client.encode(req)
    client.check(len(raw) <= client.MAX_REQUEST, "Request exceeds size limit.")
    print("Task ID", req["id"], file=sys.stderr, flush=True)
    client.submit(root, req)
    if not args.wait:
        return dict(id=req["id"], state="submitted", expires_at=req["expires_at"]), 0
    result, rc = client.wait_result(root, req, raw, args.wait)
    if rc in (0, 1, 4, 5):
        client.check(all(result[k] == beat[k] for k in ("instance_id", "host", "user")),
                     f"Result came from another instance. Inspect original task {req['id']}.")
    return result, rc


if __name__ == "__main__":
    parser = client.parser(bom_first_line=True)
    parser.description = __doc__
    parser.epilog = parser.epilog.replace("mac/bridge.py status", "mac/live.py status").replace(
        "mac/bridge.py ping", "mac/live.py ping").replace("mac/bridge.py ssh", "mac/live.py ssh")
    try:
        output, code = run(parser.parse_args())
        print(json.dumps(output, ensure_ascii=False, indent=2))
        sys.exit(code)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, RecursionError) as exc:
        print(f"Bridge check failed: {exc}", file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        print("Local wait ended. Query the original task ID.", file=sys.stderr)
        sys.exit(130)
