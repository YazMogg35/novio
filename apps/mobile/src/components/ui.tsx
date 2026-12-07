import type { ReactNode } from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { usePalette } from '@/lib/theme';
import { t } from '@/lib/i18n';

export function Screen({ children }: { children: ReactNode }) {
  const c = usePalette();
  return <View style={[styles.screen, { backgroundColor: c.background }]}>{children}</View>;
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  const c = usePalette();
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: c.muted }]}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={c.muted}
        {...props}
        style={[
          styles.input,
          { color: c.text, borderColor: c.border, backgroundColor: c.surface },
          props.style,
        ]}
      />
    </View>
  );
}

export function Button({
  title,
  onPress,
  busy,
  disabled,
  variant = 'primary',
}: {
  title: string;
  onPress: () => void;
  busy?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
}) {
  const c = usePalette();
  const bg = variant === 'primary' ? c.primary : 'transparent';
  const fg = variant === 'primary' ? '#fff' : variant === 'danger' ? c.danger : c.text;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: bg, borderColor: variant === 'primary' ? bg : c.border },
        (pressed || disabled) && { opacity: 0.6 },
      ]}
    >
      {busy ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.buttonText, { color: fg }]}>{title}</Text>
      )}
    </Pressable>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  const c = usePalette();
  return children ? <Text style={[styles.error, { color: c.danger }]}>{children}</Text> : null;
}

export function OfflineBanner({ text = t.offline }: { text?: string }) {
  const c = usePalette();
  return (
    <View accessibilityRole="alert" style={[styles.banner, { backgroundColor: c.warningBg }]}>
      <Text style={[styles.bannerText, { color: c.warningText }]}>{text}</Text>
    </View>
  );
}

export function Centered({ children }: { children: ReactNode }) {
  return <View style={styles.centered}>{children}</View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  field: { marginBottom: 14 },
  label: { fontSize: 13, marginBottom: 6 },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 16,
  },
  button: {
    borderRadius: 8,
    borderWidth: 1,
    paddingVertical: 12,
    paddingHorizontal: 20,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
  },
  buttonText: { fontSize: 16, fontWeight: '600' },
  error: { marginTop: 8, fontSize: 14 },
  banner: { paddingHorizontal: 12, paddingVertical: 6 },
  bannerText: { fontSize: 12, textAlign: 'center' },
  centered: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
});
