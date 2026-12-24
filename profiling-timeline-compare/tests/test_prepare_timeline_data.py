"""Small, generated SQLite traces exercise extraction without sharing any captures."""
import json
import sqlite3
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from prepare_timeline_data import prepare, read  # noqa: E402


def capture(path, size):
    with closing(sqlite3.connect(path)) as db:
        db.executescript("""
            CREATE TABLE STEP_TIME(id,startNs,endNs);
            INSERT INTO STEP_TIME VALUES(9,1000,1200),(10,1200,1400);
            CREATE TABLE RANK_DEVICE_MAP(rankId,deviceId);
            INSERT INTO RANK_DEVICE_MAP VALUES(7,2);
            CREATE TABLE STRING_IDS(id,value);
            INSERT INTO STRING_IDS VALUES
              (1,'unit_123'),(2,'"2,8;;4"'),(3,'INT64'),(4,'COPY'),(5,'N/A'),
              (6,'collect-45'),(7,'team'),(8,'host_op'),(9,'3,4'),(10,'sync');
            CREATE TABLE TASK(startNs,endNs,deviceId,streamId,globalTaskId,taskType,connectionId);
            INSERT INTO TASK VALUES
              (1190,1202,2,77,3,4,30),(1010,1020,2,77,1,1,10),(1040,1060,2,77,2,1,20),
              (1200,1210,2,77,4,4,40),(1070,1072,2,77,5,10,50);
            CREATE TABLE COMPUTE_TASK_INFO(globalTaskId,name,inputShapes,outputShapes,
                                           inputDataTypes,outputDataTypes,blockNum);
            INSERT INTO COMPUTE_TASK_INFO VALUES(1,1,2,2,3,3,7),(2,1,5,5,3,3,7);
            CREATE TABLE ENUM_HCCL_DATA_TYPE(id,name);
            INSERT INTO ENUM_HCCL_DATA_TYPE VALUES(3,'INT64');
            CREATE TABLE COMMUNICATION_OP(startNs,endNs,opName,opId,groupName,dataType,
                                          rankSize,count,deviceId);
            CREATE TABLE CONNECTION_IDS(id,connectionId);
            INSERT INTO CONNECTION_IDS VALUES(876,20);
            CREATE TABLE PYTORCH_API(connectionId,name,inputShapes);
            INSERT INTO PYTORCH_API VALUES(876,8,9);
        """)
        db.execute("INSERT INTO COMMUNICATION_OP VALUES (1080,1100,6,1,7,3,8,?,2)", (size,))
        db.commit()


class InputTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.db = self.path / "ascend_pytorch_profiler_7.db"
        capture(self.db, 12)
        self.cfg = read(ROOT / "examples/ascend-compare.json")
        for side in self.cfg["sides"]:
            side.update(step=9, rank=7)
        self.cfg.update(copyTypes=["COPY"], segments=[], presets=[],
                        lanes=[dict(source="task", pattern="COPY", track=3),
                               dict(source="task", pattern=".*", track=0),
                               dict(source="communication", pattern="collect", track=2)])
        self.cfg["communication"].update(instanceSuffix=r"-\d+$", types={"collect": "AllGather"})

    def test_directory_and_db(self):
        config = self.cfg
        config["segments"] = [
            dict(id="early", title="start", note="", until=dict(
                pattern="unit_123", field="end", occurrence="last")),
            dict(id="late", title="rest", note=""),
        ]
        config["presets"] = [dict(id="unit", title="unit", kernel="unit_123", evidence="name")]
        data = prepare([self.path, self.db], config)
        self.assertEqual(data["traceRanges"], [[0, 200], [0, 200]])
        self.assertEqual(data["phases"][1]["ranges"], [[0, 60], [0, 60]])
        self.assertEqual(data["initialRules"][0]["window"][0], [[10, 20], [40, 60]])
        self.assertEqual(data["timelineImpact"]["streams"], ["77", "77"])
        side = data["devices"][0]
        self.assertEqual(side["names"], ["unit_123", "collect", "COPY"])
        self.assertEqual([e[3] for e in side["events"]], [0, 0, 2, 3])
        self.assertEqual(side["events"][-1][:2], [190, 202])
        self.assertEqual(side["shapeIds"], [0, 1, -1, -1])
        self.assertEqual(side["shapeDefs"][0][1], [[2, 8], None, [4]])
        self.assertEqual(side["shapeDefs"][1], ("host", [[3, 4]], None, "host_op"))
        self.assertEqual(side["collectives"]["2"], ["team", "AllGather", "INT64", 8, 12, 0])
        self.assertEqual(data["communicationBandwidth"][0]["2"], [672, "collective"])
        self.assertEqual([p[2] for p in data["pairs"]], [2, 1])
        self.assertEqual(json.dumps(data), json.dumps(prepare([self.path, self.db], config)))

    def test_shared_symbol_ids_across_different_event_orders(self):
        other = self.path / "other.db"
        capture(other, 12)
        with closing(sqlite3.connect(other)) as db:
            db.executescript("""
                INSERT INTO STRING_IDS VALUES(11,'new_kernel');
                INSERT INTO TASK VALUES(1001,1004,2,77,7,11,11);
                INSERT INTO COMPUTE_TASK_INFO VALUES(7,11,2,2,3,3,7);
            """)
        left, right = prepare([self.db, other], self.cfg)["devices"]
        self.assertEqual(left["names"], right["names"])
        self.assertEqual(left["events"][0][2], right["events"][1][2])
        self.assertNotEqual(left["events"][0][2], right["events"][0][2])

    def test_different_loads_do_not_pair(self):
        other = self.path / "other.db"
        capture(other, 13)
        data = prepare([self.db, other], self.cfg)
        self.assertEqual([p[2] for p in data["pairs"]], [2])

    def test_ambiguous_or_inconsistent_selection(self):
        with self.assertRaisesRegex(ValueError, "STEP_TIME"):
            del self.cfg["sides"][0]["step"]
            prepare([self.db, self.db], self.cfg)
        self.cfg["sides"][0]["step"] = 9
        with self.assertRaisesRegex(ValueError, "capture bounds"):
            self.cfg["sides"][0]["expectedBounds"] = [1, 99]
            prepare([self.db, self.db], self.cfg)
        sub = self.path / "duplicate"
        sub.mkdir()
        capture(sub / self.db.name, 12)
        with self.assertRaisesRegex(ValueError, "found 2"):
            prepare([self.path, self.db], self.cfg)


if __name__ == "__main__":
    unittest.main()
