import {
	ago,
	api,
	badges,
	esc,
	fullDate,
	icon,
	loginUrl,
	pluginChip,
	pluginsById,
	ready,
	rich,
	statusBadge,
	statusName,
	toast,
	typeBadge,
	user,
	wireVotes,
} from './app.js'

const root = document.getElementById('thread')
const id = Number(location.pathname.split('/').pop())
const plugins = await pluginsById()
const releases = await fetch('/data/changelog.json')
	.then(r => r.json())
	.catch(() => [])
await ready

const STATUSES = {
	suggestion: ['open', 'review', 'planned', 'progress', 'testing', 'done', 'declined', 'duplicate'],
	bug: ['open', 'confirmed', 'progress', 'testing', 'done', 'cantrepro', 'wontfix', 'duplicate'],
	conflict: ['open', 'confirmed', 'progress', 'testing', 'done', 'cantrepro', 'wontfix', 'duplicate'],
}
const PLATFORM = { android: 'Android', ios: 'iPhone or iPad', both: 'Android and iOS' }
const REACTIONS = ['👍', '❤️', '😂', '🎉', '👀', '🙏']

let data
let replyTo = null

function who(name, avatar, authorId) {
	if (authorId === 'guest')
		return `<span class="who-link"><img class="avatar sm" src="${esc(avatar)}" alt="" loading="lazy"><b>${esc(name)}</b></span><span class="muted small">not signed in</span>`
	return `<a class="who-link" href="/u/${esc(authorId)}"><img class="avatar sm" src="${esc(avatar)}" alt="" loading="lazy"><b>${esc(name)}</b></a>${badges(data.people?.[authorId]?.badges)}`
}

function details(post) {
	const m = post.meta ?? {}
	const rows = []
	if (post.type === 'conflict' && m.otherName) rows.push(['Conflicts with', `${esc(m.otherName)}${m.otherVersion ? ` ${esc(m.otherVersion)}` : ''}`])
	if (m.otherUrl)
		rows.push(['Its link', `<a href="${esc(m.otherUrl)}" target="_blank" rel="noopener nofollow ugc">${esc(m.otherUrl.replace(/^https:\/\//, ''))}</a>`])
	if (m.platform) rows.push(['Phone', esc(PLATFORM[m.platform] ?? m.platform)])
	if (m.pluginVersion) rows.push(['Plugin version', esc(m.pluginVersion)])
	if (m.discordVersion) rows.push(['Discord', esc(m.discordVersion)])
	if (m.device) rows.push(['Device', esc(m.device)])
	return rows.length ? `<dl class="details-list">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>` : ''
}

function reactionBar(c) {
	const mine = data.reactions.filter(r => r.comment_id === c.id)
	const shown = mine
		.filter(r => r.n > 0)
		.map(r => `<button class="reaction${r.mine ? ' mine' : ''}" type="button" data-react="${c.id}" data-emoji="${r.emoji}" aria-pressed="${!!r.mine}">${r.emoji}<span>${r.n}</span></button>`)
		.join('')
	const picker = user
		? `<span class="react-add"><button class="reaction add" type="button" data-pick="${c.id}" aria-label="Add a reaction">${icon('emoji')}</button><span class="react-picker" hidden>${REACTIONS.map(e => `<button type="button" data-react="${c.id}" data-emoji="${e}" aria-label="React ${e}">${e}</button>`).join('')}</span></span>`
		: ''
	return `<div class="reactions">${shown}${picker}</div>`
}

function comment(c) {
	if (c.kind === 'status') {
		let change = {}
		try {
			change = JSON.parse(c.body)
		} catch {}
		return `<div class="event">${icon('history')}<span>${esc(c.author_name)} changed the status to</span>${statusBadge(change.to, data.post.type)}<span title="${fullDate(c.created_at)}">${ago(c.created_at)}</span>${change.note ? `<div class="event-note rich">${rich(change.note)}</div>` : ''}</div>`
	}
	const mine = user && c.author_id === user.id
	const owner = c.author_id === data.ownerId
	const actions = []
	if (user && !data.post.locked) actions.push(`<button class="text-button" data-reply="${c.id}">${icon('reply')}Reply</button>`)
	if (mine) actions.push(`<button class="text-button" data-edit-comment="${c.id}">Edit</button>`)
	if (user?.owner) {
		actions.push(`<button class="text-button" data-answer="${c.id}" data-on="${c.answer ? 0 : 1}">${c.answer ? 'Unmark answer' : 'Mark as answer'}</button>`)
		actions.push(`<button class="text-button" data-hide-comment="${c.id}" data-on="${c.hidden ? 0 : 1}">${c.hidden ? 'Show' : 'Hide'}</button>`)
	}
	if (mine || user?.owner) actions.push(`<button class="text-button" data-delete-comment="${c.id}">Delete</button>`)
	const quote = c.reply_to
		? `<a class="reply-quote" href="#c${c.reply_to}">${icon('reply')}<span><b>${esc(c.reply_name)}</b> ${esc(c.reply_excerpt ?? '')}</span></a>`
		: ''
	return `<article class="bubble${owner ? ' owner' : ''}${c.answer ? ' answer' : ''}${c.hidden ? ' is-hidden' : ''}" id="c${c.id}">
		<header class="bubble-head">${who(c.author_name, c.author_avatar, c.author_id)}${c.answer ? `<span class="badge s-done">${icon('check')}Answer</span>` : ''}<span title="${fullDate(c.created_at)}">${ago(c.created_at)}</span>${c.edited_at ? '<span>edited</span>' : ''}</header>
		${quote}
		<div class="rich" data-body="${c.id}">${rich(c.body)}</div>
		<footer class="bubble-foot">${reactionBar(c)}${actions.length ? `<span class="bubble-actions">${actions.join('')}</span>` : ''}</footer>
	</article>`
}

