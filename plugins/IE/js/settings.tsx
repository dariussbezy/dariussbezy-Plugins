import Page from '@valenced/components/Page'
import TableRowAssetIcon from '@valenced/components/TableRowAssetIcon'
import { Design } from '@valenced/discord/design'
import { ScrollView } from 'react-native'
import manifest from '../manifest.json'
import { DefaultSettings } from './shared'
import type { PluginSettingsComponent } from '@valenced/plugins/types'
import type { ComponentProps } from 'react'
import type { Settings } from './shared'

export default function SettingsComponent({
	api: { jsonStorage: storage },
}: ComponentProps<PluginSettingsComponent<{ jsonStorage: Settings }>>) {
	const { openOnTap } = { ...DefaultSettings, ...storage.use() }
	return (
		<ScrollView keyboardShouldPersistTaps="handled">
			<Page>
				<Design.Stack spacing={24}>
					<Design.TableRowGroup title="Opening the editor">
						<Design.TableSwitchRow
							icon={<TableRowAssetIcon name="PencilIcon" />}
							label="Open the editor with a tap"
							subLabel="Tapping a picked image in the chat bar opens the editor right away. Hold the image to get Discord's menu (description, spoiler, remove)."
							value={openOnTap}
							onValueChange={openOnTap => storage.set({ openOnTap })}
						/>
					</Design.TableRowGroup>
					<Design.Text
						variant="text-xs/normal"
						color="text-muted"
						style={{ textAlign: 'center' }}
					>
						{`Image Editor ${manifest.version}`}
					</Design.Text>
				</Design.Stack>
			</Page>
		</ScrollView>
	)
}
