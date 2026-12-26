"""Compare every node, distance and witness with independent NetworkX paths.

The input comes from scripts/trace-matrix.mjs. Only the synthetic plan and
the observations are shared between the two implementations.
"""
import json
import sys
from pathlib import Path

import networkx as nx


def compare(folder):
    data = json.loads((folder / 'graph-cases.json').read_text(encoding='utf-8'))
    graph = nx.DiGraph()
    graph.add_nodes_from(range(len(data['parents'])))
    graph.add_edges_from((j, i) for i, links in enumerate(data['parents']) for j in links)
    graph.add_edges_from((-1, i) for i in data['uses'])
    if not nx.is_directed_acyclic_graph(graph):
        raise ValueError('unexpected cycle')
    counts = []
    for case in data['cases']:
        direction, index, rows = (case[key] for key in ['direction', 'i', 'rows'])
        start = -1 if index is None else index
        target = graph if direction == 'downstream' else graph.reverse(copy=False)
        distance = dict(nx.single_source_shortest_path_length(target, start))
        distance.pop(-1, None)
        observed = {node: depth for node, depth, _ in rows}
        if len(observed) != len(rows) or distance != observed:
            raise ValueError(f'wrong shortest paths from {start} {direction}')
        for node, depth, via in rows:
            if depth == 0 and node == start and via is None:
                continue
            parent = -1 if via is None else via
            if not target.has_edge(parent, node) or distance.get(parent, 0) != depth - 1:
                raise ValueError(f'invalid witness for node {node}')
        counts.append({'from': start, 'direction': direction, 'tasks': len(rows),
                       'depth': max(distance.values(), default=0)})
    result = {'networkx': nx.__version__, 'distances': sum(x['tasks'] for x in counts),
              'walks': counts}
    (folder / 'oracle.json').write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(result))


if __name__ == '__main__':
    compare(Path(sys.argv[1] if len(sys.argv) > 1 else 'generated/traces'))
