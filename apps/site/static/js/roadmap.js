import { api, esc, icon, pluginsById, ready, toast, typeBadge, user } from './app.js'

const plugins = await pluginsById()
await ready

function card(post) {
	const p = plugins.get(post.plugin)
	const chip =
		post.plugin === 'new'
			? `<span class="plugin-chip" style="--h:48">${icon('idea')}New plugin</span>`
			: p
				? `<span class="plugin-chip" style="--h:${p.hue}">${icon(p.icon)}${esc(p.name)}</span>`
				: ''
	return `<a class="card" href="/feedback/${post.id}">
		${chip}
		<b>${esc(post.title)}</b>
		<span class="card-foot">${typeBadge(post.type)}<span>${icon('up')} ${post.score}</span></span>
	</a>`
}

async function load() {
	try {
		const { columns } = await api('/api/roadmap')
		for (const [status, posts] of Object.entries(columns)) {
			const box = document.querySelector(`[data-cards="${status}"]`)
			const count = document.querySelector(`[data-count="${status}"]`)
			if (!box) continue
			box.innerHTML = posts.length ? posts.map(card).join('') : '<p class="column-empty">Nothing here right now.</p>'
			count.textContent = posts.length || ''
		}
	} catch (error) {
		document.getElementById('board').innerHTML = `<p class="empty">${esc(error.message)}</p>`
	}
}

/* ---------- the owner adds an item without a suggestion ---------- */

const form = document.getElementById('add-form')
const toggle = document.getElementById('add-toggle')
const error = document.getElementById('r-error')
toggle?.addEventListener('click', () => {
	form.hidden = !form.hidden
	if (!form.hidden) document.getElementById('r-title').focus()
})
document.getElementById('add-cancel')?.addEventListener('click', () => {
	form.hidden = true
})
form?.addEventListener('submit', async event => {
	event.preventDefault()
	error.hidden = true
	const data = Object.fromEntries(new FormData(form))
	const button = form.querySelector('button[type="submit"]')
	button.disabled = true
	try {
		await api('/api/posts', { method: 'POST', body: { ...data, roadmapOnly: true } })
		form.reset()
		form.hidden = true
		toast('Added to the roadmap.')
		await load()
	} catch (problem) {
		error.textContent = problem.message
		error.hidden = false
	}
	button.disabled = false
})

load()

/* ---------- polls ---------- */

const { mountPolls } = await import('./polls.js')
const pollsSection = document.getElementById('polls')
const polls = await mountPolls({
	onEmpty: (_, empty) => {
		pollsSection.hidden = empty && !user?.owner
	},
})
const pollForm = document.getElementById('poll-form')
document.getElementById('poll-toggle')?.addEventListener('click', () => {
	pollForm.hidden = !pollForm.hidden
	if (!pollForm.hidden) document.getElementById('p-question').focus()
})
document.getElementById('poll-cancel')?.addEventListener('click', () => {
	pollForm.hidden = true
})
pollForm?.addEventListener('submit', async event => {
	event.preventDefault()
	const problem = document.getElementById('p-error')
	problem.hidden = true
	try {
		const { polls: list } = await api('/api/polls', {
			method: 'POST',
			body: {
				question: document.getElementById('p-question').value,
				options: [...pollForm.querySelectorAll('[data-option]')].map(i => i.value),
				days: document.getElementById('p-days').value,
			},
		})
		polls.set(list)
		pollForm.reset()
		pollForm.hidden = true
		toast('Poll started.')
	} catch (error) {
		problem.textContent = error.message
		problem.hidden = false
	}
})

/* ---------- the owner drags cards between columns (desktop) ---------- */

if (user?.owner) {
	const board = document.getElementById('board')
	board.classList.add('can-drag')
	let dragged = null
	board.addEventListener('dragstart', event => {
		const card = event.target.closest('.card')
		if (!card) return
		dragged = card
		card.classList.add('dragging')
		event.dataTransfer.effectAllowed = 'move'
		event.dataTransfer.setData('text/plain', card.getAttribute('href'))
	})
	board.addEventListener('dragend', () => {
		dragged?.classList.remove('dragging')
		for (const c of board.querySelectorAll('.column')) c.classList.remove('drop')
	})
	board.addEventListener('dragover', event => {
		const column = event.target.closest('.column')
		if (!column || !dragged) return
		event.preventDefault()
		for (const c of board.querySelectorAll('.column')) c.classList.toggle('drop', c === column)
	})
	board.addEventListener('drop', async event => {
		const column = event.target.closest('.column')
		if (!column || !dragged) return
		event.preventDefault()
		const id = dragged.getAttribute('href').split('/').pop()
		const status = column.dataset.status
		try {
			await api(`/api/posts/${id}`, { method: 'PATCH', body: { status } })
			toast(status === 'done' ? 'Marked as released.' : 'Moved.')
			if (status === 'done') import('./motion.js').then(m => m.confetti(column))
			await load()
		} catch (error) {
			toast(error.message, 'error')
		}
	})
	new MutationObserver(() => {
		for (const card of board.querySelectorAll('.card')) card.draggable = true
	}).observe(board, { childList: true, subtree: true })
}
