// For an app in a plan whose own script isn't a module, and so can't await
// the lock: opens the gate (members.js), then runs the scripts.
//
//   <script type="module" src="/_shared/gated.js" data-app="puzzles" data-run="puzzles.js"></script>
import { memberGate } from './members.js';

const { app, run } = document.querySelector('script[data-run]').dataset;
await memberGate(app);
for (const src of run.split(' ')) {
  await new Promise((resolve, reject) => {
    document.body.append(Object.assign(document.createElement('script'), { src, onload: resolve, onerror: reject }));
  });
}
