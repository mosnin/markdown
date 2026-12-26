import { useState, useRef } from 'react'
import { ModalForm, Field, Pager, Segments, Failure, Facts, Copy } from './parts'
import { useApp, api } from './use'
import { useSubmit, val } from './forms'
import { explain } from './client'
import { type Row, number, uniqueKey } from './types'
import { downloadBody } from './source-text'
import { checkPackage, seal, stable, fingerprint, maxBytes, type LibraryPackage } from '../shared/package'
import { nativePackage } from '../shared/native-package'

async function download(input: Row, progress: (text: string) => void) {
  const start = await api.write('library.transfer', { action: 'export', ...input })
  const pages: Row[][] = []
  let count = 0,
    after = 0,
    bytes = 0
  try {
    do {
      const r = await api.read('library.page', { id: start.id, after })
      const value = stable(r.page)
      if ((await fingerprint(value)) !== r.hash || !r.page.length || (r.after !== null && after >= r.after))
        throw Error('Page verification failed. Export the library again.')
      bytes += new TextEncoder().encode(value).byteLength
      if (bytes > maxBytes) throw Error('This selection is larger than 16 MiB. Export a smaller box.')
      count += r.page.length
      pages.push(r.page)
      progress('Copied ' + number(count) + ' of ' + number(start.header.count) + ' records')
      after = r.after
    } while (after !== null)
    const pack = await seal(start.header, pages)
    downloadBody(JSON.stringify(pack), 'poggle-library-' + pack.sha256.slice(0, 12) + '.json')
    return pack
  } finally {
    await api.write('library.transfer', { action: 'close', id: start.id }).catch(() => {})
  }
}
type Checked = { pack: LibraryPackage; report?: string }
async function read(file: File): Promise<Checked> {
  if (file.size > maxBytes + 65536) throw Error('Choose a JSON library up to 16 MiB.')
  let value
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()))
  } catch {
    throw Error('Choose a valid UTF-8 JSON file.')
  }
  if (value?.version === '1.0') {
    const r = await nativePackage(value)
    return {
      pack: r.pack,
      report:
        'Native 1.0 conversion · ' +
        number(r.inactive) +
        ' inactive or unfiled under inactive parents · ' +
        number(r.unsupported) +
        ' unsupported sources · ' +
        number(r.linksSkipped) +
        ' unsupported links omitted.',
    }
  }
  return { pack: await checkPackage(value) }
}

