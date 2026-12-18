
import { safeArray, rootFirstNodes, countLinks, findParentAndIndex, findLinkParent } from '../core/tree.js';
import { getFaviconUrl } from '../utils/favicon.js';
import { debounce } from '../utils/debounce.js';
import { t, getLanguage } from '../utils/i18n.js';
import { saveCollapsed, saveTree, getCachedTree } from '../storage/storage.js';
import { createIcon } from '../utils/icons.js';

const IC = { folder: "folder", openAll: "external-link", copy: "copy", check: "check", back: "arrow-left", link: "link-2", home: "home" };

let _mounted          = false;
let _treeEl           = null;
let _searchEl         = null;
let _descPanel        = null;
let _collapsed        = new Set();
let _cachedTree       = [];
let _query            = '';
let _layoutCorrection = true;
let _onSavePage       = null;
let _keepPopupOpenAfterSave = false;
let _onSaveTabs       = null;
let _onRestoreSession = null;
let _onDeleteSession  = null;
let _savedTabs        = [];
let _navIndex         = -1;
let _navItems         = [];
let _navActive        = false;
let _descTimer        = null;
let _dragData         = null;
const _copyFeedbackTimers = new WeakMap();
const _saveCollapsedD = debounce((ids) => saveCollapsed(ids), 500);

export function showToast(message, durationMs = 3000) {
  if (!message) return;
  let toast = document.getElementById('lltm-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'lltm-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  if (toast._hideTimer) clearTimeout(toast._hideTimer);
  toast.classList.remove('show');
  toast.offsetWidth;
  toast.classList.add('show');
  toast._hideTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, durationMs);
}

export function mount(container, state) {
  const toggleAllBtn = document.getElementById('expandAllBtn');
  if (toggleAllBtn) {
    const newBtn = toggleAllBtn.cloneNode(true);
    toggleAllBtn.parentNode.replaceChild(newBtn, toggleAllBtn);
    newBtn.addEventListener('click', _handleToggleAll);
  }

  if (_mounted) {
    _cachedTree       = state.tree;
    _collapsed        = state.collapsed instanceof Set ? state.collapsed : new Set(state.collapsed);
    _layoutCorrection = (state.settings || {}).layoutCorrection !== false;
    _onSavePage       = state.onSavePage;
    _keepPopupOpenAfterSave = !!(state.settings || {}).keepPopupOpenAfterSave;
    _onSaveTabs       = state.onSaveTabs;
    _onRestoreSession = state.onRestoreSession;
    _onDeleteSession  = state.onDeleteSession;
    _savedTabs        = safeArray(state.savedTabs);
    _doRender();
    return;
  }
  _mounted = true;

  _treeEl           = container;
  _collapsed        = state.collapsed instanceof Set ? state.collapsed : new Set(state.collapsed);
  _cachedTree       = state.tree;
  _layoutCorrection = (state.settings || {}).layoutCorrection !== false;
  _onSavePage       = state.onSavePage;
  _keepPopupOpenAfterSave = !!(state.settings || {}).keepPopupOpenAfterSave;
  _onSaveTabs       = state.onSaveTabs;
  _onRestoreSession = state.onRestoreSession;
  _onDeleteSession  = state.onDeleteSession;
  _savedTabs        = safeArray(state.savedTabs);

  _searchEl  = document.getElementById('popupSearch');
  _descPanel = document.getElementById('descPanel');

  _treeEl.addEventListener('click', _handleTreeClick);

  document.getElementById('openOptions')?.addEventListener('click', () => {
    try { chrome.runtime.openOptionsPage(); } catch { window.open('options.html', '_blank'); }
  });
  document.getElementById('savePageBtn')?.addEventListener('click', _showSavePageUI);
  document.getElementById('saveSessionBtn')?.addEventListener('click', () => _showSaveTabsUI());
  document.getElementById('saveTabsBtn')?.addEventListener('click', _toggleSavedSessionsUI);
  document.getElementById('savedSessionsClose')?.addEventListener('click', () => {
    document.getElementById('savedSessionsOverlay').style.display = 'none';
  });
  document.getElementById('popupSaveSessionBtn')?.addEventListener('click', () => {
    document.getElementById('savedSessionsOverlay').style.display = 'none';
    _showSaveTabsUI(true);
  });

  if (_searchEl) _searchEl.addEventListener('input', () => {
    _navActive = false;
    _query = _searchEl.value.trim();
    _doRender();
  });
  if (_searchEl) _searchEl.addEventListener('focus', () => { _navActive = false; });
  if (_searchEl) _searchEl.addEventListener('pointerdown', () => { _navActive = false; });

  document.addEventListener('keydown', _handleKeydown);
  _doRender();
}

export function focusSearch() {
  _navActive = false;
  if (_searchEl) { _searchEl.focus(); _searchEl.select(); }
}

