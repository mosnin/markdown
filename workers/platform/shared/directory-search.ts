// An exact command, path ID or title comes before incidental words in
// supporting materials. Equal scores keep the original directory order.
export const terms = (q: string) => q.toLowerCase().trim().split(/\s+/u).filter(Boolean)
export function rank(
  key: string,
  title: string,
  role: string | undefined,
  words: string[],
  match = '',
  skills?: readonly string[],
) {
  const phrase = words.join(' ')
  const name = title.toLowerCase()
  if (key.toLowerCase() === phrase) return 1000
  if (name === phrase) return 900
  // A skill can be named verbatim in a product title or search alias.
  // Prefer an actual skill reference and keep its primary job first.
  if (words.length === 1 && skills?.includes(phrase)) return skills[0] === phrase ? 850 : 800
  const who = role?.toLowerCase() ?? ''
  return (
    (name.startsWith(phrase)
      ? 600
      : name.includes(phrase)
        ? 500
        : match && (' ' + match + ' ').includes(' ' + phrase + ' ')
          ? 150
          : 0) +
    words.reduce(
      (sum, w) => sum + (name.includes(w) ? 4 : who.includes(w) ? 2 : match.includes(w) ? 1 : 0),
      0,
    )
  )
}

// Domain language people use before they know a product command. A matching
// term improves discovery only. It does not turn a path into an available tool.
export const aliases: Record<string, string> = {
  delegate: 'create project manage start tasks plan assign jobs autonomous agents team budget claim report',
  submitchecked:
    'submission reports attached signed evidence verify each report post commit faster separate read reports_unavailable reportMany latency',
  mixfleet:
    'fleet-coverage check-fleet specialist specialists multiple skills groups share backup staffing outage loss profile fingerprint first batch preview',
  fleet: 'recover executor recovery restart crash leases parallel workers concurrency slots queue retry',
  supervise: 'pause stop approvals instructions intervene tool call session heartbeat',
  repeat: 'automation schedule triggers recurrence recurring time jobs',
  capacity:
    'capacity deadlines reviewers staffing wait slot slots shifts schedule handoff load busy workload budget estimate timing launch forecast rehearsal',
  join: 'execution workflow completed status check delivery results',
  calculate: 'processors calculations built in sum count reduce',
  resume: 'private library personal notes archive return session',
  write: 'new document create note private sharing links',
  retrieve: 'search hybrid vector find file history memory transcript prior decisions',
  dictate: 'speech voice microphone audio recording transcription',
  protect: 'reopen revise task requirements edit cancel affected changes impact',
  restore: 'import restore upload migration transfer backup folders',
  exit: 'download export backup files',
  publish: 'draft approvals edit diff merge branch undo revert',
  operate: 'canary release promote rollout roll back rollback metrics',
  selectevidence:
    'reader hosted quotes quote quotation quotations reading citation citations passages select cloudflare inference glm',
  score: 'rubric grade graded scoring weighted pinned criteria gates agent core evidence export replay',
  review: 'decision approval accept reject quality reviewer evidence return',
  grade: 'test check verify grade pass fail expected suite output cases',
  witness: 'blind worker independent reproduce grader verification',
  replay: 'recompute compare outputs calculation replay',
  trace: 'graph dependency dependencies downstream upstream impact prerequisites',
  deliveries:
    'deliverables multiple selected selection batch signoff check-deliveries export-deliveries verify-deliveries recheck-deliveries inspect-deliveries shared prerequisites review bundle',
  capture: 'save archive download export results proof history receipts',
  revisit: 'verify archive offline live recheck signature file output extract',
  attest: 'external effects verify observation source condition',
  discover: 'search map navigation features capability commands directory skills browse',
  registration:
    'check-manifest service registration client operator admetos declaration public pin fingerprint review installation',
  gateway: 'shared team mcp server scopes connect approval policy',
  notify: 'events subscriber delivery notifications stream receivers',
  compare:
    'source records products graph integration admetos operate stored scalar glove fabric1 symbolic orbit heat ray cadre',
  reviewplan:
    'cross product read plan reads inspect-sources fingerprint pin source budget quote metadata checked definitions before dispatch',
  oneread: 'read product field conditional comparison direct',
  projected: 'neo4j database graph snapshot projection',
  govern:
    'workspace switch settings preferences profile appearance notifications sound sounds theme density customize limits cost usage',
  workspacehealth:
    'workspace health poggle health admetos dashboard manager costs administrator products usage report collection results operational signals',
  reconcile:
    'telemetry receipts collection comparison missing history delays delivery mismatch offline signature monitoring gaps integrity',
  confirmrunner:
    'runner verification check access key pin challenge grant host identity connection proof receipt before dispatch',
  enroll:
    'accounts service access registration install permissions auth authentication grants login sign in connect agents mcp token',
  checkscope: 'events publish read scope service authorization',
  respond: 'errors outages retries missing reply health monitoring telemetry observability',
  triage:
    'alerts threshold incident breach notifications recovery latency errors backlog acknowledge resolve',
}
export function jobText(id: string) {
  return aliases[id] ?? ''
}
