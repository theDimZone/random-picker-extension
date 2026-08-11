const PENDING_KEY = "pendingPicks";
const PENDING_TTL = 2 * 60 * 1000;

async function readPending() {
  const result = await chrome.storage.session.get({ [PENDING_KEY]: {} });
  return result[PENDING_KEY];
}

async function writePending(pending) {
  await chrome.storage.session.set({ [PENDING_KEY]: pending });
}

async function setPending(tabId, job) {
  const pending = await readPending();
  pending[String(tabId)] = { ...job, createdAt: Date.now() };
  await writePending(pending);
}

async function takePending(tabId) {
  const pending = await readPending();
  const key = String(tabId);
  const job = pending[key];
  delete pending[key];
  await writePending(pending);

  if (!job || Date.now() - job.createdAt > PENDING_TTL) return null;
  return job;
}

async function clearPending(tabId) {
  const pending = await readPending();
  delete pending[String(tabId)];
  await writePending(pending);
}

async function deliverPendingPick(tabId) {
  const job = await takePending(tabId);
  if (!job) return false;

  setTimeout(async () => {
    try {
      await chrome.tabs.sendMessage(tabId, {
        type: "RPE_PICK",
        action: job.action,
        skipPagination: true
      });
    } catch (error) {
      console.warn("Случайный выбор: не удалось продолжить после перехода", error);
    }
  }, 250);

  return true;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "RPE_NAVIGATE_AND_PICK") {
    (async () => {
      const tabId = sender.tab?.id;
      if (!tabId) throw new Error("Не найдена активная вкладка");

      const destination = new URL(message.url);
      const current = new URL(sender.tab.url);
      if (!["http:", "https:"].includes(destination.protocol)) {
        throw new Error("Неподдерживаемый адрес страницы");
      }
      if (destination.origin !== current.origin) {
        throw new Error("Пагинация ведёт на другой сайт");
      }

      await setPending(tabId, { action: message.action });
      await chrome.tabs.update(tabId, { url: destination.href });
      sendResponse({ ok: true });
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "RPE_PREPARE_CLICK_PICK") {
    (async () => {
      const tabId = sender.tab?.id;
      if (!tabId) throw new Error("Не найдена активная вкладка");
      await setPending(tabId, { action: message.action });
      sendResponse({ ok: true });
    })().catch((error) => sendResponse({ ok: false, error: error.message }));
    return true;
  }

  if (message?.type === "RPE_CANCEL_PENDING") {
    if (sender.tab?.id) clearPending(sender.tab.id);
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "RPE_CONTENT_READY") {
    if (sender.tab?.id) deliverPendingPick(sender.tab.id);
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== "pick-random") return;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("http")) return;

  const { defaultAction = "highlight" } = await chrome.storage.local.get({
    defaultAction: "highlight"
  });

  try {
    await chrome.tabs.sendMessage(tab.id, {
      type: "RPE_PICK",
      action: defaultAction
    });
  } catch (error) {
    console.warn("Случайный выбор: команда недоступна на этой странице", error);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => clearPending(tabId));
