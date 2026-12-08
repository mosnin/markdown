import type { ReactNode } from "react";
import { NavSidebar } from "@/components/relay/nav-sidebar";
import "@/components/relay/shell.css";

/**
 * The chassis: a window, the navigation rail on the window's own ground, and
 * beside it ONE inset card the page scrolls in. Geometry is in shell.css.
 *
 * Deliberately simpler than the reference's collapsible variant. Poggle's rail
 * carries eight links, not a company's whole department tree, so the collapse
 * affordance would be chrome that solves a problem this product does not have.
 * The top bar is rendered by each page rather than here, because what belongs
 * in it — the breadcrumb, the page's own actions — is the page's business; it
 * is the card's first row, the view header.
 * Adapted from yoji (Apache-2.0); see THIRD_PARTY_NOTICES.md.
 */
export function AppShell({
  children,
  workspaceName,
}: {
  children: ReactNode;
  workspaceName: string;
}): ReactNode {
  return (
    <div className="app-win flex min-h-dvh bg-canvas">
      {/* The first tab stop on every app page: invisible until focused, then a
          real button, so a keyboard user skips the rail in one press. */}
      <a
        href="#main"
        className="t-caption-medium focus-ring-canvas sr-only rounded-8 border border-strong bg-raised px-4 text-ink outline-none focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:inline-flex focus:h-9 focus:items-center"
      >
        Skip to content
      </a>

      <NavSidebar workspaceName={workspaceName} />

      <div className="app-card">
        <main
          id="main"
          tabIndex={-1}
          className="flex flex-1 flex-col outline-none"
        >
          {children}
        </main>
      </div>
    </div>
  );
}
