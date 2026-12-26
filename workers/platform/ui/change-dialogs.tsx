import { editorText } from './source-text'
import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { useApp, useRead, useDebounce, api } from './use'
import { Button, Field, IconButton, ModalForm, Load, Pager, SearchBox, Subhead } from './parts'
import { SuiteChooser, useSubmit, val, NumberField } from './forms'
import { explain } from './client'
import { number, type Row } from './types'

export function RulesDialog({ current: r }: { current: Row }) {
  const [suite, set] = useState(r.suite || '')
  const { catalog } = useApp()
  const { send, done } = useSubmit()
  return (
    <ModalForm
      title="Note review rules"
      action="Save rules"
      description={catalog(r.project) + ' · Updated rules require a new proposal for any pending review.'}
      submit={async (f) => {
        const values = {
          protected: f.has('protected'),
          allowAgents: f.has('allowAgents'),
          approvals: Number(f.get('approvals')),
          suite: suite || null,
        }
        if (
          ((r.protected && !values.protected) ||
            (!r.allowAgents && values.allowAgents) ||
            r.approvals > values.approvals ||
            (r.suite && r.suite !== values.suite)) &&
          !confirm('Apply these changes to project note permissions and checks?')
        )
          return
        await send('change.rules', { project: r.project, expected: r.version, values })
        done('Note review rules saved')
      }}
    >
      <div className="full flex-column">
        <label className="check-line">
          <input type="checkbox" name="protected" defaultChecked={r.protected} />
          Require proposals for shared note revisions
        </label>
        <label className="check-line">
          <input type="checkbox" name="allowAgents" defaultChecked={r.allowAgents} />
          Allow proposals from authorized agents
        </label>
        <small>
          Agents need a separate proposal grant. Only people can review. Project owners and administrators
          can publish approved proposals.
        </small>
      </div>
      <NumberField label="Independent approvals" name="approvals" initial={r.approvals} min={1} max={5} />
      <SuiteChooser project={r.project} slug={suite} change={set} />
      {suite && (
        <p className="full muted">
          Each proposed source body is the input to every case. Use a text standard. A hold or failure
          blocks publication.
        </p>
      )}
    </ModalForm>
  )
}
const decisions: Record<string, [string, string, string]> = {
  comment: ['Add comment', 'Post comment', 'The project can read this comment.'],
  approve: [
    'Approve change',
    'Approve revision',
    'Confirm you reviewed every proposed revision and its checks.',
  ],
  return: [
    'Request changes',
    'Return to author',
    'Close this proposal. A revised proposal will need new approvals.',
  ],
  withdraw: [
    'Withdraw proposal',
    'Withdraw change',
    'Keep the review history and leave the shared notes unchanged.',
  ],
  promote: [
    'Publish change',
    'Publish revisions',
    'All reviewed notes will update together. Dependent tasks will reopen and active assignments will end.',
  ],
  undo: [
    'Propose undo',
    'Request reversal',
    'Restore the original content in a new proposal. Current review rules and checks apply.',
  ],
}
export function VoteDialog({ current, action }: { current: Row; action: string }) {
  const { go } = useApp(),
    { send, done } = useSubmit()
  const [title, label, help] = decisions[action]!
  return (
    <ModalForm
      title={title}
      action={label}
      description={help}
      submit={async (f) => {
        const result = await send('change.decide', {
          id: current.id,
          expected: current.version,
          digest: current.digest,
          action,
          reason: val(f, 'reason'),
        })
        done(
          (
            {
              approve: 'Approval recorded',
              comment: 'Comment added',
              return: 'Changes requested',
              withdraw: 'Proposal withdrawn',
              promote: 'Revisions published',
              undo: 'Reversal proposed',
            } as Row
          )[action],
          result.affected ? number(result.affected) + ' tasks reopened' : undefined,
        )
        if (action === 'undo') go('change', result.id, { project: current.project })
      }}
    >
      <div className="full flex-column">
        <b>{current.title}</b>
        <small>
          {current.items.length} {current.items.length === 1 ? 'note' : 'notes'} · Review v{current.version}{' '}
          · {current.digest.slice(0, 12)}
        </small>
      </div>
      <Field wide label={action === 'comment' ? 'Comment' : 'Reason'}>
        <textarea name="reason" required rows={4} maxLength={4000} />
      </Field>
    </ModalForm>
  )
}
type Entry = { head: Row; candidate: Row }
function AddNote({
  project,
  selected,
  select,
}: {
  project: string
  selected: Entry[]
  select: (n: Row) => void
}) {
  const [q, set] = useState(''),
    [offset, page] = useState(0)
  const list = useRead('notes', { project, q: useDebounce(q), limit: 6, offset })
  const [busy, wait] = useState(false),
    [message, warn] = useState('')
  return (
    <div className="full picker-menu">
      <SearchBox
        value={q}
        set={(v) => {
          page(0)
          set(v.slice(0, 128))
        }}
        placeholder="Find project notes"
      />
      <Load data={list}>
        {(rows) => (
          <>
            {rows.items.map((n: Row) => (
              <Button
                key={n.id}
                disabled={busy || selected.some((x) => x.head.id === n.id)}
                variant="ghost"
                onClick={async () => {
                  wait(true)
                  warn('')
                  try {
                    const head = await api.read<Row>('note', { id: n.id })
                    if (head.project !== project || head.version !== n.version)
                      throw Error('This note changed. Reload the list.')
                    select(head)
                  } catch (e) {
                    warn(explain(e))
                    wait(false)
                  }
                }}
              >
                <span className="truncate">{n.title}</span> · v{n.version}
              </Button>
            ))}
            {!rows.items.length && <small>No matching project notes</small>}
            <Pager offset={offset} change={page} next={rows.next} limit={6} count={rows.items.length} />
          </>
        )}
      </Load>
      {message && (
        <p className="error" role="alert">
          {message}
        </p>
      )}
    </div>
  )
}
export function ProposalDialog({ data }: { data: Row }) {
  const { go, catalog } = useApp(),
    { send, done } = useSubmit()
  const first: Entry = { head: data.head, candidate: data.candidate }
  const [entries, set] = useState<Entry[]>([first])
  const [more, show] = useState(false)
  const { project, rules } = first.head
  return (
    <ModalForm
      wide
      title="Propose change"
      action="Request review"
      description={
        catalog(project) +
        ' · ' +
        rules.approvals +
        (rules.approvals === 1 ? ' independent approval' : ' independent approvals') +
        (rules.suite ? ' · ' + rules.suite : '')
      }
      submit={async (f) => {
        const changes = entries.map(({ head, candidate }) => ({
          note: head.id,
          base: head.version,
          title: val(f, 'title-' + head.id),
          body: head.filename
            ? editorText(f.get('body-' + head.id), candidate.body)
            : val(f, 'body-' + head.id),
          source: val(f, 'source-' + head.id) || null,
        }))
        const r = await send('change.propose', {
          project,
          title: val(f, 'title'),
          reason: val(f, 'reason'),
          changes,
        })
        done(
          'Review requested',
          r.checks.some((x: Row) => x.verdict !== 'pass') ? 'A required check did not pass.' : undefined,
        )
        go('change', r.id, { project })
      }}
    >
      <Field wide label="Change title">
        <input name="title" maxLength={180} required placeholder="Summarize this change" />
      </Field>
      <Field wide label="Reason">
        <textarea
          name="reason"
          maxLength={4000}
          rows={2}
          required
          placeholder="What should reviewers check?"
        />
      </Field>
      {entries.map(({ head, candidate }, i) => (
        <div key={head.id} className="full flex-column proposal-editor">
          <Subhead title={head.title + ' · v' + head.version}>
            {i > 0 && (
              <IconButton
                label={'Remove ' + head.title}
                icon={X}
                onClick={() => set((xs) => xs.filter((x) => x.head.id !== head.id))}
              />
            )}
          </Subhead>
          <Field label="Note title">
            <input name={'title-' + head.id} defaultValue={candidate.title} required maxLength={180} />
          </Field>
          <Field label="Proposed content">
            <textarea
              className="mono"
              name={'body-' + head.id}
              defaultValue={candidate.body}
              required
              maxLength={50000}
              rows={8}
            />
          </Field>
          <Field label="Source URN (optional)">
            <input
              name={'source-' + head.id}
              defaultValue={candidate.source || ''}
              placeholder="urn:admetos:…"
              maxLength={256}
              spellCheck={false}
            />
          </Field>
        </div>
      ))}
      <div className="full">
        <Button icon={more ? X : Plus} small disabled={entries.length >= 12} onClick={() => show(!more)}>
          {more ? 'Close list' : 'Add another note'}
        </Button>
      </div>
      {more && (
        <AddNote
          project={project}
          selected={entries}
          select={(n) => {
            set((xs) => [...xs, { head: n, candidate: n }])
            show(false)
          }}
        />
      )}
    </ModalForm>
  )
}
