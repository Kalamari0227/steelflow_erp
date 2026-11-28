export {};
const open = document.getElementById('carbon-four-open'),
  host = document.getElementById('carbon-four-host'),
  baseline = document.getElementById('carbon-root'),
  navigation = document.getElementById('carbon-four-navigation');
if (!(open instanceof HTMLButtonElement) || !host || !baseline || !navigation)
  throw new Error('carbon-four:missing_navigation');
const openButton = open,
  panelHost = host,
  familyRoot = baseline,
  nav = navigation;
let active: { close(): void | Promise<void> } | undefined,
  busy = false;
function showError(reason: unknown) {
  panelHost.hidden = false;
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.textContent = reason instanceof Error ? reason.message : String(reason);
  panelHost.replaceChildren(message);
}
openButton.addEventListener('click', async () => {
  if (busy || active) return;
  busy = true;
  openButton.disabled = true;
  try {
    const { mountFourPanel } = await import('./panel');
    familyRoot.hidden = true;
    panelHost.hidden = false;
    nav.hidden = true;
    active = mountFourPanel(panelHost, () => {
      if (busy) return;
      busy = true;
      const closing = active;
      // Native listeners do not observe a returned Promise, including async close.
      void (async () => {
        try {
          await closing?.close();
          panelHost.hidden = true;
        } catch (reason) {
          showError(reason);
        } finally {
          active = undefined;
          familyRoot.hidden = false;
          nav.hidden = false;
          busy = false;
          openButton.focus();
        }
      })();
    });
    panelHost
      .querySelector<HTMLButtonElement>('[data-testid="carbon-four-back"]')
      ?.focus();
  } catch (reason) {
    familyRoot.hidden = false;
    nav.hidden = false;
    panelHost.hidden = false;
    showError(reason);
  } finally {
    busy = false;
    openButton.disabled = false;
  }
});
