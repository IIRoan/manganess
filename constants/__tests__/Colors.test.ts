import { Colors, updateAccentColor } from '../Colors';

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
};

describe('Colors', () => {
  beforeEach(() => {
    // Reset colors to defaults before each test
    updateAccentColor(undefined);
  });

  describe('Colors constants', () => {
    it('exports light and dark theme colors', () => {
      expect(Colors.light).toBeDefined();
      expect(Colors.dark).toBeDefined();
    });

    it('has required color properties in light theme', () => {
      expect(Colors.light.primary).toBeDefined();
      expect(Colors.light.background).toBeDefined();
      expect(Colors.light.card).toBeDefined();
      expect(Colors.light.text).toBeDefined();
      expect(Colors.light.border).toBeDefined();
      expect(Colors.light.tint).toBeDefined();
      expect(Colors.light.tabIconDefault).toBeDefined();
      expect(Colors.light.tabIconSelected).toBeDefined();
      expect(Colors.light.secondaryText).toBeDefined();
      expect(Colors.light.error).toBeDefined();
    });

    it('has required color properties in dark theme', () => {
      expect(Colors.dark.primary).toBeDefined();
      expect(Colors.dark.background).toBeDefined();
      expect(Colors.dark.card).toBeDefined();
      expect(Colors.dark.text).toBeDefined();
      expect(Colors.dark.border).toBeDefined();
      expect(Colors.dark.tint).toBeDefined();
      expect(Colors.dark.tabIconDefault).toBeDefined();
      expect(Colors.dark.tabIconSelected).toBeDefined();
      expect(Colors.dark.secondaryText).toBeDefined();
      expect(Colors.dark.error).toBeDefined();
    });

    it('has correct default colors for light theme', () => {
      expect(Colors.light.primary).toBe('#27794B');
      expect(Colors.light.background).toBe('#F5F5F5');
      expect(Colors.light.tint).toBe('#27794B');
      expect(Colors.light.tabIconSelected).toBe('#27794B');
    });

    it('has correct default colors for dark theme', () => {
      expect(Colors.dark.primary).toBe('#8FBC8F');
      expect(Colors.dark.background).toBe('#121212');
      expect(Colors.dark.tint).toBe('#3d4a3d');
      expect(Colors.dark.tabIconSelected).toBe('#3d4a3d');
    });
  });

  describe.each(['light', 'dark'] as const)('%s theme contrast', (scheme) => {
    it.each([
      'text',
      'secondaryText',
      'tabIconDefault',
      'primary',
      'error',
    ] as const)('%s is readable on pages and cards', (token) => {
      const colors = Colors[scheme];
      expect(contrast(colors[token], colors.background)).toBeGreaterThanOrEqual(
        4.5
      );
      expect(contrast(colors[token], colors.card)).toBeGreaterThanOrEqual(4.5);
    });
  });

  describe('updateAccentColor', () => {
    it.each([
      ['#000080', '#ffffff'],
      ['#FFFF00', '#000000'],
    ])('puts readable text on accent %s', (accent, onPrimary) => {
      updateAccentColor(accent);
      expect(Colors.light.onPrimary).toBe(onPrimary);
      expect(Colors.dark.onPrimary).toBe(onPrimary);
    });

    it('updates accent colors in light theme when color is provided', () => {
      const customColor = '#FF5733';
      updateAccentColor(customColor);

      expect(Colors.light.primary).toBe(customColor);
      expect(Colors.light.tint).toBe(customColor);
      expect(Colors.light.tabIconSelected).toBe(customColor);
    });

    it('updates accent colors in dark theme when color is provided', () => {
      const customColor = '#FF5733';
      updateAccentColor(customColor);

      expect(Colors.dark.primary).toBe(customColor);
      expect(Colors.dark.tint).toBe(customColor);
      expect(Colors.dark.tabIconSelected).toBe(customColor);
    });

    it('replaces the color objects so styles memoized on them are rebuilt', () => {
      const { light, dark } = Colors;
      updateAccentColor('#FF5733');
      expect(Colors.light).not.toBe(light);
      expect(Colors.dark).not.toBe(dark);
    });

    it('resets light theme to default colors when undefined is provided', () => {
      // First set a custom color
      updateAccentColor('#FF5733');
      expect(Colors.light.primary).toBe('#FF5733');

      // Then reset
      updateAccentColor(undefined);

      expect(Colors.light.primary).toBe('#27794B');
      expect(Colors.light.tint).toBe('#27794B');
      expect(Colors.light.tabIconSelected).toBe('#27794B');
    });

    it('resets dark theme to default colors when undefined is provided', () => {
      // First set a custom color
      updateAccentColor('#FF5733');
      expect(Colors.dark.primary).toBe('#FF5733');

      // Then reset
      updateAccentColor(undefined);

      expect(Colors.dark.primary).toBe('#8FBC8F');
      expect(Colors.dark.tint).toBe('#3d4a3d');
      expect(Colors.dark.tabIconSelected).toBe('#3d4a3d');
    });

    it('accepts color scheme parameter', () => {
      const customColor = '#123456';
      updateAccentColor(customColor, 'dark');

      // Should still update both themes
      expect(Colors.light.primary).toBe(customColor);
      expect(Colors.dark.primary).toBe(customColor);
    });

    it('handles empty string as no color', () => {
      updateAccentColor('#FF5733');
      updateAccentColor('');

      // Empty string is falsy, should reset to defaults
      expect(Colors.light.primary).toBe('#27794B');
      expect(Colors.dark.primary).toBe('#8FBC8F');
    });
  });
});
