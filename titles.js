// Finds books that Plex has named wrongly, and works out the likely right names from the files themselves.
import * as plex from './plex.js'

const same = (a, b) => plain(a) === plain(b)
const plain = s => (s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const words = s => new Set(plain(s).split(' ').filter(w => w.length > 2 && !['the', 'and', 'book', 'unabridged', 'audiobook', 'part', 'chapter'].includes(w)))

/** "01 - Mort_(Unabridged) [2004]" becomes "Mort". */
export const tidy = name => {
  const t = name.replaceAll('_', ' ').replace(/[[{][^\]}]*[\]}]/g, ' ')
    .replace(/\((?:[^)]*(?:unabridged|abridged|audio ?book|kbps|read by|narrat)[^)]*|\s*(?:19|20)\d\d\s*)\)/gi, ' ')
    .replace(/[\s,-]*\b(?:un)?abridged\b/gi, '').replace(/[\s,-]+(?:read|narrated) by .*$/i, '')
    .replace(/^\s*(?:(?:book|vol\.?|volume)\s*)?\d{1,4}(?:\s*[-–]\s*|[.):]\s+)(?=\S)/i, '').replace(/\s+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '')
  return t || name.trim()
}
const disc = /^(?:cd|dis[ck]|part|side)\s*\d+/i, noName = /^(?:track|chapter|part|cd|dis[ck]|audio|untitled|\d)/i

/** Reads a title and author from where a book is kept, such as ["Terry Pratchett", "Mort", "01.mp3"]. */
export function fromPath(path, { one, shared, authors }) {
  const folders = path.slice(0, -1).filter(f => !disc.test(f)), file = tidy(path.at(-1).replace(/\.[a-z0-9]{2,4}$/i, ''))
  const known = name => authors.find(a => same(a, name))
  let name = folders.at(-1), above = folders.slice(0, -1)
  const fileIsBook = !name || shared || (one && folders.length === 1 && !noName.test(file) && !plain(file).includes(plain(tidy(name))) && !plain(tidy(name)).includes(plain(file)))
  if (fileIsBook) { above = folders; name = file }
  let author = above.map(known).find(Boolean) ?? (above.length ? tidy(above[0]) : '')
  let parts = tidy(name).split(/\s+[-–—]\s+/)
  const at = parts.findIndex(p => author && same(p, author) || known(p))
  if (at >= 0 && parts.length > 1) { author ||= known(parts[at]); if (same(parts[at], author)) parts.splice(at, 1) }
  else if (parts.length > 1 && !author) author = parts.shift()
  let title = tidy(parts.at(-1))
  const by = !author && title.match(/^(.+) by (\p{Lu}.+)$/u)
  if (by) [, title, author] = by
  return { title, author }
}

/** Books whose title is shared with another book, or has nothing in common with their own files. */
export function doubtful(books, fine = []) {
  const count = new Map()
  for (const b of books) count.set(plain(b.title), (count.get(plain(b.title)) ?? 0) + 1)
  const shared = [], odd = []
  for (const b of books) {
    if (fine.includes(`${b.id}|${b.title}`)) continue
    if (count.get(plain(b.title)) > 1) { shared.push(b); continue }
    const title = words(b.title), kept = words(b.path?.join(' '))
    if (title.size && kept.size && ![...title].some(w => kept.has(w)) && ![...words(b.author)].some(w => kept.has(w))) odd.push(b)
  }
  return [...shared.sort((a, b) => a.title.localeCompare(b.title)), ...odd]
}
export const isShared = (books, book) => books.filter(b => same(b.title, book.title)).length > 1

/** Possible names for a book, best first. */
export async function suggest(books, book) {
  const wrong = new Set(books.filter(b => isShared(books, b)).map(b => b.author))
  const authors = [...new Set(books.map(b => b.author))].filter(a => !wrong.has(a) && a !== 'Various Artists' && a !== 'Unknown author')
  const folder = b => b.path?.slice(0, -1).join('/')
  const path = book.path?.length ? fromPath(book.path, { one: book.tracks.length === 1, shared: books.some(b => b !== book && folder(b) === folder(book)), authors }) : null
  const tags = await labels(book.tracks[0]).catch(() => null)
  const list = []
  const add = (title, author, from) => {
    title = tidy(title ?? '')
    if (title && !same(title, book.title) && !noName.test(title) && !list.some(x => same(x.title, title))) list.push({ title, author: author?.trim() || '', from })
  }
  add(tags?.album, tags?.author || path?.author, 'file label')
  add(path?.title, path?.author || tags?.author, 'folder name')
  if (book.tracks.length === 1) add(tags?.title, tags?.author || path?.author, 'file label')
  return list
}

