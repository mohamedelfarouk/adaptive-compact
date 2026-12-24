import { open } from 'node:fs/promises'

/*
 * The size of a session at the moment this program joins it. The app server tells a client the size only
 * as news after each request of the model, so a client that joins in the middle has none until the next
 * request ends. Codex also writes each size into the session's own record on disk, one JSON line each;
 * the last such line is the size now. Only that line's two numbers are taken; nothing else of the record
 * is kept. The path of the record is marked unstable in the app server's protocol, so every failure here
 * means "no reading yet", which is what the tool says without this file.
 */

export type Seed = { readonly tokens: number; readonly window?: number }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** The last size line in the end of a record. Lines that are cut off or are not JSON are passed over. */
export const readingFromRecord = (tail: string): Seed | undefined => {
  const lines = tail.split('\n')
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]?.trim() ?? ''
    if (line === '' || !line.includes('"token_count"')) continue
    let row: unknown
    try {
      row = JSON.parse(line)
    } catch {
      continue
    }
    if (!isObject(row) || row.type !== 'event_msg' || !isObject(row.payload) || row.payload.type !== 'token_count') continue
    const info = isObject(row.payload.info) ? row.payload.info : undefined
    const last = isObject(info?.last_token_usage) ? info.last_token_usage : undefined
    if (last === undefined || typeof last.total_tokens !== 'number' || !Number.isFinite(last.total_tokens)) continue
    const window = typeof info?.model_context_window === 'number' ? info.model_context_window : undefined
    return { tokens: last.total_tokens, ...(window === undefined ? {} : { window }) }
  }
  return undefined
}

/** The end of a file, at most so many bytes. */
export const tailOf = async (path: string, bytes = 262144): Promise<string> => {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const length = Math.min(size, bytes)
    const buffer = Buffer.alloc(length)
    await file.read(buffer, 0, length, size - length)
    return buffer.toString('utf8')
  } finally {
    await file.close()
  }
}
