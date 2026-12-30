// Everything the app asks of Plex and Open Library.
import { read, write, forget } from './store.js'
import { plainTitle } from './text.js'

export class Problem extends Error { constructor(kind, text) { super(text); this.kind = kind } }

const id = read('client') ?? [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('')
write('client', id)
const me = { 'X-Plex-Client-Identifier': id, 'X-Plex-Product': 'Audiobooks', 'X-Plex-Version': '1.0', 'X-Plex-Platform': 'Web', 'X-Plex-Device-Name': 'Audiobooks on iPhone' }
const session = crypto.getRandomValues(new Uint32Array(2)).join('')

// Set by the tests, which talk to a throwaway server.
const fixed = read('fixedServer')
let account = read('token'), server = read('server'), base = null, key = null
// Where Plex last answered, so covers kept on the phone can show before it answers again.
let lastBase = read('base')

export const signedIn = () => Boolean(account || fixed)
export const serverName = () => fixed ? 'Test server' : server?.name

async function ask(address, query = {}, options = {}) {
  const { wait = 30, ...rest } = options
  const answer = await fetch(`${address}?${new URLSearchParams(query)}`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(wait * 1000), ...rest })
  if (answer.status === 401) throw new Problem('signedOut', 'Plex needs you to sign in again. Your places are kept.')
  if (!answer.ok) throw new Problem('answer', `Plex answered with error ${answer.status}.`)
  return answer.json()
}

// Signing in: Plex shows its own page, and hands this app a key once the listener agrees.
export async function newPin() {
  const pin = await ask('https://plex.tv/api/v2/pins', { strong: 'true', ...me }, { method: 'POST' })
  const page = 'https://app.plex.tv/auth#?' + new URLSearchParams({ clientID: id, code: pin.code, 'context[device][product]': 'Audiobooks' })
  return { id: pin.id, code: pin.code, page, until: Date.now() + 25 * 60e3 }
}
export async function checkPin(pin) {
  const { authToken } = await ask(`https://plex.tv/api/v2/pins/${pin.id}`, { code: pin.code, ...me })
  if (!authToken) return false
  account = authToken
  write('token', account)
  return true
}
export async function servers() {
  const all = await ask('https://plex.tv/api/v2/resources', { includeHttps: 1, includeRelay: 1, 'X-Plex-Token': account, ...me })
  return all.filter(s => s.provides.includes('server'))
}
export function chooseServer(chosen) { server = chosen; base = null; write('server', chosen) }
export function signOut() { for (const n of ['token', 'server', 'section', 'books', 'base']) forget(n); account = server = base = lastBase = null }

/** Finds the quickest address that answers: home network, then the internet, then Plex's slow relay. */
export async function connect() {
  if (fixed) { found(fixed.url); key = fixed.token; return }
  base = null
  if (!server) throw new Problem('unreachable', 'No Plex server has been chosen.')
  if (await reach()) return
  // The PC may have a new address since last time.
  const now = (await servers()).find(s => s.clientIdentifier === server.clientIdentifier)
  if (now) chooseServer(now)
  if (!now || !await reach()) throw new Problem('unreachable', "Can't reach your PC. Check that it is on and Plex is running.")
}
async function reach() {
  key = server.accessToken ?? account
  const rank = c => c.relay ? 2 : c.local ? 0 : 1
  const tries = server.connections.filter(c => c.uri.startsWith('https:')).sort((a, b) => rank(a) - rank(b)).map(async c => {
    // This page may not be allowed to read the answer yet, but any answer shows that the address works.
    await fetch(`${c.uri}/identity`, { mode: 'no-cors', signal: AbortSignal.timeout(6000) })
    return c
  })
  const first = await Promise.any(tries).catch(() => null)
  if (!first) return false
  const soon = new Promise(r => setTimeout(r, 1000, null))
  const better = rank(first) ? await Promise.race([Promise.any(tries.slice(0, server.connections.filter(c => c.uri.startsWith('https:') && rank(c) < rank(first)).length)).catch(() => null), soon]) : null
  found((better ?? first).uri)
  return true
}
function found(address) { base = lastBase = address; write('base', address) }
export const connected = () => Boolean(base)
/** How the PC was found, for the log. */
export const way = () => { const c = server?.connections?.find(c => c.uri === base); return !c ? 'found' : c.relay ? "found through Plex's relay" : c.local ? 'found on the home network' : 'found over the internet' }
/** Asks for the start of a file that would not play, to learn why. A key that Plex no longer takes is fetched again. */
export async function check(track) {
  try {
    const answer = await fetch(at(track.key), { headers: { Range: 'bytes=0-1' }, signal: AbortSignal.timeout(8000) })
    answer.body?.cancel()
    if (answer.status !== 401 || fixed) return `answer ${answer.status}`
    const now = (await servers()).find(s => s.clientIdentifier === server?.clientIdentifier)
    if (now) { chooseServer(now); await connect() }
    return 'key refused, new one fetched'
  } catch (e) { return `no answer (${e.name})` }
}
const at = (path, query = {}) => `${base ?? lastBase}${path}?${new URLSearchParams({ ...query, 'X-Plex-Token': key ?? '', ...me })}`

