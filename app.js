// The screens. Each one is drawn as text and swapped in whole; the player's moving parts are updated in place.
import * as store from './store.js'
import * as plex from './plex.js'
import * as p from './player.js'
import * as copies from './places.js'
import { log } from './hush.js'
import * as titles from './titles.js'
import { clock, long, capital, chapterAt, placeText, fallbackColor, leadingColor, css } from './text.js'

const { player } = p, { progress, started, read, write } = store
const $ = id => document.getElementById(id)
const page = $('page'), bar = $('bar'), sheet = $('sheet')
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

let signInAgain = false
let books = read('books', []), section = read('section'), message = null, setup = null, busy = false
let view = { filter: 'All', sort: 'Title', rows: false, ...read('view', {}) }, search = '', wholeText = false
const colors = read('colors', {})

const icons = {
  play: '<path d="M7 4.2v15.6c0 .9 1 1.5 1.8 1L21 13c.7-.5.7-1.5 0-2L8.8 3.200C8 2.7 7 3.3 7 4.200z"/>',
  pause: '<rect x="5" y="3.5" width="5" height="17" rx="1.3"/><rect x="14" y="3.5" width="5" height="17" rx="1.3"/>',
  down: '<path d="m5 9 7 7 7-7" class="line"/>', back: '<path d="m15 5-7 7 7 7" class="line"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01" class="line"/>',
  grid: '<rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="8" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/><rect x="13" y="13" width="8" height="8" rx="1.5"/>',
  settings: '<path d="M4 7h9M18 7h2M4 17h2M11 17h9" class="line"/><circle cx="15.5" cy="7" r="2.5" class="line"/><circle cx="8.5" cy="17" r="2.5" class="line"/>',
  listening: '<path d="M4 15v-3a8 8 0 0 1 16 0v3" class="line"/><rect x="2.5" y="13.5" width="5" height="7.5" rx="2"/><rect x="16.5" y="13.5" width="5" height="7.5" rx="2"/>',
  library: '<rect x="3" y="4" width="4.5" height="16" rx="1"/><rect x="9" y="4" width="4.5" height="16" rx="1"/><rect x="16" y="4.3" width="4.5" height="16" rx="1" transform="rotate(-12 18 12)"/>',
  heart: '<path d="M12 20.300C5.500 15.800 3 12.400 3 8.900A4.900 4.900 0 0 1 12 6.200a4.900 4.900 0 0 1 9 2.700c0 3.500-2.500 6.900-9 11.400z" class="line"/>',
  before: '<path d="M6 5v14M19 5.500 10 12l9 6.500z" class="line"/>', after: '<path d="M18 5v14M5 5.500 14 12l-9 6.500z" class="line"/>',
  out: '<path d="M7 17 17 7M9 7h8v8" class="line"/>'
}
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`
const turn = forward => `<svg viewBox="0 0 48 48" aria-hidden="true"${forward ? ' class="flip"' : ''}><path d="M24 8a17 17 0 1 1-12.5 5.5" class="line"/><path d="m25 1.5-9 6.5 9 6.500z"/></svg><b>30</b>`

// MARK: small pieces

const find = id => books.find(b => b.id === id)
const color = b => css(colors[b.id] ?? fallbackColor(b.title))
const cover = (b, cls = '') => {
  const src = plex.cover(b)
  return `<span class="cover ${cls}" style="background:${color(b)}"><i>${esc(b.title)}</i>${src ? `<img src="${esc(src)}" alt="" loading="lazy" crossorigin data-color="${b.id}">` : ''}</span>`
}
const left = b => Math.max(0, b.duration - p.placeIn(b))
const share = b => progress(b.id).finished ? 1 : b.duration ? p.placeIn(b) / b.duration : 0
const line = (b, fill) => `<span class="line-track"><span style="width:${Math.min(100, share(b) * 100)}%;background:${fill}"></span></span>`
const status = b => progress(b.id).finished ? 'Finished' : p.placeIn(b) > 0 ? `${long(left(b))} left` : long(b.duration)
const format = b => `${b.tracks[0].ext.toUpperCase()}, ${b.tracks.length === 1 ? 'one file' : `${b.tracks.length} files`}`
const heart = b => `<button class="heart" data-do="favourite" data-id="${b.id}" aria-label="Favourite" aria-pressed="${progress(b.id).favourite}">${icon('heart')}</button>`
const goingRow = b => `<div class="going"><a href="#/book/${b.id}">${cover(b)}<span><b>${esc(b.title)}</b><small>${status(b)}</small>${share(b) ? line(b, color(b)) : ''}</span></a><button class="round" style="background:${color(b)}" data-do="start" data-id="${b.id}" aria-label="Play ${esc(b.title)}">${icon('play')}</button></div>`
const chapterLine = () => {
  const c = p.chapter(), n = player.chapters.length
  if (n < 2) return player.book.author
  return /^chapter/i.test(c.title) ? `${c.title} of ${n}` : `${chapterAt(player.chapters, player.position) + 1}. ${c.title}`
}
const inOrder = {
  Title: (a, b) => a.sortTitle.localeCompare(b.sortTitle, undefined, { numeric: true }),
  Author: (a, b) => a.author.split(' ').at(-1).localeCompare(b.author.split(' ').at(-1)) || inOrder.Title(a, b),
  Newest: (a, b) => b.addedAt - a.addedAt, Shortest: (a, b) => a.duration - b.duration, Longest: (a, b) => b.duration - a.duration
}
const fits = {
  All: () => true, Started: b => started(b.id), New: b => !progress(b.id).position && !progress(b.id).finished,
  Finished: b => progress(b.id).finished, 'On phone': b => store.saved.has(b.id)
}
const favourites = () => books.filter(b => progress(b.id).favourite).sort((a, b) => progress(a.id).finished - progress(b.id).finished || progress(b.id).lastPlayed - progress(a.id).lastPlayed || inOrder.Title(a, b))
/** The favourite that starts when a book ends: the next one down the list that can be reached. */
const upNext = now => read('playNext', true) ? favourites().find(b => b.id !== now?.id && !progress(b.id).finished && (store.saved.has(b.id) || (navigator.onLine && plex.connected()))) : undefined
const onTheGo = () => books.filter(b => started(b.id)).sort((a, b) => progress(b.id).lastPlayed - progress(a.id).lastPlayed)

// The strongest colour of each cover, for its screens.
document.addEventListener('load', async e => {
  const img = e.target, id = img.dataset?.color
  if (!id || colors[id]) return
  const c = Object.assign(document.createElement('canvas'), { width: 32, height: 32 }).getContext('2d')
  try {
    await img.decode().catch(() => {})
    c.drawImage(img, 0, 0, 32, 32)
    const found = leadingColor(c.getImageData(0, 0, 32, 32).data)
    if (!found || colors[id]) return
    colors[id] = found
    write('colors', colors)
    draw()
  } catch (error) { console.warn('No colour from a cover', error) }
}, true)
document.addEventListener('error', e => { if (e.target.dataset?.color) e.target.remove() }, true)

// MARK: screens

const route = () => location.hash.slice(2).split('/')
const go = to => { location.hash = '#/' + to }

const screens = {
  '': () => {
    const b = player.book
    if (!b) return `<div class="empty"><h1>${busy ? 'Finding your books' : 'No books yet'}</h1><p>${esc(message ?? (busy ? 'This can take a moment the first time.' : 'Add audiobooks to your Plex library and they will show here.'))}</p>${busy ? '' : '<button class="plain" data-do="refresh">Try again</button>'}</div>`
    const going = onTheGo().filter(x => x !== b), fresh = books.filter(fits.New).filter(x => x !== b).sort(inOrder.Newest)
    return `<div class="tinted hero" style="background:${color(b)}">
        <h1>${progress(b.id).position > 0 ? 'Carry on listening' : 'Ready to start'}</h1>
        <button class="now" data-do="open-player">${cover(b, 'shadow')}<span><b class="title">${esc(b.title)}</b><span class="chapter-line"></span><b><span class="left"></span> left</b></span></button>
        ${line(b, '#fff')}
        <button class="big" style="color:${color(b)}" data-do="toggle"></button>
      </div>
      ${going.length ? `<section><h2>Also on the go</h2>${going.slice(0, 8).map(goingRow).join('')}</section>` : ''}
      ${fresh.length ? `<section class="fresh"><header><h2>Not started yet</h2><a href="#/library">See all</a></header><div class="shelf">${fresh.slice(0, 20).map(x => `<a href="#/book/${x.id}" aria-label="${esc(x.title)}">${cover(x)}</a>`).join('')}</div></section>` : ''}
      ${message ? `<p class="soft pad">${esc(message)}</p>` : ''}${signInButton()}`
  },

  favourites: () => {
    const list = favourites(), then = upNext(player.book), away = list.filter(canKeep).filter(b => !store.saved.has(b.id))
    return `<header class="library-top"><h1>Favourites</h1></header>
      ${then ? `<p class="pad soft then">When your book ends, ${esc(then.title)} starts by itself.</p>` : ''}
      ${list.length ? `<div class="pad">${list.map(goingRow).join('')}</div>` : `<p class="pad soft">Open a book and tap the heart to keep it here.</p><div class="pad"><a class="pill first" href="#/library">Open the library</a></div>`}
      ${away.length || fetching ? `<div class="pad"><button class="row strong" data-do="download-favourites">${fetching || `Download ${list.length === away.length ? away.length === 1 ? 'it' : 'them all' : away.length === 1 ? 'the other one' : `the other ${away.length}`} to this phone`}</button></div>` : ''}`
  },

  library: () => `<header class="library-top"><h1>Library</h1>
      <button class="square" data-do="rows" aria-label="${view.rows ? 'Show covers' : 'Show details'}">${icon(view.rows ? 'grid' : 'list')}</button>
      <button class="square" data-do="settings" aria-label="Settings">${icon('settings')}</button></header>
    <div class="pad"><input id="search" type="search" placeholder="Find a title or author" aria-label="Find a title or author" autocomplete="off" autocorrect="off" enterkeyhint="search" value="${esc(search)}"></div>
    <div class="filters">${Object.keys(fits).map(f => `<button data-do="filter" data-id="${f}" aria-pressed="${f === view.filter}">${f}</button>`).join('')}</div>
    ${signInButton()}${doubts().length ? `<a class="tip" href="#/titles"><span>${doubts().length === 1 ? '1 book may have the wrong title' : `${doubts().length} books may have the wrong title`}</span><b>Check</b></a>` : ''}<div id="shelf">${shelf()}</div>`,

  book: id => {
    const b = find(id)
    if (!b) return '<div class="empty"><h1>That book is no longer in your library</h1><a href="#/library">Back to the library</a></div>'
    const prog = progress(id), d = store.active.get(id), extra = read('info', {})[plex.infoName(b)] ?? {}
    const text = b.summary || extra.summary || '', chapters = known[id] ?? plex.fileChapters(b), here = chapterAt(chapters, p.placeIn(b)), year = b.year ?? extra.year
    const fact = (name, value) => value ? `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>` : ''
    return `<div class="tinted book-top" style="background:${color(b)}">
        <header><button class="nav" data-do="back">${icon('back')}Back</button>${heart(b)}</header>
        <div class="now">${cover(b, 'shadow')}<span><b class="title">${esc(b.title)}</b><span>${esc(b.author)}</span><span>${long(b.duration)}</span></span></div>
        <div class="acts"><button class="big" style="color:${color(b)}" data-do="listen" data-id="${id}">${prog.finished ? 'Listen again' : prog.position > 0 ? 'Carry on' : 'Start listening'}</button>
        ${!canKeep(b) ? '' : `<button class="outline" data-do="download" data-id="${id}">${d ? `${Math.floor(d.share * 100)}%` : store.saved.has(id) ? 'On phone' : store.failed.has(id) ? 'Try again' : 'Download'}</button>`}</div>
      </div>
      <div class="details">
        ${text ? `<p class="about ${wholeText ? '' : 'short'}">${esc(text)}</p>${text.length > 220 ? `<button class="plain" data-do="more">${wholeText ? 'Show less' : 'Read more'}</button>` : ''}` : ''}
        <div class="score">${extra.ratings ? `<strong>${extra.score.toFixed(1)}</strong><span><span class="stars" style="--share:${extra.score * 20}%" aria-hidden="true">★★★★★</span><small>${extra.ratings.toLocaleString()} ${extra.ratings === 1 ? 'rating' : 'ratings'} on Open Library</small></span>` : ''}
          <a class="pill" href="${esc(plex.goodreads(b))}" target="_blank" rel="noopener">${icon('out')}Goodreads</a></div>
        <dl>${fact('First published', year)}${fact('Format', format(b))}${fact('Plays from', store.saved.has(id) ? 'This phone' : 'Your PC')}${fact('Your place', started(id) ? capital(placeText(p.placeIn(b), chapters)) : prog.finished ? 'Finished' : 'Not started')}</dl>
        <a class="rename" href="#/titles/${id}">Change title or author</a>
        <h2>Chapters</h2>
        ${chapters.map((c, i) => chapterRow(c, i, started(id) && i === here, 'chapter', id)).join('')}
      </div>`
  }
}
const known = {}
// Files that Plex converts as they play can't be kept on the phone.
const canKeep = b => !b.tracks.some(t => t.convert)
let fetching = ''
const doubts = () => titles.doubtful(books, read('titlesFine', []))
let fixing = []
screens.titles = id => {
  fixing = id ? [find(id)].filter(Boolean) : doubts()
  const many = fixing.length > 1
  return `<header class="library-top fix-top"><button class="nav" data-do="back">${icon('back')}Back</button></header>
    <div class="pad"><h1>${id ? 'Change title' : 'Check titles'}</h1>
    <p class="soft">${id ? '' : 'Compare each title with its cover, and correct it if you need to. '}Saving changes the name in Plex, so your other Plex apps show it too.</p></div>
    ${fixing.map(b => `<form class="fix" data-id="${b.id}">${cover(b)}<div>
      <small>Plex calls it ${esc(b.title)}, by ${esc(b.author)}</small>
      <label>Title<input name="title" value="${id ? esc(b.title) : ''}" placeholder="Looking…" autocomplete="off"></label>
      <label>Author<input name="author" value="${id ? esc(b.author) : ''}" autocomplete="off"></label>
      <div class="chips"></div><p role="status"></p>
      <div class="fix-acts"><button class="save">Save</button>${id ? '' : `<button type="button" class="plain" data-do="title-fine" data-id="${b.id}">Keep Plex's title</button>`}</div></div></form>`).join('') || '<p class="pad">Every title looks right.</p>'}
    ${many ? `<div class="pad"><button class="big save-all" data-do="save-titles">Save all ${fixing.length} titles</button></div>` : ''}`
}
/** Fills in the likely names, a few books at a time, without touching what has been typed. */
async function fillTitles(single) {
  const waiting = [...fixing]
  const one = async () => {
    for (let b; (b = waiting.shift());) {
      const list = await titles.suggest(books, b), form = page.querySelector(`.fix[data-id="${b.id}"]`)
      if (!form) return
      const { title, author } = form.elements
      title.placeholder = list.length ? '' : 'Type the title on the cover'
      if (!single && !title.value && document.activeElement !== title) { title.value = list[0]?.title ?? ''; author.value ||= list[0]?.author ?? '' }
      const others = list.filter(x => x.title !== title.value)
      form.querySelector('.chips').innerHTML = others.map(x => `<button type="button" data-do="use-title" data-title="${esc(x.title)}" data-author="${esc(x.author)}">Use “${esc(x.title)}”</button>`).join('')
    }
  }
  await Promise.all([one(), one(), one(), one()])
}
async function saveTitle(form) {
  const b = find(form.dataset.id), title = form.elements.title.value.trim(), author = form.elements.author.value.trim(), say = form.querySelector('[role=status]')
  if (!title) { say.textContent = 'Type a title first.'; return false }
  form.classList.add('saving')
  say.textContent = 'Saving…'
  // Remembered, because the last book to be corrected no longer shares its wrong title with another.
  const wrong = read('wrongTitles', [])
  if (titles.isShared(books, b) && !wrong.includes(b.title)) write('wrongTitles', [...wrong, b.title])
  try {
    await plex.rename(b, { title, author, wrongBook: read('wrongTitles', []).includes(b.title) && title !== b.title })
    write('books', books)
    form.innerHTML = `<p>✓ Saved as <b>${esc(b.title)}</b>, by ${esc(b.author)}</p>`
    form.classList.add('done')
    if (player.book === b) p.refreshNames()
    draw()
    return true
  } catch (e) {
    say.textContent = e instanceof plex.Problem ? `Not saved. ${e.message}` : "Not saved. Can't reach your PC."
    return false
  } finally { form.classList.remove('saving') }
}
document.addEventListener('submit', async e => {
  if (!e.target.matches('.fix')) return
  e.preventDefault()
  document.activeElement?.blur()
  if (await saveTitle(e.target) && route()[1]) history.back()
})
const signInButton = () => signInAgain ? '<div class="pad"><button class="row strong" data-do="sign-in-again">Sign in to Plex again</button></div>' : ''
const chapterRow = (c, i, here, act, id = '') => `<button class="chapter${here ? ' here' : ''}" data-do="${act}" data-id="${id}" data-at="${c.start}"><span>${i + 1}</span><span>${esc(c.title)}</span><span>${here ? 'You are here' : clock(c.end - c.start)}</span></button>`

function shelf() {
  const words = search.trim().toLocaleLowerCase()
  const list = books.filter(fits[view.filter]).filter(b => !words || `${b.title}\n${b.author}`.toLocaleLowerCase().includes(words)).sort(inOrder[view.sort])
  const head = `<div class="count"><span>${list.length === 1 ? '1 book' : `${list.length} books`}</span><label>Sort: <select data-do-change="sort" aria-label="Sort by">${Object.keys(inOrder).map(s => `<option${s === view.sort ? ' selected' : ''}>${s}</option>`).join('')}</select></label></div>`
  if (!list.length) return head + `<p class="soft pad">${esc(books.length ? 'No books match. Try another title or filter.' : message ?? 'Finding your books…')}</p>`
  if (!view.rows) return head + `<div class="covers">${list.map(b => `<a href="#/book/${b.id}">${cover(b)}${share(b) ? line(b, color(b)) : '<span class="line-track none"></span>'}<b>${esc(b.title)}</b><small>${status(b)}</small></a>`).join('')}</div>`
  return head + `<div class="rows">${list.map(b => `<a href="#/book/${b.id}">${cover(b)}<span><b>${esc(b.title)}</b><span>${esc(b.author)}${b.year ? `, ${b.year}` : ''}</span><small>${long(b.duration)}, ${format(b)}</small><b class="state">${progress(b.id).finished ? 'Finished' : progress(b.id).position > 0 ? status(b) : 'Not started'}</b></span></a>`).join('')}</div>`
}

const steps = {
  signIn: () => `<h1>Your audiobooks, wherever you are</h1><p>Sign in to Plex to stream the books on your PC. This app never sees your password.</p>
    ${setup.pin ? `<a class="big" href="${esc(setup.pin.page)}" target="_blank" rel="noopener" data-do="sign-in">Sign in with Plex</a>` : `<button class="big" disabled>One moment…</button>`}
    ${setup.waiting ? '<p>When Plex says you are signed in, come back to this page.</p>' : ''}`,
  server: () => `<h1>Which PC has your books?</h1>${setup.list.map((s, i) => `<button class="big" data-do="server" data-id="${i}">${esc(s.name)}</button>`).join('')}`,
  library: () => `<h1>Which library has your audiobooks?</h1>${setup.list.map((s, i) => `<button class="big" data-do="library" data-id="${i}">${esc(s.title)}</button>`).join('')}`,
  allow: () => `<h1>Let this app read your library</h1><p>Plex only talks to web pages it knows. This adds <b>${esc(location.host)}</b> to the list on your PC. It changes nothing else.</p>
    <button class="big" data-do="allow">Add this app to Plex</button>`,
  restart: () => `<h1>Now restart Plex on your PC</h1><p>By the clock on your PC, right-click the Plex icon and choose Exit. Then open Plex Media Server again from the Start menu.</p>
    <button class="big" data-do="retry">I've restarted Plex</button><button class="plain" data-do="allow">Add this app to Plex again</button>`,
  wait: () => '<h1>Finding your books</h1>',
  stuck: () => `<h1>That didn't work</h1><button class="big" data-do="retry">Try again</button>${plex.signedIn() ? '<button class="plain" data-do="sign-out">Sign out</button>' : ''}`
}

let drawnRoute = null
function draw() {
  document.body.classList.toggle('setup', Boolean(setup))
  if (setup) {
    page.innerHTML = `<div class="welcome">${steps[setup.step]()}${message ? `<p role="alert">${esc(message)}</p>` : ''}</div>`
    bar.innerHTML = ''
    $('player').hidden = true
    return
  }
  const [name, id] = route(), here = location.hash
  // The player lies over whichever page was open before it.
  if (name === 'player' && player.book) { if (!page.innerHTML) page.innerHTML = screens['']() }
  else {
    const typing = document.activeElement?.id === 'search'
    // Half-typed titles must not be drawn over.
    if (name === 'titles' && here === drawnRoute && page.querySelector('.fix')) {}
    else if (typing && here === drawnRoute) $('shelf').innerHTML = shelf()
    else {
      const shelfAt = page.querySelector('.shelf')?.scrollLeft
      page.innerHTML = (screens[name] ?? screens[''])(id)
      if (here === drawnRoute && shelfAt) page.querySelector('.shelf').scrollLeft = shelfAt
    }
  }
  const b = player.book, tab = name === 'library' || name === 'book' || name === 'titles' ? 'library' : name === 'favourites' ? name : ''
  if (name !== 'player') {
    bar.innerHTML = `${b && name ? `<div class="mini" style="background:${color(b)}"><button data-do="open-player">${cover(b)}<span><b>${esc(b.title)}</b><span class="chapter-line"></span></span></button><button class="round white" style="color:${color(b)}" data-do="toggle"></button></div>` : ''}
      <nav><a href="#/"${tab ? '' : ' aria-current="page"'}>${icon('listening')}Listening</a><a href="#/favourites"${tab === 'favourites' ? ' aria-current="page"' : ''}>${icon('heart')}Favourites</a><a href="#/library"${tab === 'library' ? ' aria-current="page"' : ''}>${icon('library')}Library</a></nav>`
  }
  const big = $('player')
  big.hidden = !(name === 'player' && b)
  if (!big.hidden && big.dataset.key !== `${b.id}${color(b)}${player.chapters.length}${plex.connected()}`) {
    big.dataset.key = `${b.id}${color(b)}${player.chapters.length}${plex.connected()}`
    big.style.background = color(b)
    big.innerHTML = `<header><button class="nav" data-do="back">${icon('down')}Books</button>${heart(b)}${player.chapters.length > 1 ? '<button class="nav" data-do="chapters">Chapters</button>' : '<span class="nav"></span>'}</header>
      <div class="art">${cover(b, 'shadow')}</div>
      <div class="names"><b class="title">${esc(b.title)}</b><span class="chapter-line"></span>${player.chapters.length > 1 ? `<button data-do="chapter-before" aria-label="Previous chapter">${icon('before')}</button><button data-do="chapter-after" aria-label="Next chapter">${icon('after')}</button>` : ''}</div>
      <div class="scrub"><input type="range" min="0" step="1" aria-label="Place in this chapter"><div><span id="elapsed"></span><b><span class="left"></span> left in book</b><span id="remaining"></span></div></div>
      <div class="controls"><button class="skip" data-do="skip-back" aria-label="Back 30 seconds">${turn(false)}</button><button class="round white main" style="color:${color(b)}" data-do="toggle"></button><button class="skip" data-do="skip-on" aria-label="Forward 30 seconds">${turn(true)}</button></div>
      <div class="tools"><button data-do="speed">Speed<b id="speed"></b></button><button data-do="sleep">Sleep<b id="sleep"></b></button><button data-do="bookmarks">Bookmarks<b id="bookmarks"></b></button></div>`
  }
  drawnRoute = here
  live()
}

let dragging = null
/** The parts that move while a book plays. */
function live() {
  const b = player.book, note = $('notice')
  note.hidden = !player.notice
  if (player.notice && note.dataset.text !== player.notice.text) {
    note.dataset.text = player.notice.text
    note.innerHTML = `<span>${esc(player.notice.text)}</span><button data-do="notice">${esc(player.notice.button)}</button>`
  } else if (!player.notice) delete note.dataset.text
  if (!b || setup) return
  const set = (el, text) => { if (el && el.textContent !== text) el.textContent = text }
  document.querySelectorAll('.chapter-line').forEach(x => set(x, chapterLine()))
  document.querySelectorAll('.left').forEach(x => set(x, long(left(b))))
  const state = player.playing ? player.loading ? 'loading' : 'pause' : 'play'
  document.querySelectorAll('[data-do=toggle]').forEach(x => {
    if (x.dataset.state === state) return
    x.dataset.state = state
    x.innerHTML = (state === 'loading' ? '<span class="spinner"></span>' : icon(state)) + (x.classList.contains('big') ? player.playing ? 'Pause' : 'Play' : '')
    x.setAttribute('aria-label', player.playing ? 'Pause' : 'Play')
  })
  const fill = page.querySelector('.hero .line-track span')
  if (fill) fill.style.width = `${share(b) * 100}%`
  if (player.problem && !sheet.open) ask('Playback stopped', player.problem, 'Try again', p.play)
  if ($('player').hidden) return
  const c = p.chapter(), length = c.end - c.start, inside = dragging ?? Math.min(length, Math.max(0, player.position - c.start)), range = $('player').querySelector('input')
  range.max = Math.max(1, Math.floor(length))
  if (dragging === null) range.value = inside
  range.style.setProperty('--at', `${inside / Math.max(1, length) * 100}%`)
  range.setAttribute('aria-valuetext', clock(inside))
  set($('elapsed'), clock(inside))
  set($('remaining'), `−${clock(length - inside)}`)
  set($('speed'), `${p.speed()}×`)
  set($('sleep'), player.sleepAt === null ? 'Off' : clock(player.sleepAt))
  set($('bookmarks'), String(progress(b.id).bookmarks.length))
}
p.onEnd(upNext)
let wasPlaying = '', lastBook = null
p.onChange(() => {
  const now = `${player.playing}${player.chapters.length}`
  if (lastBook !== player.book || now !== wasPlaying) { lastBook = player.book; wasPlaying = now; draw() } else live()
})

// MARK: sheets

function show(title, html) {
  sheet.innerHTML = `<header><h2>${title}</h2><button class="plain" data-do="close">Done</button></header><div class="sheet-body">${html}</div>`
  if (!sheet.open) sheet.showModal()
}
let answer = null
function ask(title, text, button, act) {
  answer = act
  show(title, `<p>${esc(text)}</p><button class="row strong" data-do="answer">${button}</button>`)
}
const row = (text, act, id = '', strong = false) => `<button class="row${strong ? ' strong' : ''}" data-do="${act}" data-id="${id}">${text}</button>`
sheet.addEventListener('click', e => { if (e.target === sheet) sheet.close() })
sheet.addEventListener('close', () => { player.problem = null })

// MARK: what the buttons do

const acts = {
  'use-title': (_, el) => { const f = el.closest('form').elements; f.title.value = el.dataset.title; if (el.dataset.author) f.author.value = el.dataset.author },
  'title-fine': (id, el) => { const b = find(id); write('titlesFine', [...read('titlesFine', []), `${id}|${b.title}`]); el.closest('form').remove() },
  'save-titles': async (_, el) => {
    el.disabled = true
    // Books that still have no title are left for the listener.
    const forms = [...page.querySelectorAll('.fix:not(.done):not(.saving)')].filter(form => form.elements.title.value.trim())
    // Plex can take ten seconds over an author, so four go at once. Books by one author go in turn, or Plex could add the author twice.
    const groups = {}
    for (const form of forms) (groups[form.elements.author.value.trim().toLowerCase()] ??= []).push(form)
    const byAuthor = Object.values(groups)
    let done = 0
    const lane = async () => {
      for (let group; group = byAuthor.shift();) for (const form of group) {
        el.textContent = `Saving ${++done} of ${forms.length}…`
        await saveTitle(form)
      }
    }
    await Promise.all([lane(), lane(), lane(), lane()])
    const rest = page.querySelectorAll('.fix:not(.done)').length
    el.disabled = false
    el.textContent = rest ? `${rest} still need a title` : 'All saved'
  },
  favourite: id => {
    const on = !progress(id).favourite
    store.keep(id, { favourite: on })
    document.querySelectorAll(`.heart[data-id="${id}"]`).forEach(x => x.setAttribute('aria-pressed', on))
    copies.now(find(id))
  },
  'download-favourites': () => {
    if (fetching) return
    const list = favourites().filter(b => canKeep(b) && !store.saved.has(b.id)), size = list.reduce((sum, b) => sum + b.tracks.reduce((n, t) => n + (t.size || 0), 0), 0) / 1e9
    ask('Download your favourites?', `${size >= 0.1 ? `They take about ${size.toFixed(1)} GB. ` : ''}They will play with no signal. Keep the app open until they are done.`, 'Download', async () => {
      for (const [i, b] of list.entries()) {
        const say = () => {
          fetching = `Downloading ${i + 1} of ${list.length}, ${Math.floor((store.active.get(b.id)?.share ?? 1) * 100)}%`
          const x = page.querySelector('[data-do=download-favourites]')
          if (x) x.textContent = fetching
        }
        if (!store.saved.has(b.id)) await store.download(b, plex.fileAddress, say)
      }
      fetching = ''
      draw()
      if (list.some(b => store.failed.has(b.id))) ask('Some books did not download', 'Check that your PC is on, then try again. What has already arrived is kept.', 'Try again', acts['download-favourites'])
    })
  },
  'chapter-before': () => p.turnChapter(-1), 'chapter-after': () => p.turnChapter(1),
  'play-next': () => { write('playNext', !read('playNext', true)); acts.settings(); draw() },
  'stay-ready': () => { write('stayReady', !read('stayReady', true)); acts.settings() },
  log: () => show('Headset log', `<p class="soft">What this phone did, newest first. It holds no book titles or account details.</p>${row('Copy it', 'copy-log', '', true)}<pre>${esc(log())}</pre>`),
  'copy-log': async (_, el) => { try { await navigator.clipboard.writeText(log()); el.textContent = 'Copied' } catch { el.textContent = 'Not copied. Take a screenshot instead.' } },
  'look-back': () => { write('lookBack', !read('lookBack', true)); acts.settings() },
  toggle: () => p.toggle(), 'skip-back': () => p.skip(-30), 'skip-on': () => p.skip(30), notice: () => player.notice?.act(),
  'open-player': () => go('player'), back: () => history.length > 1 && drawnRoute ? history.back() : go('library'),
  start: id => { p.start(find(id)); go('player') }, listen: id => { p.start(find(id)); go('player') },
  chapter: (id, el) => { const b = find(id); if (player.book?.id !== id) p.start(b); p.jump(Number(el.dataset.at)); p.play(); go('player') },
  more: () => { wholeText = !wholeText; draw() }, refresh: () => refresh(),
  rows: () => { view.rows = !view.rows; write('view', view); draw() },
  filter: f => { view.filter = f; draw() },
  download: id => {
    const b = find(id)
    if (store.saved.has(id) || store.active.has(id)) ask('Remove this book from your phone?', 'It stays on your PC, and your place is kept.', 'Remove download', () => store.remove(b).then(draw))
    else store.download(b, plex.fileAddress, () => { if (route()[1] === id) { const x = page.querySelector('[data-do=download]'), d = store.active.get(id); if (d && x) x.textContent = `${Math.floor(d.share * 100)}%`; else draw() } })
  },
  close: () => sheet.close(), answer: () => { sheet.close(); answer?.() },
  chapters: () => {
    const here = chapterAt(player.chapters, player.position)
    show('Chapters', player.chapters.map((c, i) => chapterRow(c, i, i === here, 'jump')).join(''))
    sheet.querySelector('.here')?.scrollIntoView({ block: 'center' })
  },
  jump: (_, el) => { p.jump(Number(el.dataset.at)); sheet.close() },
  speed: () => show('Speed', [0.8, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.75, 2, 2.5].map(x => row(`${x}×`, 'set-speed', x, x === p.speed())).join('')),
  'set-speed': x => { p.setSpeed(Number(x)); sheet.close() },
  sleep: () => show('Sleep timer', (player.sleepAt === null ? '' : row('Turn off', 'set-sleep', 'off')) + [15, 30, 45, 60, 90].map(m => row(`${m} minutes`, 'set-sleep', m)).join('') + (player.chapters.length > 1 ? row('End of this chapter', 'set-sleep', 'chapter') : '')),
  'set-sleep': x => { x === 'off' ? p.sleep(null) : x === 'chapter' ? p.sleepAtChapterEnd() : p.sleep(x * 60); sheet.close() },
  bookmarks: () => show('Bookmarks', row('Add a bookmark here', 'bookmark', '', true) + progress(player.book.id).bookmarks.map(b => `<div class="mark"><button class="row" data-do="jump" data-at="${b}">${capital(placeText(b, player.chapters))}</button><button class="plain" data-do="unmark" data-id="${b}">Remove</button></div>`).join('')),
  bookmark: () => { p.bookmark(); acts.bookmarks() },
  unmark: x => { store.keep(player.book.id, { bookmarks: progress(player.book.id).bookmarks.filter(b => b !== Number(x)) }); acts.bookmarks(); live() },
  settings: () => show('Settings', `<p>Plex server: <b>${esc(plex.serverName() ?? 'None')}</b><br>Library: <b>${esc(section?.title ?? 'None')}</b></p>` + row(`Go back 10 seconds after a pause: ${read('lookBack', true) ? 'On' : 'Off'}`, 'look-back') + row(`Start the next favourite when a book ends: ${read('playNext', true) ? 'On' : 'Off'}`, 'play-next') + row(`Headset play button with the screen off: ${read('stayReady', true) ? 'On' : 'Off'}`, 'stay-ready') + row('Look for new books', 'reload') + row('Change library', 'change-library') + row('Headset log', 'log') + row('Sign out', 'ask-sign-out') + `<p class="soft">${copies.copy.savedAt ? `Your places are kept on this phone and in Plex. Last copied to Plex ${new Date(copies.copy.savedAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.` : 'Your places are kept on this phone. They have not been copied to Plex yet.'} Plex keeps them in a playlist called "Audiobooks app (keeps your places)", so please leave that there.</p>`),
  reload: () => { sheet.close(); refresh() },
  'change-library': () => { sheet.close(); section = null; begin() },
  'ask-sign-out': () => ask('Sign out of Plex?', 'Your places in books are kept.', 'Sign out', acts['sign-out']),
  'sign-in-again': () => { plex.forgetKey(); signInAgain = false; begin() },
  'sign-out': async () => { if (player.playing) p.pause(); if (books.length) await Promise.race([copies.sync(books[0]), new Promise(r => setTimeout(r, 4000))]); p.clear(); plex.signOut(); books = []; section = null; player.book = null; message = null; go(''); begin() },
  'sign-in': () => { setup.waiting = true; setTimeout(draw, 500); watchPin() },
  server: i => { plex.chooseServer(setup.list[i]); begin() },
  library: i => chooseLibrary(setup.list[i]),
  allow: async () => { await plex.allowThisPage(); message = null; setup = { step: 'restart' }; draw() },
  retry: () => begin()
}
document.addEventListener('click', e => {
  const el = e.target.closest('[data-do]')
  if (el) acts[el.dataset.do]?.(el.dataset.id, el)
})
document.addEventListener('input', e => {
  if (e.target.id === 'search') { search = e.target.value; $('shelf').innerHTML = shelf() }
  if (e.target.type === 'range') { dragging = Number(e.target.value); live() }
})
document.addEventListener('change', e => {
  if (e.target.type === 'range') { dragging = null; p.jump(p.chapter().start + Number(e.target.value)) }
  if (e.target.dataset.doChange === 'sort') { view.sort = e.target.value; write('view', view); $('shelf').innerHTML = shelf() }
})

const scrolls = {}
let shownAt = location.hash
addEventListener('scroll', () => { if (!route()[0]?.startsWith('player')) scrolls[shownAt] = scrollY }, { passive: true })
addEventListener('hashchange', () => {
  const [name, id] = route()
  if (sheet.open) sheet.close()
  if (name === 'player') return draw()
  shownAt = location.hash
  wholeText = false
  draw()
  scrollTo(0, name === 'book' ? 0 : scrolls[shownAt] ?? 0)
  if (name === 'book') lookUp(id)
  if (name === 'titles') fillTitles(Boolean(id))
})

async function lookUp(id) {
  const b = find(id)
  if (!b) return
  const redraw = () => { if (route()[1] === id) draw() }
  plex.chapters(b).then(c => { known[id] = c; redraw() }).catch(() => {})
  plex.bookInfo(b).then(redraw).catch(() => {})
}

// MARK: getting ready

let pinTimer
async function watchPin() {
  clearTimeout(pinTimer)
  const pin = setup?.pin
  if (!pin) return
  if (Date.now() > pin.until) { write('pin', null); return begin() }
  try { if (await plex.checkPin(pin)) { write('pin', null); return begin() } } catch {}
  pinTimer = setTimeout(watchPin, 2000)
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return
  if (setup?.waiting) watchPin()
  else if (!setup) { live(); if (books.length && !player.playing && !busy) syncPlaces() }
})

/** Carries on setting up from whatever has not been done yet. */
async function begin() {
  clearTimeout(pinTimer)
  message = null
  const step = (step, more) => { setup = { step, ...more }; draw() }
  try {
    if (!plex.signedIn()) {
      let pin = read('pin')
      step('signIn', { waiting: Boolean(pin) })
      if (!pin || Date.now() > pin.until) { pin = await plex.newPin(); write('pin', pin); setup.waiting = false }
      setup.pin = pin
      draw()
      if (setup.waiting) watchPin()
      return
    }
    if (section && plex.serverName()) { setup = null; draw(); return refresh() }
    step('wait')
    if (!plex.serverName()) {
      const list = await plex.servers()
      if (!list.length) throw new Error('No Plex server was found on your account.')
      if (list.length > 1) return step('server', { list })
      plex.chooseServer(list[0])
    }
    const list = await plex.libraries()
    if (!list.length) throw new Error('No music library was found. Plex keeps audiobooks in a library of the Music type.')
    if (list.length > 1) return step('library', { list })
    chooseLibrary(list[0])
  } catch (e) { stopped(e) }
}
function stopped(e) {
  if (e.kind === 'notAllowed') { setup = { step: 'allow' }; message = null }
  else { setup = { step: 'stuck' }; message = e instanceof plex.Problem || e.constructor === Error ? e.message : "Can't reach Plex. Check your internet connection." }
  draw()
}
function chooseLibrary(chosen) {
  if (section?.key !== chosen.key) { books = []; player.book = null }
  section = chosen
  write('section', section)
  setup = null
  refresh()
}
async function refresh() {
  if (busy) return
  busy = true
  draw()
  try {
    books = await plex.library(section.key)
    write('books', books)
    if (books.length) await syncPlaces()
    store.adoptPlexPlaces(books)
    message = null
    signInAgain = false
  } catch (e) {
    if (e.kind === 'notAllowed') { busy = false; return stopped(e) }
    signInAgain = e.kind === 'signedOut'
    message = signInAgain || !books.length ? e.message : "Can't reach your PC. Books on this phone still play."
  }
  busy = false
  settle()
}
/** Matches places with the copy in Plex, and moves a waiting book to a newer one. */
const syncPlaces = () => copies.sync(books[0], moved => {
  if (player.book && !player.playing && moved.includes(player.book.id)) p.prepare(player.book)
  draw()
})
/** Gives the player a book to show, and the pages the newest list. */
function settle() {
  if (player.book) player.book = find(player.book.id) ?? player.book
  else if (books.length) p.prepare(onTheGo()[0] ?? [...books].sort(inOrder.Newest)[0])
  draw()
  if (route()[0] === 'book') lookUp(route()[1])
}

if (['player', 'titles'].includes(route()[0])) history.replaceState(null, '', '#/')
if (section && books.length) settle()
begin()
// Asks the iPhone not to clear this app's storage when it wants room.
navigator.storage?.persist?.().catch(() => {})
navigator.serviceWorker?.register('sw.js').catch(() => {})
