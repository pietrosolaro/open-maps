// A tab left open keeps running the old version, so check for a newer one when the user comes back.
import { h } from './dom.ts';

export const scriptIn = (html: string) => html.match(/assets\/index-[\w-]+\.js/)?.[0] ?? null;

export function watchForUpdate() {
  const mine = scriptIn(document.documentElement.outerHTML);
  if (!mine) return; // development build
  let last = Date.now(), shown = false;
  const check = async () => {
    if (shown || document.visibilityState !== 'visible' || Date.now() - last < 60_000) return;
    last = Date.now();
    try {
      const latest = scriptIn(await (await fetch(location.pathname, { cache: 'no-store' })).text());
      if (!latest || latest === mine) return;
      shown = true;
      document.body.append(h('div', { class: 'update', role: 'status' }, 'There’s a new version.', h('button', { class: 'btn main small', onclick: () => location.reload() }, 'Reload')));
    } catch { /* offline: try again later */ }
  };
  document.addEventListener('visibilitychange', () => void check());
  setInterval(() => void check(), 5 * 60_000);
}
