import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { test } from "node:test";
import vm from "node:vm";

const root = new URL("../", import.meta.url);

async function read(path) {
  return readFile(new URL(path, root), "utf8");
}

test("manifest references existing extension files", async () => {
  const manifest = JSON.parse(await read("manifest.json"));
  const packageMetadata = JSON.parse(await read("package.json"));
  const license = await read("LICENSE");
  assert.equal(manifest.manifest_version, 3);
  assert.equal(packageMetadata.license, "MIT");
  assert.match(license, /^MIT License/);
  assert.match(license, /Copyright \(c\) 2026 theDimZone/);
  assert.equal(manifest.background.service_worker, "background.js");
  assert.equal(manifest.action.default_popup, "popup.html");
  assert.equal(manifest.commands["pick-random"].suggested_key.default, "Alt+Shift+P");
  assert.equal(manifest.commands["pick-random"].suggested_key.mac, "Alt+Shift+P");
  assert.deepEqual(manifest.content_scripts[0].matches, ["http://*/*", "https://*/*"]);

  const referenced = [
    manifest.background.service_worker,
    manifest.action.default_popup,
    ...manifest.content_scripts.flatMap((entry) => entry.js),
    ...Object.values(manifest.icons)
  ];
  for (const path of referenced) {
    assert.ok((await stat(new URL(path, root))).size > 0, `${path} should exist`);
  }
});

test("all JavaScript entry points parse", async () => {
  for (const path of ["background.js", "i18n.js", "content.js", "popup.js", "scripts/generate-icons.mjs"]) {
    const source = await read(path);
    if (path.endsWith(".mjs")) {
      await assert.doesNotReject(() => import(new URL(path, root)));
    } else {
      assert.doesNotThrow(() => new vm.Script(source, { filename: path }));
    }
  }
});

test("English is the default and both interface languages are complete", async () => {
  const manifest = JSON.parse(await read("manifest.json"));
  const html = await read("popup.html");
  const context = {};
  vm.createContext(context);
  new vm.Script(await read("i18n.js")).runInContext(context);
  const { messages, normalizeLanguage, t } = context.RandomPickerI18n;

  assert.equal(manifest.name, "Random picker");
  assert.match(html, /<html lang="en">/);
  assert.equal(normalizeLanguage(undefined), "en");
  assert.equal(t("en", "foundItems", { count: 12 }), "Items found: 12");
  assert.equal(t("ru", "foundItems", { count: 12 }), "Найдено элементов: 12");
  assert.equal(t("en", "shortcut"), "Alt + Shift + P — quick pick");
  assert.equal(t("ru", "shortcut"), "Alt + Shift + P — быстрый выбор");
  assert.deepEqual(Object.keys(messages.en).sort(), Object.keys(messages.ru).sort());
});

test("popup obeys extension CSP and exposes required controls", async () => {
  const html = await read("popup.html");
  assert.match(html, /id="pick"/);
  assert.match(html, /value="highlight"/);
  assert.match(html, /value="open"/);
  assert.match(html, /<select id="language"/);
  assert.match(html, /<option value="en">EN<\/option>/);
  assert.match(html, /<option value="ru">RU<\/option>/);
  assert.match(html, /<input id="auto-scroll" type="checkbox"/);
  assert.match(html, /<input id="pagination-enabled" type="checkbox"/);
  assert.match(html, /class="settings-context"[\s\S]*id="site-label"/);
  assert.doesNotMatch(html, /<footer>[\s\S]*id="site-label"/);
  assert.match(html, /<footer>[\s\S]*href="https:\/\/github\.com\/theDimZone\/random-picker-extension"/);
  assert.match(html, /id="container-mode"/);
  assert.match(html, /data-selector-kind="container"/);
  assert.match(html, /data-selector-kind="item"/);
  assert.match(html, /data-selector-kind="pagination"/);
  assert.equal((html.match(/data-reset-kind=/g) || []).length, 3);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/i, "inline scripts are forbidden by MV3 CSP");
});

