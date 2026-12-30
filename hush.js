// Keeps an iPhone from putting this app to sleep while a book is paused.
//
// Seconds after its sound stops, a web app with the screen off is put to sleep, and play on a headset cannot reach it.
// So a sound too faint to hear runs beside the book from the first play, and goes on for an hour after a pause.
// It has an audio element of its own and never changes, so there is no moment without sound.
import { read, write } from './store.js'

const el = document.getElementById('hush')
let beatAt = 0, triedAt = 0

export const hush = {
  LONGEST: 60 * 60e3,
  on: false,
  beat: () => {},
  start() {
    if (!read('stayReady', true)) return this.stop()
    this.on = true
    if (!el.src) el.src = URL.createObjectURL(faint())
    if (el.paused) play()
  },
  stop() {
    if (this.on) note('faint sound off')
    this.on = false
    el.pause()
  }
}
function play() {
  triedAt = beatAt = Date.now()
  el.play().then(() => note('faint sound on'), e => note(`faint sound refused: ${e.name}`))
}
el.addEventListener('timeupdate', () => {
  const now = Date.now()
  if (now - beatAt < 900 || !hush.on) return
  if (!read('stayReady', true)) return hush.stop()
  if (now - beatAt > 5000) note(`asleep for ${Math.round((now - beatAt) / 1000)} s`)
  beatAt = now
  hush.beat()
})
// Safari takes the app to be playing each time the sound goes round to its start.
el.addEventListener('seeked', () => { if (hush.on) hush.beat() })
// A phone call or a headset switched off stops this sound too.
el.addEventListener('pause', () => {
  if (!hush.on) return
  note('the phone stopped the faint sound')
  if (navigator.audioSession?.state !== 'interrupted' && Date.now() - triedAt > 1000) play()
})
try { navigator.audioSession.addEventListener('statechange', () => { if (hush.on && el.paused && navigator.audioSession.state === 'active') play() }) } catch {}
document.addEventListener('visibilitychange', () => { if (hush.on && el.paused) play() })

/** Half a minute of sound far too faint to hear. */
function faint() {
  const rate = 8000, count = rate * 30, v = new DataView(new ArrayBuffer(44 + count * 2)), text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)))
  text(0, 'RIFF'); v.setUint32(4, 36 + count * 2, true); text(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true)
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, 'data'); v.setUint32(40, count * 2, true)
  for (let i = 0; i < count; i += 40) v.setInt16(44 + i * 2, 1, true)
  return new Blob([v], { type: 'audio/wav' })
}

// What the phone did, for when something goes wrong where nobody can look.
const lines = read('log', [])
export function note(text) {
  lines.push(`${new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' })}  ${text}`)
  if (lines.length > 150) lines.splice(0, lines.length - 150)
  write('log', lines)
}
export const log = () => [...lines].reverse().join('\n') || 'Nothing yet.'
