// Plays one book at a time and writes down its place as it goes.
//
// An iPhone lets a web page keep playing while it is locked, but not start again once a file has run out.
// So the next file always takes over just before the last one ends, in the same audio element.
import { progress, started, keep, startOf, locate, localFile, read } from './store.js'
import * as plex from './plex.js'
import * as copies from './places.js'
import { chapterAt, placeText } from './text.js'

const el = document.getElementById('audio')
const LOOK_BACK = 10, HANDOVER = 0.3, FETCH_AHEAD = 90, BIGGEST_AHEAD = 150e6, LONGEST_HOLD = 60 * 60e3

export const player = { book: null, chapters: [], position: 0, playing: false, loading: false, sleepAt: null, notice: null, problem: null }
let changed = () => {}
export const onChange = f => { changed = f }
let follower = () => null
/** Sets what chooses the book to play once this one ends. */
export const onEnd = f => { follower = f }

let index = 0            // the file that is open
let settling = false     // a file is opening or a jump is under way: the clock is not to be trusted
let opening = 0          // counts openings, so that a late answer to an old one is ignored
let ahead = null         // the next file, already fetched
let blobUrl = null
let failures = 0, savedAt = 0, reportedAt = 0, lastTick = 0, noticeTimer, stallTimer
let resumeWhenBack = false
let openBlob = null     // the open file, when it is held in memory
let held = false        // silence is playing in place of a paused book
let pausedAt = 0
let chosen = false       // the listener moved to this place while paused, so play starts exactly there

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
  chosen = false
  close()
  findChapters(book)
  announce()
}
function findChapters(book) {
  plex.chapters(book).then(c => { if (player.book === book) { player.chapters = c; announce() } }).catch(() => {})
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
  const back = chosen ? 0 : lookBack(book, player.position, player.chapters)
  chosen = false
  if (back) player.position -= back
  if (held || !el.getAttribute('src')) load(player.position)
  else {
    if (back) move(player.position)
    sound()
  }
  announce()
}

/** How much to hear again after a pause, to pick up the thread. It never goes into an earlier chapter. */
const lookBack = (book, position, chapters) => read('lookBack', true) && started(book.id) ? Math.max(0, Math.min(LOOK_BACK, position - chapters[chapterAt(chapters, position)].start)) : 0

export function pause(stay = true) {
  const was = player.playing
  player.playing = false
  resumeWhenBack = false
  clearTimeout(stallTimer)
  if (was) { writePlace(true); pausedAt = Date.now() }
  // Silence takes over straight from the book: a stop in between could already let the phone sleep.
  if (!stay || !hold()) el.pause()
  announce()
}

/** An iPhone puts a silent app to sleep seconds after its screen goes off, and then play on a headset cannot reach it.
 *  So a book paused with the screen off gives way to silence in the same audio element, for up to an hour. */
function hold() {
  if (player.playing || !document.hidden || !pausedAt || Date.now() - pausedAt > LONGEST_HOLD || !read('stayReady', true)) return false
  opening++
  held = true
  settling = player.loading = false
  if (el.src === silence) return true
  el.loop = true
  el.src = silence ??= URL.createObjectURL(quiet())
  el.defaultPlaybackRate = el.playbackRate = 1
  el.play().catch(() => {})
  return true
}
let silence = null
/** Half a minute of sound far too faint to hear. */
function quiet() {
  const rate = 8000, count = rate * 30, v = new DataView(new ArrayBuffer(44 + count * 2)), text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); v.setUint32(4, 36 + count * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, count * 2, true)
  for (let i = 0; i < count; i += 40) v.setInt16(44 + i * 2, 1, true)
  return new Blob([v], { type: 'audio/wav' })
}
/** To the iPhone the silence is something playing, so it sends "pause" when the headset is pressed to play. */
const pauseOrPlay = () => {
  if (!held || player.playing) pause()
  else if (Date.now() - pausedAt > 700) play()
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
  blobUrl = openBlob = null
  held = false
  pausedAt = 0
}

function move(target) {
  const { book } = player, place = Math.min(Math.max(0, target), Math.max(0, book.duration - 1)), goal = locate(book, place)
  player.position = place
  chosen = !player.playing
  keep(book.id, { position: place, finished: false, lastPlayed: Date.now() / 1000 })
  if (held && !player.playing) return announce()
  if (!held && el.getAttribute('src') && goal.track === index) {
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
  let blob = ahead?.track === track.id ? ahead.blob : held && goal.track === index ? openBlob : null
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
  held = false
  openBlob = what instanceof Blob ? what : null
  blobUrl = openBlob && URL.createObjectURL(openBlob)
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
    if (player.position < book.duration - 30) return recover()
    const then = follow()
    return then ? carryOn(then) : finished()
  }
  const track = book.tracks[index + 1]
  player.position = startOf(book, index + 1)
  keep(book.id, { position: player.position })
  if (ahead?.track === track.id && ahead.blob) put(index + 1, 0, ahead.blob)
  else if (plex.connected()) put(index + 1, 0, plex.stream(track))
  else load(player.position)
  announce()
}