async function get(path, query = {}, options = {}, again = false) {
  if (!base) await connect()
  try {
    return (await ask(base + path, { ...query, 'X-Plex-Token': key, ...me }, options)).MediaContainer
  } catch (e) {
    if (e.kind === 'signedOut' && !again && !fixed) {
      // Plex may only have changed the key to this one server. The account's own key can fetch the new one.
      const now = (await servers()).find(s => s.clientIdentifier === server?.clientIdentifier)
      if (now) { chooseServer(now); return get(path, query, options, true) }
    }
    if (e instanceof Problem) throw e
    // Plex refuses to be read by web pages it does not know. A blind request tells that apart from a PC that is off.
    const alive = await fetch(`${base}/identity`, { mode: 'no-cors', signal: AbortSignal.timeout(6000) }).then(() => true, () => false)
    if (alive) throw new Problem('notAllowed', 'Plex does not let this page read your library yet.')
    base = null
    throw new Problem('unreachable', "Can't reach your PC. Check that it is on and Plex is running.")
  }
}
/** Adds this page to the web pages that Plex answers. Plex acts on it after its next restart. */
export async function allowThisPage() {
  // Plex carries out the change, but the browser hides its answer from this page, so an error here means nothing.
  await fetch(at('/:/prefs', { allowedHttpOrigins: location.origin }), { method: 'PUT' }).catch(() => {})
}

export const libraries = async () => ((await get('/library/sections')).Directory ?? []).filter(s => s.type === 'artist').map(s => ({ key: s.key, title: s.title }))

export async function library(section) {
  const all = async type => {
    const found = []
    for (;;) {
      const page = await get(`/library/sections/${section}/all`, { type, 'X-Plex-Container-Start': found.length, 'X-Plex-Container-Size': 500 })
      found.push(...page.Metadata ?? [])
      if (!page.Metadata?.length || found.length >= (page.totalSize ?? 0)) return found
    }
  }
  const [albums, files, sections] = await Promise.all([all(9), all(10), get('/library/sections')])
  const roots = (sections.Directory?.find(s => s.key === section)?.Location ?? []).map(l => pieces(l.path))
  const byAlbum = Map.groupBy ? Map.groupBy(files, f => f.parentRatingKey) : files.reduce((m, f) => m.set(f.parentRatingKey, [...m.get(f.parentRatingKey) ?? [], f]), new Map())
  return albums.map(a => {
    const tracks = (byAlbum.get(a.ratingKey) ?? []).filter(f => f.Media?.[0]?.Part?.[0]).map(f => {
      const media = f.Media[0], part = media.Part[0], container = part.container ?? media.container ?? '', codec = media.audioCodec ?? ''
      return {
        id: f.ratingKey, title: f.title, disc: f.parentIndex ?? 1, number: f.index ?? 0, duration: (f.duration ?? 0) / 1000, size: part.size ?? 0,
        key: part.key, ext: part.key.split('.').pop().toLowerCase(), mime: kinds[container] ?? '', convert: !(container in kinds) || !codecs.has(codec),
        plexOffset: (f.viewOffset ?? 0) / 1000, plexViewedAt: f.lastViewedAt ?? 0
      }
    }).sort((x, y) => x.disc - y.disc || x.number - y.number || x.key.localeCompare(y.key))
    return {
      id: a.ratingKey, title: a.title, sortTitle: a.titleSort ?? a.title, author: a.parentTitle ?? 'Unknown author', year: a.year ?? null,
      path: inside(roots, pieces(byAlbum.get(a.ratingKey)?.find(f => f.ratingKey === tracks[0]?.id)?.Media[0].Part[0].file ?? '')),
      summary: a.summary ?? '', thumb: a.thumb ?? a.parentThumb ?? null, addedAt: a.addedAt ?? 0, tracks, duration: tracks.reduce((s, t) => s + t.duration, 0)
    }
  }).filter(b => b.tracks.length)
}
const pieces = path => path.split(/[\\/]+/).filter(Boolean)
/** Where a file is kept, counted from the library's own folder. */
const inside = (roots, path) => path.slice(Math.max(0, ...roots.filter(r => r.every((p, i) => p.toLowerCase() === path[i]?.toLowerCase())).map(r => r.length)))

