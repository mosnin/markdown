import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  ChevronRight,
  FilePlus,
  FileText,
  Folder,
  KeyRound,
  LockKeyhole,
  Plus,
  RefreshCw,
  Search,
  Unplug,
} from 'lucide-react'
import { api, useApp, useRemote } from './use'
import {
  Button,
  BackTo,
  Block,
  Empty,
  Failure,
  Field,
  Identifier,
  Load,
  ModalForm,
  PageTitle,
  SearchBox,
  Subhead,
  When,
} from './parts'
import { number, uniqueKey, type Row } from './types'
import { explain } from './client'
import { Markdown } from './note'
import { val } from './forms'

type Connect = (write: boolean) => Promise<void>
const format = (at: string) => (Number.isFinite(Date.parse(at)) ? <When full at={Date.parse(at)} /> : at)

export default function Spaces() {
  const { ws, go } = useApp()
  return ws.actor.personal && ws.actor.role === 'owner' ? (
    <PersonalLibrary />
  ) : (
    <>
      <PageTitle title="Personal Spaces" />
      <Empty
        icon={LockKeyhole}
        title="Switch to your Personal workspace"
        description="Your archive is separate from shared projects. Open your personal workspace and authorize access with Admetos."
      >
        <Button onClick={() => go('settings', 'account')}>Choose workspace</Button>
      </Empty>
    </>
  )
}
function PersonalLibrary() {
  const { route, ws, notify, go, run } = useApp()
  const view = route.params
  const [busy, wait] = useState(false)
  const [error, show] = useState('')
  const state = useRemote(() => api.library('status'), 'space', false)
  const key = 'spaces-return:' + ws.actor.org
  const connected = view.access === 'connected'
  useEffect(() => {
    if (!view.access) return
    let resume: Row = {}
    try {
      const saved = sessionStorage.getItem(key)
      sessionStorage.removeItem(key)
      if (saved && connected) {
        const { page, offset, space } = JSON.parse(saved)
        resume = { page, offset, space }
      }
    } catch {}
    if (connected) notify({ title: 'Personal Spaces connected', severity: 'success' })
    else
      show(
        view.access === 'unavailable'
          ? 'Admetos found no authorized library in this Personal workspace.'
          : view.access === 'cancelled'
            ? 'Authorization was cancelled.'
            : 'The private connection could not be completed. Reconnect to try again.',
      )
    go('spaces', undefined, { ...resume, project: '' }, true)
  }, [view.access])
  const connect: Connect = async (write) => {
    wait(true)
    show('')
    try {
      const { target } = await api.library('authorize', {}, write)
      const url = new URL(target)
      if (
        url.origin !== 'https://admetos.si' ||
        url.pathname !== '/oauth2/authorize' ||
        url.username ||
        url.password
      )
        throw new Error('Invalid authorization address.')
      sessionStorage.setItem(
        key,
        JSON.stringify({ page: view.page, space: view.space, offset: view.offset }),
      )
      location.assign(target)
    } catch (e) {
      wait(false)
      show(explain(e))
    }
  }
  const disconnect = async () => {
    if (
      !confirm(
        'Disconnect Personal Spaces from this session? Saved pages and checkpoints will stay in Admetos.',
      )
    )
      return
    if (await run(() => api.library('disconnect'), 'Personal Spaces disconnected', 'close')) {
      state.reload()
      go('spaces', undefined, { project: '' }, true)
    }
  }
  return (
    <>
      {error && <Failure message={error} />}
      <Load data={state}>
        {(s) =>
          s.connected ? (
            <>
              {view.page ? (
                <Page page={view.page} key={view.page} write={s.write} connect={connect} />
              ) : (
                <Catalog disconnect={disconnect} />
              )}
              <div className="personal-footer inline wrap">
                <LockKeyhole size={13} />
                Personal · {s.write ? 'Read and checkpoint' : 'Read only'} · Access expires{' '}
                <When full at={s.expires} />
                <Button small variant="ghost" onClick={state.reload}>
                  Check access
                </Button>
              </div>
            </>
          ) : (
            <>
              <PageTitle
                title="Personal Spaces"
                meta={
                  <span className="inline">
                    <LockKeyhole size={13} />
                    Only you · Admetos
                  </span>
                }
              />
              <div className="personal-connect">
                <Block
                  title="Connect your private library"
                  description="Open the original pages and checkpoints stored in Admetos. Poggle requests read access for this session. Adding a checkpoint requires separate consent."
                >
                  <p>
                    Only the authorized Personal owner can use this reader. Projects and their agents cannot
                    access the archive.
                  </p>
                  <div className="flex wrap">
                    <Button
                      icon={BookOpen}
                      disabled={busy}
                      variant="primary"
                      onClick={() => connect(false)}
                    >
                      Connect Personal Spaces
                    </Button>
                    <a
                      className="text-link"
                      href="https://www.poggle.xyz/app/spaces"
                      rel="noreferrer"
                      target="_blank"
                    >
                      Open original reader <ArrowUpRight size={14} />
                    </a>
                  </div>
                </Block>
              </div>
            </>
          )
        }
      </Load>
    </>
  )
}

