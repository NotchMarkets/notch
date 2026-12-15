// Fills in what only the owner can decide, in one place: project.json. The server, the site, the agent kit and the
// brand kit all read it from there.
//   npm run configure -- --site=https://example.xyz --x=@handle --repo=owner/name --ca=0x…
// Leave out what is not known yet; pass an empty value (--x=) to take something away again.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url), file = new URL('project.json', root), p = JSON.parse(readFileSync(file, 'utf8'));
const arg = (k) => { const a = process.argv.find((x) => x.startsWith(`--${k}=`)); return a === undefined ? undefined : a.slice(k.length + 3).trim(); }, die = (m) => { console.error(m); process.exit(1); };
const set = (key, v, ok, shape) => { if (v === undefined) return; if (v && !ok.test(v)) die(`${key} should look like ${shape}`); p[key] = v; };
const site = arg('site'), x = arg('x'), repo = arg('repo'), ca = arg('ca');
set('site', site && 'https://' + site.replace(/^https?:\/\//, '').replace(/\/+$/, ''), /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+$/i, 'example.xyz');
set('x', x && 'https://x.com/' + x.replace(/^(https?:\/\/)?(x|twitter)\.com\//, '').replace(/^@/, '').replace(/\/+$/, ''), /^https:\/\/x\.com\/[A-Za-z0-9_]{1,15}$/, '@handle');
set('repo', repo && 'https://github.com/' + repo.replace(/^(https?:\/\/)?github\.com\//, '').replace(/(\.git)?\/*$/, ''), /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+$/, 'owner/name');
set('token', ca, /^0x[0-9a-fA-F]{40}$/, '0x followed by 40 hex characters');
writeFileSync(file, JSON.stringify(p, null, 2) + '\n'); console.log('project.json\n' + JSON.stringify(p, null, 2));
// the brand kit is kept next to the code but not in the repository; when it is there, its links follow
for (const s of ['_studio/tweets.cjs', '_studio/kit.cjs']) if (existsSync(new URL(s, root)) && !process.argv.includes('--no-kit')) { console.log('\nupdating', s); spawnSync(process.execPath, [s], { cwd: fileURLToPath(root), stdio: 'inherit' }); }
