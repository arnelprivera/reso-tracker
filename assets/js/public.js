import { sb, $, esc, fmt, fmtLong, fmtTime, todayPH, daysUntil, initials, plural, toggleTheme, themeButton, signedUrl, errText, photoUrl, canPreviewWord, renderWord, PERSON } from './common.js';

const page = document.body.dataset.page;
const themeBtn = $('#theme-btn');
themeButton(themeBtn);
themeBtn.addEventListener('click', () => { toggleTheme(); themeButton(themeBtn); });

const RESO_FIELDS = 'id, number, title, summary, status, tags, published_at, file_path, file_name, file_type, category_id, author:profiles!resolutions_author_id_fkey(full_name, position_title), category:categories(name)';

function failBox(msg) {
  return `<div class="empty"><p>${esc(msg)}</p><button class="btn btn-quiet" type="button" onclick="location.reload()">Try again</button></div>`;
}

// Titles typed as file names ("A.-SENATE_RESOLUTION_cancellation-of-resolutions.pdf")
// read as plain words: "Senate resolution cancellation of resolutions"
function niceTitle(t) {
  let s = String(t || '').trim();
  if (/\s/.test(s.replace(/[_-]+/g, '')) && !/_/.test(s)) return s; // already a normal title
  s = s.replace(/\.(pdf|docx?)$/i, '').replace(/^[A-Za-z0-9]{1,2}[.)]\s*-?\s*/, '').replace(/[_]+|(?<=\w)-(?=\w)|\s*-\s+|\s+-\s*/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.split(' ').map((w) => (w.length > 3 && w === w.toUpperCase() ? w.toLowerCase() : w)).join(' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function card(r, i) {
  const cat = (r.category && r.category.name) || 'Uncategorized';
  return `<a class="pub" href="/resolution.html?id=${r.id}" style="--i:${Math.min(i || 0, 8)}">
    <span class="pub-head"><span class="pub-num">${esc(r.number)}</span><span class="pub-date">${r.status === 'archived' ? 'Archived' : fmt(r.published_at)}</span></span>
    <span class="pub-title">${esc(niceTitle(r.title))}</span>
    ${r.summary ? `<span class="pub-sum">${esc(r.summary)}</span>` : ''}
    <span class="pub-meta"><span class="pub-cat">${esc(cat)}</span><span class="pub-by">${esc((r.author && r.author.full_name) || 'Council member')}</span></span></a>`;
}

async function loadPublished() {
  const { data, error } = await sb.from('resolutions').select(RESO_FIELDS)
    .in('status', ['published', 'archived']).order('published_at', { ascending: false });
  if (error) throw error;
  return data;
}

// ---------- Home ----------
async function home() {
  const [next, resos] = await Promise.allSettled([
    sb.from('sessions').select('title, session_date, session_time').eq('status', 'upcoming').gte('session_date', todayPH()).order('session_date').limit(1),
    loadPublished(),
  ]);

  const nc = $('#next-card');
  const s = next.status === 'fulfilled' && next.value.data && next.value.data[0];
  if (s) {
    const d = daysUntil(s.session_date);
    nc.innerHTML = `<h2>Next session</h2><p class="big">${fmtLong(s.session_date)}</p>
      <p class="quiet">${esc(s.title)}, ${fmtTime(s.session_time)}. ${d === 0 ? 'Today' : d === 1 ? 'Tomorrow' : `In ${d} days`}.</p>`;
  } else {
    nc.innerHTML = '<h2>Next session</h2><p class="big">To be announced</p><p class="quiet">The Communication Committee posts session dates here once they are set.</p>';
  }

  const latest = $('#latest');
  if (resos.status === 'rejected') latest.innerHTML = failBox('Resolutions couldn\'t load. ' + errText(resos.reason));
  else {
    const list = resos.value.filter((r) => r.status === 'published').slice(0, 6);
    latest.innerHTML = list.length ? list.map(card).join('')
      : '<div class="empty" style="grid-column:1/-1"><p>No resolutions have been published yet. They appear here after the council presents them.</p></div>';
  }
  await members();
}

// ---------- Members (its own page, and a section on the home page) ----------
async function members() {
  const [members, groups] = await Promise.allSettled([
    sb.from('profiles').select('id, full_name, role, position_title, photo_url').eq('status', 'approved').order('full_name'),
    sb.from('group_photos').select('role, photo_url'),
  ]);
  const ml = $('#member-list');
  const m = members.status === 'fulfilled' ? members.value : null;
  if (!m || m.error) { ml.innerHTML = failBox('Members couldn\'t load. ' + errText(m && m.error)); return; }
  const gp = groups.status === 'fulfilled' && groups.value.data ? groups.value.data : [];
  // One list of legislative members: Governor first, then senators, then the Committee
  const ROLE_ORDER = { governor: 0, senator: 1, admin: 2 };
  const ROLE_TITLE = { governor: 'Governor', senator: 'Senator', admin: 'Communication Committee' };
  const portrait = (p, title, i) => {
    const src = photoUrl(p.photo_url);
    return `<figure class="portrait${src ? '' : ' no-photo'}" style="--i:${i}">
      ${src ? `<img src="${esc(src)}" alt="${esc(p.full_name)}" loading="lazy">` : `<span class="portrait-ph" aria-hidden="true">${PERSON}</span>`}
      ${src ? '<img class="portrait-mark" src="/assets/img/logo-shield.png" alt="" aria-hidden="true">' : ''}
      <span class="portrait-title" aria-hidden="true">${esc(p.position_title || title)}</span>
      <figcaption><strong>${esc(p.full_name)}</strong><span class="sr-only">, ${esc(p.position_title || title)}</span></figcaption>
    </figure>`;
  };
  const people = [...m.data].sort((a, b) => (ROLE_ORDER[a.role] ?? 9) - (ROLE_ORDER[b.role] ?? 9) || a.full_name.localeCompare(b.full_name));
  const g = gp.find((x) => x.role === 'all');
  const banner = g && photoUrl(g.photo_url);
  ml.innerHTML = people.length
    ? `${banner ? `<figure class="group-banner"><img src="${esc(banner)}" alt="Legislative members" loading="lazy"><span class="group-banner-title" aria-hidden="true">Legislative members</span></figure>` : ''}
      <div class="portraits">${people.map((p, i) => portrait(p, ROLE_TITLE[p.role] || 'Member', i % 3)).join('')}</div>`
    : '<div class="empty"><p>The member list appears here once the council\'s accounts are approved.</p></div>';
  reveal(document);
  // Old links to /#members: jump there once the list exists
  if (location.hash === '#members' && $('#members')) $('#members').scrollIntoView({ block: 'start' });
}

// ---------- Entrance effects ----------
// Cards and headings rise in (portraits surface from below) as they scroll into view.
// Checked by position, not IntersectionObserver: portraits start clipped to nothing (clip-path),
// and some browsers then report them as never visible, so they would stay hidden.
const motionOK = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
if (motionOK) document.documentElement.classList.add('reveal-on');
const waiting = new Set();
let checkQueued = false;
function checkReveal() {
  checkQueued = false;
  const line = window.innerHeight * 0.92;
  waiting.forEach((el) => {
    const r = el.getBoundingClientRect();
    if (r.top < line && r.bottom > 0) { el.classList.add('is-in'); waiting.delete(el); }
  });
}
const queueReveal = () => { if (!checkQueued && waiting.size) { checkQueued = true; requestAnimationFrame(checkReveal); } };
if (motionOK) { window.addEventListener('scroll', queueReveal, { passive: true }); window.addEventListener('resize', queueReveal); }
function reveal(root) {
  if (!motionOK) return;
  root.querySelectorAll('.section-head, .portrait, .group-banner, .pubs, .filters').forEach((el) => {
    if (el.classList.contains('rv')) return;
    el.classList.add('rv');
    waiting.add(el);
  });
  queueReveal();
  setTimeout(queueReveal, 400); // again once images and fonts have settled the layout
}
reveal(document);
// Same-page anchor links (#governor, #senators) on the home page
window.addEventListener('hashchange', () => {
  const t = document.getElementById(location.hash.slice(1));
  if (t) t.scrollIntoView({ behavior: motionOK ? 'smooth' : 'auto', block: 'start' });
});

// ---------- All published ----------
async function list() {
  const params = new URLSearchParams(location.search);
  const qEl = $('#q'); const catEl = $('#cat'); const yearEl = $('#year');
  qEl.value = params.get('q') || '';
  let all;
  try { all = await loadPublished(); } catch (e) { $('#list').innerHTML = failBox('Resolutions couldn\'t load. ' + errText(e)); return; }
  const { data: cats } = await sb.from('categories').select('id, name').order('name');
  catEl.innerHTML += (cats || []).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  const years = [...new Set(all.map((r) => (r.published_at || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  yearEl.innerHTML += years.map((y) => `<option>${y}</option>`).join('');

  const draw = () => {
    const q = qEl.value.trim().toLowerCase();
    const shown = all.filter((r) => (!catEl.value || r.category_id === catEl.value) &&
      (!yearEl.value || (r.published_at || '').startsWith(yearEl.value)) &&
      (!q || [r.number, r.title, r.summary, (r.tags || []).join(' '), r.author && r.author.full_name].join(' ').toLowerCase().includes(q)));
    $('#count').textContent = all.length ? `${plural(shown.length, 'resolution')} shown` : '';
    $('#list').innerHTML = shown.length ? shown.map(card).join('')
      : `<div class="empty" style="grid-column:1/-1"><p>${all.length ? 'No resolutions match. Try a different word, category or year.' : 'No resolutions have been published yet.'}</p></div>`;
    const url = new URL(location.href);
    if (qEl.value) url.searchParams.set('q', qEl.value); else url.searchParams.delete('q');
    history.replaceState(null, '', url);
  };
  [qEl, catEl, yearEl].forEach((el) => el.addEventListener('input', draw));
  draw();
}

// ---------- One resolution ----------
async function detail() {
  const id = new URLSearchParams(location.search).get('id');
  const box = $('#detail');
  if (!id) { box.innerHTML = failBox('No resolution was chosen.'); return; }
  const { data: r, error } = await sb.from('resolutions').select(RESO_FIELDS).eq('id', id).maybeSingle();
  if (error) { box.innerHTML = failBox('This resolution couldn\'t load. ' + errText(error)); return; }
  if (!r) { box.innerHTML = '<div class="empty"><p>This resolution isn\'t published, or the link is wrong.</p><a class="btn" href="/resolutions.html">See published resolutions</a></div>'; return; }
  document.title = `${r.number} ${niceTitle(r.title)} | Legislative`;
  const url = r.file_path ? await signedUrl(r.file_path) : null;
  const dl = r.file_path ? await signedUrl(r.file_path, r.file_name || true) : null;
  let file = '';
  if (r.file_path && r.file_type === 'pdf' && url) {
    file = `<p class="file-line"><span class="file-kind">PDF</span>${esc(r.file_name)} <a href="${dl}">Download</a></p><iframe class="pdf" src="${url}" title="${esc(r.title)}"></iframe>`;
  } else if (r.file_path && dl) {
    file = `<div class="file-card glass"><span class="file-kind word">Word</span><span>${esc(r.file_name)}</span><a class="btn btn-quiet" href="${dl}">Download</a></div>`;
    if (canPreviewWord(r.file_name) && url) file += '<section class="word-view" id="word-view" aria-label="The resolution document"></section>';
  }
  box.innerHTML = `<a class="back" href="/resolutions.html">Published resolutions</a>
    <header class="doc-head"><p class="num-big">${esc(r.number)}</p><h1>${esc(niceTitle(r.title))}</h1>
      <p class="meta">${esc((r.author && r.author.full_name) || 'Council member')}${r.author && r.author.position_title ? `, ${esc(r.author.position_title)}` : ''}. ${esc((r.category && r.category.name) || 'Uncategorized')}. ${r.status === 'archived' ? 'Archived' : `Published ${fmtLong(r.published_at)}`}.</p>
      ${(r.tags || []).length ? `<p class="tags">${r.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</p>` : ''}</header>
    ${r.summary ? `<section class="summary-box glass"><h2>In short</h2><p>${esc(r.summary)}</p></section>` : ''}
    ${file}`;
  const wv = $('#word-view');
  if (wv) renderWord(url, wv);
}

const run = { home, list, detail, members }[page];
if (run) run().catch((e) => { const m = $('#main'); if (m) m.insertAdjacentHTML('afterbegin', failBox(errText(e))); });
