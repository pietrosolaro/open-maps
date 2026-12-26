// Photos and reviews on a trail, peak or hut page. Loads itself, and keeps its state while the
// page around it is redrawn.
import { type Photo, addPhotoUrl, photosNear } from '../open/photos.ts';
import { MAX_LENGTH, type Review, type Subject, removeReview, reviewsOf, sendReview } from '../open/reviews.ts';
import { readReport } from '../find/reports.ts';
import { h, niceDate } from './dom.ts';

const NICK = 'opentrails.nickname';
const starRow = (n: number) => h('span', { class: 'stars', role: 'img', 'aria-label': `${n} out of 5 stars` }, '★'.repeat(n), h('span', {}, '★'.repeat(5 - n)));

export function community(subject: Subject, within: number): HTMLElement {
  const photoBox = h('div', {}, h('p', { class: 'soft' }, 'Looking for photos…')), reviewBox = h('div', {}, h('p', { class: 'soft' }, 'Loading…'));
  const middle = subject.line[Math.floor(subject.line.length / 2)];

  const addPhoto = () => h('p', { class: 'note' }, h('a', { class: 'link', href: addPhotoUrl(middle, subject.name), target: '_blank', rel: 'noopener' }, 'Add a photo on Wikimedia Commons'));
  const figure = (p: Photo) => {
    const el = h('figure', {}, h('a', { href: p.page, target: '_blank', rel: 'noopener' }, h('img', { src: p.thumb, alt: p.title, loading: 'lazy', referrerpolicy: 'no-referrer', onerror: () => el.remove() })),
      h('figcaption', {}, `${p.author}${p.date ? `, ${p.date}` : ''}`, h('br'), p.licence));
    return el;
  };
  const loadPhotos = () => photosNear({ line: subject.line, within }, subject.osm).then(
    (photos) => photoBox.replaceChildren(photos.length ? h('div', { class: 'photos', tabindex: '0', 'aria-label': 'Photos taken nearby' }, photos.map(figure)) : h('p', { class: 'soft' }, 'No open photos here yet.'), addPhoto()),
    () => photoBox.replaceChildren(h('p', { class: 'soft' }, 'The photo service is busy. ', h('button', { class: 'link', onclick: () => { photoBox.replaceChildren(h('p', { class: 'soft' }, 'Looking for photos…')); void loadPhotos(); } }, 'Try again')), addPhoto()));
  // Only ask once someone scrolls to them: the photo service is free, and limits how often we call.
  const seen = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) { seen.disconnect(); void loadPhotos(); } }, { rootMargin: '150px' });
  seen.observe(photoBox);

  function list(every: Review[], note = '') {
    // Hike reports have their own place on the page.
    const reviews = every.filter((r) => !readReport(r));
    const rated = reviews.filter((r) => r.stars !== null), mean = rated.reduce((s, r) => s + r.stars!, 0) / (rated.length || 1);
    reviewBox.replaceChildren(
      ...(note ? [h('p', { role: 'status' }, h('b', {}, note))] : []),
      reviews.length ? h('p', { class: 'soft' }, rated.length ? `${mean.toFixed(1)} out of 5, from ${rated.length} ${rated.length === 1 ? 'review' : 'reviews'}` : '') : h('p', { class: 'soft' }, 'No reviews yet. Be the first.'),
      h('ul', { class: 'reviews' }, reviews.slice(0, 20).map((r) => h('li', {},
        h('div', {}, r.stars === null ? null : starRow(Math.round(r.stars)), h('b', {}, r.by), h('small', {}, niceDate(r.date))),
        r.opinion ? h('p', {}, r.opinion) : null,
        r.mine ? h('button', { class: 'link', onclick: async () => {
          if (!confirm('Delete your review?')) return;
          try { await removeReview(r.id); list(reviews.filter((x) => x !== r), 'Review deleted.'); } catch { list(reviews, 'Couldn’t delete it. Try again.'); }
        } }, 'Delete') : null))),
      h('button', { class: 'btn', style: 'margin-top:10px', onclick: () => write(reviews) }, 'Write a review'));
  }

  function write(reviews: Review[]) {
    let stars = 0;
    const pickRow = h('div', { class: 'starpick', role: 'group', 'aria-label': 'Your rating' });
    const drawStars = () => pickRow.replaceChildren(...[1, 2, 3, 4, 5].map((n) => h('button', { type: 'button', class: n <= stars ? 'on' : '', 'aria-pressed': String(n === stars), 'aria-label': `${n} ${n === 1 ? 'star' : 'stars'}`, onclick: () => { stars = n; drawStars(); send.disabled = false; (pickRow.children[n - 1] as HTMLElement).focus(); } }, '★')));
    const words = h('textarea', { rows: 4, maxlength: MAX_LENGTH, placeholder: 'Views, conditions, crowds, water, anything useful' });
    const nick = h('input', { type: 'text', maxlength: 40, autocomplete: 'nickname', placeholder: 'Anonymous', value: localStorage.getItem(NICK) ?? '' });
    const problem = h('div', { role: 'alert' });
    const send = h('button', { class: 'btn main', disabled: true, onclick: async () => {
      send.disabled = true;
      send.textContent = 'Publishing…';
      try {
        const nickname = nick.value.trim();
        localStorage.setItem(NICK, nickname);
        await sendReview(subject, { stars, opinion: words.value, nickname });
        let now: Review[] = [];
        try { now = await reviewsOf(subject); } catch { /* it was sent; the list can wait */ }
        list(now.length ? now : reviews, 'Published. Thank you!');
      } catch {
        problem.replaceChildren(h('div', { class: 'warnbox' }, 'The review didn’t go through. Your text is still here, so you can try again.'));
        send.disabled = false;
        send.textContent = 'Publish';
      }
    } }, 'Publish');
    drawStars();
    reviewBox.replaceChildren(pickRow,
      h('label', { class: 'ask' }, h('b', {}, 'What should the next person know?'), words),
      h('label', { class: 'ask' }, h('b', {}, 'Name to show'), nick),
      h('p', { class: 'soft note' }, 'Your review is public, and any app can reuse it under a CC BY 4.0 licence. No account needed: this browser keeps the key, so you can only delete the review from here.'),
      problem, h('div', { class: 'row', style: 'margin-top:12px' }, send, h('button', { class: 'btn', onclick: () => list(reviews) }, 'Cancel')));
  }

  reviewsOf(subject).then((r) => list(r), () => reviewBox.replaceChildren(h('p', { class: 'soft' }, 'The review service didn’t answer. Open this page again to retry.')));
  return h('div', {}, h('h2', {}, 'Photos nearby'), photoBox, h('h2', {}, 'Reviews'), reviewBox);
}
