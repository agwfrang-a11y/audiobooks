// Keeps an iPhone from putting this app to sleep while a book is paused.
//
// Seconds after its sound stops, a web app with the screen off is put to sleep, and play on a headset cannot reach it.
// So a sound too faint to hear runs beside the book from the first play, and goes on for three hours after a pause.
// It has an audio element of its own and never changes, so there is no moment without sound.
// It is started again whenever the phone stops it.
import { read, write } from './store.js'

const el = document.getElementById('hush')
let beatAt = 0      // when the sound was last known to be running
let tries = 0, nextTry = 0

export const hush = {
  LONGEST: 3 * 60 * 60e3,
  on: false,
  beat: () => {},
  start() {
    if (!read('stayReady', true)) return this.stop()
    this.on = true
    if (el.paused || !running()) { tries = 0; play() }
  },
  stop() {
    if (this.on) note('faint sound off')
    this.on = false
    beatAt = 0
    el.pause()
  }
}
const running = () => Date.now() - beatAt < 4000
function play() {
  // A sound that is stuck, as after the phone has slept, only starts again from a fresh file.
  if (!el.src || !el.paused || tries > 1) el.src = file ??= URL.createObjectURL(faint())
  nextTry = Date.now() + Math.min(30, 2 ** tries++) * 1000
  el.play().then(() => note('faint sound on'), e => { if (tries < 5) note(`faint sound refused: ${e.name}`) })
}
let file = null, clock = 0
/** Starts the sound again whenever it is not running. An iPhone can stop it several times over one press of a headset. */
function keep() {
  if (hush.on && !el.paused && el.currentTime !== clock) {
    clock = el.currentTime
    if (beatAt && !running()) note('awake again')
    beatAt = Date.now()
  }
  if (hush.on && !running() && Date.now() >= nextTry) play()
}
setInterval(keep, 1000)

el.addEventListener('timeupdate', () => {
  const now = Date.now()
  if (now - beatAt < 900 || !hush.on || el.paused) return
  if (!read('stayReady', true)) return hush.stop()
  if (now > nextTry + 8000) tries = 0
  beatAt = now
  hush.beat()
})
// Safari takes the app to be playing each time the sound goes round to its start.
el.addEventListener('seeked', () => { if (hush.on) hush.beat() })
// A press of the headset, a phone call or a headset switched off can stop this sound too.
el.addEventListener('pause', () => {
  if (!hush.on || !el.paused) return
  note('the phone stopped the faint sound')
  beatAt = 0
  keep()
})
try { navigator.audioSession.addEventListener('statechange', keep) } catch {}
document.addEventListener('visibilitychange', () => { nextTry = 0; keep() })

/** Five minutes of sound far too faint to hear. */
function faint() {
  const rate = 8000, count = rate * 300, v = new DataView(new ArrayBuffer(44 + count * 2)), text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); v.setUint32(4, 36 + count * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, count * 2, true)
  for (let i = 0; i < count; i += 40) v.setInt16(44 + i * 2, 1, true)
  return new Blob([v], { type: 'audio/wav' })
}

// What the phone did, for when something goes wrong where nobody can look.
const lines = read('log', [])
const time = at => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })
let missed = 0
export function note(text) {
  // Written down at the first sign of life after a sleep.
  if (hush.on && beatAt && !running() && missed !== beatAt) { missed = beatAt; lines.push(`${time(Date.now())}  asleep since ${time(beatAt)}`) }
  lines.push(`${time(Date.now())}  ${text}`)
  if (lines.length > 150) lines.splice(0, lines.length - 150)
  write('log', lines)
}
export const log = () => [...lines].reverse().join('\n') || 'Nothing yet.'
