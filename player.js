// Plays one book at a time and writes down its place as it goes.
//
// An iPhone lets a web page keep playing while it is locked, but not start again once a file has run out.
// So the next file always takes over just before the last one ends, in the same audio element.
import { progress, started, keep, startOf, locate, localFile, read } from './store.js'
import * as plex from './plex.js'
import * as copies from './places.js'
import { chapterAt, placeText } from './text.js'

const el = document.getElementById('audio')
const HANDOVER = 0.3, FETCH_AHEAD = 90, BIGGEST_AHEAD = 150e6

export const player = { book: null, chapters: [], position: 0, playing: false, loading: false, sleepAt: null, notice: null, problem: null }
let changed = () => {}
export const onChange = f => { changed = f }

let index = 0            // the file that is open
let settling = false     // a file is opening or a jump is under way: the clock is not to be trusted
let opening = 0          // counts openings, so that a late answer to an old one is ignored
let ahead = null         // the next file, already fetched
let blobUrl = null
let failures = 0, savedAt = 0, reportedAt = 0, lastTick = 0, noticeTimer, stallTimer
let resumeWhenBack = false

try { navigator.audioSession.type = 'playback' } catch {}

export const chapter = () => player.chapters[chapterAt(player.chapters, player.position)]
export const speed = () => player.book ? progress(player.book.id).speed : 1
export const placeIn = book => player.book?.id === book.id ? player.position : progress(book.id).position

// MARK: controls

/** Shows a book as the current one without starting it, as when the app opens. */
export function prepare(book) {
  player.book = book
  player.position = Math.min(progress(book.id).position, Math.max(0, book.duration - 1))
  player.chapters = plex.fileChapters(book)
  player.sleepAt = null
  close()
  plex.chapters(book).then(c => { if (player.book === book) { player.chapters = c; announce() } }).catch(() => {})
  announce()
}

export function refreshNames() { player.chapters = player.chapters.length > 1 ? player.chapters : plex.fileChapters(player.book); announce() }

/** Leaves no book open, as after signing out. */
export function clear() { close(); player.book = null; player.playing = false; player.position = 0 }

export function start(book) {
  if (player.book?.id === book.id) { if (!player.playing) play(); return }
  const old = player.book, place = player.position, chapters = player.chapters
  pause()
  if (progress(book.id).finished) keep(book.id, { finished: false, position: 0 })
  prepare(book)
  play()
  if (old && started(old.id)) notify(`Your place in ${old.title} is kept: ${placeText(place, chapters)}.`, 'Switch back', () => start(old))
}

export const toggle = () => player.playing ? pause() : play()

export function play() {
  const { book } = player
  if (!book) return
  player.problem = null
  player.playing = true
  lastTick = Date.now()
  if (progress(book.id).finished) { keep(book.id, { finished: false, position: 0 }); player.position = 0; close() }
  const back = lookBack()
  if (back) player.position -= back
  if (!el.getAttribute('src')) load(player.position)
  else {
    if (back) move(player.position)
    sound()
  }
  announce()
}

/** After a break, a few seconds are heard again to pick up the thread, but never from an earlier chapter. */
function lookBack() {
  const { book, position } = player, { lastPlayed } = progress(book.id), away = Date.now() / 1000 - lastPlayed
  if (!read('lookBack', true) || !lastPlayed || away < 60) return 0
  return Math.max(0, Math.min(away < 600 ? 5 : away < 3600 ? 10 : 20, position - chapter().start))
}

export function pause() {
  const was = player.playing
  player.playing = false
  resumeWhenBack = false
  clearTimeout(stallTimer)
  el.pause()
  if (was) writePlace(true)
  announce()
}

export const skip = seconds => move(player.position + seconds)

/** To the next chapter, or to the start of this one, and from there to the one before. */
export function turnChapter(by) {
  const { chapters, position } = player, here = chapterAt(chapters, position)
  const to = by > 0 ? here + 1 : position - chapters[here].start > 4 ? here : here - 1
  if (to < chapters.length) jump(chapters[Math.max(0, to)].start)
}

/** A jump the listener may want to take back. */
export function jump(target) {
  const was = player.position, { chapters } = player
  move(target)
  if (was > 5 && Math.abs(was - target) > 60) notify(`You were at ${placeText(was, chapters)}.`, 'Go back', () => move(was))
}

export function setSpeed(value) {
  keep(player.book.id, { speed: value })
  pace()
  announce()
}
export function sleep(seconds) { player.sleepAt = seconds; changed() }
export const sleepAtChapterEnd = () => sleep(Math.max(1, (chapter().end - player.position) / speed()))

