export const DESKTOP_CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: https:",
  "connect-src 'self' ws://127.0.0.1:* https://generativelanguage.googleapis.com",
  "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
  "media-src 'self' blob: data:",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

export function createSecureWebPreferences(preloadPath, isDevelopment = false) {
  return {
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webSecurity: true,
    allowRunningInsecureContent: false,
    webviewTag: false,
    devTools: isDevelopment,
  };
}

export function withDesktopContentSecurityPolicy(responseHeaders = {}) {
  return {
    ...responseHeaders,
    'Content-Security-Policy': [DESKTOP_CONTENT_SECURITY_POLICY],
  };
}

export function isAllowedNavigation(candidateUrl, appOrigin) {
  try {
    return new URL(candidateUrl).origin === appOrigin;
  } catch {
    return false;
  }
}
