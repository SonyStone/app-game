import { describe, expect, it } from 'vitest';
import { accentOptions, defaultAccent, defaultLuminance, luminancePresets, luminanceRange } from './options';
import { resolveLegoTheme } from './theme';

describe('resolveLegoTheme', () => {
  it('uses true OLED #000000 plate at luminance 0 and lifts wells, modals, and edit tiles upward', () => {
    const black = resolveLegoTheme(0, defaultAccent);

    expect(black.isOled).toBe(true);
    expect(black.isLight).toBe(false);
    expect(black.plate).toBe('#000000');
    expect(black.vars['--lego-plate']).toBe('#000000');

    // OLED inversion: control pads, wells, modals, and edit tiles cannot go darker than #000000, so they lift upward.
    expect(black.controlBg).toMatch(/^#[0-9a-f]{6}$/);
    expect(black.vars['--lego-control-bg']).toBe(black.controlBg);
    expect(black.vars['--lego-dialog-ground']).toBe('rgb(0 0 0 / 0.52)');
    expect(black.vars['--lego-swatch-ring']).toBe('rgb(255 255 255 / 0.24)');

    for (const lifted of [black.controlBg, black.well, black.modal, black.editTile]) {
      const [r, g, b] = parseHex(lifted);
      expect(r).toBeGreaterThanOrEqual(0x12);
      expect(r).toBeLessThanOrEqual(0x20);
      expect(g).toBeGreaterThanOrEqual(0x12);
      expect(g).toBeLessThanOrEqual(0x20);
      expect(b).toBeGreaterThanOrEqual(0x16);
      expect(b).toBeLessThanOrEqual(0x26);
    }

    // OLED zone ends cleanly after luminance 4; normal dark uses transparent controls and steps wells darker than plate.
    expect(resolveLegoTheme(4, defaultAccent).isOled).toBe(true);
    const dark = resolveLegoTheme(defaultLuminance, defaultAccent);
    expect(dark.isOled).toBe(false);
    expect(dark.controlBg).toBe('transparent');
    expect(meanChannel(dark.well)).toBeLessThan(meanChannel(dark.plate));
    expect(meanChannel(dark.modal)).toBeGreaterThan(meanChannel(dark.plate));
    expect(meanChannel(dark.editTile)).toBeGreaterThan(meanChannel(dark.plate));
  });

  it('switches ink polarity at luminance 46 and keeps edit tiles distinctly lifted across all presets', () => {
    expect(resolveLegoTheme(45, defaultAccent).isLight).toBe(false);
    expect(resolveLegoTheme(46, defaultAccent).isLight).toBe(true);

    for (const preset of luminancePresets) {
      const theme = resolveLegoTheme(preset.value, defaultAccent);
      const liftPct = ((meanChannel(theme.editTile) - meanChannel(theme.plate)) / 255) * 100;
      expect(liftPct).toBeGreaterThanOrEqual(6);
      expect(liftPct).toBeLessThanOrEqual(11);
    }
  });

  it('keeps the color wheel mat opaque and neutral, and uses mid-gray checkerboard tiles on dark/OLED', () => {
    for (const preset of luminancePresets) {
      const theme = resolveLegoTheme(preset.value, defaultAccent);
      expect(theme.vars['--zen-surface']).toMatch(/^#[0-9a-f]{6}$/);
      expect(theme.vars['--zen-surface']).toBe(theme.well);
      expect(theme.vars['--zen-line']).toBe('transparent');
      expect(theme.vars['--zen-shadow']).toBe('none');
    }

    const black = resolveLegoTheme(0, defaultAccent);
    const dark = resolveLegoTheme(defaultLuminance, defaultAccent);
    for (const theme of [black, dark]) {
      const a = meanChannel(String(theme.vars['--lego-checker-a']));
      const b = meanChannel(String(theme.vars['--lego-checker-b']));
      expect(a).toBeGreaterThanOrEqual(110);
      expect(a).toBeLessThanOrEqual(130);
      expect(b).toBeGreaterThanOrEqual(135);
      expect(b).toBeLessThanOrEqual(155);
    }
  });

  it('maintains WCAG AA text contrast across all presets, accents, and the full continuous luminance scale', () => {
    // Every preset + accent combination passes strict WCAG AA (>= 4.5:1) on every surface tier and active accent state.
    for (const preset of luminancePresets) {
      for (const option of accentOptions) {
        const theme = resolveLegoTheme(preset.value, option.id);

        for (const bg of [theme.plate, theme.well, theme.modal, theme.editTile, theme.tile]) {
          expect(contrastRatio(theme.ink, bg)).toBeGreaterThanOrEqual(4.5);
        }

        expect(contrastRatio(theme.accentOn, theme.accent)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.accentInk, theme.presetActive)).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Across every integer luminance in the continuous 0..92 scale, primary ink over plate holds >= 4.5:1 AA contrast.
    for (let L = luminanceRange.min; L <= luminanceRange.max; L++) {
      const theme = resolveLegoTheme(L, defaultAccent);
      expect(contrastRatio(theme.ink, theme.plate)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('exposes simple brand-free preset labels', () => {
    expect(luminancePresets.map((preset) => preset.label)).toEqual(['Black', 'Dark', 'Gray', 'Light']);
    expect(accentOptions.map((option) => option.label)).toEqual(['Neutral', 'Blue', 'Teal', 'Orange', 'Violet']);
  });
});

function parseHex(hex: string): readonly [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16)
  ];
}

function meanChannel(hex: string) {
  const [r, g, b] = parseHex(hex);
  return (r + g + b) / 3;
}

function relativeLuminance(hex: string) {
  const [r, g, b] = parseHex(hex).map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(a: string, b: string) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [light, dark] = la >= lb ? [la, lb] : [lb, la];
  return (light + 0.05) / (dark + 0.05);
}
