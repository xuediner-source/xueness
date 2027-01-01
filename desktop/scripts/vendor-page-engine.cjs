'use strict';
/**
 * Takes the page engine ("injected script") out of the Playwright package that Xueness ships already, so that the in-app
 * browser reads and checks pages with the very code the other browser uses. Nothing of it is changed.
 *
 *   node scripts/vendor-page-engine.cjs          write src/vendor/playwright-injected.txt
 *   node scripts/vendor-page-engine.cjs --check  fail when it differs from the installed playwright-core
 */
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const core = join(__dirname, '..', '..', 'webapp', 'node_modules', 'playwright-core');
const folder = join(__dirname, '..', 'src', 'vendor');
const target = join(folder, 'playwright-injected.txt');

function extract() {
  const bundle = readFileSync(join(core, 'lib', 'coreBundle.js'), 'utf8');
  const section = bundle.indexOf('"packages/playwright-core/src/generated/injectedScriptSource.ts"() {');
  const assigned = section < 0 ? null : /\b\w+ = '/u.exec(bundle.slice(section, section + 400));
  if (!assigned) throw new Error('This playwright-core keeps its injected script elsewhere; look at it before going on.');
  const start = section + assigned.index + assigned[0].length - 1;
  let end = start + 1;
  while (bundle[end] !== "'") end += bundle[end] === '\\' ? 2 : 1;
  const source = vm.runInNewContext(bundle.slice(start, end + 1));
  for (const needed of ['ariaSnapshotJSON(', 'checkElementStates(', 'setupHitTargetInterceptor(', 'selectOptions(', '_lastAriaSnapshotForQuery', 'InjectedScript']) {
    if (!source.includes(needed)) throw new Error(`The injected script has no ${needed} any more; desktop/src/iab-engine.cjs needs it.`);
  }
  return source;
}

const { version } = JSON.parse(readFileSync(join(core, 'package.json'), 'utf8'));
const text = extract();
if (process.argv.includes('--check')) {
  const held = readFileSync(target, 'utf8'), { version: of } = JSON.parse(readFileSync(join(folder, 'playwright-injected.json'), 'utf8'));
  if (held !== text || of !== version) { console.error(`The page engine is of Playwright ${of}, installed is ${version}. Run: node desktop/scripts/vendor-page-engine.cjs`); process.exit(1); }
  console.log(`page engine: Playwright ${version}, unchanged`);
} else {
  mkdirSync(folder, { recursive: true });
  writeFileSync(target, text);
  writeFileSync(join(folder, 'playwright-injected.json'), JSON.stringify({ name: 'playwright-core', version, part: 'packages/playwright-core/src/generated/injectedScriptSource.ts', license: 'Apache-2.0', source: 'https://github.com/microsoft/playwright' }, null, 2) + '\n');
  writeFileSync(join(folder, 'playwright-LICENSE.txt'), readFileSync(join(core, 'LICENSE')));
  writeFileSync(join(folder, 'playwright-NOTICE.txt'), readFileSync(join(core, 'NOTICE')));
  console.log(`page engine of Playwright ${version}: ${text.length} characters`);
}
