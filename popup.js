const { normalizeLanguage, t } = RandomPickerI18n;

const pickButton = document.querySelector("#pick");
const message = document.querySelector("#message");
const scanner = document.querySelector(".scanner");
const scanLabel = document.querySelector("#scan-label");
const scanDetail = document.querySelector("#scan-detail");
const containerMode = document.querySelector("#container-mode");
const itemMode = document.querySelector("#item-mode");
const paginationMode = document.querySelector("#pagination-mode");
const siteLabel = document.querySelector("#site-label");
const languageSelect = document.querySelector("#language");
const autoScrollCheckbox = document.querySelector("#auto-scroll");
const paginationCheckbox = document.querySelector("#pagination-enabled");
const individualResetButtons = Object.fromEntries(
  [...document.querySelectorAll("[data-reset-kind]")]
    .map((button) => [button.dataset.resetKind, button])
);

let activeTab;
let currentLanguage = "en";
let scannerState = { type: "loading" };
let latestAnalysis = null;

function text(key, values) {
  return t(currentLanguage, key, values);
}

function setMessage(value) {
  message.textContent = value;
  message.hidden = !value;
}

function sendToTab(payload) {
  if (!activeTab?.id) return Promise.reject(new Error(text("noActiveTab")));
  return chrome.tabs.sendMessage(activeTab.id, payload);
}

function updateSiteLabel() {
  try {
    siteLabel.textContent = new URL(activeTab.url).hostname.replace(/^www\./, "");
  } catch {
    siteLabel.textContent = text("currentTab");
  }
}

function renderModes(result) {
  individualResetButtons.container.disabled = result.containerMethod !== "custom";
  individualResetButtons.item.disabled = result.itemMethod !== "custom";
  individualResetButtons.pagination.disabled = result.paginationMethod !== "custom";
  containerMode.textContent = result.containerMethod === "custom"
    ? result.containerFound === false
      ? text("listAreaNotFound")
      : text("listAreaSelected")
    : text("wholePage");
  itemMode.textContent = result.itemMethod === "custom"
    ? text("configuredFound", { count: result.itemCount })
    : text("automaticallyDetected");
  paginationMode.textContent = result.paginationEnabled === false
    ? text("paginationDisabled")
    : result.paginationMethod === "custom"
      ? text("configuredPages", { count: result.pageCount || 1 })
      : text("automaticallyDetected");
}

function renderAnalysis(result) {
  if (!result.itemCount) {
    scanner.classList.add("error");
    scanLabel.textContent = text("listNotFound");
    scanDetail.textContent = text("chooseItemInSettings");
  } else {
    scanner.classList.add("ready");
    scanLabel.textContent = result.virtual
      ? text("virtualListFound")
      : text("foundItems", { count: result.itemCount });
    const details = [text(result.itemMethod === "custom" ? "customDetection" : "autoDetection")];
    if (result.pageCount > 1) details.push(text("pagesFound", { count: result.pageCount }));
    if (result.infinite) details.push(text("infiniteScrollFound"));
    if (!result.paginationEnabled) details.push(text("paginationDisabled"));
    if (!result.autoScrollEnabled) details.push(text("autoScrollDisabled"));
    scanDetail.textContent = details.join(" · ");
  }
  autoScrollCheckbox.checked = result.autoScrollEnabled !== false;
  paginationCheckbox.checked = result.paginationEnabled !== false;
  renderModes(result);
}

function renderScanner() {
  scanner.classList.remove("ready", "error");
  const { type } = scannerState;

  if (type === "analysis") {
    renderAnalysis(scannerState.result);
  } else if (type === "unavailable") {
    scanner.classList.add("error");
    scanLabel.textContent = text("pageUnavailable");
    scanDetail.textContent = text("openRegularPage");
  } else if (type === "restricted") {
    scanner.classList.add("error");
    scanLabel.textContent = text("unavailableHere");
    scanDetail.textContent = text("chromeRestricted");
  } else {
    scanLabel.textContent = text("scanLoading");
    scanDetail.textContent = text("scanSearching");
  }
}