function Catalog({ disconnect }: { disconnect: () => void }) {
  const { route, go } = useApp()
  const { space, query } = route.params
  const [q, set] = useState(query || '')
  const offset = Number(route.params.offset) || 0
  const list = !!space || !!query
  useEffect(() => set(query || ''), [query])
  const home = () => {
    set('')
    go('spaces', undefined, { project: '' })
  }
  const openPage = (page: string) => go('spaces', undefined, { page, space, query, project: '' })
  const find = (offset = 0, spaceName = space, queryText = q.trim()) =>
    go('spaces', undefined, {
      project: '',
      space: spaceName,
      query: queryText,
      offset: offset ? String(offset) : undefined,
    })
  const data = useRemote(
    async () => {
      if (list) return api.library('search', { space, query, offset })
      const [data, checkpoints] = await Promise.all([api.library('spaces'), api.library('recent')])
      return { ...data, checkpoints } as Row
    },
    'library:' + JSON.stringify([space, query, offset]),
    false,
  )
  return (
    <div className="personal-library">
      <PageTitle
        title={space || 'Personal Spaces'}
        crumb={
          list ? (
            <button className="back-to inline" onClick={home}>
              <ArrowLeft size={14} />
              Personal Spaces
            </button>
          ) : undefined
        }
        meta={
          <span className="inline">
            <LockKeyhole size={13} />
            Private archive · Admetos
          </span>
        }
      >
        <Button icon={RefreshCw} variant="ghost" onClick={data.reload}>
          Refresh
        </Button>
        <Button icon={Unplug} onClick={disconnect}>
          Disconnect
        </Button>
      </PageTitle>
      <form
        className="toolbar"
        onSubmit={(e) => {
          e.preventDefault()
          find()
        }}
      >
        <SearchBox
          value={q}
          set={(v) => set(v.slice(0, 100))}
          placeholder={space ? 'Search in this Space' : 'Search private pages'}
        />
        <Button icon={Search} type="submit">
          Search
        </Button>
        {list && (
          <Button variant="ghost" onClick={home}>
            All Spaces
          </Button>
        )}
      </form>
      <Load data={data}>
        {(r) =>
          list ? (
            <div className="private-list">
              {r.items.map((p: Row) => (
                <button className="relation" key={p.id} onClick={() => openPage(p.id)} data-record={p.id}>
                  <FileText size={15} />
                  <span className="grow">
                    {p.title}
                    <small>
                      {p.space} · v{p.version}
                    </small>
                  </span>
                  <span className="tablet">{format(p.updated)}</span>
                  <ChevronRight size={15} />
                </button>
              ))}
              {!r.items.length && (
                <Empty title="No pages found" description="Search another title, Space or phrase." />
              )}
              {(offset > 0 || r.nextOffset != null) && (
                <div className="pager">
                  <Button
                    small
                    onClick={() => find(Math.max(0, offset - 30), space, query)}
                    disabled={!offset}
                  >
                    Previous
                  </Button>
                  <Button
                    small
                    onClick={() => find(r.nextOffset, space, query)}
                    disabled={r.nextOffset == null}
                  >
                    Next
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <div className="sections">
              <section className="private-list">
                <Subhead title="Continue" />
                <button className="relation" onClick={() => openPage('start')}>
                  <BookOpen size={15} />
                  <span className="grow">Start here</span>
                  <ChevronRight size={15} />
                </button>
                {r.checkpoints.slice(0, 5).map((c: Row) => (
                  <button className="relation" key={c.id} onClick={() => openPage(c.page)}>
                    <FileText size={15} />
                    <span className="grow">{c.title}</span>
                    <span className="tablet">{format(c.updated)}</span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </section>
              <section className="private-list">
                <Subhead title="Spaces" count={r.spaces.length}>
                  <small>{number(r.spaces.reduce((n: number, s: Row) => n + s.pages, 0))} pages</small>
                </Subhead>
                {r.spaces.map((s: Row) => (
                  <button
                    type="button"
                    className="relation"
                    key={s.space}
                    onClick={() => find(0, s.space, '')}
                  >
                    <Folder size={15} />
                    <span className="grow">{s.space}</span>
                    <span>
                      {number(s.pages)} {s.pages === 1 ? 'page' : 'pages'}
                    </span>
                    <ChevronRight size={15} />
                  </button>
                ))}
              </section>
              <div className="inline muted">
                Archive revision <Identifier id={r.revision} />
              </div>
            </div>
          )
        }
      </Load>
    </div>
  )
}
function Page({ page, write, connect }: { page: string; write: boolean; connect: Connect }) {
  const { route, open, go } = useApp()
  const [message, show] = useState('')
  const viewer = useRef<HTMLDivElement>(null)
  const offset = Number(route.params.offset) || 0
  const data = useRemote(
    () => api.library('read', { id: page, offset }),
    'page:' + page + '/' + offset,
    false,
  )
  const recent = useRemote(() => api.library('recent', { page }), 'checkpoints:' + page, false)
  const target = (id: string, start = 0) =>
    go('spaces', undefined, {
      project: '',
      page: id,
      space: route.params.space,
      query: route.params.query,
      offset: start ? String(start) : undefined,
    })
  const excerpt = (p: Row) => {
    const selection = window.getSelection()
    if (
      !selection ||
      !selection.rangeCount ||
      !viewer.current?.contains(selection.getRangeAt(0).commonAncestorContainer) ||
      !selection.toString().trim()
    ) {
      show('Select the exact text in the page, then choose Save selection.')
      return
    }
    show('')
    open('note', {
      project: '',
      note: { title: p.title, selectedText: selection.toString(), privateOnly: true },
    })
  }
  return (
    <Load data={data}>
      {(p) => (
        <div className="document">
          <PageTitle
            title={p.title}
            crumb={<BackTo fallback="spaces" project="" />}
            meta={
              <>
                <span className="inline">
                  <LockKeyhole size={13} />
                  {p.space}
                </span>
                <span>v{p.version}</span>
                {format(p.updated)}
              </>
            }
          >
            <Button
              variant="ghost"
              icon={FilePlus}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => excerpt(p)}
            >
              Save selection
            </Button>
            {write ? (
              <Button icon={Plus} onClick={() => open('libraryCheckpoint', { page, saved: recent.reload })}>
                Add checkpoint
              </Button>
            ) : (
              <Button icon={KeyRound} onClick={() => connect(true)}>
                Enable checkpoints
              </Button>
            )}
          </PageTitle>
          {message && <p className="banner">{message}</p>}
          <div className="split-detail">
            <div>
              {offset > 0 && (
                <Button small variant="ghost" icon={ArrowLeft} onClick={() => target(page)}>
                  Beginning
                </Button>
              )}
              <div className="reader" ref={viewer}>
                <Markdown text={p.body} />
              </div>
              {p.nextOffset != null && (
                <Button icon={ArrowRight} onClick={() => target(page, p.nextOffset)}>
                  Continue reading
                </Button>
              )}
            </div>
            <aside className="context-rail">
              <div className="flex-column">
                <button
                  className="inline-link"
                  onClick={() => go('spaces', undefined, { project: '', space: p.space })}
                >
                  {p.space}
                </button>
                {p.parent && (
                  <button className="inline-link" onClick={() => target(p.parent)}>
                    Parent page
                  </button>
                )}
                <div className="inline wrap muted">
                  Page <Identifier id={page} />
                </div>
                <p className="muted">
                  Private archive. Check the revision and the latest checkpoint before resuming work.
                </p>
              </div>
              <div className="graph-group">
                <Subhead title="Checkpoints">
                  <Button icon={RefreshCw} variant="ghost" small onClick={recent.reload}>
                    Refresh
                  </Button>
                </Subhead>
                <Load data={recent}>
                  {(rows) =>
                    rows.length ? (
                      rows.map((c: Row) => (
                        <div key={c.id} className="checkpoint">
                          <b>{c.title}</b>
                          <p className="prose">{c.body}</p>
                          <small>{format(c.updated)}</small>
                        </div>
                      ))
                    ) : (
                      <p className="muted">No checkpoints for this page.</p>
                    )
                  }
                </Load>
              </div>
            </aside>
          </div>
        </div>
      )}
    </Load>
  )
}
export function LibraryCheckpoint({ page, saved }: { page: string; saved: () => void }) {
  const [key] = useState(() => uniqueKey().replaceAll('-', ''))
  const { close, notify, play } = useApp()
  return (
    <ModalForm
      title="Add private checkpoint"
      action="Save checkpoint"
      description="Append a checkpoint to this original page in Admetos. This does not update any project task or change the archive."
      submit={async (f) => {
        const res = await api.library('checkpoint', {
          page,
          key,
          title: val(f, 'title'),
          body: val(f, 'body'),
        })
        if (res.id !== key) throw new Error('The checkpoint could not be confirmed. Check recent entries.')
        saved()
        close(true)
        notify({ title: 'Private checkpoint confirmed', severity: 'success' })
        play('confirmation')
      }}
    >
      <Field wide label="Title">
        <input name="title" maxLength={150} required />
      </Field>
      <Field wide label="Progress and next step">
        <textarea rows={7} name="body" maxLength={6000} required />
      </Field>
    </ModalForm>
  )
}
