import { app, BrowserWindow, dialog, session } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { tsImport } from 'tsx/esm/api';
import {
  createSecureWebPreferences,
  isAllowedNavigation,
  withDesktopContentSecurityPolicy,
} from './security.mjs';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(desktopDir, '..');
let mainWindow;
let atlasServer;
let atlasServerModule;
let atlasOrigin;
let stopping = false;
let quitAfterStop = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(startDesktop).catch((error) => void showStartupError(error));
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && atlasServer) {
      void createMainWindow();
    }
  });
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (quitAfterStop || !atlasServer || stopping) return;
    event.preventDefault();
    stopping = true;
    void stopAtlasServer();
  });
}

async function startDesktop() {
  process.env.NODE_ENV = 'production';
  process.env.ATLAS_USE_BUNDLED_CHROMIUM =
    process.platform === 'linux' && process.arch === 'x64' ? '1' : '0';
  process.env.ATLAS_DATA_DIR = path.join(app.getPath('userData'), 'atlas-data');

  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const responseHeaders = atlasOrigin && isAllowedNavigation(details.url, atlasOrigin)
      ? withDesktopContentSecurityPolicy(details.responseHeaders)
      : details.responseHeaders;
    callback({ responseHeaders });
  });

  atlasServerModule = await tsImport(path.join(rootDir, 'server.ts'), import.meta.url);
  atlasServer = await atlasServerModule.startServer({
    port: 0,
    host: '127.0.0.1',
    webRoot: path.join(rootDir, 'dist'),
  });

  const address = atlasServer.address();
  if (!address || typeof address === 'string') throw new Error('Atlas local server did not bind to a TCP port.');
  atlasOrigin = `http://127.0.0.1:${address.port}`;
  await createMainWindow(atlasOrigin);
}

async function createMainWindow(origin) {
  const appOrigin = origin || atlasOrigin;
  if (!appOrigin) throw new Error('Atlas local origin is unavailable.');

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 620,
    show: false,
    title: 'Atlas Browser',
    backgroundColor: '#0c0e12',
    webPreferences: createSecureWebPreferences(path.join(desktopDir, 'preload.cjs')),
  });
  window.atlasOrigin = appOrigin;
  mainWindow = window;

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedNavigation(url, appOrigin)) event.preventDefault();
  });
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = undefined;
  });

  await window.loadURL(appOrigin);
}

async function stopAtlasServer() {
  try {
    await atlasServerModule.stopServer(atlasServer);
    atlasServer = undefined;
    atlasServerModule = undefined;
    quitAfterStop = true;
    app.quit();
  } catch (error) {
    await showStartupError(error);
    app.exit(1);
  }
}

async function showStartupError(error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error('Atlas desktop startup failed:', message);
  if (!app.isReady()) await app.whenReady();
  dialog.showErrorBox('Atlas Browser could not start', message);
  app.exit(1);
}
