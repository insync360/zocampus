import { StyleSheet, View } from 'react-native'
import { useT } from '../../i18n'
import { pSizes, pSpace } from '../../parentTheme'
import { IconButton } from './Buttons'
import { iconFor } from './icons'
import { PText } from './PText'

export interface PBackHeaderProps {
  title: string
  onBack: () => void
  /** Spoken name of the back button; defaults to "Back". */
  backLabel?: string
}

/** A sub-screen's header (profile_settings): a round back button, the title centred (title-md), balanced on the right. */
export function PBackHeader({ title, onBack, backLabel }: PBackHeaderProps) {
  const shell = useT('shell')
  return (
    <View style={styles.row}>
      <IconButton icon={iconFor('arrow_back')} label={backLabel ?? shell('native.more.back')} onPress={onBack} />
      <PText variant="title" accessibilityRole="header" style={styles.title}>
        {title}
      </PText>
      <View style={styles.balance} />
    </View>
  )
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: pSpace.md, paddingTop: pSpace.md },
  title: { flex: 1, textAlign: 'center' },
  balance: { width: pSizes.control },
})
