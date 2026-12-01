// Polls: shown on the home page (the newest open one) and on the roadmap (all of them).
import { ago, api, esc, icon, loginUrl, toast, user } from './app.js'

function poll(p) {
	const total = p.votes.reduce((a, b) => a + b, 0)
	const top = Math.max(...p.votes)
	const voted = p.mine != null
	const showResults = voted || !p.open
	const ends = p.open ? (p.closes_at ? `Closes ${ago(p.closes_at)}` : 'Open') : 'Closed'
	return `<article class="poll${p.open ? '' : ' closed'}" data-poll="${p.id}">
		<header><span class="poll-icon">${icon('poll')}</span><h3>${esc(p.question)}</h3></header>
		<div class="poll-choices">${p.options
			.map((option, i) => {
				const share = total ? Math.round((p.votes[i] / total) * 100) : 0
				return `<button type="button" class="choice${p.mine === i ? ' mine' : ''}${showResults && p.votes[i] === top && top > 0 ? ' leading' : ''}" data-choice="${i}" ${p.open ? '' : 'disabled'} aria-pressed="${p.mine === i}">
					<span class="choice-bar" style="--share:${showResults ? share : 0}%"></span>
					<span class="choice-text">${p.mine === i ? icon('check') : ''}${esc(option)}</span>
					${showResults ? `<span class="choice-share">${share}%</span>` : ''}
				</button>`
			})
			.join('')}</div>
		<footer class="poll-foot"><span>${total} ${total === 1 ? 'vote' : 'votes'}</span><span>${ends}</span>${
			user?.owner
				? `<span class="poll-owner"><button class="text-button" data-close="${p.id}" data-on="${p.open ? 1 : 0}">${p.open ? 'Close' : 'Reopen'}</button><button class="text-button" data-delete-poll="${p.id}">Delete</button></span>`
				: ''
		}</footer>
	</article>`
}

/** Fills every [data-polls] box on the page and keeps them in sync after a vote. */
export async function mountPolls({ onEmpty } = {}) {
	const boxes = [...document.querySelectorAll('[data-polls]')]
	if (!boxes.length) return
	let list = []
	const draw = () => {
		for (const box of boxes) {
			const shown = box.dataset.polls === 'home' ? list.filter(p => p.open).slice(0, 1) : list
			box.innerHTML = shown.map(poll).join('')
			onEmpty?.(box, shown.length === 0)
		}
	}
	try {
		list = (await api('/api/polls')).polls
	} catch {
		list = []
	}
	draw()
	document.addEventListener('click', async event => {
		const choice = event.target.closest('[data-choice]')
		const close = event.target.closest('[data-close]')
		const remove = event.target.closest('[data-delete-poll]')
		if (!choice && !close && !remove) return
		try {
			if (choice) {
				if (!user) {
					toast('Sign in with Discord to vote.', 'error')
					setTimeout(() => location.assign(loginUrl()), 900)
					return
				}
				const id = choice.closest('[data-poll]').dataset.poll
				list = (await api(`/api/polls/${id}/vote`, { method: 'POST', body: { choice: Number(choice.dataset.choice) } })).polls
			} else if (close) {
				list = (await api(`/api/polls/${close.dataset.close}`, { method: 'PATCH', body: { closed: close.dataset.on === '1' } })).polls
			} else if (remove) {
				if (!confirm('Delete this poll and its votes?')) return
				list = (await api(`/api/polls/${remove.dataset.deletePoll}`, { method: 'DELETE' })).polls
			}
			draw()
		} catch (error) {
			toast(error.message, 'error')
		}
	})
	return {
		set(polls) {
			list = polls
			draw()
		},
	}
}
