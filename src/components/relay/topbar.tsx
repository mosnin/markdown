"use client";

import type { ReactNode } from "react";
import { ThemeToggle } from "@/components/theme-toggle";

/* ==========================================================================
   The top bar: a breadcrumb on the left, controls on the right, one hairline
   under it. It is the inset card's view header: --header-h is 52px inside the
   card, and it sticks to the card's top while the page scrolls (shell.css).
   It carries the page's one title (the breadcrumb's last segment is the h1)
   and, beside it, one quiet line of context, hidden on a phone. A page draws
   no second title inside the card.
   ========================================================================== */

export function Topbar({
  breadcrumb,
  description,
  actions,
}: {
  breadcrumb?: ReactNode;
  /** One line of context after the title; truncates, and is hidden below `sm`. */
  description?: ReactNode;
  actions?: ReactNode;
}): ReactNode {
  return (
    <header
      data-view-head
      className="flex h-[var(--header-h)] shrink-0 items-center justify-between gap-6 border-b border-hairline bg-canvas px-6"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {breadcrumb}
        {description ? (
          <p className="t-caption hidden min-w-0 flex-1 truncate text-ink-3 sm:block">
            {description}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {actions}
        <ThemeToggle />
      </div>
    </header>
  );
}

/**
 * A breadcrumb trail in the top bar's idiom: ink-3 separators, ink for here.
 * The last segment is the page's title, so it is the page's one h1.
 */
export function Breadcrumb({
  segments,
}: {
  segments: { label: string; href?: string }[];
}): ReactNode {
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-3">
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        return (
          <span
            key={`${segment.label}-${index}`}
            className={last ? "flex min-w-0 items-center gap-3" : "flex shrink-0 items-center gap-3"}
          >
            {index > 0 ? <span className="t-body text-ink-4">/</span> : null}
            {last ? (
              <h1 className="t-body min-w-0 truncate text-ink" aria-current="page">
                {segment.label}
              </h1>
            ) : segment.href ? (
              <a
                href={segment.href}
                className="t-body truncate text-ink-3 transition-colors hover:text-ink"
              >
                {segment.label}
              </a>
            ) : (
              <span className="t-body truncate text-ink-3">{segment.label}</span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