function Preview({ data }: { data: Checked }) {
  const [offset, change] = useState(0)
  const pack = data.pack,
    rows = pack.pages.flat()
  const sources = rows.filter((r) => r.kind === 'source')
  const size = 8,
    show = sources.slice(offset, offset + size)
  const titles = (kind: string) => number(rows.filter((r) => r.kind === kind).length)
  return (
    <div className="full transfer-preview">
      <Facts
        items={[
          ['Library', pack.header.name],
          [
            'Selection',
            titles('folder') +
              ' containers · ' +
              number(sources.length) +
              ' sources · ' +
              titles('link') +
              ' links · ' +
              titles('relation') +
              ' relationships',
          ],
          [
            'SHA-256',
            <div className="flex between">
              <code>{pack.sha256.slice(0, 20)}…</code>
              <Copy compact label="Copy package hash" value={pack.sha256} />
            </div>,
          ],
        ]}
      />
      {data.report && <p className="banner warning">{data.report} Review the active copies below.</p>}
      {sources.length > 0 && (
        <div className="preview-list">
          {show.map((s, i) => (
            <details key={offset + i} className="unfold">
              <summary>
                {String(s.title)} · {String(s.type?.kind || 'note')}
              </summary>
              <pre className="source-text wrapped">{String(s.body)}</pre>
            </details>
          ))}
          <Pager
            offset={offset}
            next={offset + size < sources.length ? offset + size : null}
            limit={size}
            count={show.length}
            change={change}
          />
        </div>
      )}
    </div>
  )
}
export function TransferDialog({ d }: { d: Row }) {
  const { catalog, go } = useApp(),
    { done } = useSubmit()
  const [mode, change] = useState('export'),
    importing = mode === 'import'
  const [pending, set] = useState(false),
    [progress, display] = useState('')
  const [checked, select] = useState<Checked>()
  const [problem, fail] = useState('')
  const ref = useRef({ prefix: uniqueKey(), draft: '' })
  const reading = useRef(0)
  const pick = async (file?: File) => {
    const key = ++reading.current
    select(undefined)
    fail('')
    if (!file) return
    set(true)
    try {
      const result = await read(file)
      if (key === reading.current) select(result)
    } catch (e) {
      fail(explain(e))
    } finally {
      set(false)
    }
  }
  const box = d.box
  return (
    <ModalForm
      title="Transfer library"
      wide
      disabled={pending || (importing && !checked)}
      action={importing ? 'Import as new project' : 'Download JSON'}
      busyLabel={importing ? 'Importing…' : 'Exporting…'}
      submit={async (f) => {
        set(true)
        try {
          if (!importing) {
            const pack = await download({ project: d.project, box: box?.id }, display)
            done(
              'Library exported',
              number(pack.header.count) + ' records · SHA-256 ' + pack.sha256.slice(0, 12),
            )
            return
          }
          if (!checked) throw Error('Choose a verified library first.')
          const {
            pack: { header, pages, sha256 },
          } = checked
          const name = val(f, 'name'),
            goal = val(f, 'goal')
          const draft = JSON.stringify([sha256, name, goal])
          if (ref.current.draft !== draft) ref.current = { draft, prefix: uniqueKey() }
          // One prefix per import attempt. Retrying after a dropped response
          // replays the same staging keys and, critically, the same commit.
          const { prefix } = ref.current
          const save = (key: string, args: Row) => api.write('library.transfer', args, prefix + '.' + key)
          const start = await save('start', { action: 'start', header, sha256, name, goal })
          for (const [step, page] of pages.entries()) {
            const r = await save('page-' + step, { action: 'stage', id: start.id, step, page })
            display('Checked ' + number(r.received) + ' of ' + number(header.count) + ' records')
          }
          display('Creating project and checking relationships…')
          const r = await save('commit', { action: 'import', id: start.id, sha256, confirm: 'new_project' })
          done('Library imported', number(r.sources) + ' sources in ' + name)
          go('library', undefined, { project: r.project })
        } finally {
          set(false)
          display('')
        }
      }}
    >
      <div className="full">
        <Segments
          label="Transfer direction"
          value={mode}
          change={(v) => {
            if (!pending) change(v)
          }}
          options={[
            ['export', 'Export'],
            ['import', 'Import'],
          ]}
        />
      </div>
      {importing ? (
        <>
          <p className="full muted">
            Use a Poggle library or a native 1.0 workspace export. Review the content locally before
            submitting. The checksum checks file integrity. Confirm who sent it separately.
          </p>
          <Field label="Library file" wide>
            <input
              type="file"
              disabled={pending}
              accept="application/json,.json"
              onChange={(e) => void pick(e.target.files?.[0])}
            />
          </Field>
          {problem && (
            <div className="full">
              <Failure message={problem} />
            </div>
          )}
          {checked && (
            <>
              <Preview data={checked} />
              <Field label="New project name" wide>
                <input
                  name="name"
                  key={checked.pack.sha256}
                  defaultValue={(checked.pack.header.name + ' copy').slice(0, 180)}
                  maxLength={180}
                  required
                />
              </Field>
              <Field label="Project goal" wide>
                <textarea name="goal" maxLength={4000} rows={2} required />
              </Field>
              <label className="check-line full">
                <input type="checkbox" required />I reviewed the selection and can share it with this
                workspace. Create a separate project with fresh IDs and no imported grants.
              </label>
            </>
          )}
        </>
      ) : (
        <>
          <Field label="Selection" wide>
            <input
              value={
                box ? catalog(d.project) + ' / ' + box.name : catalog(d.project) + ' · All shared sources'
              }
              readOnly
            />
          </Field>
          <p className="full muted">
            Includes the latest shared sources, folders and links within this {box ? 'box' : 'project'}.
            Excludes private notes, sessions, tasks, credentials, permissions, earlier revisions and
            decisions. Export up to 10,000 records and 16 MiB at once.
          </p>
          <p className="full muted">
            Keep the downloaded file in approved storage. It contains readable source text. You can import
            it into a new project from any workspace you administer.
          </p>
        </>
      )}
      {progress && (
        <div className="full muted" role="status">
          {progress}
        </div>
      )}
    </ModalForm>
  )
}
