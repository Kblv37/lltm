import { uid, safeArray, clone, filterTree, filterTreeDeep, findParentAndIndex, findLinkParent, swap } from '../core/tree.js';
import { debounce } from '../utils/debounce.js';
import { t } from '../utils/i18n.js';
import { createIcon } from '../utils/icons.js';

const $ = id => document.getElementById(id);

const IC = { folder: "folder", up: "chevron-up", down: "chevron-down", cut: "scissors", paste: "clipboard", addF: "folder-plus", addL: "link-plus", trash: "trash", drag: "grip", restore: "rotate", addSub: "link-plus" };

function mkBtn(svgStr, title_, cls, handler) {
  const b = document.createElement('button');
  b.className = cls || 'icon-btn-sm';
  b.title = title_;
  b.setAttribute('aria-label', title_);
  b.appendChild(createIcon(svgStr));
  b.addEventListener('click', e => { e.stopPropagation(); handler(); });
  return b;
}

let _state        = null;
let _currentTree  = [];
let _currentQuery = '';
let _movingNode   = null;
let _movingLink   = null;
let _unsaved      = false;
let _autosaveTimer= null;
let _autosaveEnabled = false;
let _autosaveSaveFn = null;
let _dragData     = null;

export function mount(container, state) {
  _state       = state;
  _currentTree = state.tree;
  _wireToolbar(state);
  _wireSettings(state);
  _wireSearch();
  renderTree(_currentTree, '');
}
export function renderTree(tree, query) {
  _currentTree  = tree;
  _currentQuery = query !== undefined ? query : _currentQuery;
  const root = $('tree');
  if (!root) return;
  root.innerHTML = '';
  if (!Array.isArray(tree) || tree.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty';

    const titleEl = document.createElement('div');
    titleEl.className = 'empty-title';
    titleEl.textContent = t('treeEmpty');

    const hintEl = document.createElement('div');
    hintEl.className = 'empty-hint';
    hintEl.textContent = t('noLinksHint');

    const actionsEl = document.createElement('div');
    actionsEl.className = 'empty-actions';

    const addFolderBtn = document.createElement('button');
    addFolderBtn.className = 'empty-btn';
    addFolderBtn.title = t('addFolderBtn');
    addFolderBtn.setAttribute('aria-label', addFolderBtn.title);
    addFolderBtn.appendChild(createIcon(IC.addF));
    addFolderBtn.appendChild(document.createTextNode(t('addFolderBtn')));
    addFolderBtn.addEventListener('click', () => {
      _currentTree = safeArray(_currentTree);
      _currentTree.push({ id: uid(), type: 'folder', title: t('newFolder'), children: [], links: [] });
      setUnsaved(true);
      renderTree(_currentTree);
    });

    actionsEl.appendChild(addFolderBtn);
    emptyDiv.append(titleEl, hintEl, actionsEl);
    root.appendChild(emptyDiv);
    return;
  }
  const toRender = _currentQuery.trim() ? filterTreeDeep(tree, _currentQuery) : tree;
  const frag = document.createDocumentFragment();

  const isReservedRoot = n => n?.__isRoot || n?.title?.trim?.().toUpperCase() === '__ROOT__';
  const rootFolder = toRender.find(isReservedRoot);
  if (rootFolder && safeArray(rootFolder.links).length > 0) {
    const section = document.createElement('div');
    section.className = 'root-links-section';
    const label = document.createElement('div');
    label.className = 'root-links-label';
    label.textContent = t('rootLinks') || 'Root Links';
    section.appendChild(label);
    const linksWrap = document.createElement('div');
    linksWrap.className = 'links';
    linksWrap.style.marginLeft = '0';
    for (const link of safeArray(rootFolder.links)) linksWrap.appendChild(_createLinkRow(link, 0));
    section.appendChild(linksWrap);
    frag.appendChild(section);
  }

  for (const n of safeArray(toRender)) {
    if (isReservedRoot(n)) continue;
    _renderNode(n, frag);
  }
  root.appendChild(frag);
}

export function setUnsaved(flag) {
  _unsaved = !!flag;
  const el = $('unsavedIndicator');
  if (el) el.style.display = _unsaved ? 'inline-flex' : 'none';
  if (_unsaved) _scheduleAutosave();
  else { clearTimeout(_autosaveTimer); _autosaveTimer = null; }
}

