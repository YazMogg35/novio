import { useColorScheme } from 'react-native';

const light = {
  scheme: 'light' as const,
  background: '#ffffff',
  surface: '#f7f7f5',
  card: '#f4f4f2',
  text: '#37352f',
  muted: '#787774',
  border: '#e9e9e7',
  primary: '#2383e2',
  danger: '#e03e3e',
  warningBg: '#fbf3db',
  warningText: '#7a5b00',
};

const dark: typeof light = {
  scheme: 'dark' as unknown as 'light',
  background: '#141414',
  surface: '#1f1f1f',
  card: '#262626',
  text: '#e6e6e5',
  muted: '#9b9a97',
  border: '#2c2c2c',
  primary: '#1e96eb',
  danger: '#ff7369',
  warningBg: '#3b3016',
  warningText: '#f1d488',
};

export type Palette = typeof light;

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light;
}
