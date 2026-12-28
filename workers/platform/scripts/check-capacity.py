"""Offline differential replay. Pipe the JSON lines from
node --import tsx scripts/capacity-matrix.ts --structures into
python3 scripts/check-capacity.py /path/to/structures-pro (f9c4c30).
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(sys.argv[1]).resolve()))
from structures.calendar import allocate
from structures.calendar_reference import verify_calendar

stats = dict(trials=0, assignments=0, fits=0, impossible=0, unresolved=0)
for raw in sys.stdin:
    record = json.loads(raw)
    m = record["model"]
    pools, aliases, tasks = {}, {}, []
    for i, p in enumerate(m["pools"]):
        cells = [p["limit"]] * m["withinMinutes"]
        for s in p["shifts"]:
            cells[s["start"]:s["end"]] = [s["available"]] * (s["end"] - s["start"])
        pools[p["id"]] = dict(capacity=cells, limit=p["limit"])
        aliases["q" + str(i)] = p["id"]
    for i, p in enumerate(m["phases"]):
        # Every second phase uses an alias for the same physical resource.
        needs = {("q" if i % 2 else "p") + str(k): 1 for k in p["needs"]}
        tasks.append(dict(id=p["ref"], release=p["ready"], deadline=p["due"],
                          after=["s" + str(j) for j in p["after"]],
                          modes=[dict(id="standard", duration=p["duration"], needs=needs)]))
    case = dict(schema="structures.calendar.v1", case="poggle", revision=stats["trials"] + 1,
                title="Capacity replay", promise="Finish each phase inside its assigned window.",
                scope=dict(live=False, minutes=1, assumptions="Finite synthetic pools."),
                pools=pools, aliases=aliases, tasks=tasks)
    answer = allocate(case)
    stats["assignments"] += verify_calendar(case, answer)
    feasible = answer["baseline"]["status"] == "feasible"
    if record["status"] != "unresolved" and feasible != (record["status"] == "fits"):
        raise ValueError(record)
    stats["trials"] += 1
    stats[record["status"]] += 1
if not stats["trials"]:
    raise ValueError("No cases received")
print(json.dumps(stats, indent=2))
