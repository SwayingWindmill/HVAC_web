import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const testDir = dirname(fileURLToPath(import.meta.url));
const deviceWxssPath = resolve(testDir, '../miniprogram/pages/device/index.wxss');

function extractRuleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm');
  const match = css.match(pattern);
  assert.ok(match, `expected selector ${selector} in pages/device/index.wxss`);
  return match[1];
}

test('device control buttons explicitly override WeChat style v2 default button width and spacing', () => {
  const css = readFileSync(deviceWxssPath, 'utf8');

  const expectedWidths: ReadonlyArray<readonly [string, RegExp]> = [
    ['button.control-action-btn', /width\s*:\s*100%\s*!important/],
    ['button.control-action-danger', /width\s*:\s*100%\s*!important/],
    ['button.stepper-btn', /width\s*:\s*44px\s*!important/],
    ['button.setting-send-btn', /width\s*:\s*auto\s*!important/],
    ['button.banner-close', /width\s*:\s*auto\s*!important/],
    ['button.sheet-btn', /width\s*:\s*100%\s*!important/],
  ];

  for (const [selector, widthPattern] of expectedWidths) {
    const body = extractRuleBody(css, selector);
    assert.match(body, widthPattern, `${selector} must override WeChat v2 button width`);
    assert.match(body, /margin\s*:\s*0\s*;/, `${selector} must reset WeChat v2 default margin`);
  }

  assert.doesNotMatch(
    css,
    /\.control-target:first-of-type\b/,
    'control-target spacing must use adjacent sibling selector instead of :first-of-type',
  );
  assert.match(css, /\.control-target\s*\+\s*\.control-target\s*\{/, 'expected .control-target + .control-target divider');
  assert.match(
    css,
    /button\.control-action-btn\.button-outline\[disabled\]\s*\{[^}]*color\s*:\s*var\(--muted-foreground\)/,
    'disabled outline control button must override WeChat v2 default green text',
  );

  const expectedColors: ReadonlyArray<readonly [string, string, string]> = [
    ['button.control-action-btn.button-outline', 'var(--card)', 'var(--foreground)'],
    ['button.setting-send-btn.button-primary', 'var(--primary)', '#ffffff'],
    ['button.sheet-btn.button-outline', 'var(--card)', 'var(--foreground)'],
    ['button.sheet-btn.button-primary', 'var(--primary)', '#ffffff'],
    ['button.sheet-btn.control-action-danger', 'var(--destructive)', '#ffffff'],
  ];

  for (const [selector, bg, fg] of expectedColors) {
    const body = extractRuleBody(css, selector);
    assert.ok(body.includes(bg), `${selector} must set background ${bg}`);
    assert.ok(body.includes(fg), `${selector} must set color ${fg}`);
  }
});
