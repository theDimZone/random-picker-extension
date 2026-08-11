(() => {
  if (window.__randomPickerExtensionLoaded) return;
  window.__randomPickerExtensionLoaded = true;

  const { normalizeLanguage, t } = RandomPickerI18n;

  const UI_HOST_ID = "rpe-extension-ui-host";
  const PAGE_SETTINGS_KEY = "pageSettings";
  const MAX_AUTO_PAGES = 500;
  const MAX_INFINITE_STEPS = 180;
  const IGNORED_ANCESTORS = "nav, header, footer, aside, [role='navigation'], [role='menu'], [aria-hidden='true']";

  let activeInspectorCleanup = null;
  let activeHighlightCleanup = null;

  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

  async function getUiLanguage() {
    const { language = "en" } = await chrome.storage.local.get({ language: "en" });
    return normalizeLanguage(language);
  }

  function uiText(language, key, values) {
    return t(language, key, values);
  }

  function randomIndex(length) {
    if (length <= 1) return 0;
    const ceiling = Math.floor(0x100000000 / length) * length;
    const values = new Uint32Array(1);
    do crypto.getRandomValues(values); while (values[0] >= ceiling);
    return values[0] % length;
  }

  function normalizeText(value) {
    return String(value || "").replace(/\s+/g, " ").trim();
  }

  function normalizePath(pathname) {
    const normalized = pathname
      .replace(/\/(page|p)\/\d+(?=\/|$)/gi, "/$1/:page")
      .replace(/\/+$/, "");
    return normalized || "/";
  }

  function pageScope() {
    return `${location.origin}${normalizePath(location.pathname)}`;
  }

  async function getPageSettings() {
    const result = await chrome.storage.local.get({ [PAGE_SETTINGS_KEY]: {} });
    return result[PAGE_SETTINGS_KEY][pageScope()] || {};
  }

  async function updatePageSettings(patch) {
    const result = await chrome.storage.local.get({ [PAGE_SETTINGS_KEY]: {} });
    const allSettings = result[PAGE_SETTINGS_KEY];
    const scope = pageScope();
    allSettings[scope] = { ...(allSettings[scope] || {}), ...patch };

    for (const [key, value] of Object.entries(allSettings[scope])) {
      if (value == null || value === "") delete allSettings[scope][key];
    }
    if (!Object.keys(allSettings[scope]).length) delete allSettings[scope];

    await chrome.storage.local.set({ [PAGE_SETTINGS_KEY]: allSettings });
  }

  function isVisible(element) {
    if (!(element instanceof Element) || element.closest(`#${UI_HOST_ID}`)) return false;
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    return rect.width >= 2 && rect.height >= 2;
  }

  function mediaLabel(media) {
    if (!(media instanceof Element)) return "";
    const image = media.matches("img") ? media : media.querySelector("img");
    return normalizeText(
      image?.getAttribute("alt")
      || media.getAttribute("aria-label")
      || media.getAttribute("title")
    );
  }

  function overlapRatio(firstRect, secondRect) {
    const width = Math.max(0, Math.min(firstRect.right, secondRect.right) - Math.max(firstRect.left, secondRect.left));
    const height = Math.max(0, Math.min(firstRect.bottom, secondRect.bottom) - Math.max(firstRect.top, secondRect.top));
    const overlapArea = width * height;
    const smallerArea = Math.min(firstRect.width * firstRect.height, secondRect.width * secondRect.height);
    return smallerArea > 0 ? overlapArea / smallerArea : 0;
  }

  function associatedMedia(anchor) {
    const embedded = anchor.querySelector("img, picture, video");
    if (embedded) return embedded;

    const parent = anchor.parentElement;
    if (!parent) return null;
    const anchorRect = anchor.getBoundingClientRect();

    for (const sibling of parent.children) {
      if (sibling === anchor || sibling.contains(anchor)) continue;
      const media = sibling.matches("img, picture, video")
        ? sibling
        : sibling.querySelector("img, picture, video");
      if (!media || !isVisible(media)) continue;
      if (overlapRatio(anchorRect, media.getBoundingClientRect()) >= 0.55) return media;
    }

    return null;
  }

  function linkLabel(anchor, item = null) {
    const directLabel = normalizeText(
      anchor.getAttribute("aria-label")
      || anchor.title
      || anchor.innerText
      || anchor.getAttribute("data-original-title")
      || anchor.getAttribute("data-title")
      || anchor.textContent
    );
    if (directLabel) return directLabel;

    const media = associatedMedia(anchor)
      || (item instanceof Element ? item.querySelector("img, picture, video") : null);
    return mediaLabel(media);
  }

  function isMeaningfulLink(anchor, allowIgnoredRegion = false) {
    if (!(anchor instanceof HTMLAnchorElement) || !anchor.href || !isVisible(anchor)) return false;
    if (!["http:", "https:"].includes(anchor.protocol)) return false;
    if (!allowIgnoredRegion && anchor.closest(IGNORED_ANCESTORS)) return false;
    if (anchor.getAttribute("href")?.startsWith("#")) return false;
    return Boolean(linkLabel(anchor) || associatedMedia(anchor));
  }

  function elementSignature(element) {
    const stableClasses = [...element.classList]
      .filter((name) => /^[a-z_-][a-z0-9_-]{1,48}$/i.test(name))
      .filter((name) => !/^(active|selected|current|hover|focus|open|closed|first|last)$/i.test(name))
      .slice(0, 3)
      .sort();
    const role = element.getAttribute("role");
    return `${element.tagName.toLowerCase()}${role ? `[role="${role}"]` : ""}${stableClasses.map((name) => `.${name}`).join("")}`;
  }

  function median(values) {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)];
  }

  function primaryAnchor(item, allowIgnoredRegion = false) {
    const anchors = item.matches?.("a[href]")
      ? [item, ...item.querySelectorAll("a[href]")]
      : [...item.querySelectorAll("a[href]")];

    const scored = anchors
      .filter((anchor) => isMeaningfulLink(anchor, allowIgnoredRegion))
      .map((anchor) => {
        const rect = anchor.getBoundingClientRect();
        const text = linkLabel(anchor, item);
        const media = associatedMedia(anchor);
        let score = Math.min(rect.width * rect.height, 120000) / 3000;
        if (media) score += 28;
        if (text.length >= 2 && text.length <= 180) score += 18;
        if (anchor.href === location.href) score -= 40;
        if (/^(next|previous|далее|назад)$/i.test(text)) score -= 40;
        return { anchor, score };
      })
      .sort((a, b) => b.score - a.score);

    return scored[0]?.anchor || null;
  }

  function itemTitle(item, anchor = primaryAnchor(item)) {
    if (!anchor) return "";
    const preferred = linkLabel(anchor, item);
    if (preferred) return preferred.slice(0, 180);
    return normalizeText(item.innerText || mediaLabel(item.querySelector("img, picture, video"))).slice(0, 180);
  }

  function configuredItemRoot(settings = {}) {
    if (!settings.containerSelector) return document;
    try {
      return document.querySelector(settings.containerSelector);
    } catch {
      return null;
    }
  }

  function selectByCustomSelector(selector, root = document) {
    if (!selector) return [];
    try {
      return [...root.querySelectorAll(selector)]
        .filter(isVisible)
        .filter((element) => Boolean(primaryAnchor(element, true)));
    } catch {
      return [];
    }
  }

  function buildStructuralGroups(root = document, allowIgnoredRegion = false) {
    const groups = new Map();
    const boundary = root instanceof Element ? root : null;
    const anchors = [...root.querySelectorAll("a[href]")]
      .filter((anchor) => isMeaningfulLink(anchor, allowIgnoredRegion))
      .slice(0, 3500);

    for (const anchor of anchors) {
      let candidate = anchor;
      // Deep component trees (notably YouTube renderers) often place the primary
      // link six or seven wrappers below the repeated card.
      for (let depth = 0; depth < 9 && candidate?.parentElement; depth += 1) {
        const parent = candidate.parentElement;
        if (boundary && !boundary.contains(parent)) break;
        if (parent === document.body || parent === document.documentElement) break;
        if (!groups.has(parent)) groups.set(parent, new Set());
        groups.get(parent).add(candidate);
        if (parent === boundary) break;
        candidate = parent;
      }
    }

    return groups;
  }

  function scoreGroup(parent, rawElements, allowIgnoredRegion = false) {
    const visible = [...rawElements].filter(isVisible);
    if (visible.length < 3 || visible.length > 800) return null;

    const signatureCounts = new Map();
    for (const element of visible) {
      const signature = elementSignature(element);
      signatureCounts.set(signature, (signatureCounts.get(signature) || 0) + 1);
    }
    const [dominantSignature, dominantCount] = [...signatureCounts.entries()]
      .sort((a, b) => b[1] - a[1])[0];
    const elements = visible.filter((element) => elementSignature(element) === dominantSignature);
    if (elements.length < 3 || dominantCount / visible.length < 0.58) return null;

    const anchors = elements.map((element) => primaryAnchor(element, allowIgnoredRegion));
    if (anchors.filter(Boolean).length / elements.length < 0.8) return null;
    const uniqueHrefs = new Set(anchors.filter(Boolean).map((anchor) => anchor.href));
    if (uniqueHrefs.size / elements.length < 0.58) return null;

    const rects = elements.map((element) => element.getBoundingClientRect());
    const areas = rects.map((rect) => rect.width * rect.height);
    const medianArea = median(areas);
    if (medianArea < 180 || medianArea > innerWidth * innerHeight * 1.35) return null;

    const centerRatio = rects.filter((rect) => rect.left < innerWidth * 0.88 && rect.right > innerWidth * 0.12).length / rects.length;
    const mediaRatio = elements.filter((element) => element.querySelector("img, picture, video")).length / elements.length;
    const meaningfulTextRatio = elements.filter((element) => normalizeText(element.innerText).length >= 2).length / elements.length;
    const semanticRatio = elements.filter((element) => /^(LI|TR|ARTICLE|YTD-.*-RENDERER)$/.test(element.tagName) || element.getAttribute("role") === "listitem").length / elements.length;
    const inIgnoredRegion = Boolean(parent.closest(IGNORED_ANCESTORS));
    const inMain = Boolean(parent.closest("main, [role='main']"));
    const parentRect = parent.getBoundingClientRect();
    const widthUse = Math.min(parentRect.width / Math.max(innerWidth, 1), 1.2);

    let score = Math.log2(elements.length + 1) * 13;
    score += Math.min(medianArea / 5000, 26);
    score += centerRatio * 20 + mediaRatio * 12 + meaningfulTextRatio * 8;
    score += semanticRatio * 22 + widthUse * 8;
    if (inMain) score += 10;
    if (inIgnoredRegion) score -= 75;
    if (parent.matches("ul, ol, tbody, [role='list'], [role='grid']")) score += 12;
    if (parent.children.length === elements.length) score += 5;

    return { elements, score, signature: dominantSignature, method: "auto" };
  }

  function detectItems(settings = {}) {
    const root = configuredItemRoot(settings);
    const allowIgnoredRegion = Boolean(settings.containerSelector || settings.itemSelector);
    if (!root) {
      return { items: [], method: settings.itemSelector ? "custom" : "auto", signature: "", root: null, allowIgnoredRegion };
    }

    const customItems = selectByCustomSelector(settings.itemSelector, root);
    if (settings.itemSelector) {
      return { items: customItems, method: "custom", signature: settings.itemSelector, root, allowIgnoredRegion };
    }

    const candidates = [];
    for (const [parent, elements] of buildStructuralGroups(root, allowIgnoredRegion)) {
      const candidate = scoreGroup(parent, elements, allowIgnoredRegion);
      if (candidate) candidates.push(candidate);
    }

    candidates.sort((a, b) => b.score - a.score);
    const best = candidates[0];
    if (!best) return { items: [], method: "auto", signature: "", root, allowIgnoredRegion };
    return { items: best.elements, method: "auto", signature: best.signature, root, allowIgnoredRegion };
  }

  const VIRTUAL_INDEX_ATTRIBUTES = [
    "data-index",
    "data-item-index",
    "data-row-index",
    "aria-rowindex",
    "aria-posinset"
  ];

  function virtualIndexInfo(element) {
    let node = element;
    for (let depth = 0; depth < 6 && node; depth += 1) {
      for (const attribute of VIRTUAL_INDEX_ATTRIBUTES) {
        const rawValue = node.getAttribute?.(attribute);
        if (!/^\d+$/.test(rawValue || "")) continue;
        return {
          node,
          attribute,
          index: Number(rawValue),
          base: attribute.startsWith("aria-") ? 1 : 0
        };
      }
      node = node.parentElement;
    }
    return null;
  }

  function hasVirtualPositioning(element, ancestor) {
    let node = element;
    while (node && node !== ancestor) {
      const style = getComputedStyle(node);
      if (style.transform !== "none" || style.position === "absolute") return true;
      node = node.parentElement;
    }
    return false;
  }

  function nearestScrollContainer(element) {
    let node = element;
    while (node && node !== document.body && node !== document.documentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll|overlay)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 80) {
        return node;
      }
      node = node.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  function explicitVirtualCount(container, entries) {
    const countAttributes = ["aria-rowcount", "data-count", "data-total-count", "data-item-count"];
    let node = container;
    for (let depth = 0; depth < 3 && node; depth += 1) {
      for (const attribute of countAttributes) {
        const value = Number(node.getAttribute?.(attribute));
        if (Number.isInteger(value) && value > 1 && value <= 1000000) return value;
      }
      node = node.parentElement;
    }
    for (const entry of entries) {
      const value = Number(entry.info.node.getAttribute("aria-setsize"));
      if (Number.isInteger(value) && value > 1 && value <= 1000000) return value;
    }
    return null;
  }

  function indexedItemPitch(entries) {
    const sorted = [...entries].sort((a, b) => a.info.index - b.info.index);
    const pitches = [];
    for (let index = 1; index < sorted.length; index += 1) {
      const previous = sorted[index - 1];
      const current = sorted[index];
      const indexDistance = current.info.index - previous.info.index;
      if (indexDistance <= 0 || indexDistance > 8) continue;
      const previousCenter = previous.item.getBoundingClientRect().top + previous.item.getBoundingClientRect().height / 2;
      const currentCenter = current.item.getBoundingClientRect().top + current.item.getBoundingClientRect().height / 2;
      const pitch = Math.abs(currentCenter - previousCenter) / indexDistance;
      if (pitch >= 8) pitches.push(pitch);
    }
    return median(pitches);
  }

  function detectVirtualList(itemModel) {
    const items = itemModel.items;
    if (items.length < 3 || items.length > 120) return null;

    const entries = items
      .map((item) => ({ item, info: virtualIndexInfo(item) }))
      .filter((entry) => entry.info);
    const uniqueIndices = new Set(entries.map((entry) => entry.info.index));
    const indexedCoverage = entries.length / items.length;
    const hasIndexSignal = uniqueIndices.size >= 3 && indexedCoverage >= 0.5;
    const rects = items.map((item) => item.getBoundingClientRect());
    const renderedTop = Math.min(...rects.map((rect) => rect.top));
    const renderedBottom = Math.max(...rects.map((rect) => rect.bottom));
    const renderedSpan = Math.max(1, renderedBottom - renderedTop);
    const medianHeight = median(rects.map((rect) => rect.height));
    const seed = entries[0]?.info.node || items[0];
    const candidates = [];
    let ancestor = seed.parentElement;

    for (let depth = 1; depth <= 10 && ancestor; depth += 1) {
      if (ancestor === document.body || ancestor === document.documentElement) break;
      if (!items.every((item) => ancestor.contains(item))) {
        ancestor = ancestor.parentElement;
        continue;
      }

      const rect = ancestor.getBoundingClientRect();
      const inlineHeight = Number.parseFloat(ancestor.style.height) || 0;
      const virtualHeight = Math.max(rect.height, ancestor.scrollHeight, inlineHeight);
      const minimumVirtualHeight = Math.max(
        innerHeight * 1.5,
        renderedSpan * 2.4,
        medianHeight * items.length * 1.8
      );
      if (virtualHeight < minimumVirtualHeight) {
        ancestor = ancestor.parentElement;
        continue;
      }

      const positioningSignal = entries.some((entry) => hasVirtualPositioning(entry.info.node, ancestor))
        || items.some((item) => hasVirtualPositioning(item, ancestor));
      if (!hasIndexSignal && !positioningSignal) {
        ancestor = ancestor.parentElement;
        continue;
      }

      candidates.push({
        container: ancestor,
        depth,
        height: virtualHeight,
        positioningSignal
      });
      ancestor = ancestor.parentElement;
    }

    candidates.sort((a, b) => a.depth - b.depth || a.height - b.height);
    const best = candidates[0];
    if (!best) return null;

    const pitch = indexedItemPitch(entries);
    const explicitCount = explicitVirtualCount(best.container, entries);
    const estimatedCount = pitch ? Math.round(best.height / pitch) : 0;
    const maximumSeenIndex = Math.max(-1, ...entries.map((entry) => entry.info.index));
    const totalCount = explicitCount
      || (estimatedCount > items.length * 1.5 && estimatedCount > maximumSeenIndex ? estimatedCount : null);

    return {
      ...best,
      entries,
      indexed: hasIndexSignal,
      indexBase: entries[0]?.info.base || 0,
      pitch,
      totalCount,
      scroller: nearestScrollContainer(best.container)
    };
  }

  function numericLabel(element) {
    const text = normalizeText(element.innerText || element.getAttribute("aria-label"));
    if (!/^\d{1,4}$/.test(text)) return null;
    const value = Number(text);
    return value > 0 ? value : null;
  }

  function pageCounter(text) {
    const match = normalizeText(text).match(/\b(\d{1,4})\s*(?:of|из|von|sur|de|di|\/)\s*(\d{1,4})\b/i);
    if (!match) return null;
    const current = Number(match[1]);
    const total = Number(match[2]);
    if (current < 1 || total < 2 || current > total || total > MAX_AUTO_PAGES) return null;
    return { current, total };
  }

  function paginationSelects(selector) {
    let matches;
    try {
      matches = selector
        ? [...document.querySelectorAll(selector)]
        : [...document.querySelectorAll("select")];
    } catch {
      return [];
    }

    const selects = new Set();
    for (const match of matches) {
      if (match instanceof HTMLSelectElement) selects.add(match);
      match.querySelectorAll?.("select").forEach((select) => selects.add(select));
      if (match instanceof HTMLLabelElement && match.htmlFor) {
        const select = document.getElementById(match.htmlFor);
        if (select instanceof HTMLSelectElement) selects.add(select);
      }
    }
    return [...selects].slice(0, 200);
  }

  function selectPaginationPages(selector) {
    const candidates = [];
    for (const select of paginationSelects(selector)) {
      const labels = [...select.labels];
      const representedVisibly = isVisible(select)
        || labels.some(isVisible)
        || isVisible(select.parentElement);
      if (select.disabled || !representedVisibly) continue;

      const entries = [...select.options]
        .filter((option) => !option.disabled)
        .map((option) => {
          const text = normalizeText(option.textContent || option.label);
          if (!/^\d{1,4}$/.test(text)) return null;
          const label = Number(text);
          return label > 0 ? { label, value: option.value } : null;
        })
        .filter(Boolean);
      if (entries.length < 2 || entries.length > MAX_AUTO_PAGES) continue;

      const orderedLabels = entries.map((entry) => entry.label);
      const contiguous = orderedLabels.every((label, index) => label === index + 1);
      if (!contiguous || new Set(orderedLabels).size !== entries.length) continue;

      const labelText = labels.map((label) => normalizeText(label.innerText || label.textContent)).join(" ");
      const counter = pageCounter(labelText);
      const signature = normalizeText([
        select.id,
        select.name,
        select.className,
        select.getAttribute("aria-label"),
        labelText,
        select.parentElement?.getAttribute("aria-label")
      ].join(" "));
      const hasPaginationSignal = /pag|pager|pages?|страниц/i.test(signature);
      if (!counter && !hasPaginationSignal) continue;
      if (counter && counter.total !== entries.length) continue;

      let score = entries.length;
      if (counter) score += 60;
      if (hasPaginationSignal) score += 35;
      candidates.push({
        score,
        pages: entries.map((entry) => ({
          label: entry.label,
          value: entry.value,
          kind: "select",
          element: select
        }))
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates[0]?.pages || [];
  }

  function paginationControls(selector) {
    let controls;
    try {
      controls = selector
        ? [...document.querySelectorAll(selector)]
        : [...document.querySelectorAll("a[href], button, [role='button']")];
    } catch {
      return [];
    }
    return controls.filter(isVisible).filter((element) => numericLabel(element));
  }

  function findPaginationGroup(settings = {}) {
    const controls = paginationControls(settings.paginationSelector);
    if (settings.paginationSelector) return controls;
    if (controls.length < 2) return [];

    const groups = new Map();
    for (const control of controls.slice(0, 700)) {
      let ancestor = control.parentElement;
      for (let depth = 0; depth < 4 && ancestor; depth += 1) {
        if (!groups.has(ancestor)) groups.set(ancestor, new Set());
        groups.get(ancestor).add(control);
        ancestor = ancestor.parentElement;
      }
    }

    const candidates = [];
    for (const [parent, values] of groups) {
      const unique = [...values];
      if (unique.length < 2 || unique.length > 30 || parent.closest("header, footer, aside, [role='menu']")) continue;
      const labels = new Set(unique.map(numericLabel));
      if (labels.size < 2) continue;
      const signature = `${parent.className} ${parent.id} ${parent.getAttribute("aria-label") || ""}`;
      const hasUrlPattern = unique.some((control) => {
        if (!(control instanceof HTMLAnchorElement) || !control.href) return false;
        const label = numericLabel(control);
        const url = new URL(control.href, location.href);
        const matchingQuery = [...url.searchParams.values()].some((value) => Number(value) === label);
        const matchingPath = new RegExp(`/(?:page|p)/${label}(?:/|$)`, "i").test(url.pathname);
        return matchingQuery || matchingPath;
      });
      const hasPaginationSignal = /pag|pager|pages|страниц/i.test(signature)
        || parent.matches("nav, [role='navigation']")
        || hasUrlPattern;
      if (!hasPaginationSignal) continue;
      let score = labels.size * 8;
      if (/pag|pager|pages/i.test(signature)) score += 35;
      if (parent.matches("nav, [role='navigation']")) score += 24;
      const rect = parent.getBoundingClientRect();
      if (rect.top > innerHeight * 0.55) score += 8;
      if (rect.height < 140) score += 8;
      candidates.push({ controls: unique, score, depth: unique[0] ? distanceToAncestor(unique[0], parent) : 0 });
    }

    candidates.sort((a, b) => b.score - a.score || a.depth - b.depth);
    return candidates[0]?.controls || [];
  }

  function distanceToAncestor(element, ancestor) {
    let distance = 0;
    while (element && element !== ancestor) {
      distance += 1;
      element = element.parentElement;
    }
    return distance;
  }

  function syntheticQueryPages(controls) {
    const observations = new Map();
    let maximum = 0;

    for (const control of controls) {
      const label = numericLabel(control);
      maximum = Math.max(maximum, label || 0);
      if (!(control instanceof HTMLAnchorElement) || !control.href) continue;
      const url = new URL(control.href, location.href);
      for (const [key, value] of url.searchParams) {
        if (Number(value) === label) {
          if (!observations.has(key)) observations.set(key, []);
          observations.get(key).push({ label, url });
        }
      }
    }

    if (maximum < 2 || maximum > MAX_AUTO_PAGES || !observations.size) return [];
    const [parameter, samples] = [...observations.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    if (samples.length < 2 && !/^(page|p|pg|start)$/i.test(parameter)) return [];
    const template = new URL(samples[0].url);

    return Array.from({ length: maximum }, (_, index) => {
      const label = index + 1;
      const url = new URL(template);
      url.searchParams.set(parameter, String(label));
      return { label, href: url.href, kind: "url" };
    });
  }

  function syntheticPathPages(controls) {
    const linked = controls
      .filter((control) => control instanceof HTMLAnchorElement && control.href)
      .map((control) => ({ label: numericLabel(control), url: new URL(control.href, location.href) }));
    const maximum = Math.max(0, ...linked.map(({ label }) => label));
    if (maximum < 2 || maximum > MAX_AUTO_PAGES) return [];

    for (const sample of linked) {
      const escaped = String(sample.label).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const match = sample.url.pathname.match(new RegExp(`/(?:page|p)/${escaped}(?=/|$)`, "i"));
      if (!match) continue;
      return Array.from({ length: maximum }, (_, index) => {
        const label = index + 1;
        const url = new URL(sample.url);
        url.pathname = url.pathname.replace(new RegExp(`/(page|p)/${escaped}(?=/|$)`, "i"), `/$1/${label}`);
        return { label, href: url.href, kind: "url" };
      });
    }
    return [];
  }

  function detectPagination(settings = {}) {
    if (settings.paginationEnabled === false) {
      return { pages: [], method: "disabled" };
    }

    const selectPages = selectPaginationPages(settings.paginationSelector);
    if (selectPages.length) {
      return { pages: selectPages, method: settings.paginationSelector ? "custom" : "auto" };
    }

    const controls = findPaginationGroup(settings);
    if (!controls.length) {
      return { pages: [], method: settings.paginationSelector ? "custom" : "auto" };
    }

    const synthetic = syntheticQueryPages(controls);
    if (synthetic.length) return { pages: synthetic, method: settings.paginationSelector ? "custom" : "auto" };
    const pathPages = syntheticPathPages(controls);
    if (pathPages.length) return { pages: pathPages, method: settings.paginationSelector ? "custom" : "auto" };

    const pages = [];
    const seen = new Set();
    for (const control of controls) {
      const label = numericLabel(control);
      if (!label || seen.has(label)) continue;
      seen.add(label);
      const href = control instanceof HTMLAnchorElement && control.href ? control.href : null;
      pages.push({ label, href, kind: href ? "url" : "click", element: control });
    }
    return { pages: pages.sort((a, b) => a.label - b.label), method: settings.paginationSelector ? "custom" : "auto" };
  }

  function hasInfiniteLoader() {
    const explicitSelectors = [
      "ytd-continuation-item-renderer",
      "[class*='infinite' i]",
      "[id*='infinite' i]",
      "[class*='load-more' i]",
      "[class*='loadmore' i]",
      "[class*='sentinel' i]",
      "[data-testid*='load-more' i]",
      "[data-testid*='infinite' i]",
      "[data-testid*='sentinel' i]",
      "[data-cy*='load-more' i]",
      "[data-qa*='load-more' i]",
      "[data-component*='infinite' i]",
      "[data-component*='load-more' i]",
      "[aria-label*='load more' i]"
    ];
    if (explicitSelectors.some((selector) => document.querySelector(selector))) return true;

    const pageHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
    const nearPageEnd = (element, distance = innerHeight * 3) => {
      const absoluteTop = element.getBoundingClientRect().top + window.scrollY;
      return absoluteTop > pageHeight - distance;
    };

    const busyOrLoading = [...document.querySelectorAll("[role='progressbar'], [aria-busy='true']")]
      .some((element) => nearPageEnd(element));
    if (busyOrLoading) return true;

    return [...document.querySelectorAll("button, [role='button'], a[href]")].some((element) => {
      if (!nearPageEnd(element) || !isVisible(element)) return false;
      const label = normalizeText(element.innerText || element.getAttribute("aria-label"));
      return /^(load|show|view)\s+more(?:\s+\w+)?$/i.test(label)
        || /^(загрузить|показать)\s+ещ[её](?:\s+\w+)?$/i.test(label);
    });
  }

  function autoScrollDecision(settings, itemModel, pagination, virtualList = null) {
    if (settings.autoScrollEnabled === false) return { enabled: false, reason: "disabled" };
    if (virtualList) return { enabled: true, reason: "virtual" };
    if (hasInfiniteLoader()) return { enabled: true, reason: "marker" };
    if (pagination.pages.length > 1) return { enabled: false, reason: "pagination" };

    const items = itemModel.items;
    if (items.length < 4 || items.length > 80) return { enabled: false, reason: "item-count" };
    const pageHeight = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
    if (pageHeight < innerHeight * 1.4) return { enabled: false, reason: "short-page" };

    const lastItemBottom = Math.max(...items.map((item) => item.getBoundingClientRect().bottom + window.scrollY));
    const listEndsNearPageBottom = pageHeight - lastItemBottom <= Math.max(3200, innerHeight * 4);
    return listEndsNearPageBottom
      ? { enabled: true, reason: "probe" }
      : { enabled: false, reason: "layout" };
  }

  function getOrCreateUi() {
    let host = document.getElementById(UI_HOST_ID);
    if (host) return host.shadowRoot;

    host = document.createElement("div");
    host.id = UI_HOST_ID;
    host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;z-index:2147483647!important;pointer-events:none!important;";
    document.documentElement.appendChild(host);
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host{all:initial}
        *{box-sizing:border-box}
        .toast{position:fixed;right:24px;bottom:24px;max-width:min(380px,calc(100vw - 32px));padding:13px 15px 13px 16px;border:1px solid #17191c;background:#f4f6f3;color:#17191c;box-shadow:5px 5px 0 #17191c;font:700 13px/1.35 "Avenir Next","Segoe UI",Arial,sans-serif;pointer-events:auto;animation:enter .18s ease-out}
        .toast b{display:block;margin-bottom:3px;color:#3155d6;font:800 9px/1.2 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.12em;text-transform:uppercase}
        .toast small{display:block;margin-top:4px;color:#69706d;font:500 11px/1.35 "Avenir Next","Segoe UI",Arial,sans-serif}
        .toast progress{display:block;width:100%;height:3px;margin-top:10px;border:0;background:#cbd0cd;accent-color:#3155d6}
        .toast button{position:absolute;top:6px;right:7px;width:24px;height:24px;padding:0;border:0;background:transparent;color:#17191c;font:18px/1 Arial;cursor:pointer}
        .selection-box{position:fixed;pointer-events:none;animation:flash .5s ease-out}
        .selection-box::before{position:absolute;inset:-7px;content:"";background:linear-gradient(#3155d6 0 0) left top/18px 3px no-repeat,linear-gradient(#3155d6 0 0) right top/18px 3px no-repeat,linear-gradient(#3155d6 0 0) left bottom/18px 3px no-repeat,linear-gradient(#3155d6 0 0) right bottom/18px 3px no-repeat,linear-gradient(#3155d6 0 0) left top/3px 18px no-repeat,linear-gradient(#3155d6 0 0) right top/3px 18px no-repeat,linear-gradient(#3155d6 0 0) left bottom/3px 18px no-repeat,linear-gradient(#3155d6 0 0) right bottom/3px 18px no-repeat;filter:drop-shadow(0 0 5px rgba(49,85,214,.25));pointer-events:none}
        .inspector-box{position:fixed;border:3px solid #3155d6;background:rgba(49,85,214,.08);pointer-events:none}
        .inspector-help{position:fixed;left:50%;top:18px;max-width:min(620px,calc(100vw - 28px));padding:11px 15px;transform:translateX(-50%);border:1px solid #17191c;background:#f4f6f3;color:#17191c;box-shadow:4px 4px 0 #17191c;font:700 12px/1.4 "Avenir Next","Segoe UI",Arial,sans-serif;pointer-events:none}
        .inspector-help b{color:#3155d6;font:800 9px/1.2 ui-monospace,SFMono-Regular,Consolas,monospace;letter-spacing:.1em;text-transform:uppercase}
        .inspector-help span{display:block;margin-top:3px}
        @keyframes enter{from{opacity:0;transform:translateY(8px)}}
        @keyframes flash{0%{opacity:0;transform:scale(1.03)}100%{opacity:1;transform:scale(1)}}
        @media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
      </style>
      <div id="layer"></div>
    `;
    return root;
  }

  function clearUi() {
    const root = document.getElementById(UI_HOST_ID)?.shadowRoot;
    const layer = root?.querySelector("#layer");
    if (layer) layer.replaceChildren();
  }

  function showToast(title, detail = "", options = {}) {
    const language = normalizeLanguage(options.language);
    const root = getOrCreateUi();
    const layer = root.querySelector("#layer");
    const toast = document.createElement("div");
    toast.className = "toast";
    toast.innerHTML = `<b>${escapeHtml(options.eyebrow || uiText(language, "extensionTitle"))}</b>${escapeHtml(title)}${detail ? `<small>${escapeHtml(detail)}</small>` : ""}${options.progress ? "<progress></progress>" : ""}`;
    layer.replaceChildren(toast);
    if (options.dismissible) {
      const close = document.createElement("button");
      close.type = "button";
      close.setAttribute("aria-label", uiText(language, "close"));
      close.textContent = "×";
      close.addEventListener("click", () => clearUi());
      toast.appendChild(close);
    }
    if (options.timeout) setTimeout(() => toast.remove(), options.timeout);
    return {
      update(nextTitle, nextDetail = detail) {
        const nodes = toast.querySelectorAll("b, small");
        toast.childNodes.forEach((node) => {
          if (node.nodeType === Node.TEXT_NODE) node.remove();
        });
        const textNode = document.createTextNode(nextTitle);
        toast.insertBefore(textNode, nodes[1] || toast.querySelector("progress"));
        if (nodes[1]) nodes[1].textContent = nextDetail;
      },
      remove() { toast.remove(); }
    };
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"]/g, (character) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;"
    })[character]);
  }

  function positionOverlay(box, rect, padding = 4) {
    const paddedLeft = rect.left - padding;
    const paddedTop = rect.top - padding;
    const paddedRight = rect.right + padding;
    const paddedBottom = rect.bottom + padding;
    const isOutsideViewport = paddedRight <= 0
      || paddedBottom <= 0
      || paddedLeft >= innerWidth
      || paddedTop >= innerHeight;

    if (isOutsideViewport || rect.width <= 0 || rect.height <= 0) {
      box.style.display = "none";
      return false;
    }

    const left = Math.max(0, paddedLeft);
    const top = Math.max(0, paddedTop);
    const right = Math.min(innerWidth, paddedRight);
    const bottom = Math.min(innerHeight, paddedBottom);
    box.style.display = "block";
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${right - left}px`;
    box.style.height = `${bottom - top}px`;
    return true;
  }

  function findHighlightedItem(href, settings = {}) {
    if (!href) return null;
    const root = configuredItemRoot(settings);
    if (!root) return null;
    const matchingAnchors = [...root.querySelectorAll("a[href]")]
      .filter((anchor) => anchor.href === href && isVisible(anchor));
    if (!matchingAnchors.length) return null;
    const model = detectItems(settings);
    return model.items.find((item) => matchingAnchors.some((anchor) => item === anchor || item.contains(anchor)))
      || matchingAnchors[0];
  }

  function showHighlight(element, options = {}) {
    activeHighlightCleanup?.();
    clearUi();
    const root = getOrCreateUi();
    const layer = root.querySelector("#layer");
    const box = document.createElement("div");
    box.className = "selection-box";
    layer.append(box);

    const outlinedElements = new Map();
    const recoveryDeadline = Date.now() + 4500;
    const scrollBehavior = matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    let targetElement = element;
    let visibilityObserver;
    let repositionScheduled = false;
    let lastRecoveryScroll = 0;
    let cleanedUp = false;

    const applyOutline = (target) => {
      if (!outlinedElements.has(target)) {
        outlinedElements.set(target, {
          outline: {
            value: target.style.getPropertyValue("outline"),
            priority: target.style.getPropertyPriority("outline")
          },
          offset: {
            value: target.style.getPropertyValue("outline-offset"),
            priority: target.style.getPropertyPriority("outline-offset")
          }
        });
      }
      target.style.setProperty("outline", "2px solid rgba(49, 85, 214, .9)", "important");
      target.style.setProperty("outline-offset", "3px", "important");
    };

    const scrollToTarget = (behavior = "auto") => {
      if (options.scroll === false) return;
      targetElement.scrollIntoView({ behavior, block: "center" });
      lastRecoveryScroll = Date.now();
    };

    const adoptReplacement = () => {
      if (targetElement.isConnected) return true;
      const replacement = findHighlightedItem(options.href, options.settings);
      if (!replacement) return false;
      visibilityObserver?.unobserve(targetElement);
      targetElement = replacement;
      applyOutline(targetElement);
      visibilityObserver?.observe(targetElement);
      scrollToTarget("auto");
      return true;
    };

    const reposition = () => {
      repositionScheduled = false;
      if (cleanedUp) return;
      if (!adoptReplacement()) {
        box.style.display = "none";
        return;
      }
      let rect = targetElement.getBoundingClientRect();
      const outsideViewport = rect.bottom <= 0 || rect.top >= innerHeight;
      if (outsideViewport
        && options.scroll !== false
        && Date.now() < recoveryDeadline
        && Date.now() - lastRecoveryScroll > 300) {
        scrollToTarget("auto");
        rect = targetElement.getBoundingClientRect();
      }
      positionOverlay(box, rect, 5);
    };

    const scheduleReposition = () => {
      if (repositionScheduled || cleanedUp) return;
      repositionScheduled = true;
      requestAnimationFrame(reposition);
    };

    applyOutline(targetElement);
    scrollToTarget(scrollBehavior);
    setTimeout(reposition, 80);
    addEventListener("scroll", scheduleReposition, true);
    addEventListener("resize", scheduleReposition);
    visibilityObserver = new IntersectionObserver(scheduleReposition, {
      root: null,
      threshold: [0, 0.01]
    });
    visibilityObserver.observe(targetElement);
    const replacementObserver = new MutationObserver(scheduleReposition);
    replacementObserver.observe(document.body, { childList: true, subtree: true });

    activeHighlightCleanup = () => {
      cleanedUp = true;
      removeEventListener("scroll", scheduleReposition, true);
      removeEventListener("resize", scheduleReposition);
      visibilityObserver.disconnect();
      replacementObserver.disconnect();
      box.remove();
      for (const [target, previous] of outlinedElements) {
        if (previous.outline.value) {
          target.style.setProperty("outline", previous.outline.value, previous.outline.priority);
        } else {
          target.style.removeProperty("outline");
        }
        if (previous.offset.value) {
          target.style.setProperty("outline-offset", previous.offset.value, previous.offset.priority);
        } else {
          target.style.removeProperty("outline-offset");
        }
      }
    };
  }

  async function analyzePage() {
    const settings = await getPageSettings();
    const items = detectItems(settings);
    const pagination = detectPagination(settings);
    const virtualList = detectVirtualList(items);
    const autoScroll = autoScrollDecision(settings, items, pagination, virtualList);
    return {
      itemCount: items.items.length,
      itemMethod: items.method,
      containerMethod: settings.containerSelector ? "custom" : "auto",
      containerFound: Boolean(items.root),
      pageCount: pagination.pages.length,
      paginationMethod: pagination.method,
      infinite: autoScroll.enabled && autoScroll.reason !== "virtual",
      virtual: Boolean(virtualList),
      autoScrollEnabled: settings.autoScrollEnabled !== false,
      paginationEnabled: settings.paginationEnabled !== false
    };
  }

  function virtualScrollMetrics(virtualList) {
    const scroller = virtualList.scroller;
    const scrollingElement = document.scrollingElement || document.documentElement;
    const isDocument = scroller === scrollingElement
      || scroller === document.documentElement
      || scroller === document.body;
    const containerRect = virtualList.container.getBoundingClientRect();

    if (isDocument) {
      const position = window.scrollY;
      const listStart = containerRect.top + position;
      return {
        scroller,
        isDocument,
        viewport: innerHeight,
        viewportTop: 0,
        position,
        maximum: Math.max(0, scrollingElement.scrollHeight - innerHeight),
        listStart,
        listHeight: Math.min(virtualList.height, Math.max(0, scrollingElement.scrollHeight - listStart))
      };
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const listStart = scroller === virtualList.container
      ? 0
      : containerRect.top - scrollerRect.top + scroller.scrollTop;
    return {
      scroller,
      isDocument,
      viewport: scroller.clientHeight,
      viewportTop: scrollerRect.top,
      position: scroller.scrollTop,
      maximum: Math.max(0, scroller.scrollHeight - scroller.clientHeight),
      listStart,
      listHeight: Math.min(virtualList.height, Math.max(0, scroller.scrollHeight - listStart))
    };
  }

  function setScrollPosition(metrics, position) {
    const target = Math.max(0, Math.min(metrics.maximum, position));
    if (metrics.isDocument) window.scrollTo({ top: target, behavior: "auto" });
    else metrics.scroller.scrollTo({ top: target, behavior: "auto" });
  }

  async function waitForVirtualWindow(settings) {
    let previousSignature = "";
    let stableChecks = 0;
    let model = detectItems(settings);

    for (let attempt = 0; attempt < 8; attempt += 1) {
      await delay(attempt === 0 ? 280 : 120);
      model = detectItems(settings);
      const signature = model.items.map((item) => {
        const anchor = primaryAnchor(item, model.allowIgnoredRegion);
        const index = virtualIndexInfo(item)?.index;
        return `${index ?? "?"}:${anchor?.href || ""}`;
      }).join("|");
      if (signature && signature === previousSignature) stableChecks += 1;
      else stableChecks = 0;
      if (stableChecks >= 1) break;
      previousSignature = signature;
    }
    return model;
  }

  async function pickVirtualItem(settings, language, virtualList) {
    const progress = showToast(
      uiText(language, "choosingVirtualList"),
      uiText(language, "jumpingToRandomPosition"),
      { progress: true, language }
    );

    try {
      let metrics = virtualScrollMetrics(virtualList);
      const totalCount = virtualList.totalCount;
      const randomOffset = totalCount ? randomIndex(totalCount) : randomIndex(1000000);
      const relativePosition = totalCount
        ? (randomOffset + 0.5) / totalCount
        : (randomOffset + 0.5) / 1000000;
      const desiredIndex = totalCount ? virtualList.indexBase + randomOffset : null;
      const contentTarget = metrics.listStart + relativePosition * metrics.listHeight;
      setScrollPosition(metrics, contentTarget - metrics.viewport / 2);

      let model;
      let indexedEntries = [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        model = await waitForVirtualWindow(settings);
        indexedEntries = model.items
          .map((item) => ({ item, info: virtualIndexInfo(item) }))
          .filter((entry) => entry.info);
        if (desiredIndex == null || !indexedEntries.length) break;
        const exact = indexedEntries.find((entry) => entry.info.index === desiredIndex);
        if (exact) return exact.item;

        const nearest = [...indexedEntries]
          .sort((a, b) => Math.abs(a.info.index - desiredIndex) - Math.abs(b.info.index - desiredIndex))[0];
        const indexDelta = desiredIndex - nearest.info.index;
        if (!virtualList.pitch || Math.abs(indexDelta) <= 1) break;
        metrics = virtualScrollMetrics(virtualList);
        setScrollPosition(metrics, metrics.position + indexDelta * virtualList.pitch);
      }

      if (!model?.items.length) return null;
      if (desiredIndex != null && indexedEntries.length) {
        return [...indexedEntries]
          .sort((a, b) => Math.abs(a.info.index - desiredIndex) - Math.abs(b.info.index - desiredIndex))[0].item;
      }

      metrics = virtualScrollMetrics(virtualList);
      const targetViewportY = metrics.viewportTop + contentTarget - metrics.position;
      const viewportBottom = metrics.viewportTop + metrics.viewport;
      const visibleItems = model.items.filter((item) => {
        const rect = item.getBoundingClientRect();
        return rect.bottom > metrics.viewportTop && rect.top < viewportBottom;
      });
      const candidates = visibleItems.length ? visibleItems : model.items;
      return [...candidates].sort((a, b) => {
        const aRect = a.getBoundingClientRect();
        const bRect = b.getBoundingClientRect();
        const aDistance = Math.abs(aRect.top + aRect.height / 2 - targetViewportY);
        const bDistance = Math.abs(bRect.top + bRect.height / 2 - targetViewportY);
        return aDistance - bDistance;
      })[0] || null;
    } finally {
      progress.remove();
    }
  }

  async function scanInfiniteList(settings, language, detectionReason) {
    const progress = showToast(
      uiText(language, "collectingLargeList"),
      uiText(language, "scrollingForFairPick"),
      { progress: true, language }
    );
    const seen = new Set();
    let reservoir = null;
    let stableBottom = 0;
    let previousHeight = 0;
    let previousCount = 0;
    const stableBottomLimit = detectionReason === "probe" ? 4 : 5;

    window.scrollTo({ top: 0, behavior: "auto" });
    await delay(350);

    for (let step = 0; step < MAX_INFINITE_STEPS; step += 1) {
      const model = detectItems(settings);
      for (const item of model.items) {
        const anchor = primaryAnchor(item, model.allowIgnoredRegion);
        if (!anchor || seen.has(anchor.href)) continue;
        seen.add(anchor.href);
        const candidate = {
          href: anchor.href,
          title: itemTitle(item, anchor),
          scrollY: window.scrollY,
          element: item
        };
        if (randomIndex(seen.size) === 0) reservoir = candidate;
      }

      if (step % 4 === 0) {
        progress.update(
          uiText(language, "collectedItems", { count: seen.size }),
          uiText(language, "continuingToEnd")
        );
      }
      const height = Math.max(document.documentElement.scrollHeight, document.body?.scrollHeight || 0);
      const atBottom = window.scrollY + innerHeight >= height - 20;

      if (atBottom) {
        if (height === previousHeight && seen.size === previousCount) stableBottom += 1;
        else stableBottom = 0;
        if (stableBottom >= stableBottomLimit) break;
        await delay(550);
      } else {
        window.scrollBy({ top: Math.max(320, innerHeight * 0.82), behavior: "auto" });
        await delay(240);
      }
      previousHeight = height;
      previousCount = seen.size;
    }

    progress.remove();
    return { candidate: reservoir, count: seen.size };
  }

  async function findCollectedElement(candidate, settings) {
    window.scrollTo({ top: candidate.scrollY, behavior: "auto" });
    await delay(650);
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const root = configuredItemRoot(settings);
      if (!root) return null;
      const anchor = [...root.querySelectorAll("a[href]")].find((element) => element.href === candidate.href && isVisible(element));
      if (anchor) {
        const model = detectItems(settings);
        return model.items.find((item) => item === anchor || item.contains(anchor)) || anchor;
      }
      window.scrollBy({ top: (attempt % 2 ? -1 : 1) * innerHeight * 0.35, behavior: "auto" });
      await delay(350);
    }
    return null;
  }

  function itemModelSignature(model) {
    const hrefs = model.items
      .map((item) => primaryAnchor(item, model.allowIgnoredRegion)?.href || "")
      .filter(Boolean);
    return `${model.items.length}:${hrefs.join("|")}`;
  }

  function sameItemNodes(first, second) {
    return first.items.length === second.items.length
      && first.items.every((item, index) => item === second.items[index]);
  }

  function listIsLoading(settings) {
    if (document.readyState === "loading") return true;
    const configuredRoot = configuredItemRoot(settings);
    const root = configuredRoot && configuredRoot !== document
      ? configuredRoot
      : document.querySelector("main, [role='main']") || document;
    const indicators = root.querySelectorAll([
      "[aria-busy='true']",
      "[role='progressbar']",
      "[class*='skeleton' i]",
      "[data-testid*='skeleton' i]",
      "[data-testid*='loading' i]"
    ].join(","));
    return [...indicators].some(isVisible);
  }

  async function waitForStableItems(settings, options = {}) {
    const timeout = options.timeout || 15000;
    const stabilityTime = options.stabilityTime || 1400;
    const previousSignature = options.previousSignature || "";
    const requireChange = Boolean(options.requireChange && previousSignature);
    const deadline = Date.now() + timeout;
    let latestModel = detectItems(settings);
    let latestSignature = itemModelSignature(latestModel);
    let changed = !requireChange || (latestSignature && latestSignature !== previousSignature);
    let stableSince = latestSignature && latestModel.items.length && !listIsLoading(settings)
      ? Date.now()
      : 0;

    while (Date.now() < deadline) {
      await delay(250);
      const model = detectItems(settings);
      const signature = itemModelSignature(model);
      if (requireChange && signature && signature !== previousSignature) changed = true;

      const ready = model.items.length > 0 && changed && !listIsLoading(settings);
      if (!ready) {
        stableSince = 0;
      } else if (signature !== latestSignature || !sameItemNodes(model, latestModel)) {
        stableSince = Date.now();
      } else {
        stableSince ||= Date.now();
        if (Date.now() - stableSince >= stabilityTime) return model;
      }

      latestModel = model;
      latestSignature = signature;
    }

    return latestModel;
  }

  async function performSelection(action, language, options = {}) {
    const settings = await getPageSettings();
    let loadingToast;
    if (options.waitForItems) {
      loadingToast = showToast(
        uiText(language, "waitingForList"),
        "",
        { progress: true, language }
      );
    }
    const initialModel = options.initialModel
      || (options.waitForItems ? await waitForStableItems(settings) : detectItems(settings));
    loadingToast?.remove();
    const pagination = detectPagination(settings);
    const virtualList = detectVirtualList(initialModel);
    const autoScroll = autoScrollDecision(settings, initialModel, pagination, virtualList);
    let item;
    let anchor;
    let title;

    if (autoScroll.reason === "virtual") {
      item = await pickVirtualItem(settings, language, virtualList);
      if (!item) return { status: "empty" };
      anchor = primaryAnchor(item, initialModel.allowIgnoredRegion);
      title = itemTitle(item, anchor);
    } else if (autoScroll.enabled) {
      const { candidate } = await scanInfiniteList(settings, language, autoScroll.reason);
      if (!candidate) return { status: "empty" };
      title = candidate.title;
      if (action === "open") {
        showToast(
          uiText(language, "selectionMade"),
          title || uiText(language, "openingLink"),
          { timeout: 900, language }
        );
        await delay(450);
        location.assign(candidate.href);
        return { status: "opening", title };
      }
      item = await findCollectedElement(candidate, settings);
      if (!item) {
        location.assign(candidate.href);
        return { status: "opening", title };
      }
      anchor = primaryAnchor(item, initialModel.allowIgnoredRegion);
    } else {
      if (!initialModel.items.length) return { status: "empty" };
      item = initialModel.items[randomIndex(initialModel.items.length)];
      anchor = primaryAnchor(item, initialModel.allowIgnoredRegion);
      title = itemTitle(item, anchor);
    }

    if (!anchor) return { status: "empty" };
    title ||= itemTitle(item, anchor);

    if (action === "open") {
      showToast(
        uiText(language, "selectionMade"),
        title || uiText(language, "openingLink"),
        { timeout: 900, language }
      );
      await delay(450);
      location.assign(anchor.href);
      return { status: "opening", title };
    }

    showHighlight(item, {
      scroll: autoScroll.reason !== "virtual",
      href: anchor.href,
      settings
    });
    return { status: "highlighted", title };
  }

  async function pickRandom({ action = "highlight", skipPagination = false } = {}) {
    if (!["highlight", "open"].includes(action)) action = "highlight";
    clearUi();
    const language = await getUiLanguage();
    const settings = await getPageSettings();

    if (!skipPagination) {
      const { pages } = detectPagination(settings);
      if (pages.length > 1) {
        const page = pages[randomIndex(pages.length)];
        if (page.kind === "url" && page.href) {
          const current = new URL(location.href);
          const destination = new URL(page.href, location.href);
          current.hash = "";
          destination.hash = "";
          if (current.href !== destination.href) {
            showToast(
              uiText(language, "pageSelected", { page: page.label }),
              uiText(language, "pickAfterNavigation"),
              { progress: true, language }
            );
            const response = await chrome.runtime.sendMessage({
              type: "RPE_NAVIGATE_AND_PICK",
              url: destination.href,
              action
            });
            if (!response?.ok) throw new Error(response?.error || uiText(language, "openPageFailed"));
            return { status: "navigating", label: page.label };
          }
        } else if (["click", "select"].includes(page.kind) && page.element) {
          if (page.kind === "select" && String(page.element.value) === String(page.value)) {
            return performSelection(action, language);
          }
          await chrome.runtime.sendMessage({ type: "RPE_PREPARE_CLICK_PICK", action });
          showToast(
            uiText(language, "pageSelected", { page: page.label }),
            uiText(language, "waitingForList"),
            { progress: true, language }
          );
          const previousModel = detectItems(settings);
          const previousSignature = itemModelSignature(previousModel);
          if (page.kind === "select") {
            const valueSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
            if (valueSetter) valueSetter.call(page.element, page.value);
            else page.element.value = page.value;
            page.element.dispatchEvent(new Event("input", { bubbles: true }));
            page.element.dispatchEvent(new Event("change", { bubbles: true }));
          } else {
            page.element.click();
          }
          const updatedModel = await waitForStableItems(settings, {
            previousSignature,
            requireChange: true
          });
          await chrome.runtime.sendMessage({ type: "RPE_CANCEL_PENDING" });
          return performSelection(action, language, { initialModel: updatedModel });
        }
      }
    }

    return performSelection(action, language, { waitForItems: skipPagination });
  }

  function cssEscape(value) {
    return CSS.escape(String(value));
  }

  function stableClasses(element) {
    return [...element.classList]
      .filter((name) => /^[a-z_-][a-z0-9_-]{1,48}$/i.test(name))
      .filter((name) => !/^(active|selected|current|hover|focus|open|closed|first|last|disabled)$/i.test(name))
      .slice(0, 4);
  }

  function selectorOptionsForElement(element) {
    const tag = element.tagName.toLowerCase();
    const options = [];
    const role = element.getAttribute("role");
    const classes = stableClasses(element);
    if (element.id && !/\d{5,}/.test(element.id)) {
      options.push(`#${cssEscape(element.id)}`);
    }
    if (classes.length) {
      options.push(`${tag}.${classes.map(cssEscape).join(".")}`);
      for (const className of classes) options.push(`${tag}.${cssEscape(className)}`);
    }
    if (role) options.push(`${tag}[role="${cssEscape(role)}"]`);
    options.push(tag);

    const parent = element.parentElement;
    if (parent && parent !== document.body) {
      const parentClasses = stableClasses(parent);
      if (parentClasses.length) {
        options.push(`${parent.tagName.toLowerCase()}.${cssEscape(parentClasses[0])} > ${tag}`);
      }
      if (parent.id && !/\d{5,}/.test(parent.id)) {
        options.push(`#${cssEscape(parent.id)} > ${tag}`);
      }
    }
    return [...new Set(options)];
  }

  function uniqueSelectorForElement(element) {
    const directOptions = selectorOptionsForElement(element);
    for (const selector of directOptions) {
      try {
        const matches = [...document.querySelectorAll(selector)];
        if (matches.length === 1 && matches[0] === element) return selector;
      } catch {}
    }

    const parts = [];
    let node = element;
    for (let depth = 0; node && node !== document.body && node !== document.documentElement && depth < 7; depth += 1) {
      const tag = node.tagName.toLowerCase();
      const classes = stableClasses(node).slice(0, 2);
      let segment = `${tag}${classes.map((className) => `.${cssEscape(className)}`).join("")}`;
      const parent = node.parentElement;
      if (parent) {
        const sameTagSiblings = [...parent.children].filter((sibling) => sibling.tagName === node.tagName);
        if (sameTagSiblings.length > 1) {
          segment += `:nth-of-type(${sameTagSiblings.indexOf(node) + 1})`;
        }
      }
      parts.unshift(segment);
      const selector = parts.join(" > ");
      try {
        const matches = [...document.querySelectorAll(selector)];
        if (matches.length === 1 && matches[0] === element) return selector;
      } catch {}
      node = parent;
    }
    return null;
  }

  function bestContainerSelector(element) {
    const visibleChildren = [...element.children].filter(isVisible);
    const signatureCounts = new Map();
    for (const child of visibleChildren) {
      const signature = elementSignature(child);
      signatureCounts.set(signature, (signatureCounts.get(signature) || 0) + 1);
    }
    const repeatedChildren = Math.max(0, ...signatureCounts.values()) >= 2;
    const semanticList = element.matches("ul, ol, tbody, [role='list'], [role='grid']");
    if (!repeatedChildren && !semanticList) return null;

    const links = [...element.querySelectorAll("a[href]")]
      .filter((anchor) => isMeaningfulLink(anchor, true));
    const linkCount = new Set(links.map((anchor) => anchor.href)).size;
    if (linkCount < 2) return null;
    const selector = uniqueSelectorForElement(element);
    if (!selector) return null;
    return { selector, count: linkCount, matches: [element], score: 100 };
  }

  function bestRepeatedSelector(element, kind) {
    const options = selectorOptionsForElement(element);
    const scored = [];
    for (const selector of options) {
      let matches;
      try { matches = [...document.querySelectorAll(selector)].filter(isVisible); }
      catch { continue; }
      const count = matches.length;
      if (kind === "item" && (count < 2 || count > 1000)) continue;
      if (kind === "pagination" && (count < 2 || count > 100)) continue;
      const linkedRatio = matches.filter((match) => primaryAnchor(match, true)).length / count;
      if (kind === "item" && linkedRatio < 0.65) continue;
      let score = 40 - Math.log2(count + 1);
      if (selector !== element.tagName.toLowerCase()) score += 15;
      if (kind === "pagination") score += matches.filter(numericLabel).length * 4;
      else score += linkedRatio * 18;
      scored.push({ selector, count, score, matches });
    }
    return scored.sort((a, b) => b.score - a.score)[0] || null;
  }

  function inspectorCandidates(target, kind) {
    const candidates = [];
    let element = target;
    const maximumDepth = kind === "container" ? 12 : 8;
    for (let depth = 0; element && element !== document.body && depth < maximumDepth; depth += 1) {
      const option = kind === "container"
        ? bestContainerSelector(element)
        : bestRepeatedSelector(element, kind);
      if (option && !candidates.some((candidate) => candidate.selector === option.selector)) {
        candidates.push({ ...option, element, depth });
      }
      element = element.parentElement;
    }
    return candidates;
  }

  function startSelectorInspector(kind, language) {
    activeInspectorCleanup?.();
    clearUi();
    const root = getOrCreateUi();
    const layer = root.querySelector("#layer");
    const box = document.createElement("div");
    const help = document.createElement("div");
    box.className = "inspector-box";
    help.className = "inspector-help";
    const titleKey = kind === "container" ? "listArea" : kind === "item" ? "listItems" : "pagination";
    help.innerHTML = `<b>${escapeHtml(uiText(language, titleKey))}</b><span>${escapeHtml(uiText(language, kind === "container" ? "containerSelectorHelp" : "selectorHelp"))}</span>`;
    layer.append(box, help);

    let currentTarget = null;
    let candidates = [];
    let candidateIndex = 0;

    const update = (target, keepLevel = false) => {
      if (!(target instanceof Element) || target.closest(`#${UI_HOST_ID}`)) return;
      currentTarget = target;
      candidates = inspectorCandidates(target, kind);
      if (!keepLevel) candidateIndex = 0;
      candidateIndex = Math.max(0, Math.min(candidateIndex, candidates.length - 1));
      const candidate = candidates[candidateIndex];
      const element = candidate?.element || target;
      positionOverlay(box, element.getBoundingClientRect(), 3);
      const count = candidate?.count || 0;
      help.querySelector("span").textContent = candidate
        ? uiText(language, kind === "container" ? "containerSelectorCount" : "selectorCount", { count })
        : uiText(language, kind === "container" ? "containerSelectorNoMatches" : "selectorNoMatches");
    };

    const onPointerMove = (event) => update(event.target);
    const onClick = async (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!currentTarget || !candidates[candidateIndex]) return;
      const candidate = candidates[candidateIndex];
      cleanup();
      const patch = kind === "container"
        ? { containerSelector: candidate.selector }
        : kind === "item"
          ? { itemSelector: candidate.selector }
          : { paginationSelector: candidate.selector };
      await updatePageSettings(patch);
      showToast(
        uiText(language, kind === "container" ? "listAreaSaved" : kind === "item" ? "listItemsSaved" : "paginationSaved"),
        uiText(language, kind === "container" ? "listAreaSavedDetail" : "savedCount", { count: candidate.count }),
        { dismissible: true, language }
      );
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        cleanup();
        showToast(
          uiText(language, "setupCancelled"),
          uiText(language, "changesNotSaved"),
          { timeout: 2200, language }
        );
      } else if ((event.key === "ArrowUp" || event.key === "ArrowDown") && candidates.length) {
        event.preventDefault();
        candidateIndex += event.key === "ArrowUp" ? 1 : -1;
        candidateIndex = Math.max(0, Math.min(candidateIndex, candidates.length - 1));
        update(currentTarget, true);
      }
    };

    const cleanup = () => {
      removeEventListener("pointermove", onPointerMove, true);
      removeEventListener("click", onClick, true);
      removeEventListener("keydown", onKeyDown, true);
      box.remove();
      help.remove();
      activeInspectorCleanup = null;
    };

    addEventListener("pointermove", onPointerMove, true);
    addEventListener("click", onClick, true);
    addEventListener("keydown", onKeyDown, true);
    activeInspectorCleanup = cleanup;
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "RPE_ANALYZE") {
      analyzePage().then(sendResponse).catch((error) => sendResponse({ error: error.message, itemCount: 0 }));
      return true;
    }

    if (message?.type === "RPE_PICK") {
      sendResponse({ status: "started" });
      pickRandom(message).catch(async (error) => {
        console.error("Random picker:", error);
        const language = await getUiLanguage();
        showToast(
          uiText(language, "pickFailed"),
          uiText(language, "tryManualSetup"),
          { dismissible: true, language }
        );
      });
      return false;
    }

    if (message?.type === "RPE_START_SELECTOR") {
      getUiLanguage().then((language) => {
        const kind = ["container", "pagination"].includes(message.kind) ? message.kind : "item";
        startSelectorInspector(kind, language);
        sendResponse({ status: "started" });
      });
      return true;
    }

    if (message?.type === "RPE_UPDATE_SETTINGS") {
      const patch = {};
      if (typeof message.settings?.autoScrollEnabled === "boolean") {
        patch.autoScrollEnabled = message.settings.autoScrollEnabled;
      }
      if (typeof message.settings?.paginationEnabled === "boolean") {
        patch.paginationEnabled = message.settings.paginationEnabled;
      }
      updatePageSettings(patch).then(() => sendResponse({ status: "updated" }));
      return true;
    }

    if (message?.type === "RPE_RESET_SETTING") {
      const setting = {
        container: "containerSelector",
        item: "itemSelector",
        pagination: "paginationSelector"
      }[message.kind];
      if (!setting) {
        sendResponse({ status: "invalid-setting" });
        return false;
      }
      updatePageSettings({ [setting]: null })
        .then(() => sendResponse({ status: "reset", kind: message.kind }));
      return true;
    }

    if (message?.type === "RPE_RESET_SETTINGS") {
      updatePageSettings({
        containerSelector: null,
        itemSelector: null,
        paginationSelector: null,
        autoScrollEnabled: null,
        paginationEnabled: null
      })
        .then(() => sendResponse({ status: "reset" }));
      return true;
    }

    return false;
  });

  chrome.runtime.sendMessage({ type: "RPE_CONTENT_READY" }).catch(() => {});
})();
