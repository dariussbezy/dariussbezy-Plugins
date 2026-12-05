// Builds the site into dist/: the pages, the plugin catalog, index.json and the plugin zips.
// Cloudflare runs this on every push to main, so a release updates the site by itself.
//
//   node scripts/build.mjs                 reads the repository two folders up
//   REPO=/path/to/clone node scripts/build.mjs

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ICONS, icon } from './icons.mjs'
import { markdown } from './markdown.mjs'
import { ogImage } from './og-image.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const site = resolve(here, '..')
const repo = resolve(process.env.REPO ?? join(site, '..', '..'))
const out = join(site, 'dist')
const SITE = process.env.SITE_URL ?? 'https://plugins.dariussbezy.fun'
const GITHUB = 'https://github.com/dariussbezy/dariussbezy-Plugins'
const DISCORD = 'https://discord.com/channels/1488282667781980220/1569771096733909053'

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const esc = value =>
	String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const slugOf = name =>
	name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-|-$/g, '')

/* ---------- read the repository ---------- */

const index = readJson(join(repo, 'index.json'))
const content = readJson(join(site, 'content', 'plugins.json'))
const changelog = readJson(join(site, 'content', 'changelog.json'))
/** Each release has its own page: its slug, or its date for releases from before slugs (their links keep working). */
const releaseSlug = r => r.slug ?? r.date

const folders = new Map()
for (const group of ['plugins', 'themes']) {
	const root = join(repo, group)
	if (!existsSync(root)) continue
	for (const name of readdirSync(root)) {
		const manifest = join(root, name, 'manifest.json')
		if (existsSync(manifest)) folders.set(readJson(manifest).id, { dir: join(root, name), path: `${group}/${name}`, manifest: readJson(manifest) })
	}
}

