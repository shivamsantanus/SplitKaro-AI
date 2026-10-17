// Basic light/dark palette for the Phase 1 shell. The full theme (accent themes,
// semantic money colours, tokens) arrives in Phase 5 and replaces this.
export const Colors = {
  light: {
    text: '#1f2937',
    textSecondary: '#64748b',
    background: '#F8FAFC',
    card: '#ffffff',
    border: '#e2e8f0',
    primary: '#16a34a',
    onPrimary: '#ffffff',
    danger: '#e11d48',
    dangerBackground: '#fff1f2',
    warningBackground: '#fffbeb',
    warningText: '#92400e',
  },
  dark: {
    text: '#f9fafb',
    textSecondary: '#94a3b8',
    background: '#111827',
    card: '#1e2d3d',
    border: '#243447',
    primary: '#16a34a',
    onPrimary: '#ffffff',
    danger: '#fb7185',
    dangerBackground: '#3b1220',
    warningBackground: '#3a2a10',
    warningText: '#fcd34d',
  },
} as const;

export type ThemeColors = (typeof Colors)['light'] | (typeof Colors)['dark'];

export const Spacing = {
  one: 4,
  two: 8,
  three: 16,
  four: 24,
  five: 32,
} as const;
