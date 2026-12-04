/**
 * Downlevels CSS Color 4 `oklab()` / `oklch()` functions to `rgb()` / `rgba()` so the
 * stylesheet works on Tizen's Chromium 69 (which supports neither).
 *
 * Tailwind v4 (via Lightning CSS) emits these for things like `bg-[#0e0f14]/90`, so the
 * conversion must be colour-accurate: replacing them with a fixed brand colour turned
 * every translucent dark overlay yellow.
 */

const NUM = String.raw`[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?`;
const TOKEN = String.raw`(?:none|${NUM}(?:%|deg|rad|grad|turn)?)`;
const COLOR_FN_RE = new RegExp(
  String.raw`\b(oklab|oklch)\(\s*(${TOKEN})\s+(${TOKEN})\s+(${TOKEN})\s*(?:\/\s*(${TOKEN})\s*)?\)`,
  'gi'
);

function parseNumber(token: string, percentScale: number): number {
  if (token === 'none') return 0;
  if (token.endsWith('%')) return (parseFloat(token) / 100) * percentScale;
  return parseFloat(token);
}

function parseHueDegrees(token: string): number {
  if (token === 'none') return 0;
  const value = parseFloat(token);
  if (token.endsWith('rad')) return (value * 180) / Math.PI;
  if (token.endsWith('grad')) return value * 0.9;
  if (token.endsWith('turn')) return value * 360;
  return value; // bare number or deg
}

function linearToSrgbByte(x: number): number {
  const v = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}

/** Converts OKLab (L in 0..1) to clamped 8-bit sRGB. */
export function oklabToSrgb(L: number, a: number, b: number): [number, number, number] {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    linearToSrgbByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgbByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgbByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function formatAlpha(alpha: number): string {
  return String(Math.round(Math.min(1, Math.max(0, alpha)) * 1000) / 1000);
}

export function downlevelOkColors(css: string): string {
  return css.replace(
    COLOR_FN_RE,
    (_match, fn: string, t1: string, t2: string, t3: string, tAlpha?: string) => {
      const L = parseNumber(t1, 1);
      let a: number;
      let b: number;
      if (fn.toLowerCase() === 'oklch') {
        const chroma = parseNumber(t2, 0.4);
        const hue = (parseHueDegrees(t3) * Math.PI) / 180;
        a = chroma * Math.cos(hue);
        b = chroma * Math.sin(hue);
      } else {
        a = parseNumber(t2, 0.4);
        b = parseNumber(t3, 0.4);
      }
      const [r, g, bl] = oklabToSrgb(L, a, b);
      if (tAlpha === undefined) return `rgb(${r}, ${g}, ${bl})`;
      const alpha = parseNumber(tAlpha, 1);
      return alpha >= 1 ? `rgb(${r}, ${g}, ${bl})` : `rgba(${r}, ${g}, ${bl}, ${formatAlpha(alpha)})`;
    }
  );
}