/** The book that follows this one, and where it starts. A sleep timer that is about to run out comes first. */
function follow() {
  if (player.sleepAt !== null && player.sleepAt < 3) return null
  const book = follower(player.book)
  if (!book) return null
  const chapters = read(`chapters.${book.id}`) ?? plex.fileChapters(book), at = Math.min(progress(book.id).position, Math.max(0, book.duration - 1)), place = at - lookBack(book, at, chapters)
  return { book, chapters, place, ...locate(book, place) }
}
/** Goes straight on to another book, in the same breath, so that a locked phone keeps playing. */
function carryOn({ book, chapters, place, track, offset }) {
  const old = player.book, file = book.tracks[track]
  keep(old.id, { finished: true, position: old.duration, lastPlayed: Date.now() / 1000 })
  player.book = book
  player.chapters = chapters
  player.position = place
  if (ahead?.track === file.id && ahead.blob) put(track, offset, ahead.blob)
  else if (plex.connected()) put(track, offset, plex.stream(file))
  else load(place)
  findChapters(book)
  notify(`${old.title} has finished. This is your next favourite.`, 'Stop', pause)
  announce()
  copies.now(old)
}

function forgetAhead() { ahead?.stop.abort(); ahead = null }
/** Fetches the next file before it is needed, so there is no gap for the phone to fall asleep in. */
async function fetchAhead() {
  const inside = player.book.tracks[index + 1], then = inside ? null : follow()
  // The last file must not run out either when another book follows.
  if (!inside) el.loop = Boolean(then)
  const book = then?.book ?? player.book, track = inside ?? then?.book.tracks[then.track]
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
  if (held) {
    if (player.playing) return
    // Safari can go back to saying "playing" by itself once it hears the silence.
    if (media && media.playbackState !== 'paused') media.playbackState = 'paused'
    if (now - pausedAt > LONGEST_HOLD) el.pause()
    return
  }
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
  if (held || el.readyState < 1) return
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
el.addEventListener('playing', () => { clearTimeout(stallTimer); if (!held) pace(); buttons(); announce() })
el.addEventListener('waiting', () => {
  if (held || !player.playing) return
  player.loading = true
  changed()
  clearTimeout(stallTimer)
  stallTimer = setTimeout(() => { if (player.playing && el.readyState < 3) recover() }, 15000)
})
el.addEventListener('error', () => { if (!held && el.getAttribute('src') && player.book) player.playing ? recover() : close() })
// A phone call, or a headset switched off, pauses the sound without asking this page.
let cutAt = 0
el.addEventListener('pause', () => {
  if (held || !player.playing || settling || el.ended || !el.getAttribute('src')) return
  cutAt = Date.now()
  const call = navigator.audioSession?.state === 'interrupted'
  pause(!call)
  resumeWhenBack = call
})
try {
  navigator.audioSession.addEventListener('statechange', () => {
    const { state } = navigator.audioSession
    if (state === 'interrupted' && !player.playing && Date.now() - cutAt < 3000) resumeWhenBack = true
    if (state !== 'active' || player.playing) return
    if (resumeWhenBack) play()
    else if (held && el.paused && Date.now() - pausedAt < LONGEST_HOLD) el.play().catch(() => {})
  })
} catch {}
const saveNow = () => { if (player.playing) writePlace(true); else copies.now(player.book) }
document.addEventListener('visibilitychange', saveNow)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hold(); announce() }
  else if (held && !player.playing) {
    // Puts the book back in place of the silence.
    if (openBlob && locate(player.book, player.position).track === index) load(player.position)
    else { const at = pausedAt; close(); pausedAt = at }
    announce()
  }
})
addEventListener('pagehide', saveNow)

// MARK: lock screen and headset

const media = navigator.mediaSession
/** The iPhone only takes notice of these once sound has started. */
function buttons() {
  if (!media) return
  const on = (name, act) => { try { media.setActionHandler(name, act) } catch {} }
  on('play', play)
  on('pause', pauseOrPlay)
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
  const title = (held && !player.playing ? 'Paused: ' : '') + (many ? c.title : book.title), artist = many ? book.title : book.author
  if (media.metadata?.title !== title || media.metadata?.artist !== artist || (art && !media.metadata.artwork.length)) {
    media.metadata = new MediaMetadata({ title, artist, album: book.title, artwork: art ? [{ src: art, sizes: '800x800', type: 'image/jpeg' }] : [] })
  }
  media.playbackState = player.playing ? 'playing' : 'paused'
  try {
    const duration = c.end - c.start
    media.setPositionState({ duration, playbackRate: held && !player.playing ? 1e-4 : speed(), position: Math.min(duration, Math.max(0, player.position - c.start)) })
  } catch {}
}
