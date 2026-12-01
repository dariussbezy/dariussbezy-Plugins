import { api, esc, icon, installs, pluginsById, postCard, ready, user, wireVotes } from './app.js'
import { areaChart } from './charts.js'

const box = document.getElementById('plugin-feedback')
const id = box?.dataset.plugin
installs()

/* ---------- feedback about this plugin ---------- */

if (box) {
	try {
		const [data, plugins] = await Promise.all([api(`/api/posts?plugin=${encodeURIComponent(id)}&status=active&sort=top`), pluginsById(), ready])
		const posts = data.posts.slice(0, 5)
		box.innerHTML = posts.length
			? posts.map(post => postCard(post, { plugins, voted: data.voted.includes(post.id), ownerId: data.ownerId, people: data.people })).join('')
			: `<p class="empty">Nothing open about this plugin. <a href="/feedback/new?type=suggestion&amp;plugin=${encodeURIComponent(id)}">Suggest something</a>.</p>`
		wireVotes(box)
	} catch {
		box.innerHTML = '<p class="empty">Feedback could not load. Refresh the page to try again.</p>'
	}
}

/* ---------- health, known issues, install history ---------- */

const STATE = { ok: ['Working', 'ok'], info: ['Working, with a note', 'info'], warn: ['Some problems', 'warn'], bad: ['Not working', 'bad'] }
const SEVERITY = { info: 'Note', warn: 'Known issue', bad: 'Not working' }

if (id) {
	const [health, issues, history] = await Promise.all([
		api('/api/health').catch(() => null),
		api('/api/issues').catch(() => null),
		api('/api/history').catch(() => null),
	])
	const chip = document.querySelector(`[data-health="${id}"]`)
	const state = health?.plugins[id]?.status
	if (chip && state) {
		chip.innerHTML = `<span class="dot st-${STATE[state][1]}"></span>${STATE[state][0]}`
		chip.hidden = false
	}
	const banner = document.querySelector(`[data-issues="${id}"]`)
	const mine = issues?.issues.filter(i => i.plugin === id) ?? []
	if (banner && mine.length)
		banner.innerHTML = mine
			.map(
				i => `<p class="issue sev-${i.severity}">${icon(i.severity === 'info' ? 'info' : 'pulse')}<span><b>${SEVERITY[i.severity]}:</b> ${esc(i.text)}${i.post_id ? ` <a href="/feedback/${i.post_id}">Follow it</a>` : ''}</span></p>`,
			)
			.join('')
	if (banner && user?.owner)
		banner.insertAdjacentHTML('beforeend', `<p class="owner-hint"><a class="link small" href="/status">${icon('plus')}Add or remove known issues on the status page</a></p>`)
	const values = history?.series[id]
	const section = document.querySelector(`[data-chart="${id}"]`)
	if (section && values?.some(v => v > 0)) {
		section.hidden = false
		// Start where the numbers start (at least two weeks shown), not with months of zeros.
		const first = Math.max(0, Math.min(values.findIndex(v => v > 0), values.length - 14))
		areaChart(section.querySelector('.chart'), history.days.slice(first), values.slice(first))
		section.querySelector('.section-head .muted').textContent = first ? `Since ${new Date(history.days[first]).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}` : 'Last 90 days'
	}
}

/* ---------- screenshots ---------- */

const shots = [...document.querySelectorAll('[data-shot] img')]
if (shots.length) {
	const viewer = document.createElement('dialog')
	viewer.className = 'lightbox'
	viewer.innerHTML = `<button class="icon-button lightbox-close" type="button" aria-label="Close">${icon('x')}</button><img alt=""><div class="lightbox-nav"><button class="icon-button" type="button" data-step="-1" aria-label="Previous">‹</button><button class="icon-button" type="button" data-step="1" aria-label="Next">›</button></div>`
	document.body.append(viewer)
	const image = viewer.querySelector('img')
	let at = 0
	const show = i => {
		at = (i + shots.length) % shots.length
		image.src = shots[at].src
		image.alt = shots[at].alt
	}
	document.addEventListener('click', event => {
		const shot = event.target.closest('[data-shot]')
		if (shot) {
			show(Number(shot.dataset.shot))
			viewer.showModal()
		}
	})
	viewer.addEventListener('click', event => {
		const step = event.target.closest('[data-step]')
		if (step) show(at + Number(step.dataset.step))
		else if (event.target === viewer || event.target.closest('.lightbox-close')) viewer.close()
	})
	viewer.addEventListener('keydown', event => {
		if (event.key === 'ArrowRight') show(at + 1)
		if (event.key === 'ArrowLeft') show(at - 1)
	})
}
