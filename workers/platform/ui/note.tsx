import { SourceReference } from './product-reference'
import { downloadBody } from './source-text'
import { sourceLabel } from '../shared/library'
import { Waypoints, Download, FolderSymlink, Folder, Unlink2 } from 'lucide-react'
import { Fragment, useMemo, useRef, useState, type ReactNode } from 'react'
import { marked, type Token } from 'marked'
import { diffLines } from 'diff'
import { Check, ExternalLink, LockKeyhole, Pencil, Plus, Share, Users, GitPullRequest } from 'lucide-react'
import { useApp, useRead } from './use'
import {
  Button,
  IconButton,
  Pager,
  BackTo,
  Copy,
  Load,
  Identifier,
  PageTitle,
  Segments,
  Subhead,
  When,
} from './parts'
import { type Row } from './types'

function link(href: string) {
  try {
    const u = new URL(href)
    if (['http:', 'https:', 'mailto:'].includes(u.protocol) && !u.username && !u.password)
      return u.toString()
  } catch {}
  return null
}
// Build a tree of React nodes. Notes from other members are data. No HTML
// injection, remote embeds, network image requests or scriptable link protocols.
function nodes(tokens: Token[], depth = 0): ReactNode {
  return tokens.map((t, i) => {
    const k = i + '-' + t.type
    if (depth >= 18) return <Fragment key={k}>{t.raw}</Fragment>
    const body = (parts: Token[] | undefined, text: string) => (parts ? nodes(parts, depth + 1) : text)
    switch (t.type) {
      case 'heading': {
        const Title = (['h2', 'h2', 'h3', 'h4', 'h5', 'h6'][t.depth] || 'h6') as
          'h2' | 'h3' | 'h4' | 'h5' | 'h6'
        return <Title key={k}>{body(t.tokens, t.text)}</Title>
      }
      case 'space':
        return null
      case 'text':
        return <Fragment key={k}>{body(t.tokens, t.text)}</Fragment>
      case 'paragraph':
        return <p key={k}>{body(t.tokens, t.text)}</p>
      case 'strong':
        return <strong key={k}>{body(t.tokens, t.text)}</strong>
      case 'em':
        return <em key={k}>{body(t.tokens, t.text)}</em>
      case 'del':
        return <del key={k}>{body(t.tokens, t.text)}</del>
      case 'escape':
        return <Fragment key={k}>{t.text}</Fragment>
      case 'hr':
        return <hr key={k} />
      case 'br':
        return <br key={k} />
      case 'codespan':
        return <code key={k}>{t.text}</code>
      case 'code':
        return (
          <pre key={k}>
            <code>{t.text}</code>
          </pre>
        )
      case 'blockquote':
        return <blockquote key={k}>{body(t.tokens, t.text)}</blockquote>
      case 'link':
      case 'image': {
        const url = link(t.href)
        const label = t.type === 'image' ? t.text || 'Open image' : body(t.tokens, t.text)
        return url ? (
          <a key={k} href={url} target="_blank" rel="noreferrer noopener" title={url}>
            {label}
            <ExternalLink size={11} />
          </a>
        ) : (
          <Fragment key={k}>{t.text}</Fragment>
        )
      }
      case 'checkbox':
        return <input key={k} readOnly disabled type="checkbox" checked={t.checked} />
      case 'list': {
        const List = t.ordered ? 'ol' : 'ul'
        return (
          <List key={k} start={t.ordered ? Number(t.start) : undefined}>
            {t.items.map((entry: Row, j: number) => (
              <li key={j}>{body(entry.tokens, entry.text)}</li>
            ))}
          </List>
        )
      }
      case 'table':
        return (
          <div key={k} className="markdown-table">
            <table>
              <thead>
                <tr>
                  {t.header.map((h: Row, j: number) => (
                    <th key={j}>{body(h.tokens, h.text)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {t.rows.map((r: Row[], j: number) => (
                  <tr key={j}>
                    {r.map((c, n) => (
                      <td key={n}>{body(c.tokens, c.text)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      default:
        return <Fragment key={k}>{t.raw}</Fragment>
    }
  })
}
export function Markdown({ text }: { text: string }) {
  const content = useMemo(() => {
    try {
      return nodes(marked.lexer(text, { gfm: true }))
    } catch {
      return <p className="prose">{text}</p>
    }
  }, [text])
  return <article className="markdown-body">{content}</article>
}
export function Comparison({ first, version }: { first: Row; version: number }) {
  const previous = useRead('note', { id: first.id, version }, false)
  return (
    <Load data={previous}>
      {(other) => {
        const diff = diffLines(other.title + '\n' + other.body, first.title + '\n' + first.body, {
          maxEditLength: 2500,
          timeout: 70,
        })
        return (
          <div className="note-diff">
            <div className="flex wrap diff-key">
              <span>
                v{other.version} → v{first.version}
              </span>
              <span className="error">− Removed</span>
              <span className="success">+ Added</span>
            </div>
            {other.source !== first.source && (
              <p className="banner">
                Source changed from {other.source || 'none'} to {first.source || 'none'}.
              </p>
            )}
            {diff ? (
              <pre>
                {diff.map((c, i) => (
                  <span key={i} className={c.removed ? 'removed' : c.added ? 'added' : ''}>
                    {c.value
                      .replace(/\n$/, '')
                      .split('\n')
                      .map((line) => (c.removed ? '− ' : c.added ? '+ ' : '  ') + line)
                      .join('\n') + '\n'}
                  </span>
                ))}
              </pre>
            ) : (
              <div className="flex-column">
                <p>Large change. Showing the two revisions in sequence.</p>
                <pre>{other.body}</pre>
                <pre>{first.body}</pre>
              </div>
            )}
          </div>
        )
      }}
    </Load>
  )
}
export default function Note() {
  const { route } = useApp()
  const head = useRead('note', { id: route.id })
  return <Load data={head}>{(current) => <Version head={current} />}</Load>
}
function Version({ head }: { head: Row }) {
  const { route } = useApp()
  const v = Number(route.params.version) || head.version
  const before = Number(route.params.before) || undefined
  const other = useRead('note', { id: head.id, version: v, before }, false)
  const show = (note: Row) => <Reader note={note} head={head} key={note.version} />
  return v === head.version && !before ? show(head) : <Load data={other}>{show}</Load>
}
function Reader({ note: n, head }: { note: Row; head: Row }) {
  const { route, ws, open, catalog, go } = useApp()
  const [mode, choose] = useState('read')
  const viewer = useRef<HTMLDivElement>(null)
  const plain = !!n.filename && n.format !== 'markdown'
  const old = n.version !== head.version
  const project = ws.projects.find((p) => p.id === n.project)
  const setVersion = (v?: number, before?: number) =>
    go('note', n.id, {
      project: n.project || '',
      version: v ? String(v) : undefined,
      before: before ? String(before) : undefined,
    })
  const selection = () => {
    const s = window.getSelection()
    const text =
      s && s.rangeCount && viewer.current?.contains(s.getRangeAt(0).commonAncestorContainer)
        ? s.toString()
        : ''
    open('share', { note: { ...n, selectedText: text || undefined } })
  }
  const compareTarget = old ? head.version : n.version - 1
  const previous = n.history.at(-1)?.version
  return (
    <div className="document">
      <PageTitle
        title={n.title}
        crumb={<BackTo fallback="notes" project={n.project || ''} />}
        meta={
          <>
            <span className="inline">
              {n.project ? <Users size={13} /> : <LockKeyhole size={13} />}
              {catalog(n.project)}
            </span>
            <span>
              v{n.version} of {head.version}
            </span>
            {n.filename && (
              <span>
                {sourceLabel(n.kind)} · {n.format.toUpperCase()}
              </span>
            )}
            <When full at={n.created} />
          </>
        }
      >
        <Copy label="Copy text" value={n.body} />
        {n.project && !old && (
          <Button
            icon={Waypoints}
            onClick={() => go('graph', undefined, { project: n.project, trace: 'note', item: n.id })}
          >
            Trace impact
          </Button>
        )}
        {n.filename && (
          <Button icon={Download} onClick={() => downloadBody(n.body, n.filename)}>
            Download
          </Button>
        )}
        {!n.filename && ws.projects.some((p) => p.status === 'active') && (
          <Button icon={Share} onMouseDown={(e) => e.preventDefault()} onClick={selection}>
            Share excerpt
          </Button>
        )}
        {n.project && project?.status === 'active' && (
          <Button
            icon={GitPullRequest}
            variant={head.rules.protected ? 'primary' : ''}
            onClick={() => open('proposal', { head, candidate: n })}
          >
            {old ? 'Propose restore' : 'Propose change'}
          </Button>
        )}
        {(!n.project || (project?.status === 'active' && !head.rules.protected)) && (
          <Button
            icon={Pencil}
            variant="primary"
            onClick={() =>
              open('note', { note: old ? { ...n, version: head.version, restoreFrom: n.version } : n })
            }
          >
            {old ? 'Restore as new' : 'Edit'}
          </Button>
        )}
      </PageTitle>
      {old && (
        <div className="banner flex between wrap">
          You are viewing a previous revision.
          <Button small onClick={() => setVersion()}>
            Latest revision
          </Button>
        </div>
      )}
      <div className="split-detail">
        <div className="sections">
          <div className="flex wrap between">
            <Segments
              value={mode}
              change={choose}
              label="Note view"
              options={
                n.version > 1 || old
                  ? [
                      ['read', plain ? 'Wrapped' : 'Read'],
                      ['plain', plain ? 'Source' : 'Markdown'],
                      ['diff', 'Compare'],
                    ]
                  : [
                      ['read', plain ? 'Wrapped' : 'Read'],
                      ['plain', plain ? 'Source' : 'Markdown'],
                    ]
              }
            />
            {project?.status === 'active' && !old && (
              <Button
                small
                icon={Plus}
                variant="ghost"
                onClick={() => open('task', { project: n.project, notes: [{ id: n.id, title: n.title }] })}
              >
                Create linked task
              </Button>
            )}
          </div>
          <div ref={viewer} className="reader">
            {plain && mode !== 'diff' ? (
              <pre className={'source-text' + (mode === 'read' ? ' wrapped' : '')}>{n.body}</pre>
            ) : mode === 'read' ? (
              <Markdown text={n.body} />
            ) : mode === 'plain' ? (
              <pre className="prose">{n.body}</pre>
            ) : old ? (
              <Comparison first={head} version={n.version} />
            ) : (
              <Comparison first={n} version={compareTarget} />
            )}
          </div>
        </div>
        <aside className="context-rail">
          {n.project && (
            <div className="change-note">
              <Subhead title="Changes" count={head.pending}>
                <Button
                  small
                  variant="ghost"
                  onClick={() => go('changes', undefined, { project: n.project, note: n.id, tab: 'all' })}
                >
                  View changes
                </Button>
              </Subhead>
              <small>
                {head.rules.protected ? 'Review required' : 'Direct edits allowed'}
                {head.rules.suite ? ' · ' + head.rules.suite : ''}
              </small>
            </div>
          )}
          {n.filename && (
            <div className="change-note">
              <Subhead title="Source file" />
              <div className="source-name">{n.filename}</div>
              <small>
                {new TextEncoder().encode(n.body).byteLength.toLocaleString()} bytes · UTF-8
                {n.agentType ? ' · ' + n.agentType : ''}
              </small>
              <div className="flex wrap">
                <small>SHA-256</small>
                <Identifier id={n.contentHash} />
              </div>
            </div>
          )}
          {n.project && (
            <div className="change-note">
              <Subhead title="Library">
                {project?.status === 'active' && (
                  <Button
                    small
                    icon={FolderSymlink}
                    variant="ghost"
                    onClick={() => open('sourceLink', { project: n.project, entry: n })}
                  >
                    Link
                  </Button>
                )}
              </Subhead>
              {n.locations?.length ? (
                n.locations.map((f: Row) => (
                  <Button
                    key={f.id}
                    className="shelf-location"
                    small
                    variant="ghost"
                    icon={Folder}
                    onClick={() => go('library', f.id, { project: n.project })}
                  >
                    {f.name}
                  </Button>
                ))
              ) : (
                <small>Unfiled</small>
              )}
            </div>
          )}
          {n.project && <Related note={n} active={project?.status === 'active'} />}
          {n.attributes && (
            <div className="change-note">
              <Subhead title="Imported details" />
              <small>
                {[n.attributes.guide ? 'Guide' : null, n.attributes.language, n.attributes.tags.join(', ')]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {n.attributes.summary && <p>{n.attributes.summary}</p>}
              {n.attributes.description && <p>{n.attributes.description}</p>}
            </div>
          )}
          <Subhead title="History">
            {route.params.before && (
              <Button small variant="ghost" onClick={() => setVersion(n.version)}>
                Latest
              </Button>
            )}
          </Subhead>
          <div className="version-list">
            {n.history.map((h: Row) => (
              <button
                key={h.version}
                aria-current={n.version === h.version ? 'true' : undefined}
                type="button"
                onClick={() => setVersion(h.version, Number(route.params.before))}
              >
                <span className="inline">
                  v{h.version} {n.version === h.version && <Check size={13} />}
                </span>
                <When at={h.created} />
              </button>
            ))}
            {previous > 1 && (
              <Button small variant="ghost" onClick={() => setVersion(n.version, previous)}>
                Older revisions
              </Button>
            )}
          </div>
          <div className="rail-facts">
            <div>
              <small>Note ID</small>
              <Identifier id={n.id} full />
            </div>
            <div>
              <small>Author</small>
              <Identifier id={n.author} full />
            </div>
            <div>
              <small>Revision digest</small>
              <Identifier id={n.digest} full />
            </div>
            {n.source && (
              <div>
                <small>Source</small>
                <SourceReference urn={n.source} project={n.project} />
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  )
}

function Related({ note, active }: { note: Row; active: boolean }) {
  const { go, open } = useApp()
  const [offset, change] = useState(0)
  const result = useRead('related', { id: note.id, offset, limit: 5 })
  return (
    <div className="change-note">
      <Subhead title="Related sources">
        {active && (
          <Button small icon={Plus} variant="ghost" onClick={() => open('relation', { note })}>
            Relate
          </Button>
        )}
      </Subhead>
      <Load data={result}>
        {(r) => (
          <>
            {!r.items.length && !offset && <small>No relationships</small>}
            {r.items.map((x: Row) => (
              <div className="source-relation" key={x.id}>
                <button type="button" onClick={() => go('note', x.target, { project: note.project })}>
                  <small>
                    {x.direction === 'in' ? 'Incoming' : 'Outgoing'} · {x.relation}
                  </small>
                  <span>{x.title}</span>
                  {x.comment && <small>{x.comment}</small>}
                </button>
                {x.canRemove && (
                  <IconButton
                    label={'Remove relationship with ' + x.title}
                    icon={Unlink2}
                    onClick={() => open('relation', { note, current: x })}
                  />
                )}
              </div>
            ))}
            <Pager offset={offset} next={r.next} limit={5} count={r.items.length} change={change} />
          </>
        )}
      </Load>
    </div>
  )
}
