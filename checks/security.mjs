import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

test('production policy takes effect before scripts and CSS', () => {
  const html = readFileSync('dist/index.html', 'utf8').replaceAll('&#39;', "'");
  const meta = /<meta http-equiv="Content-Security-Policy" content="([^"]+)"/i.exec(html);
  assert.ok(meta && meta.index < html.search(/<(script|link)\b/i));
  const directives = meta[1].split(';').map(value => value.trim());
  for (const rule of [
    "default-src 'none'", "connect-src 'none'", "script-src 'self'",
    "worker-src 'self'", "base-uri 'none'", "form-action 'none'",
  ]) assert.ok(directives.includes(rule), rule);
});

test('external workflow actions use immutable revisions', () => {
  for (const name of readdirSync('.github/workflows').filter(n => /\.ya?ml$/.test(n))) {
    const workflow = readFileSync('.github/workflows/' + name, 'utf8');
    for (const [, action] of workflow.matchAll(/^\s*(?:-\s*)?uses:\s*['"]?([^\s'"]+)/gm)) {
      if (!action.startsWith('./')) assert.match(action, /@[a-f0-9]{40}$/, name + ' ' + action);
    }
  }
});
