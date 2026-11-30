import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
const runWxmlPath = resolve(testDir, '../miniprogram/pages/run/index.wxml');
const runWxssPath = resolve(testDir, '../miniprogram/pages/run/index.wxss');

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(pattern);
  assert.ok(match, `expected selector ${selector} in pages/run/index.wxss`);
  return match[1];
}

test('pages/run control buttons explicitly override WeChat style v2 default button sizing and colors', () => {
  const wxml = readFileSync(runWxmlPath, 'utf8');
  const css = readFileSync(runWxssPath, 'utf8');

  // Every <button> tag in run/index.wxml must carry one of these guarded button classes.
  const buttonClasses = ['ctrl-mode-link', 'banner-close', 'ctrl-solo-btn', 'ctrl-search-clear', 'ctrl-row-btn', 'sheet-btn', 'stepper-btn'];
  for (const match of wxml.matchAll(/<button[^>]*class="([^"]+)"/g)) {
    const classNames = match[1].split(/\s+/);
    assert.ok(
      classNames.some((name) => buttonClasses.includes(name)),
      `<button class="${match[1]}"> must use an explicitly guarded WeChat v2 button class`,
    );
  }

  for (const name of buttonClasses) {
    const selector = `button.${name}`;
    const body = extractRuleBody(css, selector);
    assert.match(body, /width\s*:\s*[^;]+!important/, `${selector} must override WeChat v2 184px width`);
    assert.match(body, /margin\s*:\s*0\s*;/, `${selector} must reset WeChat v2 auto margin`);
    assert.match(body, /background\s*:/, `${selector} must set explicit background`);
    assert.match(body, /color\s*:/, `${selector} must set explicit color`);
    assert.ok(css.includes(`${selector}::after`), `${selector}::after must suppress default hairline border`);
  }

  assert.match(css, /button\.ctrl-row-btn\[disabled\]/, 'ctrl-row-btn disabled state must override default green text');
  assert.match(css, /button\.ctrl-solo-btn\[disabled\]/, 'ctrl-solo-btn disabled state must override default green text');
  assert.match(css, /button\.stepper-btn\[disabled\]/, 'stepper-btn disabled state must override default green text');
});
