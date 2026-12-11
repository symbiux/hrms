// The 15-minute check (GitHub Actions → "Update app icon"): has the owner changed
// the product name or logo since the app was last published?
// Compares the fingerprint in the live site's brand.json with the current name and
// logo in Supabase. Prints changed=true or changed=false for the workflow.
// Usage: node scripts/brand-changed.mjs https://symbiux.github.io/hrms/
import { appendFileSync } from 'node:fs';
import { fetchProductBrand, brandHash } from './brand-lib.mjs';

const site = (process.argv[2] || '').replace(/\/?$/, '/');
const out = (changed, why) => {
  console.log(`changed=${changed} (${why})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
};

let now;
try { now = brandHash(await fetchProductBrand()); }
catch (e) { out(false, `couldn't read Supabase: ${e.message}`); process.exit(0); }   // try again next time

let live = '';
try {
  const r = await fetch(`${site}brand.json?t=${Date.now()}`, { cache: 'no-store' });
  if (r.ok) live = (await r.json()).v || '';
} catch { /* site not reachable: treat as changed so it gets rebuilt */ }

out(now !== live, `live ${live || 'none'}, now ${now}`);
