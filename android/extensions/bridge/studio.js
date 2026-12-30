if (window === top && location.origin === '@studio@') {
  document.documentElement.dataset.openlabanda = '@band@';
  const port = browser.runtime.connectNative('studio');
  window.addEventListener('message', ({ source, origin, data }) => {
    if (source === window && origin === location.origin && typeof data === 'string'
        && /^studio:(band|home|ready|bringing|finished|background|[01]{2})$/.test(data)) port.postMessage({ action: data.slice(7) });
  });
  port.onMessage.addListener(({ action }) => {
    if (action === 'lost' || action === 'resume' || action === 'back' || action === 'timeout' || action === 'stopped' || action === 'started') window.postMessage('android:' + action, location.origin);
  });
}