function applyLanguage() {
  document.documentElement.lang = currentLanguage;
  document.title = text("extensionTitle");
  languageSelect.value = currentLanguage;
  languageSelect.setAttribute("aria-label", text("languageLabel"));
  document.querySelectorAll("[data-i18n]").forEach((element) => {
    element.textContent = text(element.dataset.i18n);
  });
  renderScanner();
  if (latestAnalysis && scannerState.type !== "analysis") renderModes(latestAnalysis);
  updateSiteLabel();
}

async function refreshAnalysis() {
  try {
    const result = await sendToTab({ type: "RPE_ANALYZE" });
    latestAnalysis = result;
    scannerState = { type: "analysis", result };
    renderScanner();
  } catch {
    scannerState = { type: "unavailable" };
    renderScanner();
    pickButton.disabled = true;
  }
}

async function init() {
  const [tabs, preferences] = await Promise.all([
    chrome.tabs.query({ active: true, currentWindow: true }),
    chrome.storage.local.get({ defaultAction: "highlight", language: "en" })
  ]);
  [activeTab] = tabs;
  currentLanguage = normalizeLanguage(preferences.language);

  const actionInput = document.querySelector(`input[name="action"][value="${preferences.defaultAction}"]`);
  if (actionInput) actionInput.checked = true;
  applyLanguage();

  if (!activeTab?.url?.startsWith("http")) {
    scannerState = { type: "restricted" };
    renderScanner();
    pickButton.disabled = true;
    return;
  }

  await refreshAnalysis();
}

languageSelect.addEventListener("change", async () => {
  currentLanguage = normalizeLanguage(languageSelect.value);
  await chrome.storage.local.set({ language: currentLanguage });
  applyLanguage();
});

document.querySelectorAll('input[name="action"]').forEach((input) => {
  input.addEventListener("change", () => {
    if (input.checked) chrome.storage.local.set({ defaultAction: input.value });
  });
});

async function updateBooleanSetting(checkbox, setting) {
  const enabled = checkbox.checked;
  checkbox.disabled = true;
  setMessage("");
  try {
    await sendToTab({
      type: "RPE_UPDATE_SETTINGS",
      settings: { [setting]: enabled }
    });
    await refreshAnalysis();
  } catch {
    checkbox.checked = !enabled;
    setMessage(text("settingsUpdateFailed"));
  } finally {
    checkbox.disabled = false;
  }
}

autoScrollCheckbox.addEventListener("change", () => {
  updateBooleanSetting(autoScrollCheckbox, "autoScrollEnabled");
});

paginationCheckbox.addEventListener("change", () => {
  updateBooleanSetting(paginationCheckbox, "paginationEnabled");
});

pickButton.addEventListener("click", () => {
  const action = document.querySelector('input[name="action"]:checked').value;
  sendToTab({ type: "RPE_PICK", action }).catch(() => {});
  window.close();
});

document.querySelectorAll("[data-selector-kind]").forEach((button) => {
  button.addEventListener("click", async () => {
    try {
      await sendToTab({
        type: "RPE_START_SELECTOR",
        kind: button.dataset.selectorKind
      });
      window.close();
    } catch {
      setMessage(text("selectorStartFailed"));
    }
  });
});

document.querySelectorAll("[data-reset-kind]").forEach((button) => {
  button.addEventListener("click", async () => {
    button.disabled = true;
    setMessage("");
    try {
      await sendToTab({
        type: "RPE_RESET_SETTING",
        kind: button.dataset.resetKind
      });
      await refreshAnalysis();
    } catch {
      setMessage(text("resetSettingFailed"));
      await refreshAnalysis();
    }
  });
});

document.querySelector("#reset").addEventListener("click", async () => {
  try {
    await sendToTab({ type: "RPE_RESET_SETTINGS" });
    setMessage("");
    await refreshAnalysis();
  } catch {
    setMessage(text("resetFailed"));
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !pickButton.disabled && !["A", "BUTTON", "SELECT"].includes(event.target.tagName)) {
    pickButton.click();
  }
});

init();
