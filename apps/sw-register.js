// Shared by every app on this origin: caches app files so they start fast
// and keep working with a weak or missing connection.
if ('serviceWorker' in navigator) {
  // On the very first visit the page loads before the worker runs, so none
  // of its files went through it; once it's running, it's told which they
  // were, so this app opens with no connection next time too
  const first = !navigator.serviceWorker.controller;
  navigator.serviceWorker.register('/sw.js')
    .then(() => navigator.serviceWorker.ready)
    .then(reg => {
      if (!first) return;
      const tell = urls => {
        urls = urls.filter(url => new URL(url).origin === location.origin);
        if (urls.length) reg.active?.postMessage({ frunk: 'cache', urls });
      };
      // Once the page has loaded, so this doesn't slow it down. A file is
      // listed when it has arrived, and an engine is often still on its way
      // by then: having started before the worker ran, it doesn't go through
      // it either, so the list is watched. workerStart is 0 for those.
      const watch = () => {
        tell([location.href]);
        new PerformanceObserver(list => tell(list.getEntries().filter(e => !e.workerStart).map(e => e.name)))
          .observe({ type: 'resource', buffered: true });
      };
      if (document.readyState === 'complete') watch();
      else addEventListener('load', watch, { once: true });
    })
    .catch(() => {});
}

// Phones open apps too, and Safari on iOS 15 doesn't have this: there, every
// request with a time limit failed and read as a lost connection
if (!AbortSignal.timeout) {
  AbortSignal.timeout = ms => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException('The operation timed out.', 'TimeoutError')), ms);
    return stop.signal;
  };
}
