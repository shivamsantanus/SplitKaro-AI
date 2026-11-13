// Generates the app icon, Android adaptive icon layers, splash image, notification icon and the
// Google "G" mark under assets/images, from the web's brand logo (expense-ai/assets/icons/logo.svg).
// Run from mobile/: node scripts/generate-app-assets.mjs   (needs `npm install` in expense-ai/ first)
// The outputs are committed: EAS uploads only mobile/, so a cloud build can't run this.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MOBILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.resolve(MOBILE, '..', 'expense-ai');
const OUT = path.join(MOBILE, 'assets', 'images');

// The web app already depends on sharp (through Next.js), so the app gets no new dependency for this.
let sharp;
try {
  sharp = createRequire(path.join(WEB, 'package.json'))('sharp');
} catch {
  console.error('sharp not found in expense-ai/node_modules. Run `npm install` in expense-ai/ first.');
  process.exit(1);
}

const logo = readFileSync(path.join(WEB, 'assets', 'icons', 'logo.svg'), 'utf8');
const BRAND = /<rect[^>]*fill="(#[0-9a-fA-F]{6})"/.exec(logo)?.[1];
const glyphGroup = /<g\b[^>]*>([\s\S]*?)<\/g>/.exec(logo);
const strokeWidth = Number(/stroke-width="([\d.]+)"/.exec(glyphGroup?.[0] ?? '')?.[1]);
const paths = [...(glyphGroup?.[1] ?? '').matchAll(/<path\b[^>]*\/>/g)].map((m) => m[0]).join('');
// Fail loudly if the web logo changes shape, rather than write blank or wrong icons.
if (!BRAND || !paths || !Number.isFinite(strokeWidth)) {
  console.error('logo.svg no longer has the expected <rect fill> + <g stroke-width><path/></g> layout; update this script.');
  process.exit(1);
}

// The glyph is Lucide's 24-unit "sparkles". `scale` is pixels per unit; it's centred on the canvas.
function glyphSvg(size, { scale, color = '#ffffff', background = null, stroke = strokeWidth }) {
  const offset = (size - 24 * scale) / 2;
  const bg = background ? `<rect width="${size}" height="${size}" fill="${background}"/>` : '';
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${bg}` +
      `<g transform="translate(${offset},${offset}) scale(${scale})" stroke="${color}" stroke-width="${stroke}" ` +
      `stroke-linecap="round" stroke-linejoin="round" fill="none">${paths}</g></svg>`,
  );
}

async function write(name, svg, { opaque = false } = {}) {
  let image = sharp(svg, { density: 72 });
  if (opaque) image = image.flatten({ background: BRAND }).removeAlpha();
  const info = await image.png({ compressionLevel: 9 }).toFile(path.join(OUT, name));
  console.log(`assets/images/${name}  ${info.width}x${info.height}  ${info.channels === 4 ? 'RGBA' : 'RGB'}`);
}

// The web icon's glyph spans 56.25% of the icon (288 of 512 px).
const WEB_GLYPH_SHARE = 288 / 512;

// iOS rejects icons with transparency, and masks the corners itself: a full-bleed opaque square.
await write('icon.png', glyphSvg(1024, { scale: (1024 * WEB_GLYPH_SHARE) / 24, background: BRAND }), { opaque: true });

// Adaptive icon: a 108 dp canvas of which launchers show about 72 dp, and only the centre 66 dp circle is
// guaranteed. The glyph takes the same share of the visible 72 dp as on the web icon, which keeps its
// farthest point (a small cross, about 12.3 units from the centre with the stroke) well inside that circle.
const ADAPTIVE = 1024;
const adaptiveScale = (ADAPTIVE * (72 / 108) * WEB_GLYPH_SHARE) / 24;
await write('android-icon-foreground.png', glyphSvg(ADAPTIVE, { scale: adaptiveScale }));
await write(
  'android-icon-background.png',
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${ADAPTIVE}" height="${ADAPTIVE}"><rect width="100%" height="100%" fill="${BRAND}"/></svg>`),
  { opaque: true },
);
// Android 13+ themed icons use only the alpha channel of this layer.
await write('android-icon-monochrome.png', glyphSvg(ADAPTIVE, { scale: adaptiveScale }));

// Splash: white glyph on transparent, over the brand-green background set in app.json. Android 12+ draws
// this as the splash-screen icon and clips it to a circle of 2/3 of its width, so the glyph (about
// 12.3 units from its centre to the farthest cross) stays inside 90% of that circle.
await write('splash-icon.png', glyphSvg(1024, { scale: (0.9 * 1024) / 3 / 12.3 }));

// Status-bar icon: Android draws it from alpha only (white silhouette), 24 dp, so 96 px for xxxhdpi.
// A slightly heavier stroke keeps the small crosses visible at 24 dp.
await write('notification-icon.png', glyphSvg(96, { scale: 4, stroke: 2 }));

// Google's standard "G" for the sign-in button (branding guidelines: unmodified colours, 20 dp).
const GOOGLE_G =
  '<path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>' +
  '<path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>' +
  '<path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>' +
  '<path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>';
for (const [suffix, px] of [['', 20], ['@2x', 40], ['@3x', 60]]) {
  await write(
    `google-g${suffix}.png`,
    Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 48 48">${GOOGLE_G}</svg>`),
  );
}