export function bookmark() {
  const { book, position } = player, { bookmarks } = progress(book.id)
  if (!bookmarks.some(b => Math.abs(b - position) < 2)) keep(book.id, { bookmarks: [...bookmarks, position].sort((a, b) => a - b) })
  changed()
}

export function notify(text, button, act) {
  player.notice = { text, button, act: () => { player.notice = null; act(); changed() } }
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { player.notice = null; changed() }, 9000)
  changed()
}

// MARK: loading and moving

function close() {
  opening++
  settling = false
  player.loading = false
  failures = 0
  forgetAhead()
  el.pause()
  el.removeAttribute('src')
  el.load()
  if (blobUrl) URL.revokeObjectURL(blobUrl)
  blobUrl = null
}

function move(target) {
  const { book } = player, place = Math.min(Math.max(0, target), Math.max(0, book.duration - 1)), goal = locate(book, place)
  player.position = place
  keep(book.id, { position: place, finished: false, lastPlayed: Date.now() / 1000 })
  if (el.getAttribute('src') && goal.track === index) {
    settling = true
    wanted = goal.offset
    tries = 0
    el.currentTime = goal.offset
  } else if (el.getAttribute('src') || player.playing) load(place)
  announce()
}

async function load(place) {
  const { book } = player, goal = locate(book, place), mine = ++opening, track = book.tracks[goal.track]
  settling = true
  player.loading = true
  // The current file keeps the sound channel open until the new one is ready to take over.
  let blob = ahead?.track === track.id ? ahead.blob : null
  if (!blob) {
    blob = await localFile(book, track)
    if (mine !== opening) return
  }
  if (!blob && !plex.connected()) {
    try { await plex.connect() } catch { return mine === opening && recover() }
    if (mine !== opening) return
  }
  put(goal.track, goal.offset, blob ?? plex.stream(track))
}

/** Opens a file in the audio element at once, with no waiting, as a locked phone requires. */
function put(track, offset, what) {
  const old = blobUrl
  blobUrl = what instanceof Blob ? URL.createObjectURL(what) : null
  index = track
  settling = true
  forgetAhead()
  el.src = blobUrl ?? what
  // Never let a file run to its natural end, which would close the sound channel.
  el.loop = track < player.book.tracks.length - 1
  if (offset > 0.5) el.currentTime = offset
  wanted = offset
  tries = 0
  pace()
  if (player.playing) sound()
  else el.load()
  if (old) URL.revokeObjectURL(old)
}
let wanted = null, tries = 0   // where the open file should be, until it gets there

function pace() {
  el.preservesPitch = true
  el.defaultPlaybackRate = el.playbackRate = speed()
}

function sound() {
  el.play().then(pace).catch(e => {
    if (e.name === 'AbortError') return
    if (e.name === 'NotAllowedError') { player.playing = player.loading = false; announce() }
  })
}

function next() {
  const { book } = player
  if (index + 1 >= book.tracks.length) {
    // A dropped connection can look like the end of the file.
    return player.position < book.duration - 30 ? recover() : finished()
  }
  const track = book.tracks[index + 1]
  player.position = startOf(book, index + 1)
  keep(book.id, { position: player.position })
  if (ahead?.track === track.id && ahead.blob) put(index + 1, 0, ahead.blob)
  else if (plex.connected()) put(index + 1, 0, plex.stream(track))
  else load(player.position)
  announce()
}

function forgetAhead() { ahead?.stop.abort(); ahead = null }
/** Fetches the next file before it is needed, so there is no gap for the phone to fall asleep in. */
async function fetchAhead() {
  const { book } = player, track = book.tracks[index + 1]
  if (!track || ahead?.track === track.id) return
  const mine = ahead = { track: track.id, blob: null, stop: new AbortController() }
  try {
    let blob = await localFile(book, track)
    if (!blob && !track.convert && track.size < BIGGEST_AHEAD && plex.connected()) {
      const answer = await fetch(plex.fileAddress(track), { signal: mine.stop.signal })
      if (answer.ok) blob = new Blob([await answer.blob()], { type: track.mime })
    }
    mine.blob = blob
  } catch {}
}

function finished() {
  const { book } = player
  player.playing = false
  player.position = book.duration
  keep(book.id, { finished: true, position: book.duration, lastPlayed: Date.now() / 1000 })
  close()
  announce()
  copies.now(book)
}

/** Finds the PC again after a lost connection, and carries on from the same place. */
async function recover() {
  const mine = ++opening
  settling = player.loading = true
  if (++failures > 6) {
    close()
    player.playing = false
    player.problem = 'Lost the connection to your PC. Your place is saved.'
    return announce()
  }
  changed()
  if (failures > 1) await new Promise(r => setTimeout(r, Math.min(20, 2 ** (failures - 1)) * 1000))
  if (mine !== opening) return
  await plex.connect().catch(() => {})
  if (mine === opening) load(player.position)
}