export function setupAutosave(enabled, saveFn) {
  clearTimeout(_autosaveTimer);
  _autosaveTimer = null;
  _autosaveEnabled = !!enabled;
  _autosaveSaveFn = saveFn;
  if (_unsaved) _scheduleAutosave();
}

function _scheduleAutosave() {
  clearTimeout(_autosaveTimer);
  _autosaveTimer = null;
  if (!_autosaveEnabled || typeof _autosaveSaveFn !== 'function') return;
  _autosaveTimer = setTimeout(async () => {
    _autosaveTimer = null;
    if (!_unsaved) return;
    try { await _autosaveSaveFn(); } catch (error) { console.error('[autosave] failed:', error); }
  }, 400);
}

export function getCurrentTree() { return _currentTree; }
export function isUnsaved()      { return _unsaved; }

function _renderNode(node, container) {
  if (!node) return;
  const wrap = document.createElement('div');
  wrap.className = 'folder';
  wrap.dataset.nodeId = node.id;
  wrap.appendChild(_createNodeRow(node));
  const linksWrap = document.createElement('div');
  linksWrap.className = 'links';
  for (const link of safeArray(node.links)) linksWrap.appendChild(_createLinkRow(link, 0));
  for (const child of safeArray(node.children)) _renderNode(child, linksWrap);
  wrap.appendChild(linksWrap);
  _wireDrag(wrap, 'folder', node.id);
  container.appendChild(wrap);
}

