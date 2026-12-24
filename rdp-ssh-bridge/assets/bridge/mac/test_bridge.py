"""离线单元测试。独立临时目录，无 SSH、无共享目录写入。"""
import contextlib
import io
import json
from pathlib import Path
import tempfile
import time
import unittest
import uuid
from unittest import mock

import bridge as b


class ClientTests(unittest.TestCase):
    def setUp(self):
        sandbox = tempfile.TemporaryDirectory()
        self.addCleanup(sandbox.cleanup)
        self.root = Path(sandbox.name)
        for d in ["requests/sent", "status/jobs", "status/conflicts", "responses"]:
            (self.root / d).mkdir(parents=True)
        self.meta = dict(bridge_id=str(uuid.uuid4()), protocol_version=1, deployment_version=b.VERSION)
        self.req = b.new_job(self.meta, "ping", 120, 30)
        self.job = self.req["id"]
        self.raw = b.encode(self.req)
        self.file = self.root / "requests" / (self.job + ".json")
        self.reply = self.root / "responses" / (self.job + ".json")
        self.msg = dict(self.meta, instance_id=str(uuid.uuid4()), id=self.job, op="ping",
                        request_sha256=b.digest(self.raw), state="succeeded", exit_code=0,
                        nonce=self.req["nonce"], user="test", host="fixture", stdout="", stderr="",
                        truncated=False)

    def cli(self, *args):
        with mock.patch.object(b, "load_meta", return_value=self.meta), contextlib.redirect_stderr(io.StringIO()):
            return b.main(b.parser().parse_args(args), self.root)

    def test_packaged_manifest(self):
        meta = b.load_meta(b.ROOT)
        self.assertGreaterEqual(b.verify(b.ROOT, meta)["verified_files"], 8)
        self.assertEqual(b.parse(b.read(b.ROOT / "windows/config.example.json"))["targets"], [])

    def test_cli_roundtrip(self):
        summary, code = self.cli("ping", "--id", self.job)
        self.assertEqual((summary["id"], code), (self.job, 0))
        self.assertEqual(self.cli("status", self.job)[0]["state"], "queued")
        delivery = self.file.read_bytes()
        self.msg.update(request_sha256=b.digest(delivery), nonce=b.parse(delivery)["nonce"])
        self.reply.write_bytes(b.encode(self.msg))
        self.assertEqual(self.cli("result", self.job), (self.msg, 0))

    def test_wrong_nonce(self):
        self.msg["nonce"] = "0" * 32
        self.reply.write_bytes(b.encode(self.msg))
        with self.assertRaises(ValueError):
            b.get_result(self.root, self.req, self.raw)

    def test_identity_rejected(self):
        for k, v in (("id",str(uuid.uuid4())), ("bridge_id",str(uuid.uuid4())),
                     ("protocol_version",True), ("deployment_version","0.1"), ("request_sha256","0"*64),
                     ("exit_code",255), ("state","running")):
            self.reply.write_bytes(b.encode(dict(self.msg, **{k:v})))
            with self.assertRaises(ValueError, msg=k):
                b.get_result(self.root, self.req, self.raw)

    def test_atomic_publish(self):
        self.assertTrue(b.publish(self.file, self.raw))
        self.assertFalse(b.publish(self.file, self.raw))
        with self.assertRaises(ValueError):
            b.publish(self.file, self.raw + b" ")
        self.assertEqual(self.file.read_bytes(), self.raw)
        self.assertEqual(list(self.file.parent.glob("*.tmp")), [])

    def test_immutable_request(self):
        b.submit(self.root, self.req)
        saved = b.sent_path(self.root, self.job)
        self.assertNotEqual(self.file.stat().st_ino, saved.stat().st_ino)
        self.file.unlink()
        for new in (self.req, dict(self.req, nonce="1"*32)):
            with self.assertRaises(ValueError):
                b.submit(self.root, new)
        self.assertFalse(self.file.exists())
        self.assertEqual(saved.read_bytes(), self.raw)

    def test_script_text(self):
        text = 'echo "中文 $HOME"\\test\r\npwd\rwhoami'
        req = b.new_job(self.meta, "ssh_exec", 60, 3, "test-1", text)
        self.assertEqual(b.parse(b.encode(req))["script"], 'echo "中文 $HOME"\\test\npwd\nwhoami\n')
        self.assertFalse(b.encode(req).startswith(b"\xef\xbb\xbf"))

    def test_untrusted_fields(self):
        for alias in ("", "-oProxyCommand=test", "a b", "root@host", "../../file", "name\n", "a"*64):
            with self.assertRaises(ValueError):
                b.new_job(self.meta, "ssh_exec", 120, 30, alias, "pwd")
        for code in ("", "  ", "a\0b", "字"*11000, "\t"*32766 + "x"):
            with self.assertRaises(ValueError):
                b.new_job(self.meta, "ssh_exec", 120, 30, "test", code)
        for ttl, timeout in [(0,1),(901,30),(30,301),(10,0)]:
            with self.assertRaises(ValueError):
                b.new_job(self.meta, "ping", ttl, timeout)
        with self.assertRaises(ValueError):
            b.new_job(self.meta, "local_exec", 30, 30)

    def test_missing_and_stale_heartbeat(self):
        self.assertEqual(self.cli("status")[1], 6)
        beat = dict(self.meta, instance_id=str(uuid.uuid4()), targets=[], file_channel="ok",
                    state="idle", heartbeat_at=int(time.time()) - 100)
        with mock.patch.object(Path,"exists",return_value=True), mock.patch.object(b,"read",return_value=b.encode(beat)):
            self.assertFalse(b.heartbeat(self.root, self.meta)["online"])
        beat.update(heartbeat_at=int(time.time()), state="stopped")
        with mock.patch.object(Path,"exists",return_value=True), mock.patch.object(b,"read",return_value=b.encode(beat)):
            self.assertFalse(b.heartbeat(self.root, self.meta)["online"])

    def test_unauthorized_target_before_publication(self):
        for online, targets in [(True, []), (True, ["different"]), (False, ["node1"])]:
            with mock.patch.object(b, "heartbeat", return_value=dict(online=online,targets=targets)):
                with self.assertRaises(ValueError):
                    self.cli("ssh","node1","--script","pwd")
            self.assertEqual(list(self.root.glob("requests/**/*.json")), [])

    def test_timeout_does_not_repeat(self):
        b.submit(self.root, self.req)
        self.assertEqual(self.cli("result",self.job)[1],3)
        self.assertEqual(list(self.root.glob("requests/*.json")),[self.file])
        self.assertEqual(self.file.read_bytes(),self.raw)
        self.assertFalse(self.reply.exists())

    def test_interrupted_and_failed_states(self):
        with mock.patch.object(b,"heartbeat",return_value=dict(online=True,targets=["node1"])):
            self.cli("ssh", "node1", "--script", "pwd", "--id", self.job)
        sha = b.digest(self.file.read_bytes())
        for state, exit_code, raw_exit, rc in (("failed",7,7,1), ("unknown",None,255,4),
                                               ("rejected",None,None,5), ("succeeded",0,0,0)):
            obj = dict(self.msg, op="ssh_exec", target="node1", request_sha256=sha, state=state,
                       exit_code=exit_code, ssh_exit_code=raw_exit, stdout="out\n", stderr="err\n", truncated=True)
            self.reply.write_bytes(b.encode(obj))
            self.assertEqual(self.cli("result", self.job), (obj,rc))
            if rc:
                with self.assertRaises(ValueError):
                    self.cli("replay",self.job)

    def test_explicit_replay_preserves_bytes(self):
        b.submit(self.root,self.req)
        self.file.unlink()
        self.reply.write_bytes(b.encode(self.msg))
        ack = dict(self.meta,id=self.job, request_sha256=b.digest(self.raw),
                   state="succeeded", receipt_id=str(uuid.uuid4()))
        (self.root / "status/jobs" / self.file.name).write_bytes(b.encode(ack))
        self.assertEqual(self.cli("replay",self.job)[0]["original_receipt"],ack["receipt_id"])
        self.assertEqual(self.file.read_bytes(),self.raw)

    def test_conflict_sidecar(self):
        b.submit(self.root,self.req)
        path = self.root / "status/conflicts" / f"{self.job}.{b.digest(self.raw)}.json"
        path.write_bytes(b.encode(dict(self.msg,state="rejected",reason="id_conflict")))
        with self.assertRaisesRegex(ValueError, "拒绝"):
            self.cli("result",self.job)

    def test_malformed_inputs(self):
        for raw in (b'[]',b'{"op":1,"op":2}',b'\xff',b'{"oops":'):
            with self.assertRaises(ValueError):
                b.parse(raw)
        with self.assertRaises(ValueError):
            b.uid("../escape")
        self.reply.write_bytes(b"x"*(b.MAX_RESULT+1))
        with self.assertRaises(ValueError):
            b.get_result(self.root,self.req,self.raw)


if __name__ == "__main__":
    unittest.main(verbosity=2)
