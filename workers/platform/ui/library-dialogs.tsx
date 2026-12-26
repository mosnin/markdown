import { useRef, useState } from 'react'
import { ChevronRight, Box, Folder } from 'lucide-react'
import {
  sourceKinds,
  sourceLabel,
  formatsFor,
  profileKinds,
  formatForFilename,
  validFilename,
  maxSourceSize,
  type SourceKind,
} from '../shared/library'
import { useSubmit, val, SourceField } from './forms'
import { ModalForm, Field, Load, Pager, SearchBox, Failure } from './parts'
import { useApp, useRead, useDebounce } from './use'
import { capitalize, type Row } from './types'
import { Trail } from './library'
import { editorText } from './source-text'
function Destination({
  project,
  value,
  change,
  exclude,
}: {
  project: string
  value?: string
  change: (id?: string) => void
  exclude?: string
}) {
  const [offset, page] = useState(0)
  const status = useRead('library', {
    view: 'folders',
    project,
    folder: value,
    folderOffset: offset,
    limit: 12,
  })
  const choose = (id?: string) => {
    page(0)
    change(id)
  }
  return (
    <div className="full picker">
      <b>Destination</b>
      <Load data={status}>
        {(r) => {
          const visible = r.folders.filter((f: Row) => f.id !== exclude)
          return (
            <div className="shelf-chooser">
              <Trail items={r.trail} change={choose} />
              {visible.map((f: Row) => (
                <button type="button" key={f.id} onClick={() => choose(f.id)}>
                  {value ? <Folder size={14} /> : <Box size={14} />}
                  <span>{f.name}</span>
                  <ChevronRight size={14} />
                </button>
              ))}
              <Pager
                limit={12}
                offset={offset}
                change={page}
                next={r.nextFolder}
                count={r.folders.length}
              />
              <small>
                {value
                  ? 'Selected · ' + r.folder.name
                  : r.folders.length
                    ? 'Choose a box or one of its folders.'
                    : 'Create a box in Library first.'}
              </small>
            </div>
          )
        }}
      </Load>
    </div>
  )
}

export function FolderDialog({ d }: { d: Row }) {
  const { catalog, go } = useApp()
  const { send, done } = useSubmit()
  const { project, current, remove } = d
  const editing = !!current
  const [parent, change] = useState<string | undefined>(editing ? current.parent || undefined : d.parent)
  const box = editing ? !current.parent : !d.parent
  const noun = box ? 'box' : 'folder'
  const title = (remove ? 'Remove ' : editing ? 'Edit ' : 'New ') + noun
  return (
    <ModalForm
      title={title}
      description={catalog(project)}
      danger={remove}
      action={remove ? 'Remove ' + noun : editing ? 'Save changes' : 'Create ' + noun}
      disabled={editing && !box && !remove && !parent}
      submit={async (form) => {
        const row = await send('library.folder', {
          project,
          action: remove ? 'remove' : editing ? 'update' : 'create',
          ...(editing ? { id: current.id, expected: current.version } : {}),
          ...(!remove
            ? { name: val(form, 'name'), description: val(form, 'description') || '', parent }
            : {}),
        })
        done(capitalize(noun) + (remove ? ' removed' : editing ? ' updated' : ' created'))
        go('library', remove ? current.parent || undefined : row.id, { project })
      }}
    >
      {remove ? (
        <p className="full muted">
          Remove “{current.name}”? You can only remove an empty {noun}. Removing links leaves source history
          intact.
        </p>
      ) : (
        <>
          <Field label={capitalize(noun) + ' name'} wide>
            <input name="name" defaultValue={current?.name} maxLength={120} required autoFocus />
          </Field>
          <Field
            label="Description"
            wide
            hint="Project members and authorized readers can see this location."
          >
            <textarea name="description" rows={3} maxLength={1000} defaultValue={current?.description} />
          </Field>
          {editing && !box && (
            <Destination project={project} value={parent} change={change} exclude={current.id} />
          )}
        </>
      )}
    </ModalForm>
  )
}

