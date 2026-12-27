// Keeps a second copy of every place in Plex, so signing out, or an iPhone that clears this app's storage, loses nothing.
// Plex has no storage for apps, so the copy is written in the description of a playlist made for it.
import { places, take, read, write, onKeep } from './store.js'
import * as plex from './plex.js'

const TITLE = 'Audiobooks app (keeps your places)', ROOM = 28000, EVERY = 30e3
const age = p => p.changed ?? p.lastPlayed ?? 0

// Only marks that need no escaping in an address, where every character counts.
const pack = all => {
  let text = 'v1'
  for (const [id, p] of Object.entries(all).sort((a, b) => age(b[1]) - age(a[1]))) {
    const one = '*' + [id, +p.position.toFixed(1), p.finished ? 1 : 0, Math.round(age(p)), Math.round(p.lastPlayed ?? 0), p.speed ?? 1, (p.bookmarks ?? []).map(b => +b.toFixed(1)).join('-'), p.favourite ? 1 : 0].join('_')
    if (text.length + one.length > ROOM) break
    text += one
  }
  return text
}
const unpack = text => Object.fromEntries((text.startsWith('v1*') ? text.slice(3).split('*') : []).map(one => {
  const [id, position, finished, changed, lastPlayed, speed, marks, favourite] = one.split('_')
  return [id, { position: +position, finished: finished === '1', changed: +changed, lastPlayed: +lastPlayed, speed: +speed || 1, bookmarks: marks ? marks.split('-').map(Number) : [], favourite: favourite === '1' }]
}).filter(([, p]) => Number.isFinite(p.position)))

/** The newer record of each book wins. A phone that has only just been set up must not outrank what Plex remembers. */
export function merge(here, there, firstTime) {
  const all = { ...here }
  for (const [id, p] of Object.entries(there)) {
    const mine = here[id]
    if (!mine || Math.round(age(p)) > Math.round(age(mine)) || (firstTime && !mine.finished && mine.position < p.position)) all[id] = p
  }
  return all
}

export const copy = { savedAt: read('copiedAt'), failed: false }
let unsaved = true, running = null, playlist = null, last = null, tried = 0
onKeep(() => { unsaved = true })

/** Brings places in from Plex, then sends out any that are newer here. Calls `changed` with the books that moved. */
export function sync(book, changed = () => {}) {
  running ??= (async () => {
    tried = Date.now()
    try {
      const found = await plex.notes(TITLE), there = found.reduce((all, n) => merge(all, unpack(n.text), false), {})
      const moved = Object.entries(merge(places(), there, !read('synced'))).filter(([id, p]) => p !== places()[id])
      for (const [id, p] of moved) take(id, p)
      if (moved.length) changed(moved.map(([id]) => id))
      unsaved = false
      const text = pack(places())
      if (found[0]?.text !== text && text !== 'v1') {
        playlist = found[0]?.id ?? await plex.newNote(TITLE, book.tracks[0])
        await plex.writeNote(playlist, text)
      } else playlist = found[0]?.id ?? null
      last = text
      write('synced', true)
      copy.savedAt = Date.now()
      copy.failed = false
      write('copiedAt', copy.savedAt)
      return true
    } catch (e) {
      unsaved = copy.failed = true
      console.warn('Places not copied to Plex yet:', e.message)
      return false
    } finally { running = null }
  })()
  return running
}
/** Called as a book plays: copies places every half minute. */
export const soon = book => { if (unsaved && read('synced') && Date.now() - tried > EVERY) sync(book) }
/** Called when the listener pauses or leaves, when there may be no time to ask Plex first. */
export function now(book) {
  if (!unsaved || !book) return
  if (running) return void running.then(() => now(book))
  if (!playlist) return void sync(book)
  const text = pack(places())
  if (text === last) return
  plex.writeNote(playlist, text, true).then(() => { last = text; copy.savedAt = Date.now(); write('copiedAt', copy.savedAt) }, () => { unsaved = true })
  unsaved = false
}