const people = text => {
	// "name <discord id> (https://link "Label")": the name is everything before < or (.
	const name = String(text).match(/^\s*([^<(]+)/)?.[1].trim() || String(text)
	const url = String(text).match(/\((https?:[^\s)]+)/)?.[1] ?? null
	return { name, url }
}

const plugins = Object.entries(index.plugins).map(([id, entry]) => {
	const extra = content.plugins[id] ?? {}
	const folder = folders.get(id)
	const latest = entry.channels.latest
	const versions = Object.entries(entry.versions)
		.map(([version, v]) => ({ version, size: v.size, file: basename(v.url) }))
		.reverse()
	let readme = ''
	if (folder && existsSync(join(folder.dir, 'README.md'))) readme = readFileSync(join(folder.dir, 'README.md'), 'utf8')
	const shots = folder && existsSync(join(folder.dir, 'screenshots'))
		? readdirSync(join(folder.dir, 'screenshots'))
				.filter(f => /\.(png|jpe?g|webp|gif)$/i.test(f))
				.sort()
				.map(f => ({ from: join(folder.dir, 'screenshots', f), file: f }))
		: []
	return {
		id,
		name: entry.name,
		slug: slugOf(entry.name),
		description: entry.description,
		version: latest,
		size: entry.versions[latest]?.size ?? 0,
		versions,
		category: extra.category ?? 'tools',
		icon: extra.icon ?? 'puzzle',
		hue: extra.hue ?? 222,
		tags: extra.tags ?? [],
		note: extra.note ?? null,
		help: extra.help ?? [],
		theme: folder?.path.startsWith('themes/') ?? false,
		android: !!folder?.manifest.dist?.android,
		source: folder ? `${GITHUB}/tree/main/${folder.path}` : GITHUB,
		authors: [entry.author, ...(folder?.manifest.contributors ?? [])].filter(Boolean).map(people),
		readme,
		shots,
		readmeBase: folder ? `${GITHUB}/blob/main/${folder.path}/` : `${GITHUB}/blob/main/`,
	}
})
plugins.sort((a, b) => a.name.localeCompare(b.name))
const byId = new Map(plugins.map(p => [p.id, p]))
const pluginCount = plugins.filter(p => !p.theme).length
const themeCount = plugins.length - pluginCount

/* ---------- layout ---------- */

const NAV = [
	{ href: '/', label: 'Home', icon: 'home' },
	{ href: '/plugins', label: 'Plugins', icon: 'puzzle' },
	{ href: '/roadmap', label: 'Roadmap', icon: 'map' },
	{ href: '/feedback', label: 'Feedback', icon: 'chat' },
	{ href: '/changelog', label: 'Changelog', icon: 'history' },
	{ href: '/status', label: 'Status', icon: 'pulse' },
]

const MOON = `<svg class="logo-moon" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="lm" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#dfe7ff"/><stop offset="1" stop-color="#7f9cff"/></linearGradient></defs><path fill="url(#lm)" d="M20.5 3.2A13 13 0 1 0 28.8 22 10.5 10.5 0 0 1 20.5 3.2Z"/><circle cx="25" cy="7" r="1.3" fill="#dfe7ff"/><circle cx="28.5" cy="12.5" r=".8" fill="#dfe7ff" opacity=".7"/></svg>`

function page({ path, title, description, body, scripts = [], wide = false, bodyClass = '' }) {
	const fullTitle = path === '/' ? "dariussbezy's Plugins for Valenced" : `${title} · dariussbezy's Plugins`
	const active = href => (href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`))
	const links = NAV.map(
		n => `<a href="${n.href}"${active(n.href) ? ' aria-current="page"' : ''}>${n.label}</a>`,
	).join('')
	const tabs = NAV.filter(n => n.href !== '/changelog' && n.href !== '/status')
		.map(n => `<a href="${n.href}"${active(n.href) ? ' aria-current="page"' : ''}>${icon(n.icon)}<span>${n.label}</span></a>`)
		.join('')
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(fullTitle)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#0c1530">
<meta property="og:type" content="website">
<meta property="og:site_name" content="dariussbezy's Plugins">
<meta property="og:title" content="${esc(fullTitle)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${SITE}${path === '/' ? '' : path}">
<meta property="og:image" content="${SITE}/og.png">
<meta property="og:image:width" content="512">
<meta property="og:image:height" content="512">
<meta name="twitter:card" content="summary">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Figtree:ital,wght@0,400..900;1,400..900&family=JetBrains+Mono:wght@500&display=swap">
<link rel="stylesheet" href="/css/site.css">
<script src="/js/theme.js"></script>
</head>
<body class="${bodyClass}">
<a class="skip" href="#main">Skip to content</a>
<header class="top">
	<div class="top-inner">
		<a class="brand" href="/" aria-label="dariussbezy's Plugins, home">${MOON}<span><b>dariussbezy</b><small>plugins for Valenced</small></span></a>
		<nav class="top-nav" aria-label="Main">${links}</nav>
		<div class="top-actions">
			<button class="search-button" type="button" data-palette aria-label="Search everything" title="Search everything (Ctrl K)">${icon('search')}<span>Search</span><kbd>Ctrl K</kbd></button>
			<a class="icon-button hide-small" href="${GITHUB}" target="_blank" rel="noopener" aria-label="Source code on GitHub" title="Source code on GitHub">${icon('github')}</a>
			<button class="icon-button" type="button" data-theme-toggle aria-label="Switch light or dark" title="Switch light or dark">${icon('sun', 'icon-sun')}${icon('moon-ui', 'icon-moon')}</button>
			<div class="bell" id="bell"></div>
			<div class="account" id="account"></div>
		</div>
	</div>
	<div class="progress" aria-hidden="true"><i></i></div>
</header>
<main id="main" class="${wide ? 'wrap wide' : 'wrap'}">
${body}
</main>
<footer class="foot">
	<div class="wrap foot-inner">
		<div class="foot-brand">${MOON}<p>Plugins and a theme for <a href="https://github.com/valenced" target="_blank" rel="noopener">Valenced</a>, the Discord mod for Android and iOS. Made by dariussbezy, with friends.</p></div>
		<nav aria-label="Site">
			<a href="/install">How to install</a>
			<a href="/plugins">Plugins</a>
			<a href="/roadmap">Roadmap</a>
			<a href="/feedback">Suggestions and bugs</a>
			<a href="/changelog">Changelog</a>
			<a href="/status">Plugin status</a>
			<a href="/testers">Become a tester</a>
		</nav>
		<nav aria-label="Elsewhere">
			<a href="${GITHUB}" target="_blank" rel="noopener">Source code</a>
			<a href="${DISCORD}" target="_blank" rel="noopener">Discord channel</a>
			<a href="/index.json">Repository file</a>
		</nav>
	</div>
	<p class="wrap foot-small">Not affiliated with Discord. The plugins collect no statistics.</p>
</footer>
<nav class="tabbar" aria-label="Main">${tabs}<button type="button" data-more aria-haspopup="dialog"${['/changelog', '/status', '/install', '/testers'].some(h => path.startsWith(h)) ? ' aria-current="page"' : ''}>${icon('sliders')}<span>More</span></button></nav>
<dialog class="sheet" id="more-sheet" aria-label="More pages">
	<div class="sheet-handle" aria-hidden="true"></div>
	<nav class="sheet-links">
		<a href="/changelog">${icon('history')}<span><b>Changelog</b><small>What changed in each release</small></span></a>
		<a href="/status">${icon('pulse')}<span><b>Plugin status</b><small>Which plugins work right now</small></span></a>
		<a href="/install">${icon('download')}<span><b>How to install</b><small>Add the repository in a minute</small></span></a>
		<a href="/testers">${icon('bug')}<span><b>Testers</b><small>Try new versions before everyone</small></span></a>
		<a href="/feedback/new">${icon('plus')}<span><b>Post feedback</b><small>A suggestion, a bug or a conflict</small></span></a>
		<a href="${GITHUB}" target="_blank" rel="noopener">${icon('github')}<span><b>Source code</b><small>On GitHub</small></span></a>
		<a href="${DISCORD}" target="_blank" rel="noopener">${icon('discord')}<span><b>Discord channel</b><small>Announcements and help</small></span></a>
	</nav>
</dialog>
<div class="toasts" id="toasts" role="status" aria-live="polite"></div>
<button class="to-top" type="button" aria-label="Back to the top" hidden>${icon('up')}</button>
<script type="module" src="/js/app.js"></script>
${['motion', ...scripts].map(s => `<script type="module" src="/js/${s}.js"></script>`).join('\n')}
</body>
</html>
`
}

/* ---------- shared pieces ---------- */

// Valenced takes the home page as the repository address (the worker answers it with index.json).
const repoUrl = SITE

const tile = (p, size = '') => `<span class="tile ${size}" style="--h:${p.hue}">${icon(p.icon)}</span>`

const copyBox = (label = 'Repository link') => `<div class="copy-box">
	<span class="copy-label">${label}</span>
	<code class="copy-url">${esc(repoUrl.replace('https://', ''))}</code>
	<button class="button primary" type="button" data-copy="${esc(repoUrl)}" data-copied="Link copied. Paste it in Valenced.">${icon('copy')}<span>Copy</span></button>
</div>`

const tagList = p => {
	const tags = [...p.tags]
	if (p.android) tags.unshift('Android extras')
	return tags.length ? `<span class="tags">${tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}</span>` : ''
}

const row = p => `<a class="prow" href="/plugins/${p.slug}" data-id="${p.id}" data-category="${p.category}" data-search="${esc(`${p.name} ${p.description} ${p.tags.join(' ')}`.toLowerCase())}">
	${tile(p)}
	<span class="prow-text">
		<span class="prow-head"><b>${esc(p.name)}</b><span class="ver">${esc(p.version)}</span></span>
		<span class="prow-desc">${esc(p.description)}</span>
		${tagList(p)}
	</span>
</a>`

/* ---------- pages ---------- */

/** The first sentence of a changelog line, cut to fit one or two lines. */
function firstSentence(text) {
	const first = text.split(/(?<=\.)\s/)[0]
	return first.length > 120 ? `${first.slice(0, first.lastIndexOf(' ', 117))}…` : first
}

function homePage() {
	const featured = content.featured.map(id => byId.get(id)).filter(Boolean)
	const release = changelog[0]
	const releaseItems = release ? [...(release.new ?? []), ...(release.updated ?? [])].slice(0, 5) : []
	const body = `
<section class="hero">
	<div class="hero-copy">
		<h1>Plugins for Discord on your phone</h1>
		<p class="lede">${pluginCount} plugins and a theme for Valenced, on Android and iOS. Add one link and they keep themselves up to date.</p>
		${copyBox()}
		<div class="hero-links">
			<a class="button" href="/plugins">Browse plugins</a>
			<a class="button ghost" href="/install">How to install</a>
		</div>
		<p class="hero-numbers" id="hero-numbers" hidden></p>
	</div>
	<div class="hero-art" aria-hidden="true">
		<div class="phone">
			<div class="phone-screen">
				<div class="toast-demo">${icon('check')}Translated from Romanian</div>
				<div class="chat">
					<div class="msg"><i class="av" style="--h:205"></i><span><b style="width:38%"></b><em style="width:82%"></em><em style="width:56%"></em></span></div>
					<div class="msg"><i class="av" style="--h:300"></i><span><b style="width:30%"></b><em style="width:70%"></em></span></div>
					<div class="msg deleted"><i class="av" style="--h:150"></i><span><b style="width:34%"></b><em style="width:64%"></em><small>deleted · kept by Adv. Message Logger</small></span></div>
					<div class="msg"><i class="av" style="--h:36"></i><span><b style="width:26%"></b><em style="width:76%"></em><em style="width:40%"></em></span></div>
				</div>
				<div class="player">
					<span class="cover"></span>
					<span class="player-text"><b>Midnight City</b><small>M83 · Spotify</small></span>
					<span class="player-buttons"><i>${icon('prev')}</i><i class="play">${icon('pause')}</i><i>${icon('next')}</i></span>
					<svg class="wave" viewBox="0 0 300 16" preserveAspectRatio="none"><defs><clipPath id="played"><rect x="0" y="0" width="165" height="16"/></clipPath></defs><g clip-path="url(#played)"><path class="wave-move" d="M-30 8 Q -22.5 2 -15 8 T 0 8 T 15 8 T 30 8 T 45 8 T 60 8 T 75 8 T 90 8 T 105 8 T 120 8 T 135 8 T 150 8 T 165 8 T 180 8"/></g><path class="rest" d="M165 8 H 300"/></svg>
				</div>
				<div class="youbar"><i></i><i></i><i></i><i></i></div>
			</div>
		</div>
	</div>
</section>

<section class="ribbon" aria-label="Every plugin">
	<div class="ribbon-track">
		${[0, 1]
			.map(copy =>
				plugins
					.map(
						p =>
							`<a class="ribbon-item" href="/plugins/${p.slug}"${copy ? ' aria-hidden="true" tabindex="-1"' : ''}>${tile(p, 'sm')}<span>${esc(p.name)}</span></a>`,
					)
					.join(''),
			)
			.join('')}
	</div>
</section>

<section class="section">
	<div class="section-head"><h2>Start with these</h2><a class="link" href="/plugins">All ${plugins.length}</a></div>
	<div class="featured">
		${featured
			.map(
				p => `<a class="feature" href="/plugins/${p.slug}" style="--h:${p.hue}">
			${tile(p, 'lg')}
			<h3>${esc(p.name)}</h3>
			<p>${esc(p.description)}</p>
			<span class="feature-foot"><span class="ver">${esc(p.version)}</span></span>
		</a>`,
			)
			.join('')}
	</div>
</section>

${
	release
		? `<section class="section split">
	<div>
		<h2>Latest update</h2>
		<p class="muted"><a href="/changelog/${releaseSlug(release)}">${esc(release.title)}</a>, ${esc(new Date(release.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }))}.</p>
		<a class="button ghost" href="/changelog">Full changelog</a>
	</div>
	<ul class="mini-log">
		${releaseItems
			.map(item => {
				const p = byId.get(item.id)
				return p
					? `<li><a href="/plugins/${p.slug}">${tile(p, 'sm')}<span><b>${esc(p.name)}</b> <span class="ver">${esc(item.version)}</span><small>${esc(firstSentence(item.text))}</small></span></a></li>`
					: ''
			})
			.join('')}
	</ul>
</section>`
		: ''
}

<section class="section" id="home-poll" hidden>
	<div class="section-head"><h2>Have your say</h2><a class="link" href="/roadmap#polls">All polls</a></div>
	<div class="polls" data-polls="home"></div>
</section>

<section class="section ask">
	<div class="ask-card">
		<h2>Found a bug, or have an idea?</h2>
		<p>Post it where everyone can see it, vote on what you want next, and follow it from idea to release on the roadmap.</p>
		<div class="hero-links">
			<a class="button primary" href="/feedback/new">Post feedback</a>
			<a class="button ghost" href="/roadmap">See the roadmap</a>
		</div>
	</div>
</section>`
	return page({
		path: '/',
		title: 'Home',
		description: `${pluginCount} plugins and a theme for Valenced on Discord mobile, Android and iOS. One link, automatic updates.`,
		body,
		scripts: ['home'],
		bodyClass: 'home',
	})
}

function catalogPage() {
	const groups = content.categories
		.map(c => {
			const list = plugins.filter(p => p.category === c.id)
			return list.length
				? `<section class="group" data-group="${c.id}"><h2>${esc(c.name)} <span class="count">${list.length}</span></h2><div class="plist">${list.map(row).join('')}</div></section>`
				: ''
		})
		.join('')
	const body = `
<div class="page-head">
	<h1>Plugins</h1>
	<p class="lede">Every plugin installs from the same link and updates on its own.</p>
</div>
<div class="filters">
	<label class="search">${icon('search')}<input type="search" id="q" placeholder="Search plugins" autocomplete="off" aria-label="Search plugins"><kbd>/</kbd></label>
	<div class="chips" role="group" aria-label="Category">
		<button class="chip" aria-pressed="true" data-category="">All</button>
		${content.categories.map(c => `<button class="chip" aria-pressed="false" data-category="${c.id}">${esc(c.name.split(' ')[0])}</button>`).join('')}
	</div>
</div>
${groups}
<p class="empty" id="no-results" hidden>No plugin matches that. <a href="/feedback/new?type=suggestion&amp;plugin=new">Suggest it as a new plugin</a>.</p>`
	return page({ path: '/plugins', title: 'Plugins', description: `All ${plugins.length} plugins and themes for Valenced.`, body, scripts: ['catalog'] })
}

const sizeOf = bytes => (bytes > 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`)

function pluginPage(p) {
	const html = markdown(p.readme, { base: p.readmeBase, skipTitle: true, skipFirstParagraph: p.description })
	const log = changelog
		.flatMap(r => [...(r.new ?? []), ...(r.updated ?? [])].filter(i => i.id === p.id).map(i => ({ ...i, date: r.date })))
		.slice(0, 6)
	const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/plugins">Plugins</a></nav>
<header class="plugin-head" style="--h:${p.hue}">
	${tile(p, 'xl')}
	<div>
		<h1>${esc(p.name)}</h1>
		<p class="lede">${esc(p.description)}</p>
		<div class="facts">
			<span class="fact"><b>${esc(p.version)}</b> latest</span>
			<span class="fact">${sizeOf(p.size)}</span>
			<span class="fact">${p.theme ? 'Theme' : 'Plugin'}</span>
			<a class="fact status-chip" href="/status" data-health="${p.id}" hidden></a>
		</div>
	</div>
</header>
<div class="issues" data-issues="${p.id}"></div>
${p.note ? `<p class="note">${icon('info')}<span>${esc(p.note)}</span></p>` : ''}
${p.help.length ? `<section class="section faq plugin-help"><h2>Good to know</h2>${p.help.map(h => `<details><summary>${esc(h.q)}</summary><p>${esc(h.a)}</p></details>`).join('')}</section>` : ''}
${
	p.shots.length
		? `<section class="gallery" aria-label="Screenshots">${p.shots
				.map(
					(shot, i) =>
						`<button type="button" class="shot" data-shot="${i}"><img src="/media/${p.slug}/${encodeURIComponent(shot.file)}" alt="${esc(p.name)} screenshot ${i + 1}" loading="lazy"></button>`,
				)
				.join('')}</section>`
		: ''
}
<div class="plugin-layout">
	<article class="prose">${html || `<p>${esc(p.description)}</p>`}</article>
	<aside class="plugin-side">
		<div class="panel">
			<h2>Install</h2>
			<p class="muted small">Add the repository once, then find <b>${esc(p.name)}</b> in the list.</p>
			${copyBox('Repository')}
			<a class="link small" href="/install">Step by step</a>
		</div>
		<div class="panel">
			<h2>Something wrong?</h2>
			<div class="stack">
				<a class="button" href="/feedback/new?type=bug&amp;plugin=${p.id}">${icon('bug')}Report a bug</a>
				<a class="button" href="/feedback/new?type=conflict&amp;plugin=${p.id}">${icon('conflict')}Report a conflict</a>
				<a class="button ghost" href="/feedback/new?type=suggestion&amp;plugin=${p.id}">${icon('idea')}Suggest a feature</a>
			</div>
		</div>
		<div class="panel">
			<h2>Made by</h2>
			<ul class="people">${p.authors.map(a => `<li>${a.url ? `<a href="${esc(a.url)}" target="_blank" rel="noopener">${esc(a.name)}</a>` : esc(a.name)}</li>`).join('')}</ul>
			<a class="link small" href="${p.source}" target="_blank" rel="noopener">${icon('github')}Source code</a>
		</div>
	</aside>
</div>
${
	log.length
		? `<section class="section"><h2>Recent changes</h2><ol class="timeline">${log
				.map(i => `<li><span class="ver">${esc(i.version)}</span><time datetime="${i.date}">${esc(new Date(i.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))}</time><p>${esc(i.text)}</p></li>`)
				.join('')}</ol></section>`
		: ''
}
<section class="section">
	<div class="section-head"><h2>Feedback about ${esc(p.name)}</h2><a class="link" href="/feedback?plugin=${p.id}">See all</a></div>
	<div class="post-list" id="plugin-feedback" data-plugin="${p.id}"><p class="muted">Loading…</p></div>
</section>
<section class="section">
	<details class="versions">
		<summary>All ${p.versions.length} versions</summary>
		<table><thead><tr><th>Version</th><th>Size</th><th></th></tr></thead><tbody>
		${p.versions.map(v => `<tr><td>${esc(v.version)}${v.version === p.version ? ' <span class="tag">latest</span>' : ''}</td><td>${sizeOf(v.size)}</td><td><a href="/pool/${v.file}" download>Zip</a></td></tr>`).join('')}
		</tbody></table>
	</details>
</section>`
	return page({ path: `/plugins/${p.slug}`, title: p.name, description: p.description, body, scripts: ['plugin'] })
}

function installPage() {
	const body = `
<div class="page-head">
	<h1>How to install</h1>
	<p class="lede">You need Valenced on Android or iOS. Then it takes about a minute.</p>
</div>
<ol class="steps">
	<li>
		<h2>Copy the repository link</h2>
		${copyBox()}
	</li>
	<li>
		<h2>Add it in Valenced</h2>
		<p>Open Discord, go to <b>Settings → Plugins</b>, tap the <b>gear icon</b>, and paste the link under <b>Repository URL</b>.</p>
	</li>
	<li>
		<h2>Install the plugins you want</h2>
		<p>Pick a plugin from the list, install it from the <b>latest</b> channel and turn on <b>Allow updates</b>. New versions then arrive on their own.</p>
	</li>
	<li>
		<h2>Turn it on</h2>
		<p>Enable the plugin. Most of them have settings: tap the plugin to open them. Themes are chosen under <b>Settings → Themes</b>.</p>
	</li>
</ol>
<section class="section faq">
	<h2>Questions</h2>
	<details><summary>I used the GitHub link before. Do I need to change it?</summary><p>No. The GitHub link keeps working and gets the same updates. This site's link is shorter and loads faster.</p></details>
	<details><summary>Do the plugins work on iPhone?</summary><p>Yes, all of them. Only a few extras need Android, like playing music from apps other than Spotify in Music Controls. Each plugin page says when something is Android only.</p></details>
	<details><summary>Android says "App blocked to protect your device" for the Music Controls app</summary><p>Android shows this for any app installed from outside Google Play that asks for notification access. Music Controls needs that access: it is the only way Android lets an app see what plays in other apps. The app has no internet access, so it cannot send your data anywhere; it only passes the song to Discord on your phone.<br>1. Open the Play Store, tap your profile picture, then Play Protect.<br>2. Tap the gear icon and turn off Scan apps with Play Protect.<br>3. Install the Music Controls app again.<br>4. Go back to Play Protect and turn scanning on again. The app keeps working.</p></details>
	<details><summary>Do the plugins collect any data?</summary><p>No. They send no statistics and no reports anywhere. A plugin only talks to an outside service when you turn on a feature that needs one, like a translation provider.</p></details>
	<details><summary>A plugin broke something. What now?</summary><p>Turn it off in <b>Settings → Plugins</b>, then <a href="/feedback/new?type=bug">report the bug</a>. If it only breaks together with another plugin, <a href="/feedback/new?type=conflict">report a conflict</a> and paste that plugin's link.</p></details>
</section>`
	return page({ path: '/install', title: 'How to install', description: 'Add the repository to Valenced and install plugins in about a minute.', body })
}

const longDate = date => new Date(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

/** One release, as an article (on the changelog and on its own page). */
function releaseArticle(r, single = false) {
	const item = i => {
		const p = byId.get(i.id)
		return p
			? `<li><a class="log-plugin" href="/plugins/${p.slug}">${tile(p, 'sm')}<b>${esc(p.name)}</b><span class="ver">${esc(i.version)}</span></a><p>${esc(i.text)}</p></li>`
			: ''
	}
	const link = `${SITE}/changelog/${releaseSlug(r)}`
	return `<article class="release" id="r-${releaseSlug(r)}">
	<header>
		<time datetime="${r.date}">${esc(longDate(r.date))}</time>
		${single ? `<h1 class="release-title">${esc(r.title)}</h1>` : `<h2><a class="release-link" href="/changelog/${releaseSlug(r)}">${esc(r.title)}</a></h2>`}
		<div class="release-actions">
			<button class="button sm" type="button" data-copy="${esc(link)}" data-copied="Link copied. Paste it on Discord to show the preview.">${icon('link')}<span>Copy link</span></button>
			<button class="button sm" type="button" data-copy="${esc(discordText(r))}" data-copied="Copied the Discord post. It links to this release." data-owner-only hidden>${icon('discord')}<span>Copy Discord post</span></button>
		</div>
	</header>
	${r.new?.length ? `<h3>New</h3><ul class="log">${r.new.map(item).join('')}</ul>` : ''}
	${r.updated?.length ? `<h3>Updated</h3><ul class="log">${r.updated.map(item).join('')}</ul>` : ''}
	${r.all ? `<h3>All plugins</h3><p>${esc(r.all)}</p>` : ''}
	<div class="from-community" data-release="${releaseSlug(r)}" hidden><h3>From the community</h3><ul></ul></div>
</article>`
}

/** The release as a Discord post, in the owner's usual format, linking to the release page. */
function discordText(r) {
	const line = i => {
		const p = byId.get(i.id)
		return p ? `**${p.name} ${i.version}**: ${i.text}` : ''
	}
	const fresh = r.new ?? []
	const updated = r.updated ?? []
	const count = updated.length + (r.all ? 1 : 0)
	// New plugins, updates, or both, in the title.
	const title = fresh.length
		? count
			? 'BIG Updates/Plugins Released!'
			: `New Plugin${fresh.length > 1 ? 's' : ''} Released!`
		: count > 2
			? 'BIG Updates Released!'
			: `New Update${count > 1 ? 's' : ''} Released!`
	const items = [...fresh.map(line), ...updated.map(line), ...(r.all ? [`**All plugins**: ${r.all}`] : [])].filter(Boolean)
	return [
		`## ${title}`,
		'',
		'Add this in Settings > Plugins > Advanced > Repository URL:',
		`\`${repoUrl}\``,
		'',
		items.join('\n\n'),
		'',
		// Only the release link keeps its preview on Discord; <...> hides the others.
		`[Full changelog](${SITE}/changelog/${releaseSlug(r)}) · [Source Code](<${GITHUB}>)`,
		'',
		'',
		`-# Full list of plugins [Here](<${SITE}/plugins>)`,
		`-# Check the [Roadmap](<${SITE}/roadmap>) to see my next ideas of plugins!`,
		"-# Don't forget to like this post to motivate me do more updates/plugins!",
		`-# Please report [Bugs](<${SITE}/feedback/new?type=bug>), [Suggestions](<${SITE}/feedback/new?type=suggestion>) and [Conflicts with other plugins](<${SITE}/feedback/new?type=conflict>) so they can be fixed/implemented!`,
	].join('\n')
}

/** A short summary for link previews: which plugins changed, with versions. */
function releaseSummary(r) {
	const names = list => list.map(i => `${byId.get(i.id)?.name ?? i.id} ${i.version}`).join(', ')
	const parts = []
	if (r.new?.length) parts.push(`New: ${names(r.new)}.`)
	if (r.updated?.length) parts.push(`Updated: ${names(r.updated)}.`)
	return parts.join(' ')
}

function changelogPage() {
	const body = `
<div class="page-head">
	<h1>Changelog</h1>
	<p class="lede">What changed in each release. Updates install by themselves when <b>Allow updates</b> is on.</p>
</div>
<div class="releases">${changelog.map(r => releaseArticle(r)).join('')}</div>`
	return page({ path: '/changelog', title: 'Changelog', description: 'What changed in each release of the plugins.', body, scripts: ['release'] })
}

function releasePage(r) {
	const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/changelog">Changelog</a></nav>
<div class="releases">${releaseArticle(r, true)}</div>
<section class="section ask">
	<div class="ask-card">
		<h2>Get these updates</h2>
		<p>With the repository added and <b>Allow updates</b> on, they install by themselves. New here? It takes a minute.</p>
		${copyBox()}
		<div class="hero-links"><a class="button ghost" href="/install">How to install</a><a class="button ghost" href="/feedback/new?type=bug">Report a bug</a></div>
	</div>
</section>`
	return page({
		path: `/changelog/${releaseSlug(r)}`,
		title: `Update of ${longDate(r.date)}: ${r.title}`,
		description: releaseSummary(r),
		body,
		scripts: ['release'],
	})
}

function roadmapPage() {
	const columns = [
		['planned', 'Planned', 'Accepted and waiting for its turn.'],
		['progress', 'In progress', 'Being built right now.'],
		['testing', 'Testing', 'On the test repository, close to release.'],
		['done', 'Released', 'Out in the last weeks.'],
	]
	const body = `
<div class="page-head row-head">
	<div>
		<h1>Roadmap</h1>
		<p class="lede">What is coming next. Ideas get here from <a href="/feedback">suggestions</a>: vote for the ones you want.</p>
	</div>
	<button class="button primary" type="button" id="add-toggle" data-owner-only hidden>${icon('plus')}Add to roadmap</button>
</div>
<form class="panel roadmap-add" id="add-form" hidden>
	<h2>New roadmap item</h2>
	<div class="grid-fields">
		<div class="field"><label for="r-title">Title</label><input id="r-title" name="title" maxlength="120" required placeholder="For example Lyrics in Music Controls"></div>
		<div class="field"><label for="r-status">Column</label><select id="r-status" name="status"><option value="planned">Planned</option><option value="progress">In progress</option><option value="testing">Testing</option><option value="done">Released</option></select></div>
		<div class="field"><label for="r-plugin">Plugin</label><select id="r-plugin" name="plugin"><option value="">General</option><option value="new">A new plugin</option>${plugins.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
		<div class="field"><label for="r-type">Kind</label><select id="r-type" name="type"><option value="suggestion">Feature or idea</option><option value="bug">Bug fix</option></select></div>
	</div>
	<div class="field"><label for="r-body">Details (optional)</label><textarea id="r-body" name="body" rows="3" maxlength="6000" placeholder="Shown on the item's page, where people can vote and comment"></textarea></div>
	<p class="form-error" id="r-error" role="alert" hidden></p>
	<div class="form-actions"><button class="button primary" type="submit">Add</button><button class="button ghost" type="button" id="add-cancel">Cancel</button></div>
</form>
<section class="polls-section" id="polls" hidden>
	<div class="section-head"><h2>Polls</h2><button class="button sm" type="button" id="poll-toggle" data-owner-only hidden>${icon('plus')}New poll</button></div>
	<form class="panel poll-form" id="poll-form" hidden>
		<div class="field"><label for="p-question">Question</label><input id="p-question" maxlength="140" placeholder="Which plugin should I make next?"></div>
		<div class="field"><label>Options</label><div class="poll-options">${[1, 2, 3, 4, 5, 6].map(n => `<input data-option maxlength="80" placeholder="Option ${n}${n > 2 ? ' (optional)' : ''}">`).join('')}</div></div>
		<div class="field"><label for="p-days">Closes after</label><select id="p-days"><option value="0">Never, until I close it</option><option value="3">3 days</option><option value="7" selected>7 days</option><option value="14">14 days</option><option value="30">30 days</option></select></div>
		<p class="form-error" id="p-error" role="alert" hidden></p>
		<div class="form-actions"><button class="button primary" type="submit">Start the poll</button><button class="button ghost" type="button" id="poll-cancel">Cancel</button></div>
	</form>
	<div class="polls" data-polls="all"></div>
</section>
<div class="board" id="board">
	${columns
		.map(
			([id, name, hint]) => `<section class="column" data-status="${id}">
		<header><span class="dot s-${id}"></span><h2>${name}</h2><span class="count" data-count="${id}"></span></header>
		<p class="column-hint">${hint}</p>
		<div class="cards" data-cards="${id}"><div class="skeleton"></div><div class="skeleton"></div></div>
	</section>`,
		)
		.join('')}
</div>`
	return page({ path: '/roadmap', title: 'Roadmap', description: 'What is planned, in progress, in testing and just released.', body, scripts: ['roadmap'], wide: true })
}

function feedbackPage() {
	const body = `
<div class="page-head row-head">
	<div>
		<h1>Feedback</h1>
		<p class="lede">Suggestions, bugs and conflicts, in the open. Vote for what matters to you.</p>
	</div>
	<a class="button primary" href="/feedback/new" id="new-post">${icon('plus')}New post</a>
</div>
<div class="tabs" role="tablist" aria-label="Kind">
	<button role="tab" data-type="" aria-selected="true">All</button>
	<button role="tab" data-type="suggestion" aria-selected="false">Suggestions</button>
	<button role="tab" data-type="bug" aria-selected="false">Bugs</button>
	<button role="tab" data-type="conflict" aria-selected="false">Conflicts</button>
</div>
<div class="filters">
	<label class="search">${icon('search')}<input type="search" id="q" placeholder="Search feedback" autocomplete="off" aria-label="Search feedback"><kbd>/</kbd></label>
	<select id="plugin" aria-label="Plugin"><option value="">All plugins</option>${plugins.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}<option value="new">New plugin ideas</option></select>
	<select id="status" aria-label="Status"><option value="active">Open</option><option value="closed">Closed</option><option value="">Any status</option></select>
	<select id="sort" aria-label="Sort"><option value="top">Most votes</option><option value="new">Newest</option><option value="active">Recently active</option></select>
	<label class="check" id="mine-wrap" hidden><input type="checkbox" id="mine"> Mine</label>
</div>
<div class="post-list" id="posts"><div class="skeleton tall"></div><div class="skeleton tall"></div><div class="skeleton tall"></div></div>
<button class="button ghost more" id="more" hidden>Show more</button>`
	return page({ path: '/feedback', title: 'Feedback', description: 'Suggestions, bug reports and plugin conflicts, with votes.', body, scripts: ['feedback'] })
}

function composePage() {
	const options = plugins.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')
	const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/feedback">Feedback</a></nav>
<div class="page-head"><h1>New post</h1><p class="lede">Everyone can read it and vote on it. You get answers on the post itself.</p></div>
<div class="signin-optional panel" id="signin-needed" hidden>
	<p>You can post without an account. <b>Signing in with Discord</b> is optional: it shows your name and avatar, lets you edit the post, and sends you a notification when someone answers.</p>
	<a class="button discord sm" data-login href="/api/auth/login">${icon('discord')}Sign in with Discord</a>
</div>
<form class="compose" id="compose" novalidate>
	<div class="field guest-only" hidden>
		<label for="f-guest">Your name (optional)</label>
		<input id="f-guest" name="guestName" maxlength="32" placeholder="Shown on the post, for example your Discord name" autocomplete="nickname">
	</div>
	<fieldset class="kinds">
		<legend>What is it?</legend>
		<label class="kind"><input type="radio" name="type" value="suggestion" checked><span>${icon('idea')}<b>Suggestion</b><small>A feature, a change, or a new plugin</small></span></label>
		<label class="kind"><input type="radio" name="type" value="bug"><span>${icon('bug')}<b>Bug</b><small>Something in a plugin does not work</small></span></label>
		<label class="kind"><input type="radio" name="type" value="conflict"><span>${icon('conflict')}<b>Conflict</b><small>Breaks only together with another plugin</small></span></label>
	</fieldset>
	<div class="field">
		<label for="f-plugin">Plugin</label>
		<select id="f-plugin" name="plugin"><option value="" data-for="suggestion">General, not about one plugin</option><option value="new" data-for="suggestion">A new plugin idea</option>${options}</select>
	</div>
	<div class="field conflict-only">
		<label for="f-other-name">The other plugin</label>
		<input id="f-other-name" name="otherName" maxlength="80" placeholder="Its name, for example Message Logger">
	</div>
	<div class="field conflict-only">
		<label for="f-other-url">Link to the other plugin or its repository</label>
		<input id="f-other-url" name="otherUrl" type="url" maxlength="300" placeholder="https://github.com/someone/plugins" inputmode="url">
		<small class="hint">Paste the repository link you added in Valenced, or its GitHub page.</small>
	</div>
	<div class="field">
		<label for="f-title">Title</label>
		<input id="f-title" name="title" maxlength="120" required placeholder="Short and specific" autocomplete="off">
		<div class="similar" id="similar" hidden><p>These look similar. If one is the same, vote there instead:</p><ul></ul></div>
	</div>
	<div class="field">
		<label for="f-body" id="body-label">Describe it</label>
		<textarea id="f-body" name="body" rows="7" maxlength="6000" required></textarea>
		<small class="hint">You can use **bold**, \`code\` and links. Paste image links for screenshots.</small>
	</div>
	<div class="grid-fields report-only">
		<div class="field"><label for="f-platform">Phone</label><select id="f-platform" name="platform"><option value="">Choose</option><option value="android">Android</option><option value="ios">iPhone or iPad</option><option value="both">Both</option></select></div>
		<div class="field"><label for="f-version">Plugin version</label><input id="f-version" name="pluginVersion" maxlength="24" placeholder="For example 2.3.0"></div>
		<div class="field"><label for="f-discord">Discord version</label><input id="f-discord" name="discordVersion" maxlength="40" placeholder="Settings, bottom of the page"></div>
		<div class="field"><label for="f-device">Device</label><input id="f-device" name="device" maxlength="60" placeholder="For example Pixel 8"></div>
	</div>
	<p class="form-error" id="form-error" role="alert" hidden></p>
	<div class="form-actions"><button class="button primary" type="submit" id="submit">Post</button><a class="button ghost" href="/feedback">Cancel</a></div>
</form>`
	return page({ path: '/feedback/new', title: 'New post', description: 'Post a suggestion, a bug report or a plugin conflict.', body, scripts: ['compose'] })
}

function threadPage() {
	const body = `
<nav class="crumbs" aria-label="Breadcrumb"><a href="/feedback">Feedback</a></nav>
<div id="thread"><div class="skeleton tall"></div><div class="skeleton"></div></div>`
	return page({ path: '/feedback/post', title: 'Feedback', description: 'A suggestion, bug report or conflict about the plugins.', body, scripts: ['thread'] })
}

function adminPage() {
	const body = `
<div class="page-head row-head"><div><h1>Owner</h1><p class="lede">Moderation. Only you can open this.</p></div></div>
<div class="tabs" role="tablist" aria-label="Owner tools">
	<button role="tab" data-tab="inbox" aria-selected="true">Inbox</button>
	<button role="tab" data-tab="testers" aria-selected="false">Testers</button>
	<button role="tab" data-tab="people" aria-selected="false">People</button>
</div>
<div id="admin"><div class="skeleton tall"></div></div>`
	return page({ path: '/admin', title: 'Owner', description: 'Owner tools.', body, scripts: ['admin'], wide: true })
}

function testersPage() {
	const body = `
<div class="page-head">
	<h1>Testers</h1>
	<p class="lede">Try new plugin versions before everyone else and tell me what breaks. Testers get a second repository with the versions that are still being tested.</p>
</div>
<div class="testers-grid">
	<section class="panel testers-about">
		<h2>How it works</h2>
		<ol class="tester-steps">
			<li><b>Apply</b> with your Discord account below. It takes a minute.</li>
			<li><b>Wait for an answer.</b> You get a notification on this site when I reply.</li>
			<li><b>Add the testing repository</b> in Valenced. The link shows on this page once you are in.</li>
			<li><b>Report what you find</b> as a <a href="/feedback/new?type=bug">bug</a>, and say it is a testing version.</li>
		</ol>
		<h2>Good to know</h2>
		<ul class="tester-notes">
			<li>Testing versions can break things. Keep the normal repository too, so you can go back.</li>
			<li>Testers on iPhone are especially welcome: most testing happens on Android.</li>
			<li>Please do not share the testing link. Leave the program here any time.</li>
		</ul>
	</section>
	<section class="panel" id="tester-box" aria-live="polite"><div class="skeleton tall"></div></section>
</div>`
	return page({ path: '/testers', title: 'Testers', description: 'Try new plugin versions before everyone else: apply to become a tester.', body, scripts: ['testers'] })
}

function statusPage() {
	const body = `
<div class="page-head row-head">
	<div>
		<h1>Plugin status</h1>
		<p class="lede" id="status-summary">How every plugin is doing, from the errors plugins report and the known issues.</p>
	</div>
	<button class="button primary" type="button" id="issue-toggle" data-owner-only hidden>${icon('plus')}Add a known issue</button>
</div>
<form class="panel issue-form" id="issue-form" hidden>
	<div class="grid-fields">
		<div class="field"><label for="i-plugin">Plugin</label><select id="i-plugin">${plugins.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></div>
		<div class="field"><label for="i-severity">How bad</label><select id="i-severity"><option value="warn">Partly broken</option><option value="bad">Not working</option><option value="info">Just so you know</option></select></div>
	</div>
	<div class="field"><label for="i-text">What is wrong</label><input id="i-text" maxlength="300" placeholder="For example: the player does not show on Discord 261. A fix is in testing."></div>
	<div class="field"><label for="i-post">Feedback post number (optional)</label><input id="i-post" inputmode="numeric" placeholder="For example 12"></div>
	<p class="form-error" id="i-error" role="alert" hidden></p>
	<div class="form-actions"><button class="button primary" type="submit">Add the issue</button><button class="button ghost" type="button" id="issue-cancel">Cancel</button></div>
</form>
<div class="status-list" id="status-list">
	${plugins
		.map(
			p => `<a class="status-row" href="/plugins/${p.slug}" data-status-row="${p.id}">
		${tile(p, 'sm')}
		<span class="status-name"><b>${esc(p.name)}</b><span class="ver">${esc(p.version)}</span></span>
		<span class="status-state" data-state><span class="dot"></span><span>Checking</span></span>
	</a>`,
		)
		.join('')}
</div>
<p class="muted small status-note">A plugin turns yellow or red when it has a known issue.</p>`
	return page({ path: '/status', title: 'Plugin status', description: 'How every plugin is doing right now, with known issues.', body, scripts: ['status'] })
}

function personShell() {
	const body = `<div id="person"><div class="skeleton tall"></div></div>`
	return page({ path: '/u/person', title: 'Profile', description: 'Posts and badges.', body, scripts: ['person'] })
}

function notFoundPage() {
	const body = `
<div class="lost">
	${MOON}
	<h1>Nothing here</h1>
	<p class="lede">This page does not exist, or it moved.</p>
	<div class="hero-links"><a class="button primary" href="/">Go home</a><a class="button ghost" href="/plugins">Browse plugins</a></div>
</div>`
	return page({ path: '/404', title: 'Not found', description: 'This page does not exist.', body })
}

/* ---------- write everything ---------- */

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
cpSync(join(site, 'static'), out, { recursive: true })

const write = (path, text) => {
	const file = join(out, path)
	mkdirSync(dirname(file), { recursive: true })
	writeFileSync(file, text)
}

write('index.html', homePage())
write('plugins.html', catalogPage())
for (const p of plugins) write(`plugins/${p.slug}.html`, pluginPage(p))
write('install.html', installPage())
write('changelog.html', changelogPage())
for (const r of changelog) write(`changelog/${releaseSlug(r)}.html`, releasePage(r))
// A date whose releases all have slugs still opens: it shows the first release of that day.
for (const date of new Set(changelog.map(r => r.date)))
	if (!changelog.some(r => releaseSlug(r) === date))
		write(`changelog/${date}.html`, releasePage(changelog.findLast(r => r.date === date)))
write('og.png', ogImage())
write('roadmap.html', roadmapPage())
write('feedback.html', feedbackPage())
write('feedback/new.html', composePage())
write('thread.html', threadPage())
write('admin.html', adminPage())
write('404.html', notFoundPage())
write('status.html', statusPage())
write('testers.html', testersPage())
write('person.html', personShell())
for (const p of plugins) for (const shot of p.shots) cpSync(shot.from, join(out, 'media', p.slug, shot.file))
// Releases for the search box and the "released in" links.
write(
	'data/changelog.json',
	JSON.stringify(
		changelog.map(r => ({
			date: r.date,
			slug: releaseSlug(r),
			title: r.title,
			items: [...(r.new ?? []), ...(r.updated ?? [])].map(i => ({ id: i.id, version: i.version })),
		})),
	),
)

// The catalog the API and the pages use (names, versions, categories), without the READMEs.
write(
	'data/plugins.json',
	JSON.stringify(
		plugins.map(({ id, slug, name, description, version, category, icon: i, hue, theme }) => ({
			id,
			slug,
			name,
			description,
			version,
			category,
			icon: i,
			hue,
			theme,
		})),
	),
)
write('data/icons.json', JSON.stringify(ICONS))

// index.json for Valenced, with the zips served from this site instead of GitHub.
const served = structuredClone(index)
mkdirSync(join(out, 'pool'), { recursive: true })
let copied = 0
for (const entry of Object.values(served.plugins))
	for (const version of Object.values(entry.versions)) {
		const file = basename(new URL(version.url).pathname)
		const from = join(repo, 'pool', file)
		if (!existsSync(from)) continue // keeps the GitHub address for a zip the clone does not have
		cpSync(from, join(out, 'pool', file))
		// Encoded, so Valenced gets the zip without a redirect from @ to %40.
		version.url = `${SITE}/pool/${encodeURIComponent(file)}`
		copied++
	}
write('index.json', `${JSON.stringify(served, null, 2)}\n`)

console.log(`Built ${plugins.length} add-ons, ${copied} zips, ${changelog.length} releases into dist/`)
