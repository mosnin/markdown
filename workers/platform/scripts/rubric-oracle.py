"""Check the synthetic grade packets from rubric-matrix.mjs with Agent Core Pro."""
import json
from pathlib import Path
import subprocess
import sys

root = Path(sys.argv[1]).resolve(strict=True)
sys.path.insert(0, str(root))
from agent_core.grading import grade
from agent_core.packets import decode, digest

revision = subprocess.check_output(["git", "-C", str(root), "rev-parse", "HEAD"], text=True).strip()
n = citations = compared = 0
decisions = {"pass": 0, "fail": 0, "review": 0}
for n, line in enumerate(sys.stdin.buffer, 1):
    item = decode(line)
    packet = item["packet"]
    expected = grade(packet)
    got = item["observed"]
    if any(expected[key] != got[key] for key in (
        "engine", "packet_sha256", "rubric_sha256", "verdict", "score", "failed_gates"
    )):
        raise ValueError(f"Decision mismatch at row {n}")
    if digest(packet) != item["observed"]["packet_sha256"]:
        raise ValueError(f"Packet mismatch at row {n}")
    decisions[expected["verdict"]] += 1
    for a, b in zip(expected["criteria"], got["criteria"], strict=True):
        compared += 1
        if (a["id"], a["status"]) != (b["id"], b["status"]):
            raise ValueError(f"Different criterion at row {n}")
        if a["evidence"]:
            citations += 1
            ref, = a["evidence"]
            if any(ref[k] != b[k] for k in ("source", "start", "end", "line")):
                raise ValueError(f"Citation mismatch at row {n}")
        elif "source" in b:
            raise ValueError(f"Unsupported citation at row {n}")

if n != int(sys.argv[2]) or not all(decisions.values()):
    raise ValueError("Incomplete matrix")
print(json.dumps(dict(revision=revision, packets=n, criteria=compared, citations=citations,
                      decisions=decisions)))
