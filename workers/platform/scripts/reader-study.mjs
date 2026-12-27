// This script has no network adapter. --requests prints the exact, synthetic
// provider payloads. Score locally with --score <responses.json> after a
// trial. Omit both flags to exercise selection and source checks offline.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  readLines,
  readReply,
  readerRequest,
  readingUsage,
  readerBudget,
  readerModel,
} from '../shared/reading.ts'

const calibration = [
  [
    'Who accepted final delivery of Elm 18?',
    ['Tara accepted final delivery of Elm 18.'],
    [
      'Tara is scheduled to receive Elm 18.',
      'Elm 18 was not received by Tony.',
      'Kim accepted final delivery of Elm 81.',
    ],
  ],
  [
    'Which zone had a confirmed outage at 04:00 UTC?',
    ['A confirmed outage affected zone A at 04:00 UTC.'],
    [
      'At 04:00 UTC zone C reported no outage.',
      'At 04:00 UTC zone B conducted an outage drill.',
      'Zone A reported an outage yesterday at 16:00 UTC.',
    ],
  ],
  [
    'What price was approved for the annual Orbit license?',
    [],
    [
      'Orbit annual plan proposed at $28,000.',
      'Has an annual Orbit price of $28,000 been approved?',
      'Final approval for Orbit monthly pricing at $2,000.',
    ],
  ],
  [
    'List both products with a published French manual.',
    ['Rill has a published French manual.', 'A French manual for Surge is available publicly.'],
    [
      'A French manual for Bay is still in editing.',
      'Rill now includes a German manual.',
      'No French manual has been released for Solo.',
    ],
  ],
  [
    'What is the June 2026 final value of the Cedar margin?',
    ['June 2026 final Cedar margin was 11%.'],
    [
      'Cedar margin 11% in June 2025.',
      'June 2026 preliminary Cedar margin 14%.',
      'June 2026 final Cedarwood margin 9%.',
    ],
  ],
  [
    'Where is the countersigned Larch contract stored?',
    [],
    [
      'The Larch contract draft is stored in Raven.',
      'The countersigned Birch contract is stored in Raven.',
      'Raven contains the Larch invoice.',
    ],
  ],
  [
    'Which alarms were still open at the end of sprint 14?',
    ['Alarm 1001 remained open at sprint 14 close.', 'At sprint 14 close, alarm 1009 was still open.'],
    [
      'Alarm 1009 was closed in sprint 15.',
      'Alarm 1010 closed before the end of sprint 14.',
      'At sprint 13 close alarm 1002 remained open.',
    ],
  ],
  [
    'Who is the primary contact for Zürich returns?',
    ['Zürich returns primary contact is Iña.'],
    [
      'Zürich returns backup contact is Saul.',
      'Zürich sales primary contact is Rui.',
      'Primary contact for Berlin returns is Iña.',
    ],
  ],
  [
    'Which meeting authorized new hires for Dock 4?',
    [],
    [
      'Dock 4 headcount decision deferred at the Monday meeting.',
      'New hires for Dock 5 were authorized on Friday.',
      'Dock 4 meeting room booked to discuss new hires.',
    ],
  ],
  [
    'What were the certified results for batch AB-70?',
    ['Batch AB-70 certified mass is 83 g.', 'Batch AB-70 certified pH is 5.7.'],
    [
      'Estimated mass for AB-70 is 78 g.',
      'Batch AB-700 certified pH is 6.5.',
      'Estimate for AB-70 certified by the foreman remains provisional.',
    ],
  ],
  [
    '¿Quién confirmó el pago de Vega 21?',
    ['Eva confirmó el pago de Vega 21.'],
    [
      'Luis confirmó el pago de Vega 12.',
      'Jorge propuso el pago de Vega 21.',
      '¿Alguien confirmó el pago de Vega 21?',
    ],
  ],
  [
    'Which exhibits have completed curatorial review?',
    ['Moon completed curatorial review.', 'Water completed curatorial review.'],
    [
      'Sun is pending curatorial review.',
      'Light completed technical review.',
      'Grass is awaiting both reviews.',
    ],
  ],
]
const validation = [
  [
    'Which road reopened for buses on Thursday?',
    ['Buses resumed service on Elm Lane on Thursday.'],
    [
      'Rail freight restarted on Thursday.',
      'Elm Lane reopened for cars on Wednesday.',
      'Bus routes on Birch may reopen on Thursday.',
    ],
  ],
  [
    'Who paid for both printers?',
    [],
    ['Pierre paid for printer one.', 'Nora paid for printer two.', 'Sandy ordered both printers.'],
  ],
  [
    'How many Calyx members currently have an active pass?',
    ['Calyx has 941 active pass holders today.'],
    [
      'The 941 Calyx signups last season included guests.',
      'Calyx has 204 inactive passes.',
      'Calyx expects 950 active passes next season.',
    ],
  ],
  [
    'Which proposals received a final vote of 6–1?',
    ['Motion Pine passed 6–1 in the final vote.', 'Motion Daisy final vote was six in favor, one opposed.'],
    [
      'Motion Daisy preliminary vote was 6–1.',
      'Motion Oak final tally was 6–0.',
      'Pine passed by a wide margin.',
    ],
  ],
  [
    'What figure was published for room 725 energy use last winter?',
    [],
    [
      'Room 752 used 10 kWh last winter.',
      'Room 725 has an unpublished winter estimate.',
      'Room 725 recorded 15 kWh this spring.',
    ],
  ],
  [
    'Which country signed the Nile accord last?',
    ['Malawi was the last country to sign the Nile accord.'],
    [
      'Malawi signed the Nile accord.',
      'Nile accord signed by six countries.',
      'Chad was the last to receive the Nile accord.',
    ],
  ],
  [
    'Welcher Zug fährt um 17 Uhr in Köln ab?',
    ['Der Zug R8 fährt um 17 Uhr in Köln ab.'],
    [
      'In Köln kommt R5 um 17 Uhr an.',
      'R8 fährt um 17 Uhr in Berlin ab.',
      'Zug R9 fährt um 18 Uhr in Köln ab.',
    ],
  ],
  [
    'Where will the overnight team work in May?',
    [],
    [
      'The day team will work in the lab in May.',
      'Night crew location for May is undecided.',
      'In April the overnight team worked in Block C.',
    ],
  ],
  [
    'Which items in order MR-4 failed inspection?',
    ['MR-4 bolt failed inspection.', 'MR-4 hinge did not pass inspection.'],
    [
      'MR-4 handle passed inspection.',
      'MR-44 bolt failed inspection.',
      'A hinge in MR-4 might fail inspection.',
    ],
  ],
  [
    'What is the effective date of standard XA-9 version 2?',
    ['XA-9 v2 takes effect 1 July 2028.'],
    [
      'XA-9 version 2 was issued on 6 May 2028.',
      'XA-9 version 1 became effective 1 July 2026.',
      'XA-9 version 2 will be reviewed after 1 July 2029.',
    ],
  ],
  [
    'Which vendor has a signed contract for event lighting?',
    [],
    [
      'Moonlight signed for event catering.',
      'Sol sent a draft for event lighting.',
      'Sol has a scheduled lighting demonstration.',
    ],
  ],
  [
    'Which two shipments arrived after noon on June 8?',
    ['North shipment arrived at 13:15 on June 8.', 'West shipment arrived June 8 at 3 pm.'],
    [
      'Central shipment arrived at noon on June 8.',
      'North shipment was booked on June 8.',
      'South shipment arrived at 3 am on June 8.',
    ],
  ],
  [
    'What was the final ruling in appeal 08?',
    ['Appeal 08 was dismissed by final order.'],
    [
      'Appeal 80 was allowed by final order.',
      'Counsel recommends approving appeal 08.',
      'Appeal 08 was heard last week.',
    ],
  ],
  [
    'What field name is required for the Proceeds CSV import?',
    ['The Proceeds CSV requires a column named NetUsd.'],
    [
      'The Proceeds CSV can include TaxUsd.',
      'Report export requires NetUsd.',
      'NetUsd was removed from the Refunded CSV.',
    ],
  ],
  [
    'Who has been elected chair of the orchestra board?',
    [],
    [
      'The orchestra board will vote in March.',
      'Mara was nominated for orchestra board chair.',
      'Kai was elected chair of the school board.',
    ],
  ],
  [
    'Which farms delivered certified organic wheat in March?',
    [
      'Green delivered certified organic wheat in March.',
      'Reed delivered certified organic wheat in March.',
    ],
    [
      'Dawn delivered organic oats in March.',
      'Reed delivered certified wheat in January.',
      'Brook delivered uncertified wheat in March.',
    ],
  ],
]
const blind = process.argv.includes('--validation')
const tasks = blind ? validation : calibration
let seed = blind ? 9183 : 17
const next = (n) => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n
const trials = []
for (const [item, [question, yes, no]] of tasks.entries()) {
  for (let arrangement = 0; arrangement < (blind ? 3 : 4); arrangement++) {
    const lines = [...yes, ...no]
    while (lines.length < (blind ? [12, 24, 64] : [8, 16, 32, 48])[arrangement]) {
      lines.push(`Warehouse ${lines.length} count ${next(500)} filed by reviewer ${next(150)}.`)
    }
    for (let i = lines.length - 1; i > 0; i--) {
      const k = next(i + 1)
      ;[lines[k], lines[i]] = [lines[i], lines[k]]
    }
    const documents = Array.from({ length: arrangement + 1 }, (_, i) => ({
      id: 'doc' + i,
      version: 1,
      digest: 'fixture',
      body: lines.filter((_, j) => j % (arrangement + 1) === i).join('\r\n'),
    }))
    const input = readLines({ v: 1, question, limit: 3 }, documents)
    const expected = input.records.flatMap((p, j) => (yes.includes(p.text) ? [j + 1] : []))
    trials.push({ item, arrangement, input, expected, documents })
  }
}
const [mode, file] = process.argv.slice(2)
if (mode === '--requests') console.log(JSON.stringify(trials.map((t) => readerRequest(t.input))))
else {
  const scoring = mode === '--score'
  const answers = scoring ? JSON.parse(readFileSync(file, 'utf8')) : null
  if (scoring) assert.equal(answers.length, trials.length)
  const stats = {
    n: 0,
    correct: 0,
    positive: 0,
    negative: 0,
    correctPositive: 0,
    correctNegative: 0,
    acceptedLines: 0,
    exactCitations: 0,
    falseSelections: 0,
    missed: 0,
    malformed: 0,
    timeout: 0,
    input: 0,
    output: 0,
    micros: 0,
    misses: [],
  }
  const times = []
  for (const [i, { expected, input, documents }] of trials.entries()) {
    stats.n++
    stats[expected.length ? 'positive' : 'negative']++
    const r = answers?.[i]
    const answer = r?.reply ?? {
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ ids: expected }) } }],
    }
    const usage = readingUsage(answer)
    if (scoring) {
      times.push(r.ms)
      if (usage) for (const k of ['input', 'output', 'micros']) stats[k] += usage[k]
    }
    let got = [],
      problem = null
    try {
      if (scoring && (!usage || !r.reply)) throw Error('usage')
      const { passages } = readReply(input, answer)
      for (const p of passages) {
        const d = documents.find((d) => d.id === p.id)
        assert.equal(p.version, d.version)
        assert.equal(d.body.slice(p.start, p.end), p.text)
        assert.equal(d.body.split('\r\n')[p.line - 1], p.text)
        stats.exactCitations++
      }
      got = passages.map((p) => p.record)
    } catch (e) {
      if (e.code === 'ERR_ASSERTION') throw e
      if (e.code !== 'reader_no_match') {
        stats.malformed++
        problem = e.code ?? 'unavailable'
      }
    }
    // Wall clock in a remote trial includes the API transport.
    if (r?.ms >= readerBudget.ms) {
      stats.timeout++
      problem = 'timeout'
    }
    stats.acceptedLines += got.length
    stats.falseSelections += got.filter((k) => !expected.includes(k)).length
    stats.missed += expected.filter((k) => !got.includes(k)).length
    if (!problem && expected.join() === got.join()) {
      stats.correct++
      stats[expected.length ? 'correctPositive' : 'correctNegative']++
    } else stats.misses.push({ i, expected, got, problem })
  }
  times.sort((a, b) => a - b)
  const pct = (p) => times[Math.ceil(p * times.length) - 1]
  console.log(
    JSON.stringify({
      dataset: blind ? 'validation' : 'calibration',
      mode: scoring ? 'scored-replies' : 'offline-oracle',
      model: readerModel,
      ...stats,
      p50: pct(0.5),
      p95: pct(0.95),
      max: pct(1),
    }),
  )
  if (!scoring) assert.equal(stats.correct, trials.length)
}
