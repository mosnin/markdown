import { describe, it, expect } from "vitest";
import {
  isAbsolutePath,
  normalisePath,
  pathMatches,
  toRepoRelative,
} from "@/server/services/relay_paths";

/**
 * The path rules every relay comparison runs on: claims against edits, and
 * file notes against the file an agent just opened.
 *
 * A false match is worse than a missed one. An agent warned about a collision
 * it does not have, or handed a note about a different file, learns to ignore
 * the warnings and the notes.
 */

describe("normalisePath", () => {
  it("uses forward slashes and drops ./ and trailing slashes", () => {
    expect(normalisePath("./src/charges/")).toBe("src/charges");
    expect(normalisePath("src\\charges\\create.ts")).toBe("src/charges/create.ts");
    expect(normalisePath("/")).toBe("/");
  });
});

describe("isAbsolutePath", () => {
  it("recognises unix, home-redacted and windows paths", () => {
    expect(isAbsolutePath("/home/ada/repo")).toBe(true);
    expect(isAbsolutePath("~/code/repo/src/a.ts")).toBe(true);
    expect(isAbsolutePath("C:/code/repo")).toBe(true);
    expect(isAbsolutePath("src/a.ts")).toBe(false);
  });
});

describe("toRepoRelative", () => {
  it("strips the root from a path inside it", () => {
    expect(toRepoRelative("~/code/repo/src/a.ts", "~/code/repo")).toBe("src/a.ts");
    expect(toRepoRelative("~/code/repo", "~/code/repo/")).toBe(".");
  });

  it("leaves paths outside the root, and relative paths, alone", () => {
    expect(toRepoRelative("~/code/other/src/a.ts", "~/code/repo")).toBe("~/code/other/src/a.ts");
    expect(toRepoRelative("~/code/repo2/a.ts", "~/code/repo")).toBe("~/code/repo2/a.ts");
    expect(toRepoRelative("src/a.ts", "~/code/repo")).toBe("src/a.ts");
    expect(toRepoRelative("src/a.ts", null)).toBe("src/a.ts");
  });
});

describe("pathMatches", () => {
  it("never matches a sibling that shares a prefix", () => {
    expect(pathMatches("src/charges", "src/charges_old.ts")).toBe(false);
    expect(pathMatches("src/charges", "~/code/repo/src/charges_old.ts")).toBe(false);
    expect(pathMatches("~/code/repo/src/charges", "src/charges_old.ts")).toBe(false);
    expect(pathMatches("src/a.ts", "src/a.ts.bak")).toBe(false);
  });

  it("matches a file and the contents of a directory", () => {
    expect(pathMatches("src/charges", "src/charges")).toBe(true);
    expect(pathMatches("src/charges/", "src/charges/create.ts")).toBe(true);
    expect(pathMatches("src/charges/create.ts", "src/charges")).toBe(false);
  });

  it("matches a repo-relative claim against an absolute path from any machine", () => {
    expect(pathMatches("src/charges", "~/code/repo/src/charges/create.ts")).toBe(true);
    expect(pathMatches("src/charges/create.ts", "/srv/ci/repo/src/charges/create.ts")).toBe(true);
    expect(pathMatches("src/charges/create.ts", "~/code/repo/lib/src/charges/create.ts.orig")).toBe(
      false
    );
  });

  it("matches an absolute claim from an old shim against a repo-relative file", () => {
    expect(pathMatches("~/code/repo/src/charges", "src/charges/create.ts")).toBe(true);
    expect(pathMatches("~/code/repo/src/charges/create.ts", "src/charges/create.ts")).toBe(true);
    expect(pathMatches("~/code/repo/src/charges/create.ts", "src/charges")).toBe(false);
  });

  it("does not guess between two absolute paths from different checkouts", () => {
    expect(pathMatches("~/code/repo/src/a.ts", "/srv/ci/repo/src/a.ts")).toBe(false);
  });

  it("matches nothing for empty input", () => {
    expect(pathMatches("", "src/a.ts")).toBe(false);
    expect(pathMatches("src/a.ts", "  ")).toBe(false);
  });
});
