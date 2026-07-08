/**
 * storage.js - Task data layer for Orbital Tasks
 *
 * Responsibilities:
 *  - Task model definition & validation
 *  - CRUD operations (create / read / update / delete)
 *  - Cycle task generation (daily / weekly / monthly)
 *  - Status management (pending / completed / overdue)
 *  - Priority sorting (A > B > C)
 */

const Store = require('electron-store');
const { v4: uuidv4 } = require('uuid');

// ---- Constants -----------------------------------------------------------

const TASK_STATUS = Object.freeze({
    PENDING: 'pending',
    COMPLETED: 'completed',
    OVERDUE: 'overdue'
});

const TASK_CYCLE = Object.freeze({
    NONE: 'none',
    DAILY: 'daily',
    WEEKLY: 'weekly',
    MONTHLY: 'monthly'
});

const TASK_PRIORITY = Object.freeze({
    A: 'A',
    B: 'B',
    C: 'C'
});

// Lower number = higher priority (A is most important)
const PRIORITY_RANK = { A: 0, B: 1, C: 2 };

// ---- Store initialization -------------------------------------------------

let store = null;
let currentDataPath = null;

/**
 * Initialise the store. Must be called after app.isReady().
 * @param {string} dataPath - directory for the JSON data file
 */
function initStore(dataPath) {
    currentDataPath = dataPath;
    store = new Store({
        name: 'tasks-data',
        cwd: dataPath,
        defaults: {
            tasks: [],
            settings: {
                dataPath: '',
                globalShortcut: 'CommandOrControl+Shift+T',
                hideShortcut: 'CommandOrControl+Shift+H',
                floatingBallSize: 120,
                floatingBallTheme: 'classic',
                appTheme: 'light',       // 'light' | 'dark'
                autoLaunch: false,
                language: 'zh'
            }
        }
    });
}

function getCurrentDataPath() {
    return currentDataPath;
}

function getStore() {
    if (!store) throw new Error('Store not initialised. Call initStore() first.');
    return store;
}

// ---- Helpers --------------------------------------------------------------

/**
 * Compute the next remindTime for a cyclic task.
 * @param {string} currentDateStr - ISO string of the current remind time
 * @param {string} cycle - one of TASK_CYCLE values
 * @returns {string|null} ISO string for next cycle, or null if cycle is 'none'
 */
function computeNextRemindTime(currentDateStr, cycle) {
    if (!currentDateStr || cycle === TASK_CYCLE.NONE) return null;

    const date = new Date(currentDateStr);
    if (isNaN(date.getTime())) return null;

    switch (cycle) {
        case TASK_CYCLE.DAILY:
            date.setDate(date.getDate() + 1);
            break;
        case TASK_CYCLE.WEEKLY:
            date.setDate(date.getDate() + 7);
            break;
        case TASK_CYCLE.MONTHLY:
            date.setMonth(date.getMonth() + 1);
            break;
        default:
            return null;
    }
    return date.toISOString();
}

/**
 * Normalize priority value to a valid one.
 */
function normalizePriority(p) {
    return (p && TASK_PRIORITY[p.toUpperCase()]) ? p.toUpperCase() : TASK_PRIORITY.C;
}

/**
 * Refresh task status based on current time.
 * A pending task whose remindTime has passed becomes 'overdue'.
 * Completed tasks stay completed.
 * @param {object} task
 * @returns {object} possibly-updated task
 */
function refreshStatus(task) {
    if (task.status === TASK_STATUS.COMPLETED) return task;

    if (task.remindTime) {
        const now = new Date();
        const remind = new Date(task.remindTime);
        if (remind.getTime() <= now.getTime()) {
            task.status = TASK_STATUS.OVERDUE;
        } else {
            task.status = TASK_STATUS.PENDING;
        }
    } else {
        task.status = TASK_STATUS.PENDING;
    }
    return task;
}

/**
 * Sort tasks by: completed last, then overdue first, then priority (A>B>C),
 * then by remindTime ascending.
 * @param {object[]} tasks
 * @returns {object[]} sorted (new array)
 */
function sortTasks(tasks) {
    return [...tasks].sort((a, b) => {
        // Completed sink to bottom
        const ca = a.status === TASK_STATUS.COMPLETED ? 1 : 0;
        const cb = b.status === TASK_STATUS.COMPLETED ? 1 : 0;
        if (ca !== cb) return ca - cb;

        // Overdue float to top among non-completed
        const oa = a.status === TASK_STATUS.OVERDUE ? 0 : 1;
        const ob = b.status === TASK_STATUS.OVERDUE ? 0 : 1;
        if (oa !== ob) return oa - ob;

        // Priority
        const pa = PRIORITY_RANK[a.priority] ?? 2;
        const pb = PRIORITY_RANK[b.priority] ?? 2;
        if (pa !== pb) return pa - pb;

        // Time ascending
        if (!a.remindTime) return 1;
        if (!b.remindTime) return -1;
        return new Date(a.remindTime) - new Date(b.remindTime);
    });
}

