/**
 * main.js - Electron main process for Orbital Tasks
 *
 * Windows:
 *  - floatingBallWindow  : transparent always-on-top floating ball (task list)
 *  - createTaskWindow    : full creation form (from floating ball / hotkey) [mode=create]
 *  - editTaskWindow      : edit existing task form                    [mode=edit]
 *  - settingsWindow      : settings panel (from right-click / tray)
 *
 * Core systems:
 *  - Task CRUD via storage.js
 *  - Notification polling (every 60s)
 *  - Two global shortcuts: create task & hide/show floating ball
 *  - Edge-snapping for floating ball
 *  - Custom data storage path (with migration)
 */

const { app, BrowserWindow, ipcMain, screen, globalShortcut, Notification, shell, Tray, Menu, nativeImage, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const storage = require('./storage');

// ---- State ----------------------------------------------------------------

let floatingBallWindow = null;
let createTaskWindow = null;
let editTaskWindow = null;
let settingsWindow = null;
let tray = null;
let notificationTimer = null;
let currentDataPath = null;
const notifiedTaskIds = new Set(); // track tasks already notified

// ---- Data path ------------------------------------------------------------

function getDefaultDataPath() {
    if (app.isPackaged) {
        return path.join(app.getPath('userData'), 'data');
    }
    return path.join(__dirname, 'data');
}

function ensureDir(dirPath) {
    if (!fs.existsSync(dirPath)) {
        fs.mkdirSync(dirPath, { recursive: true });
    }
}

/**
 * Move the data file from the current path to a new directory (keeping the
 * same file name). Only copies when the destination does not already exist.
 */
function migrateDataTo(newPath) {
    const oldPath = currentDataPath;
    if (!oldPath || oldPath === newPath) return;

    ensureDir(newPath);
    const oldFile = path.join(oldPath, 'tasks-data.json');
    const newFile = path.join(newPath, 'tasks-data.json');
    if (fs.existsSync(oldFile) && !fs.existsSync(newFile)) {
        fs.copyFileSync(oldFile, newFile);
    }
    storage.initStore(newPath);
    currentDataPath = newPath;
}

// ---- Auto launch ----------------------------------------------------------

function applyAutoLaunch(openAtLogin) {
    try {
        app.setLoginItemSettings({
            openAtLogin: !!openAtLogin,
            path: process.execPath,
            args: []
        });
    } catch (e) {
        console.error('Failed to set auto launch:', e);
    }
}

// ---- Tray -----------------------------------------------------------------

function createTray() {
    const iconPath = path.join(__dirname, 'logo.png');
    let icon = nativeImage.createFromPath(iconPath);
    const trayIcon = icon.resize({ width: 16, height: 16 });

    tray = new Tray(trayIcon);

    const contextMenu = Menu.buildFromTemplate([
        { label: '新建任务', click: () => createCreateTaskWindow() },
        { label: '显示 / 隐藏悬浮球', click: () => toggleFloatingBall() },
        { type: 'separator' },
        { label: '设置', click: () => createSettingsWindow() },
        { type: 'separator' },
        { label: '退出', click: () => app.quit() }
    ]);

    tray.setToolTip('Orbital Tasks');
    tray.setContextMenu(contextMenu);
    tray.on('click', () => toggleFloatingBall());
}

function toggleFloatingBall() {
    if (floatingBallWindow) {
        if (floatingBallWindow.isVisible()) {
            floatingBallWindow.hide();
        } else {
            floatingBallWindow.show();
        }
    } else {
        createFloatingBallWindow();
    }
}

// ---- Floating Ball Window -------------------------------------------------

function createFloatingBallWindow() {
    const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
    const settings = storage.getSettings();
    const savedPosition = settings.floatingBallPosition;
    const size = settings.floatingBallSize || 120;

    floatingBallWindow = new BrowserWindow({
        width: size,
        height: size,
        x: savedPosition?.x || screenWidth - 150,
        y: savedPosition?.y || screenHeight / 2 - 60,
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        hasShadow: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    floatingBallWindow.loadFile(path.join(__dirname, 'src', 'floating-ball', 'index.html'));

    floatingBallWindow.on('moved', () => snapToEdge());
    floatingBallWindow.on('closed', () => { floatingBallWindow = null; });

    // Send initial task status
    setTimeout(() => sendTaskStatusToBall(), 500);
}

/**
 * Snap the floating ball to the nearest screen edge with elastic animation.
 */
function snapToEdge() {
    if (!floatingBallWindow) return;

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { width: screenWidth, height: screenHeight, x: screenX, y: screenY } = display.workArea;
    const [winX, winY] = floatingBallWindow.getPosition();
    const size = storage.getSettings().floatingBallSize || 120;

    const margin = 5;
    let targetX = winX;
    let targetY = winY;

    // Snap to nearest horizontal edge
    const distLeft = winX - screenX;
    const distRight = (screenX + screenWidth) - (winX + size);
    if (distLeft < distRight) {
        targetX = screenX + margin;
    } else {
        targetX = screenX + screenWidth - size - margin;
    }

    // Constrain vertical position within work area
    targetY = Math.max(screenY + margin, Math.min(targetY, screenY + screenHeight - size - margin));

    // Animate to target position
    animateWindow(floatingBallWindow, winX, winY, targetX, targetY, 200);

    // Save position after a short delay
    setTimeout(() => {
        if (floatingBallWindow) {
            const [x, y] = floatingBallWindow.getPosition();
            storage.saveSettings({ floatingBallPosition: { x, y } });
        }
    }, 250);
}

/**
 * Smoothly animate a window from (x1,y1) to (x2,y2) over duration ms.
 */
function animateWindow(win, x1, y1, x2, y2, duration) {
    const steps = 15;
    const interval = duration / steps;
    let step = 0;

    const timer = setInterval(() => {
        step++;
        const t = step / steps;
        const ease = 1 - Math.pow(1 - t, 3); // ease-out cubic
        const x = Math.round(x1 + (x2 - x1) * ease);
        const y = Math.round(y1 + (y2 - y1) * ease);
        win.setPosition(x, y);
        if (step >= steps) clearInterval(timer);
    }, interval);
}

/**
 * Send task counts to the floating ball for status indicator.
 */
function sendTaskStatusToBall() {
    if (!floatingBallWindow) return;
    const tasks = storage.getAllTasks();
    const pending = tasks.filter(t => t.status === 'pending').length;
    const overdue = tasks.filter(t => t.status === 'overdue').length;
    floatingBallWindow.webContents.send('task-status-update', { pending, overdue, total: tasks.length });
}

// ---- Create / Quick / Edit Task Windows (all use quick-task/index.html) --

function openQuickTaskWindow(mode, task) {
    if (createTaskWindow) { createTaskWindow.close(); createTaskWindow = null; }
    if (editTaskWindow) { editTaskWindow.close(); editTaskWindow = null; }

    const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
    const isCreate = mode === 'create';
    const winWidth = 440;
    const winHeight = 460;

    const win = new BrowserWindow({
        width: winWidth,
        height: winHeight,
        minWidth: 380,
        minHeight: 440,
        x: Math.floor((screenWidth - winWidth) / 2),
        y: Math.floor((screenHeight - winHeight) / 2),
        frame: false,
        transparent: false,
        resizable: true,
        alwaysOnTop: true,
        icon: path.join(__dirname, 'logo.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    win.loadFile(path.join(__dirname, 'src', 'quick-task', 'index.html'));

    win.webContents.on('did-finish-load', () => {
        win.webContents.send('init-mode', { mode, task: task || null });
    });

    if (mode === 'edit') {
        editTaskWindow = win;
    } else {
        createTaskWindow = win;
    }

    win.on('closed', () => {
        if (createTaskWindow === win) createTaskWindow = null;
        if (editTaskWindow === win) editTaskWindow = null;
    });

    return win;
}

function createCreateTaskWindow() {
    return openQuickTaskWindow('create', null);
}

function createEditTaskWindow(id) {
    const task = storage.getTask(id);
    return openQuickTaskWindow('edit', task);
}

// ---- Settings Window ------------------------------------------------------

function createSettingsWindow() {
    if (settingsWindow) {
        settingsWindow.focus();
        return;
    }

    const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
    const winWidth = 480;
    const winHeight = 580;

    settingsWindow = new BrowserWindow({
        width: winWidth,
        height: winHeight,
        x: Math.floor((screenWidth - winWidth) / 2),
        y: Math.floor((screenHeight - winHeight) / 2),
        frame: false,
        transparent: false,
        resizable: false,
        icon: path.join(__dirname, 'logo.png'),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    settingsWindow.loadFile(path.join(__dirname, 'src', 'settings', 'index.html'));
    settingsWindow.on('closed', () => { settingsWindow = null; });
}

// ---- Notification System --------------------------------------------------

/**
 * Poll tasks every 60 seconds and fire notifications for due tasks.
 */
function startNotificationPolling() {
    checkReminders(); // immediate check
    notificationTimer = setInterval(checkReminders, 60 * 1000);
}

function checkReminders() {
    const tasks = storage.getAllTasks();
    const now = Date.now();

    for (const task of tasks) {
        if (task.status === 'completed') continue;
        if (!task.remindTime) continue;
        if (notifiedTaskIds.has(task.id)) continue;

        const remindTs = new Date(task.remindTime).getTime();
        if (remindTs <= now) {
            fireNotification(task);
            notifiedTaskIds.add(task.id);
        }
    }

    // Clean up notified set for deleted tasks
    const taskIds = new Set(tasks.map(t => t.id));
    for (const id of notifiedTaskIds) {
        if (!taskIds.has(id)) notifiedTaskIds.delete(id);
    }

    // Update floating ball status
    sendTaskStatusToBall();
}

function fireNotification(task) {
    if (!Notification.isSupported()) return;

    const notification = new Notification({
        title: '任务提醒',
        body: task.name,
        icon: path.join(__dirname, 'logo.png'),
        silent: false
    });

    notification.on('click', () => {
        if (floatingBallWindow && !floatingBallWindow.isVisible()) floatingBallWindow.show();
    });

    notification.show();
}

// ---- Global Shortcuts -----------------------------------------------------

function registerGlobalShortcut() {
    globalShortcut.unregisterAll();

    const settings = storage.getSettings();
    const createShortcut = settings.globalShortcut || 'CommandOrControl+Shift+T';
    const hideShortcut = settings.hideShortcut || 'CommandOrControl+Shift+H';

    try {
        const ret = globalShortcut.register(createShortcut, () => {
            createCreateTaskWindow();
        });
        if (!ret) console.warn('Failed to register create shortcut:', createShortcut);
    } catch (e) {
        console.error('Error registering create shortcut:', e);
    }

    try {
        const ret = globalShortcut.register(hideShortcut, () => {
            toggleFloatingBall();
        });
        if (!ret) console.warn('Failed to register hide shortcut:', hideShortcut);
    } catch (e) {
        console.error('Error registering hide shortcut:', e);
    }
}

// ---- Notify all windows of data changes -----------------------------------

function notifyDataChanged() {
    sendTaskStatusToBall();
    if (settingsWindow) settingsWindow.webContents.send('tasks-updated');
}

// ---- IPC Handlers ---------------------------------------------------------

// Task CRUD
ipcMain.handle('get-tasks', () => storage.getAllTasks());

ipcMain.handle('get-task', (e, id) => storage.getTask(id));

ipcMain.handle('create-task', (e, data) => {
    const task = storage.createTask(data);
    notifyDataChanged();
    return task;
});

ipcMain.handle('update-task', (e, id, updates) => {
    const task = storage.updateTask(id, updates);
    notifyDataChanged();
    return task;
});

ipcMain.handle('delete-task', (e, id) => {
    const result = storage.deleteTask(id);
    notifiedTaskIds.delete(id);
    notifyDataChanged();
    return result;
});

ipcMain.handle('toggle-task', (e, id) => {
    const result = storage.toggleTaskStatus(id);
    if (result.task && result.task.status === 'completed') {
        notifiedTaskIds.delete(id);
    }
    notifyDataChanged();
    return result;
});

// Settings
ipcMain.handle('get-settings', () => storage.getSettings());

ipcMain.handle('save-settings', (e, updates) => {
    const oldSettings = storage.getSettings();

    // Migrate data storage path if changed
    if (updates.dataPath !== undefined && updates.dataPath &&
        updates.dataPath !== oldSettings.dataPath &&
        updates.dataPath !== currentDataPath) {
        try {
            migrateDataTo(updates.dataPath);
        } catch (err) {
            console.error('Data path migration failed:', err);
        }
    }

    const result = storage.saveSettings(updates);

    // Re-register shortcuts if changed
    if (updates.globalShortcut || updates.hideShortcut) {
        registerGlobalShortcut();
    }

    // Apply auto-launch
    if (updates.autoLaunch !== undefined) {
        applyAutoLaunch(updates.autoLaunch);
    }

    // Update floating ball size (live)
    if (updates.floatingBallSize && floatingBallWindow) {
        floatingBallWindow.setResizable(true);
        floatingBallWindow.setSize(updates.floatingBallSize, updates.floatingBallSize);
        floatingBallWindow.setResizable(false);
    }

    // Notify all windows of theme/setting changes
    const payload = updates;
    if (floatingBallWindow) floatingBallWindow.webContents.send('settings-updated', payload);
    if (settingsWindow) settingsWindow.webContents.send('settings-updated', payload);
    if (createTaskWindow) createTaskWindow.webContents.send('settings-updated', payload);
    if (editTaskWindow) editTaskWindow.webContents.send('settings-updated', payload);

    return result;
});

ipcMain.handle('select-directory', async () => {
    try {
        const result = await dialog.showOpenDialog({
            properties: ['openDirectory', 'createDirectory']
        });
        if (result.canceled || !result.filePaths || !result.filePaths.length) return null;
        return result.filePaths[0];
    } catch (e) {
        console.error('select-directory error:', e);
        return null;
    }
});

// Window controls
ipcMain.on('open-create-task', () => createCreateTaskWindow());
ipcMain.on('open-edit-task', (e, id) => createEditTaskWindow(id));
ipcMain.on('open-settings', () => createSettingsWindow());

ipcMain.on('close-window', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) win.close();
});

ipcMain.on('minimize-window', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) win.minimize();
});

ipcMain.on('toggle-maximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win) {
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
    }
});

ipcMain.on('move-floating-ball', (e, data) => {
    if (!floatingBallWindow || !data || typeof data.x !== 'number' || typeof data.y !== 'number') return;
    // Use setBounds with an explicit size (not setPosition) so the window
    // dimensions never drift/grow while dragging. On transparent frameless
    // windows, repeated setPosition(x,y) calls accumulate ~1px per call and
    // the panel slowly widens during a drag. Pinning width/height to the
    // configured ball size keeps it stable.
    const size = storage.getSettings().floatingBallSize || 120;
    floatingBallWindow.setBounds({ x: Math.round(data.x), y: Math.round(data.y), width: size, height: size });
});

ipcMain.on('task-saved', () => {
    notifyDataChanged();
    // Close create/edit task windows after save
    if (createTaskWindow) { createTaskWindow.close(); createTaskWindow = null; }
    if (editTaskWindow) { editTaskWindow.close(); editTaskWindow = null; }
});

// Floating ball expansion (for inline task preview)
let floatingBallOriginalBounds = null;

ipcMain.handle('expand-floating-ball', () => {
    if (!floatingBallWindow) return;
    const size = storage.getSettings().floatingBallSize || 120;
    const expandedWidth = size + 340;
    const expandedHeight = Math.max(size, 560);

    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const { width: sw, height: sh, x: sx, y: sy } = display.workArea;

    let [x, y] = floatingBallWindow.getPosition();
    if (x + expandedWidth > sx + sw) x = sx + sw - expandedWidth;
    if (y + expandedHeight > sy + sh) y = sy + sh - expandedHeight;

    floatingBallOriginalBounds = floatingBallWindow.getBounds();
    floatingBallWindow.setResizable(true);
    floatingBallWindow.setBounds({ x, y, width: expandedWidth, height: expandedHeight });
    floatingBallWindow.setResizable(false);
});

ipcMain.handle('shrink-floating-ball', () => {
    if (!floatingBallWindow) return;
    const size = storage.getSettings().floatingBallSize || 120;
    const [x, y] = floatingBallWindow.getPosition();
    floatingBallWindow.setResizable(true);
    floatingBallWindow.setBounds({ x, y, width: size, height: size });
    floatingBallWindow.setResizable(false);
});

// ---- App lifecycle --------------------------------------------------------

app.whenReady().then(() => {
    ensureDir(getDefaultDataPath());
    storage.initStore(getDefaultDataPath());
    currentDataPath = storage.getCurrentDataPath();

    // Apply custom data path override from saved settings
    const settings = storage.getSettings();
    if (settings.dataPath && settings.dataPath !== currentDataPath) {
        try {
            migrateDataTo(settings.dataPath);
        } catch (e) {
            console.error('Failed to apply saved dataPath:', e);
        }
    }

    createTray();
    createFloatingBallWindow();
    registerGlobalShortcut();
    startNotificationPolling();

    // Set up auto-launch if enabled
    if (settings.autoLaunch) {
        applyAutoLaunch(true);
    }

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) {
            createFloatingBallWindow();
        }
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (notificationTimer) clearInterval(notificationTimer);
});
