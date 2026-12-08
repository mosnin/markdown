"use client";

import Link from "next/link";
import {
  createContext,
  useContext,
  useId,
  useState,
  type ReactNode,
} from "react";
import { ArrowRight, ChevronDown, EyeOff } from "@/components/jiggicons";
import { cn } from "@/lib/utils";
import "@/components/ui/list-group.css";

/* ==========================================================================
   Grouped lists: one list in named groups. Each group has a 36px header that
   sticks under the view header while its own rows scroll. The chevron and
   the title fold the group, the count follows the title, and an open link and
   a hide control show on hover and keyboard focus. A hidden group waits in a
   row of chips under the list until it is shown again. Fold and hide state
   belongs to the page view and is not stored. Geometry is in list-group.css.
   Adapted from yoji (Apache-2.0); see THIRD_PARTY_NOTICES.md.
   ========================================================================== */

type GroupsState = {
  hidden: readonly string[];
  hide: (id: string, title: string) => void;
};

const GroupsContext = createContext<GroupsState | null>(null);

export function ListGroups({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}): ReactNode {
  const [hidden, setHidden] = useState<{ id: string; title: string }[]>([]);
  const state: GroupsState = {
    hidden: hidden.map((entry) => entry.id),
    hide: (id, title) =>
      setHidden((prev) =>
        prev.some((entry) => entry.id === id) ? prev : [...prev, { id, title }],
      ),
  };
  return (
    <GroupsContext.Provider value={state}>
      <div className={cn("list-groups", className)}>
        {children}
        {hidden.length > 0 ? (
          <div className="list-groups-tray">
            <span className="t-caption text-ink-3">Hidden</span>
            {hidden.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className="focus-ring-canvas t-caption list-groups-chip outline-none"
                onClick={() =>
                  setHidden((prev) => prev.filter((p) => p.id !== entry.id))
                }
              >
                {entry.title}
                <span className="sr-only">, show this group</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </GroupsContext.Provider>
  );
}

export function ListGroup({
  id,
  title,
  count,
  countLabel,
  openHref,
  openLabel,
  children,
}: {
  id: string;
  title: string;
  /** The real number of records in the group. */
  count?: number;
  /** Read after the count by assistive tech, e.g. "briefs". */
  countLabel?: string;
  /** Where the group's own page is, when it has one. */
  openHref?: string;
  openLabel?: string;
  children: ReactNode;
}): ReactNode {
  const groups = useContext(GroupsContext);
  const [folded, setFolded] = useState(false);
  const rowsId = useId();
  if (groups?.hidden.includes(id)) return null;

  return (
    <section className="list-group" data-folded={folded || undefined}>
      <h2 className="list-group-head">
        <button
          type="button"
          className="focus-ring-canvas list-group-toggle outline-none"
          aria-expanded={!folded}
          aria-controls={rowsId}
          onClick={() => setFolded((value) => !value)}
        >
          <span className="list-group-chev" aria-hidden="true">
            <ChevronDown />
          </span>
          <span className="t-label-caps truncate text-ink-2">{title}</span>
          {typeof count === "number" ? (
            <span className="t-mono-micro shrink-0 text-ink-3">
              {count}
              {countLabel ? (
                <span className="sr-only"> {countLabel}</span>
              ) : null}
            </span>
          ) : null}
        </button>
        {openHref ? (
          <Link
            href={openHref}
            className="focus-ring-canvas list-group-act outline-none"
            aria-label={openLabel ?? `Open ${title}`}
            title={openLabel ?? `Open ${title}`}
          >
            <ArrowRight aria-hidden="true" />
          </Link>
        ) : null}
        {groups ? (
          <button
            type="button"
            className="focus-ring-canvas list-group-act outline-none"
            aria-label={`Hide ${title}`}
            title={`Hide ${title}`}
            onClick={() => groups.hide(id, title)}
          >
            <EyeOff aria-hidden="true" />
          </button>
        ) : null}
      </h2>
      <div className="list-group-rows" id={rowsId} inert={folded || undefined}>
        <div>{children}</div>
      </div>
    </section>
  );
}