// ---- CRUD -----------------------------------------------------------------

/**
 * Create a new task.
 * @param {object} data - { name, remindTime, cycle, priority }
 * @returns {object} the created task
 */
function createTask(data) {
    const now = new Date().toISOString();
    const task = {
        id: uuidv4(),
        name: (data.name || '').trim(),
        remindTime: data.remindTime || null,
        status: TASK_STATUS.PENDING,
        cycle: data.cycle || TASK_CYCLE.NONE,
        priority: normalizePriority(data.priority),
        createdAt: now,
        updatedAt: now
    };

    // Immediately evaluate status
    refreshStatus(task);

    const tasks = getStore().get('tasks') || [];
    tasks.push(task);
    getStore().set('tasks', tasks);
    return task;
}

/**
 * Get all tasks, with statuses refreshed and sorted by priority.
 * @returns {object[]}
 */
function getAllTasks() {
    const tasks = getStore().get('tasks') || [];
    let changed = false;
    const refreshed = tasks.map(t => {
        const before = t.status;
        const after = refreshStatus({ ...t }).status;
        if (before !== after) {
            t.status = after;
            changed = true;
        }
        return t;
    });
    if (changed) {
        getStore().set('tasks', refreshed);
    }
    return sortTasks(refreshed);
}

/**
 * Get a single task by id.
 * @param {string} id
 * @returns {object|null}
 */
function getTask(id) {
    const tasks = getStore().get('tasks') || [];
    return tasks.find(t => t.id === id) || null;
}

/**
 * Update a task.
 * @param {string} id
 * @param {object} updates - partial task fields
 * @returns {object|null} updated task
 */
function updateTask(id, updates) {
    const tasks = getStore().get('tasks') || [];
    const index = tasks.findIndex(t => t.id === id);
    if (index === -1) return null;

    const clean = { ...updates };
    if ('priority' in clean) clean.priority = normalizePriority(clean.priority);

    tasks[index] = {
        ...tasks[index],
        ...clean,
        updatedAt: new Date().toISOString()
    };
    refreshStatus(tasks[index]);
    getStore().set('tasks', tasks);
    return tasks[index];
}

/**
 * Delete a task by id.
 * @param {string} id
 * @returns {boolean} true if deleted
 */
function deleteTask(id) {
    const tasks = getStore().get('tasks') || [];
    const filtered = tasks.filter(t => t.id !== id);
    if (filtered.length === tasks.length) return false;
    getStore().set('tasks', filtered);
    return true;
}

/**
 * Toggle task status between pending and completed.
 * When completing a cyclic task, auto-generate next-cycle copy.
 * @param {string} id
 * @returns {{ task: object, nextTask: object|null }}
 */
function toggleTaskStatus(id) {
    const tasks = getStore().get('tasks') || [];
    const index = tasks.findIndex(t => t.id === id);
    if (index === -1) return { task: null, nextTask: null };

    const task = tasks[index];
    let nextTask = null;

    if (task.status === TASK_STATUS.COMPLETED) {
        // completed -> pending
        task.status = TASK_STATUS.PENDING;
        refreshStatus(task);
    } else {
        // pending/overdue -> completed
        task.status = TASK_STATUS.COMPLETED;

        // Generate next cycle task if cyclic
        if (task.cycle && task.cycle !== TASK_CYCLE.NONE) {
            const nextRemind = computeNextRemindTime(task.remindTime, task.cycle);
            if (nextRemind) {
                nextTask = {
                    id: uuidv4(),
                    name: task.name,
                    remindTime: nextRemind,
                    status: TASK_STATUS.PENDING,
                    cycle: task.cycle,
                    priority: task.priority,
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString()
                };
                refreshStatus(nextTask);
                tasks.push(nextTask);
            }
        }
    }

    task.updatedAt = new Date().toISOString();
    tasks[index] = task;
    getStore().set('tasks', tasks);

    return { task, nextTask };
}

// ---- Settings -------------------------------------------------------------

function getSettings() {
    return getStore().get('settings');
}

function saveSettings(updates) {
    const settings = getStore().get('settings');
    const merged = { ...settings, ...updates };
    getStore().set('settings', merged);
    return merged;
}

// ---- Exports --------------------------------------------------------------

module.exports = {
    TASK_STATUS,
    TASK_CYCLE,
    TASK_PRIORITY,
    initStore,
    getCurrentDataPath,
    getStore,
    createTask,
    getAllTasks,
    getTask,
    updateTask,
    deleteTask,
    toggleTaskStatus,
    refreshStatus,
    computeNextRemindTime,
    normalizePriority,
    sortTasks,
    getSettings,
    saveSettings
};
