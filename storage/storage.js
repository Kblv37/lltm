import { normalizeTree, clone } from '../core/tree.js';
import { mergeSettings, DEFAULT_SETTINGS } from '../core/settings.js';

export const STORAGE_KEY   = 'linkTree';
export const BACKUP_KEY    = 'linkTree_backup';
export const SETTINGS_KEY  = 'appSettings';
export const COLLAPSE_KEY  = 'popupCollapsed';
export const SAVEDTABS_KEY = 'savedTabs';
export const SYNC_META_KEY = 'lltm_sync_meta';
export const SYNC_UPDATED_AT_KEY = 'lltm_sync_updatedAt';
export const SYNC_STATUS_KEY = 'lltm_sync_status';
const SYNC_CHUNK_PREFIX = 'lltm_sync_chunk_';
const SYNC_CHUNK_BYTES = 6000;

const cache = {
    tree:      [],
    settings:  { ...DEFAULT_SETTINGS },
    collapsed: [],
    savedTabs: []
};

export function loadAll() {
    return new Promise((resolve) => {
        chrome.storage.local.get([STORAGE_KEY, SETTINGS_KEY, COLLAPSE_KEY, SAVEDTABS_KEY], (raw) => {
            if (chrome.runtime.lastError) {
                console.warn('[storage] loadAll error:', chrome.runtime.lastError.message);
                resolve({ tree: [], settings: { ...DEFAULT_SETTINGS }, collapsed: [], savedTabs: [] });
                return;
            }
            const tree      = normalizeTree(raw[STORAGE_KEY]);
            const settings  = mergeSettings(raw[SETTINGS_KEY] || {});
            const collapsed = Array.isArray(raw[COLLAPSE_KEY]) ? raw[COLLAPSE_KEY] : [];
            const savedTabs = Array.isArray(raw[SAVEDTABS_KEY]) ? raw[SAVEDTABS_KEY] : [];

            cache.tree      = clone(tree);
            cache.settings  = { ...settings };
            cache.collapsed = [...collapsed];
            cache.savedTabs = [...savedTabs];

            resolve({ tree, settings, collapsed, savedTabs });
        });
    });
}

export function saveTree(tree) {
    return _setLocal({ [BACKUP_KEY]: cache.tree, [STORAGE_KEY]: tree }).then(async () => {
        cache.tree = clone(tree);
        await _mirrorIfEnabled();
    });
}

export function saveSettings(settings) {
    const wasEnabled = cache.settings.cloudSyncEnabled;
    return _setLocal({ [SETTINGS_KEY]: settings }).then(async () => {
        cache.settings = { ...settings };
        if (settings.cloudSyncEnabled && !wasEnabled) await syncNow({ pullFirst: true });
        else await _mirrorIfEnabled();
    });
}

export function saveCollapsed(ids) {
    return new Promise((resolve) => {
        chrome.storage.local.set({ [COLLAPSE_KEY]: ids }, () => {
            cache.collapsed = [...ids];
            resolve();
        });
    });
}

export function saveSavedTabs(tabs) {
    return _setLocal({ [SAVEDTABS_KEY]: tabs }).then(async () => {
        cache.savedTabs = [...tabs];
        await _mirrorIfEnabled();
    });
}

function _normalizeSessionUrl(rawUrl) {
    try {
        const url = new URL(String(rawUrl || '').trim());
        url.hash = '';
        if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
        return url.href;
    } catch {
        return String(rawUrl || '').trim().replace(/\/+$/, '').toLowerCase();
    }
}

export function findDuplicateSavedSession(candidate, sessions = cache.savedTabs) {
    const candidateTabs = Array.isArray(candidate) ? candidate : candidate?.tabs;
    if (!Array.isArray(candidateTabs) || !candidateTabs.length) return null;
    const urls = candidateTabs.map(tab => _normalizeSessionUrl(tab?.url));
    if (urls.some(url => !url)) return null;
    return (sessions || []).find(session => {
        const existing = Array.isArray(session?.tabs) ? session.tabs : [];
        return existing.length === urls.length && existing.every((tab, index) => _normalizeSessionUrl(tab?.url) === urls[index]);
    }) || null;
}

export function removeDuplicateSavedSessions(incoming = [], existing = cache.savedTabs) {
    const accepted = [...(existing || [])];
    const unique = [];
    const duplicates = [];
    for (const session of incoming || []) {
        if (findDuplicateSavedSession(session, accepted)) duplicates.push(session);
        else { unique.push(session); accepted.push(session); }
    }
    return { unique, duplicates };
}

function _setLocal(items) {
    return new Promise((resolve, reject) => chrome.storage.local.set(items, () => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message)); else resolve();
    }));
}

