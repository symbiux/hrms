// Build step: make the INSTALLED APP (phone home screen, desktop app) show the
// HRMS product's own name and logo — the ones the owner sets on the owner
// screen → Product name. Runs after `vite build` and changes files in dist/:
//
//   * dist/icons/*.png            – app icons made from the product logo
//   * dist/manifest.webmanifest   – app name, short name (the label under the
//                                   icon on Android) and icon addresses
//   * dist/index.html             – the name iPhones use when "Add to Home Screen"
//                                   is tapped, and the icon links
//   * dist/brand.json             – a fingerprint of the name and logo used, so the
//                                   15-minute check (brand-changed.mjs) can tell
//                                   when the owner changes them and rebuild.
//
// Every icon address gets "?v=<fingerprint>", so phones see a new address and
// fetch the new icon instead of keeping the old one. The manifest's own address
// stays the same on purpose: Android ties an installed app to it, and a new
// address would stop the installed app from updating. Without a product logo the
// default icons stay. Each company's own name and logo still show inside the app.
import { readFileSync, writeFileSync } from 'node:fs';
import sharp from 'sharp';
import { fetchProductBrand, brandHash } from './brand-lib.mjs';

const root = new URL('..', import.meta.url);
const dist = (f) => new URL(`dist/${f}`, root);
const icon = (f) => dist(`icons/${f}`).pathname;

let brand;
try { brand = await fetchProductBrand(); }
catch (e) { console.warn(`brand-assets: couldn't read the product name and logo (${e.message}); keeping default icons`); process.exit(0); }

const { name } = brand;
const v = brandHash(brand);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const manifest = JSON.parse(readFileSync(dist('manifest.webmanifest'), 'utf8'));
manifest.name = name;
// Android shows short_name under the icon; long names are cut, so keep it to the first 15 characters.
manifest.short_name = name.length <= 15 ? name : name.split(/\s+/)[0].slice(0, 15);
manifest.description = `${name}: attendance, leave and payslips.`;

const m = /^data:image\/[a-z+]+;base64,(.+)$/.exec(brand.logo);
if (m) {
  const logo = Buffer.from(m[1], 'base64');
  const white = { r: 255, g: 255, b: 255, alpha: 1 };
  /** Logo centred on a white square; `scale` leaves a margin (maskable icons need a wider safe zone). */
  const square = async (file, size, scale) => {
    const side = Math.round(size * scale);
    const inner = await sharp(logo).resize(side, side, { fit: 'contain', background: white }).flatten({ background: white }).png().toBuffer();
    await sharp({ create: { width: size, height: size, channels: 4, background: white } }).composite([{ input: inner, gravity: 'center' }]).png().toFile(icon(file));
  };
  await square('icon-192.png', 192, 0.9);
  await square('icon-512.png', 512, 0.9);
  await square('apple-touch-icon.png', 180, 0.86);
  await square('icon-maskable-512.png', 512, 0.66);
  await square('favicon-64.png', 64, 0.9);
  // Without the default SVG, browsers use the logo PNGs for the install dialog and home screen.
  manifest.icons = manifest.icons.filter((i) => !i.src.endsWith('.svg'));
}
manifest.icons = manifest.icons.map((i) => ({ ...i, src: `${i.src.split('?')[0]}?v=${v}` }));
writeFileSync(dist('manifest.webmanifest'), JSON.stringify(manifest, null, 2) + '\n');

// index.html: names and icon links (iPhones read these, not the manifest).
let html = readFileSync(dist('index.html'), 'utf8');
html = html
  .replace(/<title>[^<]*<\/title>/, `<title>${esc(name)}</title>`)
  .replace(/(<meta name="(?:application-name|apple-mobile-web-app-title)" content=")[^"]*(")/g, `$1${esc(name)}$2`)
  .replace(/(<meta name="description" content=")[^"]*(")/, `$1${esc(manifest.description)}$2`)
  .replace(/href="\.\/icons\/(icon-192\.png|apple-touch-icon\.png)[^"]*"/g, `href="./icons/$1?v=${v}"`);
if (m) html = html.replace(/<link rel="icon" type="image\/svg\+xml" href="[^"]*" \/>/, `<link rel="icon" type="image/png" sizes="64x64" href="./icons/favicon-64.png?v=${v}" />`);
writeFileSync(dist('index.html'), html);

writeFileSync(dist('brand.json'), JSON.stringify({ name, v }) + '\n');
console.log(`brand-assets: "${name}" ${m ? 'with the product logo' : 'with the default icons'} (fingerprint ${v})`);
