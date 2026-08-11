<p align="center">
  <img src="icons/icon-128.png" width="96" height="96" alt="Random Picker extension icon" />
</p>

<h1 align="center">Random Picker</h1>

<p align="center">
  Pick a random movie, game, video, book, or any other item from a list on the web.
</p>

<p align="center">
  <img alt="Chrome Manifest V3" src="https://img.shields.io/badge/Chrome-Manifest%20V3-3155D6?logo=googlechrome&logoColor=white" />
  <img alt="Interface languages: English and Russian" src="https://img.shields.io/badge/UI-English%20%7C%20Russian-17191C" />
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-16825D" />
</p>

Random Picker is a universal Chrome extension for choosing a random card or row from a web page. It is designed for movie backlogs, game wishlists, watch-later queues, reading lists, and similar collections.

The extension can handle regular lists, numbered pages, infinite scrolling, and virtualized lists that render only a small part of their contents at a time.

Supports IMDb, YouTube Watch Later, Kinopoisk, Shikimori, IGN Backlog, Goodreads, and many other services.

> [!NOTE]
> The extension is currently installed from source and is not yet available in the Chrome Web Store.

## Features

- Automatically detects repeated cards, table rows, and list items.
- Recognizes image-only cards and links placed over adjacent posters.
- Highlights the selected item or opens its link.
- Chooses a random numbered page before selecting an item, including page dropdowns such as “1 of 7”.
- Scans lists that load more items while scrolling.
- Handles virtualized lists by jumping to a random position within the full list.
- Lets you limit selection to one list area when a page contains several lists.
- Provides manual controls for list items and page navigation when automatic detection is incorrect.
- Saves settings separately for each website path.
- Provides the `Alt + Shift + P` keyboard shortcut for a quick pick using the last selected action.
- Uses `crypto.getRandomValues()` for random selection.

## Install from source

### 1. Download the extension

Clone the repository:

```sh
git clone https://github.com/theDimZone/random-picker-extension.git
```

Alternatively, use **Code → Download ZIP** on GitHub and extract the archive.

### 2. Load it in Chrome

1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked**.
4. Select the repository folder.

After updating the source code, click the extension's reload button on `chrome://extensions` and refresh any open test pages.

## Usage

1. Open a web page containing a list.
2. Click the Random Picker extension icon.
3. Choose what should happen after selection:
   - **Highlight** keeps the current page open and frames the chosen item.
   - **Open** follows the chosen item's link.
4. Click **Pick at random**.

The popup closes immediately while the selection continues on the page.

You can also press `Alt + Shift + P` to run a quick pick with the action used most recently.

## Configure a page

Open **Set up this page** when the page contains several lists or automatic detection chooses the wrong elements.

| Setting                  | Purpose                                                                                                                                      |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| **List area**            | Limits detection and selection to one section of the page. Useful when a page contains a backlog, recommendations, and other separate lists. |
| **List items**           | Defines which repeated card or row represents one selectable item.                                                                           |
| **List pages**           | Defines the controls used to move between numbered list pages.                                                                               |
| **Pick across pages**    | Enables or disables choosing a random page before choosing an item.                                                                          |
| **Detect dynamic lists** | Enables or disables handling lists that load or recycle items while scrolling.                                                               |

Click **Select** next to a manual setting, then point at the relevant area, item, or page control on the website and click it. Use `↑` and `↓` to change the highlighted level. Press `Esc` to cancel.

Each manual setting has its own **Reset** button. **Reset page settings** restores every option for the current page path.

## How selection works

### Regular lists

The extension looks for groups of similarly structured visible elements with distinct links, scores the candidates, and chooses from the strongest match.

### Numbered pages

The extension first chooses a page with equal probability and then chooses an item on that page. If pages contain different numbers of items, pages have equal weight but individual items across the entire backlog do not.

### Infinite scrolling

The extension scrolls through the list, tracks unique links, and uses reservoir sampling. This gives every discovered link an equal chance without storing the complete list in memory.

### Virtualized lists

Some websites keep only a small visible window of a large list on the page. The extension detects the list's full bounds, chooses a random index or position, scrolls there, and waits for the corresponding items to appear.

## Permissions and privacy

Random Picker runs locally in the browser. It does not send page contents, browsing history, settings, or selected links to an external server, and it contains no analytics.

The extension uses these Chrome permissions:

- `activeTab` to work with the page where the user starts a selection.
- `storage` to save the interface language, preferred action, and per-page settings.
- `tabs` to continue a pending selection after navigating to a randomly chosen page.

The content script is declared for regular `http` and `https` pages so the extension can work across different websites. Chrome does not allow it to run on browser system pages, the Chrome Web Store, or some built-in viewers.

## Development

The project uses plain HTML, CSS, and JavaScript. No build step or runtime dependencies are required.

Run the automated checks:

```sh
npm test
```

Regenerate the PNG icons from the SVG source:

```sh
npm run icons
```

### Project structure

| Path                                  | Description                                                                |
| ------------------------------------- | -------------------------------------------------------------------------- |
| `manifest.json`                       | Chrome Manifest V3 configuration.                                          |
| `popup.html`, `popup.css`, `popup.js` | Extension popup and per-page settings interface.                           |
| `content.js`                          | List detection, selection, scrolling, highlighting, and manual page setup. |
| `background.js`                       | Keyboard shortcut and selection continuation after navigation.             |
| `i18n.js`                             | English and Russian interface text.                                        |
| `icons/`                              | Extension icons and SVG source.                                            |
| `tests/`                              | Automated checks and local fixture pages.                                  |

## Known limitations

- Selectable items need a regular `http` or `https` link.
- Closed internal web components cannot be inspected.
- Canvas-only lists require a website-specific integration.
- Scanning a very large infinite or virtualized list can take noticeable time.
- Manually selected areas and items depend on the website's structure and may need to be configured again after a redesign.
