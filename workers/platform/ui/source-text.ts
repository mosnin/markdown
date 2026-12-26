import { Bot, FileCode2, FileText, BookOpenCheck } from 'lucide-react'
export const sourceIcon = (kind: string) =>
  kind === 'agent' ? Bot : kind === 'skill' ? BookOpenCheck : kind === 'file' ? FileCode2 : FileText

// An unchanged textarea must round-trip the original bytes. Browsers normalize
// line breaks. Restore uniform CRLF/CR for deliberate edits as well.
export function editorText(value: FormDataEntryValue | null, original = '') {
  const text = String(value ?? '').replace(/\r\n?/g, '\n')
  if (text === original.replace(/\r\n?/g, '\n')) return original
  if (original.includes('\r\n') && !/[\r\n]/.test(original.replaceAll('\r\n', '')))
    return text.replaceAll('\n', '\r\n')
  if (original.includes('\r') && !original.includes('\n')) return text.replaceAll('\n', '\r')
  return text
}
export function downloadBody(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
