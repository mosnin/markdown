# Review capacity and dispatch sensitivity

Run `python3 replay.py /path/to/systems-pro /path/to/structures-pro /path/to/new-results` with Systems Pro at `2a43ecd` and Structures Pro at `f9c4c30`. The script uses those local tools offline and saves replay checks. Only the scenario definitions and results are published here. The inputs are hypothetical.

## Two signed results can wait for one person

Each task consumes six minutes on a runner, three minutes on a distinct reproducer and six minutes with a reviewer. Two independent runners and two reproducers can reach review together at minute nine. If the lead and approver are two names for one qualified person, the deadline at minute 15 is impossible. Two available reviewers make it feasible. Availability and independence are separate conditions. Poggle enforces separation from contributors and sponsors. Operators must establish who is actually available.

For a lost reply, the same timeout fits an absent effect and an already committed effect. A retry can duplicate the second. Stopping can abandon the first. The two minimal repairs in the one-step model were a key that the receiver atomically deduplicates, or an authoritative outcome available by the deadline. A late lookup does not repair that commitment. Keep the action on hold if neither guarantee exists.

## Dispatch study

The Systems Pro offline network study uses the 30-tick bounded queue scenario. It explores direct capacity from 10 through 16, reserve capacity of 8, 10 or 12, three queue thresholds and two arrival margins. The demand rate is eight units per tick, with an outage of four to six ticks. Each design below cleared 297 selection schedules. Validation and final-arrival tests stay separate. Six solver reports were regenerated and compared to a full deterministic replay.

| Objective | Direct floor | Direct / reserve / threshold / margin | Selection cost units × 1,000 | Waiting ticks | Failed validation / 81 | Failed boundary / 27 |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| Cost | 0 | 12 / 8 / 6 / 1 | 69,631,600 | 6,459 | 45 | 27 |
| Waiting | 0 | 13 / 8 / 4 / 1 | 72,606,600 | 6,237 | 18 | 27 |
| Either | 14 | 14 / 8 / 4 / 1 | 77,061,600 | 6,237 | 0 | 27 |
| Either | 15 | 15 / 8 / 4 / 1 | 81,516,600 | 6,237 | 0 | 0 |

The late-arrival boundary matters. The cheapest selection winner misses 72 out of 108 later cases. The higher direct floor costs about 17.1% more in this finite model. Treat that floor as a sensitivity result, since the scenarios were visible during refinement. The units do not map to Cloudflare prices, physical runners or an SLA. Use actual saturation, unresolved tool effects, oldest review and measured usage to choose a rollout. Repeat with independent production schedules before making a commitment.
