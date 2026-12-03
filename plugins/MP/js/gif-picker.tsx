import { Tokens } from '@valenced/discord/common/tokens'
import { Design } from '@valenced/discord/design'
import { lookupModuleWithImportedPath } from '@valenced/discord/utils/modules/finders'
import { ReactNativeSafeAreaContext } from '@valenced/externals/react-native-safe-area-context'
import { lookupModule } from '@valenced/modules/finders'
import { withDependencies } from '@valenced/modules/finders/filters'
import { useRef } from 'react'
import { View } from 'react-native'
import { gifFrom } from './media'
import type { ComponentType, ReactNode } from 'react'
import type { GifMedia } from './shared'

/** Discord's GIF menu, the one in the chat's expression picker. */
const PICKER_PATH = 'modules/gif_picker/native/GIFPicker.tsx'
const SCREEN_KEY = 'message-presets-gifs'

type PickedGif = {
	url: string
	src?: string
	gifSrc?: string
	width?: number
	height?: number
}

type PickerProps = {
	onPressGIF: (gif: PickedGif) => void
	keyboardDismissMode?: string
	hideFavorites?: boolean
	/** False: drawn on a normal screen, as Discord does for gift GIFs, not in a bottom sheet. */
	inActionSheet?: boolean
	bottomSheetRef?: unknown
	contentHorizontalPadding?: number
}

/** Discord's modal screen stack (the one its own full screen editors open on). */
export interface Modals {
	push(
		component: (props: object) => ReactNode,
		props: object,
		key?: string,
	): string
	popWithKey(key: string): void
	pushLazy: unknown
	popAboveKey: unknown
}

const found: { modals?: Modals; picker?: ComponentType<PickerProps> } = {}

/** Set by the plugin's start once Discord's modal stack loads. */
export const setModals = (modals: Modals | undefined) => {
	found.modals = modals
}

const isComponent = (value: unknown) =>
	typeof value === 'function' ||
	(!!value && typeof value === 'object' && '$$typeof' in value)

/** Kept when Discord loads its GIF menu (the first time it opens in a chat). */
export const setGifPicker = (picker: unknown) => {
	if (isComponent(picker)) found.picker = picker as ComponentType<PickerProps>
}

function gifPicker() {
	if (found.picker) return found.picker
	try {
		const [module] = lookupModuleWithImportedPath<{ default?: unknown }>(
			PICKER_PATH,
		)
		setGifPicker(module?.default)
	} catch {
		// Not loaded yet.
	}
	if (found.picker) return found.picker
	try {
		// Not loaded until the GIF menu opens in a chat: matched by the GIF menu modules right
		// after it (its store, header, results list...), then loaded here.
		const { relative } = withDependencies
		const [module] = lookupModule(
			withDependencies([
				null,
				null,
				null,
				relative(1),
				null,
				null,
				null,
				null,
				null,
				relative(2),
				null,
				null,
				relative(5),
				null,
				relative(8),
				null,
				relative(9),
				relative(10),
				relative(11),
				relative(14),
				relative(15),
				relative(19),
				null,
			]),
			{ cached: false, initialize: true },
		)
		const exports = module as { default?: unknown } | undefined
		setGifPicker(exports?.default ?? exports)
	} catch {
		// Discord changed its GIF menu: the search list is shown instead.
	}
	return found.picker
}

/** True when Discord's own GIF menu can be shown here. */
export const canOpenGifPicker = () => !!gifPicker() && !!found.modals

function GifScreen({
	onPick,
	Picker,
}: {
	onPick: (gif: GifMedia) => void
	Picker: ComponentType<PickerProps>
}) {
	const insets = ReactNativeSafeAreaContext.useSafeAreaInsets()
	const sheet = useRef(null)
	const close = () => found.modals?.popWithKey(SCREEN_KEY)
	return (
		// custom: a plain full-screen frame around Discord's own GIF menu.
		<View
			style={{
				flex: 1,
				paddingTop: insets.top,
				paddingBottom: insets.bottom,
				backgroundColor: Tokens.default.colors.BACKGROUND_BASE_LOWER,
			}}
		>
			<View
				style={{
					flexDirection: 'row',
					alignItems: 'center',
					justifyContent: 'space-between',
					paddingHorizontal: 16,
					paddingVertical: 10,
				}}
			>
				<Design.Text variant="heading-lg/bold">Pick a GIF</Design.Text>
				<Design.Button
					text="Close"
					variant="secondary"
					size="sm"
					onPress={close}
				/>
			</View>
			<View style={{ flex: 1 }}>
				<Picker
					inActionSheet={false}
					bottomSheetRef={sheet}
					contentHorizontalPadding={12}
					keyboardDismissMode="on-drag"
					onPressGIF={gif => {
						if (!gif?.url) return
						onPick(gifFrom(gif))
						close()
					}}
				/>
			</View>
		</View>
	)
}

/** Opens Discord's GIF menu full screen; false when it is not loaded yet. */
export function openGifPicker(onPick: (gif: GifMedia) => void) {
	const Picker = gifPicker()
	const modals = found.modals
	if (!Picker || !modals) return false
	modals.push(
		GifScreen as (props: object) => ReactNode,
		{ onPick, Picker },
		SCREEN_KEY,
	)
	return true
}