function _createNodeRow(node) {
  const row = document.createElement('div');
  row.className = 'node-row';

  const dh = document.createElement('button');
  dh.type = 'button';
  dh.className = 'drag-handle';
  dh.title = t('dragHandle');
  dh.setAttribute('aria-label', t('dragHandle'));
  dh.appendChild(createIcon(IC.drag));

  const icon = document.createElement('span');
  icon.className = 'node-icon';
  icon.appendChild(createIcon(IC.folder));

  const title = document.createElement('input');
  title.className = 'title-input';
  title.value = node.title || '';
  title.placeholder = t('folderName');
  let lastValidTitle = title.value;
  title.addEventListener('input', () => {
    if (title.value.trim().toUpperCase() === '__ROOT__') {
      title.value = lastValidTitle;
      _state?.onValidationError?.(t('reservedRootFolderName'));
      return;
    }
    lastValidTitle = title.value;
    const loc = findParentAndIndex(_currentTree, node.id);
    if (loc) { loc.parentArray[loc.index].title = title.value; setUnsaved(true); }
  });

  const actions = document.createElement('div');
  actions.className = 'node-actions';
  actions.append(
    mkBtn(IC.paste, t('pasteHere'),    'icon-btn-sm', () => {
      const loc = findParentAndIndex(_currentTree, node.id); if (!loc) return;
      const tgt = loc.parentArray[loc.index];
      if (_movingNode) { tgt.children=safeArray(tgt.children); tgt.children.push(clone(_movingNode)); _movingNode=null; }
      else if (_movingLink) { tgt.links=safeArray(tgt.links); tgt.links.push(clone(_movingLink)); _movingLink=null; }
      setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.addF,  t('addSubfolder'), 'icon-btn-sm', () => {
      const loc = findParentAndIndex(_currentTree, node.id); if (!loc) return;
      const tgt = loc.parentArray[loc.index];
      tgt.children=safeArray(tgt.children);
      tgt.children.push({ id:uid(), type:'folder', title:t('newFolder'), children:[], links:[] });
      setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.addL,  t('addLink'),      'icon-btn-sm', () => {
      const loc = findParentAndIndex(_currentTree, node.id); if (!loc) return;
      const tgt = loc.parentArray[loc.index];
      tgt.links=safeArray(tgt.links);
      tgt.links.push({ id:uid(), title:'', url:'', description:'' });
      setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.up,    t('moveUp'),       'icon-btn-sm', () => {
      const loc = findParentAndIndex(_currentTree, node.id); if (!loc||loc.index===0) return;
      swap(loc.parentArray, loc.index, loc.index-1); setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.down,  t('moveDown'),     'icon-btn-sm', () => {
      const loc = findParentAndIndex(_currentTree, node.id); if (!loc||loc.index>=loc.parentArray.length-1) return;
      swap(loc.parentArray, loc.index, loc.index+1); setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.cut,   t('cut'),          'icon-btn-sm', () => {
      const loc = findParentAndIndex(_currentTree, node.id); if (!loc) return;
      _movingNode=clone(loc.parentArray[loc.index]); loc.parentArray.splice(loc.index,1); _movingLink=null;
      setUnsaved(true); renderTree(_currentTree);
    }),
    (() => {
      const b=document.createElement('button'); b.className='icon-btn-sm icon-btn-danger'; b.title=t('deleteFolder2');
      b.setAttribute('aria-label', b.title);
      b.appendChild(createIcon(IC.trash));
      b.addEventListener('click', e => {
        e.stopPropagation();
        if (!confirm(t('deleteFolder'))) return;
        const loc=findParentAndIndex(_currentTree,node.id); if(!loc) return;
        loc.parentArray.splice(loc.index,1); setUnsaved(true); renderTree(_currentTree);
      });
      return b;
    })()
  );

  row.append(dh, icon, title, actions);
  return row;
}

function _isValidUrl(v) { try { new URL(v); return true; } catch { return false; } }

function _findLinkInTree(tree, linkId) {
  function searchLinks(links) {
    if (!Array.isArray(links)) return null;
    for (let i = 0; i < links.length; i++) {
      if (links[i]?.id === linkId) return { parentArray: links, index: i };
      const inChildren = searchLinks(links[i]?.children);
      if (inChildren) return inChildren;
    }
    return null;
  }
  function searchNodes(nodes) {
    if (!Array.isArray(nodes)) return null;
    for (const n of nodes) {
      if (!n) continue;
      const inLinks = searchLinks(n.links);
      if (inLinks) return inLinks;
      const inChildren = searchNodes(n.children);
      if (inChildren) return inChildren;
    }
    return null;
  }
  return searchNodes(tree);
}

function _createLinkRow(link, depth = 0) {
  const row = document.createElement('div');
  row.className = 'link-row';
  row.dataset.linkId = link.id;
  if (depth > 0) row.style.marginLeft = `${depth * 20}px`;

  const dh = document.createElement('button');
  dh.type = 'button';
  dh.className = 'drag-handle';
  dh.title = t('dragHandle');
  dh.setAttribute('aria-label', t('dragHandle'));
  dh.appendChild(createIcon(IC.drag));

  const fields = document.createElement('div');
  fields.className = 'link-fields';

  const ti = document.createElement('input');
  ti.className = 'link-title';
  ti.placeholder = t('titlePlaceholder');
  ti.value = link.title || '';
  ti.addEventListener('input', () => { link.title=ti.value; setUnsaved(true); });

  const ui = document.createElement('input');
  ui.className = 'link-url';
  ui.placeholder = t('urlPlaceholder');
  ui.value = link.url || '';
  ui.classList.toggle('invalid', !!link.url && !_isValidUrl(link.url));
  ui.addEventListener('input', () => {
    link.url=ui.value; ui.classList.toggle('invalid', !!ui.value && !_isValidUrl(ui.value)); setUnsaved(true);
  });

  const di = document.createElement('input');
  di.className = 'link-desc';
  di.placeholder = t('descPlaceholder');
  di.value = link.description || '';
  di.addEventListener('input', () => { link.description=di.value; setUnsaved(true); });

  fields.append(ti, ui, di);

  const actions = document.createElement('div');
  actions.className = 'link-row-actions';

  const addSubBtn = document.createElement('button');
  addSubBtn.className = 'icon-btn-sm';
  addSubBtn.title = t('addSubLink');
  addSubBtn.setAttribute('aria-label', addSubBtn.title);
  addSubBtn.appendChild(createIcon(IC.addSub));
  addSubBtn.addEventListener('click', e => {
    e.stopPropagation();
    link.children = safeArray(link.children);
    link.children.push({ id: uid(), title: '', url: '', description: '' });
    setUnsaved(true);
    renderTree(_currentTree);
  });

  actions.append(
    addSubBtn,
    mkBtn(IC.up,    t('moveUp'),   'icon-btn-sm', () => {
      const p = _findLinkInTree(_currentTree, link.id); if(!p||p.index===0) return;
      swap(p.parentArray, p.index, p.index-1); setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.down,  t('moveDown'), 'icon-btn-sm', () => {
      const p = _findLinkInTree(_currentTree, link.id); if(!p||p.index>=p.parentArray.length-1) return;
      swap(p.parentArray, p.index, p.index+1); setUnsaved(true); renderTree(_currentTree);
    }),
    mkBtn(IC.cut,   t('cut'),      'icon-btn-sm', () => {
      const p = _findLinkInTree(_currentTree, link.id); if(!p) return;
      _movingLink=clone(p.parentArray[p.index]); p.parentArray.splice(p.index,1); _movingNode=null;
      setUnsaved(true); renderTree(_currentTree);
    }),
    (() => {
      const b=document.createElement('button'); b.className='icon-btn-sm icon-btn-danger'; b.title=t('deleteLink');
      b.setAttribute('aria-label', b.title);
      b.appendChild(createIcon(IC.trash));
      b.addEventListener('click', e => {
        e.stopPropagation();
        const p = _findLinkInTree(_currentTree, link.id); if(!p) return;
        p.parentArray.splice(p.index,1); setUnsaved(true); renderTree(_currentTree);
      });
      return b;
    })()
  );

  row.append(dh, fields, actions);
  if (depth === 0) _wireDrag(row, 'link', link.id);

  const container = document.createElement('div');
  container.className = 'link-row-container';
  container.appendChild(row);

  if (Array.isArray(link.children) && link.children.length > 0) {
    const childWrap = document.createElement('div');
    childWrap.className = 'link-children-wrap';
    for (const child of link.children) {
      childWrap.appendChild(_createLinkRow(child, depth + 1));
    }
    container.appendChild(childWrap);
  }

  return container;
}

function _clearDropLines() {
  const lines = document.querySelectorAll('.drop-line');
  for (const line of lines) line.remove();
}

function _wireDrag(el, type, id) {
  const handle = el.querySelector('.drag-handle');
  if (handle) handle.draggable = true;
  handle?.addEventListener('dragstart', e => {
    _dragData = { type, id };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', `${type}:${id}`);
    el.classList.add('dragging');
    e.stopPropagation();
  });
  handle?.addEventListener('dragend', e => {
    el.classList.remove('dragging');
    _clearDropLines();
    e.stopPropagation();
  });
  el.addEventListener('dragover', e => {
    if (!_dragData) return;
    e.preventDefault();
    e.stopPropagation();
    _clearDropLines();
    const line = document.createElement('div');
    line.className = 'drop-line';
    el.parentNode.insertBefore(line, el);
  });
  el.addEventListener('drop', e => {
    e.preventDefault();
    e.stopPropagation();
    _clearDropLines();
    if (!_dragData || _dragData.id === id) { _dragData = null; return; }
    _applyDrop(_dragData, { type, id });
    _dragData = null;
  });
}

function _applyDrop(src, target) {
  if (src.type === 'folder' && target.type === 'folder') {
    const source = findParentAndIndex(_currentTree, src.id);
    const destination = findParentAndIndex(_currentTree, target.id);
    if (!source || !destination) return;
    const item = source.parentArray[source.index];
    const containsTarget = (folders, targetId) => folders.some(folder =>
      folder?.id === targetId || containsTarget(safeArray(folder?.children), targetId));
    if (containsTarget([item], target.id)) return;
    source.parentArray.splice(source.index, 1);
    const targetLocation = findParentAndIndex(_currentTree, target.id);
    if (!targetLocation) return;
    const targetIndex = targetLocation.parentArray.findIndex(folder => folder.id === target.id);
    targetLocation.parentArray.splice(targetIndex, 0, item);
  } else if (src.type === 'link' && target.type === 'link') {
    const source = _findLinkInTree(_currentTree, src.id);
    const destination = _findLinkInTree(_currentTree, target.id);
    if (!source || !destination) return;
    const item = source.parentArray[source.index];
    const containsTarget = (links, targetId) => links.some(link =>
      link?.id === targetId || containsTarget(safeArray(link?.children), targetId));
    if (containsTarget([item], target.id)) return;
    source.parentArray.splice(source.index, 1);
    const targetLocation = _findLinkInTree(_currentTree, target.id);
    if (!targetLocation) return;
    const targetIndex = targetLocation.parentArray.findIndex(link => link.id === target.id);
    targetLocation.parentArray.splice(targetIndex, 0, item);
  } else if (src.type === 'link' && target.type === 'folder') {
    const source = _findLinkInTree(_currentTree, src.id);
    const destination = findParentAndIndex(_currentTree, target.id);
    if (!source || !destination) return;
    const [item] = source.parentArray.splice(source.index, 1);
    const folder = destination.parentArray[destination.index];
    folder.links = safeArray(folder.links);
    folder.links.push(item);
  } else {
    return;
  }
  setUnsaved(true);
  renderTree(_currentTree);
}

function _wireToolbar(state) {
  $('addRoot')?.addEventListener('click', () => {
    _currentTree = safeArray(_currentTree);
    _currentTree.push({
      id: uid(),
      type: 'folder',
      title: t('newFolder'),
      children: [],
      links: []
    });
    setUnsaved(true);
    renderTree(_currentTree);
  });

  $('addRootLink')?.addEventListener('click', () => {
    _currentTree = safeArray(_currentTree);
    let rootFolder = _currentTree.find(n => n.__isRoot);
    if (!rootFolder) {
      rootFolder = {
        id: uid(),
        type: 'folder',
        title: '__ROOT__',
        __isRoot: true,
        children: [],
        links: []
      };
      _currentTree.unshift(rootFolder);
    }
    rootFolder.links = safeArray(rootFolder.links);
    rootFolder.links.push({
      id: uid(),
      title: '',
      url: '',
      description: ''
    });
    setUnsaved(true);
    renderTree(_currentTree);
  });

  $('saveBtn')?.addEventListener('click', () => state.onSave());
  $('cancelBtn')?.addEventListener('click', () => state.onCancel());
  $('exportBtn')?.addEventListener('click', () => state.onExport());
  $('importFile')?.addEventListener('change', e => {
    const f = e.target.files?.[0];
    if (!f) return;
    state.onImport(f);
    $('importFile').value = '';
  });
  $('cleanBtn')?.addEventListener('click', () => state.onClean());
  $('undoBtn')?.addEventListener('click', () => state.onUndo());
}

function _wireSettings(state) {
  const treePanel = $('treePanel');
  const s = state.settings;

  const syncCheckbox = (id, val) => {
    const el = $(id);
    if (el) el.checked = val;
  };
  syncCheckbox('settingCompact', !!s.compactMode);
  syncCheckbox('settingAutosave', !!s.autosave);
  syncCheckbox('settingKeepPopupOpenAfterSave', !!s.keepPopupOpenAfterSave);
  syncCheckbox('settingFavicons', s.showFavicons !== false);
  syncCheckbox('settingSaveTabs', !!s.saveTabs);
  syncCheckbox('settingCloudSync', !!s.cloudSyncEnabled);
  syncCheckbox('settingLayout', s.layoutCorrection !== false);

  const themeSelect = $('settingTheme');
  if (themeSelect) {
    themeSelect.value = s.theme || 'light';
    themeSelect.addEventListener('change', e => state.onSettingChange('theme', e.target.value));
  }

  const langSelect = $('settingLang');
  if (langSelect) {
    langSelect.value = s.language || 'en';
    langSelect.addEventListener('change', e => state.onSettingChange('language', e.target.value));
  }

  const scaleValEl = $('settingScaleVal');
  let _popupScale = s.uiScale ?? 100;
  if (scaleValEl) scaleValEl.textContent = `${_popupScale}%`;

  $('scalePopupDec')?.addEventListener('click', () => {
    _popupScale = Math.max(80, _popupScale - 5);
    if (scaleValEl) scaleValEl.textContent = `${_popupScale}%`;
    state.onSettingChange('uiScale', _popupScale);
  });
  $('scalePopupInc')?.addEventListener('click', () => {
    _popupScale = Math.min(160, _popupScale + 5);
    if (scaleValEl) scaleValEl.textContent = `${_popupScale}%`;
    state.onSettingChange('uiScale', _popupScale);
  });

  const optScaleValEl = $('settingOptionsScaleVal');
  let _optScale = s.optionsScale ?? 115;
  if (optScaleValEl) optScaleValEl.textContent = `${_optScale}%`;

  $('scaleOptDec')?.addEventListener('click', () => {
    _optScale = Math.max(80, _optScale - 5);
    if (optScaleValEl) optScaleValEl.textContent = `${_optScale}%`;
    state.onSettingChange('optionsScale', _optScale);
  });
  $('scaleOptInc')?.addEventListener('click', () => {
    _optScale = Math.min(160, _optScale + 5);
    if (optScaleValEl) optScaleValEl.textContent = `${_optScale}%`;
    state.onSettingChange('optionsScale', _optScale);
  });

  $('settingCompact')?.addEventListener('change', e => state.onSettingChange('compactMode', e.target.checked));
  $('settingAutosave')?.addEventListener('change', e => state.onSettingChange('autosave', e.target.checked));
  $('settingKeepPopupOpenAfterSave')?.addEventListener('change', e => state.onSettingChange('keepPopupOpenAfterSave', e.target.checked));
  $('settingFavicons')?.addEventListener('change', e => state.onSettingChange('showFavicons', e.target.checked));
  $('settingSaveTabs')?.addEventListener('change', e => state.onSettingChange('saveTabs', e.target.checked));
  $('settingLayout')?.addEventListener('change', e => state.onSettingChange('layoutCorrection', e.target.checked));

  $('exportSettings')?.addEventListener('click', () => state.onExportSettings?.());
  $('importSettings')?.addEventListener('change', e => {
    const f = e.target.files?.[0];
    if (!f) return;
    state.onImportSettings?.(f);
    $('importSettings').value = '';
  });
}

function _wireSearch() {
  $('search')?.addEventListener('input', debounce(() => {
    _currentQuery = $('search').value.trim();
    renderTree(_currentTree);
  }, 200));

  $('clearSearch')?.addEventListener('click', () => {
    const searchEl = $('search');
    if (searchEl) searchEl.value = '';
    _currentQuery = '';
    renderTree(_currentTree);
  });
}

export function renderSavedTabsPanel(sessions, onRestore, onDelete, onExport) {
  const panel = $('savedTabsPanel');
  if (!panel) return;
  panel.innerHTML = '';

  if (!sessions || sessions.length === 0) {
    panel.innerHTML = `<div class="empty" style="padding:16px">${t('noTabSessions')}</div>`;
    return;
  }

  for (const session of sessions) {
    const item = document.createElement('div');
    item.className = 'tab-session-item';

    const header = document.createElement('div');
    header.className = 'tab-session-header';

    const title = document.createElement('span');
    title.className = 'tab-session-title';
    title.textContent = session.title || t('tabSessionTitle', session.tabs.length);

    const date = document.createElement('span');
    date.className = 'tab-session-date';
    date.textContent = `${session.date} · ${t('tabsCount', session.tabs.length)}`;

    const btns = document.createElement('div');
    btns.className = 'tab-session-btns';

    const restoreBtn = document.createElement('button');
    restoreBtn.className = 'btn btn-sm';
    restoreBtn.textContent = t('restore');
    restoreBtn.title = t('restore');
    restoreBtn.setAttribute('aria-label', restoreBtn.title);
    restoreBtn.addEventListener('click', () => onRestore(session));

    const delBtn = document.createElement('button');
    delBtn.className = 'btn btn-sm btn-danger-sm';
    delBtn.textContent = '×';
    delBtn.title = t('deleteSession');
    delBtn.setAttribute('aria-label', delBtn.title);
    delBtn.addEventListener('click', () => onDelete(session.id));

    btns.append(restoreBtn, delBtn);
    const info = document.createElement('div');
    info.className = 'tab-session-info';
    info.append(title, date);
    header.append(info, btns);
    item.appendChild(header);

    const tabList = document.createElement('div');
    tabList.className = 'tab-list';
    tabList.style.display = 'none';
    for (const tab of session.tabs) {
      const tabItem = document.createElement('div');
      tabItem.className = 'tab-item';
      tabItem.textContent = tab.title || tab.url;
      tabItem.title = tab.url;
      tabList.appendChild(tabItem);
    }
    title.style.cursor = 'pointer';
    title.addEventListener('click', () => {
      tabList.style.display = tabList.style.display === 'none' ? 'block' : 'none';
    });
    item.appendChild(tabList);
    panel.appendChild(item);
  }

  if (onExport) {
    const exportBtn = document.createElement('button');
    exportBtn.className = 'btn btn-sm';
    exportBtn.style.marginTop = '8px';
    exportBtn.textContent = t('exportTabsTxt');
    exportBtn.title = t('exportTabsTxt');
    exportBtn.setAttribute('aria-label', exportBtn.title);
    exportBtn.addEventListener('click', onExport);
    panel.appendChild(exportBtn);
  }
}
