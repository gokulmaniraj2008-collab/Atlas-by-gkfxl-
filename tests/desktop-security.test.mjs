import test from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedBrowserSocketOrigin, isLoopbackAddress } from '../server/security.ts';
import {
  createSecureWebPreferences,
  DESKTOP_CONTENT_SECURITY_POLICY,
  isAllowedNavigation,
  withDesktopContentSecurityPolicy,
} from '../desktop/security.mjs';

test('Electron renderer keeps privileged Node APIs isolated', () => {
  const preferences = createSecureWebPreferences('/tmp/atlas-preload.cjs');
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.webSecurity, true);
  assert.equal(preferences.webviewTag, false);
});

test('desktop response headers enforce a restrictive CSP compatible with the Atlas UI', () => {
  const headers = withDesktopContentSecurityPolicy({ 'Content-Type': ['text/html'] });
  const csp = headers['Content-Security-Policy'][0];
  assert.equal(headers['Content-Type'][0], 'text/html');
  assert.equal(csp, DESKTOP_CONTENT_SECURITY_POLICY);
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /connect-src 'self' ws:\/\/127\.0\.0\.1:\*/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
});

test('desktop shell allows only same-origin navigation', () => {
  const origin = 'http://127.0.0.1:43129';
  assert.equal(isAllowedNavigation(`${origin}/`, origin), true);
  assert.equal(isAllowedNavigation('https://example.com/', origin), false);
  assert.equal(isAllowedNavigation('file:///etc/passwd', origin), false);
  assert.equal(isAllowedNavigation('not a url', origin), false);
});

test('browser control sockets accept only loopback clients and same-origin local browser pages', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('192.168.1.20'), false);
  assert.equal(isAllowedBrowserSocketOrigin('http://127.0.0.1:43129', '127.0.0.1:43129'), true);
  assert.equal(isAllowedBrowserSocketOrigin('http://evil.example', '127.0.0.1:43129'), false);
  assert.equal(isAllowedBrowserSocketOrigin('http://127.0.0.1:43128', '127.0.0.1:43129'), false);
  assert.equal(isAllowedBrowserSocketOrigin(undefined, '127.0.0.1:43129'), true);
});