function releasedLine(post) {
	if (!post.released_in) return ''
	const p = plugins.get(post.plugin)
	const release = releases.find(r => r.items.some(i => i.id === post.plugin && i.version === post.released_in))
	const label = `${p ? `${esc(p.name)} ` : ''}${esc(post.released_in)}`
	return `<p class="released-line">${icon('sparkle')}<span>Released in ${release ? `<a href="/changelog/${release.slug ?? release.date}">${label}</a>` : `<b>${label}</b>`}${post.author_id !== data.ownerId ? `. Thanks, ${esc(post.author_name)}!` : ''}</span></p>`
}

function ownerTools(post) {
	const options = STATUSES[post.type].map(s => `<option value="${s}"${s === post.status ? ' selected' : ''}>${esc(statusName(s, post.type))}</option>`).join('')
	return `<div class="panel owner-tools">
		<h2>Owner</h2>
		<label for="o-status">Status</label>
		<select id="o-status">${options}</select>
		<label for="o-note">Note with the change (optional)</label>
		<textarea id="o-note" rows="3" placeholder="Shown in the thread, for example the version that fixes it"></textarea>
		<button class="button primary sm" data-save-status>Save status</button>
		<label for="o-released">Released in version</label>
		<div class="toggle-row"><input id="o-released" value="${esc(post.released_in ?? '')}" placeholder="For example 2.4.0" style="flex:1"><button class="button sm" data-save-released>Set</button></div>
		<label for="o-duplicate">Duplicate of post number</label>
		<div class="toggle-row"><input id="o-duplicate" inputmode="numeric" value="${post.duplicate_of ?? ''}" placeholder="For example 12" style="flex:1"><button class="button sm" data-save-duplicate>Set</button></div>
		<div class="toggle-row">
			<button class="button sm" data-flag="pinned" data-on="${post.pinned ? 0 : 1}">${icon('pin')}${post.pinned ? 'Unpin' : 'Pin'}</button>
			<button class="button sm" data-flag="locked" data-on="${post.locked ? 0 : 1}">${icon('lock')}${post.locked ? 'Unlock' : 'Lock'}</button>
			<button class="button sm" data-flag="hidden" data-on="${post.hidden ? 0 : 1}">${icon('eye')}${post.hidden ? 'Show' : 'Hide'}</button>
		</div>
	</div>`
}

function replyBox(post) {
	if (!user)
		return `<div class="panel"><p class="muted">Sign in to comment, vote and follow.</p><a class="button discord" href="${loginUrl()}">${icon('discord')}Sign in with Discord</a></div>`
	if (post.locked && !user.owner) return '<p class="duplicate-note">Comments are closed on this post.</p>'
	const target = replyTo ? data.comments.find(c => c.id === replyTo) : null
	return `<form class="reply" id="reply">
		${target ? `<p class="replying">${icon('reply')}Replying to <b>${esc(target.author_name)}</b><button class="text-button" type="button" data-cancel-reply>Cancel</button></p>` : ''}
		<label class="copy-label" for="reply-text">Your comment</label>
		<textarea id="reply-text" rows="4" maxlength="4000" placeholder="${post.type === 'suggestion' ? 'Add details, or say how you would use it' : 'Same problem? Add your phone, versions and what you tried'}"></textarea>
		<div class="reply-actions"><button class="button primary" type="submit">Comment</button><small class="hint">**bold**, \`code\` and links work.</small></div>
	</form>`
}

