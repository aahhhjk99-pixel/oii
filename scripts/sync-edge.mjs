#!/usr/bin/env node
/**
 * Mirrors the shared server + domain code into supabase/functions/_shared so the Supabase Edge
 * Function can be deployed with a self-contained bundle. server/ and src/ remain the source of truth.
 *
 *   node scripts/sync-edge.mjs           # write files
 *   node scripts/sync-edge.mjs --check   # fail if the mirror is out of date
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'supabase/functions/api/_shared');
const check = process.argv.includes('--check');
const files = [];
for (const name of readdirSync(join(root, 'server'))) {
  if (name.endsWith('.ts') && name !== 'index.ts') files.push(`server/${name}`);
}
for (const name of readdirSync(join(root, 'src/domain'))) {
  if (name.endsWith('.ts')) files.push(`src/domain/${name}`);
}
files.push('src/data/callScript.ts', 'src/data/sheetLists.ts', 'src/types.ts');

// Every relative import inside the mirror must resolve to another mirrored file.
const importRe = /(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g;
const missing = new Set();
for (const file of files) {
  const source = readFileSync(join(root, file), 'utf8');
  for (const match of source.matchAll(importRe)) {
    const resolved = relative(root, join(root, dirname(file), match[1]));
    const candidates = [resolved, `${resolved}.ts`, `${resolved}/index.ts`];
    const found = candidates.find((candidate) => existsSync(join(root, candidate)));
    if (!found || !existsSync(join(root, found))) { missing.add(`${file} -> ${match[1]}`); continue; }
    if (!files.includes(found)) missing.add(`${file} -> ${match[1]} (${found} not mirrored)`);
  }
}
if (missing.size) {
  console.error('sync-edge: unmirrored imports:\n  ' + [...missing].join('\n  '));
  process.exit(1);
}

let stale = 0;
/** Deno needs explicit extensions: './x' -> './x.ts' (or './x/index.ts'). */
function withExtensions(file, source) {
  return source.replace(/(from\s*['"])(\.[^'"]+)(['"])/g, (whole, before, spec, after) => {
    if (/\.(ts|json)$/.test(spec)) return whole;
    const base = join(root, dirname(file), spec);
    const target = existsSync(`${base}.ts`) ? `${spec}.ts` : existsSync(join(base, 'index.ts')) ? `${spec}/index.ts` : spec;
    return `${before}${target}${after}`;
  });
}
for (const file of files) {
  const content = withExtensions(file, readFileSync(join(root, file), 'utf8'));
  const out = join(target, file);
  const current = existsSync(out) ? readFileSync(out, 'utf8') : null;
  if (current === content) continue;
  stale += 1;
  if (!check) {
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, content);
  }
}
// Remove mirrored files whose source disappeared.
if (!check && existsSync(target)) {
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); if (!readdirSync(full).length) rmSync(full, { recursive: true }); }
      else if (!files.includes(relative(target, full))) { rmSync(full); stale += 1; }
    }
  };
  walk(target);
}
if (check && stale) { console.error(`sync-edge: ${stale} file(s) out of date; run node scripts/sync-edge.mjs`); process.exit(1); }
console.log(check ? `sync-edge: in sync (${files.length} files)` : `sync-edge: mirrored ${files.length} files (${stale} updated)`);
