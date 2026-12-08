/**
 * Path rules for the relay: how a claim, an edited file and a file note are
 * compared.
 *
 * Agents name files in two shapes. Hooks see the absolute path the runtime
 * used (`/home/ada/code/repo/src/x.ts`, stored as `~/code/repo/src/x.ts` once
 * the home directory is redacted); agents calling tools, and current shims,
 * send the path relative to the repository (`src/x.ts`). Two machines only
 * agree on the second shape, so it is the one the relay stores, and these
 * rules exist so rows written in the first shape still match.
 *
 * The rules stay exact. `src/charges` covers `src/charges/create.ts` and never
 * `src/charges_old.ts`: a false match is worse than a missed one, because an
 * agent warned about things that are not true learns to ignore the warnings.
 */

/** Forward slashes, no trailing slash, no leading `./`. */
export function normalisePath(value: string): string {
  let out = value.trim().replace(/\\/g, "/");
  while (out.startsWith("./")) out = out.slice(2);
  if (out.length > 1) out = out.replace(/\/+$/, "");
  return out;
}

/** True for `/abs`, `~/home-relative` and `C:/windows` paths. */
export function isAbsolutePath(value: string): boolean {
  return /^(\/|~(\/|$)|[A-Za-z]:\/)/.test(value);
}

/**
 * `file` relative to `root` when it lies inside it, otherwise `file` as given.
 *
 * Both are normalised first. A root of `~/code/repo` relativises
 * `~/code/repo/src/x.ts` to `src/x.ts`.
 */
export function toRepoRelative(file: string, root: string | null | undefined): string {
  const f = normalisePath(file);
  if (!root) return f;
  const r = normalisePath(root);
  if (!r || r === "/") return f;
  if (f === r) return ".";
  return f.startsWith(`${r}/`) ? f.slice(r.length + 1) : f;
}

/** Exact match, or `container` is a directory holding `file`. */
function contains(container: string, file: string): boolean {
  if (container === file) return true;
  return file.startsWith(`${container}/`);
}

/**
 * Does `resource` (a claim, or a path a note was logged against) cover `file`?
 *
 * Same shape on both sides: exact, or directory prefix.
 *
 * Mixed shapes (one absolute, one repo-relative): the absolute one must end
 * with the relative one at a path boundary. `~/code/repo/src/charges/a.ts` is
 * covered by `src/charges`; `~/code/repo/src/charges_old.ts` is not.
 *
 * Two absolute paths from different checkouts cannot be reconciled without
 * knowing each root; those rows predate repo-relative paths and simply do not
 * match.
 */
export function pathMatches(resource: string, file: string): boolean {
  const r = normalisePath(resource);
  const f = normalisePath(file);
  if (!r || !f) return false;

  const rAbs = isAbsolutePath(r);
  const fAbs = isAbsolutePath(f);
  if (rAbs === fAbs) return contains(r, f);

  if (fAbs) {
    // Relative claim, absolute file: the claim must appear as a whole run of
    // segments inside the file path, then either end it or continue into it.
    return f.endsWith(`/${r}`) || f.includes(`/${r}/`);
  }

  // Absolute claim, relative file: some leading run of the file's segments
  // must be what the claim ends with. Exact or a directory above the file.
  const segments = f.split("/");
  for (let i = 1; i <= segments.length; i++) {
    const prefix = segments.slice(0, i).join("/");
    if (r.endsWith(`/${prefix}`)) return true;
  }
  return false;
}