/** Corrects a book in Plex itself, so that every Plex app shows it, and Plex will not change it back. */
export async function rename(book, { title, author, wrongBook }) {
  const put = async (path, query) => {
    const answer = await fetch(at(path, query), { method: 'PUT', signal: AbortSignal.timeout(60000) })
    if (!answer.ok) throw new Problem('answer', `Plex answered with error ${answer.status}.`)
  }
  const sortTitle = title.replace(/^(the|an?)\s+(?=\S)/i, '')
  // The description and year came with the wrong name, so they go too.
  const rest = wrongBook ? { 'summary.value': '', 'summary.locked': 1, 'originallyAvailableAt.value': '', 'originallyAvailableAt.locked': 1, 'year.value': 0, 'year.locked': 1 } : {}
  await put(`/library/metadata/${book.id}`, { 'title.value': title, 'title.locked': 1, 'titleSort.value': sortTitle, 'titleSort.locked': 1, ...rest })
  if (author && author !== book.author) await put(`/library/sections/${read('section').key}/all`, { type: 9, id: book.id, 'artist.title.value': author })
  Object.assign(book, { title, sortTitle, author: author || book.author }, wrongBook ? { summary: '', year: null } : {})
}

// What an iPhone opens itself. Plex converts the rest while they play.
const kinds = { mp3: 'audio/mpeg', mp4: 'audio/mp4', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', adts: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', aiff: 'audio/aiff' }
const codecs = new Set(['mp3', 'aac', 'he-aac', 'alac', 'flac', 'pcm', ''])

export const fileChapters = book => {
  const names = new Set(book.tracks.map(t => t.title)), useNames = names.size === book.tracks.length && !(names.size === 1 && names.has(book.title))
  let start = 0
  return book.tracks.map((t, i) => ({ title: useNames && t.title ? t.title : `Chapter ${i + 1}`, start, end: start += t.duration }))
}
export async function chapters(book) {
  const known = read(`chapters.${book.id}`)
  if (known && Math.abs(known.at(-1).end - book.duration) < 5) return known
  const plain = fileChapters(book)
  // A book in many files has a file for each chapter. A few long files may hold chapters inside.
  if (book.tracks.length > 12) return plain
  const lists = await Promise.all(book.tracks.map(async (t, i) => {
    const item = (await get(`/library/metadata/${t.id}`, { includeChapters: 1 })).Metadata?.[0]
    const inside = (item?.Chapter ?? []).filter(c => c.endTimeOffset > c.startTimeOffset)
    if (inside.length < 2) return [plain[i]]
    return inside.map((c, n) => ({ title: c.tag?.trim() || `Chapter ${n + 1}`, start: plain[i].start + c.startTimeOffset / 1000, end: plain[i].start + c.endTimeOffset / 1000 }))
  }))
  const all = lists.flat()
  if (all.length === plain.length) return plain
  write(`chapters.${book.id}`, all)
  return all
}