function render() {
	const { post, comments, duplicate, voted, following } = data
	document.title = `${post.title} · dariussbezy's Plugins`
	const mine = user && post.author_id === user.id
	const answer = comments.find(c => c.answer && !c.hidden)
	const label = post.type === 'suggestion' ? 'votes' : 'have it'
	root.innerHTML = `
	<header class="thread-head">
		<button class="vote" type="button" data-vote="${post.id}" aria-pressed="${voted}" aria-label="${post.type === 'suggestion' ? 'Vote' : 'I have this too'}">${icon('up')}<span data-score>${post.score}</span><small>${label}</small></button>
		<div class="page-head" style="margin:0">
			<h1>${post.pinned ? icon('pin') : ''}${esc(post.title)}</h1>
			<div class="post-meta">${typeBadge(post.type)}${statusBadge(post.status, post.type)}${pluginChip(post.plugin, plugins)}${post.locked ? `<span class="meta-item">${icon('lock')}Locked</span>` : ''}${post.hidden ? `<span class="meta-item">${icon('eye')}Hidden</span>` : ''}</div>
		</div>
	</header>
	${releasedLine(post)}
	${duplicate ? `<p class="duplicate-note">This is the same as <a href="/feedback/${duplicate.id}">${esc(duplicate.title)}</a>. Vote and comment there.</p>` : ''}
	<div class="thread-layout">
		<div class="thread-body">
			<article class="bubble">
				<header class="bubble-head">${who(post.author_name, post.author_avatar, post.author_id)}<span title="${fullDate(post.created_at)}">${ago(post.created_at)}</span>${post.updated_at > post.created_at + 60000 && post.updated_at !== post.status_at ? '<span>edited</span>' : ''}${
					mine || user?.owner ? `<span class="bubble-actions"><button class="text-button" data-edit>Edit</button><button class="text-button" data-delete-post>Delete</button></span>` : ''
				}</header>
				<div class="rich" id="post-body">${rich(post.body)}</div>
			</article>
			${answer ? `<h2 class="small muted">Answer</h2>${comment(answer)}<h2 class="small muted">All comments</h2>` : ''}
			${comments.map(comment).join('') || '<p class="muted">No comments yet.</p>'}
			${replyBox(post)}
		</div>
		<aside class="plugin-side">
			${
				user
					? `<div class="panel follow-panel"><button class="button${following ? '' : ' primary'}" type="button" data-follow="${following ? 0 : 1}">${icon('follow')}${following ? 'Following' : 'Follow'}</button><p class="muted small">${following ? 'You get a notification for new comments and status changes.' : 'Get a notification for new comments and status changes.'}</p></div>`
					: ''
			}
			${details(post) ? `<div class="panel"><h2>Details</h2>${details(post)}</div>` : ''}
			${user?.owner ? ownerTools(post) : ''}
			<div class="panel"><h2>Share</h2><button class="button sm" data-copy="${esc(location.href.split('?')[0].split('#')[0])}" data-copied="Link copied.">${icon('link')}<span>Copy link</span></button></div>
		</aside>
	</div>`
}

async function load() {
	try {
		data = await api(`/api/posts/${id}`)
		render()
	} catch (error) {
		root.innerHTML = `<div class="lost"><h1>Not found</h1><p class="lede">${esc(error.message)}</p><a class="button primary" href="/feedback">All feedback</a></div>`
	}
}

async function patchPost(changes, done) {
	try {
		data = await api(`/api/posts/${id}`, { method: 'PATCH', body: changes })
		render()
		if (done) toast(done)
		return true
	} catch (error) {
		toast(error.message, 'error')
		return false
	}
}

root.addEventListener('submit', async event => {
	if (event.target.id !== 'reply') return
	event.preventDefault()
	const field = document.getElementById('reply-text')
	const button = event.target.querySelector('button[type="submit"]')
	button.disabled = true
	try {
		const { comment: added } = await api(`/api/posts/${id}/comments`, { method: 'POST', body: { body: field.value, reply_to: replyTo } })
		data.comments.push(added)
		data.following = true
		replyTo = null
		render()
		document.getElementById(`c${added.id}`)?.scrollIntoView({ block: 'center' })
	} catch (error) {
		toast(error.message, 'error')
		button.disabled = false
	}
})

