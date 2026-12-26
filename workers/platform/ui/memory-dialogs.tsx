import { useState } from 'react'
import { ArrowUpRight, Search } from 'lucide-react'
import { Button, Empty, Field, Load, ModalForm, ModalFrame, When } from './parts'
import { useApp, useRead } from './use'
import { val, amount, useSubmit } from './forms'
import { capitalize, managed, type Row } from './types'

export function HistoryPolicy({ project }: { project: string }) {
  const result = useRead('memory.policy', { project }, false)
  if (!result.data)
    return (
      <ModalFrame title="History settings">
        <Load data={result}>{() => null}</Load>
      </ModalFrame>
    )
  return <Policy current={result.data} />
}
function Policy({ current: r }: { current: Row }) {
  const { send, done } = useSubmit()
  const { catalog } = useApp()
  const [mode, set] = useState(r.mode)
  return (
    <ModalForm
      title="History settings"
      description={catalog(r.project)}
      action="Save settings"
      disabled={!r.manage}
      submit={async (f) => {
        await send('memory.rules', {
          project: r.project,
          mode,
          days: amount(f, 'days'),
          expected: r.version,
        })
        done('History settings saved')
      }}
    >
      <Field
        label="What workers may share"
        wide
        hint="Project readers include connected agents. Poggle only receives entries a worker explicitly shares."
      >
        <select name="mode" value={mode} onChange={(e) => set(e.target.value)}>
          <option value="off">Off</option>
          <option value="decisions">Summaries and file notes</option>
          <option value="excerpts">Summaries, file notes and selected excerpts</option>
        </select>
      </Field>
      <Field
        label="Keep new entries for (days)"
        wide
        hint="Choose 1–30 days. Existing entries keep their expiry, even if sharing is turned off."
      >
        <input name="days" type="number" min={1} max={30} required defaultValue={r.days} />
      </Field>
      {mode === 'excerpts' && (
        <label className="check-line full">
          <input type="checkbox" required />I have permission to share selected visible messages with this
          project.
        </label>
      )}
    </ModalForm>
  )
}

export function EntryDialog({ r }: { r: Row }) {
  const { send, done } = useSubmit()
  const { catalog } = useApp()
  const [kind, choose] = useState('decision')
  const excerpt = kind.endsWith('_excerpt')
  return (
    <ModalForm
      title="Add session entry"
      description={
        catalog(r.project) + ' · Shared for ' + r.policy.days + (r.policy.days === 1 ? ' day' : ' days')
      }
      action="Share entry"
      submit={async (f) => {
        const files = String(f.get('files') ?? '')
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)
        if (files.length > 8) throw new Error('Link up to eight paths.')
        const entry = { kind, text: val(f, 'text'), ...(files.length ? { files } : {}) }
        const saved = await send('session.record', {
          session: r.session,
          expected: r.cursor,
          policy: r.policy.version,
          share: true,
          entries: [entry],
        })
        done(
          'Entry shared',
          saved.scrubbed ? 'Poggle redacted sensitive text. Review the saved entry.' : undefined,
        )
      }}
    >
      <Field label="Entry type" wide>
        <select name="kind" value={kind} onChange={(e) => choose(e.target.value)}>
          {[
            'decision',
            'blocker',
            'question',
            'note',
            'summary',
            ...(r.policy.mode === 'excerpts' ? ['user_excerpt', 'assistant_excerpt'] : []),
          ].map((s) => (
            <option key={s} value={s}>
              {capitalize(s.replaceAll('_', ' '))}
            </option>
          ))}
        </select>
      </Field>
      <Field
        label={excerpt ? 'Selected visible excerpt' : 'Summary'}
        wide
        hint="Leave out credentials, private reasoning and raw tool output."
      >
        <textarea name="text" required rows={5} maxLength={4000} />
      </Field>
      {!excerpt && kind !== 'summary' && (
        <Field
          label="Files or folders"
          wide
          hint="Optional. One repository-relative path per line, up to eight."
        >
          <textarea name="files" rows={2} maxLength={2408} placeholder="src/billing/invoice.ts" />
        </Field>
      )}
      <label className="check-line full">
        <input type="checkbox" name="share" required />
        This selection can be shared with project members and connected agents.
      </label>
    </ModalForm>
  )
}

export function EraseDialog({ r }: { r: Row }) {
  const { send, done } = useSubmit()
  return (
    <ModalForm
      title="Erase session history?"
      description="This permanently removes the shared entries and file references and closes this session log. Task checkpoints, verification records and audit events stay available."
      action="Erase history"
      danger
      submit={async () => {
        await send('session.erase', { session: r.session, expected: r.cursor, confirm: 'erase' })
        done('Session history erased')
      }}
    >
      <label className="check-line full">
        <input type="checkbox" required />
        Erase all {r.count} shared {r.count === 1 ? 'entry' : 'entries'} from this session.
      </label>
    </ModalForm>
  )
}

export function RecallDialog({ current }: { current: Row }) {
  const { ws, open } = useApp()
  const [project, select] = useState<string>(current.project || ws.projects[0]?.id || '')
  const [path, edit] = useState<string>(current.path || '')
  const [search, find] = useState<string>(current.path || '')
  const can = managed(
    ws.projects.find((p) => p.id === project),
    ws.actor,
  )
  return (
    <ModalFrame
      title="Find by file"
      description="Look up the latest shared decisions, questions, notes and blockers for a file or folder."
    >
      <form
        className="modal-fields"
        onSubmit={(e) => {
          e.preventDefault()
          find(path.trim())
        }}
      >
        <Field label="Project" wide>
          <select
            value={project}
            onChange={(e) => {
              select(e.target.value)
              find('')
            }}
            required
          >
            {ws.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Repository path" wide>
          <input
            value={path}
            onChange={(e) => {
              edit(e.target.value)
              find('')
            }}
            placeholder="src/billing/invoice.ts"
            required
            maxLength={300}
          />
        </Field>
        <div className="flex full between wrap">
          {can ? (
            <Button variant="ghost" onClick={() => open('historyPolicy', { project })}>
              History settings
            </Button>
          ) : (
            <span />
          )}
          <Button type="submit" icon={Search} variant="primary" disabled={!project || !path.trim()}>
            Find entries
          </Button>
        </div>
        {search && project && <Matches project={project} path={search} />}
      </form>
    </ModalFrame>
  )
}
function Matches({ project, path }: { project: string; path: string }) {
  const { go } = useApp()
  const data = useRead('file.notes', { project, path, budget: 8192 })
  return (
    <div className="full" aria-live="polite">
      <Load data={data}>
        {(r) =>
          r.items.length ? (
            r.items.map((x: Row) => (
              <div className="session-message" key={x.session + x.seq}>
                <div className="flex wrap">
                  <b>{capitalize(x.kind)}</b>
                  <small>
                    {x.by} · <When at={Date.parse(x.at)} />
                  </small>
                  <Button
                    small
                    icon={ArrowUpRight}
                    variant="ghost"
                    onClick={() => go('transcript', x.session, { project, around: String(x.seq) })}
                  >
                    Open entry
                  </Button>
                </div>
                <p className="prose">{x.text}</p>
              </div>
            ))
          ) : (
            <Empty
              compact
              title="No shared file entries"
              description="Check the project and path. Entries may have expired."
            />
          )
        }
      </Load>
    </div>
  )
}
