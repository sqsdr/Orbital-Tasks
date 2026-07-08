/**
 * preload.js - IPC bridge between renderer and main process
 *
 * Exposes `window.taskAPI` with task CRUD, window controls,
 * settings, and event listeners.
 */

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('taskAPI', {
    // ---- Task CRUD ----
    getTasks: () => ipcRenderer.invoke('get-tasks'),
    getTask: (id) => ipcRenderer.invoke('get-task', id),
    createTask: (data) => ipcRenderer.invoke('create-task', data),
    updateTask: (id, updates) => ipcRenderer.invoke('update-task', id, updates),
    deleteTask: (id) => ipcRenderer.invoke('delete-task', id),
    toggleTask: (id) => ipcRenderer.invoke('toggle-task', id),

    // ---- Settings ----
    getSettings: () => ipcRenderer.invoke('get-settings'),
    saveSettings: (settings) => ipcRenderer.invoke('save-settings', settings),

    // ---- Window Controls ----
    openTaskManager: () => ipcRenderer.send('open-task-manager'),
    openCreateTask: () => ipcRenderer.send('open-create-task'),
    openEditTask: (id) => ipcRenderer.send('open-edit-task', id),
    openSettings: () => ipcRenderer.send('open-settings'),
    closeWindow: () => ipcRenderer.send('close-window'),
    selectDirectory: () => ipcRenderer.invoke('select-directory'),
    minimizeWindow: () => ipcRenderer.send('minimize-window'),
    toggleMaximize: () => ipcRenderer.send('toggle-maximize'),
    moveFloatingBall: (x, y) => ipcRenderer.send('move-floating-ball', { x, y }),
    expandFloatingBall: () => ipcRenderer.invoke('expand-floating-ball'),
    shrinkFloatingBall: () => ipcRenderer.invoke('shrink-floating-ball'),

    // ---- Save & Close (from create/quick windows) ----
    taskSaved: () => ipcRenderer.send('task-saved'),

    // ---- Event Listeners ----
    onTaskStatusUpdate: (callback) => {
        ipcRenderer.on('task-status-update', (e, data) => callback(data));
        return () => ipcRenderer.removeListener('task-status-update', callback);
    },
    onTasksUpdated: (callback) => {
        ipcRenderer.on('tasks-updated', () => callback());
        return () => ipcRenderer.removeListener('tasks-updated', callback);
    },
    onSettingsUpdated: (callback) => {
        ipcRenderer.on('settings-updated', (e, settings) => callback(settings));
        return () => ipcRenderer.removeListener('settings-updated', callback);
    },
    onInitMode: (callback) => {
        ipcRenderer.on('init-mode', (e, data) => callback(data));
        return () => ipcRenderer.removeListener('init-mode', callback);
    }
});
