"""Review information required before confirming an automated chain.

Run with the independently supplied Structures Pro package on PYTHONPATH.
This is a finite model. It cannot verify keys, membership or live data.
"""
import json
import sys
from pathlib import Path
from structures.core import analyze

# Every history initially shows the same positive top-level result. Each
# additional observation is available only after the corresponding host check.
histories = {
    'valid': set(),
    'limit': {'coverage'},
    'missing_run': {'links'},
    'changed_output': {'signature'},
    'untrusted_key': {'signature'},
    'manual_only': {'automatic'},
    'withdrawn': {'current'},
    'different_run': {'links'},
    'source_changed_during_check': {'current'},
    'expired_receipt': {'signature'},
    'partial_and_changed': {'current', 'coverage'},
}
required = ['coverage', 'signature', 'links', 'automatic', 'current']


def observe(key, at, name=None):
    return {'id': name or key, 'at': at,
            'adds_observation': {world: 'held' if key in issues else 'ok'
                                 for world, issues in histories.items()}}


case = {
    'schema': 'structures.case.v1',
    'case': 'poggle_chain',
    'actor': 'Project host',
    'promise': 'Classify whether the exact chain qualifies for automatic verification.',
    'revision': 1,
    'scope': {'steps': 1, 'live': False, 'commit': 5},
    'actions': ['confirm', 'withhold'],
    'worlds': [{'id': world, 'visible': ['positive top level result'],
                'valid': ['withhold' if issues else 'confirm']}
               for world, issues in histories.items()],
    'changes': [observe(key, at) for at, key in enumerate(required, 1)]
               + [observe('current', 6, 'after_decision')],
}
report = analyze(case)
if (report['baseline']['status'] != 'infeasible'
        or report['minimal_repairs'] != [sorted(required)]
        or report['first_useful_observation'] != 5):
    raise ValueError('Reassess the chain decision before release')
folder = Path(sys.argv[1] if len(sys.argv) > 1 else 'generated/trace-review')
folder.mkdir(parents=True, exist_ok=True)
for name, value in [('case', case), ('report', report)]:
    (folder / (name + '.json')).write_text(json.dumps(value, indent=2) + '\n', encoding='utf-8')
print(json.dumps({'histories': len(histories), 'variants': len(report['variants']),
                  'minimal': report['minimal_repairs'], 'case': report['case_sha256']}))
