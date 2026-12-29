"""Run offline with PYTHONPATH pointing to the Structures Pro checkout.

All nonempty skill provider sets on four slots, for one to four skills.
Equal provider *columns* form one group. A zero column can be discarded
because losing it cannot make a combination fail.
"""
from functools import lru_cache
from itertools import combinations, product
import json
from pathlib import Path
import subprocess

from structures.topology import hall


@lru_cache(None)
def match(rows, free=15):
    if not rows:
        return True
    return any(
        free & slot and rows[0] & slot and match(rows[1:], free ^ slot)
        for slot in (1, 2, 4, 8)
    )


def expected(rows):
    columns = {}
    for slot in (1, 2, 4, 8):
        signature = tuple(bool(row & slot) for row in rows)
        if any(signature):
            columns[signature] = columns.get(signature, 0) | slot
    slots_after_loss = [15 ^ lost for lost in columns.values()]
    full = one_slot = one_group = 0
    for n in range(1, len(rows) + 1):
        cases = list(combinations(rows, n))
        if not all(map(match, cases)):
            break
        full = n
        if hall(rows, n):
            one_slot = n
        if all(match(group, free) for group in cases for free in slots_after_loss):
            one_group = n
    return f"{full}{one_slot}{one_group}"


def main():
    encoded = subprocess.check_output(
        ["node", "--import", "tsx", "scripts/coverage-trial.ts"],
        cwd=Path(__file__).resolve().parents[1],
        text=True,
    )
    count = 0
    for n in range(1, 5):
        for rows in product(range(1, 16), repeat=n):
            result = encoded[3 * count:3 * count + 3]
            target = expected(rows)
            if result != target:
                raise ValueError((rows, target, result))
            count += 1
    if len(encoded) != 3 * count:
        raise ValueError("Unexpected extra results")
    print(json.dumps(dict(synthetic=True, slots=4, cases=count,
                          bounds=3 * count, disagreements=0)))


if __name__ == "__main__":
    main()