// A playlist whose description holds text for this app.
export const notes = async title => ((await get('/playlists', { playlistType: 'audio' })).Metadata ?? []).filter(p => p.title === title)
  .sort((a, b) => a.addedAt - b.addedAt).map(p => ({ id: p.ratingKey, text: p.summary ?? '' }))
export async function newNote(title, track) {
  const { machineIdentifier } = await get('/identity')
  const made = await get('/playlists', { type: 'audio', title, smart: 0, uri: `server://${machineIdentifier}/com.plexapp.plugins.library/library/metadata/${track.id}` }, { method: 'POST' })
  return made.Metadata[0].ratingKey
}
export async function writeNote(id, text, leaving = false) {
  const answer = await fetch(at(`/playlists/${id}`, { summary: text }), { method: 'PUT', keepalive: leaving, signal: leaving ? undefined : AbortSignal.timeout(20000) })
  if (!answer.ok) throw new Problem('answer', `Plex answered with error ${answer.status}.`)
}
/** Forgets only the key, so that signing in again carries on as before. */
export function forgetKey() { forget('token'); account = null }

export const cover = book => book.thumb && (base ?? lastBase) ? at('/photo/:/transcode', { url: book.thumb, width: 800, height: 800, minSize: 1, upscale: 1 }) : null
export const fileAddress = track => at(track.key)
export function stream(track) {
  if (!track.convert) return at(track.key)
  const one = crypto.getRandomValues(new Uint32Array(2)).join('')
  return at('/music/:/transcode/universal/start.m3u8', {
    path: `/library/metadata/${track.id}`, mediaIndex: 0, partIndex: 0, protocol: 'hls', directPlay: 0, directStream: 1, directStreamAudio: 1,
    musicBitrate: 192, maxAudioBitrate: 192, session: one, 'X-Plex-Session-Identifier': one,
    'X-Plex-Client-Profile-Extra': 'add-transcode-target(type=musicProfile&context=streaming&protocol=hls&container=mpegts&audioCodec=aac)'
  })
}
/** Tells Plex where the listener is, so other Plex apps can show it too. */
export function report(track, offset, playing) {
  if (!base) return
  const path = `/library/metadata/${track.id}`
  fetch(at('/:/timeline', {
    ratingKey: track.id, key: path, identifier: 'com.plexapp.plugins.library', time: Math.floor(offset * 1000), duration: Math.floor(track.duration * 1000),
    state: playing ? 'playing' : 'paused', 'X-Plex-Session-Identifier': session
  }), { mode: 'no-cors', keepalive: true }).catch(() => {})
}

// A reader score and a description. Goodreads closed its service to apps in 2020, so these come from Open Library.
export const goodreads = book => 'https://www.goodreads.com/search?' + new URLSearchParams({ q: `${plainTitle(book.title)} ${book.author}` })
export const infoName = book => `${plainTitle(book.title)}|${book.author}`.toLowerCase()
export async function bookInfo(book) {
  const known = read('info', {}), name = infoName(book)
  if (known[name]) return known[name]
  const { docs } = await ask('https://openlibrary.org/search.json', { title: plainTitle(book.title), author: book.author, limit: 5, fields: 'key,ratings_average,ratings_count,first_publish_year' })
  const info = {}
  // The edition most readers have rated is the one people mean.
  const doc = docs.sort((a, b) => (b.ratings_count ?? 0) - (a.ratings_count ?? 0))[0]
  if (doc) {
    Object.assign(info, { score: doc.ratings_average, ratings: doc.ratings_count, year: doc.first_publish_year })
    const { description } = await ask(`https://openlibrary.org${doc.key}.json`).catch(() => ({}))
    let text = (description?.value ?? description ?? '').replaceAll('\r', '')
    for (const mark of ['\n----', '\n([source', '([source', '\n[1]:']) text = text.split(mark)[0]
    info.summary = text.replace(/\[([^\]]+)\](\([^)]*\)|\[\d+\])/g, '$1').trim()
  }
  write('info', { ...read('info', {}), [name]: info })
  return info
}
