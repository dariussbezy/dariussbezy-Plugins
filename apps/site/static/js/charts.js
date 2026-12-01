// Small SVG charts: an area chart with a hover readout, and sparklines.

const fmt = n => n.toLocaleString('en')

/** Smooth path through points (x, y). */
function smooth(points) {
	if (points.length < 2) return ''
	let d = `M${points[0][0]},${points[0][1]}`
	for (let i = 1; i < points.length; i++) {
		const [x0, y0] = points[i - 1]
		const [x1, y1] = points[i]
		const mx = (x0 + x1) / 2
		d += ` C${mx},${y0} ${mx},${y1} ${x1},${y1}`
	}
	return d
}

export function sparkline(svg, values) {
	const max = Math.max(1, ...values)
	const points = values.map((v, i) => [(i / Math.max(1, values.length - 1)) * 100, 26 - (v / max) * 22])
	const line = smooth(points)
	svg.innerHTML = `<path class="spark-fill" d="${line} L100,28 L0,28 Z"/><path class="spark-line" d="${line}"/>`
}

/** An area chart of `values` over `days`, drawn into `box`, with a readout under the pointer. */
export function areaChart(box, days, values) {
	const W = 640
	const H = 200
	const pad = { l: 36, r: 10, t: 14, b: 26 }
	const max = Math.max(4, ...values)
	const step = Math.ceil(max / 4)
	const top = step * 4
	const x = i => pad.l + (i / Math.max(1, values.length - 1)) * (W - pad.l - pad.r)
	const y = v => pad.t + (1 - v / top) * (H - pad.t - pad.b)
	const points = values.map((v, i) => [x(i), y(v)])
	const line = smooth(points)
	const grid = [0, 1, 2, 3, 4]
		.map(k => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(k * step)}" y2="${y(k * step)}"/><text x="${pad.l - 8}" y="${y(k * step) + 4}" text-anchor="end">${fmt(k * step)}</text>`)
		.join('')
	const label = d => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
	const ticks = [0, Math.floor(days.length / 2), days.length - 1]
		.map(i => `<text x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle'}">${label(days[i])}</text>`)
		.join('')
	box.innerHTML = `<svg class="area" viewBox="0 0 ${W} ${H}" role="img" aria-label="Active installs per day, last 90 days, highest ${fmt(Math.max(...values))}">
		<defs><linearGradient id="area-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".35"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
		<g class="grid">${grid}</g><g class="ticks">${ticks}</g>
		<path class="area-fill" d="${line} L${x(values.length - 1)},${y(0)} L${x(0)},${y(0)} Z"/>
		<path class="area-line" d="${line}"/>
		<line class="cursor" y1="${pad.t}" y2="${H - pad.b}" visibility="hidden"/><circle class="cursor-dot" r="4.5" visibility="hidden"/>
	</svg><div class="readout" hidden></div>`
	const svg = box.querySelector('svg')
	const cursor = svg.querySelector('.cursor')
	const dot = svg.querySelector('.cursor-dot')
	const readout = box.querySelector('.readout')
	const show = event => {
		const rect = svg.getBoundingClientRect()
		const px = ((event.clientX - rect.left) / rect.width) * W
		const i = Math.max(0, Math.min(values.length - 1, Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (values.length - 1))))
		cursor.setAttribute('x1', x(i))
		cursor.setAttribute('x2', x(i))
		dot.setAttribute('cx', x(i))
		dot.setAttribute('cy', y(values[i]))
		cursor.setAttribute('visibility', 'visible')
		dot.setAttribute('visibility', 'visible')
		readout.hidden = false
		readout.innerHTML = `<b>${fmt(values[i])}</b> on ${label(days[i])}`
		readout.style.left = `${(x(i) / W) * 100}%`
	}
	svg.addEventListener('pointermove', show)
	svg.addEventListener('pointerdown', show)
	svg.addEventListener('pointerleave', () => {
		cursor.setAttribute('visibility', 'hidden')
		dot.setAttribute('visibility', 'hidden')
		readout.hidden = true
	})
}
