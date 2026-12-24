#!/usr/bin/env python3
"""RDP 文件桥接客户端。仅写入共享文件，不在 Mac 上执行任务文本。"""
import argparse
import hashlib
import json
import os
import re
import secrets
import sys
import tempfile
import time
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VERSION = "1.0.0"
PROTOCOL = 1
MAX_REQUEST = 65536
MAX_SCRIPT = 32768
MAX_RESULT = 1048576
ALIAS = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,62}")
META = ("bridge_id", "protocol_version", "deployment_version")


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def uid(s):
    v = uuid.UUID(s)
    check(str(v) == s and v.version == 4, "必须使用小写 UUIDv4")
    return s


def encode(obj):
    return (json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                       allow_nan=False) + "\n").encode("utf-8")


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read(path, limit=MAX_RESULT):
    check(not path.is_symlink() and path.is_file(), f"文件缺失或类型异常 {path}")
    with path.open("rb") as f:
        data = f.read(limit + 1)
    check(len(data) <= limit, f"文件过大 {path.name}")
    return data


def unique(pairs):
    obj = dict(pairs)
    check(len(obj) == len(pairs), "JSON 不能包含重复字段")
    return obj


def parse(data):
    value = json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique)
    check(type(value) is dict, "JSON 必须是对象")
    return value