export function updateCachedTree(tree) {
  _cachedTree = tree;
  _doRender();
}

export function updateSavedTabs(sessions) {
  _savedTabs = safeArray(sessions);
  if (document.getElementById('savedSessionsOverlay')?.style.display === 'flex') _renderPopupSavedSessions();
}

export function renderTree(list, query, collapsed) {
  if (collapsed !== undefined)
    _collapsed = collapsed instanceof Set ? collapsed : new Set(collapsed);
  if (query !== undefined) _query = query;

  _treeEl.innerHTML = '';
  _resetNav();

  const nodes = rootFirstNodes((list && list.length > 0) ? list : _cachedTree);
  if (!nodes.length) { _renderEmpty(); return; }

  const frag = document.createDocumentFragment();
  for (const node of nodes) _renderNodeForPopup(node, frag);
  _treeEl.appendChild(frag);
  _updateNavItems();
  if (_navItems.length) _setNavFocus(0);
}

function _renderNodeForPopup(node, container) {
  if (node?.__isRoot || node?.title?.trim?.().toUpperCase() === '__ROOT__') {
    for (const link of safeArray(node.links)) {
      if (link && (link.url || link.title)) container.appendChild(_renderLink(link));
    }
  } else {
    _renderNode(node, container);
  }
}

function _doRender() {
  if (_descPanel) { _descPanel.style.display = 'none'; clearTimeout(_descTimer); }

  let list;
  let isDeepFlat = false;
  if (_query) {
    list = _layoutCorrection
      ? _filterTreeDeepFlatWithLayout(_cachedTree, _query)
      : _filterTreeDeepFlat(_cachedTree, _query);
    isDeepFlat = true;
  } else {
    list = rootFirstNodes(_cachedTree);
  }

  _treeEl.innerHTML = '';
  _resetNav();

  const quickSave = _isQuickSaveQuery(_query);
  if (!list.length && !quickSave) { _renderEmpty(); return; }

  const frag = document.createDocumentFragment();

  if (isDeepFlat) {
    for (let i = 0; i < list.length; i++) {
      frag.appendChild(_renderDeepResult(list[i]));
      if (quickSave && i === 0) frag.appendChild(_renderQuickSaveAction());
    }
    if (quickSave && list.length === 0) frag.appendChild(_renderQuickSaveAction());
  } else {
    for (let i = 0; i < list.length; i++) {
      _renderNodeForPopup(list[i], frag);
    }
  }

  _treeEl.appendChild(frag);
  _updateNavItems();
  if (_navItems.length) _setNavFocus(0);
}

function _isQuickSaveQuery(query) {
  if (!query) return false;
  const queryVariants = _layoutCorrection ? _getLayoutVariants(query).layoutVariants : [query.toLowerCase()];
  const triggers = ['save', 'save page', 'сохранить', 'сохр'];
  const triggerPrefixes = new Set();
  for (const trigger of triggers) {
    const variants = _layoutCorrection ? _getLayoutVariants(trigger).layoutVariants : [trigger];
    for (const variant of variants) triggerPrefixes.add(variant.toLowerCase());
  }
  return queryVariants.some(value => {
    const prefix = value.trim().toLowerCase();
    return prefix && [...triggerPrefixes].some(trigger => trigger.startsWith(prefix));
  });
}

function _renderQuickSaveAction() {
  const el = document.createElement('div');
  el.className = 'link quick-save-item';
  el.tabIndex = -1;
  el.dataset.action = 'quick-save';
  el.setAttribute('role', 'button');
  el.setAttribute('aria-label', t('quickSaveCurrentPage'));
  el.title = t('quickSaveCurrentPage');
  const icon = document.createElement('span');
  icon.className = 'link-icon';
  icon.appendChild(createIcon('save'));
  const title = document.createElement('div');
  title.className = 'link-title';
  title.textContent = t('quickSaveCurrentPage');
  el.append(icon, title);
  return el;
}

function _renderEmpty() {
  const wrap = document.createElement('div');
  wrap.className = 'empty';

  const title = document.createElement('div');
  title.className = 'empty-title';
  title.textContent = t('noLinks');

  const hint = document.createElement('div');
  hint.className = 'empty-hint';
  hint.textContent = t('noLinksHint');

  const actions = document.createElement('div');
  actions.className = 'empty-actions';

  const btn = document.createElement('button');
  btn.className = 'empty-btn';
  btn.title = t('addFolderBtn');
  btn.setAttribute('aria-label', btn.title);
  btn.appendChild(createIcon(IC.folder));
  btn.appendChild(document.createTextNode(t('addFolderBtn')));
  btn.addEventListener('click', () => {
    try { chrome.runtime.openOptionsPage(); } catch { window.open('options.html', '_blank'); }
  });

  actions.appendChild(btn);
  wrap.append(title, hint, actions);
  _treeEl.appendChild(wrap);
}

