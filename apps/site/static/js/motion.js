// Motion for every page: things rise into view while you scroll, a night sky that drifts slower
// than the page, the header firming up once you scroll, numbers that count up, a light that
// follows the pointer on cards, and the hero phone tilting toward it. All of it switches off when
// the system asks for reduced motion.

const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
const root = document.documentElement

/* ---------- header ---------- */

const header = document.querySelector('.top')
const onScroll = () => header?.classList.toggle('scrolled', scrollY > 8)
addEventListener('scroll', onScroll, { passive: true })
onScroll()

/* ---------- reveal on scroll ---------- */

const REVEAL = [
	'.page-head',
	'.section-head',
	'.feature',
	'.split > *',
	'.mini-log li',
	'.ask-card',
	'.group',
	'.prow',
	'.plugin-head',
	'.prose > *',
	'.plugin-side > .panel',
	'.timeline li',
	'.steps li',
	'.faq details',
	'.release',
	'.log li',
	'.post',
	'.column',
	'.card',
	'.bubble',
	'.ribbon',
	'.admin-grid > .panel',
].join(',')

if (!reduced && 'IntersectionObserver' in window) {
	root.classList.add('motion')
	const seen = new IntersectionObserver(
		entries => {
			// Elements that arrive together come in one after another.
			let order = 0
			for (const entry of entries) {
				if (!entry.isIntersecting) continue
				entry.target.style.setProperty('--delay', `${Math.min(order++, 8) * 60}ms`)
				entry.target.classList.add('in')
				seen.unobserve(entry.target)
			}
		},
		{ rootMargin: '0px 0px -8% 0px', threshold: 0.08 },
	)
	const watch = scope => {
		for (const el of scope.querySelectorAll?.(REVEAL) ?? []) {
			if (el.classList.contains('reveal')) continue
			el.classList.add('reveal')
			seen.observe(el)
		}
	}
	watch(document)
	// Lists filled later (feedback, roadmap, comments) reveal too.
	new MutationObserver(records => {
		for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) {
			if (node.matches?.(REVEAL) && !node.classList.contains('reveal')) {
				node.classList.add('reveal')
				seen.observe(node)
			}
			watch(node)
		}
	}).observe(document.getElementById('main') ?? document.body, { childList: true, subtree: true })
}

/* ---------- numbers count up when they appear ---------- */

export function countUp(el, to) {
	if (reduced || to < 4) {
		el.textContent = to.toLocaleString('en')
		return
	}
	const start = performance.now()
	const step = now => {
		const t = Math.min(1, (now - start) / 900)
		el.textContent = Math.round(to * (1 - (1 - t) ** 3)).toLocaleString('en')
		if (t < 1) requestAnimationFrame(step)
	}
	requestAnimationFrame(step)
}

/* ---------- a light under the pointer on cards ---------- */

if (!reduced && matchMedia('(hover: hover)').matches) {
	document.addEventListener(
		'pointermove',
		event => {
			const card = event.target.closest?.('.feature, .ask-card, .prow, .card, .release, .kind span')
			if (!card) return
			const box = card.getBoundingClientRect()
			card.style.setProperty('--mx', `${event.clientX - box.left}px`)
			card.style.setProperty('--my', `${event.clientY - box.top}px`)
		},
		{ passive: true },
	)
}

/* ---------- the hero phone leans toward the pointer and drifts with the scroll ---------- */

const phone = document.querySelector('.phone')
if (phone && !reduced) {
	let tiltX = 0
	let tiltY = 0
	const apply = () => {
		// On wide screens the phone sits beside the text and drifts up; on phones it sits below it.
		const lift = innerWidth >= 900 ? Math.min(scrollY, 600) * -0.12 : 0
		phone.style.transform = `translateY(${lift}px) perspective(900px) rotateX(${tiltY}deg) rotateY(${tiltX}deg) rotate(-4deg)`
	}
	if (matchMedia('(hover: hover)').matches)
		document.querySelector('.hero')?.addEventListener('pointermove', event => {
			const box = phone.getBoundingClientRect()
			tiltX = Math.max(-10, Math.min(10, ((event.clientX - (box.left + box.width / 2)) / box.width) * 14))
			tiltY = Math.max(-8, Math.min(8, (-(event.clientY - (box.top + box.height / 2)) / box.height) * 12))
			apply()
		})
	document.querySelector('.hero')?.addEventListener('pointerleave', () => {
		tiltX = 0
		tiltY = 0
		apply()
	})
	addEventListener('scroll', apply, { passive: true })
}

/* ---------- the night sky ---------- */

