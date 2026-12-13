chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'open-search-popup') return;
    try { await chrome.action.openPopup(); } catch {}
});

const SYNC_META_KEY = 'lltm_sync_meta';
const SYNC_UPDATED_AT_KEY = 'lltm_sync_updatedAt';
const SYNC_STATUS_KEY = 'lltm_sync_status';
const SYNC_CHUNK_PREFIX = 'lltm_sync_chunk_';

async function applyNewerSyncedData() {
    try {
        const [{ [SYNC_META_KEY]: meta }, local] = await Promise.all([
            chrome.storage.sync.get([SYNC_META_KEY]),
            chrome.storage.local.get([SYNC_UPDATED_AT_KEY, 'linkTree'])
        ]);
        if (!meta?.updatedAt || !meta.chunkCount || meta.updatedAt <= (local[SYNC_UPDATED_AT_KEY] || 0)) return;
        const keys = Array.from({ length: meta.chunkCount }, (_, index) => `${SYNC_CHUNK_PREFIX}${index}`);
        const chunks = await chrome.storage.sync.get(keys);
        const snapshot = JSON.parse(keys.map(key => chunks[key] || '').join(''));
        if (!snapshot || snapshot.updatedAt !== meta.updatedAt) return;
        await chrome.storage.local.set({
            linkTree_backup: Array.isArray(local.linkTree) ? local.linkTree : [],
            linkTree: Array.isArray(snapshot.tree) ? snapshot.tree : [],
            appSettings: snapshot.settings || {},
            savedTabs: Array.isArray(snapshot.savedTabs) ? snapshot.savedTabs : [],
            [SYNC_UPDATED_AT_KEY]: snapshot.updatedAt,
            [SYNC_STATUS_KEY]: { enabled: true, updatedAt: snapshot.updatedAt, error: '' }
        });
    } catch (error) {
        console.warn('[sync] incoming sync update failed:', error);
        try {
            await chrome.storage.local.set({ [SYNC_STATUS_KEY]: { enabled: true, updatedAt: 0, error: 'cloudSyncGenericError' } });
        } catch {}
    }
}

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'sync' && changes[SYNC_META_KEY]) applyNewerSyncedData();
});

chrome.runtime.onStartup.addListener(applyNewerSyncedData);
chrome.runtime.onInstalled.addListener(applyNewerSyncedData);
