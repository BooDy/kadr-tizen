import { describe, it, expect } from 'vitest';
import { downlevelOkColors } from '../../src/utils/cssColorDownlevel';

/** Parses `rgb(r, g, b)` / `rgba(r, g, b, a)` into numbers. */
function parse(css: string): number[] {
  const m = css.match(/rgba?\(([^)]+)\)/);
  if (!m) throw new Error(`not an rgb() colour: ${css}`);
  return m[1].split(',').map((p) => parseFloat(p));
}

function expectClose(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((v, i) => expect(Math.abs(v - expected[i])).toBeLessThanOrEqual(1));
}

describe('downlevelOkColors (Chromium 69 build step)', () => {
  it('converts translucent dark oklab overlays to the same dark colour, not brand yellow', () => {
    // #0e0f14 at 90% as emitted by Tailwind v4 / Lightning CSS for `via-[#0e0f14]/90`
    const out = downlevelOkColors('--tw-gradient-via:oklab(16.97% .0012 -.0105/.9)');
    expect(out).not.toContain('255, 184, 0');
    expectClose(parse(out), [14, 15, 20, 0.9]);
  });

  it('handles opaque oklab, fractional lightness and percentage alpha', () => {
    expectClose(parse(downlevelOkColors('oklab(1 0 0)')), [255, 255, 255]);
    expectClose(parse(downlevelOkColors('oklab(0 0 0 / 50%)')), [0, 0, 0, 0.5]);
  });

  it('converts oklch with hue to the right sRGB colour', () => {
    // The brand accent #FF6B00 expressed in OKLCH
    expectClose(parse(downlevelOkColors('color:oklch(70.22% .2004 45.096)')), [255, 107, 0]);
  });

  it('leaves non-oklab colours untouched', () => {
    const css = '.a{color:#ffb800;background:rgba(0,0,0,.5)}';
    expect(downlevelOkColors(css)).toBe(css);
  });
});
