// Registers the Musclemon service worker. Called from `main.ts` after the
// page loads so it does not block initial paint.

export function registerServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }

  // Wait for the load event so SW registration never competes with the
  // initial render of the dashboard shell.
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .catch((error) => {
        console.warn('[musclemon] service worker registration failed', error);
      });
  });
}