root.addEventListener('click', async event => {
	const t = event.target.closest('button')
	if (!t) return
	if (t.matches('[data-save-status]')) {
		const status = document.getElementById('o-status').value
		const ok = await patchPost({ status, note: document.getElementById('o-note').value }, 'Status saved. Followers get a notification.')
		if (ok && status === 'done') import('./motion.js').then(m => m.confetti(root.querySelector('.thread-head')))
	} else if (t.matches('[data-save-released]')) {
		await patchPost({ released_in: document.getElementById('o-released').value }, 'Saved.')
	} else if (t.matches('[data-save-duplicate]')) {
		await patchPost({ duplicate_of: document.getElementById('o-duplicate').value || null }, 'Saved.')
	} else if (t.dataset.flag) {
		await patchPost({ [t.dataset.flag]: t.dataset.on === '1' })
	} else if (t.dataset.follow) {
		try {
			const { following } = await api(`/api/posts/${id}/follow`, { method: 'POST', body: { on: t.dataset.follow === '1' } })
			data.following = following
			render()
			toast(following ? 'Following. You will get notifications here.' : 'Not following anymore.')
		} catch (error) {
			toast(error.message, 'error')
		}
	} else if (t.dataset.pick) {
		const picker = t.nextElementSibling
		for (const other of root.querySelectorAll('.react-picker')) if (other !== picker) other.hidden = true
		picker.hidden = !picker.hidden
	} else if (t.dataset.react) {
		const commentId = Number(t.dataset.react)
		const emoji = t.dataset.emoji
		const current = data.reactions.find(r => r.comment_id === commentId && r.emoji === emoji)
		const on = !current?.mine
		try {
			const { n } = await api(`/api/comments/${commentId}/react`, { method: 'POST', body: { emoji, on } })
			if (current) Object.assign(current, { n, mine: on ? 1 : 0 })
			else data.reactions.push({ comment_id: commentId, emoji, n, mine: 1 })
			render()
		} catch (error) {
			toast(error.message, 'error')
		}
	} else if (t.dataset.reply) {
		replyTo = Number(t.dataset.reply)
		render()
		const field = document.getElementById('reply-text')
		field?.focus()
		field?.scrollIntoView({ block: 'center' })
	} else if (t.matches('[data-cancel-reply]')) {
		replyTo = null
		render()
	} else if (t.dataset.editComment) {
		const c = data.comments.find(x => x.id === Number(t.dataset.editComment))
		const body = root.querySelector(`[data-body="${c.id}"]`)
		body.outerHTML = `<div class="reply" data-editing="${c.id}"><textarea rows="4" maxlength="4000">${esc(c.body)}</textarea><div class="reply-actions"><button class="button primary sm" type="button" data-save-comment="${c.id}">Save</button><button class="button ghost sm" type="button" data-cancel-edit>Cancel</button></div></div>`
	} else if (t.dataset.saveComment) {
		const commentId = Number(t.dataset.saveComment)
		const text = root.querySelector(`[data-editing="${commentId}"] textarea`).value
		try {
			const { comment: changed } = await api(`/api/comments/${commentId}`, { method: 'PATCH', body: { body: text } })
			Object.assign(data.comments.find(x => x.id === commentId), changed)
			render()
			toast('Comment saved.')
		} catch (error) {
			toast(error.message, 'error')
		}
	} else if (t.dataset.answer) {
		await api(`/api/comments/${t.dataset.answer}`, { method: 'PATCH', body: { answer: t.dataset.on === '1' } }).catch(e => toast(e.message, 'error'))
		load()
	} else if (t.dataset.hideComment) {
		await api(`/api/comments/${t.dataset.hideComment}`, { method: 'PATCH', body: { hidden: t.dataset.on === '1' } }).catch(e => toast(e.message, 'error'))
		load()
	} else if (t.dataset.deleteComment) {
		if (!confirm('Delete this comment? This cannot be undone.')) return
		await api(`/api/comments/${t.dataset.deleteComment}`, { method: 'DELETE' }).catch(e => toast(e.message, 'error'))
		load()
	} else if (t.matches('[data-delete-post]')) {
		if (!confirm('Delete this post with all its comments and votes? This cannot be undone.')) return
		try {
			await api(`/api/posts/${id}`, { method: 'DELETE' })
			location.assign('/feedback')
		} catch (error) {
			toast(error.message, 'error')
		}
	} else if (t.matches('[data-edit]')) {
		const body = document.getElementById('post-body')
		body.outerHTML = `<form class="reply" id="edit-form"><label for="e-title">Title</label><input id="e-title" maxlength="120" value="${esc(data.post.title)}"><label for="e-body">Text</label><textarea id="e-body" rows="8" maxlength="6000">${esc(data.post.body)}</textarea><div class="reply-actions"><button class="button primary" type="button" data-save-edit>Save changes</button><button class="button ghost" type="button" data-cancel-edit>Cancel</button></div></form>`
	} else if (t.matches('[data-save-edit]')) {
		await patchPost({ title: document.getElementById('e-title').value, body: document.getElementById('e-body').value }, 'Changes saved.')
	} else if (t.matches('[data-cancel-edit]')) {
		render()
	}
})

wireVotes(root)
await load()
if (location.hash) document.querySelector(location.hash)?.scrollIntoView({ block: 'center' })
if (new URLSearchParams(location.search).get('posted')) {
	toast('Posted. You follow it, so you will get a notification when someone answers.')
	history.replaceState(null, '', location.pathname)
	import('./motion.js').then(m => m.confetti(root.querySelector('.thread-head')))
}
