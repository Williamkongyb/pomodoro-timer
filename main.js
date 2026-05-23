const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage } = require('electron');
const path = require('path');

let mainWindow;
let tray;

// ── Generate a simple tray icon (32×32 colored square) ──
function createTrayIcon() {
  const size = 32;
  const canvas = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      canvas[idx] = 74;     // R
      canvas[idx + 1] = 158; // G
      canvas[idx + 2] = 255; // B
      canvas[idx + 3] = 255; // A
    }
  }
  return nativeImage.createFromBuffer(canvas, { width: size, height: size });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 420,
    height: 560,
    resizable: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
    icon: createTrayIcon(),
  });

  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');

  mainWindow.on('close', (e) => {
    if (!app.isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.on('page-title-updated', (e) => e.preventDefault());
}

function createTray() {
  tray = new Tray(createTrayIcon());
  const ctxMenu = Menu.buildFromTemplate([
    { label: '显示窗口', click: () => mainWindow.show() },
    { type: 'separator' },
    { label: '退出', click: () => { app.isQuitting = true; app.quit(); } },
  ]);
  tray.setToolTip('番茄钟');
  tray.setContextMenu(ctxMenu);
  tray.on('click', () => mainWindow.show());
}

// ── IPC handlers ──
ipcMain.on('window-minimize', () => {
  mainWindow?.minimize();
});

ipcMain.on('window-hide', () => {
  mainWindow?.hide();
});

app.whenReady().then(() => {
  createWindow();
  createTray();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
  else mainWindow.show();
});
