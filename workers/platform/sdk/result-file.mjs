import { parseMaterial } from '../shared/material.ts'
// File paths come from the local command line only. The proof never names a
// file, a host or a credential. Never replace an existing reviewer's copy.
import { constants } from 'node:fs'
import { open, link, unlink } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { coreEncode } from '../shared/rubric.ts'
import { byteLimit } from '../shared/result-format.ts'
import { PoggleError } from './errors.mjs'

export async function saveResultFile(path, file) {
  return savePrivate(path, () => JSON.stringify(file))
}
export async function saveGradePacket(path, packet) {
  return savePrivate(path, () => coreEncode(packet))
}
async function savePrivate(path, encode) {
  const temp = join(dirname(path), '.poggle-' + randomUUID() + '.tmp')
  let handle,
    created = false
  try {
    const bytes = Buffer.from(encode())
    if (bytes.length > byteLimit) throw new PoggleError('archive_limit')
    handle = await open(temp, 'wx', 0o600)
    created = true
    await handle.writeFile(bytes)
    await handle.sync()
    await handle.close()
    handle = undefined
    // Same-directory hard link provides exclusive publication of complete bytes.
    await link(temp, path)
  } catch (e) {
    if (e instanceof PoggleError) throw e
    throw new PoggleError(e?.code === 'EEXIST' ? 'archive_exists' : 'archive_write_failed')
  } finally {
    if (handle) await handle.close().catch(() => {})
    if (created) await unlink(temp).catch(() => {})
  }
}
export async function loadResultFile(path) {
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size < 1) throw new PoggleError('invalid_archive')
    if (stat.size > byteLimit) throw new PoggleError('archive_limit')
    const bytes = Buffer.alloc(stat.size + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    if (offset !== stat.size) throw new PoggleError('archive_changed')
    return parseMaterial(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)))
  } catch (e) {
    if (e instanceof PoggleError) throw e
    throw new PoggleError('archive_read_failed')
  } finally {
    if (handle) await handle.close().catch(() => {})
  }
}
