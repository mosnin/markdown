import {
  isValidElement,
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type ButtonHTMLAttributes,
  type FormEvent,
} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CirclePlay,
  CircleX,
  Clock,
  Copy as CopyGlyph,
  Grip,
  Loader2,
  Minus,
  Pause,
  RefreshCw,
  Search,
  X,
  type LucideIcon,
} from 'lucide-react'
import { useApp, useUnsaved, type Remote } from './use'
import { capitalize, date, relative, short, sections, type View } from './types'
import { explain } from './client'

export function Button({
  icon: Icon,
  variant = '',
  className = '',
  children,
  small = false,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: LucideIcon
  variant?: 'primary' | 'ghost' | 'danger' | 'subtle' | ''
  small?: boolean
}) {
  return (
    <button
      type="button"
      className={['btn', variant, small ? 'small' : '', className].filter(Boolean).join(' ')}
      {...props}
    >
      {Icon && <Icon size={small ? 13 : 15} />}
      {children}
    </button>
  )
}
export function IconButton({
  icon: Icon,
  label,
  size = 16,
  className = '',
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; size?: number }) {
  return (
    <button
      type="button"
      className={'icon-button ' + className}
      title={label}
      aria-label={label}
      {...props}
    >
      <Icon size={size} />
    </button>
  )
}
export function PageTitle({
  title,
  meta,
  children,
  crumb,
}: {
  title: string
  meta?: ReactNode
  children?: ReactNode
  crumb?: ReactNode
}) {
  return (
    <div className="title-row">
      <div className="heading">
        {crumb}
        <h1>{title}</h1>
        {meta && <div className="subtitle">{meta}</div>}
      </div>
      {children && <div className="actions">{children}</div>}
    </div>
  )
}
export function Subhead({
  title,
  count,
  children,
}: {
  title: string
  count?: number
  children?: ReactNode
}) {
  return (
    <div className="subhead">
      <h2>
        {title}
        {count !== undefined && <span className="count">{count}</span>}
      </h2>
      {children && <div className="actions">{children}</div>}
    </div>
  )
}
export function Empty({
  icon: Icon = Grip,
  title,
  description,
  children,
  compact = false,
}: {
  icon?: LucideIcon
  title: string
  description?: string
  children?: ReactNode
  compact?: boolean
}) {
  return (
    <div className={'empty' + (compact ? ' compact-empty' : '')}>
      {!compact && <Icon className="subtle" size={25} />}
      <h3>{title}</h3>
      {description && <p>{description}</p>}
      {children}
    </div>
  )
}
export function Failure({ message, reload }: { message: string; reload?: () => void }) {
  return (
    <div role="alert" className="inline-error">
      <CircleAlert size={16} />
      <span>{message}</span>
      {reload && (
        <Button small variant="ghost" icon={RefreshCw} onClick={reload}>
          Retry
        </Button>
      )}
    </div>
  )
}
export function Wait() {
  return (
    <div className="waiting" role="status">
      <Loader2 size={17} className="spin" />
      Loading…
    </div>
  )
}
export function Load<T>({ data, children }: { data: Remote<T>; children: (result: T) => ReactNode }) {
  return data.error ? (
    <Failure message={data.error} reload={data.reload} />
  ) : data.data === undefined ? (
    <Wait />
  ) : (
    <>{children(data.data)}</>
  )
}
export function Status({ state, label }: { state: string; label?: string }) {
  const map: Record<string, LucideIcon> = {
    accepted: CircleCheck,
    approved: CheckCheck,
    open: Clock,
    promoted: CircleCheck,
    undone: Minus,
    withdrawn: CircleX,
    returned: CircleAlert,
    running: CirclePlay,
    canary: Clock,
    halted: CircleAlert,
    complete: CheckCheck,
    active: CirclePlay,
    queued: CircleDashed,
    paused: Pause,
    blocked: CircleAlert,
    review: Clock,
    cancelled: CircleX,
    interrupted: Pause,
    expired: Clock,
    pass: Check,
    fail: CircleX,
    hold: Pause,
    submitted: CheckCheck,
    failed: CircleX,
    superseded: Minus,
    archived: Minus,
    ready: Circle,
    waiting: Clock,
  }
  const Icon = map[state] || Circle
  return (
    <span className={'status state-' + state}>
      <Icon size={14} />
      {label || (state === 'promoted' ? 'Published' : capitalize(state))}
    </span>
  )
}
export function Priority({ value }: { value: number }) {
  const label = ['None', 'Low', 'Normal', 'High', 'Urgent'][value] || 'Normal'
  return (
    <span
      className={'priority priority-' + value}
      title={label + ' priority'}
      aria-label={label + ' priority'}
    >
      {value === 4 ? (
        <AlertTriangle size={14} />
      ) : !value ? (
        <Minus size={14} />
      ) : (
        <svg viewBox="0 0 14 14" width="14" height="14" aria-hidden="true">
          {[1, 2, 3].map((n) => (
            <rect
              key={n}
              x={1 + (n - 1) * 4.5}
              y={13 - (n * 3 + 2)}
              width="2.6"
              height={n * 3 + 2}
              rx=".65"
              opacity={n <= value ? 1 : 0.22}
              fill="currentColor"
            />
          ))}
        </svg>
      )}
    </span>
  )
}
export function When({ at, full = false }: { at: number; full?: boolean }) {
  const { prefs } = useApp()
  if (!at) return <>—</>
  return (
    <time dateTime={new Date(at).toISOString()} title={date(at, prefs.timezone)}>
      {full ? date(at, prefs.timezone) : relative(at)}
    </time>
  )
}
export function Copy({
  value,
  label = 'Copy',
  compact = false,
}: {
  value: string
  label?: string
  compact?: boolean
}) {
  const [done, set] = useState(false)
  const { notify, play } = useApp()
  const run = async () => {
    try {
      await navigator.clipboard.writeText(value)
      set(true)
      play('button-click')
      setTimeout(() => set(false), 1600)
    } catch {
      notify({
        title: 'Copy unavailable',
        message: 'Select the text to copy it manually.',
        severity: 'error',
      })
    }
  }
  if (compact)
    return (
      <IconButton icon={done ? Check : CopyIcon} size={14} label={done ? 'Copied' : label} onClick={run} />
    )
  return (
    <Button
      small
      onClick={run}
      icon={done ? Check : CopyIcon}
      aria-label={done ? 'Copied' : label}
      title={done ? 'Copied' : label}
    >
      <span>{done ? 'Copied' : label}</span>
    </Button>
  )
}
const CopyIcon = CopyGlyph
export function Identifier({ id, full = false }: { id: string; full?: boolean }) {
  return (
    <span className="identifier" title={id}>
      <code>{full ? id : short(id)}</code>
      <Copy value={id} compact label="Copy identifier" />
    </span>
  )
}
export function Field({
  label,
  hint,
  children,
  wide,
}: {
  label: string
  hint?: ReactNode
  children: ReactNode
  wide?: boolean
}) {
  const id = useId()
  const control =
    isValidElement<Record<string, unknown>>(children) &&
    typeof children.type === 'string' &&
    ['input', 'textarea', 'select'].includes(children.type)
  return (
    <div className={'field' + (wide ? ' full' : '')}>
      {control ? <label htmlFor={id}>{label}</label> : <span>{label}</span>}
      {control
        ? cloneElement(children, { id, 'aria-describedby': hint ? id + '-hint' : undefined })
        : children}
      {hint && <small id={id + '-hint'}>{hint}</small>}
    </div>
  )
}
export function Toggle({
  title,
  detail,
  checked,
  change,
  disabled = false,
}: {
  title: string
  detail?: ReactNode
  checked: boolean
  change: (v: boolean) => void
  disabled?: boolean
}) {
  return (
    <div className="setting-row">
      <div>
        <h3>{title}</h3>
        {detail && <p>{detail}</p>}
      </div>
      <button
        type="button"
        className="toggle"
        role="switch"
        disabled={disabled}
        aria-label={title}
        aria-checked={checked}
        onClick={() => change(!checked)}
      >
        <span />
      </button>
    </div>
  )
}
export function SearchBox({
  value,
  set,
  placeholder = 'Search',
  focus = false,
}: {
  value: string
  set: (v: string) => void
  placeholder?: string
  focus?: boolean
}) {
  return (
    <label className="search-input">
      <Search size={15} />
      <input
        type="search"
        placeholder={placeholder}
        aria-label={placeholder}
        value={value}
        onChange={(e) => set(e.target.value)}
        autoFocus={focus}
      />
      {value && <IconButton label="Clear search" size={14} icon={X} onClick={() => set('')} />}
    </label>
  )
}
export function Select({
  label,
  value,
  change,
  options,
  disabled = false,
}: {
  label: string
  value: string
  change: (v: string) => void
  options: (string | [string, string])[]
  disabled?: boolean
}) {
  return (
    <label className="select-wrap">
      <select
        title={label}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => change(e.target.value)}
      >
        {options.map((o) =>
          Array.isArray(o) ? (
            <option key={o[0]} value={o[0]}>
              {o[1]}
            </option>
          ) : (
            <option key={o} value={o}>
              {capitalize(o)}
            </option>
          ),
        )}
      </select>
      <ChevronDown size={13} />
    </label>
  )
}
export function Pager({
  offset,
  next,
  change,
  limit = 25,
  count,
}: {
  offset: number
  next: number | null
  change: (offset: number) => void
  limit?: number
  count: number
}) {
  if (!offset && !next) return null
  return (
    <div className="pager">
      <span>
        {offset + 1}–{offset + count}
      </span>
      <IconButton
        icon={ChevronLeft}
        label="Previous page"
        disabled={!offset}
        onClick={() => change(Math.max(0, offset - limit))}
      />
      <IconButton
        icon={ChevronRight}
        label="Next page"
        disabled={next === null}
        onClick={() => {
          if (next !== null) change(next)
        }}
      />
    </div>
  )
}
export function ModalFrame({
  title,
  children,
  wide = false,
  dirty = false,
  close: custom,
  description,
}: {
  title: string
  children: ReactNode
  wide?: boolean
  dirty?: boolean
  close?: () => void
  description?: string
}) {
  const { close, play } = useApp()
  const ref = useRef<HTMLDialogElement>(null)
  const label = useId()
  const dismiss = () => {
    if (custom) {
      custom()
      return
    }
    if (dirty) {
      play('unsaved-changes-confirmation')
      if (!confirm('Discard unsaved changes?')) return
    }
    close()
  }
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    document.body.classList.add('modal-open')
    const target = node.querySelector<HTMLElement>(
      '[data-focus], input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea',
    )
    if (target) target.focus()
    return () => {
      node.close()
      document.body.classList.remove('modal-open')
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-labelledby={label}
      className={wide ? 'wide' : ''}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
      onClick={(e) => {
        if (e.target === ref.current) dismiss()
      }}
    >
      <div
        className="dialog-sheet"
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault()
            ;(e.currentTarget.querySelector('form:not([inert])') as HTMLFormElement | null)?.requestSubmit()
          }
        }}
      >
        <div className="dialog-heading">
          <h2 id={label}>{title}</h2>
          <IconButton icon={X} label="Close dialog" onClick={dismiss} />
        </div>
        {description && <p className="dialog-lede">{description}</p>}
        {children}
      </div>
    </dialog>
  )
}
export function ModalForm({
  children,
  submit,
  action,
  danger = false,
  busyLabel = 'Saving…',
  title,
  wide = false,
  description,
  disabled = false,
  cancel,
}: {
  children: ReactNode
  action: string
  danger?: boolean
  submit: (fd: FormData) => Promise<void>
  busyLabel?: string
  title: string
  wide?: boolean
  description?: string
  disabled?: boolean
  cancel?: () => void
}) {
  const [pending, setPending] = useState(false),
    [error, setError] = useState(''),
    [dirty, setDirty] = useState(false)
  const { close, play } = useApp()
  const busy = useRef(false)
  useUnsaved(dirty)
  const send = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    if (busy.current || disabled) return
    busy.current = true
    setPending(true)
    setError('')
    try {
      await submit(new FormData(e.currentTarget))
    } catch (e) {
      setError(explain(e))
      play('invalid-submit')
    } finally {
      setPending(false)
      busy.current = false
    }
  }
  const stop = () => {
    if (!busy.current && (!dirty || confirm('Discard unsaved changes?'))) (cancel ?? close)()
  }
  return (
    <ModalFrame title={title} wide={wide} close={stop} description={description}>
      <form onSubmit={send} onChange={() => setDirty(true)}>
        <div className="modal-fields">{children}</div>
        {error && (
          <div className="form-error">
            <Failure message={error} />
          </div>
        )}
        <div className="dialog-footer">
          <Button variant="ghost" disabled={pending} onClick={stop}>
            Cancel
          </Button>
          <Button variant={danger ? 'danger' : 'primary'} type="submit" disabled={pending || disabled}>
            {pending ? busyLabel : action}
          </Button>
        </div>
      </form>
    </ModalFrame>
  )
}
export function Block({
  children,
  description,
  title,
}: {
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section className="section-block">
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </section>
  )
}
export function Segments({
  value,
  change,
  options,
  label,
  disabledOptions,
}: {
  disabledOptions?: string[]
  value: string
  change: (s: string) => void
  options: (string | [string, string])[]
  label: string
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((item) => {
        const [key, name] = Array.isArray(item) ? item : [item, capitalize(item)]
        return (
          <button
            type="button"
            key={key}
            disabled={disabledOptions?.includes(key)}
            aria-pressed={value === key}
            onClick={() => change(key)}
          >
            {name}
          </button>
        )
      })}
    </div>
  )
}
export function Pinned({ children }: { children: ReactNode }) {
  return <code className="code-block">{children}</code>
}

export function BackTo({ fallback, project, id }: { fallback: View; project?: string; id?: string }) {
  const { go, ws } = useApp()
  const previous = history.state?.scope === ws.actor.org && history.state?.from
  const useBack = previous && Object.hasOwn(sections, previous)
  return (
    <button
      type="button"
      className="back-to inline"
      onClick={() => (useBack ? history.back() : go(fallback, id, { project }))}
    >
      <ArrowLeft size={14} />
      {sections[useBack ? (previous as View) : fallback]}
    </button>
  )
}
export function Facts({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="facts">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  )
}
export function DataBlock({
  value,
  title = 'Record',
  startOpen = false,
}: {
  value: unknown
  title?: string
  startOpen?: boolean
}) {
  const content = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return (
    <details className="data-block unfold" open={startOpen || undefined}>
      <summary>{title}</summary>
      <div className="data-body">
        <Copy compact label={'Copy ' + title} value={content} />
        <pre>{content}</pre>
      </div>
    </details>
  )
}