function _collectDeepMatches(tree, needle) {
  const results = [];

  function searchLinks(links, path, isRoot = false) {
    for (const link of safeArray(links)) {
      if (!link) continue;
      const title = (link.title || '').toLowerCase();
      const url = (link.url || '').toLowerCase();
      const description = (link.description || '').toLowerCase();
      const text = `${title} ${url} ${description}`;
      if (text.includes(needle)) {
        const score = title === needle ? 0
          : title.startsWith(needle) ? 1
          : title.includes(needle) ? 2
          : url.startsWith(needle) ? 3
          : url.includes(needle) ? 4
          : 5;
        results.push({ link, breadcrumb: path.slice(), score, order: results.length, isRoot });
      }
      if (Array.isArray(link.children) && link.children.length > 0) {
        searchLinks(link.children, [...path, link.title || link.url || ''], isRoot);
      }
    }
  }

  function searchNodes(nodes, path) {
    for (const node of rootFirstNodes(nodes)) {
      if (!node) continue;
      const nodePath = node.__isRoot ? path : [...path, node.title || ''];
      searchLinks(safeArray(node.links), nodePath, !!node.__isRoot);
      searchNodes(safeArray(node.children), nodePath);
    }
  }

  searchNodes(tree, []);
  return results;
}

function _filterTreeDeepFlat(tree, query) {
  if (!query || !query.trim()) return [];
  const needle = query.toLowerCase().trim();
  return _collectDeepMatches(tree, needle).sort((a, b) => Number(b.isRoot) - Number(a.isRoot) || a.score - b.score || a.order - b.order);
}

function _filterTreeDeepFlatWithLayout(tree, query) {
  if (!query || !query.trim()) return [];
  const { layoutVariants } = _getLayoutVariants(query);
  let best = [];
  for (const v of layoutVariants) {
    const r = _filterTreeDeepFlat(tree, v);
    if (r.length > best.length) best = r;
  }
  return best;
}

function _getLayoutVariants(query) {
  const RU_LOWER = 'йцукенгшщзхъфывапролджэячсмитьбюё';
  const EN_LOWER = 'qwertyuiop[]asdfghjkl;\'zxcvbnm,.`';
  const ruToEn = new Map();
  const enToRu = new Map();
  for (let i = 0; i < RU_LOWER.length; i++) {
    if (RU_LOWER[i] && EN_LOWER[i]) {
      ruToEn.set(RU_LOWER[i], EN_LOWER[i]);
      enToRu.set(EN_LOWER[i], RU_LOWER[i]);
    }
  }
  function convert(str, map) {
    return str.split('').map(c => map.get(c) || c).join('');
  }
  const lower = query.toLowerCase();
  const set = new Set([lower, convert(lower, ruToEn), convert(lower, enToRu)]);
  return { layoutVariants: [...set].filter(Boolean) };
}

function _renderDeepResult(item) {
  const { link, breadcrumb } = item;
  const el = _renderLink(link, { includeChildren: false });
  el.classList.add('deep-result');

  if (breadcrumb && breadcrumb.length > 0) {
    const crumb = document.createElement('div');
    crumb.className = 'deep-result-crumb';
    crumb.textContent = breadcrumb.join(' › ');
    const content = el.querySelector('.link-content');
    if (content) {
      content.insertBefore(crumb, content.firstChild);
    }
  }

  return el;
}

function _renderNode(node, container) {
  if (!node || node.__isRoot) return;

  const folder = document.createElement('div');
  folder.className = 'folder';
  folder.dataset.folderId = node.id;

  const row = document.createElement('div');
  row.className = 'folder-row';
  row.dataset.action = 'toggle-folder';
  row.dataset.id = node.id;
  row.setAttribute('aria-expanded', String(!_collapsed.has(node.id)));

  const fi = document.createElement('span');
  fi.className = 'folder-icon';
  fi.appendChild(createIcon(IC.folder));

  const name = document.createElement('span');
  name.className = 'fold-name';
  name.textContent = node.title || t('untitled');

  const lc = countLinks(node);
  if (lc > 0) {
    const badge = document.createElement('span');
    badge.className = 'count-badge';
    badge.textContent = lc;
    name.appendChild(badge);
  }

  row.append(fi, name);
  folder.appendChild(row);

  const wrap = document.createElement('div');
  wrap.className = 'links';
  if (_collapsed.has(node.id)) wrap.hidden = true;

  const links = node.links;
  if (links) {
    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      if (link && (link.url || link.title)) wrap.appendChild(_renderLink(link));
    }
  }

  const children = node.children;
  if (children) {
    for (let i = 0; i < children.length; i++) _renderNode(children[i], wrap);
  }

  folder.appendChild(wrap);
  _wireDrag(folder, 'folder', node.id);
  container.appendChild(folder);
}

