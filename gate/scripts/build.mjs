// Builds dist/: the existing app from the repo root, plus the sign-in,
// paywall and account pages, with a service worker that can't keep a lapsed
// member in the app. The root app and its GitHub Pages copy stay unchanged.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const gate = join(here, '..');
const root = join(gate, '..');
const dist = join(gate, 'dist');

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });
await cp(join(root, 'icons'), join(dist, 'icons'), { recursive: true });
await cp(join(root, 'manifest.webmanifest'), join(dist, 'manifest.webmanifest'));
await cp(join(gate, 'static'), dist, { recursive: true });

let html = await readFile(join(root, 'index.html'), 'utf8');
const marker = '</body>';
if (!html.includes(marker)) throw new Error('index.html has no </body>');
// The site's privacy policy covers accounts and payments; the app's old page does not.
html = html.replaceAll('href="privacy.html"', 'href="https://calisthenicsdeck.com/privacy"');
html = html.replace(marker, '<script src="/gate/gate-client.js" defer></script>\n' + marker);
await writeFile(join(dist, 'index.html'), html);

await writeFile(join(dist, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
await writeFile(join(dist, '_headers'), [
  '/*',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: strict-origin-when-cross-origin',
  '  X-Frame-Options: DENY',
  '',
].join('\n'));
await writeFile(join(dist, 'sw.js'), await readFile(join(gate, 'sw.gated.js'), 'utf8'));
console.log('Built', dist);