function sky() {
	const canvas = document.createElement('canvas')
	canvas.className = 'sky'
	canvas.setAttribute('aria-hidden', 'true')
	document.body.prepend(canvas)
	const context = canvas.getContext('2d')
	let stars = []
	let width = 0
	let height = 0
	let shooting = null
	const ratio = Math.min(2, devicePixelRatio || 1)

	const resize = () => {
		width = innerWidth
		height = innerHeight
		canvas.width = width * ratio
		canvas.height = height * ratio
		context.setTransform(ratio, 0, 0, ratio, 0, 0)
		const count = Math.round((width * height) / 9000)
		stars = Array.from({ length: count }, () => ({
			x: Math.random() * width,
			y: Math.random() * height * 1.6,
			r: Math.random() * 1.2 + 0.25,
			depth: Math.random() * 0.5 + 0.1,
			phase: Math.random() * Math.PI * 2,
			speed: Math.random() * 0.8 + 0.3,
		}))
	}

	const draw = now => {
		const light = root.dataset.theme === 'light'
		context.clearRect(0, 0, width, height)
		if (!light) {
			const t = now / 1000
			for (const s of stars) {
				const y = (((s.y - scrollY * s.depth) % (height * 1.6)) + height * 1.6) % (height * 1.6)
				if (y > height) continue
				const twinkle = reduced ? 0.7 : 0.45 + 0.55 * Math.abs(Math.sin(t * s.speed + s.phase))
				context.globalAlpha = twinkle * (0.35 + s.depth)
				context.fillStyle = '#dfe6ff'
				context.beginPath()
				context.arc(s.x, y, s.r, 0, Math.PI * 2)
				context.fill()
			}
			if (!reduced) {
				if (!shooting && Math.random() < 0.0016)
					shooting = { x: Math.random() * width * 0.7 + width * 0.2, y: Math.random() * height * 0.35, life: 0 }
				if (shooting) {
					shooting.life += 1
					const p = shooting.life / 60
					const x = shooting.x - p * 260
					const y = shooting.y + p * 130
					const gradient = context.createLinearGradient(x, y, x + 90, y - 45)
					gradient.addColorStop(0, 'rgba(223,230,255,0.9)')
					gradient.addColorStop(1, 'rgba(223,230,255,0)')
					context.globalAlpha = 1 - p
					context.strokeStyle = gradient
					context.lineWidth = 1.4
					context.beginPath()
					context.moveTo(x, y)
					context.lineTo(x + 90, y - 45)
					context.stroke()
					if (p >= 1) shooting = null
				}
			}
			context.globalAlpha = 1
		}
		if (!reduced && !document.hidden) requestAnimationFrame(draw)
	}

	resize()
	addEventListener('resize', resize)
	if (reduced) {
		draw(0)
		addEventListener('scroll', () => draw(0), { passive: true })
		new MutationObserver(() => draw(0)).observe(root, { attributes: true, attributeFilter: ['data-theme'] })
	} else {
		requestAnimationFrame(draw)
		document.addEventListener('visibilitychange', () => {
			if (!document.hidden) requestAnimationFrame(draw)
		})
	}
}
sky()

/* ---------- reading progress and back to top ---------- */

const bar = document.querySelector('.progress i')
const toTop = document.querySelector('.to-top')
const onProgress = () => {
	const max = document.documentElement.scrollHeight - innerHeight
	if (bar) bar.style.transform = `scaleX(${max > 0 ? Math.min(1, scrollY / max) : 0})`
	if (toTop) toTop.hidden = scrollY < 900
}
addEventListener('scroll', onProgress, { passive: true })
addEventListener('resize', onProgress)
onProgress()
toTop?.addEventListener('click', () => scrollTo({ top: 0, behavior: reduced ? 'auto' : 'smooth' }))

/* ---------- a pill that slides under the chosen tab ---------- */

function slider(group, selector, selected) {
	const pill = document.createElement('span')
	pill.className = 'tab-pill'
	pill.setAttribute('aria-hidden', 'true')
	group.prepend(pill)
	group.classList.add('has-pill')
	const place = () => {
		const on = group.querySelector(selected)
		if (!on) return (pill.style.opacity = '0')
		pill.style.opacity = '1'
		pill.style.width = `${on.offsetWidth}px`
		pill.style.transform = `translateX(${on.offsetLeft}px)`
	}
	new MutationObserver(place).observe(group, { attributes: true, subtree: true, attributeFilter: ['aria-selected', 'aria-pressed'] })
	addEventListener('resize', place)
	document.fonts?.ready.then(place)
	place()
}
for (const group of document.querySelectorAll('.tabs')) slider(group, 'button', '[aria-selected="true"]')
for (const group of document.querySelectorAll('.chips')) slider(group, 'button', '[aria-pressed="true"]')

/* ---------- confetti, for a release or a first post ---------- */

export function confetti(from) {
	if (reduced) return
	const box = from?.getBoundingClientRect?.() ?? { left: innerWidth / 2, top: innerHeight / 3, width: 0, height: 0 }
	const canvas = document.createElement('canvas')
	canvas.className = 'confetti'
	canvas.width = innerWidth
	canvas.height = innerHeight
	document.body.append(canvas)
	const context = canvas.getContext('2d')
	const colors = ['#a3bdff', '#c6a9ff', '#67d8a8', '#f3c771', '#ff8193', '#7fd0ff']
	const bits = Array.from({ length: 90 }, () => ({
		x: box.left + box.width / 2,
		y: box.top + box.height / 2,
		vx: (Math.random() - 0.5) * 12,
		vy: Math.random() * -12 - 3,
		size: Math.random() * 6 + 4,
		spin: Math.random() * Math.PI,
		color: colors[Math.floor(Math.random() * colors.length)],
	}))
	let frame = 0
	const step = () => {
		context.clearRect(0, 0, canvas.width, canvas.height)
		for (const b of bits) {
			b.vy += 0.35
			b.vx *= 0.99
			b.x += b.vx
			b.y += b.vy
			b.spin += 0.2
			context.save()
			context.translate(b.x, b.y)
			context.rotate(b.spin)
			context.globalAlpha = Math.max(0, 1 - frame / 110)
			context.fillStyle = b.color
			context.fillRect(-b.size / 2, -b.size / 4, b.size, b.size / 2)
			context.restore()
		}
		if (++frame < 110) requestAnimationFrame(step)
		else canvas.remove()
	}
	requestAnimationFrame(step)
}