function _renderLink(link, { includeChildren = true } = {}) {
  const el = document.createElement('div');
  el.className = 'link';
  el.tabIndex = -1;
  el.dataset.action = 'open-link';
  el.dataset.url = link.url || '';
  el.dataset.linkId = link.id;

  const favUrl = getFaviconUrl(link.url);
  if (favUrl) {
    const fav = document.createElement('img');
    fav.className = 'favicon';
    fav.src = favUrl;
    fav.alt = '';
    fav.addEventListener('error', () => fav.remove(), { once: true });
    el.appendChild(fav);
  } else {
    const li = document.createElement('span');
    li.className = 'link-icon';
    li.appendChild(createIcon(IC.link));
    el.appendChild(li);
  }

  const content = document.createElement('div');
  content.className = 'link-content';

  const titleEl = document.createElement('div');
  titleEl.className = 'link-title';
  titleEl.textContent = link.title || link.url || '—';

  const subEl = document.createElement('div');
  subEl.className = 'link-sub';
  subEl.textContent = link.url || '';

  content.append(titleEl, subEl);

  const actions = document.createElement('div');
  actions.className = 'link-actions';

  const openBtn = document.createElement('button');
  openBtn.className = 'icon-action-btn';
  openBtn.title = t('openNewTab');
  openBtn.setAttribute('aria-label', openBtn.title);
  openBtn.dataset.action = 'open-link';
  openBtn.dataset.url = link.url || '';
  openBtn.appendChild(createIcon(IC.openAll));

  const openCurBtn = document.createElement('button');
  openCurBtn.className = 'icon-action-btn';
  openCurBtn.title = t('openCurTab');
  openCurBtn.setAttribute('aria-label', openCurBtn.title);
  openCurBtn.dataset.action = 'open-current';
  openCurBtn.dataset.url = link.url || '';
  openCurBtn.appendChild(createIcon(IC.back));

  const copyBtn = document.createElement('button');
  copyBtn.className = 'icon-action-btn';
  copyBtn.title = t('copyUrl');
  copyBtn.setAttribute('aria-label', copyBtn.title);
  copyBtn.dataset.action = 'copy-url';
  copyBtn.dataset.url = link.url || '';
  copyBtn.appendChild(createIcon(IC.copy));

  actions.append(openBtn, openCurBtn, copyBtn);
  el.append(content, actions);

  if (link.description) {
    el.addEventListener('mouseenter', () => {
      clearTimeout(_descTimer);
      _descTimer = setTimeout(() => _showDesc(link), 2000);
    });
    el.addEventListener('mouseleave', () => clearTimeout(_descTimer));
  }

  _wireDrag(el, 'link', link.id);
  const item = document.createElement('div');
  item.className = 'link-tree-item';
  item.appendChild(el);
  if (includeChildren && Array.isArray(link.children) && link.children.length) {
    const children = document.createElement('div');
    children.className = 'sublinks-inline';
    for (const child of link.children) {
      if (child && (child.url || child.title)) children.appendChild(_renderLink(child));
    }
    item.appendChild(children);
  }
  return item;
}

function _showDesc(link) {
  if (!_descPanel) return;
  let label = _descPanel.querySelector('.desc-label');
  let text  = _descPanel.querySelector('.desc-text');
  if (!label) {
    label = document.createElement('div');
    label.className = 'desc-label';
    label.style.cssText = 'font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.06em;color:var(--muted);margin-bottom:3px';
    text = document.createElement('div');
    text.className = 'desc-text';
    _descPanel.append(label, text);
  }
  label.textContent = t('description');
  text.textContent  = link.description;
  _descPanel.style.display = 'block';
  clearTimeout(_descPanel._hideTimer);
  _descPanel._hideTimer = setTimeout(() => { _descPanel.style.display = 'none'; }, 5000);
}

