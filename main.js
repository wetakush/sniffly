const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const CertManager = require('./src/proxy/certs');
const ProxyServer = require('./src/proxy/server');

let mainWindow;
let proxyServer;
let certManager;
let browserProcess = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1000,
    minHeight: 700,
    frame: false,
    backgroundColor: '#0a0a1a',
    icon: path.join(__dirname, 'src/ui/icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'src/ui/index.html'));

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

async function startProxy(port) {
  certManager = new CertManager(app.getPath('userData'));
  certManager.init();

  proxyServer = new ProxyServer(certManager);

  proxyServer.on('request', (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('proxy:request', data);
    }
  });

  proxyServer.on('response', (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('proxy:response', data);
    }
  });

  proxyServer.on('intercept', (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('proxy:intercept', data);
    }
  });

  proxyServer.on('error', (err) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('proxy:error', err.message);
    }
  });

  try {
    await proxyServer.start(port);
    return { success: true, port };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

function findBrowser() {
  const isWin = process.platform === 'win32';
  const isMac = process.platform === 'darwin';

  const candidates = isWin ? [
    // Chrome
    path.join(process.env['PROGRAMFILES'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(process.env['LOCALAPPDATA'] || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    // Edge
    path.join(process.env['PROGRAMFILES'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(process.env['PROGRAMFILES(X86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    // Chromium
    path.join(process.env['LOCALAPPDATA'] || '', 'Chromium', 'Application', 'chrome.exe'),
    // Brave
    path.join(process.env['PROGRAMFILES'] || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
    path.join(process.env['LOCALAPPDATA'] || '', 'BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe'),
  ] : isMac ? [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
  ] : [
    // Linux
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/microsoft-edge',
    '/usr/bin/brave-browser',
    '/snap/bin/chromium',
  ];

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch {
      // skip
    }
  }
  return null;
}

function launchBrowser(proxyPort) {
  const browserPath = findBrowser();
  if (!browserPath) {
    return { success: false, error: 'No Chromium-based browser found. Install Chrome, Edge, or Chromium.' };
  }

  // Kill previous instance if any
  if (browserProcess) {
    browserProcess.kill();
    browserProcess = null;
  }

  const userDataDir = path.join(app.getPath('userData'), 'browser-profile');
  if (!fs.existsSync(userDataDir)) {
    fs.mkdirSync(userDataDir, { recursive: true });
  }

  const args = [
    `--proxy-server=127.0.0.1:${proxyPort}`,
    `--user-data-dir=${userDataDir}`,
    '--ignore-certificate-errors',
    '--ignore-urlfetcher-cert-requests',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-web-security',
    '--allow-running-insecure-content',
    'about:blank'
  ];

  try {
    browserProcess = spawn(browserPath, args, {
      detached: false,
      stdio: 'ignore'
    });

    browserProcess.on('exit', () => {
      browserProcess = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('browser:closed');
      }
    });

    browserProcess.on('error', (err) => {
      browserProcess = null;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('browser:error', err.message);
      }
    });

    const browserName = path.basename(browserPath, path.extname(browserPath));
    return { success: true, browser: browserName, path: browserPath };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

app.whenReady().then(async () => {
  createWindow();

  // ipc

  ipcMain.handle('proxy:start', async (_, port) => {
    return await startProxy(port || 8888);
  });

  ipcMain.handle('proxy:stop', async () => {
    if (proxyServer) {
      await proxyServer.stop();
      proxyServer = null;
    }
    return { success: true };
  });

  ipcMain.handle('proxy:set-intercept', (_, enabled) => {
    if (proxyServer) {
      proxyServer.setIntercept(enabled);
    }
  });

  ipcMain.handle('proxy:forward', (_, id, modifiedRaw) => {
    if (proxyServer) {
      proxyServer.forwardIntercepted(id, modifiedRaw);
    }
  });

  ipcMain.handle('proxy:drop', (_, id) => {
    if (proxyServer) {
      proxyServer.dropIntercepted(id);
    }
  });

  ipcMain.handle('proxy:send-request', async (_, rawRequest) => {
    if (!proxyServer) {
      throw new Error('Proxy not running');
    }
    return await proxyServer.sendRequest(rawRequest);
  });

  ipcMain.handle('proxy:get-ca-path', () => {
    if (certManager) {
      return certManager.getCACertPath();
    }
    return null;
  });

  ipcMain.handle('proxy:export-ca', async () => {
    if (!certManager) return null;
    const caPath = certManager.getCACertPath();
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: 'sniffly-ca.pem',
      filters: [{ name: 'PEM Certificate', extensions: ['pem', 'crt'] }]
    });
    if (!result.canceled && result.filePath) {
      const fs = require('fs');
      fs.copyFileSync(caPath, result.filePath);
      return result.filePath;
    }
    return null;
  });

  ipcMain.on('window:minimize', () => mainWindow?.minimize());
  ipcMain.on('window:maximize', () => {
    if (mainWindow?.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow?.maximize();
    }
  });
  ipcMain.on('window:close', () => mainWindow?.close());

  ipcMain.handle('shell:open-external', (_, url) => {
    shell.openExternal(url);
  });

  ipcMain.handle('browser:launch', async (_, proxyPort) => {
    return launchBrowser(proxyPort || 8888);
  });

  ipcMain.handle('browser:close', () => {
    if (browserProcess) {
      browserProcess.kill();
      browserProcess = null;
      return true;
    }
    return false;
  });

  await startProxy(8888);
});

app.on('window-all-closed', async () => {
  if (browserProcess) {
    browserProcess.kill();
    browserProcess = null;
  }
  if (proxyServer) {
    await proxyServer.stop();
  }
  app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});