test("highlight uses a restrained brand-blue frame without a text label", async () => {
  const content = await read("content.js");
  const css = await read("popup.css");
  const scrollFixture = await read("tests/fixtures/highlight-scroll.html");
  assert.match(content, /\.selection-box\{position:fixed;pointer-events:none/);
  assert.doesNotMatch(content, /\.selection-box\{[^}]*border/);
  assert.match(content, /\.selection-box::before\{[^}]*#3155d6/);
  assert.match(content, /\.selection-box::before\{[^}]*18px 3px no-repeat[^}]*3px 18px no-repeat/);
  assert.match(content, /target\.style\.setProperty\("outline", "2px solid rgba\(49, 85, 214, \.9\)", "important"\)/);
  assert.match(content, /target\.style\.removeProperty\("outline"\)/);
  assert.match(content, /function findHighlightedItem\(href, settings = \{\}\)/);
  assert.match(content, /const replacementObserver = new MutationObserver\(scheduleReposition\)/);
  assert.match(content, /href: anchor\.href,[\s\S]*settings/);
  assert.doesNotMatch(content, /selection-tag/);
  assert.doesNotMatch(scrollFixture, /selection-tag/);
  assert.match(css, /html\[lang="en"\] \.scanner-line,[\s\S]*font-weight: 700;/);
});

test("multiple-page selection is enabled by default and can be disabled per page", async () => {
  const content = await read("content.js");
  const popup = await read("popup.js");
  assert.match(content, /settings\.paginationEnabled === false/);
  assert.match(content, /paginationEnabled: settings\.paginationEnabled !== false/);
  assert.match(popup, /updateBooleanSetting\(paginationCheckbox, "paginationEnabled"\)/);
});

test("page dropdowns such as IMDb's 1 of 7 control are detected", async () => {
  const content = await read("content.js");
  const fixture = await read("tests/fixtures/select-pagination.html");
  assert.match(content, /function selectPaginationPages\(selector\)/);
  assert.match(content, /kind: "select"/);
  assert.match(content, /page\.element\.dispatchEvent\(new Event\("change"/);
  assert.match(content, /async function waitForStableItems\(settings, options = \{\}\)/);
  assert.match(content, /stabilityTime = options\.stabilityTime \|\| 1400/);
  assert.match(content, /function sameItemNodes\(first, second\)/);
  assert.match(content, /performSelection\(action, language, \{ waitForItems: skipPagination \}\)/);
  assert.doesNotMatch(content, /function waitForPageMutation/);
  assert.match(fixture, /1 of 7/);
  assert.match(fixture, /analysis\.pageCount === 7/);
  assert.match(fixture, /selectedPage === 3/);
  assert.match(fixture, /selectionCardCount === 6/);
  assert.match(fixture, /resumedSelectionCardCount === 6/);
  assert.match(fixture, /replacementHighlightRestored/);
});

test("image-only cards and overlay links are detected", async () => {
  const content = await read("content.js");
  const fixture = await read("tests/fixtures/image-only-list.html");
  assert.match(content, /function associatedMedia\(anchor\)/);
  assert.match(content, /anchor\.getAttribute\("data-original-title"\)/);
  assert.match(content, /anchor\.textContent/);
  assert.match(content, /overlapRatio\(anchorRect, media\.getBoundingClientRect\(\)\) >= 0\.55/);
  assert.match(content, /mediaLabel\(media\)/);
  assert.match(fixture, /class="poster film-poster"/);
  assert.match(fixture, /class="frame" data-original-title=/);
  assert.match(fixture, /<a href="\/film\/4\/" class="frame"><\/a>/);
  assert.match(fixture, /analysis\.itemCount === 6/);
});

test("a selected list area limits item detection without limiting pagination", async () => {
  const content = await read("content.js");
  const popup = await read("popup.js");
  const fixture = await read("tests/fixtures/multiple-lists.html");
  assert.match(content, /function configuredItemRoot\(settings = \{\}\)/);
  assert.match(content, /buildStructuralGroups\(root, allowIgnoredRegion\)/);
  assert.match(content, /containerSelector: candidate\.selector/);
  assert.match(content, /containerSelector: null/);
  assert.match(content, /message\?\.type === "RPE_RESET_SETTING"/);
  assert.match(popup, /result\.containerMethod === "custom"/);
  assert.match(popup, /type: "RPE_RESET_SETTING"/);
  assert.match(fixture, /containerSelector: "#backlog"/);
  assert.match(fixture, /analysis\.itemCount === 6/);
  assert.match(fixture, /analysis\.pageCount === 4/);
});

test("virtualized lists use their spacer bounds instead of the small DOM window", async () => {
  const content = await read("content.js");
  const popup = await read("popup.js");
  const fixture = await read("tests/fixtures/virtualized-list.html");
  assert.match(content, /function detectVirtualList\(itemModel\)/);
  assert.match(content, /function virtualScrollMetrics\(virtualList\)/);
  assert.match(content, /async function pickVirtualItem\(settings, language, virtualList\)/);
  assert.match(content, /autoScroll\.reason === "virtual"/);
  assert.match(content, /showHighlight\(item, \{[\s\S]*scroll: autoScroll\.reason !== "virtual",[\s\S]*href: anchor\.href/);
  assert.match(popup, /result\.virtual/);
  assert.doesNotMatch(await read("i18n.js"), /\bDOM\b/);
  assert.match(fixture, /height: 48000px/);
  assert.match(fixture, /selectedIndex === 222/);
});

test("popup closes immediately after starting a pick", async () => {
  const popup = await read("popup.js");
  assert.match(popup, /sendToTab\(\{ type: "RPE_PICK", action \}\)\.catch\(\(\) => \{\}\);\s*window\.close\(\);/);
  assert.doesNotMatch(popup, /RPE_PICK_COMPLETED|RPE_TAKE_PICK_RESULT|applyPickResult/);
});

test("background resumes a pick after page navigation without saving a result", async () => {
  let runtimeListener;
  const tabMessages = [];
  let sessionState = {
    pendingPicks: {
      "7": { action: "highlight", createdAt: Date.now() }
    }
  };

  const chrome = {
    storage: {
      session: {
        async get(defaults) { return { ...defaults, ...sessionState }; },
        async set(patch) { sessionState = { ...sessionState, ...patch }; }
      },
      local: { async get(defaults) { return defaults; } }
    },
    runtime: {
      onMessage: { addListener(listener) { runtimeListener = listener; } }
    },
    tabs: {
      async sendMessage(tabId, payload) {
        tabMessages.push({ tabId, payload });
        return { status: "started" };
      },
      async query() { return []; },
      async update() {},
      onRemoved: { addListener() {} }
    },
    commands: { onCommand: { addListener() {} } }
  };
  const context = { chrome, console, URL, setTimeout, clearTimeout };
  vm.createContext(context);
  new vm.Script(await read("background.js"), { filename: "background.js" }).runInContext(context);

  runtimeListener({ type: "RPE_CONTENT_READY" }, { tab: { id: 7 } }, () => {});
  await new Promise((resolve) => setTimeout(resolve, 350));

  assert.deepEqual(JSON.parse(JSON.stringify(tabMessages)), [{
    tabId: 7,
    payload: {
      type: "RPE_PICK",
      action: "highlight",
      skipPagination: true
    }
  }]);
  assert.deepEqual(sessionState.pendingPicks, {});
  assert.equal(sessionState.completedPicks, undefined);
  assert.doesNotMatch(await read("background.js"), /completedPicks|RPE_PICK_COMPLETED|RPE_TAKE_PICK_RESULT/);
});

test("generated icons have the declared dimensions", async () => {
  for (const size of [16, 32, 48, 128]) {
    const png = await readFile(new URL(`icons/icon-${size}.png`, root));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  }
});