function _showSavePageUI() {
  const overlay = document.getElementById('savePageOverlay');
  if (!overlay) return;
  let isSaving = false;

  const titleInput = document.getElementById('savePageTitleInput');
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (titleInput && tabs?.[0]) titleInput.value = tabs[0].title || tabs[0].url || '';
    titleInput?.focus();
    titleInput?.select();
  });

  const folderList = document.getElementById('savePageFolderList');
  if (!folderList) return;
  folderList.setAttribute('aria-label', t('savePageTo'));
  folderList.innerHTML = '';

  const frag = document.createDocumentFragment();

  const rootItem = document.createElement('div');
  rootItem.className = 'sp-folder-item sp-root selected';
  rootItem.tabIndex = -1;
  rootItem.dataset.folderId = '';
  const rootIcon = document.createElement('span');
  rootIcon.className = 'sp-folder-icon';
  rootIcon.appendChild(createIcon(IC.home));
  const rootLabel = document.createElement('span');
  rootLabel.textContent = t('savePageRoot');
  rootItem.append(rootIcon, rootLabel);
  frag.appendChild(rootItem);

  function addItems(nodes, depth) {
    if (!nodes) return;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n || n.__isRoot || n.title?.trim?.().toUpperCase() === '__ROOT__') continue;
      const item = document.createElement('div');
      item.className = 'sp-folder-item';
      item.tabIndex = -1;
      item.dataset.folderId = n.id;
      item.style.paddingLeft = `${12 + depth * 14}px`;
      const icon = document.createElement('span');
      icon.className = 'sp-folder-icon';
      icon.appendChild(createIcon(IC.folder));
      const lbl = document.createElement('span');
      lbl.textContent = n.title || t('untitled');
      item.append(icon, lbl);
      frag.appendChild(item);
      if (n.children && n.children.length) addItems(n.children, depth + 1);
    }
  }
  addItems(_cachedTree, 0);
  folderList.appendChild(frag);

  const subLinkSection = document.createElement('div');
  subLinkSection.style.cssText = 'border-top:1px solid var(--border);margin-top:4px;padding-top:4px';

  const subLinkLabel = document.createElement('div');
  subLinkLabel.className = 'sp-label';
  subLinkLabel.textContent = t('saveAsSubLink');
  subLinkSection.appendChild(subLinkLabel);

  const subLinkList = document.createElement('div');
  subLinkList.style.maxHeight = '100px';
  subLinkList.style.overflowY = 'auto';

  function addLinkItems(nodes) {
    for (const n of safeArray(nodes)) {
      if (!n || n.__isRoot || n.title?.trim?.().toUpperCase() === '__ROOT__') continue;
      for (const l of safeArray(n.links)) {
        if (!l || (!l.url && !l.title)) continue;
        const item = document.createElement('div');
        item.className = 'sp-folder-item';
        item.tabIndex = -1;
        item.dataset.linkId = l.id;
        const icon = document.createElement('span');
        icon.className = 'sp-folder-icon';
        icon.appendChild(createIcon(IC.link));
        const lbl = document.createElement('span');
        lbl.textContent = l.title || l.url || t('untitled');
        item.append(icon, lbl);
        subLinkList.appendChild(item);
      }
      addLinkItems(n.children);
    }
  }
  addLinkItems(_cachedTree);

  if (subLinkList.children.length > 0) {
    subLinkSection.appendChild(subLinkList);
    folderList.appendChild(subLinkSection);
  }

  folderList.onclick = (e) => {
    const item = e.target.closest('.sp-folder-item');
    if (!item) return;
    folderList.querySelector('.selected')?.classList.remove('selected');
    item.classList.add('selected');
    item.focus();
  };

  overlay.hidden = false;
  overlay.style.display = 'flex';
  overlay.setAttribute('aria-hidden', 'false');
  titleInput?.focus();
  titleInput?.select();

  const confirmBtn = document.getElementById('savePageConfirm');
  const cancelBtn  = document.getElementById('savePageCancelBtn');
  const newConfirm = confirmBtn?.cloneNode(true);
  const newCancel  = cancelBtn?.cloneNode(true);
  confirmBtn?.parentNode?.replaceChild(newConfirm, confirmBtn);
  cancelBtn?.parentNode?.replaceChild(newCancel, cancelBtn);

  const saveSelection = async () => {
    if (isSaving || overlay.hidden || overlay.style.display !== 'flex') return;
    isSaving = true;
    if (newConfirm) newConfirm.disabled = true;
    if (newCancel) newCancel.disabled = true;
    const sel = folderList.querySelector('.selected');
    const folderId = sel?.dataset.folderId || null;
    const customTitle = document.getElementById('savePageTitleInput')?.value?.trim() || null;
    const linkId = sel?.dataset.linkId || null;
    let saved = false;
    try {
      saved = await _onSavePage?.(folderId, customTitle, linkId);
      if (saved) {
        if (_searchEl) _searchEl.value = '';
        _query = '';
        _doRender();
      }
    } catch (error) {
      console.warn('[popup] page save failed:', error);
      showToast(t('saveFailed'));
    } finally {
      overlay.style.display = 'none';
      overlay.hidden = true;
      overlay.setAttribute('aria-hidden', 'true');
      isSaving = false;
      if (newConfirm) newConfirm.disabled = false;
      if (newCancel) newCancel.disabled = false;
      _navActive = false;
      if (_keepPopupOpenAfterSave) _searchEl?.focus();
      if (saved && !_keepPopupOpenAfterSave) window.close();
    }
  };
  newConfirm?.addEventListener('click', saveSelection, { once: true });

  const cancel = () => {
    if (isSaving) return;
    overlay.style.display = 'none';
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
  };
  overlay.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); cancel(); } };
  newCancel?.addEventListener('click', cancel, { once: true });
  titleInput.onkeydown = e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      if (isSaving || overlay.hidden || overlay.style.display !== 'flex') return;
      titleInput.blur();
      const first = folderList.querySelector('.selected') || folderList.querySelector('.sp-folder-item');
      folderList.querySelector('.selected')?.classList.remove('selected');
      first?.classList.add('selected');
      folderList.focus();
    }
    else if (e.key === 'Escape') { e.preventDefault(); cancel(); }
  };
  folderList.onkeydown = e => {
    if (overlay.hidden || overlay.style.display !== 'flex' || isSaving) {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); }
      return;
    }
    const items = Array.from(folderList.querySelectorAll('.sp-folder-item'));
    const focusedIndex = items.indexOf(document.activeElement);
    const selectedIndex = items.indexOf(folderList.querySelector('.selected'));
    if (e.key === 'Escape') { e.preventDefault(); cancel(); return; }
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); saveSelection(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const current = focusedIndex < 0 ? Math.max(0, selectedIndex) : focusedIndex;
      const next = Math.max(0, Math.min(items.length - 1, current + delta));
      items[next]?.focus();
      folderList.querySelector('.selected')?.classList.remove('selected');
      items[next]?.classList.add('selected');
    }
  };
}

