// Testers: apply, see the answer, and get the testing repository link once approved.
import { ago, api, esc, fullDate, icon, loginUrl, ready, toast, user } from './app.js'

const box = document.getElementById('tester-box')
const PLATFORMS = { android: 'Android', ios: 'iPhone or iPad', both: 'Android and iPhone' }

await ready

function form(before) {
	return `<h2>${before ? 'Apply again' : 'Apply'}</h2>
	<form class="tester-form" id="tester-form">
		<div class="field"><label for="t-platform">Your phone</label>
			<select id="t-platform" name="platform" required>
				<option value="">Choose</option>
				${Object.entries(PLATFORMS)
					.map(([value, name]) => `<option value="${value}"${before?.platform === value ? ' selected' : ''}>${name}</option>`)
					.join('')}
			</select>
		</div>
		<div class="field"><label for="t-device">Device (optional)</label>
			<input id="t-device" name="device" maxlength="60" placeholder="For example Pixel 8 or iPhone 15" value="${esc(before?.device ?? '')}">
		</div>
		<div class="field"><label for="t-uses">Plugins you use (optional)</label>
			<input id="t-uses" name="uses" maxlength="300" placeholder="For example Music Controls, Quick Translate" value="${esc(before?.uses ?? '')}">
		</div>
		<div class="field"><label for="t-why">Why do you want to test?</label>
			<textarea id="t-why" name="why" rows="4" maxlength="1000" required minlength="20" placeholder="A few words about you and how you use Discord">${esc(before?.why ?? '')}</textarea>
			<small class="hint">At least 20 characters.</small>
		</div>
		<p class="form-error" id="t-error" role="alert" hidden></p>
		<div class="form-actions"><button class="button primary" type="submit">${icon('check')}Send the application</button></div>
	</form>`
}

function repoBlock(repo) {
	return `<div class="copy-box">
		<span class="copy-label">Testing repository</span>
		<code class="copy-url">${esc(repo.replace('https://', ''))}</code>
		<button class="button primary" type="button" data-copy="${esc(repo)}" data-copied="Link copied. Paste it in Valenced.">${icon('copy')}<span>Copy</span></button>
	</div>
	<ol class="tester-steps">
		<li>In Discord open <b>Settings → Valenced → Plugins</b> and tap the gear icon.</li>
		<li>Add the link above as a new repository. Keep the normal one too.</li>
		<li>Testing versions show with a higher version number. Install or update the plugin you want to test.</li>
		<li>Found something? <a href="/feedback/new?type=bug">Report a bug</a> and say it is a testing version.</li>
	</ol>`
}

function draw(application) {
	if (!user) {
		box.innerHTML = `<h2>Apply</h2><p class="muted">Sign in with Discord to apply. Your Discord name is shown to me with the application.</p>
			<a class="button discord" href="${loginUrl()}">${icon('discord')}Sign in with Discord</a>`
		return
	}
	const a = application
	if (!a) {
		box.innerHTML = form(null)
		return
	}
	if (a.status === 'approved') {
		box.innerHTML = `<div class="tester-state ok">${icon('check')}<div><h2>You are a tester</h2><p class="muted">${
			a.owner ? 'You own the site, so the link is always here.' : `Approved ${ago(a.decided_at)}.`
		}</p></div></div>
		${a.note ? `<p class="tester-note">${esc(a.note)}</p>` : ''}
		${repoBlock(a.repo)}
		${a.owner ? '' : '<button class="text-button danger-text" type="button" data-leave>Leave the tester program</button>'}`
		return
	}
	if (a.status === 'pending') {
		box.innerHTML = `<div class="tester-state wait">${icon('timer')}<div><h2>Application sent</h2><p class="muted">Sent ${ago(a.created_at)}. You get a notification here when I answer.</p></div></div>
		<dl class="tester-summary"><dt>Phone</dt><dd>${esc(PLATFORMS[a.platform] ?? a.platform)}${a.device ? `, ${esc(a.device)}` : ''}</dd>${
			a.uses ? `<dt>Uses</dt><dd>${esc(a.uses)}</dd>` : ''
		}<dt>Why</dt><dd>${esc(a.why)}</dd></dl>
		<div class="form-actions"><button class="button ghost" type="button" data-edit>Change it</button><button class="text-button danger-text" type="button" data-leave>Withdraw</button></div>`
		box.querySelector('[data-edit]').addEventListener('click', () => {
			box.innerHTML = form(a)
		})
		return
	}
	// Declined or removed.
	const canApply = !a.applyAgainAt || a.applyAgainAt <= Date.now()
	box.innerHTML = `<div class="tester-state bad">${icon('info')}<div><h2>${a.status === 'removed' ? 'You are no longer a tester' : 'Not this time'}</h2><p class="muted">${
		canApply ? 'You can apply again.' : `You can apply again on ${esc(fullDate(a.applyAgainAt))}.`
	}</p></div></div>
	${a.note ? `<p class="tester-note">${esc(a.note)}</p>` : ''}
	${canApply ? form(a) : ''}`
}

async function load() {
	if (!user) return draw(null)
	try {
		const { application } = await api('/api/testers/me')
		draw(application)
	} catch (error) {
		box.innerHTML = `<p class="empty">${esc(error.message)}</p>`
	}
}

box.addEventListener('submit', async event => {
	if (event.target.id !== 'tester-form') return
	event.preventDefault()
	const data = Object.fromEntries(new FormData(event.target))
	const error = document.getElementById('t-error')
	const button = event.target.querySelector('[type="submit"]')
	button.disabled = true
	error.hidden = true
	try {
		const { application } = await api('/api/testers/me', { method: 'POST', body: data })
		toast('Application sent.')
		draw(application)
	} catch (err) {
		error.textContent = err.message
		error.hidden = false
		button.disabled = false
	}
})

box.addEventListener('click', async event => {
	if (!event.target.closest('[data-leave]')) return
	if (!confirm('Leave the tester program? You can apply again later.')) return
	try {
		await api('/api/testers/me', { method: 'DELETE' })
		toast('Done. Remove the testing repository from Valenced too.')
		draw(null)
	} catch (error) {
		toast(error.message, 'error')
	}
})

load()