function _setSync(items) {
    return new Promise((resolve, reject) => chrome.storage.sync.set(items, () => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message)); else resolve();
    }));
}

function _getSync(keys) {
    return new Promise((resolve, reject) => chrome.storage.sync.get(keys, raw => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message)); else resolve(raw);
    }));
}

function _removeSync(keys) {
    if (!keys.length) return Promise.resolve();
    return new Promise((resolve, reject) => chrome.storage.sync.remove(keys, () => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message)); else resolve();
    }));
}

function _chunksFor(text) {
    const chunks = [];
    let chunk = '';
    let bytes = 0;
    const encoder = new TextEncoder();
    for (const char of text) {
        const size = encoder.encode(char).length;
        if (bytes + size > SYNC_CHUNK_BYTES) {
            chunks.push(chunk);
            chunk = '';
            bytes = 0;
        }
        chunk += char;
        bytes += size;
    }
    if (chunk || chunks.length === 0) chunks.push(chunk);
    return chunks;
}

function _quotaError(error) {
    return /QUOTA|MAX_WRITE|quota/i.test(error?.message || '');
}

async function _setSyncStatus(status) {
    try { await _setLocal({ [SYNC_STATUS_KEY]: status }); } catch (error) { console.warn('[sync] status update failed:', error); }
}

let _syncQueue = Promise.resolve();
export function syncNow({ pullFirst = false } = {}) {
    const run = async () => {
        if (!cache.settings.cloudSyncEnabled) {
            const status = { enabled: false, updatedAt: 0, error: '' };
            await _setSyncStatus(status);
            return status;
        }
        try {
            if (pullFirst) {
                const remote = await _readRemoteSnapshot();
                const local = await new Promise(resolve => chrome.storage.local.get([SYNC_UPDATED_AT_KEY], resolve));
                if (remote && remote.updatedAt > (local[SYNC_UPDATED_AT_KEY] || 0)) {
                    await _applySnapshot(remote, { backupTree: true });
                    const status = { enabled: true, updatedAt: remote.updatedAt, error: '' };
                    await _setSyncStatus(status);
                    return status;
                }
            }
            const timestampRaw = await new Promise(resolve => chrome.storage.local.get([SYNC_UPDATED_AT_KEY], resolve));
            const updatedAt = Math.max(Date.now(), (timestampRaw[SYNC_UPDATED_AT_KEY] || 0) + 1);
            const snapshot = { updatedAt, tree: cache.tree, settings: cache.settings, savedTabs: cache.savedTabs };
            const chunks = _chunksFor(JSON.stringify(snapshot));
            const previous = await _getSync([SYNC_META_KEY]);
            const values = { [SYNC_META_KEY]: { updatedAt, chunkCount: chunks.length } };
            chunks.forEach((value, index) => { values[`${SYNC_CHUNK_PREFIX}${index}`] = value; });
            await _setSync(values);
            const oldCount = previous[SYNC_META_KEY]?.chunkCount || 0;
            if (oldCount > chunks.length) {
                await _removeSync(Array.from({ length: oldCount - chunks.length }, (_, i) => `${SYNC_CHUNK_PREFIX}${chunks.length + i}`));
            }
            await _setLocal({ [SYNC_UPDATED_AT_KEY]: updatedAt });
            const status = { enabled: true, updatedAt, error: '' };
            await _setSyncStatus(status);
            return status;
        } catch (error) {
            console.warn('[sync] synchronization failed:', error);
            const status = { enabled: true, updatedAt: 0, error: _quotaError(error) ? 'cloudSyncQuotaError' : 'cloudSyncGenericError' };
            await _setSyncStatus(status);
            return status;
        }
    };
    const result = _syncQueue.then(run, run);
    _syncQueue = result.then(() => undefined, () => undefined);
    return result;
}

async function _readRemoteSnapshot() {
    return (await _readCloudData()).snapshot;
}

async function _readCloudData() {
    const metaRaw = await _getSync([SYNC_META_KEY]);
    const meta = metaRaw[SYNC_META_KEY];
    if (!meta?.chunkCount || !meta.updatedAt) return { meta: null, snapshot: null, serialized: '' };
    const keys = Array.from({ length: meta.chunkCount }, (_, i) => `${SYNC_CHUNK_PREFIX}${i}`);
    const raw = await _getSync(keys);
    const serialized = keys.map(key => raw[key] || '').join('');
    try {
        const snapshot = JSON.parse(serialized);
        return { meta, snapshot: snapshot?.updatedAt === meta.updatedAt && Array.isArray(snapshot.tree) ? snapshot : null, serialized };
    } catch {
        return { meta, snapshot: null, serialized };
    }
}

