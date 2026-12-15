// Registers the offline service worker and wires up the optional install
// prompt. Neither feature is required, so failures stay quiet and the site
// keeps working online.

function registerWorker(nav) {
  if (!nav?.serviceWorker) return Promise.resolve(null);
  let script;
  let scope;
  try {
    script = new URL("./sw.js", import.meta.url);
    scope = new URL("./", import.meta.url).href;
  } catch {
    return Promise.resolve(null);
  }
  return Promise.resolve()
    .then(() => nav.serviceWorker.register(script, { scope }))
    .catch(() => null);
}

export function initPwa({ win = window, nav = navigator, doc = document } = {}) {
  const installButton = doc.getElementById("install-app");
  const offlineStatus = doc.getElementById("offline-ready");
  let deferredPrompt = null;

  const hideInstall = () => {
    if (installButton) installButton.hidden = true;
  };

  win.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event;
    if (installButton) installButton.hidden = false;
  });

  win.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    hideInstall();
  });

  if (installButton) {
    installButton.addEventListener("click", async () => {
      const promptEvent = deferredPrompt;
      deferredPrompt = null;
      if (!promptEvent) {
        hideInstall();
        return;
      }
      installButton.disabled = true;
      try {
        await promptEvent.prompt();
        await promptEvent.userChoice;
      } catch {
        // The browser may reject an install prompt if installability changed.
      } finally {
        installButton.disabled = false;
        hideInstall();
      }
    });
  }

  return registerWorker(nav)
    .then((registration) => {
      if (!registration) return null;
      return nav.serviceWorker.ready.then((ready) => {
        if (offlineStatus) offlineStatus.hidden = false;
        return ready;
      });
    })
    .catch(() => null);
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  initPwa();
}
