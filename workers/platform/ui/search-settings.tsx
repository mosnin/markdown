import { useState } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { amount, useSubmit } from './forms'
import { useApp, useRead } from './use'
import { type Row, number, managed } from './types'
import { Block, Button, Empty, Facts, Field, Load, ModalForm, Select, When } from './parts'

export function ProjectPreferences() {
  const { ws, project, route, go } = useApp()
  const [selected, choose] = useState(route.params.scope || project?.id || '')
  const p = ws.projects.find((p) => p.id === selected) ?? ws.projects[0]
  if (!p)
    return (
      <Empty
        title="Create a project first"
        description="Each project has separate history and search settings."
      >
        <Button onClick={() => go('projects')}>Projects</Button>
      </Empty>
    )
  return (
    <div className="settings-sections">
      <div className="flex between wrap">
        <Select
          label="Context project"
          value={p.id}
          change={choose}
          options={ws.projects.map((p) => [p.id, p.name])}
        />
        <Button icon={ArrowUpRight} onClick={() => go('find', undefined, { project: p.id })}>
          Project search
        </Button>
      </div>
      <Preferences key={p.id} project={p.id} />
    </div>
  )
}

function Preferences({ project }: { project: string }) {
  const { ws, open } = useApp()
  const history = useRead('memory.policy', { project }),
    status = useRead('search.status', { project })
  return (
    <>
      <Load data={history}>
        {(r) => (
          <Block
            title="Session history"
            description="People and agents can share selected entries. Poggle never records whole chats automatically."
          >
            <Facts
              items={[
                [
                  'Sharing',
                  r.mode === 'off'
                    ? 'Off'
                    : r.mode === 'decisions'
                      ? 'Summaries and file notes'
                      : 'Summaries, file notes and selected excerpts',
                ],
                [
                  'Retention',
                  r.mode === 'off' ? 'No new entries' : r.days + (r.days === 1 ? ' day' : ' days'),
                ],
                ['Audience', 'Project members and connected readers'],
              ]}
            />
            <div className="flex wrap">
              {managed(
                ws.projects.find((p) => p.id === project),
                ws.actor,
              ) && <Button onClick={() => open('historyPolicy', { project })}>History settings</Button>}
              <Button onClick={() => open('recall', { project })}>Find by file</Button>
            </div>
          </Block>
        )}
      </Load>
      <Load data={status}>
        {(r) => (
          <Block
            title="Project search"
            description="Text search runs inside the workspace. Meaning search can also match notes that use different wording."
          >
            <Facts
              items={[
                ['Text index', r.backfill ? 'Catching up' : 'Current'],
                [
                  'Meaning search',
                  r.enabled
                    ? r.retrying
                      ? 'Retrying'
                      : r.indexed >= Math.min(r.notes, r.capacity)
                        ? 'On'
                        : r.usage?.remaining === 0
                          ? 'Daily limit reached'
                          : 'Indexing'
                    : 'Off',
                ],
                ['Notes indexed by meaning', number(r.indexed) + ' of ' + number(r.notes)],
                ['Connected agents', r.agents ? 'Meaning and text' : 'Text only'],
                ...(r.enabled && r.manager
                  ? ([
                      [
                        'Inputs today',
                        number(r.usage.queries + r.usage.documents) + ' of ' + number(r.max),
                      ],
                    ] as [string, React.ReactNode][])
                  : []),
              ]}
            />
            <div className="flex wrap">
              {r.manager && <Button onClick={() => open('meaningSettings', { r })}>Search settings</Button>}
              <Button onClick={status.reload}>Refresh status</Button>
            </div>
            {r.enabled && r.manager && (
              <details className="unfold input-summary">
                <summary>Daily usage and indexing</summary>
                <Facts
                  items={[
                    ['Query inputs', number(r.usage.queries)],
                    ['Note inputs', number(r.usage.documents)],
                    ['Provider errors', number(r.usage.errors)],
                    ['Available today', number(r.usage.remaining)],
                    ['Daily reset', <When full at={r.usage.resets} />],
                    ['Last indexed', r.updated ? <When full at={r.updated} /> : 'Waiting for indexing'],
                  ]}
                />
                <p>
                  One note or uncached query uses one input, including failed attempts. Every project draws
                  from the same workspace allowance of 5,000 inputs per UTC day.
                </p>
              </details>
            )}
          </Block>
        )}
      </Load>
    </>
  )
}
export function MeaningSettings({ current: r }: { current: Row }) {
  const [on, set] = useState<boolean>(r.enabled)
  const { catalog } = useApp()
  const { send, done } = useSubmit()
  return (
    <ModalForm
      title="Search settings"
      description={catalog(r.project)}
      action="Save settings"
      submit={async (f) => {
        await send('search.configure', {
          project: r.project,
          expected: r.version,
          enabled: on,
          agents: on && !!f.get('agents'),
          consent: on && !!f.get('consent'),
          max: on ? amount(f, 'max') : r.max,
        })
        done(
          'Search settings saved',
          on ? 'Indexing runs in the background.' : 'Meaning search is off and its index has been removed.',
        )
      }}
    >
      <label className="check-line full">
        <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} />
        Enable meaning search
      </label>
      <p className="muted full">
        Cloudflare Workers AI receives explicit meaning queries and up to 1,200 characters from the start of
        each shared note, including its title. Poggle indexes up to {number(r.capacity)} recent notes.
        Private notes, tasks and session entries are excluded.
      </p>
      {on ? (
        <>
          <Field
            label="Daily input limit"
            wide
            hint="One note or uncached query uses one input, including failed attempts. The workspace shares an upper limit of 5,000 per UTC day. Provider charges may apply."
          >
            <input type="number" name="max" min={1} max={5000} defaultValue={r.max} required />
          </Field>
          <label className="check-line full">
            <input type="checkbox" name="agents" defaultChecked={r.agents} />
            Allow connected project agents to run meaning searches
          </label>
          <label className="check-line full">
            <input type="checkbox" name="consent" required />I authorize this processing for existing and
            future shared notes in this project.
          </label>
          <small className="full">Model · {r.model}</small>
        </>
      ) : (
        <p className="muted full">
          Turning it off removes the stored vectors and stops new model requests. Text search stays
          available.
        </p>
      )}
    </ModalForm>
  )
}