def publish(path, data):
    """同一文件系统的独占硬链接发布。已有文件不可替换。"""
    check(path.parent.is_dir() and not path.parent.is_symlink(), "缺少安全的发布目录")
    fd, scratch = tempfile.mkstemp(prefix=".write-", suffix=".tmp", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        try:
            os.link(scratch, path)
            return True
        except FileExistsError:
            check(read(path, MAX_REQUEST) == data, "该任务 ID 已绑定不同内容，拒绝覆盖")
            return False
    finally:
        os.unlink(scratch)


def same_meta(msg, meta):
    check(all(type(msg.get(k)) is type(v) and msg.get(k) == v for k, v in meta.items()),
          "桥接标识、协议或部署版本不一致")


def load_meta(root):
    cfg = parse(read(root / "bridge.json", 4096))
    check(set(cfg) == set(META), "bridge.json 字段不完整")
    uid(cfg["bridge_id"])
    check(type(cfg["protocol_version"]) is int and cfg["protocol_version"] == PROTOCOL
          and cfg["deployment_version"] == VERSION, "版本不匹配")
    for d in ("requests", "requests/sent", "responses", "status", "status/jobs", "status/conflicts"):
        p = root / d
        check(p.is_dir() and not p.is_symlink(), f"目录无效 {d}")
    manifest = parse(read(root / "deployment.ready.json", MAX_REQUEST))
    same_meta(manifest, cfg)
    check(manifest["sha256"]["bridge.json"] == digest(read(root / "bridge.json")), "bridge.json 摘要异常")
    return cfg


def verify(root, meta):
    data = read(root / "deployment.ready.json", MAX_REQUEST)
    manifest = parse(data)
    same_meta(manifest, meta)
    names = manifest["sha256"]
    required = {"PROTOCOL.md", "DEPLOY_WINDOWS.md", "AGENTS.md", "mac/bridge.py",
                "windows/worker.ps1", "windows/start.ps1", "windows/config.example.json", "bridge.json"}
    check(required <= set(names), "部署清单不完整")
    for name, value in names.items():
        p = root / name
        check(re.fullmatch(r"(?:windows/|mac/)?[A-Za-z0-9_][A-Za-z0-9_.-]*", name)
              and p.resolve().parent in {root, root / "mac", root / "windows"}, "清单含非法路径")
        check(digest(read(p)) == value, f"摘要校验失败 {name}")
    return dict(meta, verified_files=len(names), manifest_sha256=digest(data))


def heartbeat(root, meta):
    path = root / "status/worker.json"
    if not path.exists():
        return dict(meta, online=False, reason="没有 worker 心跳")
    info = parse(read(path, MAX_REQUEST))
    same_meta(info, meta)
    uid(info["instance_id"])
    age = int(time.time()) - info["heartbeat_at"]
    check(type(info.get("targets")) is list, "非法目标列表")
    live = -15 <= age <= 30 and info["state"] in ("idle", "busy") and info["file_channel"] == "ok"
    return dict(info, age_s=age, online=live)


def new_job(meta, kind, ttl, timeout, target=None, script=None, job_id=None):
    check(1 <= ttl <= 900 and 1 <= timeout <= 300, "TTL 范围 1–900 秒，执行时限范围 1–300 秒")
    now = int(time.time())
    req = dict(meta, id=uid(job_id if job_id is not None else str(uuid.uuid4())),
               op=kind, created_at=now, expires_at=now + ttl, timeout_s=timeout)
    if kind == "ping":
        req["nonce"] = secrets.token_hex(16)
    else:
        check(kind == "ssh_exec" and isinstance(target, str) and ALIAS.fullmatch(target), "目标别名无效")
        check(isinstance(script, str), "需要脚本文本")
        script = script.replace("\r\n", "\n").replace("\r", "\n")
        if not script.endswith("\n"):
            script += "\n"
        check(script.strip() and "\0" not in script and len(script.encode()) <= MAX_SCRIPT,
              "脚本为空、含 NUL 或大小超过 32768 字节")
        req.update(target=target, script=script)
    check(len(encode(req)) <= MAX_REQUEST, "请求过大")
    return req


def sent_path(root, job_id):
    return root / "requests/sent" / (uid(job_id) + ".json")


def sent_job(root, meta, job_id):
    raw = read(sent_path(root, job_id), MAX_REQUEST)
    obj = parse(raw)
    same_meta(obj, meta)
    check(obj["id"] == job_id and obj["op"] in ("ssh_exec", "ping") and encode(obj) == raw,
          "本地请求记录异常")
    return obj, raw


def submit(root, req):
    data = encode(req)
    sent = sent_path(root, req["id"])
    check(publish(sent, data), "该 ID 已提交，请按 ID 查询，不会自动重发")
    publish(root / "requests" / sent.name, data)


def get_result(root, req, data):
    key = req["id"]
    fingerprint = digest(data)
    check(not (root / "status/conflicts" / f"{key}.invalid.json").exists(),
          "队列文件过大或类型不安全，worker 已拒绝该文件")
    conflict = root / "status/conflicts" / f"{key}.{fingerprint}.json"
    if conflict.exists():
        msg = parse(read(conflict))
        same_meta(msg, {k: req[k] for k in META})
        check(msg["id"] == key and msg["request_sha256"] == fingerprint, "冲突记录异常")
        raise ValueError("同一任务 ID 已绑定另一份请求，worker 拒绝执行")
    path = root / "responses" / (key + ".json")
    if not path.exists():
        return None
    obj = parse(read(path))
    same_meta(obj, {k: req[k] for k in META})
    check(obj["id"] == key and obj["request_sha256"] == fingerprint, "结果与原请求不匹配")
    check(obj["state"] in {"succeeded", "failed", "unknown", "rejected"}, "结果状态无效")
    uid(obj["instance_id"])
    check(type(obj["stdout"]) is str and type(obj["stderr"]) is str and type(obj["truncated"]) is bool,
          "结果输出字段无效")
    check(obj["exit_code"] is None or type(obj["exit_code"]) is int, "退出码无效")
    check(obj.get("op") == req["op"] or obj["state"] == "rejected", "操作类型不符")
    if obj["state"] == "succeeded":
        check(type(obj["exit_code"]) is int and obj["exit_code"] == 0, "成功状态与退出码不符")
        if req["op"] == "ping":
            check(obj.get("nonce") == req["nonce"] and obj.get("user") and obj.get("host"),
                  "ping 标识或身份不匹配")
        else:
            check(obj.get("target") == req["target"] and obj.get("ssh_exit_code") == 0, "SSH 结果异常")
    return obj


def status(root, req, data):
    result = get_result(root, req, data)
    path = root / "status/jobs" / (req["id"] + ".json")
    state = None
    if path.exists():
        state = parse(read(path, MAX_REQUEST))
        same_meta(state, {k: req[k] for k in META})
        check(state["id"] == req["id"] and state["request_sha256"] == digest(data), "任务状态不符")
    if result:
        return dict(id=req["id"], state=result["state"], exit_code=result["exit_code"],
                    truncated=result["truncated"], receipt=state)
    if state:
        return dict(state, result_available=False)
    queued = (root / "requests" / (req["id"] + ".json")).is_file()
    return dict(id=req["id"], state="queued" if queued else "unconfirmed",
                start_deadline_passed=int(time.time()) >= req["expires_at"])


def replay(root, req, data):
    out = get_result(root, req, data)
    check(out and out["state"] == "succeeded", "仅允许对已有成功结果的任务做同 ID 去重复核")
    check(req["expires_at"] > int(time.time()), "请求已过期，请查询原结果")
    receipt = status(root, req, data)["receipt"]
    check(receipt and receipt["state"] == "succeeded", "请等原任务回执写完")
    check(publish(root / "requests" / (req["id"] + ".json"), data), "队列仍有同一任务")
    return dict(id=req["id"], original_receipt=receipt["receipt_id"],
                state="replay_requested", next="查询 status，检查新回执 cached 为 true")


def wait_result(root, req, data, wait):
    end = time.monotonic() + wait
    while True:
        obj = get_result(root, req, data)
        if obj is not None:
            return obj, {"succeeded": 0, "failed": 1, "unknown": 4, "rejected": 5}[obj["state"]]
        if time.monotonic() >= end:
            return dict(id=req["id"], state="pending", hint="尚未取得最终结果，不能推断已停止。按原 ID 查询。"), 3
        time.sleep(min(0.5, max(0, end - time.monotonic())))


def parser(*, bom_first_line=False):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""示例（把 myhost 换成 Windows 已配置且获准的别名）
  python3 mac/bridge.py verify
  python3 mac/bridge.py status
  python3 mac/bridge.py ping --wait 20
  python3 mac/bridge.py ssh myhost --script 'hostname && whoami && pwd' --wait 30
  python3 mac/bridge.py ssh myhost --file command.sh
  python3 mac/bridge.py status UUID
  python3 mac/bridge.py result UUID --wait 15
  python3 mac/bridge.py replay UUID
退出码 0 成功，1 远端非零，2 本地错误，3 待查，4 未知，5 拒绝，6 心跳未就绪。""")
    sub = p.add_subparsers(dest="action", required=True)
    sub.add_parser("verify", help="仅在本地验证交付包摘要")
    s = sub.add_parser("status", help="查询心跳或某一任务状态")
    s.add_argument("id", nargs="?")
    for action in ("ping", "ssh"):
        cmd = sub.add_parser(action, help="投递随机 ping" if action == "ping" else "提交已授权 Linux 目标上的脚本")
        if action == "ssh":
            cmd.add_argument("target", help="Windows 本地目标别名")
            if bom_first_line:
                cmd.add_argument("--bom-first-line", action="store_true",
                                 help="Add a blank first line for an observed stdin BOM.")
            src = cmd.add_mutually_exclusive_group(required=True)
            src.add_argument("--script", help="UTF-8 脚本文本，勿包含凭据")
            src.add_argument("--file", help="UTF-8 文件，- 表示标准输入")
        cmd.add_argument("--id", help="可选的新 UUIDv4，已用过的 ID 不能覆盖")
        cmd.add_argument("--wait", type=int, default=0, help="等待结果秒数，默认只投递")
        cmd.add_argument("--ttl", type=int, default=120, help="最迟开始时间距现在的秒数，默认 120")
        cmd.add_argument("--timeout", type=int, default=30, help="SSH 运行时限秒数，默认 30")
    res = sub.add_parser("result", help="读取最终结果，不会重复投递")
    res.add_argument("id")
    res.add_argument("--wait", type=int, default=0)
    sub.add_parser("replay", help="仅对已成功任务原样重发以验证去重").add_argument("id")
    return p


def main(args, root=ROOT):
    meta = load_meta(root)
    if args.action == "verify":
        return verify(root, meta), 0
    if args.action == "status" and not args.id:
        beat = heartbeat(root, meta)
        return beat, 0 if beat["online"] else 6
    wait = getattr(args, "wait", 0)
    check(0 <= wait <= 3600, "等待秒数须在 0–3600 以内")
    if args.action in ("ping", "ssh"):
        script = None
        if args.action == "ssh":
            beat = heartbeat(root, meta)
            check(beat["online"] and args.target in beat["targets"], "没有新鲜心跳或别名不在当前配置中")
            if args.file:
                data = sys.stdin.buffer.read(MAX_SCRIPT+1) if args.file == "-" else read(Path(args.file), MAX_SCRIPT)
                check(len(data) <= MAX_SCRIPT, "输入过大")
                script = data.decode("utf-8-sig")
            else:
                script = args.script
        req = new_job(meta, "ping" if args.action == "ping" else "ssh_exec", args.ttl,
                      args.timeout, getattr(args, "target", None), script, args.id)
        print("任务 ID", req["id"], "  查询 python3 mac/bridge.py result", req["id"], file=sys.stderr, flush=True)
        submit(root, req)
        if not wait:
            return dict(id=req["id"], state="submitted", expires_at=req["expires_at"]), 0
        data = encode(req)
    else:
        req, data = sent_job(root, meta, args.id)
        if args.action == "status":
            return status(root, req, data), 0
        if args.action == "replay":
            return replay(root, req, data), 0
    return wait_result(root, req, data, wait)


if __name__ == "__main__":
    try:
        response, code = main(parser().parse_args())
        print(json.dumps(response, ensure_ascii=False, indent=2, allow_nan=False))
        sys.exit(code)
    except (OSError, KeyError, TypeError, ValueError, AttributeError, RecursionError) as exc:
        print("桥接错误", exc, file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        print("已结束本地等待。已提交任务仍可能运行，请查询原 ID。", file=sys.stderr)
        sys.exit(130)
