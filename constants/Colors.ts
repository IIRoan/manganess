// Text colors reach 4.5:1 on both `background` and `card`.
const DEFAULT_COLORS = {
  light: {
    primary: '#27794B',
    onPrimary: '#ffffff',
    background: '#F5F5F5',
    card: '#FFFFFF',
    text: '#333333',
    border: '#E0E0E0',
    notification: '#C93A3A',
    tint: '#27794B',
    tabIconDefault: '#6B6B6B',
    tabIconSelected: '#27794B',
    secondaryText: '#6B6B6B',
    error: '#C93A3A',
  },
  dark: {
    primary: '#8FBC8F',
    onPrimary: '#000000',
    background: '#121212',
    card: '#121212',
    text: '#E0E0E0',
    border: '#333333',
    notification: '#FF6B6B',
    tint: '#3d4a3d',
    tabIconDefault: '#9E9E9E',
    tabIconSelected: '#3d4a3d',
    secondaryText: '#BDBDBD',
    error: '#FF6B6B',
  },
};

// Read `Colors[scheme]` during render: accent changes replace the scheme objects.
export const Colors = { ...DEFAULT_COLORS };

export type ColorScheme = keyof typeof Colors;
export type ThemeColors = typeof Colors.light & typeof Colors.dark;

/** Black or white, whichever is readable on the given hex color. */
export function getContrastText(color: string): string {
  const hex = color.replace('#', '');
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 >= 128 ? '#000000' : '#ffffff';
}

// Function to update accent color at runtime
export function updateAccentColor(
  accentColor: string | undefined,
  _colorScheme: ColorScheme = 'light'
): void {
  const accent = accentColor
    ? {
        primary: accentColor,
        onPrimary: getContrastText(accentColor),
        tint: accentColor,
        tabIconSelected: accentColor,
      }
    : {};
  // New objects, so styles memoized on a scheme's colors are rebuilt.
  Colors.light = { ...DEFAULT_COLORS.light, ...accent };
  Colors.dark = { ...DEFAULT_COLORS.dark, ...accent };
}
