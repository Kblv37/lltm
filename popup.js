import { loadAll, saveTree, saveSavedTabs, getCachedTree, getCachedSavedTabs, findDuplicateSavedSession } from './storage/storage.js';
import { applySettingsToDOM } from './core/settings.js';
import { mount, focusSearch, updateCachedTree, updateSavedTabs, showToast } from './ui/popup-ui.js';
import { prewarmFavicons, configureFavicons, loadFaviconCache } from './utils/favicon.js';
import { uid, clone } from './core/tree.js';
import { setLanguage, t, applyI18nToDOM } from './utils/i18n.js';
import { hydrateIcons } from './utils/icons.js';

document.addEventListener('DOMContentLoaded', async () => {
    hydrateIcons(document);
    const searchEl = document.getElementById('popupSearch');
    if (searchEl) searchEl.value = '';

    const { tree, settings, collapsed, savedTabs } = await loadAll();

    setLanguage(settings.language || 'ru');
    applySettingsToDOM(settings);
    configureFavicons(settings);

    loadFaviconCache();
    prewarmFavicons(tree);

    for (const id of ['saveSessionBtn', 'saveTabsBtn']) {
        const button = document.getElementById(id);
        if (button) button.style.display = settings.saveTabs ? '' : 'none';
    }

    applyI18nToDOM();
    for (const [id, key] of [['savePageBtn', 'savePageTitle'], ['saveSessionBtn', 'saveSession'], ['saveTabsBtn', 'savedSessions'], ['expandAllBtn', 'collapseAll'], ['openOptions', 'settings']]) {
        const button = document.getElementById(id);
        if (!button) continue;
        button.title = t(key);
        button.setAttribute('aria-label', button.title);
    }
    const searchPlaceholder = document.getElementById('popupSearch');
    if (searchPlaceholder) searchPlaceholder.placeholder = t('search');

    const treeEl = document.getElementById('tree');

    let isSavingPage = false;
    async function handleSavePage(targetFolderId, customTitle, targetLinkId) {
        if (isSavingPage) return false;
        isSavingPage = true;
        try {
            let tab;
            try {
                const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
                tab = tabs[0];
            } catch { showToast(t('noTabAccess')); return false; }

            if (!tab?.url) { showToast(t('noTabUrl')); return false; }

            const newLink = { id: uid(), title: customTitle || tab.title || tab.url, url: tab.url, description: '' };
            const updatedTree = clone(getCachedTree());

            if (targetLinkId) {
                (function insertAsChild(nodes) {
                    for (const n of nodes) {
                        if (!n) continue;
                        for (const l of (n.links || [])) {
                            if (l.id === targetLinkId) {
                                l.children = l.children || [];
                                l.children.push(newLink);
                                return true;
                            }
                            if (l.children && insertAsChild([{ links: l.children, children: [] }])) return true;
                        }
                        if (insertAsChild(n.children || [])) return true;
                    }
                    return false;
                })(updatedTree);
            } else if (targetFolderId) {
                (function insertLink(nodes) {
                    for (const n of nodes) {
                        if (!n) continue;
                        if (n.id === targetFolderId) { (n.links = n.links || []).push(newLink); return true; }
                        if (insertLink(n.children || [])) return true;
                    }
                    return false;
                })(updatedTree);
            } else {
                if (!updatedTree.length) {
                    const folderTitle = t('savedPagesFolder');
                    if (folderTitle.trim().toUpperCase() === '__ROOT__') {
                        showToast(t('reservedRootFolderName'));
                        return false;
                    }
                    updatedTree.push({ id: uid(), type: 'folder', title: folderTitle, children: [], links: [newLink] });
                } else {
                    (updatedTree[0].links = updatedTree[0].links || []).push(newLink);
                }
            }

            await saveTree(updatedTree);
            updateCachedTree(updatedTree);
            prewarmFavicons(updatedTree);
            return true;
        } finally {
            isSavingPage = false;
        }
    }

    async function handleSaveTabs(sessionName) {
        if (!settings.saveTabs) { showToast(t('tabsDisabled')); return; }
        let tabs;
        try { tabs = await chrome.tabs.query({ currentWindow: true }); }
        catch { showToast(t('noTabAccess')); return; }

        const validTabs = tabs.filter(t2 => t2.url && !t2.url.startsWith('chrome://') && !t2.url.startsWith('about:'));
        if (!validTabs.length) { showToast(t('noSaveableTabs')); return; }

        const session = {
            id:    uid(),
            date:  new Date().toLocaleString(),
            title: sessionName?.trim() || t('sessionDefault', new Date().toLocaleString()),
            tabs:  validTabs.map(t2 => ({ id: uid(), title: t2.title || t2.url, url: t2.url }))
        };

        const updated = [session, ...getCachedSavedTabs()];
        if (findDuplicateSavedSession(session, getCachedSavedTabs())) {
            showToast(t('duplicateSession'));
            return null;
        }
        await saveSavedTabs(updated);
        showToast(t('tabsSaved', validTabs.length));
        return updated;
    }

    mount(treeEl, {
        tree,
        settings,
        collapsed: new Set(collapsed),
        savedTabs,
        onSavePage: handleSavePage,
        onSaveTabs: handleSaveTabs,
        onRestoreSession: session => {
            if (!confirm(t('tabsRestore', session.tabs.length))) return;
            session.tabs.forEach(tab => {
                try { chrome.tabs.create({ url: tab.url }); } catch { window.open(tab.url, '_blank'); }
            });
        },
        onDeleteSession: async sessionId => {
            const updated = getCachedSavedTabs().filter(session => session.id !== sessionId);
            await saveSavedTabs(updated);
            return updated;
        }
    });

    chrome.storage.onChanged.addListener((changes, areaName) => {
        if (areaName === 'local' && changes.savedTabs) updateSavedTabs(changes.savedTabs.newValue || []);
    });

    focusSearch();
});
