import { loadAll, saveTree, saveSettings, loadBackup, saveSavedTabs, getCachedSavedTabs, removeDuplicateSavedSessions, syncNow, getSyncStatus, getCloudSyncSnapshot, restoreCloudSyncSnapshot } from './storage/storage.js';
import { applySettingsToDOM, mergeSettings } from './core/settings.js';
import { normalizeTree, clone, removeEmptyFolders, hasReservedRegularFolderName } from './core/tree.js';
import { mount, renderTree, setUnsaved, setupAutosave, getCurrentTree, isUnsaved, renderSavedTabsPanel } from './ui/options-ui.js';
import { exportTreeToTxt, exportSettingsTxt, parseTxtToTree, parseSettingsTxt, exportTabSessionsTxt, exportAllData, importAllData } from './utils/export.js';
import { configureFavicons, loadFaviconCache } from './utils/favicon.js';
import { setLanguage, t, applyI18nToDOM } from './utils/i18n.js';
import { hydrateIcons } from './utils/icons.js';

(async function init() {
    const { tree, settings, savedTabs } = await loadAll();

    document.getElementById('helpBtn')?.addEventListener('click', () => {
        chrome.tabs.create({ url: 'https://lltm.jahongirdev.uz/#faq' });
    });

    setLanguage(settings.language || 'ru');
    hydrateIcons(document);

    const treePanel = document.getElementById('treePanel');
    applySettingsToDOM(settings, treePanel);
    configureFavicons(settings);
    loadFaviconCache();
    applyI18nToDOM();

    let savedTreeSnapshot = clone(tree);
    let currentSettings   = { ...settings };
    let treeSaveQueue = Promise.resolve();
    const ownTreeWriteJSON = new Set();
    let settingsSaveTimer = null;
    let settingsSaveQueue = Promise.resolve();

    function _showToast(msg) {
        let t2 = document.getElementById('toast');
        if (!t2) { t2=document.createElement('div'); t2.id='toast'; document.body.appendChild(t2); }
        t2.textContent = msg;
        t2.classList.add('show');
        setTimeout(() => t2.classList.remove('show'), 2000);
    }

    async function _persistTree(showToast = false) {
        const normalized = normalizeTree(getCurrentTree());
        const serialized = JSON.stringify(normalized);
        ownTreeWriteJSON.add(serialized);
        const write = treeSaveQueue.then(() => saveTree(normalized));
        treeSaveQueue = write.catch(() => undefined);
        try {
            await write;
        } catch (error) {
            ownTreeWriteJSON.delete(serialized);
            console.warn('[storage] tree save failed:', error);
            _showToast(t('saveFailed'));
            return false;
        }
        savedTreeSnapshot = clone(normalized);
        ownTreeWriteJSON.delete(serialized);
        const unchangedSinceWrite = JSON.stringify(normalizeTree(getCurrentTree())) === serialized;
        setUnsaved(!unchangedSinceWrite);
        if (showToast && unchangedSinceWrite) _showToast(t('saved'));
        return unchangedSinceWrite;
    }

    function _scheduleSettingsSave() {
        clearTimeout(settingsSaveTimer);
        settingsSaveTimer = setTimeout(() => {
            const snapshot = { ...currentSettings };
            const write = settingsSaveQueue.then(() => saveSettings(snapshot));
            settingsSaveQueue = write.catch(error => {
                console.warn('[storage] settings save failed:', error);
                _showToast(t('saveFailed'));
            });
        }, 400);
    }

    function _renderSyncStatus(status) {
        const el = document.getElementById('cloudSyncStatus');
        if (!el) return;
        if (!currentSettings.cloudSyncEnabled) el.textContent = t('cloudSyncOff');
        else if (status?.error) el.textContent = t('cloudSyncError', t(status.error));
        else if (status?.updatedAt) el.textContent = t('cloudSyncLastSynced', new Date(status.updatedAt).toLocaleString());
        else el.textContent = t('cloudSyncWaiting');
    }
    let cloudInspectorRequest = 0;
    async function _refreshCloudInspector() {
        const request = ++cloudInspectorRequest;
        const statusEl = document.getElementById('cloudInspectorStatus');
        if (!statusEl) return;
        try {
            const snapshot = await getCloudSyncSnapshot();
            if (request !== cloudInspectorRequest) return;
            if (!snapshot.exists) {
                statusEl.textContent = t('cloudInspectorEmpty');
            } else {
                const language = currentSettings.language || 'en';
                const kb = (snapshot.bytesUsed / 1024).toLocaleString(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
                const quotaKb = Math.round(snapshot.quotaBytes / 1024).toLocaleString(language);
                const updated = snapshot.updatedAt
                    ? new Date(snapshot.updatedAt).toLocaleString(language)
                    : t('cloudInspectorUnknownDate');
                statusEl.textContent = [
                    t('cloudInspectorFolders', snapshot.folderCount),
                    t('cloudInspectorLinks', snapshot.linkCount),
                    t('cloudInspectorSize', kb, quotaKb),
                    t('cloudInspectorUpdated', updated)
                ].join(' · ');
            }
            _renderCloudPreview(snapshot.tree);
        } catch (error) {
            console.warn('[sync] cloud inspector read failed:', error);
            if (request === cloudInspectorRequest) statusEl.textContent = t('cloudInspectorReadError');
        }
    }
    function _renderCloudPreview(tree) {
        const preview = document.getElementById('cloudContentsPreview');
        if (!preview) return;
        preview.replaceChildren();
        const rootList = document.createElement('ul');
        rootList.className = 'cloud-preview-list';
        let hasItems = false;
        function addLinks(links, parent) {
            for (const link of links || []) {
                if (!link) continue;
                hasItems = true;
                const item = document.createElement('li');
                item.className = 'cloud-preview-link';
                item.append(document.createTextNode(`↗ ${link.title || link.url || ''}`));
                if (link.url) {
                    const url = document.createElement('span');
                    url.className = 'cloud-preview-url';
                    url.textContent = link.url;
                    item.appendChild(url);
                }
                parent.appendChild(item);
                if (link.children?.length) {
                    const nested = document.createElement('ul');
                    item.appendChild(nested);
                    addLinks(link.children, nested);
                }
            }
        }
        function addFolders(nodes, parent) {
            for (const folder of nodes || []) {
                if (!folder) continue;
                const item = document.createElement('li');
                const nested = document.createElement('ul');
                if (!folder.__isRoot) {
                    hasItems = true;
                    item.className = 'cloud-preview-folder';
                    item.appendChild(document.createTextNode(`▸ ${folder.title || ''}`));
                    item.appendChild(nested);
                    parent.appendChild(item);
                } else {
                    parent.appendChild(item);
                }
                addLinks(folder.links, nested);
                addFolders(folder.children, nested);
                if (folder.__isRoot && !nested.childNodes.length) item.remove();
            }
        }
        addFolders(tree, rootList);
        if (hasItems) preview.appendChild(rootList);
        else preview.textContent = t('cloudPreviewEmpty');
    }
    getSyncStatus().then(_renderSyncStatus);
    _refreshCloudInspector();
    document.getElementById('syncNowBtn')?.addEventListener('click', async () => {
        const status = await syncNow();
        _renderSyncStatus(status);
        await _refreshCloudInspector();
    });
    document.getElementById('settingCloudSync')?.addEventListener('change', async (event) => {
        currentSettings = { ...currentSettings, cloudSyncEnabled: event.target.checked };
        await saveSettings(currentSettings);
        _renderSyncStatus(await getSyncStatus());
        await _refreshCloudInspector();
    });
    document.getElementById('pullCloudBtn')?.addEventListener('click', async () => {
        try {
            if (!(await getCloudSyncSnapshot()).exists) {
                _showToast(t('cloudInspectorEmpty'));
                return;
            }
        } catch (error) {
            console.warn('[sync] cloud snapshot check failed:', error);
            _showToast(t('cloudInspectorReadError'));
            return;
        }
        if (!confirm(t('cloudPullConfirm'))) return;
        try {
            const snapshot = await restoreCloudSyncSnapshot({ previousTree: getCurrentTree() });
            currentSettings = snapshot.settings;
            savedTreeSnapshot = clone(snapshot.tree);
            renderTree(snapshot.tree);
            setUnsaved(false);
            _applySettingsToUI(snapshot.settings);
            _refreshTabsPanel();
            _showToast(t('cloudPullSuccess'));
            await _refreshCloudInspector();
        } catch (error) {
            console.warn('[sync] manual cloud restore failed:', error);
            _showToast(t('cloudPullError'));
        }
    });
    const cloudContentsToggle = document.getElementById('cloudContentsToggle');
    cloudContentsToggle?.addEventListener('click', () => {
        const preview = document.getElementById('cloudContentsPreview');
        if (!preview) return;
        preview.hidden = !preview.hidden;
        const key = preview.hidden ? 'viewCloudContents' : 'hideCloudContents';
        const label = cloudContentsToggle.querySelector('span');
        if (label) {
            label.setAttribute('data-i18n', key);
            label.textContent = t(key);
        }
        cloudContentsToggle.setAttribute('aria-expanded', String(!preview.hidden));
    });
    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'sync') {
            _refreshCloudInspector();
            return;
        }
        if (areaName !== 'local') return;
        if (changes.lltm_sync_status) _renderSyncStatus(changes.lltm_sync_status.newValue);
        if (changes.linkTree) {
            const remoteTree = normalizeTree(changes.linkTree.newValue);
            const remoteJSON = JSON.stringify(remoteTree);
            if (ownTreeWriteJSON.has(remoteJSON)) {
                ownTreeWriteJSON.delete(remoteJSON);
            } else {
                const dirty = isUnsaved();
                const mergedTree = dirty
                    ? _mergeConcurrentTree(savedTreeSnapshot, getCurrentTree(), remoteTree)
                    : remoteTree;
                savedTreeSnapshot = clone(remoteTree);
                renderTree(mergedTree);
                setUnsaved(dirty && JSON.stringify(mergedTree) !== remoteJSON);
            }
        }
        if (changes.appSettings) {
            _applySettingsToUI(mergeSettings(changes.appSettings.newValue || {}));
            refreshAutosave();
            _refreshCloudInspector();
        }
        if (changes.savedTabs) _refreshTabsPanel();
    });

    function _mergeConcurrentTree(baseTree, localTree, remoteTree) {
        const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
        const idOf = item => item?.id ?? null;
        function mergeArray(baseValue, localValue, remoteValue) {
            const base = Array.isArray(baseValue) ? baseValue : [];
            const local = Array.isArray(localValue) ? localValue : [];
            const remote = Array.isArray(remoteValue) ? remoteValue : [];
            const output = local.map(item => clone(item));
            const indexOf = (items, id) => items.findIndex(item => idOf(item) === id);

            for (const baseItem of base) {
                const id = idOf(baseItem);
                if (id == null) continue;
                const localIndex = indexOf(output, id);
                const remoteIndex = indexOf(remote, id);
                if (remoteIndex < 0) {
                    if (localIndex >= 0 && equal(output[localIndex], baseItem)) output.splice(localIndex, 1);
                } else if (localIndex >= 0) {
                    output[localIndex] = mergeItem(baseItem, output[localIndex], remote[remoteIndex]);
                }
            }
            for (const remoteItem of remote) {
                const id = idOf(remoteItem);
                if (id != null && indexOf(base, id) < 0 && indexOf(output, id) < 0) output.push(clone(remoteItem));
            }
            return output;
        }
        function mergeItem(base, local, remote) {
            const result = clone(local);
            const keys = new Set([...Object.keys(base || {}), ...Object.keys(local || {}), ...Object.keys(remote || {})]);
            for (const key of keys) {
                if (key === 'id') continue;
                if (Array.isArray(base?.[key]) || Array.isArray(local?.[key]) || Array.isArray(remote?.[key])) {
                    result[key] = mergeArray(base?.[key], local?.[key], remote?.[key]);
                } else if (equal(local?.[key], base?.[key])) {
                    if (Object.hasOwn(remote || {}, key)) result[key] = clone(remote[key]);
                    else delete result[key];
                }
            }
            return result;
        }
        return mergeArray(baseTree, localTree, remoteTree);
    }

    function _applySettingsToUI(s) {
        currentSettings = s;
        setLanguage(s.language || 'en');
        applyI18nToDOM();
        getSyncStatus().then(_renderSyncStatus);
        _refreshCloudInspector();
        applySettingsToDOM(currentSettings, treePanel);
        configureFavicons(currentSettings);

        const sync = (id, val) => { const el = document.getElementById(id); if (el) el.checked = val; };
        sync('settingCompact',  !!s.compactMode);
        sync('settingAutosave', !!s.autosave);
        sync('settingKeepPopupOpenAfterSave', !!s.keepPopupOpenAfterSave);
        sync('settingFavicons', s.showFavicons !== false);
        sync('settingSaveTabs', !!s.saveTabs);
        sync('settingCloudSync', !!s.cloudSyncEnabled);
        sync('settingLayout',   s.layoutCorrection !== false);
        _updateSessionsVisibility(!!s.saveTabs);

        const themeEl = document.getElementById('settingTheme');
        if (themeEl) themeEl.value = s.theme || 'light';
        const langEl = document.getElementById('settingLang');
        if (langEl) langEl.value = s.language || 'en';
        const scaleValEl = document.getElementById('settingScaleVal');
        if (scaleValEl) scaleValEl.textContent = `${s.uiScale ?? 100}%`;
        const optScaleValEl = document.getElementById('settingOptionsScaleVal');
        if (optScaleValEl) optScaleValEl.textContent = `${s.optionsScale ?? 115}%`;
    }

    async function handleSave() { await _persistTree(true); }

    function refreshAutosave() {
        setupAutosave(currentSettings.autosave, () => _persistTree(false));
    }
    refreshAutosave();

    function _updateSessionsVisibility(saveTabs) {
        const section = document.getElementById('savedTabsSection');
        if (section) section.style.display = saveTabs ? '' : 'none';
    }
    _updateSessionsVisibility(currentSettings.saveTabs);

    function _refreshTabsPanel() {
        const sessions = getCachedSavedTabs();
        renderSavedTabsPanel(
            sessions,
            (session) => {
                if (!confirm(t('tabsRestore', session.tabs.length))) return;
                session.tabs.forEach(tab => {
                    try { chrome.tabs.create({ url: tab.url }); } catch { window.open(tab.url, '_blank'); }
                });
            },
            async (sessionId) => {
                const updated = getCachedSavedTabs().filter(s => s.id !== sessionId);
                await saveSavedTabs(updated);
                _refreshTabsPanel();
            },
            () => exportTabSessionsTxt(getCachedSavedTabs())
        );
    }
    _refreshTabsPanel();

    document.getElementById('importSessionsFile')?.addEventListener('change', e => {
        const file = e.target.files?.[0]; if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
            try {
                const sessions = _parseSessionsTxt(reader.result);
                if (!sessions || sessions.length === 0) { alert(t('fileNoData')); return; }
                const existing = getCachedSavedTabs();
                const { unique, duplicates } = removeDuplicateSavedSessions(sessions, existing);
                if (!unique.length) { _showToast(t('duplicateSession')); return; }
                const merged = [...unique, ...existing];
                await saveSavedTabs(merged);
                _refreshTabsPanel();
                _showToast(duplicates.length ? t('duplicateSession') : t('settingsImported'));
            } catch { alert(t('fileError')); }
        };
        reader.readAsText(file);
        e.target.value = '';
    });

    function _parseSessionsTxt(text) {
        const sessions = [];
        let current = null;
        for (const line of text.split('\n')) {
            const trimmed = line.trim();
            if (trimmed.startsWith('[Session]')) {
                if (current && current.tabs.length > 0) sessions.push(current);
                current = { id: (crypto.randomUUID?.() ?? ('s-' + Date.now() + Math.random())), title: trimmed.slice(9).trim(), date: '', tabs: [] };
            } else if (trimmed.startsWith('Date:') && current) {
                current.date = trimmed.slice(5).trim();
            } else if (trimmed.startsWith('Tab:') && current) {
                current.tabs.push({ id: (crypto.randomUUID?.() ?? ('t-' + Date.now() + Math.random())), title: trimmed.slice(4).trim(), url: '' });
            } else if (trimmed.startsWith('URL:') && current && current.tabs.length > 0) {
                current.tabs[current.tabs.length - 1].url = trimmed.slice(4).trim();
            }
        }
        if (current && current.tabs.length > 0) sessions.push(current);
        return sessions;
    }

    const treeEl = document.getElementById('tree');
    mount(treeEl, {
        tree,
        settings: currentSettings,

        onSave: handleSave,
        onValidationError: _showToast,

        onCancel: () => {
            if (!isUnsaved()) return;
            if (!confirm(t('discardConfirm'))) return;
            renderTree(clone(savedTreeSnapshot));
            setUnsaved(false);
        },

        onExport: () => exportTreeToTxt(getCurrentTree(), () => alert(t('noExport'))),

        onImport: (file) => {
            const reader = new FileReader();
            reader.onload = () => {
                try {
                    const imported = parseTxtToTree(reader.result);
                    if (!imported || imported.length === 0) { alert(t('fileNoData')); return; }
                    if (hasReservedRegularFolderName(imported)) { _showToast(t('reservedRootFolderName')); return; }
                    renderTree(imported);
                    setUnsaved(true);
                } catch { alert(t('fileError')); }
            };
            reader.readAsText(file);
        },

        onClean: () => {
            const cleaned = removeEmptyFolders(getCurrentTree());
            renderTree(cleaned);
            setUnsaved(true);
        },

        onUndo: async () => {
            const backup = await loadBackup();
            if (backup === null) { alert(t('noBackup')); return; }
            if (!confirm(t('restoreConfirm'))) return;
            renderTree(clone(backup));
            setUnsaved(true);
        },

        onSettingChange: async (key, value) => {
            currentSettings = { ...currentSettings, [key]: value };
            if (key === 'language') {
                setLanguage(value);
                applyI18nToDOM();
                renderTree(getCurrentTree());
                _refreshTabsPanel();
            }
            if (key === 'saveTabs') {
                _updateSessionsVisibility(value);
            }
            applySettingsToDOM(currentSettings, treePanel);
            configureFavicons(currentSettings);
            _scheduleSettingsSave();
            if (key === 'autosave') refreshAutosave();
            if (key === 'uiScale') {
                const el = document.getElementById('settingScaleVal');
                if (el) el.textContent = `${value}%`;
            }
            if (key === 'optionsScale') {
                const el = document.getElementById('settingOptionsScaleVal');
                if (el) el.textContent = `${value}%`;
                applySettingsToDOM(currentSettings, treePanel);
            }
        },

        onExportSettings: () => exportSettingsTxt(currentSettings),

        onImportSettings: (file) => {
            const reader = new FileReader();
            reader.onload = async () => {
                try {
                    const s = parseSettingsTxt(reader.result);
                    _applySettingsToUI(s);
                    await saveSettings(currentSettings);
                    refreshAutosave();
                    _showToast(t('settingsImported'));
                } catch (err) { alert(t('settingsError') + err.message); }
            };
            reader.readAsText(file);
        }
    });

    window.addEventListener('keydown', e => {
        if (e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); handleSave(); }
        else if (e.key === 'Escape' && isUnsaved()) document.getElementById('cancelBtn')?.click();
    });

    window.addEventListener('beforeunload', e => {
        if (isUnsaved()) { e.preventDefault(); e.returnValue = ''; }
    });

    document.getElementById('exportAll')?.addEventListener('click', () => {
        exportAllData(getCurrentTree(), currentSettings, getCachedSavedTabs());
    });

    document.getElementById('importAll')?.addEventListener('change', e => {
        const file = e.target.files?.[0]; if (!file) return;
        const reader = new FileReader();
        reader.onload = async () => {
            try {
                const result = importAllData(reader.result);
                if (result.tree && result.tree.length > 0) {
                    renderTree(result.tree);
                    setUnsaved(true);
                }
                if (result.settings) {
                    _applySettingsToUI(result.settings);
                    await saveSettings(currentSettings);
                    refreshAutosave();
                }
                if (result.sessions && result.sessions.length > 0) {
                    await saveSavedTabs(result.sessions);
                    _refreshTabsPanel();
                }
                _showToast(t('settingsImported'));
            } catch (err) { alert(t('settingsError') + err.message); }
        };
        reader.readAsText(file);
        e.target.value = '';
    });
})();
