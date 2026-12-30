// What stays on the phone: places in books, settings, and downloaded files.
const prefix = 'audiobooks.'
export const read = (name, or = null) => { try { return JSON.parse(localStorage.getItem(prefix + name)) ?? or } catch { return or } }
// Copies of things that Plex can send again. They make way when the phone gives this app no more room.
const spare = name => /^(books|info|colors|log|chapters\..*)$/.test(name)
export function write(name, value) {
  const text = JSON.stringify(value)
  try { localStorage.setItem(prefix + name, text) } catch (e) {
    console.warn('No room to save', name, e)
    if (spare(name)) return
    for (const key of Object.keys(localStorage)) if (key.startsWith(prefix) && spare(key.slice(prefix.length))) localStorage.removeItem(key)
    try { localStorage.setItem(prefix + name, text) } catch (e) { console.error('Could not save', name, e) }
  }
}
export const forget = name => localStorage.removeItem(prefix + name)

// A book's record is only ever changed by that book, so playing something else cannot lose it.
const records = read('progress', {})
let kept = () => {}
export const onKeep = f => { kept = f }
export const places = () => records
const blank = { position: 0, finished: false, lastPlayed: 0, speed: 1, bookmarks: [], favourite: false }
export const progress = id => ({ ...blank, ...records[id] })
export const started = id => { const p = progress(id); return p.position > 0 && !p.finished }
export function keep(id, change) {
  take(id, { ...progress(id), changed: Date.now() / 1000, ...change })
  kept()
}
/** Puts in a whole record that came from somewhere else. */
export function take(id, record) {
  records[id] = record
  write('progress', records)
}
/** Books started in another app begin from Plex's place, which never replaces one kept here. */
export function adoptPlexPlaces(books) {
  for (const book of books) {
    if (records[book.id]) continue
    const last = book.tracks.filter(t => t.plexOffset > 0).sort((a, b) => b.plexViewedAt - a.plexViewedAt)[0]
    if (last) keep(book.id, { position: startOf(book, book.tracks.indexOf(last)) + last.plexOffset, lastPlayed: last.plexViewedAt, changed: last.plexViewedAt })
  }
}

export const startOf = (book, index) => book.tracks.slice(0, index).reduce((sum, t) => sum + t.duration, 0)
export function locate(book, at) {
  let left = Math.max(0, at)
  for (const [i, t] of book.tracks.entries()) {
    if (left < t.duration || i === book.tracks.length - 1) return { track: i, offset: Math.min(left, t.duration) }
    left -= t.duration
  }
}

// Downloads. Files are kept in pieces, so a dropped connection only costs the last piece.
const open = new Promise((done, failed) => {
  const ask = indexedDB.open('audiobooks', 1)
  ask.onupgradeneeded = () => ask.result.createObjectStore('pieces')
  ask.onsuccess = () => done(ask.result)
  ask.onerror = () => failed(ask.error)
})
open.catch(() => {})
const db = async (mode, act) => {
  const tx = (await open).transaction('pieces', mode), ask = act(tx.objectStore('pieces'))
  return new Promise((done, failed) => { tx.oncomplete = () => done(ask.result); tx.onerror = tx.onabort = () => failed(tx.error ?? ask.error ?? new Error('The phone could not save this.')) })
}
const PIECE = 8 * 1024 * 1024
const range = id => IDBKeyRange.bound([id, 0], [id, Infinity])

export const saved = new Set(read('saved', []))
export const active = new Map()
export const failed = new Set()

export async function download(book, address, changed) {
  if (active.has(book.id)) return
  const stop = new AbortController()
  active.set(book.id, { share: 0, stop })
  failed.delete(book.id)
  changed()
  navigator.storage?.persist?.()
  try {
    let before = 0
    for (const track of book.tracks) {
      const have = await db('readonly', s => s.count(range(track.id)))
      for (let n = have, size = Infinity; n * PIECE < size; n++) {
        const answer = await fetch(address(track), { headers: { Range: `bytes=${n * PIECE}-${(n + 1) * PIECE - 1}` }, signal: stop.signal })
        if (answer.status === 416) break
        if (answer.status !== 206) throw new Error(`Plex answered ${answer.status}`)
        const piece = await answer.blob()
        // Safari keeps a Blob on disk, but refuses one in a private tab, where plain bytes still work.
        await db('readwrite', s => s.put(piece, [track.id, n])).catch(async () => { const bytes = await piece.arrayBuffer(); return db('readwrite', s => s.put(bytes, [track.id, n])) })
        size = piece.size < PIECE ? 0 : track.size || Infinity
        const share = Math.min(1, (n * PIECE + piece.size) / (track.size || Infinity))
        active.get(book.id).share = (before + track.duration * share) / book.duration
        changed()
      }
      before += track.duration
    }
    saved.add(book.id)
    write('saved', [...saved])
  } catch (e) {
    if (e.name !== 'AbortError') { console.error(e); failed.add(book.id) }
  }
  active.delete(book.id)
  changed()
}
export async function remove(book) {
  active.get(book.id)?.stop.abort()
  saved.delete(book.id)
  failed.delete(book.id)
  write('saved', [...saved])
  for (const track of book.tracks) await db('readwrite', s => s.delete(range(track.id)))
}
export async function localFile(book, track) {
  if (!saved.has(book.id)) return null
  const pieces = await db('readonly', s => s.getAll(range(track.id))).catch(() => [])
  return pieces.length ? new Blob(pieces, { type: track.mime }) : null
}