function _showSavedSessionsUI() {
  const overlay = document.getElementById('savedSessionsOverlay');
  if (!overlay) return;
  _renderPopupSavedSessions();
  overlay.onkeydown = e => {
    if (e.key === 'Escape') { e.preventDefault(); overlay.style.display = 'none'; }
  };
  overlay.style.display = 'flex';
}

function _toggleSavedSessionsUI() {
  const overlay = document.getElementById('savedSessionsOverlay');
  if (!overlay) return;
  if (overlay.style.display === 'flex') overlay.style.display = 'none';
  else _showSavedSessionsUI();
}

function _renderPopupSavedSessions() {
  const list = document.getElementById('popupSavedSessionsList');
  if (!list) return;
  list.replaceChildren();
  if (!_savedTabs.length) {
    const empty = document.createElement('div');
    empty.className = 'popup-sessions-empty';
    empty.textContent = t('noTabSessions');
    list.appendChild(empty);
    return;
  }
  for (const session of _savedTabs) {
    const row = document.createElement('div');
    row.className = 'popup-session-item';
    const info = document.createElement('div');
    info.className = 'popup-session-info';
    const title = document.createElement('div');
    title.className = 'popup-session-title';
    title.textContent = session.title || t('tabSessionTitle', safeArray(session.tabs).length);
    const meta = document.createElement('div');
    meta.className = 'popup-session-meta';
    meta.textContent = `${session.date || ''} · ${t('tabsCount', safeArray(session.tabs).length)}`;
    info.append(title, meta);
    const actions = document.createElement('div');
    actions.className = 'popup-session-actions';
    const restore = document.createElement('button');
    restore.className = 'sp-cancel-btn';
    restore.textContent = t('restore');
    restore.title = t('restore');
    restore.setAttribute('aria-label', restore.title);
    restore.addEventListener('click', () => _onRestoreSession?.(session));
    const remove = document.createElement('button');
    remove.className = 'sp-cancel-btn popup-session-delete';
    remove.textContent = '×';
    remove.title = t('deleteSession');
    remove.setAttribute('aria-label', remove.title);
    remove.addEventListener('click', async () => {
      const updated = await _onDeleteSession?.(session.id);
      if (Array.isArray(updated)) updateSavedTabs(updated);
    });
    actions.append(restore, remove);
    row.append(info, actions);
    list.appendChild(row);
  }
}