function ChooseSource({
  project,
  value,
  change,
  exclude,
}: {
  project: string
  value?: string
  exclude?: string
  change: (id?: string) => void
}) {
  const [text, edit] = useState(''),
    q = useDebounce(text)
  const [offset, page] = useState(0)
  const list = useRead('library', { project, view: 'all', q, limit: 12, offset })
  return (
    <div className="picker full flex-column">
      <SearchBox
        value={text}
        set={(s) => {
          edit(s.slice(0, 120))
          page(0)
          change()
        }}
        placeholder="Find a shared source"
        focus
      />
      <Load data={list}>
        {(r) => (
          <>
            <div className="shelf-choices">
              {r.items
                .filter((i: Row) => i.id !== exclude)
                .map((item: Row) => (
                  <label key={item.id}>
                    <input
                      type="radio"
                      name="target"
                      value={item.id}
                      checked={value === item.id}
                      onChange={() => change(item.id)}
                    />
                    <span>{item.title}</span>
                    <small>
                      {sourceLabel(item.kind)} · v{item.version}
                    </small>
                  </label>
                ))}
            </div>
            {!r.items.length && <small>No matching sources. Add one or try a different filter.</small>}
            <Pager
              offset={offset}
              change={(v) => {
                change()
                page(v)
              }}
              limit={12}
              count={r.items.length}
              next={r.next}
            />
          </>
        )}
      </Load>
    </div>
  )
}
export function LinkDialog({ d }: { d: Row }) {
  const { catalog } = useApp(),
    { send, done } = useSubmit()
  const { project, entry, move, remove } = d
  const [parent, change] = useState<string | undefined>(d.parent),
    [source, select] = useState<string | undefined>(entry?.id)
  const title = remove ? 'Remove link' : move ? 'Move link' : 'Link source'
  return (
    <ModalForm
      title={title}
      action={title}
      danger={remove}
      disabled={!remove && (!parent || !source)}
      description={catalog(project) + (entry ? ' · ' + entry.title : '')}
      submit={async () => {
        await send('library.link', {
          project,
          action: move ? 'move' : remove ? 'remove' : 'add',
          ...(move || remove ? { id: entry.link, expected: entry.placement } : { target: source }),
          ...(remove ? {} : { parent }),
        })
        done(remove ? 'Link removed' : move ? 'Link moved' : 'Source linked')
      }}
    >
      {remove ? (
        <p className="muted full">
          Remove this link? The source, version history, tasks and links in other folders stay in the
          project.
        </p>
      ) : (
        <>
          <p className="muted full">
            Every link follows the same source. Editing it updates all locations in this project.
          </p>
          {entry ? (
            <Destination project={project} value={parent} change={change} />
          ) : (
            <ChooseSource project={project} value={source} change={select} />
          )}
        </>
      )}
    </ModalForm>
  )
}