// MARK: labels inside the files

async function labels(track) {
  const read = async (from, length) => {
    const answer = await fetch(plex.fileAddress(track), { headers: { Range: `bytes=${from}-${from + length - 1}` }, signal: AbortSignal.timeout(15000) })
    if (answer.status !== 206) throw new Error('Plex did not send part of the file.')
    return new Uint8Array(await answer.arrayBuffer())
  }
  const start = await read(0, 16), four = String.fromCharCode(...start.slice(0, 4))
  if (four.startsWith('ID3')) return id3(start, await read(0, Math.min(262144, 10 + seven(start, 6))))
  if (String.fromCharCode(...start.slice(4, 8)) === 'ftyp') return mp4(read, track.size)
  if (four === 'fLaC' || four === 'OggS') return vorbis(await read(0, 65536))
  return null
}
const seven = (b, i) => b[i] << 21 | b[i + 1] << 14 | b[i + 2] << 7 | b[i + 3]
const big = (b, i) => (b[i] << 24 | b[i + 1] << 16 | b[i + 2] << 8 | b[i + 3]) >>> 0

function id3(head, b) {
  const version = head[3], found = {}
  if (version < 3) return null
  let i = 10
  if (head[5] & 0x40) i += version === 4 ? seven(b, 10) : 4 + big(b, 10)
  while (i + 10 < b.length && b[i]) {
    const name = String.fromCharCode(...b.slice(i, i + 4)), size = version === 4 ? seven(b, i + 4) : big(b, i + 4)
    if (['TALB', 'TPE1', 'TPE2', 'TIT2'].includes(name) && size > 1) {
      const kind = ['latin1', 'utf-16', 'utf-16be', 'utf-8'][b[i + 10]] ?? 'latin1'
      found[name] = new TextDecoder(kind).decode(b.slice(i + 11, i + 10 + size)).split('\0')[0].trim()
    }
    i += 10 + size
  }
  return { album: found.TALB, author: found.TPE2 || found.TPE1, title: found.TIT2 }
}

/** FLAC and OGG files hold lines such as "ALBUM=Mort", each after its length. */
function vorbis(b) {
  const text = new TextDecoder('latin1').decode(b)
  const find = name => {
    const at = text.search(new RegExp(`(?<=[^]{4})${name}=`, 'i'))
    if (at < 4) return undefined
    const size = b[at - 4] | b[at - 3] << 8 | b[at - 2] << 16
    return size > name.length && size < 1000 ? new TextDecoder().decode(b.slice(at + name.length + 1, at + size)).trim() : undefined
  }
  return { album: find('ALBUM'), author: find('ALBUMARTIST') || find('ALBUM_ARTIST') || find('ARTIST'), title: find('TITLE') }
}

async function mp4(read, size) {
  /** Walks the boxes between two places without fetching what is in them. */
  const box = async (name, from, to) => {
    for (let i = from, n = 0; i + 8 <= to && n < 60; n++) {
      const h = await read(i, 16)
      let length = big(h, 0), head = 8
      if (length === 1) { length = big(h, 8) * 2 ** 32 + big(h, 12); head = 16 }
      if (String.fromCharCode(...h.slice(4, 8)) === name) return [i + head, length ? i + length : to]
      if (length < 8) return null
      i += length
    }
    return null
  }
  let at = [0, size || Infinity]
  for (const name of ['moov', 'udta', 'meta', 'ilst']) {
    at = await box(name, ...at)
    if (!at) return null
    if (name === 'meta') at[0] += 4
  }
  const found = {}
  // Pictures sit among the labels, so each label is looked at on its own.
  for (let i = at[0], n = 0; i + 24 < at[1] && n < 60; n++) {
    const h = await read(i, 512), length = big(h, 0), name = String.fromCharCode(...h.slice(4, 8))
    if (length < 8) break
    if (['\u00a9alb', '\u00a9ART', 'aART', '\u00a9nam'].includes(name)) found[name] = new TextDecoder().decode(h.slice(24, Math.min(length, 512))).trim()
    i += length
  }
  return { album: found['\u00a9alb'], author: found.aART || found['\u00a9ART'], title: found['\u00a9nam'] }
}
