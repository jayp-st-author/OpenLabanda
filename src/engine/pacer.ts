/**
 * For long sums on the page's own thread: `await rest()` inside the loop, and the page can draw and answer
 * clicks every so often. Uses messages, because browsers slow timers down to one a second in hidden tabs.
 */
export function pacer(): () => Promise<void> | undefined {
  let since = performance.now();
  return () => {
    if (performance.now() - since < 12) return undefined;
    return new Promise((resolve) => {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = () => {
        port1.close();
        since = performance.now();
        resolve();
      };
      port2.postMessage(0);
    });
  };
}
