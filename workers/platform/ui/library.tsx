import { Fragment, useState } from 'react'
import {
  ArrowRightLeft,
  Box,
  ChevronRight,
  Folder,
  FolderPlus,
  FolderInput,
  FolderSymlink,
  Link2,
  Pencil,
  Plus,
  Trash2,
  Unlink2,
  LibraryBig,
  Search,
} from 'lucide-react'
import { useApp, useRead, useDebounce } from './use'
import {
  PageTitle,
  IconButton,
  Button,
  Empty,
  Load,
  Pager,
  SearchBox,
  Select,
  Subhead,
  When,
} from './parts'
import { layerLimit, sourceLabel } from '../shared/library'
import { sourceIcon } from './source-text'
import { type Row, number, admins } from './types'

export default function Library() {
  const { project, ws, route, go } = useApp()
  const p = project ?? ws.projects[0]
  if (!p)
    return (
      <Empty
        icon={LibraryBig}
        title="Create a project for shared sources"
        description="Boxes, source files and skills belong to one project."
      >
        <Button onClick={() => go('projects')}>Projects</Button>
      </Empty>
    )
  return <Directory key={p.id + (route.id ?? '')} project={p.id} folder={route.id} />
}

export function Trail({ items, change }: { items: Row[]; change: (folder?: string) => void }) {
  return (
    <nav className="shelf-trail" aria-label="Folder path">
      <button type="button" onClick={() => change()}>
        Boxes
      </button>
      {items.map((r: Row) => (
        <Fragment key={r.id}>
          <ChevronRight size={12} />
          <button type="button" onClick={() => change(r.id)}>
            {r.name}
          </button>
        </Fragment>
      ))}
    </nav>
  )
}
function Directory({ project, folder }: { project: string; folder?: string }) {
  const { go, open, catalog, ws, route } = useApp()
  const [query, edit] = useState(''),
    q = useDebounce(query.slice(0, 120))
  const [view, choose] = useState(folder ? 'tree' : route.params.kind || 'tree')
  const [offset, items] = useState(0),
    [folderOffset, folders] = useState(0)
  const heading = useRead('library', { project, folder, view: 'folders', limit: 1 })
  const result = useRead('library', { project, folder, view, q, offset, folderOffset, limit: 25 })
  const browse = (id?: string) => go('library', id, { project })
  const reset = () => {
    items(0)
    folders(0)
  }
  const options: [string, string][] = [
    ['tree', 'Boxes'],
    ['all', 'All sources'],
    ['unfiled', 'Unfiled'],
    ['note', 'Notes'],
    ['file', 'Files'],
    ['skill', 'Skills'],
    ['agent', 'Agent profiles'],
  ]
  return (
    <div className="document library-directory">
      <Load data={heading}>
        {(r) => {
          const current = r.folder
          const create = () => open('folder', { project, parent: folder })
          const title = current?.name || 'Library'
          const accessible = r.editable && r.trail.length < layerLimit
          const fields = { project, parent: folder }
          const kind = current ? (current.parent ? 'folder' : 'box') : 'library'
          return (
            <>
              <PageTitle
                title={title}
                crumb={current ? <Trail items={r.trail.slice(0, -1)} change={browse} /> : undefined}
                meta={
                  <>
                    {catalog(project)}
                    {current?.description
                      ? ' · ' + current.description
                      : current
                        ? ''
                        : ' · Shared notes, files, skills and agent profiles.'}
                  </>
                }
              >
                {current?.canEdit && (
                  <>
                    <IconButton
                      icon={Pencil}
                      label={'Edit ' + kind}
                      onClick={() => open('folder', { ...fields, current })}
                    />
                    <IconButton
                      icon={Trash2}
                      label={'Remove ' + kind}
                      onClick={() => open('folder', { ...fields, current, remove: true })}
                    />
                  </>
                )}
                {admins(ws.actor) && !current?.parent && (
                  <Button
                    icon={ArrowRightLeft}
                    onClick={() => open('libraryTransfer', { project, box: current })}
                  >
                    Transfer
                  </Button>
                )}
                {accessible && (
                  <Button icon={FolderPlus} onClick={create}>
                    {current ? 'New folder' : 'New box'}
                  </Button>
                )}
                {r.editable && current && (
                  <Button icon={Link2} onClick={() => open('sourceLink', fields)}>
                    Link source
                  </Button>
                )}
                {r.editable && (
                  <Button icon={Plus} variant="primary" onClick={() => open('sourceNew', fields)}>
                    Add source
                  </Button>
                )}
              </PageTitle>
              <div className="toolbar shelf-tools">
                <SearchBox
                  value={query}
                  set={(s) => {
                    edit(s.slice(0, 120))
                    reset()
                  }}
                  placeholder={
                    current
                      ? 'Filter this ' + kind
                      : view === 'tree'
                        ? 'Filter boxes and unfiled sources'
                        : 'Filter project sources'
                  }
                />
                {!current && (
                  <Select
                    label="Library view"
                    value={view}
                    options={options}
                    change={(v) => {
                      reset()
                      choose(v)
                    }}
                  />
                )}
                {!current && (
                  <Select
                    label="Library project"
                    value={project}
                    options={ws.projects.map((p) => [p.id, p.name])}
                    change={(id) => go('library', undefined, { project: id })}
                  />
                )}
                <Button
                  small
                  variant="ghost"
                  icon={Search}
                  onClick={() => go('find', undefined, { project })}
                >
                  Project search
                </Button>
              </div>
              <Load data={result}>
                {(r) => (
                  <>
                    {r.indexing && (
                      <div className="banner">
                        The source index is catching up. Some older items may be missing.
                      </div>
                    )}
                    {view === 'tree' && (r.folders.length > 0 || folderOffset > 0) && (
                      <>
                        <Subhead title={current ? 'Folders' : 'Boxes'} />
                        <div className="shelf-list">
                          {r.folders.map((child: Row) => {
                            const Icon = current ? Folder : Box
                            return (
                              <div className="shelf-line" key={child.id}>
                                <button
                                  className="shelf-link"
                                  type="button"
                                  data-record={child.id}
                                  onClick={() => browse(child.id)}
                                >
                                  <Icon size={16} />
                                  <span>
                                    <b>{child.name}</b>
                                    {child.description && <small>{child.description}</small>}
                                  </span>
                                  <span className="shelf-meta">
                                    {number(child.children)} {child.children === 1 ? 'folder' : 'folders'} ·{' '}
                                    {number(child.sources)} {child.sources === 1 ? 'source' : 'sources'}
                                  </span>
                                  <span className="shelf-date">
                                    <When at={child.updated} />
                                  </span>
                                  <ChevronRight size={14} />
                                </button>
                              </div>
                            )
                          })}
                        </div>
                        <Pager
                          offset={folderOffset}
                          next={r.nextFolder}
                          change={folders}
                          count={r.folders.length}
                        />
                      </>
                    )}
                    {(r.items.length > 0 || offset > 0) && (
                      <>
                        <Subhead
                          title={
                            current
                              ? 'Linked sources'
                              : view === 'tree'
                                ? 'Unfiled sources'
                                : options.find((o) => o[0] === view)?.[1] || 'Sources'
                          }
                        />
                        <div className="shelf-list">
                          {r.items.map((entry: Row) => {
                            const Icon = sourceIcon(entry.kind)
                            return (
                              <div className="shelf-line" key={entry.id}>
                                <button
                                  className="shelf-link"
                                  data-record={entry.id}
                                  type="button"
                                  onClick={() => go('note', entry.id, { project })}
                                >
                                  <Icon size={16} />
                                  <span>
                                    <b>{entry.title}</b>
                                    {entry.filename && entry.title !== entry.filename && (
                                      <small>{entry.filename}</small>
                                    )}
                                  </span>
                                  <span className="shelf-meta">
                                    {sourceLabel(entry.kind)} · v{entry.version}
                                  </span>
                                  <span className="shelf-date mono">{entry.digest.slice(0, 9)}</span>
                                </button>
                                <div className="shelf-controls">
                                  {r.editable && (
                                    <IconButton
                                      label={'Link ' + entry.title + ' to a folder'}
                                      icon={FolderSymlink}
                                      onClick={() => open('sourceLink', { project, entry })}
                                    />
                                  )}
                                  {entry.canMove && (
                                    <>
                                      <IconButton
                                        label={'Move ' + entry.title}
                                        icon={FolderInput}
                                        onClick={() => open('sourceLink', { project, entry, move: true })}
                                      />
                                      <IconButton
                                        label={'Unlink ' + entry.title}
                                        icon={Unlink2}
                                        onClick={() => open('sourceLink', { project, entry, remove: true })}
                                      />
                                    </>
                                  )}
                                </div>
                              </div>
                            )
                          })}
                        </div>
                        <Pager offset={offset} next={r.next} change={items} count={r.items.length} />
                      </>
                    )}
                    {!offset && !folderOffset && !r.items.length && !r.folders.length && (
                      <Empty
                        icon={current ? Folder : LibraryBig}
                        title={
                          query
                            ? 'No matching sources'
                            : current
                              ? 'This ' + kind + ' is empty'
                              : view === 'tree'
                                ? 'Organize project sources'
                                : 'No sources in this view'
                        }
                        description={
                          query
                            ? 'Try a different filter or use Project search.'
                            : current
                              ? 'Link an existing source or add a file, skill or agent profile.'
                              : view === 'tree'
                                ? 'Create a box for a related set of inputs. One source can appear in several folders and keep a single history.'
                                : 'Add a source or switch to another view.'
                        }
                      >
                        {!query &&
                          r.editable &&
                          view === 'tree' &&
                          (current ? (
                            <Button onClick={() => open('sourceLink', fields)}>
                              Choose an existing source
                            </Button>
                          ) : (
                            <Button onClick={create}>Create a box</Button>
                          ))}
                      </Empty>
                    )}
                  </>
                )}
              </Load>
            </>
          )
        }}
      </Load>
    </div>
  )
}
