"""Check the independent dependency counts with Systems Pro, offline.
Usage: python3 scripts/delivery-replay.py /path/to/systems-pro matrix.json
"""
from pathlib import Path
import sys
import json
import hashlib
import importlib.util

source = Path(sys.argv[1]) / 'scripts' / 'compose.py'
spec = importlib.util.spec_from_file_location('systems_compose', source)
compose = importlib.util.module_from_spec(spec)
spec.loader.exec_module(compose)
trial = json.loads(Path(sys.argv[2]).read_text())
nodes = trial['nodes']
limit = {'selected': trial['count'], 'records': len(nodes),
         'edges': sum(len(n['requires']) for n in nodes.values())}
case = {'schema': 'systems.composition.v1', 'case': 'delivery_review',
        'revision': 1, 'nodes': nodes, 'limits': limit, 'evidence': {}}
answer = compose.evaluate(case)
details = answer['details']
combined = details['combined']
assert combined['status'] == 'review'
assert combined['known_demand'] == limit
sample = [key for key, n in nodes.items() if n['uses']['selected']][:trial['baseline']]
separate = {k: sum(details['nodes'][node]['known_demand'][k] for node in sample) for k in limit}
for name, reading in trial['reviews'].items():
    expected = separate if name.endswith('-separate') else limit
    seen = {k: reading['checked' if k == 'records' else k] for k in limit}
    assert seen == expected, (name, seen, expected)
# Holding back one slot in a shared bound must fail the union even when
# each selected root still looks feasible by itself.
case['limits'] = {**limit, 'records': len(nodes)-1}
tight = compose.evaluate(case)['details']
assert tight['combined']['status'] == 'hold'
assert tight['combined']['excess'] == {'records': 1}
assert all(v['status'] == 'review' for v in tight['nodes'].values())
print(json.dumps({'source_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
    'case_sha256': answer['input_sha256'], 'combined': limit, 'separate': separate,
    'shortByOne': tight['combined']['status'], 'individualFit': True},indent=2))