function _showSaveTabsUI(returnToSessions = false) {
  const overlay = document.getElementById('saveTabsOverlay');
  const input = document.getElementById('saveTabsNameInput');
  if (!overlay || !input) return;
  const now = new Date();
  const pad = value => String(value).padStart(2, '0');
  const stamp = `${pad(now.getDate())}.${pad(now.getMonth() + 1)}.${now.getFullYear()} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
  input.value = t('sessionDefault', stamp);
  overlay.style.display = 'flex';
  input.focus();
  input.select();

  const confirm = document.getElementById('saveTabsConfirm');
  const cancelBtn = document.getElementById('saveTabsCancelBtn');
  const newConfirm = confirm?.cloneNode(true);
  const newCancel = cancelBtn?.cloneNode(true);
  confirm?.parentNode?.replaceChild(newConfirm, confirm);
  cancelBtn?.parentNode?.replaceChild(newCancel, cancelBtn);
  const close = () => { overlay.style.display = 'none'; };
  overlay.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
  const save = async () => {
    const name = input.value.trim();
    if (!name) { input.focus(); return; }
    close();
    const updated = await _onSaveTabs?.(name);
    if (Array.isArray(updated)) updateSavedTabs(updated);
    if (returnToSessions) _showSavedSessionsUI();
  };
  newConfirm?.addEventListener('click', save, { once: true });
  newCancel?.addEventListener('click', close, { once: true });
  input.onkeydown = e => {
    if (e.key === 'Enter') { e.preventDefault(); save(); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  };
}

function _handleTreeClick(e) {
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;
  e.stopPropagation();
  const { action, id, url } = actionEl.dataset;
  switch (action) {
    case 'toggle-folder': _toggleFolder(id); break;
    case 'quick-save':    _showSavePageUI(); break;
    case 'open-link':     _openLink(url, 'active'); break;
    case 'open-current':  _openLink(url, 'current'); break;
    case 'copy-url':      _copyUrl(url, actionEl.closest('.link')); break;
  }
}

function _toggleFolder(id) {
  const folderEl = _treeEl.querySelector(`[data-folder-id="${id}"]`);
  if (!folderEl) return;
  _setFolderCollapsed(folderEl, !_collapsed.has(id));
  _syncNavigationAfterCollapse();
  _saveCollapsedD([..._collapsed]);
}

function _setFolderCollapsed(folderEl, collapsed) {
  const id = folderEl.dataset.folderId;
  const wrap = Array.from(folderEl.children).find(child => child.classList.contains('links'));
  if (collapsed) _collapsed.add(id);
  else _collapsed.delete(id);
  if (wrap) wrap.hidden = collapsed;
  const row = folderEl.querySelector(':scope > .folder-row');
  row?.setAttribute('aria-expanded', String(!collapsed));
}

function _handleToggleAll() {
  const all = Array.from(_treeEl.querySelectorAll('[data-folder-id]'));
  if (!all.length) return;

  const anyExpanded = all.some(folder => {
    const wrap = Array.from(folder.children).find(child => child.classList.contains('links'));
    return wrap && !wrap.hidden;
  });
  for (const folder of all) _setFolderCollapsed(folder, anyExpanded);
  _syncNavigationAfterCollapse();
  _saveCollapsedD([..._collapsed]);
}

function _syncNavigationAfterCollapse() {
  const active = _navIndex >= 0 ? _navItems[_navIndex] : null;
  active?.classList.remove('kb-focused');
  _updateNavItems();
  _navIndex = _navItems.indexOf(active);
  if (_navIndex >= 0) active.classList.add('kb-focused');
}

function _openLink(url, target = 'active') {
  if (!url) return;
  if (target === 'current') {
    try {
      const update = chrome.tabs.update({ url });
      update?.catch?.(() => { window.location.href = url; });
    } catch { window.location.href = url; }
    return;
  }
  const active = target !== 'background';
  try { chrome.tabs.create({ url, active }); }
  catch { if (active) window.open(url, '_blank'); }
}

async function _copyUrl(url, row) {
  if (!url) return;
  let copied = false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      copied = true;
    } else {
      copied = _fbCopy(url);
    }
  } catch {
    copied = _fbCopy(url);
  }
  if (copied) _showCopyFeedback(row);
}

function _showCopyFeedback(row) {
  const button = row?.querySelector('.link-actions [data-action="copy-url"]');
  if (!button) return;
  clearTimeout(_copyFeedbackTimers.get(button));
  button.replaceChildren(createIcon(IC.check));
  button.classList.add('copy-success');
  button.title = t('copied');
  button.setAttribute('aria-label', button.title);
  _copyFeedbackTimers.set(button, setTimeout(() => {
    if (!button.isConnected) return;
    button.replaceChildren(createIcon(IC.copy));
    button.classList.remove('copy-success');
    button.title = t('copyUrl');
    button.setAttribute('aria-label', button.title);
    _copyFeedbackTimers.delete(button);
  }, 3000));
}

function _fbCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch {}
  ta.remove();
  return copied;
}

function _updateNavItems() {
  _navItems = Array.from(_treeEl.querySelectorAll('.link[data-link-id], .quick-save-item'))
    .filter(el => !el.closest('[hidden]') && el.getClientRects().length > 0);
}

function _setNavFocus(index) {
  if (_navItems.length === 0) { _navIndex = -1; return; }
  if (_navIndex >= 0 && _navIndex < _navItems.length)
    _navItems[_navIndex].classList.remove('kb-focused');

  if (index < 0) index = _navItems.length - 1;
  else if (index >= _navItems.length) index = 0;

  _navIndex = index;
  _navItems[_navIndex].classList.add('kb-focused');
  _navItems[_navIndex].scrollIntoView({ block: 'nearest', behavior: 'instant' });
}

function _resetNav() { _navIndex = -1; _navItems = []; }

function _handleKeydown(e) {
  if (Array.from(document.querySelectorAll('.sp-overlay')).some(overlay => overlay.style.display === 'flex')) return;
  const inSearch = document.activeElement === _searchEl;

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    _navActive = true;
    _updateNavItems();
    if (!_navItems.length) return;
    _setNavFocus(e.key === 'ArrowDown' ? _navIndex + 1 : _navIndex - 1);
    return;
  }

  if (e.key === 'Enter') {
    if (e.isComposing) return;
    if (inSearch && _searchEl && _searchEl.value.trim() !== _query) {
      _query = _searchEl.value.trim();
      _doRender();
    }
    _updateNavItems();
    if (_navIndex < 0 && _navItems.length) _setNavFocus(0);
    if (_navIndex >= 0 && _navItems[_navIndex]) {
      e.preventDefault();
      _navActive = true;
      const selected = _navItems[_navIndex];
      if (selected.classList.contains('quick-save-item')) {
        _showSavePageUI();
      } else if (e.shiftKey) {
        _openLink(_navItems[_navIndex].dataset.url, 'current');
        window.close();
      } else {
        _openLink(_navItems[_navIndex].dataset.url, 'active');
      }
    }
    return;
  }

  const copyShortcut = (e.ctrlKey || e.metaKey) && !e.altKey &&
    (e.code === 'KeyC' || e.key.toLowerCase() === 'c' || e.key.toLowerCase() === 'с');
  if (copyShortcut) {
    const activeInput = document.activeElement;
    const hasInputSelection = activeInput instanceof HTMLInputElement || activeInput instanceof HTMLTextAreaElement
      ? activeInput.selectionStart !== activeInput.selectionEnd
      : false;
    if (hasInputSelection) return;
    _updateNavItems();
    const link = _navItems[_navIndex];
    if (link?.dataset.url) {
      e.preventDefault();
      _copyUrl(link.dataset.url, link);
    }
    return;
  }

  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
    const editingSearch = inSearch && !!_searchEl.value && !_navActive;
    if (editingSearch) return;
    _updateNavItems();
    if (_navIndex < 0 && _navItems.length) _setNavFocus(0);
    const link = _navItems[_navIndex];
    if (!link?.dataset.url) return;
    e.preventDefault();
    _navActive = true;
    _openLink(link.dataset.url, e.key === 'ArrowLeft' ? 'current' : 'background');
    if (e.key === 'ArrowLeft') window.close();
    return;
  }

  if (e.altKey && e.key.toLowerCase() === 'q') { e.preventDefault(); focusSearch(); return; }

  if (e.key === 'Escape') {
    if (inSearch && _searchEl) {
      _searchEl.value = '';
      _searchEl.blur();
      _query = '';
      _doRender();
    } else {
      if (_navIndex >= 0 && _navIndex < _navItems.length)
        _navItems[_navIndex].classList.remove('kb-focused');
      _navIndex = -1;
    }
  }
}

function _wireDrag(el, type, id) {
  el.draggable = true;

  el.addEventListener('dragstart', (e) => {
    _dragData = { type, id };
    e.dataTransfer.effectAllowed = 'move';
    el.classList.add('dragging');
    if (type === 'link') e.stopPropagation();
  });

  el.addEventListener('dragend', () => {
    el.classList.remove('dragging');
    _clearDropIndicators();
  });

  el.addEventListener('dragover', (e) => {
    if (!_dragData) return;
    e.preventDefault();
    e.stopPropagation();
    _clearDropIndicators();
    const ind = document.createElement('div');
    ind.className = 'drop-indicator';
    el.parentNode.insertBefore(ind, el);
  });

  el.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    _clearDropIndicators();
    if (!_dragData || _dragData.id === id) return;
    _handleDrop(_dragData, { type, id });
    _dragData = null;
  });
}

function _clearDropIndicators() {
  const indicators = _treeEl.querySelectorAll('.drop-indicator');
  for (const ind of indicators) ind.remove();
}

function _handleDrop(src, target) {
  const tree = getCachedTree();

  if (src.type === 'folder' && target.type === 'folder') {
    const s = findParentAndIndex(tree, src.id);
    const t2 = findParentAndIndex(tree, target.id);
    if (!s || !t2) return;
    const item = s.parentArray.splice(s.index, 1)[0];
    const ni = t2.parentArray.findIndex(n => n.id === target.id);
    t2.parentArray.splice(ni < 0 ? 0 : ni, 0, item);

  } else if (src.type === 'link' && target.type === 'link') {
    const s = findLinkParent(tree, src.id);
    const t2 = findLinkParent(tree, target.id);
    if (!s || !t2) return;
    const item = s.parentNode.links.splice(s.index, 1)[0];
    const ni = t2.parentNode.links.findIndex(l => l.id === target.id);
    t2.parentNode.links.splice(ni < 0 ? 0 : ni, 0, item);

  } else if (src.type === 'link' && target.type === 'folder') {
    const s = findLinkParent(tree, src.id);
    const t2 = findParentAndIndex(tree, target.id);
    if (!s || !t2) return;
    const item = s.parentNode.links.splice(s.index, 1)[0];
    const tgtNode = t2.parentArray[t2.index];
    tgtNode.links = tgtNode.links || [];
    tgtNode.links.push(item);
  }

  saveTree(tree).then(() => {
    _cachedTree = tree;
    _doRender();
  });
}
