# LLTM — Local Link Tree & Bookmarks Manager

**Version 3.9.3** · Chrome Extension · Manifest V3

I’m **Jahongir Qobilov** (`[@Kblv37](https://github.com/Kblv37)`). I built LLTM to organize bookmarks as a searchable tree without requiring an account with an LLTM service. My goal was a fast, local-first extension with no external runtime libraries.

- [Chrome Web Store](https://chromewebstore.google.com/detail/debpjmefnhkkhkppcjaihjijknpjdamj)
- [Documentation and FAQ](https://lltm.jahongirdev.uz)
- [My website](https://jahongirdev.uz)

## What I built

- **Hierarchical link tree:** Organize links in folders and nested folders, and keep related sub-links inline beneath their parent link in the popup.
- **Fast popup search:** Open the popup with `Alt+Q`. Search updates as I type, corrects between English and Russian keyboard layouts, and highlights the top link match. Search prefixes such as `save`, `sa`, `сохранить`, and `со` offer a **Save current page** action directly in the results.
- **Keyboard-driven page saving:** The Save current page dialog starts with its title selected. `Enter` moves to the destination list; `↑` and `↓` navigate folders and parent links; another `Enter` saves to the selected destination.
- **Tab sessions:** Save a session with an editable name and timestamp. LLTM checks the ordered, normalized tab URLs to prevent duplicates. The Saved Sessions list shows each title, date, and tab count. Restore asks for confirmation before opening the saved tabs; sessions can also be deleted.
- **Live settings updates:** An open Settings tab listens for local storage changes from the popup and refreshes its tree and saved sessions. With autosave enabled, tree edits save after a 400 ms debounce.
- **TXT and JSON data tools:** TXT exports use a compact, timestamped format; the TXT importer also accepts legacy exports. JSON export/import is available for full data transfers.
- **Optional Chrome Account Sync:** When enabled, LLTM mirrors the tree, settings, and sessions to chunked `chrome.storage.sync` keys. The Settings page includes a Cloud Inspector to review the stored snapshot.
- **Localized interface:** English and Russian UI, multiple color themes including light and dark, and consistent inline Lucide-style SVG icons.

Compact TXT exports use folder headings and link bullets:

```text
# Reading
- MDN | https://developer.mozilla.org/
## Chrome
- Extensions | https://developer.chrome.com/docs/extensions/
```

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `Alt+Q` | Open the extension popup. In the popup, focus the search field. |
| `↑` / `↓` | Move through matching links and inline nested links. |
| `Enter` | Open the highlighted link in a new active tab. |
| `←` Left Arrow | Open the highlighted link in the current tab. In a non-empty search field, normal caret movement is preserved until list navigation is active. |
| `→` Right Arrow | Open the highlighted link in a background tab. In a non-empty search field, normal caret movement is preserved until list navigation is active. |
| `Ctrl+C` / `Cmd+C` | Copy the highlighted URL. This works with English and Russian keyboard layouts and shows a checkmark for three seconds. If text is selected in an input, the browser’s normal copy behavior is preserved. |
| `Esc` | Clear and blur popup search, or remove the current link highlight. In Settings, cancel the current unsaved tree draft. |
| `Alt+S` | Save the tree from the Settings page. |

Chrome lets users change extension command bindings at `chrome://extensions/shortcuts` if `Alt+Q` conflicts with another shortcut.

## Privacy and permissions

I don’t operate an LLTM backend, and the extension does not send bookmark data to an LLTM server. By default, the tree and settings are stored with `chrome.storage.local`. If **Cloud Sync (Chrome Account)** is enabled, Chrome’s own sync storage keeps a copy associated with the user’s Chrome account.

The manifest requests only:

- `storage` for local data and optional Chrome Account Sync.
- `downloads` for user-requested exports.
- `tabs` to save the current page, capture tab sessions, restore sessions, and open links.

There are no `host_permissions`, broad site access, OAuth identity permission, or external JavaScript libraries. One network detail: when favicons are enabled, LLTM builds image URLs for Google’s S2 favicon service using each link’s hostname. Chrome may request those icon images. This is separate from bookmark storage and is the exception to saying the extension makes no external requests.

## Project structure

```text
manifest.json
popup.html / popup.js / popup.css       Popup, search, page saving, and sessions
options.html / options.js / options.css Settings, tree editor, import/export, sync inspector
background.js                           Popup command and incoming Chrome Sync updates
core/
  settings.js                            Defaults and settings normalization
  tree.js                                Tree normalization and traversal
storage/
  storage.js                             Local storage, sessions, and chunked sync
ui/
  popup-ui.js                            Popup rendering and keyboard interaction
  options-ui.js                          Settings editor and session list rendering
utils/
  export.js                              TXT/JSON import and export
  i18n.js                                English and Russian strings
  icons.js                               Inline SVG icon set
  favicon.js, layout.js, debounce.js     Favicon cache and shared helpers
```

## Load the extension locally

1. Download or clone this project and leave its files together in a folder.
2. Open `chrome://extensions` in Chrome.
3. Enable **Developer mode**.
4. Select **Load unpacked** and choose the project folder containing `manifest.json`.
5. Pin LLTM from Chrome’s Extensions menu if you want quick access to the popup.

## Implementation

I wrote LLTM with browser-native JavaScript, HTML, and CSS for Manifest V3. It has no external runtime dependencies or build step. The extension uses `chrome.storage.local` for local state, `chrome.storage.sync` only when the user enables account sync, and inline SVG icons rather than an icon package loaded at runtime.