// MARK: keeping track

function tick() {
  const now = Date.now(), passed = Math.min(2, (now - lastTick) / 1000), { book } = player
  lastTick = now
  if (!player.playing || settling || !book || el.paused) return
  const time = el.currentTime, length = book.tracks[index].duration, before = chapter(), start = startOf(book, index)
  // The file went round to its start: it was let go a moment too late.
  if (el.loop && time < 2 && player.position - start > length - 3) return next()
  player.position = Math.min(book.duration, start + time)
  failures = 0
  const end = Number.isFinite(el.duration) ? el.duration : length
  if (el.loop && end - time < HANDOVER * speed()) return next()
  if (end - time < FETCH_AHEAD) fetchAhead()
  if (player.sleepAt !== null && (player.sleepAt -= passed) <= 0) { player.sleepAt = null; return pause() }
  writePlace(false)
  if (chapter() !== before) announce()
  else changed()
}

function writePlace(force) {
  if (!player.book || settling) return
  const now = Date.now(), { book, position } = player
  if (force || now - savedAt >= 5000) { savedAt = now; keep(book.id, { position, lastPlayed: now / 1000 }) }
  if (force) copies.now(book)
  else copies.soon(book)
  if (force || now - reportedAt >= 10000) {
    reportedAt = now
    const at = locate(book, position)
    plex.report(book.tracks[at.track], at.offset, player.playing)
  }
}

el.addEventListener('timeupdate', tick)
// A page that is on show can be more exact about when a file ends.
setInterval(() => { if (player.playing && document.visibilityState === 'visible') tick() }, 100)
el.addEventListener('ended', () => { if (player.playing) next() })
const ready = () => {
  if (el.readyState < 1) return
  if (settling && wanted !== null && Math.abs(el.currentTime - wanted) > 2) {
    // Never take a file that opened at its start for the listener's place.
    if (el.seeking) return
    if (++tries > 6) return recover()
    el.currentTime = wanted
    return
  }
  wanted = null
  if (el.seeking || el.readyState < 3) return
  if (settling || player.loading) { settling = player.loading = false; announce() }
}
for (const name of ['loadedmetadata', 'seeked', 'canplay', 'playing']) el.addEventListener(name, ready)
el.addEventListener('playing', () => { clearTimeout(stallTimer); pace(); buttons(); announce() })
el.addEventListener('waiting', () => {
  if (!player.playing) return
  player.loading = true
  changed()
  clearTimeout(stallTimer)
  stallTimer = setTimeout(() => { if (player.playing && el.readyState < 3) recover() }, 15000)
})
el.addEventListener('error', () => { if (el.getAttribute('src') && player.book) player.playing ? recover() : close() })
// A phone call, or a headset switched off, pauses the sound without asking this page.
el.addEventListener('pause', () => {
  if (!player.playing || settling || el.ended || !el.getAttribute('src')) return
  pause()
  resumeWhenBack = true
})
try {
  navigator.audioSession.addEventListener('statechange', () => {
    if (navigator.audioSession.state === 'active' && resumeWhenBack && el.paused) play()
  })
} catch {}
const saveNow = () => { if (player.playing) writePlace(true); else copies.now(player.book) }
document.addEventListener('visibilitychange', saveNow)
addEventListener('pagehide', saveNow)

// MARK: lock screen and headset

const media = navigator.mediaSession
/** The iPhone only takes notice of these once sound has started. */
function buttons() {
  if (!media) return
  const on = (name, act) => { try { media.setActionHandler(name, act) } catch {} }
  on('play', play)
  on('pause', pause)
  on('seekbackward', d => skip(-(d.seekOffset || 30)))
  on('seekforward', d => skip(d.seekOffset || 30))
  on('seekto', d => jump((chapter()?.start ?? 0) + d.seekTime))
  on('previoustrack', null)
  on('nexttrack', null)
}

function announce() {
  changed()
  const { book } = player
  if (!media || !book) return
  const c = chapter(), many = player.chapters.length > 1, art = plex.cover(book)
  const title = many ? c.title : book.title, artist = many ? book.title : book.author
  if (media.metadata?.title !== title || media.metadata?.artist !== artist || (art && !media.metadata.artwork.length)) {
    media.metadata = new MediaMetadata({ title, artist, album: book.title, artwork: art ? [{ src: art, sizes: '800x800', type: 'image/jpeg' }] : [] })
  }
  media.playbackState = player.playing ? 'playing' : 'paused'
  try {
    const duration = c.end - c.start
    media.setPositionState({ duration, playbackRate: speed(), position: Math.min(duration, Math.max(0, player.position - c.start)) })
  } catch {}
}
