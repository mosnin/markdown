import { expect, it } from "vitest";
import { buildZip, parseZip } from "@/lib/zip";

it("exports deterministic regular files readable only by their owner on Unix", () => {
  const files = { "private/Check.md": "Résumé • 東京", "notes.txt": "Reference" };
  const archive = buildZip(files);
  expect(buildZip(files)).toEqual(archive);
  expect(Object.fromEntries(parseZip(archive))).toEqual(files);
  let offset = archive.readUInt32LE(archive.length - 6);
  for (const name of Object.keys(files)) {
    expect(archive.readUInt32LE(offset)).toBe(0x02014b50);
    const size = archive.readUInt16LE(offset + 28);
    expect(archive.subarray(offset + 46, offset + 46 + size).toString()).toBe(name);
    expect(archive.readUInt16LE(offset + 14)).toBe(0x21);
    expect(archive.readUInt32LE(offset + 38) >>> 16).toBe(0o100600);
    const local = archive.readUInt32LE(offset + 42);
    expect(archive.readUInt16LE(local + 12)).toBe(0x21);
    offset += 46 + size;
  }
});
