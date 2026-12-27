// Words, times and colours. Nothing here touches the page or the network.
export const clock = seconds => {
  const s = Math.floor(Math.max(0, seconds)), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, r = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`
}
export const long = seconds => {
  const total = Math.round(Math.max(0, seconds) / 60), h = Math.floor(total / 60), m = total % 60
  return h ? (m ? `${h} h ${m} min` : `${h} h`) : `${m} min`
}
export const capital = s => s.charAt(0).toUpperCase() + s.slice(1)

export const chapterAt = (chapters, at) => Math.max(0, chapters.findLastIndex(c => c.start <= at + 0.01))
export const placeText = (at, chapters) => {
  if (chapters.length < 2) return clock(at)
  const i = chapterAt(chapters, at)
  return `chapter ${i + 1}, ${clock(at - chapters[i].start)}`
}

/** "Dracula (Unabridged) [2008]: A Novel" becomes "Dracula". */
export const plainTitle = title => {
  let t = title.replace(/\s*[([][^)\]]*[)\]]/g, '').replace(/[\s,:-]*\bunabridged\b/gi, '')
  if (t.indexOf(':') > 3) t = t.slice(0, t.indexOf(':'))
  return t.trim() || title
}

const palette = [[38, 51, 107], [13, 89, 102], [117, 31, 56], [77, 41, 115], [51, 74, 36]]
export const fallbackColor = text => palette[[...text].reduce((n, c) => (n * 31 + c.codePointAt(0)) & 0xffff, 0) % palette.length]
export const css = ([r, g, b]) => `rgb(${r} ${g} ${b})`

const line = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
const contrastWithWhite = ([r, g, b]) => 1.05 / (0.2126 * line(r) + 0.7152 * line(g) + 0.0722 * line(b) + 0.05)

/** The strongest colour in a picture, darkened until white text is easy to read on it outdoors. */
export function leadingColor(px) {
  const bins = Array.from({ length: 18 }, () => [0, 0, 0, 0]), all = [0, 0, 0, 0]
  const add = (bin, w, r, g, b) => { bin[0] += w; bin[1] += r * w; bin[2] += g * w; bin[3] += b * w }
  for (let i = 0; i < px.length; i += 4) {
    if (!px[i + 3]) continue
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]], top = Math.max(r, g, b), spread = top - Math.min(r, g, b)
    add(all, 1, r, g, b)
    if (spread <= 30) continue
    let hue = top === r ? (g - b) / spread : top === g ? 2 + (b - r) / spread : 4 + (r - g) / spread
    if (hue < 0) hue += 6
    add(bins[Math.min(17, Math.floor(hue * 3))], spread / 255, r, g, b)
  }
  if (!all[0]) return null // The picture had not been drawn yet.
  const best = bins.reduce((a, b) => b[0] > a[0] ? b : a), use = best[0] > all[0] * 0.03 ? best : all
  let color = use.slice(1).map(v => v / use[0])
  while (contrastWithWhite(color) < 7) color = color.map(v => v * 0.95)
  return color.map(Math.round)
}