export function NewSource({ d }: { d: Row }) {
  const { catalog, go } = useApp(),
    { send, done } = useSubmit()
  const { project, parent } = d
  const [kind, pick] = useState<SourceKind>('file'),
    [format, set] = useState('plain_text')
  const [filename, rename] = useState(''),
    [title, edit] = useState(''),
    [body, write] = useState(''),
    [original, save] = useState('')
  const [error, problem] = useState(''),
    [loading, busy] = useState(false)
  const reading = useRef(0)
  const choose = (v: SourceKind) => {
    const formats = formatsFor(v)
    pick(v)
    const selected = formatForFilename(filename)
    set(
      v !== 'file' && !filename
        ? 'markdown'
        : formats.includes(selected)
          ? selected
          : formats.includes(format)
            ? format
            : formats[0]!,
    )
  }
  const load = async (file?: File) => {
    if (!file) return
    const current = ++reading.current
    busy(true)
    problem('')
    try {
      if (file.size > maxSourceSize * 4) throw Error()
      const bytes = await file.arrayBuffer()
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      if (text.length > maxSourceSize || text.includes('\0')) throw Error()
      if (current !== reading.current) return
      const guessed = formatForFilename(file.name)
      const next =
        guessed === 'markdown' && kind === 'file' && file.name.toLowerCase() === 'skill.md' ? 'skill' : kind
      pick(next)
      rename(file.name)
      edit(file.name)
      set(formatsFor(next).includes(guessed) ? guessed : 'plain_text')
      save(text)
      write(text.replace(/\r\n?/g, '\n'))
    } catch {
      if (current === reading.current)
        problem('Use a UTF-8 text source of up to 50,000 characters. Choose a different file to continue.')
    } finally {
      if (current === reading.current) busy(false)
    }
  }
  return (
    <ModalForm
      wide
      title="Add source"
      action="Save source"
      disabled={loading || !!error}
      description={
        catalog(project) +
        ' · Project members and connected readers can access the saved text. Keep credentials out.'
      }
      submit={async (f) => {
        if (!validFilename(filename))
          throw Error('Use a filename without directories or reserved characters.')
        const result = await send('library.create', {
          project,
          parent,
          title,
          body: editorText(body, original),
          source: val(f, 'source'),
          type: { kind, format, filename, agentType: kind === 'agent' ? val(f, 'profile') : undefined },
        })
        done('Source saved', result.bytes.toLocaleString() + ' bytes · Version 1')
        go('note', result.id, { project })
      }}
    >
      <Field label="Source type">
        <select value={kind} onChange={(e) => choose(e.target.value as SourceKind)}>
          {sourceKinds.map((x) => (
            <option key={x} value={x}>
              {sourceLabel(x)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Format">
        <select value={format} onChange={(e) => set(e.target.value)}>
          {formatsFor(kind).map((x) => (
            <option value={x} key={x}>
              {x === 'plain_text' ? 'Plain text' : x.toUpperCase()}
            </option>
          ))}
        </select>
      </Field>
      {kind === 'agent' && (
        <Field
          label="Profile role"
          wide
          hint="Describes a runner. Saving a profile creates no access grant."
        >
          <select name="profile" defaultValue="custom">
            {profileKinds.map((s) => (
              <option key={s} value={s}>
                {capitalize(s)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field
        wide
        label="Load text from a file"
        hint="Optional. A selection replaces the form text locally. Poggle never runs your file."
      >
        <input type="file" onChange={(e) => void load(e.target.files?.[0])} />
      </Field>
      {error && (
        <div className="full">
          <Failure message={error} />
        </div>
      )}
      <Field label="Filename">
        <input
          value={filename}
          placeholder={kind === 'file' ? 'example.json' : kind === 'skill' ? 'SKILL.md' : 'profile.yaml'}
          onChange={(e) => {
            const s = e.target.value
            rename(s)
            if (title === filename) edit(s)
            const guess = formatForFilename(s)
            if (guess !== 'plain_text' && formatsFor(kind).includes(guess)) set(guess)
          }}
          maxLength={160}
          required
        />
      </Field>
      <Field label="Display title">
        <input value={title} onChange={(e) => edit(e.target.value)} required maxLength={180} />
      </Field>
      <Field
        label="Source content"
        wide
        hint={
          loading
            ? 'Reading…'
            : new TextEncoder().encode(editorText(body, original)).byteLength.toLocaleString() +
              ' bytes · UTF-8 · Only text search'
        }
      >
        <textarea
          className="mono"
          rows={8}
          spellCheck={false}
          maxLength={maxSourceSize}
          value={body}
          onChange={(e) => write(e.target.value)}
          required
        />
      </Field>
      <SourceField />
    </ModalForm>
  )
}

export function RelationDialog({ d }: { d: Row }) {
  const { send, done } = useSubmit()
  const [target, choose] = useState<string>()
  const { note, current } = d
  return (
    <ModalForm
      title={current ? 'Remove relationship' : 'Relate sources'}
      description={note.title}
      danger={!!current}
      action={current ? 'Remove relationship' : 'Add relationship'}
      disabled={!current && !target}
      submit={async (form) => {
        await send('library.relate', {
          project: note.project,
          ...(current
            ? { action: 'remove', id: current.id }
            : {
                action: 'add',
                source: note.id,
                target,
                relation: val(form, 'relation'),
                comment: val(form, 'comment') || '',
              }),
        })
        done(current ? 'Relationship removed' : 'Relationship added')
      }}
    >
      {current ? (
        <p className="full muted">
          Remove the “{current.relation}” relationship with {current.title}? Both sources stay in the
          project.
        </p>
      ) : (
        <>
          <Field
            label="Relationship"
            wide
            hint="A link describes context. To enforce an input, pin it to the task."
          >
            <input type="text" name="relation" maxLength={80} defaultValue="references" required />
          </Field>
          <ChooseSource project={note.project} value={target} change={choose} exclude={note.id} />
          <Field label="Explanation" wide>
            <textarea rows={2} maxLength={1000} name="comment" />
          </Field>
        </>
      )}
    </ModalForm>
  )
}
