const { app, BrowserWindow, ipcMain, dialog, Menu } = require('electron');
const path = require('path');
const fs = require('fs/promises');

const isDev = process.argv.includes('--dev');

async function openXmlDialog() {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    title: 'Open file',
    properties: ['openFile'],
    filters: [
      { name: 'XML', extensions: ['xml', 'xsd', 'xsl', 'xslt', 'rss', 'svg', 'plist'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (canceled || filePaths.length === 0) {
    return null;
  }
  const filePath = filePaths[0];
  const content = await fs.readFile(filePath, 'utf8');
  return { path: filePath, content };
}

async function saveXmlAsDialog(focusedWindow, defaultName) {
  const { canceled, filePath } = await dialog.showSaveDialog(focusedWindow ?? undefined, {
    title: 'Save XML as',
    defaultPath: defaultName || 'untitled.xml',
    filters: [
      { name: 'XML', extensions: ['xml', 'xsd', 'xsl', 'xslt', 'rss', 'svg'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (canceled || !filePath) {
    return null;
  }
  return filePath;
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 700,
    minHeight: 480,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (isDev) {
    win.loadURL('http://127.0.0.1:5173');
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, 'dist', 'index.html'));
  }

  const template = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New',
          accelerator: 'CmdOrCtrl+N',
          click: (_item, focusedWindow) => {
            focusedWindow?.webContents.send('menu-new-file');
          },
        },
        {
          label: 'Open',
          accelerator: 'CmdOrCtrl+O',
          click: async (_item, focusedWindow) => {
            const data = await openXmlDialog();
            if (data && focusedWindow) {
              focusedWindow.webContents.send('file-opened', data);
            }
          },
        },
        {
          label: 'Save',
          accelerator: 'CmdOrCtrl+S',
          click: (_item, focusedWindow) => {
            focusedWindow?.webContents.send('menu-save');
          },
        },
        {
          label: 'Save As…',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: (_item, focusedWindow) => {
            focusedWindow?.webContents.send('menu-save-as');
          },
        },
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }],
    },
  ];

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  ipcMain.handle('dialog:openXml', () => openXmlDialog());

  ipcMain.handle('file:save', async (_event, { filePath, content }) => {
    try {
      await fs.writeFile(filePath, content, 'utf8');
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('dialog:saveXmlAs', async (event, { defaultName } = {}) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return saveXmlAsDialog(win, defaultName);
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