async function _applySnapshot(snapshot, { backupTree = false, previousTree } = {}) {
    const tree = normalizeTree(snapshot.tree);
    const settings = mergeSettings(snapshot.settings || {});
    const savedTabs = Array.isArray(snapshot.savedTabs) ? snapshot.savedTabs : [];
    await _setLocal({
        ...(backupTree ? { [BACKUP_KEY]: normalizeTree(previousTree ?? cache.tree) } : {}),
        [STORAGE_KEY]: tree,
        [SETTINGS_KEY]: settings,
        [SAVEDTABS_KEY]: savedTabs,
        [SYNC_UPDATED_AT_KEY]: snapshot.updatedAt
    });
    cache.tree = clone(tree);
    cache.settings = { ...settings };
    cache.savedTabs = [...savedTabs];
}

function _countCloudContents(tree) {
    let folderCount = 0;
    let linkCount = 0;
    function visitFolders(nodes) {
        for (const node of nodes || []) {
            if (!node) continue;
            if (!node.__isRoot) folderCount++;
            visitLinks(node.links || []);
            visitFolders(node.children || []);
        }
    }
    function visitLinks(links) {
        for (const link of links || []) {
            if (!link) continue;
            linkCount++;
            visitLinks(link.children || []);
        }
    }
    visitFolders(tree);
    return { folderCount, linkCount };
}

export async function getCloudSyncSnapshot() {
    const { meta, snapshot, serialized } = await _readCloudData();
    const quotaBytes = chrome.storage.sync.QUOTA_BYTES || 102400;
    if (!snapshot) return { exists: false, updatedAt: null, bytesUsed: 0, quotaBytes, folderCount: 0, linkCount: 0, tree: [] };
    const tree = normalizeTree(snapshot.tree);
    const { folderCount, linkCount } = _countCloudContents(tree);
    return {
        exists: true,
        updatedAt: snapshot.updatedAt || meta.updatedAt || null,
        bytesUsed: new TextEncoder().encode(serialized).length,
        quotaBytes,
        folderCount,
        linkCount,
        tree
    };
}

export async function restoreCloudSyncSnapshot({ previousTree } = {}) {
    const snapshot = await _readRemoteSnapshot();
    if (!snapshot) throw new Error('No cloud snapshot is available.');
    await _applySnapshot(snapshot, { backupTree: true, previousTree });
    const status = { enabled: true, updatedAt: snapshot.updatedAt, error: '' };
    await _setSyncStatus(status);
    return {
        tree: normalizeTree(snapshot.tree),
        settings: mergeSettings(snapshot.settings || {}),
        savedTabs: Array.isArray(snapshot.savedTabs) ? snapshot.savedTabs : [],
        updatedAt: snapshot.updatedAt
    };
}

function _mirrorIfEnabled() {
    return cache.settings.cloudSyncEnabled
        ? syncNow()
        : _markLocalChanged();
}

async function _markLocalChanged() {
    const raw = await new Promise(resolve => chrome.storage.local.get([SYNC_UPDATED_AT_KEY], resolve));
    const updatedAt = Math.max(Date.now(), (raw[SYNC_UPDATED_AT_KEY] || 0) + 1);
    await _setLocal({ [SYNC_UPDATED_AT_KEY]: updatedAt });
}

export function getSyncStatus() {
    return new Promise(resolve => chrome.storage.local.get([SYNC_STATUS_KEY], raw => resolve(raw[SYNC_STATUS_KEY] || { enabled: false, updatedAt: 0, error: '' })));
}

export function loadBackup() {
    return new Promise((resolve) => {
        chrome.storage.local.get([BACKUP_KEY], (raw) => {
            resolve(Object.prototype.hasOwnProperty.call(raw || {}, BACKUP_KEY)
                ? normalizeTree(raw[BACKUP_KEY])
                : null);
        });
    });
}

export function getCachedTree()      { return cache.tree; }
export function getCachedSettings()  { return cache.settings; }
export function getCachedCollapsed() { return cache.collapsed; }
export function getCachedSavedTabs() { return cache.savedTabs; }

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[STORAGE_KEY]) cache.tree = normalizeTree(changes[STORAGE_KEY].newValue);
    if (changes[SETTINGS_KEY]) cache.settings = mergeSettings(changes[SETTINGS_KEY].newValue || {});
    if (changes[SAVEDTABS_KEY]) cache.savedTabs = Array.isArray(changes[SAVEDTABS_KEY].newValue) ? [...changes[SAVEDTABS_KEY].newValue] : [];
});
