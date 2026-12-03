import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { ToastActionCreators } from '@valenced/discord/actions'
import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { useState } from 'react'
import { Image as NativeImage, Pressable, View } from 'react-native'
import { openGifPicker } from './gif-picker'
import {
	favoriteGifs,
	forgetPhoto,
	photoUri,
	pickPhotos,
	searchGifs,
	stillOf,
} from './media'
import type { ReactNode } from 'react'
import type { GifMedia, Media, Mode, Preset } from './shared'

const icon = (name: string) => <TableRowAssetIcon name={name} />

const toast = (text: string) => {
	try {
		ToastActionCreators.open('message-presets', { text })
	} catch {
		// The list still shows the change.
	}
}

const surface = () =>
	(Tokens.default.colors as unknown as Record<string, string>)
		.BACKGROUND_MOD_NORMAL

/** Most GIFs and photos a command keeps; Discord sends at most 10 files at once. */
const MAX_MEDIA = 10
const TILE = 96

const sourceOf = (item: Media) =>
	item.kind === 'image' ? photoUri(item) : stillOf(item.preview)

// custom: Discord has no public grid of pictures, so GIFs and photos are drawn as tappable tiles.
function Tile({
	item,
	label,
	onPress,
}: {
	item: Media
	label: string
	onPress: () => void
}) {
	const source = sourceOf(item)
	return (
		<Pressable
			accessibilityRole="button"
			accessibilityLabel={label}
			onPress={onPress}
			style={{
				width: TILE,
				height: TILE,
				borderRadius: 8,
				overflow: 'hidden',
				backgroundColor: surface(),
				alignItems: 'center',
				justifyContent: 'center',
			}}
		>
			{source ? (
				<NativeImage
					source={{ uri: source }}
					style={{ width: TILE, height: TILE }}
					resizeMode="cover"
				/>
			) : (
				<Design.Text variant="text-sm/semibold" color="text-muted">
					GIF
				</Design.Text>
			)}
		</Pressable>
	)
}

function Grid({ children }: { children: ReactNode }) {
	return (
		<View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
			{children}
		</View>
	)
}

function GifFinder({ onPick }: { onPick: (gif: GifMedia) => void }) {
	const [query, setQuery] = useState('')
	const [results, setResults] = useState<GifMedia[] | null>(null)
	const [busy, setBusy] = useState(false)
	const favorites = favoriteGifs()
	const run = async () => {
		const text = query.trim()
		if (!text) return
		setBusy(true)
		try {
			setResults(await searchGifs(text))
		} catch (error) {
			toast(error instanceof Error ? error.message : String(error))
		}
		setBusy(false)
	}
	const shown = results ?? favorites
	return (
		<Design.Stack spacing={10}>
			<Design.TextInput
				label="Search GIFs"
				placeholder="Search like in Discord's GIF menu"
				value={query}
				returnKeyType="search"
				onChange={setQuery}
				onBlur={() => void run()}
			/>
			<Design.Button
				text={busy ? 'Searching…' : 'Search'}
				variant="secondary"
				disabled={busy || !query.trim()}
				onPress={() => void run()}
			/>
			<Design.Text variant="text-sm/semibold" color="text-muted">
				{results
					? results.length
						? 'Tap a GIF to add it'
						: 'No GIFs found'
					: favorites.length
						? 'Your favorite GIFs: tap one to add it'
						: 'Star GIFs in Discord to see them here, or search above'}
			</Design.Text>
			<Grid>
				{shown.slice(0, 30).map(gif => (
					<Tile
						key={gif.url}
						item={gif}
						label="Add this GIF"
						onPress={() => onPick(gif)}
					/>
				))}
			</Grid>
		</Design.Stack>
	)
}

/** The GIFs and photos a command sends with its text. */
export function MediaEditor({
	preset,
	onSave,
}: {
	preset: Preset
	onSave: (next: Partial<Preset>) => void
}) {
	const [finding, setFinding] = useState(false)
	const [busy, setBusy] = useState(false)
	const media = preset.media
	const full = media.length >= MAX_MEDIA

	const add = (items: Media[]) => {
		const room = MAX_MEDIA - media.length
		if (items.length > room)
			toast(`A command keeps up to ${MAX_MEDIA} GIFs and photos.`)
		onSave({ media: [...media, ...items.slice(0, Math.max(0, room))] })
	}
	const pick = (gif: GifMedia) => {
		if (media.some(item => item.kind === 'gif' && item.url === gif.url)) {
			toast('This GIF is already added.')
			return
		}
		add([gif])
		toast('GIF added.')
	}
	const remove = (index: number) => {
		const item = media[index]
		if (item?.kind === 'image') void forgetPhoto(item)
		onSave({ media: media.filter((_, i) => i !== index) })
	}
	const fromGallery = async () => {
		setBusy(true)
		try {
			add(await pickPhotos(preset.key))
		} catch (error) {
			toast(
				`Could not add the photos: ${error instanceof Error ? error.message : String(error)}`,
			)
		}
		setBusy(false)
	}

	return (
		<Design.Stack spacing={12}>
			<Design.TableRowGroup title="GIFs and photos">
				<Design.TableRow
					icon={icon('GifIcon')}
					label={finding ? 'Close the GIF search' : 'Add a GIF'}
					subLabel="From your favorites in Discord's GIF menu, or a search."
					arrow={!finding}
					disabled={full && !finding}
					onPress={() => {
						if (finding) return setFinding(false)
						// Discord's own GIF menu when it is loaded, the list below otherwise.
						if (!openGifPicker(pick)) setFinding(true)
					}}
				/>
				<Design.TableRow
					icon={icon('ImageIcon')}
					label={busy ? 'Adding the photos…' : 'Add photos from the gallery'}
					subLabel="Sent as attachments. A copy stays in the plugin, so deleting them from the gallery is fine."
					subLabelLineClamp={3}
					arrow
					disabled={busy || full}
					onPress={() => void fromGallery()}
				/>
			</Design.TableRowGroup>

			{finding && <GifFinder onPick={pick} />}

			{media.length > 0 && (
				<Design.Stack spacing={8}>
					<Design.Text variant="text-sm/semibold" color="text-muted">
						{`Added (${media.length}): tap one to remove it`}
					</Design.Text>
					<Grid>
						{media.map((item, index) => (
							<Tile
								key={item.kind === 'gif' ? item.url : item.path}
								item={item}
								label="Remove"
								onPress={() => remove(index)}
							/>
						))}
					</Grid>
				</Design.Stack>
			)}

			{media.length > 1 && (
				<Design.TableRadioGroup<Mode>
					title="With several GIFs and photos"
					value={preset.mediaMode}
					onChange={mediaMode => onSave({ mediaMode })}
				>
					<Design.TableRadioRow
						icon={icon('DiceIcon')}
						label="Send one at random"
						subLabel="Good for reactions like /hug."
						value="random"
					/>
					<Design.TableRadioRow
						icon={icon('ImagesIcon')}
						label="Send all of them"
						value="all"
					/>
				</Design.TableRadioGroup>
			)}
		</Design.Stack>
	)
}
