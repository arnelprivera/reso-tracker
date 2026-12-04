import {
  sb, BUCKET, $, $$, esc, pad, plural, reduced, wait, todayPH, fmt, fmtLong, fmtTime, daysUntil, initials,
  ICON, toggleTheme, themeButton, toast, errText, busy, signedUrl, photoUrl, uploadPhoto, canPreviewWord, renderWord, PERSON,
} from './common.js';
import * as ai from './ai.js';

// ---------- State ----------
const st = { session: null, me: null, uid: null, bellOpen: false, lastUnread: null, celebrate: null, navToken: 0 };
const D = { sessions: [], categories: [], resolutions: [], members: [], notes: [], groupPhotos: [] };
const ROLE_NAMES = { admin: 'Communication Committee', senator: 'Senator', governor: 'Governor' };
// Colleges a Governor can represent
const COLLEGES = ['CITE', 'CAS', 'CBM', 'CTE', 'CET', 'COA'];
// Senate departments; a senator's position title is "<department> Senator"
const SENATE_DEPTS = ['DOCES', 'DOCM', 'DOGAD', 'DOSS'];
const deptSelect = (id, value, attrs) => {
  const opts = SENATE_DEPTS.map((d) => `${d} Senator`);
  if (value && !opts.includes(value)) opts.push(value); // keep an older free-text title selectable
  return `<select id="${id}" ${attrs || ''}><option value="">Choose a department</option>${opts.map((o) => `<option${o === value ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
};
const collegeSelect = (id, value, attrs) => `<select id="${id}" ${attrs || ''}><option value="">Choose a college</option>${COLLEGES.map((c) => `<option${c === value ? ' selected' : ''}>${c}</option>`).join('')}</select>`;
const STATUS = { submitted: 'Submitted', rejected: 'Rejected', presented: 'Presented', published: 'Published', archived: 'Archived' };
const REVIEW = { pending: 'Awaiting review', approved: 'Approved', rejected: 'Rejected' };
const MIME = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const ACCEPT = '.pdf,.doc,.docx,' + Object.values(MIME).join(',');

const isAdmin = () => !!st.me && st.me.role === 'admin' && st.me.status === 'approved';
const isSuper = () => isAdmin() && !!st.me.is_super;
// "CITE Governor", "Super admin, Communication Committee", or the plain role name
const roleLabel = (m) => (m.role === 'admin' && m.is_super ? 'Super admin, Communication Committee'
  : m.role === 'governor' && m.college ? `${m.college} Governor` : ROLE_NAMES[m.role]);
const sess = (id) => D.sessions.find((s) => s.id === id);
const reso = (id) => D.resolutions.find((r) => r.id === id);
const catName = (id) => (D.categories.find((c) => c.id === id) || {}).name || 'Uncategorized';
const authorName = (r) => (r.author && r.author.full_name) || 'Unknown member';
const upcoming = () => D.sessions.filter((s) => s.status === 'upcoming').sort((a, b) => a.session_date.localeCompare(b.session_date));
const nextSession = () => upcoming()[0] || null;
// Submissions for a session close at its deadline (or when the session starts, if no deadline was set)
// (or earlier, if the Committee closed it by hand). It opens at submissions_open_at, or when it was created.
const sessionStart = (s) => new Date(`${s.session_date}T${(s.session_time || '13:00:00').slice(0, 8)}+08:00`);
const closesAt = (s) => {
  const d = s.submission_deadline ? new Date(s.submission_deadline) : sessionStart(s);
  return s.closed_at && new Date(s.closed_at) < d ? new Date(s.closed_at) : d;
};
// A session has no submission period until the Committee sets one
const hasPeriod = (s) => !!s.submissions_open_at;
const opensAt = (s) => (s.submissions_open_at ? new Date(s.submissions_open_at) : null);
const isOpen = (s) => s.status === 'upcoming' && hasPeriod(s) && opensAt(s) <= new Date() && closesAt(s) > new Date();
const notYetOpen = (s) => s.status === 'upcoming' && hasPeriod(s) && opensAt(s) > new Date() && closesAt(s) > new Date();
// Late: the final file wasn't in by the time submissions closed
const isLate = (r) => {
  const s = sess(r.session_id);
  if (!s || r.status === 'rejected') return false;
  const c = closesAt(s);
  if (c > new Date()) return false;
  return !r.file_uploaded_at || new Date(r.file_uploaded_at) > c;
};
// Authors expected to submit each session
const authorsList = () => D.members.filter((m) => m.status === 'approved' && ['senator', 'governor'].includes(m.role));
const submittedFor = (s, uid) => D.resolutions.some((r) => r.session_id === s.id && r.author_id === uid && r.status !== 'rejected');
// Said "I have no resolution" for this session
const saidNone = (s, uid) => (D.noReso || []).some((x) => x.session_id === s.id && x.user_id === uid);
const sessionForNew = () => upcoming().find(isOpen) || null;
const fmtWhen = (d) => d.toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' });
// <input type="datetime-local"> works in Philippine time
const toLocalInput = (d) => new Date(d.getTime() + 8 * 3600000).toISOString().slice(0, 16);
const fromLocalInput = (v) => (v ? new Date(v + ':00+08:00').toISOString() : null);
const isFlagged = (r) => r.status === 'submitted' && r.carry_count >= 2;
// "72, 24, 3" → "Reminders go out 3 days, 1 day and 3 hours before the deadline."
function remindSay(v) {
  const hrs = [...new Set(String(v).split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => b - a);
  if (!hrs.length) return 'No reminder emails. Members are still emailed when submissions open and close.';
  const say = (h) => (h % 24 === 0 ? plural(h / 24, 'day') : plural(h, 'hour'));
  const parts = hrs.map(say);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
  return `Reminders go out ${list} before the deadline.`;
}
const sortedSessions = () => [...D.sessions].sort((a, b) => a.session_date.localeCompare(b.session_date));

// ---------- Data ----------
async function refresh() {
  const q = [
    sb.from('sessions').select('*').order('session_date'),
    sb.from('categories').select('*').order('name'),
    sb.from('resolutions').select('*, author:profiles!resolutions_author_id_fkey(full_name, role)').order('number', { ascending: false }),
    sb.from('profiles').select('*').order('created_at'),
    sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(40),
    sb.from('session_no_resolution').select('session_id, user_id'),
    sb.from('agenda_items').select('*').order('position').order('created_at'),
  ];
  const res = await Promise.all(q);
  const bad = res.find((r) => r.error);
  if (bad) throw bad.error;
  [D.sessions, D.categories, D.resolutions, D.members, D.notes, D.noReso, D.agenda] = res.slice(0, 7).map((r) => r.data);  const mine = D.members.find((m) => m.id === st.uid);
  if (mine) st.me = mine;
}
async function refreshNotes() {
  const { data } = await sb.from('notifications').select('*').order('created_at', { ascending: false }).limit(40);
  if (data) { D.notes = data; renderBell(); }
}

// ---------- FLIP animation ----------
function captureRects(sel) {
  const m = new Map();
  $$(sel).forEach((el) => m.set(el.dataset.key, el.getBoundingClientRect()));
  return m;
}
function playFlip(sel, before, opts) {
  if (reduced()) return;
  const o = Object.assign({ duration: 650, stagger: 0 }, opts || {});
  let i = 0;
  $$(sel).forEach((el) => {
    const b = before.get(el.dataset.key);
    const a = el.getBoundingClientRect();
    if (!b) { el.animate([{ opacity: 0, transform: 'scale(0.92)' }, { opacity: 1, transform: 'none' }], { duration: 380, easing: 'ease-out' }); return; }
    const dx = b.left - a.left; const dy = b.top - a.top;
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
    const moved = Math.abs(dx) > 40;
    el.animate([
      { transform: `translate(${dx}px, ${dy}px)`, zIndex: 5 },
      { transform: `translate(${dx * 0.5}px, ${dy * 0.5 - (moved ? 26 : 0)}px) rotate(${moved ? -2 : 0}deg)`, zIndex: 5, boxShadow: '0 18px 30px rgba(0,0,0,0.18)', offset: 0.5 },
      { transform: 'none', zIndex: 5 },
    ], { duration: o.duration, delay: moved ? (i++) * o.stagger : 0, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'backwards' });
  });
}

// ---------- Badges ----------
const chip = (kind, text) => `<span class="chip ${kind}">${esc(text)}</span>`;
function badges(r) {
  const out = [chip('st-' + r.status, STATUS[r.status])];
  if (r.status === 'submitted') out.push(r.review_status === 'approved' ? chip('ok', 'Approved') : chip('muted', 'Awaiting review'));
  if (isLate(r)) out.push(chip('coral-line', 'Late'));
  if (r.status === 'submitted') {
    const s = sess(r.session_id);
    if (!s) out.push(chip('muted', 'No session yet'));
    else {
      const d = daysUntil(s.session_date);
      if (d < 0) out.push(chip('coral', 'Overdue'));
      else if (d === 0) out.push(chip('coral', 'Due today'));
      else if (d === 1) out.push(chip('amber', 'Due tomorrow'));
      else if (d <= 3) out.push(chip('amber', `Due in ${d} days`));
    }
    if (!r.file_path) out.push(chip('coral-line', 'No file yet'));
    if (isFlagged(r)) out.push(chip('coral', `Flagged: carried over ${r.carry_count}×`));
    else if (r.carry_count > 0) out.push(chip('amber-line', `Carried over ${r.carry_count}×`));
  }
  return out.join('');
}

// ======================================================================
// Auth screens (logged out, pending, rejected)
// ======================================================================
function showAuthScreen(html) {
  $('#app').hidden = true;
  const box = $('#auth');
  box.hidden = false;
  box.innerHTML = `<div class="auth-card">
    <a class="brand" href="/"><img class="brand-logo" src="/assets/img/logo-shield.png" alt="" width="40" height="40"><span class="brand-text"><strong>Council portal</strong><small>Legislative</small></span></a>
    ${html}</div>`;
  const f = box.querySelector('input, button.btn');
  if (f) f.focus();
}

function viewLogin(msg) {
  showAuthScreen(`<h1>Log in</h1>
    <p class="quiet">For senators, the Governor and the Communication Committee.</p>
    ${msg ? `<div class="notice info">${msg}</div>` : ''}
    <form class="form" data-form="login" novalidate>
      <label for="l-email">Email</label><input id="l-email" name="email" type="email" autocomplete="email" required>
      <label for="l-pass">Password</label><input id="l-pass" name="password" type="password" autocomplete="current-password" required>
      <p class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn btn-lg" type="submit">Log in</button><a class="link-forgot" href="#/forgot">Forgot password?</a></div>
    </form>
    <p class="auth-alt">New council member? <a href="#/signup">Create an account</a></p>
    <p class="auth-alt"><a href="/">Back to the public website</a></p>`);
}

function viewSignup() {
  showAuthScreen(`<h1>Create an account</h1>
    <p class="quiet">The Communication Committee approves each account before you can submit resolutions.</p>
    <form class="form" data-form="signup" novalidate>
      <label for="s-name">Full name</label><input id="s-name" name="full_name" autocomplete="name" required placeholder="e.g. Mara Villanueva">
      <label>I am a</label>
      <div class="role-pick">
        <label><input type="radio" name="role" value="senator" checked><span><strong>Senator</strong><small>Member of the Senate</small></span></label>
        <label><input type="radio" name="role" value="governor"><span><strong>Governor</strong><small>Student Governor</small></span></label>
      </div>
      <div id="s-college-wrap" class="college-wrap" hidden><label for="s-college">College</label>${collegeSelect('s-college', '', 'name="college"')}</div>
      <div id="s-dept-wrap" class="college-wrap"><label for="s-dept">Department <span class="opt">shown on the public website, e.g. "DOCES Senator"</span></label>${deptSelect('s-dept', '', 'name="position_title"')}</div>
      <label for="s-email">Email</label><input id="s-email" name="email" type="email" autocomplete="email" required>
      <label for="s-pass">Password <span class="opt">at least 8 characters</span></label><input id="s-pass" name="password" type="password" autocomplete="new-password" minlength="8" required>
      <p class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn btn-lg" type="submit">Create account</button></div>
    </form>
    <p class="auth-alt">Already have an account? <a href="#/login">Log in</a></p>`);
}

function viewForgot(sentTo) {
  if (sentTo) {
    showAuthScreen(`<h1>Check your email</h1>
      <p>If an account uses <strong>${esc(sentTo)}</strong>, we sent it a link to set a new password. Open the link on this device.</p>
      <p class="quiet">The link works once and expires after an hour. Check your spam folder if it isn't in your inbox within a few minutes.</p>
      <div class="btn-row"><a class="btn" href="#/login">Back to log in</a></div>`);
    return;
  }
  showAuthScreen(`<h1>Forgot your password?</h1>
    <p class="quiet">Enter the email you signed up with. We'll send you a link to set a new password.</p>
    <form class="form" data-form="forgot" novalidate>
      <label for="fp-email">Email</label><input id="fp-email" name="email" type="email" autocomplete="email" required>
      <p class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn btn-lg" type="submit">Send reset link</button></div>
    </form>
    <p class="auth-alt"><a href="#/login">Back to log in</a></p>`);
}

function viewNewPassword() {
  showAuthScreen(`<h1>Set a new password</h1>
    <p class="quiet">Choose a new password for your account. You'll stay logged in after saving it.</p>
    <form class="form" data-form="new-password" novalidate>
      <label for="np-pass">New password <span class="opt">at least 8 characters</span></label>
      <input id="np-pass" name="password" type="password" autocomplete="new-password" minlength="8" required>
      <label for="np-pass2">Type it again</label>
      <input id="np-pass2" name="password2" type="password" autocomplete="new-password" minlength="8" required>
      <p class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn btn-lg" type="submit">Save new password</button></div>
    </form>`);
}

function viewStatus() {
  const m = st.me;
  if (!m) {
    showAuthScreen(`<h1>Almost there</h1><p>Your account was created, but your profile isn't ready yet. Refresh in a moment.</p>
      <div class="btn-row"><button class="btn" type="button" data-action="recheck">Check again</button><button class="btn btn-quiet" type="button" data-action="logout">Log out</button></div>`);
    return;
  }
  const rejected = m.status === 'rejected';
  showAuthScreen(`<h1>${rejected ? 'Account not approved' : 'Waiting for approval'}</h1>
    <p>${rejected
      ? `Hi ${esc(m.full_name)}. The Communication Committee didn't approve this account. If you think that's a mistake, contact them directly.`
      : `Thanks, ${esc(m.full_name)}. You signed up as <strong>${ROLE_NAMES[m.role]}</strong>. The Communication Committee needs to approve your account before you can submit resolutions.`}</p>
    ${rejected ? '' : '<p class="quiet">You can close this page. Log in again later, or press Check again after they approve you.</p>'}
    <div class="btn-row"><button class="btn" type="button" data-action="recheck">Check again</button><button class="btn btn-quiet" type="button" data-action="logout">Log out</button></div>`);
}

function viewCheckEmail(email) {
  showAuthScreen(`<h1>Check your email</h1>
    <p>We sent a confirmation link to <strong>${esc(email)}</strong>. Open it to confirm your account, then log in here.</p>
    <p class="quiet">After that, the Communication Committee approves your account.</p>
    <div class="btn-row"><a class="btn" href="#/login">Go to log in</a></div>`);
}

// ======================================================================
// App shell
// ======================================================================
function navItems() {
  const items = [['dashboard', 'Dashboard'], ['submit', 'Submit a resolution'], ['resolutions', 'All resolutions'], ['sessions', 'Sessions & agenda']];
  if (isAdmin()) items.push(['stats', 'Author stats']);
  if (isSuper()) {
    const pending = D.members.filter((m) => m.status === 'pending').length;
    items.push(['members', 'Members', pending], ['categories', 'Categories']);
  }
  return items; // My profile opens from the profile card at the bottom of the sidebar
}

function renderBell() {
  const notes = D.notes;
  const unread = notes.filter((n) => !n.read).length;
  const ring = st.lastUnread !== null && unread > st.lastUnread && !reduced();
  st.lastUnread = unread;
  $('#bell').innerHTML = `<button type="button" class="icon-btn${ring ? ' ring' : ''}" data-action="bell" aria-expanded="${st.bellOpen}" aria-label="Notifications${unread ? `, ${unread} unread` : ''}">${ICON.bell}${unread ? `<span class="bell-count">${unread > 9 ? '9+' : unread}</span>` : ''}</button>
    ${st.bellOpen ? `<div class="bell-panel" role="region" aria-label="Notifications">
      <div class="bell-head"><h2>Notifications</h2>${unread ? '<button type="button" class="link-btn" data-action="read-all">Mark all as read</button>' : ''}</div>
      ${notes.length ? notes.map((n) => `<button type="button" class="note${n.read ? '' : ' unread'}" data-action="open-note" data-id="${n.id}">
        <span class="note-dot" aria-hidden="true"></span><span><span class="note-text">${esc(n.text)}</span><small>${fmt(n.created_at)}${n.read ? '' : '. Unread'}</small></span></button>`).join('')
        : '<p class="bell-empty">No notifications yet. Reminders and updates about your resolutions show up here.</p>'}
    </div>` : ''}`;
}

function renderShell(page) {
  const active = { resolution: 'resolutions', agenda: 'sessions' }[page] || page;
  $('#nav').innerHTML = navItems().map(([id, label, count]) =>
    `<a href="#/${id}" class="${active === id ? 'active' : ''}"${active === id ? ' aria-current="page"' : ''}>${label}${count ? `<span class="count">${count}</span>` : ''}</a>`).join('');
  const myPhoto = photoUrl(st.me.photo_url);
  const meCard = $('#me-card');
  meCard.classList.toggle('active', page === 'profile');
  meCard.setAttribute('aria-label', `My profile: ${st.me.full_name}, ${roleLabel(st.me)}`);
  meCard.innerHTML = `<span class="me-photo" aria-hidden="true">${myPhoto ? `<img src="${esc(myPhoto)}" alt="">` : esc(initials(st.me.full_name))}</span>
    <span class="me-text"><strong>${esc(st.me.full_name)}</strong><small>${st.me.is_super && isAdmin() ? 'Super admin' : ROLE_NAMES[st.me.role]}</small><span class="me-edit">${myPhoto ? 'Edit profile' : 'Add your photo'}</span></span>`;
  $('#admin-actions').innerHTML = isSuper()
    ? '<button type="button" class="btn btn-sm" data-action="nightly" title="Closes past sessions, carries over unpresented resolutions and queues reminders. This also runs automatically every night at 12:05 a.m.">Run nightly job now</button>' : '';
  renderBell();
  themeButton($('#theme-btn'));
}

// ---------- Shared pieces ----------
function resoRow(r) {
  const s = sess(r.session_id);
  const meta = [authorName(r), catName(r.category_id)];
  if (s) meta.push(`${s.title}, ${fmt(s.session_date)}`);
  return `<a class="row${isFlagged(r) ? ' is-flagged' : ''}" href="#/resolution/${r.id}">
    <span class="num">${esc(r.number)}</span>
    <span class="row-main"><span class="row-title">${esc(r.title)}</span><span class="row-meta">${meta.map(esc).join(', ')}</span></span>
    <span class="row-badges">${badges(r)}</span></a>`;
}
const emptyState = (text, action) => `<div class="empty"><p>${text}</p>${action || ''}</div>`;

function dropzone(id, opts) {
  const o = opts || {};
  return `<div class="dropzone" data-drop="${o.uploadFor || 'form'}">
    <input type="file" id="${id}" class="dz-input" accept="${ACCEPT}"${o.name ? ` name="${o.name}"` : ''}${o.uploadFor ? ` data-upload="${o.uploadFor}"` : ''}>
    <label for="${id}" class="dz-label"><span class="dz-icon">${ICON.upload}</span>
      <span><strong>${o.label || 'Drop the file here'}</strong><br><span class="dz-hint">Drag a PDF or Word file here, or <u>choose a file</u>. Up to 20 MB.</span></span></label>
    <p class="dz-file" aria-live="polite"></p>
  </div>`;
}

function docket() {
  const all = sortedSessions();
  const ns = nextSession();
  const idx = ns ? all.indexOf(ns) : all.length;
  const view = all.slice(Math.max(0, idx - 2), idx + 3);
  if (!view.length) return '';
  return `<div class="docket" role="list" aria-label="Sessions and their resolutions">${view.map((s) => {
    const rs = D.resolutions.filter((r) => r.session_id === s.id && r.status !== 'archived')
      .sort((a, b) => (b.carry_count || 0) - (a.carry_count || 0) || a.number.localeCompare(b.number));
    const state = s === ns ? 'Next session' : s.status === 'held' ? 'Held' : 'Upcoming';
    const cls = s === ns ? 'is-next' : s.status === 'held' ? 'is-held' : '';
    return `<div class="docket-col ${cls}" role="listitem">
      <a href="#/agenda/${s.id}" class="docket-head"><span class="docket-date">${fmt(s.session_date, { weekday: 'short', day: 'numeric', month: 'short', year: undefined })}</span><span class="docket-state">${state}</span></a>
      <div class="slips">${rs.length ? rs.map(slip).join('') : '<p class="slip-empty">No resolutions</p>'}</div></div>`;
  }).join('')}</div>`;
}
function slip(r) {
  const carry = r.status === 'submitted' && r.carry_count ? `<span class="slip-carry" title="Carried over ${plural(r.carry_count, 'time')}">×${r.carry_count}</span>` : '';
  return `<a class="slip s-${r.status}${isFlagged(r) ? ' is-flagged' : ''}" data-key="${r.id}" href="#/resolution/${r.id}">
    <span class="slip-num">${esc(r.number.replace('RES-', ''))}${carry}</span>
    <span class="slip-title">${esc(r.title)}</span><span class="sr-only">${STATUS[r.status]}</span></a>`;
}

// ---------- Live countdown ----------
let tickTimer = null;
function countdownHtml(s) {
  const d = daysUntil(s.session_date);
  const cls = d <= 0 ? 'today' : d <= 3 ? 'soon' : 'calm';
  return `<div class="countdown glass ${cls}" id="countdown" data-target="${s.session_date}T${(s.session_time || '13:00:00').slice(0, 8)}+08:00" role="timer" aria-label="Time until ${esc(s.title)}"></div>`;
}
function startCountdown() {
  clearInterval(tickTimer);
  const el = $('#countdown');
  if (!el) return;
  const target = new Date(el.dataset.target);
  const prev = {};
  const update = () => {
    if (!document.body.contains(el)) { clearInterval(tickTimer); return; }
    const diff = Math.floor((target - Date.now()) / 1000);
    if (diff <= 0) {
      el.innerHTML = `<span class="cd-done">${diff > -4 * 3600 ? 'The session is starting or in progress.' : 'Session time has passed. Close it after the meeting.'}</span>`;
      clearInterval(tickTimer); return;
    }
    const parts = { days: Math.floor(diff / 86400), hours: Math.floor((diff % 86400) / 3600), min: Math.floor((diff % 3600) / 60), sec: diff % 60 };
    if (!el.querySelector('.cd-unit')) {
      el.innerHTML = ['days', 'hours', 'min', 'sec'].map((k, i) => `${i ? '<span class="cd-sep" aria-hidden="true">:</span>' : ''}<span class="cd-unit"><span class="cd-num" data-k="${k}"></span><span class="cd-label">${k}</span></span>`).join('');
    }
    Object.keys(parts).forEach((k) => {
      const v = pad(parts[k]);
      if (prev[k] === v) return;
      prev[k] = v;
      const node = el.querySelector(`[data-k="${k}"]`);
      node.textContent = v;
      if (!reduced()) { node.classList.remove('cd-tick'); void node.offsetWidth; node.classList.add('cd-tick'); }
    });
  };
  update();
  tickTimer = setInterval(update, 1000);
}
function relDays(d) {
  if (d > 1) return `In ${d} days`;
  if (d === 1) return 'Tomorrow';
  if (d === 0) return 'Today';
  return `${plural(-d, 'day')} ago. Not closed yet`;
}

// ======================================================================
// Views
// ======================================================================
function viewDashboard() {
  const ns = nextSession();
  let hero;
  if (ns) {
    const onAgenda = D.resolutions.filter((r) => r.session_id === ns.id && r.status === 'submitted');
    const missing = onAgenda.filter((r) => !r.file_path).length;
    hero = `<section class="hero"><div class="hero-top"><div class="hero-text">
        <p class="hero-kicker">Next session, ${esc(ns.title)}</p>
        <h1>${fmtLong(ns.session_date)}</h1>
        <p class="hero-sub">${relDays(daysUntil(ns.session_date))}, ${fmtTime(ns.session_time)}. ${plural(agendaOf(ns.id).length, 'agenda item')}, ${plural(onAgenda.length, 'resolution')} submitted${missing ? `, ${missing} still without a file` : ''}.</p>
      </div>${countdownHtml(ns)}</div>${docket()}</section>`;
  } else {
    hero = `<section class="hero"><h1>No upcoming session</h1>
      <p class="hero-sub">${isAdmin() ? 'Create the next submission session so members can submit resolutions.' : 'The Communication Committee hasn\'t opened the next submission period yet. You\'ll get an email when it does.'}</p>
      ${isAdmin() ? '<a class="btn" href="#/session-form">Add session</a>' : ''}${docket()}</section>`;
  }
  let body;
  if (isAdmin()) {
    const pending = D.members.filter((m) => m.status === 'pending');
    const flagged = D.resolutions.filter(isFlagged);
    const waiting = D.resolutions.filter((r) => r.status === 'presented');
    const missing = D.resolutions.filter((r) => r.status === 'submitted' && !r.file_path);
    const block = (title, note, list, empty) => `<section class="block"><div class="block-head"><h2>${title}</h2><p>${note}</p></div>
      ${list.length ? `<div class="rows stagger">${list.map(resoRow).join('')}</div>` : `<p class="quiet">${empty}</p>`}</section>`;
    body = (pending.length && isSuper() ? `<section class="block"><div class="notice"><strong>${plural(pending.length, 'account')} waiting for approval.</strong> ${pending.map((m) => esc(m.full_name)).join(', ')}. <a href="#/members">Review accounts</a></div></section>` : '') +
      block('Flagged carry-overs', 'Carried over twice or more. Follow up with the author.', flagged, 'Nothing flagged. Every resolution is on track.') +
      block('Waiting to be published', 'Presented in session. Review the summary, then publish to the public website.', waiting, 'Nothing waiting. Everything presented is published.') +
      block('Missing files', 'Submitted without the final file. Authors get reminders automatically.', missing, 'Every submitted resolution has a file.');
  } else {
    const mine = D.resolutions.filter((r) => r.author_id === st.uid && r.status !== 'archived');
    body = `<section class="block"><div class="block-head"><h2>Your resolutions</h2><a class="btn" href="#/submit">Submit a resolution</a></div>
      ${mine.length ? `<div class="rows stagger">${mine.map(resoRow).join('')}</div>` : emptyState('You haven\'t submitted a resolution yet. Submit one while submissions are open for a session.')}</section>`;
  }
  return hero + body;
}

const listFilters = { q: '', status: '', cat: '', session: '' };
function filteredResos() {
  const q = listFilters.q.toLowerCase();
  return D.resolutions.filter((r) =>
    (!listFilters.status || (listFilters.status === 'flagged' ? isFlagged(r) : r.status === listFilters.status)) &&
    (!listFilters.cat || r.category_id === listFilters.cat) &&
    (!listFilters.session || r.session_id === listFilters.session) &&
    (!q || [r.number, r.title, r.summary, (r.tags || []).join(' '), authorName(r)].join(' ').toLowerCase().includes(q)));
}
const resoListHtml = () => { const l = filteredResos(); return l.length ? l.map(resoRow).join('') : emptyState(D.resolutions.length ? 'No resolutions match these filters. Clear the search or pick a different status.' : 'No resolutions yet. Submitted resolutions appear here.'); };
function viewResolutions() {
  const opt = (v, label, cur) => `<option value="${v}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  return `<div class="page-head"><h1>All resolutions</h1><a class="btn" href="#/submit">Submit a resolution</a></div>
    <div class="filters">
      <label class="grow">Search<input type="search" data-filter="q" value="${esc(listFilters.q)}" placeholder="Title, number, author or keyword"></label>
      <label>Status<select data-filter="status">${opt('', 'Any status', listFilters.status)}${Object.keys(STATUS).map((k) => opt(k, STATUS[k], listFilters.status)).join('')}${opt('flagged', 'Flagged carry-overs', listFilters.status)}</select></label>
      <label>Category<select data-filter="cat">${opt('', 'Any category', listFilters.cat)}${D.categories.map((c) => opt(c.id, c.name, listFilters.cat)).join('')}</select></label>
      <label>Session<select data-filter="session">${opt('', 'Any session', listFilters.session)}${sortedSessions().map((s) => opt(s.id, `${s.title}, ${fmt(s.session_date)}`, listFilters.session)).join('')}</select></label>
    </div>
    <div class="rows stagger" id="reso-list">${resoListHtml()}</div>`;
}

function stepper(r) {
  const steps = [['Submitted', r.submitted_at], ['Presented', r.presented_at], ['Published', r.published_at]];
  const at = { submitted: 0, rejected: 0, presented: 1, published: 2, archived: 2 }[r.status];
  const anim = st.celebrate === r.id;
  return `<ol class="stepper">${steps.map(([label, date], i) => {
    const cls = [];
    if (i <= at) cls.push('done');
    if (i === at) cls.push('current');
    if (i < at) cls.push(anim && i === at - 1 ? 'fill' : 'line-done');
    if (anim && i === at) cls.push('arrive');
    return `<li class="${cls.join(' ')}"${i === at ? ' aria-current="step"' : ''}><span class="step-dot">${ICON.check}</span><span>${label}</span><small>${date ? fmt(date) : ''}</small></li>`;
  }).join('')}</ol>`;
}

async function docPreview(r, canUpload) {
  if (!r.file_path) return canUpload ? dropzone('dz-main', { uploadFor: r.id, label: 'No file yet. Drop the final file here' }) : emptyState('No file uploaded yet.');
  const [view, dl] = await Promise.all([signedUrl(r.file_path), signedUrl(r.file_path, r.file_name || true)]);
  const line = `<p class="file-line"><span class="file-kind${r.file_type === 'pdf' ? '' : ' word'}">${r.file_type === 'pdf' ? 'PDF' : 'Word'}</span>${esc(r.file_name)}${dl ? ` <a href="${dl}">Download</a>` : ''}</p>`;
  if (r.file_type === 'pdf' && view) return line + `<iframe class="pdf" src="${view}" title="${esc(r.file_name)}"></iframe>`;
  if (canPreviewWord(r.file_name) && view) return line + `<section class="word-view" data-word-url="${esc(view)}" aria-label="${esc(r.file_name)}"></section>`;
  return line + '<p class="quiet">Old .doc files can\'t be shown here. Download it to read it, or upload it as .docx or PDF.</p>';
}

function aiPanel(r) {
  const sim = ai.similar(r.title + ' ' + (r.tags || []).join(' '), D.resolutions, r.id);
  const summary = r.summary
    ? `<p>${esc(r.summary)}</p><p class="quiet">${r.summary_status === 'approved' ? 'Approved. This summary is on the public website.' : 'Draft. It goes public only after the Communication Committee approves it.'}</p>`
    : '<p class="quiet">No summary yet.</p>';
  const canAsk = r.summary_status !== 'approved' && (r.author_id === st.uid || isAdmin());
  return `<section class="panel ai"><h2>Summary and tags <span class="sim">auto-drafted</span></h2>
    ${summary}
    ${canAsk ? `<button type="button" class="btn btn-quiet btn-sm" data-action="ai-summary" data-id="${r.id}">Redraft with AI${r.file_type === 'pdf' ? ' from the PDF' : ''}</button>` : ''}
    <h3>Tags</h3><p class="tags">${(r.tags || []).length ? r.tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('') : '<span class="quiet">None</span>'}</p>
    <h3>Similar resolutions</h3>
    ${sim.length ? `<ul class="similar">${sim.map(({ r: x }) => `<li><a href="#/resolution/${x.id}">${esc(x.number)}</a> ${esc(x.title)}</li>`).join('')}</ul>` : '<p class="quiet">No similar resolutions found.</p>'}</section>`;
}

function actionsPanel(r) {
  const mine = r.author_id === st.uid;
  const parts = [];
  if (isAdmin() || (mine && r.status === 'submitted')) {
    parts.push(`<div class="act"><label class="act-label" for="title-edit">Title</label>
      <input id="title-edit" maxlength="200" value="${esc(r.title)}">
      <p class="quiet">Write it the way students should read it, not the file name.</p>
      <button type="button" class="btn btn-quiet btn-sm" data-action="save-title" data-id="${r.id}">Save title</button></div>`);
  }
  if (r.status === 'submitted' && (mine || isAdmin()) && r.file_path) {
    parts.push(`<div class="act"><p>Revised the resolution? Drop the new file to replace it.</p>${dropzone('dz-side', { uploadFor: r.id, label: 'Replace file' })}</div>`);
  }
  if (isAdmin() && (r.status === 'submitted' || r.status === 'rejected')) {
    const rv = r.review_status || 'pending';
    parts.push(`<div class="act"><label class="act-label" for="review-note">Review</label>
      <p class="quiet">Now: ${REVIEW[rv]}. The author is emailed your decision.</p>
      <textarea id="review-note" rows="3" maxlength="1000" placeholder="Reason or note for the author. Required when rejecting.">${esc(r.review_note)}</textarea>
      <div class="btn-row">${rv !== 'approved' ? `<button type="button" class="btn btn-sm" data-action="review" data-decision="approved" data-id="${r.id}">Approve</button>` : ''}
        ${rv !== 'rejected' ? `<button type="button" class="btn btn-quiet btn-sm" data-action="review" data-decision="rejected" data-id="${r.id}">Reject</button>` : ''}
        ${rv !== 'pending' ? `<button type="button" class="btn btn-quiet btn-sm" data-action="review" data-decision="pending" data-id="${r.id}">Set back to awaiting review</button>` : ''}</div></div>`);
  }
  if (isAdmin() && r.status === 'submitted') {
    parts.push(`<div class="act"><p>Presented during the session? Record it here.</p><button type="button" class="btn" data-action="present" data-id="${r.id}">Mark as presented</button></div>`);
  }
  if (isAdmin() && r.status === 'presented') {
    parts.push(`<div class="act"><label class="act-label" for="summary-edit">Summary for the public website</label>
      <textarea id="summary-edit" rows="6">${esc(r.summary)}</textarea>
      <p class="quiet">Edit the draft so it states what the resolution does, then publish.</p>
      <button type="button" class="btn" data-action="publish" data-id="${r.id}">Approve summary and publish</button></div>`);
  }
  if (isAdmin() && r.status === 'published') {
    parts.push(`<div class="act"><label class="act-label" for="summary-edit">Summary on the public website</label><textarea id="summary-edit" rows="5">${esc(r.summary)}</textarea>
      <div class="btn-row"><button type="button" class="btn btn-quiet" data-action="save-summary" data-id="${r.id}">Save summary</button>
      <button type="button" class="btn btn-quiet" data-action="archive" data-id="${r.id}">Archive</button>
      <a class="btn btn-quiet" href="/resolution.html?id=${r.id}" target="_blank" rel="noopener">View public page</a></div></div>`);
  }
  if (isAdmin() && r.status === 'archived') {
    parts.push(`<div class="act"><p>Archived resolutions stay on the public website, marked as archived.</p><button type="button" class="btn btn-quiet" data-action="restore" data-id="${r.id}">Restore to published</button></div>`);
  }
  if (isSuper()) {
    parts.push(`<div class="act"><p>${['published', 'archived'].includes(r.status) ? 'Deleting removes it from the public website too.' : 'Deleting removes it and its file for good.'} This can't be undone.</p>
      <button type="button" class="btn btn-quiet btn-sm danger-text" data-action="delete-reso" data-id="${r.id}">Delete resolution</button></div>`);
  }
  return parts.length ? `<section class="panel"><h2>Actions</h2>${parts.join('')}</section>` : '';
}

async function viewResolution(id) {
  const r = reso(id);
  if (!r) return emptyState('This resolution doesn\'t exist or you can\'t see it.', '<a class="btn" href="#/resolutions">See all resolutions</a>');
  const { data: events } = await sb.from('resolution_events').select('*, actor:profiles(full_name)').eq('resolution_id', id).order('created_at', { ascending: false });
  const s = sess(r.session_id);
  const where = r.status === 'rejected' ? (s ? `Submitted for ${s.title}. Rejected by the Communication Committee` : 'Rejected by the Communication Committee')
    : r.status === 'submitted'
    ? (s ? `Submitted for ${s.title}, ${fmtLong(s.session_date)}` : 'Waiting for the next session to be scheduled')
    : (s ? `Presented at ${s.title}, ${fmt(s.session_date)}` : '');
  const canUpload = r.status === 'submitted' && (r.author_id === st.uid || isAdmin());
  const lateNote = canUpload && s && !r.file_path && closesAt(s) < new Date() ? '<div class="notice">Submissions for this session have closed. You can still upload the file, but it will be marked late.</div>' : '';
  const reviewNote = r.review_note && r.review_status !== 'pending'
    ? `<div class="notice${r.review_status === 'rejected' ? '' : ' info'}"><strong>${r.review_status === 'rejected' ? 'Rejected' : 'Approved'}${r.reviewed_at ? ` on ${fmt(r.reviewed_at)}` : ''}.</strong> ${esc(r.review_note)}</div>` : '';
  return `<a class="back" href="#/resolutions">All resolutions</a>
    <header class="doc-head"><p class="num-big">${esc(r.number)}</p><h1>${esc(r.title)}</h1>
      <p class="meta">${esc(authorName(r))}, ${esc(catName(r.category_id))}. ${esc(where)}.</p>
      <div class="row-badges">${badges(r)}</div></header>
    ${reviewNote}${lateNote}
    ${stepper(r)}
    <div class="detail-grid">
      <div class="detail-main">${await docPreview(r, canUpload)}
        <section class="block"><h2>History</h2>
          <ol class="history">${(events || []).map((h) => `<li><time>${fmt(h.created_at)}</time><span>${esc(h.text)}</span><small>${esc(h.actor ? h.actor.full_name : 'System')}</small></li>`).join('') || '<li><span class="quiet">No history yet.</span></li>'}</ol>
        </section></div>
      <aside class="detail-side">${actionsPanel(r)}${aiPanel(r)}</aside>
    </div>`;
}

function viewSubmit() {
  const ns = sessionForNew();
  const head = '<div class="page-head"><h1>Submit a resolution</h1></div>';
  if (!ns) {
    const soon = upcoming().filter(notYetOpen).sort((a, b) => opensAt(a) - opensAt(b))[0];
    const last = [...D.sessions].filter((s) => hasPeriod(s) && opensAt(s) <= new Date()).sort((a, b) => closesAt(a) - closesAt(b)).pop();
    const msg = soon
      ? `<p><strong>Submissions for ${esc(soon.title)} open ${fmtWhen(opensAt(soon))}</strong> and close ${fmtWhen(closesAt(soon))}.</p><p class="quiet">You'll get an email and a notification when they open.</p>`
      : `<p><strong>The submission period has officially closed${last ? ` for ${esc(last.title)}, on ${fmtWhen(closesAt(last))}` : ''}.</strong></p><p class="quiet">The form is turned off until the Communication Committee opens the next submission period. You'll get an email when it does.</p>`;
    return `${head}<section class="submit-closed glass">${msg}${isAdmin() ? '<a class="btn" href="#/submission-form">Add submission period</a>' : ''}</section>${mySubmissions()}`;
  }
  const soon = closesAt(ns) - new Date() < 86400000;
  const mineHere = D.resolutions.filter((r) => r.session_id === ns.id && r.author_id === st.uid && r.status !== 'rejected').length;
  return `${head}
    <section class="window-card glass${soon ? ' is-soon' : ''}">
      <div><p class="window-kicker">Open for submissions</p><h2>${esc(ns.title)}</h2>
        <p>Session on ${fmtLong(ns.session_date)}, ${fmtTime(ns.session_time)}.</p>
        ${ns.description ? `<p class="window-desc">${esc(ns.description)}</p>` : ''}
        <p class="window-due">Deadline: <strong>${fmtWhen(closesAt(ns))}</strong> (Philippine time)${mineHere ? `. You've submitted ${plural(mineHere, 'resolution')} for this session` : ''}.</p></div>
      <div class="deadline-clock" data-deadline="${closesAt(ns).toISOString()}" role="timer" aria-label="Time left to submit"></div>
    </section>
    ${!mineHere && ['senator', 'governor'].includes(st.me.role) ? (saidNone(ns, st.uid)
      ? `<div class="none-card glass is-set"><p><strong>You said you have no resolution for ${esc(ns.title)}.</strong> Deadline reminders are off for you. If you write one after all, just submit it below.</p>
          <button type="button" class="btn btn-quiet btn-sm" data-action="no-reso-undo" data-id="${ns.id}">Undo</button></div>`
      : `<div class="none-card glass"><p><strong>No resolution this session?</strong> Let the Communication Committee know, and the reminder emails stop.</p>
          <button type="button" class="btn btn-quiet btn-sm" data-action="no-reso" data-id="${ns.id}">I have no resolution</button></div>`) : ''}
    <form class="form" data-form="submit" novalidate>
      <input type="hidden" name="session" value="${ns.id}">
      <label for="f-title">Title</label>
      <input id="f-title" name="title" data-live="title" required maxlength="200" placeholder="e.g. Extending canteen hours during exam week" autocomplete="off">
      <div id="dupe-warn" aria-live="polite"></div>
      <label for="f-cat">Category</label>
      <select id="f-cat" name="category">${D.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
      <div id="cat-suggest" class="suggest" aria-live="polite"></div>
      <label for="f-tags">Tags <span class="opt">optional, separate with commas</span></label>
      <input id="f-tags" name="tags" placeholder="e.g. canteen, exams">
      <div id="tag-suggest" class="suggest"></div>
      <label for="f-file">File <span class="opt">optional for now</span></label>
      ${dropzone('f-file', { name: 'file', label: 'Drop the resolution file here' })}
      <p class="quiet">Don't have the final file yet? Submit without it before the deadline, then upload it later. You'll get reminders by email and in the portal.</p>
      <p id="form-error" class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn" type="submit">Submit resolution</button><a class="btn btn-quiet" href="#/dashboard">Cancel</a></div>
    </form>${mySubmissions()}`;
}

// The signed-in member's own submissions, newest first
function mySubmissions() {
  const mine = D.resolutions.filter((r) => r.author_id === st.uid).sort((a, b) => (b.submitted_at || '').localeCompare(a.submitted_at || ''));
  return `<section class="block"><div class="block-head"><h2>My submissions</h2><p>Status and history of everything you've submitted.</p></div>
    ${mine.length ? `<table class="table"><thead><tr><th scope="col">Resolution</th><th scope="col">Session</th><th scope="col">Submitted</th><th scope="col">Status</th></tr></thead><tbody>
      ${mine.map((r) => { const s = sess(r.session_id); return `<tr><td><a href="#/resolution/${r.id}"><strong>${esc(r.number)}</strong></a><small>${esc(r.title)}</small></td>
        <td>${s ? esc(s.title) : '–'}</td><td>${r.submitted_at ? fmtWhen(new Date(r.submitted_at)) : '–'}</td>
        <td><div class="row-badges">${badges(r)}</div>${r.review_status === 'rejected' && r.review_note ? `<small>Reason: ${esc(r.review_note)}</small>` : ''}</td></tr>`; }).join('')}
    </tbody></table>` : '<p class="quiet">You haven\'t submitted anything yet.</p>'}</section>`;
}

// Live "time left" on the submit page. When it hits zero the page re-renders and the form turns off.
let deadlineTimer = null;
function startDeadlineClock() {
  clearInterval(deadlineTimer);
  const el = $('[data-deadline]');
  if (!el) return;
  const end = new Date(el.dataset.deadline);
  const tick = () => {
    if (!document.body.contains(el)) { clearInterval(deadlineTimer); return; }
    const s = Math.floor((end - Date.now()) / 1000);
    if (s <= 0) { clearInterval(deadlineTimer); toast('The submission period has closed.'); render(); return; }
    const d = Math.floor(s / 86400); const h = Math.floor((s % 86400) / 3600); const m = Math.floor((s % 3600) / 60); const sec = s % 60;
    el.innerHTML = `<span class="dc-num">${d ? `${d}d ` : ''}${pad(h)}:${pad(m)}:${pad(sec)}</span><span class="dc-label">left to submit</span>`;
    el.classList.toggle('is-urgent', s < 3 * 3600);
  };
  tick();
  deadlineTimer = setInterval(tick, 1000);
}

function viewSessions() {
  const list = sortedSessions().reverse();
  const ns = nextSession();
  const windowText = (s) => !hasPeriod(s) ? 'No submission period set yet'
    : isOpen(s) ? `Submissions open until ${fmtWhen(closesAt(s))}`
    : notYetOpen(s) ? `Submissions open ${fmtWhen(opensAt(s))}, close ${fmtWhen(closesAt(s))}`
    : `Submissions closed ${fmtWhen(closesAt(s))}${s.closed_at && new Date(s.closed_at) <= closesAt(s) ? ' by the Committee' : ''}`;
  const windowChip = (s) => s.status === 'held' ? chip('muted', 'Held') : !hasPeriod(s) ? chip('muted', 'No submission period') : isOpen(s) ? chip('st-presented', 'Open for submissions') : notYetOpen(s) ? chip('amber', 'Opens soon') : chip('muted', 'Submissions closed');
  return `<div class="page-head"><h1>Sessions & agenda</h1>${isAdmin() ? `<div class="btn-row"><a class="btn btn-quiet" href="#/session-form">Add session</a>${upcoming().length ? '<a class="btn" href="#/submission-form">Add submission period</a>' : ''}</div>` : ''}</div>
    <p class="lede">${isAdmin() ? 'First add the session (its date and time). Then add a submission period for it: when submissions open, the deadline, and the reminder schedule. ' : ''}Submissions open and close on schedule even when no one is logged in, and members are emailed when they open, before they close (only those who haven't submitted) and when they close. When a session is held, anything not presented moves to the following session.</p>
    <div class="rows stagger">${list.length ? list.map((s) => {
      const rs = D.resolutions.filter((r) => r.session_id === s.id);
      const submitted = rs.filter((r) => r.status === 'submitted').length;
      const items = agendaOf(s.id).length;
      const presented = rs.filter((r) => ['presented', 'published', 'archived'].includes(r.status)).length;
      const canClose = isAdmin() && s.status === 'upcoming' && s.session_date <= todayPH();
      const manual = isAdmin() && s.status === 'upcoming';
      return `<div class="row session-row${s === ns ? ' is-next' : ''}">
        <span class="num">${fmt(s.session_date, { day: 'numeric', month: 'short', year: undefined })}</span>
        <span class="row-main"><span class="row-title">${esc(s.title)}</span><span class="row-meta">${fmtLong(s.session_date)}, ${fmtTime(s.session_time)}. ${s.status === 'held' ? `${plural(presented, 'resolution')} presented` : `${plural(items, 'agenda item')}, ${plural(submitted, 'resolution')} submitted. ${windowText(s)}`}</span></span>
        <span class="row-badges">${windowChip(s)}
          ${isAdmin() && hasPeriod(s) ? `<a class="btn btn-quiet btn-sm" href="#/submissions/${s.id}">Submissions</a>` : ''}
          <a class="btn btn-quiet btn-sm" href="#/agenda/${s.id}">Agenda</a>
          ${manual ? `<a class="btn btn-quiet btn-sm" href="#/session-form/${s.id}">Edit session</a>` : ''}
          ${manual ? `<a class="btn ${hasPeriod(s) ? 'btn-quiet ' : ''}btn-sm" href="#/submission-form/${s.id}">${hasPeriod(s) ? 'Edit submission period' : 'Add submission period'}</a>` : ''}
          ${manual && isOpen(s) ? `<button type="button" class="btn btn-quiet btn-sm" data-action="close-submissions" data-id="${s.id}">Close submissions</button>` : ''}
          ${manual && s.closed_at && !isOpen(s) && !notYetOpen(s) && (!s.submission_deadline || new Date(s.submission_deadline) > new Date()) ? `<button type="button" class="btn btn-quiet btn-sm" data-action="reopen-submissions" data-id="${s.id}">Reopen submissions</button>` : ''}
          ${canClose ? `<button type="button" class="btn btn-sm" data-action="close-session" data-id="${s.id}">Close session</button>` : ''}
          ${isSuper() ? `<button type="button" class="btn btn-quiet btn-sm danger-text" data-action="delete-session" data-id="${s.id}">Delete session</button>` : ''}</span></div>`;
    }).join('') : emptyState(isAdmin() ? 'No sessions yet. Add the first session, then add a submission period for it.' : 'No sessions scheduled yet.', isAdmin() ? '<a class="btn" href="#/session-form">Add session</a>' : '')}</div>`;
}

const v = (x) => (x ? esc(x) : '');
const heldNote = () => emptyState('This session was already held, so it can\'t be edited.', '<a class="btn" href="#/sessions">See all sessions</a>');
const missingNote = () => emptyState('This session doesn\'t exist.', '<a class="btn" href="#/sessions">See all sessions</a>');

// Committee: add or edit a session (just the meeting: title, date, time)
function viewSessionForm(id) {
  const s = id ? sess(id) : null;
  if (id && !s) return missingNote();
  if (s && s.status === 'held') return heldNote();
  return `<a class="back" href="#/sessions">Sessions</a>
    <div class="page-head"><h1>${s ? `Edit ${esc(s.title)}` : 'Add session'}</h1></div>
    <form class="form" data-form="save-session" data-id="${s ? s.id : ''}" novalidate>
      <label for="ss-title">Session title</label>
      <input id="ss-title" name="title" required maxlength="120" value="${v(s && s.title)}" placeholder="e.g. Regular Session 3">
      <div class="form-grid">
        <div><label for="ss-date">Session date</label><input id="ss-date" type="date" name="date" required value="${v(s && s.session_date)}"></div>
        <div><label for="ss-time">Session time</label><input id="ss-time" type="time" name="time" required value="${s ? (s.session_time || '13:00').slice(0, 5) : '13:00'}"></div>
      </div>
      <p class="quiet">${s ? '' : 'Members can\'t submit for this session yet. After saving, add a submission period for it.'}</p>
      <p id="form-error" class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn" type="submit">${s ? 'Save session' : 'Add session'}</button><a class="btn btn-quiet" href="#/sessions">Cancel</a></div>
    </form>`;
}

// Committee: add or edit the submission period of a session (opening, deadline, reminders)
function viewSubmissionForm(id) {
  const choices = upcoming();
  const s = id ? sess(id) : (choices.find((x) => !hasPeriod(x)) || choices[0] || null);
  if (id && !s) return missingNote();
  if (!s) return emptyState('Add a session first. A submission period belongs to a session.', '<a class="btn" href="#/session-form">Add session</a>');
  if (s.status === 'held') return heldNote();
  const has = hasPeriod(s);
  return `<a class="back" href="#/sessions">Sessions</a>
    <div class="page-head"><h1>${has ? 'Edit submission period' : 'Add submission period'}</h1></div>
    <form class="form" data-form="save-period" novalidate>
      <label for="sp-session">For session</label>
      ${id ? `<input type="hidden" name="session" value="${s.id}"><p class="due-note"><strong>${esc(s.title)}</strong>, ${fmtLong(s.session_date)}, ${fmtTime(s.session_time)}</p>`
        : `<select id="sp-session" name="session" data-period-session>${choices.map((x) => `<option value="${x.id}"${x === s ? ' selected' : ''}>${esc(x.title)}, ${fmt(x.session_date)}${hasPeriod(x) ? ' (has a submission period)' : ''}</option>`).join('')}</select>`}
      <div class="form-grid">
        <div><label for="sp-open">Submissions open</label><input id="sp-open" type="datetime-local" name="opens" required value="${has ? toLocalInput(opensAt(s)) : toLocalInput(new Date())}"></div>
        <div><label for="sp-due">Submission deadline</label><input id="sp-due" type="datetime-local" name="deadline" required value="${has && s.submission_deadline ? toLocalInput(new Date(s.submission_deadline)) : ''}"></div>
      </div>
      <label for="sp-desc">Description <span class="opt">optional, included in the opening email</span></label>
      <textarea id="sp-desc" name="description" rows="3" maxlength="1000" placeholder="e.g. Priority topics, format reminders">${v(s.description)}</textarea>
      <label for="sp-remind">Reminder emails <span class="opt">hours before the deadline, separated by commas</span></label>
      <input id="sp-remind" name="reminders" value="${(s.reminder_hours || [72, 24, 3]).join(', ')}" placeholder="72, 24, 3" aria-describedby="sp-remind-say">
      <p class="remind-say" id="sp-remind-say" aria-live="polite">${remindSay((s.reminder_hours || [72, 24, 3]).join(','))}</p>
      <p class="quiet">All times are Philippine time. The deadline must be before the session starts. Every member is emailed when submissions open and when they close. Reminders go only to senators and the Governor who haven't submitted yet. Changing the deadline later emails everyone the new one.</p>
      <p id="form-error" class="form-error" role="alert"></p>
      <div class="btn-row"><button class="btn" type="submit">${has ? 'Save submission period' : 'Add submission period'}</button><a class="btn btn-quiet" href="#/sessions">Cancel</a></div>
    </form>`;
}

// Committee: everything submitted for one session, plus who hasn't submitted
function viewSubmissions(id) {
  const s = sess(id);
  if (!s) return emptyState('This session doesn\'t exist.', '<a class="btn" href="#/sessions">See all sessions</a>');
  const rs = D.resolutions.filter((r) => r.session_id === s.id).sort((a, b) => (a.submitted_at || '').localeCompare(b.submitted_at || ''));
  const none = authorsList().filter((m) => !submittedFor(s, m.id) && saidNone(s, m.id));
  const missing = authorsList().filter((m) => !submittedFor(s, m.id) && !saidNone(s, m.id));
  const count = (f) => rs.filter(f).length;
  const tiles = [
    ['Submitted', rs.length], ['Awaiting review', count((r) => r.status === 'submitted' && r.review_status === 'pending')],
    ['Approved', count((r) => r.review_status === 'approved')], ['Rejected', count((r) => r.review_status === 'rejected')],
    ['Late', count(isLate)], ['No resolution', none.length], ['Not responded', missing.length],
  ];
  return `<a class="back" href="#/sessions">Sessions</a>
    <div class="page-head"><h1>Submissions for ${esc(s.title)}</h1><a class="btn btn-quiet" href="#/submission-form/${s.id}">Edit submission period</a></div>
    <p class="lede">${!hasPeriod(s) ? 'No submission period set yet.' : isOpen(s) ? `Open until ${fmtWhen(closesAt(s))}.` : notYetOpen(s) ? `Opens ${fmtWhen(opensAt(s))}.` : `Closed ${fmtWhen(closesAt(s))}.`} Session on ${fmtLong(s.session_date)}.</p>
    <div class="kpis">${tiles.map(([k, n]) => `<div class="kpi glass"><span class="kpi-num">${n}</span><span class="kpi-label">${k}</span></div>`).join('')}</div>
    <section class="block"><div class="block-head"><h2>Submissions</h2><p>Open one to read it, approve or reject it.</p></div>
    ${rs.length ? `<table class="table"><thead><tr><th scope="col">Resolution</th><th scope="col">Author</th><th scope="col">Submitted</th><th scope="col">Status</th></tr></thead><tbody>
      ${rs.map((r) => `<tr><td><a href="#/resolution/${r.id}"><strong>${esc(r.number)}</strong></a><small>${esc(r.title)}</small></td><td>${esc(authorName(r))}</td>
        <td>${r.submitted_at ? fmtWhen(new Date(r.submitted_at)) : '–'}<small>${r.file_path ? `File ${r.file_uploaded_at ? fmtWhen(new Date(r.file_uploaded_at)) : 'uploaded'}` : 'No file yet'}</small></td>
        <td><div class="row-badges">${badges(r)}</div></td></tr>`).join('')}
    </tbody></table>` : '<p class="quiet">Nothing submitted for this session yet.</p>'}</section>
    <section class="block"><div class="block-head"><h2>Not responded yet</h2><p>${isOpen(s) ? 'No submission and no "no resolution" answer. They get the reminder emails before the deadline.' : 'Senators and the Governor who neither submitted nor said they had no resolution.'}</p></div>
    ${missing.length ? `<ul class="plain-list">${missing.map((m) => `<li><strong>${esc(m.full_name)}</strong> <small>${esc(roleLabel(m))}</small></li>`).join('')}</ul>` : '<p class="quiet">Everyone has responded.</p>'}</section>
    <section class="block"><div class="block-head"><h2>No resolution this session</h2><p>They said they have no resolution, so they don't get reminders.</p></div>
    ${none.length ? `<ul class="plain-list">${none.map((m) => `<li><strong>${esc(m.full_name)}</strong> <small>${esc(roleLabel(m))}</small></li>`).join('')}</ul>` : '<p class="quiet">No one so far.</p>'}</section>`;
}

// The agenda is typed in by the Communication Committee, item by item
const agendaOf = (sid) => (D.agenda || []).filter((a) => a.session_id === sid);

// Lines typed in a box, without any "a." or "1.1." the person typed in front
const linesOf = (t, strip) => String(t || '').split('\n').map((x) => x.trim().replace(strip, '').trim()).filter(Boolean);
const ORDER_PREFIX = /^[a-z0-9]{1,2}[.)]\s+/i;
const SUB_PREFIX = /^\d+(\.\d+)*[.)]?\s+/;
const DEFAULT_GREETING = 'Good day, Legislative body!';
function announceWhen(s) {
  if (s.agenda_when) return s.agenda_when;
  const d = new Date(s.session_date + 'T00:00:00+08:00').toLocaleDateString('en-US', { month: 'long', day: '2-digit', year: 'numeric', timeZone: 'Asia/Manila' });
  const n = daysUntil(s.session_date);
  return `${d}${n === 0 ? ' (TODAY)' : n === 1 ? ' (TOMORROW)' : ''} at ${fmtTime(s.session_time)}`;
}
// Bold letters that survive pasting into Messenger or Facebook (Unicode math bold)
const uniBold = (str, A, a, zero) => [...str].map((c) => {
  const k = c.codePointAt(0);
  if (k >= 65 && k <= 90) return String.fromCodePoint(A + k - 65);
  if (k >= 97 && k <= 122) return String.fromCodePoint(a + k - 97);
  if (k >= 48 && k <= 57) return String.fromCodePoint(zero + k - 48);
  return c;
}).join('');
const serifBold = (t) => uniBold(t, 0x1D400, 0x1D41A, 0x1D7CE);
const sansBold = (t) => uniBold(t, 0x1D5D4, 0x1D5EE, 0x1D7EC);
function announcementText(s) {
  const order = linesOf(s.agenda_order, ORDER_PREFIX);
  const items = agendaOf(s.id);
  const note = linesOf(s.agenda_note, /^[•\-*]\s*/);
  const out = [serifBold('ANNOUNCEMENT'), '', s.agenda_greeting || DEFAULT_GREETING, '',
    `${serifBold('WHAT')}: ${s.agenda_what || s.title}`, `${serifBold('WHERE')}: ${s.agenda_where || '(To be finalized)'}`, `${serifBold('WHEN')}: ${announceWhen(s)}`, ''];
  if (order.length) out.push(serifBold('Order of Business') + ':', ...order.map((o, i) => `${String.fromCharCode(97 + (i % 26))}. ${o}`), '');
  if (items.length) {
    out.push(serifBold('Agenda') + ':');
    items.forEach((a, i) => {
      out.push(sansBold(`${i + 1}. ${a.title}`));
      linesOf(a.details, SUB_PREFIX).forEach((d, j) => out.push(`\t${i + 1}.${j + 1}. ${d}`));
    });
    out.push('');
  }
  if (note.length) out.push(note.length === 1 ? `${sansBold('Note')}: ${note[0]}` : `${sansBold('Note')}:\n${note.map((x) => `•\t${x}`).join('\n')}`);
  return out.join('\n').trim();
}

function agendaForm(s, a) {
  return `<form class="form agenda-form" data-form="agenda-item" data-session="${s.id}" data-id="${a ? a.id : ''}" novalidate>
    <label>Item<input name="title" required maxlength="300" value="${a ? esc(a.title) : ''}" placeholder="e.g. Privilege Speech, Committee and College reports"></label>
    <label>Sub-items <span class="opt">optional, one per line, numbered 1.1, 1.2 for you</span><textarea name="details" rows="3" maxlength="2000" placeholder="e.g. CLIFFORD M. MACHECA - DOGAD Senator">${a && a.details ? esc(a.details) : ''}</textarea></label>
    <p class="form-error" role="alert"></p>
    <div class="btn-row"><button class="btn" type="submit">${a ? 'Save item' : 'Add to agenda'}</button>${a ? '<button type="button" class="btn btn-quiet" data-action="agenda-cancel">Cancel</button>' : ''}</div>
  </form>`;
}

function viewAgenda(id) {
  const s = sess(id);
  if (!s) return emptyState('This session doesn\'t exist.', '<a class="btn" href="#/sessions">See all sessions</a>');
  const items = agendaOf(s.id);
  const admin = isAdmin();
  const item = (a, i) => (admin && st.agendaEdit === a.id
    ? `<li class="agenda-item is-editing">${agendaForm(s, a)}</li>`
    : `<li class="agenda-item" data-key="${a.id}" data-session="${s.id}"${admin ? ' draggable="true"' : ''}>
    ${admin ? `<span class="grip" aria-hidden="true" title="Drag to reorder">${ICON.grip}</span>` : ''}
    <span class="agenda-main"><strong>${esc(a.title)}</strong>${linesOf(a.details, SUB_PREFIX).map((d, j) => `<small class="agenda-sub">${i + 1}.${j + 1}. ${esc(d)}</small>`).join('')}</span>
    ${admin ? `<span class="agenda-move">
      <button type="button" class="btn btn-quiet btn-sm" data-action="agenda-move" data-id="${s.id}" data-idx="${i}" data-dir="-1"${i === 0 ? ' disabled' : ''} aria-label="Move ${esc(a.title)} up">Up</button>
      <button type="button" class="btn btn-quiet btn-sm" data-action="agenda-move" data-id="${s.id}" data-idx="${i}" data-dir="1"${i === items.length - 1 ? ' disabled' : ''} aria-label="Move ${esc(a.title)} down">Down</button>
      <button type="button" class="btn btn-quiet btn-sm" data-action="agenda-edit" data-id="${a.id}">Edit</button>
      <button type="button" class="btn btn-quiet btn-sm danger-text" data-action="agenda-remove" data-id="${a.id}">Remove</button></span>` : ''}</li>`);
  const presented = s.status === 'held' ? D.resolutions.filter((r) => r.session_id === s.id) : [];
  const order = linesOf(s.agenda_order, ORDER_PREFIX);
  const note = linesOf(s.agenda_note, /^[•\-*]\s*/);
  const posted = items.length || order.length || s.agenda_what || s.agenda_where || note.length;
  // The announcement, as members read it
  const card = `<article class="announce glass">
    <h2 class="announce-title">Announcement</h2>
    <p class="announce-greet">${esc(s.agenda_greeting || DEFAULT_GREETING)}</p>
    <dl class="announce-facts">
      <dt>What</dt><dd>${esc(s.agenda_what || s.title)}</dd>
      <dt>Where</dt><dd>${s.agenda_where ? esc(s.agenda_where) : '<span class="quiet">To be finalized</span>'}</dd>
      <dt>When</dt><dd>${esc(announceWhen(s))}</dd>
    </dl>
    ${order.length ? `<h3>Order of Business</h3><ol class="announce-order" type="a">${order.map((o) => `<li>${esc(o)}</li>`).join('')}</ol>` : ''}
    ${items.length ? `<h3>Agenda</h3><ol class="announce-agenda">${items.map((a, i) => `<li><strong>${esc(a.title)}</strong>${linesOf(a.details, SUB_PREFIX).length ? `<ul>${linesOf(a.details, SUB_PREFIX).map((d, j) => `<li><span class="sub-num">${i + 1}.${j + 1}.</span> ${esc(d)}</li>`).join('')}</ul>` : ''}</li>`).join('')}</ol>` : ''}
    ${note.length ? `<p class="announce-note"><strong>Note:</strong> ${note.length === 1 ? esc(note[0]) : ''}</p>${note.length > 1 ? `<ul class="announce-notes">${note.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}` : ''}
  </article>`;
  const v = (x) => esc(x || '');
  const details = `<form class="form" data-form="agenda-announce" data-id="${s.id}" novalidate>
    <div class="form-grid">
      <label>Greeting<input name="greeting" maxlength="200" value="${v(s.agenda_greeting)}" placeholder="${DEFAULT_GREETING}"></label>
      <label>What<input name="what" maxlength="500" value="${v(s.agenda_what)}" placeholder="${esc(s.title)}"></label>
      <label>Where<input name="where" maxlength="300" value="${v(s.agenda_where)}" placeholder="e.g. Old Board Room. Leave empty for To be finalized"></label>
      <label>When <span class="opt">leave empty to use the session date and time</span><input name="when" maxlength="200" value="${v(s.agenda_when)}" placeholder="${esc(announceWhen({ ...s, agenda_when: null }))}"></label>
    </div>
    <label>Order of Business <span class="opt">optional, one per line, lettered a, b, c for you</span><textarea name="order" rows="5" maxlength="2000" placeholder="Call to Order&#10;Prayer&#10;National Anthem&#10;University Hymn&#10;Roll Call&#10;Reading and Approval of Previous Minutes&#10;Business of the Day">${v(s.agenda_order)}</textarea></label>
    <label>Note <span class="opt">optional, one per line</span><textarea name="note" rows="2" maxlength="2000" placeholder="e.g. Wear business attire.">${v(s.agenda_note)}</textarea></label>
    <p class="form-error" role="alert"></p>
    <div class="btn-row"><button class="btn" type="submit">Save announcement</button></div>
  </form>`;
  const editor = `${items.length ? `${items.length > 1 ? '<p class="quiet">Drag items to reorder them, or use Up and Down.</p>' : ''}<ol class="agenda">${items.map(item).join('')}</ol>` : '<p class="quiet">No agenda items yet.</p>'}
    <h3 class="sub">Add an item</h3>${agendaForm(s, null)}`;
  return `<a class="back" href="#/sessions">Sessions</a>
    <div class="page-head"><h1>Agenda for ${esc(s.title)}</h1>${posted ? '<button type="button" class="btn btn-quiet" data-action="agenda-copy" data-id="' + s.id + '">Copy announcement</button>' : ''}</div>
    ${posted || admin ? card : emptyState('The Communication Committee hasn\'t posted the agenda for this session yet.')}
    ${admin ? `<section class="block"><div class="block-head"><h2>Announcement details</h2><p>Everything except the agenda items. Empty boxes use what's shown in grey.</p></div>${details}</section>
      <section class="block"><div class="block-head"><h2>Agenda items</h2><p>Numbered 1, 2, 3 in this order. Sub-items are numbered 1.1, 1.2.</p></div>${editor}</section>` : ''}
    ${presented.length ? `<section class="block"><div class="block-head"><h2>Resolutions at this session</h2></div><div class="rows">${presented.map(resoRow).join('')}</div></section>` : ''}`;
}

function viewMembers() {
  const pending = D.members.filter((m) => m.status === 'pending');
  const others = D.members.filter((m) => m.status !== 'pending');
  // Only a super admin can add, remove or change Communication Committee accounts
  const locked = (m) => m.id === st.uid || (!isSuper() && m.role === 'admin');
  const roleSel = (m) => {
    const opts = Object.keys(ROLE_NAMES).filter((r) => isSuper() || r !== 'admin' || m.role === 'admin');
    const why = m.id === st.uid ? 'You can\'t change your own role' : 'Only a super admin can change Committee accounts';
    return `<select data-member-role="${m.id}" aria-label="Role for ${esc(m.full_name)}"${locked(m) ? ` disabled title="${why}"` : ''}>${opts.map((r) => `<option value="${r}"${m.role === r ? ' selected' : ''}>${ROLE_NAMES[r]}</option>`).join('')}</select>
      ${m.role === 'governor' ? collegeSelect(`college-${m.id}`, m.college, `data-member-college="${m.id}" aria-label="College for ${esc(m.full_name)}"${isSuper() ? '' : ' disabled'}`) : ''}
      ${m.is_super ? chip('st-published', 'Super admin') : ''}`;
  };
  const actionsFor = (m) => {
    if (locked(m)) return '';
    const b = [];
    if (m.status === 'approved') b.push(`<button type="button" class="btn btn-quiet btn-sm" data-action="member-reject" data-id="${m.id}">Remove access</button>`);
    else b.push(`<button type="button" class="btn btn-quiet btn-sm" data-action="member-approve" data-id="${m.id}">Approve</button>`);
    if (isSuper() && m.role === 'admin' && m.status === 'approved') {
      b.push(`<button type="button" class="btn btn-quiet btn-sm" data-action="member-super" data-id="${m.id}">${m.is_super ? 'Remove super admin' : 'Make super admin'}</button>`);
    }
    return `<div class="btn-row">${b.join('')}</div>`;
  };
  return `<div class="page-head"><h1>Members</h1></div>
    <p class="lede">Senators and the Governor create their own accounts. Approve the real ones so they can submit resolutions and appear on the public website.
    ${isSuper() ? 'As super admin, you also decide who is on the Communication Committee and who else is a super admin.' : 'Only a super admin can add or remove Communication Committee members.'}</p>
    <section class="block"><div class="block-head"><h2>Waiting for approval</h2></div>
    ${pending.length ? `<table class="table"><thead><tr><th scope="col">Name</th><th scope="col">Signed up as</th><th scope="col">Signed up</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${pending.map((m) => `<tr><td><strong>${esc(m.full_name)}</strong><small>${esc(m.email)}${m.position_title ? `. ${esc(m.position_title)}` : ''}</small></td><td>${esc(roleLabel(m))}</td><td>${fmt(m.created_at)}</td>
        <td><div class="btn-row"><button type="button" class="btn btn-sm" data-action="member-approve" data-id="${m.id}">Approve</button><button type="button" class="btn btn-quiet btn-sm" data-action="member-reject" data-id="${m.id}">Reject</button></div></td></tr>`).join('')}
    </tbody></table>` : '<p class="quiet">No one is waiting. New sign-ups appear here and in your notifications.</p>'}</section>
    <section class="block"><div class="block-head"><h2>All members</h2><p>Members can add their own photo in My profile, or you can add it here.</p></div>
    <table class="table"><thead><tr><th scope="col">Photo</th><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>
      ${others.map((m) => `<tr><td>${photoPicker(m.id === st.uid ? 'self' : 'member', m.id, m.photo_url, m.full_name)}</td><td><strong>${esc(m.full_name)}</strong><small>${esc(m.email)}${m.position_title ? `. ${esc(m.position_title)}` : ''}</small></td><td>${roleSel(m)}</td>
        <td>${m.status === 'approved' ? chip('ok', 'Approved') : chip('coral', 'Rejected')}</td>
        <td>${actionsFor(m)}</td></tr>`).join('')}
    </tbody></table></section>`;
}

function viewStats(sessionId) {
  const pick = sessionId ? sess(sessionId) : null;
  const inScope = (r) => !pick || r.session_id === pick.id;
  const all = D.resolutions.filter(inScope);
  const authors = D.members.filter((m) => m.status === 'approved' && (['senator', 'governor'].includes(m.role) || all.some((r) => r.author_id === m.id)));
  // Completion: of the senators and Governor expected each session, how many submitted (sessions whose submissions have opened)
  const windows = (pick ? [pick] : D.sessions).filter((s) => hasPeriod(s) && opensAt(s) <= new Date());
  const expected = authorsList();
  // Members who said "no resolution" for a session aren't expected to submit for it
  const slots = windows.reduce((n, s) => n + expected.filter((m) => submittedFor(s, m.id) || !saidNone(s, m.id)).length, 0);
  const filled = windows.reduce((n, s) => n + expected.filter((m) => submittedFor(s, m.id)).length, 0);
  const kpis = [
    ['Authors', authors.length, 'Senators, the Governor and anyone who submitted'],
    ['Resolutions submitted', all.length, ''],
    ['Pending review', all.filter((r) => r.status === 'submitted' && r.review_status === 'pending').length, 'Waiting for the Committee'],
    ['Approved', all.filter((r) => r.review_status === 'approved').length, ''],
    ['Rejected', all.filter((r) => r.review_status === 'rejected').length, ''],
    ['Late', all.filter(isLate).length, 'File not in by the deadline'],
    ['Completion rate', slots ? `${Math.round((filled / slots) * 100)}%` : '–', slots ? `${filled} of ${slots} expected submissions` : 'No submission period has opened yet'],
  ];
  const opt = (v, label) => `<option value="${v}"${(v || null) === (sessionId || null) ? ' selected' : ''}>${esc(label)}</option>`;
  const head = `<div class="page-head"><h1>Author stats</h1>
      <label class="inline-select">Session<select data-stats-session>${opt('', 'All sessions')}${sortedSessions().reverse().map((s) => opt(s.id, `${s.title}, ${fmt(s.session_date)}`)).join('')}</select></label></div>
    <div class="kpis">${kpis.map(([k, n, note]) => `<div class="kpi glass"><span class="kpi-num">${n}</span><span class="kpi-label">${k}</span>${note ? `<small>${esc(note)}</small>` : ''}</div>`).join('')}</div>
    <h2 class="sub">By author</h2>`;
  const rows = authors.map((u) => {
    const rs = all.filter((r) => r.author_id === u.id);
    const done = rs.filter((r) => ['presented', 'published', 'archived'].includes(r.status));
    const onTime = done.filter((r) => !r.carry_count).length;
    return {
      u, total: rs.length, done: done.length, onTime,
      carries: rs.reduce((n, r) => n + (r.carry_count || 0), 0),
      flagged: rs.filter(isFlagged).length,
      missing: rs.filter((r) => r.status === 'submitted' && !r.file_path).length,
      pending: rs.filter((r) => r.status === 'submitted').length,
      late: rs.filter(isLate).length,
      rejected: rs.filter((r) => r.review_status === 'rejected').length,
      rate: done.length ? Math.round((onTime / done.length) * 100) : null,
    };
  }).sort((a, b) => (b.rate === null ? -1 : b.rate) - (a.rate === null ? -1 : a.rate) || a.carries - b.carries);
  const allDone = rows.reduce((n, x) => n + x.done, 0);
  const allOnTime = rows.reduce((n, x) => n + x.onTime, 0);
  return `${head}
    <p class="lede">${allDone ? `${Math.round((allOnTime / allDone) * 100)}% of presented resolutions were presented at their first scheduled session.` : 'No resolutions have been presented yet.'} On time means presented without being carried over.</p>
    <div class="stats">${rows.length ? rows.map((x, i) => {
      const level = x.rate === null || x.rate >= 75 ? '' : x.rate >= 50 ? ' low' : ' bad';
      return `<div class="stat-card" style="--i:${i}">
        <div class="stat-name"><strong>${esc(x.u.full_name)}</strong><small>${ROLE_NAMES[x.u.role]}. ${plural(x.total, 'resolution')}</small></div>
        <div class="stat-bar"><div class="bar${level}" role="img" aria-label="${x.rate === null ? 'Nothing presented yet' : `${x.rate}% on time`}"><span style="--w:${x.rate || 0}%; --i:${i}"></span></div>
          <small>${x.rate === null ? 'Nothing presented yet' : `${x.onTime} of ${x.done} presented on time`}</small></div>
        <div class="stat-nums"><span class="stat-rate">${x.rate === null ? '–' : x.rate + '%'}</span>
          ${x.carries ? chip('amber-line', plural(x.carries, 'carry-over')) : ''}${x.flagged ? chip('coral', `${x.flagged} flagged`) : ''}${x.missing ? chip('coral-line', `${x.missing} missing ${x.missing === 1 ? 'file' : 'files'}`) : ''}${x.late ? chip('coral-line', `${x.late} late`) : ''}${x.rejected ? chip('st-rejected', `${x.rejected} rejected`) : ''}${x.pending ? chip('muted', `${x.pending} pending`) : ''}</div></div>`;
    }).join('') : emptyState('Stats appear once approved members submit resolutions.')}</div>`;
}

function viewCategories() {
  return `<div class="page-head"><h1>Categories</h1></div>
    <p class="lede">Categories organize resolutions in the portal and on the public website.</p>
    <form class="inline-form" data-form="add-cat"><label class="grow">New category<input name="name" required placeholder="e.g. Sustainability"></label><button class="btn" type="submit">Add category</button></form>
    <table class="table"><thead><tr><th scope="col">Category</th><th scope="col">Resolutions</th></tr></thead><tbody>
    ${D.categories.map((c) => `<tr><td>${esc(c.name)}</td><td>${D.resolutions.filter((r) => r.category_id === c.id).length}</td></tr>`).join('')}
    </tbody></table>`;
}

// Photo picker used on My profile and Members. kind: self | member | group
function photoPicker(kind, id, url, name, wide) {
  const src = photoUrl(url);
  const label = kind === 'group' ? `${name} group photo` : `Photo of ${name}`;
  return `<div class="photo-pick">
    <span class="photo-thumb${wide ? ' wide' : ''}">${src ? `<img src="${esc(src)}" alt="${esc(label)}">` : (kind === 'group' ? '<span aria-hidden="true">No photo</span>' : PERSON)}</span>
    <span class="photo-actions">
      <label class="btn btn-quiet btn-sm">${src ? 'Change photo' : 'Upload photo'}<input type="file" class="sr-only" accept="image/jpeg,image/png,image/webp" data-photo="${kind}" data-id="${id}" aria-label="${src ? 'Change' : 'Upload'} ${esc(label)}"></label>
      ${src ? `<button type="button" class="link-btn" data-action="photo-remove" data-kind="${kind}" data-id="${id}">Remove</button>` : ''}
    </span></div>`;
}

// Gemini summary (Edge Function ai-summary). Runs in the background; if it fails or no
// key is set, the summary drafted in the browser stays and nothing breaks.
async function askAI(id, quiet = true) {
  try {
    const { data, error } = await sb.functions.invoke('ai-summary', { body: { id } });
    if (error || !data || !data.ok) {
      if (!quiet) toast(`AI summary isn't available right now${data && data.reason ? ` (${data.reason})` : ''}. The current draft stays.`, { error: true });
      return;
    }
    if (location.hash === '#/resolution/' + id) await reload();
    toast('AI drafted a summary and tags. Review them before publishing.');
  } catch (e) {
    if (!quiet) toast('AI summary failed. ' + errText(e), { error: true });
  }
}

async function savePhoto(kind, id, url) {
  let res;
  if (kind === 'self') res = await sb.from('profiles').update({ photo_url: url }).eq('id', st.uid);
  else if (kind === 'member') res = await sb.rpc('admin_set_photo', { target: id, url });
  else res = await sb.from('group_photos').upsert({ role: id, photo_url: url, updated_at: new Date().toISOString() });
  if (res.error) throw res.error;
}

async function handlePhoto(input) {
  const f = input.files[0]; if (!f) return;
  const { photo: kind, id } = input.dataset;
  const label = input.closest('label');
  busy(label, true);
  try {
    const folder = kind === 'self' ? st.uid : kind === 'member' ? id : 'groups';
    await savePhoto(kind, id, await uploadPhoto(folder, f));
    await reload();
    toast('Photo saved. It shows on the public website now.');
  } catch (e) {
    busy(label, false);
    toast('Photo not saved. ' + errText(e), { error: true });
  }
}

function viewProfile() {
  const m = st.me;
  return `<div class="page-head"><h1>My profile</h1></div>
    <p class="lede">Your photo, name and ${m.role === 'governor' ? 'college' : m.role === 'senator' ? 'department' : 'position title'} appear on the public website's member list. Use a portrait photo, taller than it is wide.</p>
    <section class="block">${photoPicker('self', m.id, m.photo_url, m.full_name)}</section>
    <form class="form" data-form="profile">
      <label for="p-name">Full name</label><input id="p-name" name="full_name" value="${esc(m.full_name)}" required>
      ${m.role === 'senator' ? `<label for="p-pos">Department <span class="opt">shown on the public website</span></label>${deptSelect('p-pos', m.position_title, 'name="position_title"')}`
        : m.role === 'admin' ? `<label for="p-pos">Position title <span class="opt">optional</span></label><input id="p-pos" name="position_title" value="${esc(m.position_title || '')}" placeholder="e.g. Head, Communication Committee">` : ''}
      <label>Email</label><input value="${esc(m.email)}" disabled>
      <label>Role</label><input value="${ROLE_NAMES[m.role]}" disabled>
      ${m.role === 'governor' ? `<label for="p-college">College <span class="opt">shown on the public website as e.g. "CITE Governor"</span></label>${collegeSelect('p-college', m.college, 'name="college"')}` : ''}
      <div class="btn-row"><button class="btn" type="submit">Save profile</button></div>
    </form>`;
}

const skeletonHtml = () => `<div aria-busy="true"><div class="sk sk-h"></div><div class="sk sk-p"></div><div class="sk-rows">${'<div class="sk sk-row"></div>'.repeat(5)}</div></div><span class="sr-only">Loading</span>`;

// ---------- Router ----------
function route() {
  const parts = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  return { page: parts[0] || 'dashboard', arg: parts[1] };
}
async function render(opts) {
  const o = opts || {};
  const { page, arg } = route();
  const superOnly = ['members', 'categories'];
  let html;
  if (superOnly.includes(page) && !isSuper()) {
    html = emptyState('Only the super admin can open this page.', '<a class="btn" href="#/dashboard">Go to your dashboard</a>');
  } else if (['stats', 'session-form', 'submission-form', 'submissions'].includes(page) && !isAdmin()) {
    html = emptyState('Only the Communication Committee can open this page.', '<a class="btn" href="#/dashboard">Go to your dashboard</a>');
  } else {
    const views = {
      dashboard: viewDashboard, resolutions: viewResolutions, resolution: () => viewResolution(arg), submit: viewSubmit,
      sessions: viewSessions, agenda: () => viewAgenda(arg), members: viewMembers, stats: () => viewStats(arg),
      'session-form': () => viewSessionForm(arg), 'submission-form': () => viewSubmissionForm(arg), submissions: () => viewSubmissions(arg),
      categories: viewCategories, profile: viewProfile,
    };
    html = await (views[page] || (() => emptyState('This page doesn\'t exist.', '<a class="btn" href="#/dashboard">Go to your dashboard</a>')))();
  }
  renderShell(page);
  const main = $('#main');
  main.innerHTML = html;
  if (o.enter && !reduced()) { main.classList.remove('page-enter'); void main.offsetWidth; main.classList.add('page-enter'); }
  else { main.classList.remove('page-enter'); $$('.stagger', main).forEach((el) => el.classList.remove('stagger')); }
  document.body.classList.remove('nav-open');
  const next = $('.docket .is-next');
  if (next) {
    const d = next.parentElement;
    const right = next.offsetLeft - d.offsetLeft + next.offsetWidth;
    d.scrollLeft = right > d.clientWidth ? next.offsetLeft - d.offsetLeft - 60 : 0;
  }
  startCountdown();
  startDeadlineClock();
  $$('[data-word-url]', main).forEach((el) => renderWord(el.dataset.wordUrl, el));
  st.celebrate = null;
}

async function navigate() {
  if (!st.me || st.me.status !== 'approved') return;
  const token = ++st.navToken;
  st.bellOpen = false;
  clearInterval(tickTimer);
  const main = $('#main');
  main.classList.remove('page-enter');
  main.innerHTML = skeletonHtml();
  try {
    await refresh();
    if (token !== st.navToken) return;
    if (st.me.status !== 'approved') { viewStatus(); return; }
    await render({ enter: true });
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  } catch (e) {
    if (token !== st.navToken) return;
    main.innerHTML = emptyState(`This page couldn't load. ${esc(errText(e))}`, '<button class="btn" type="button" data-action="reload">Try again</button>');
  }
}

// Re-fetch and redraw the current page in place (after an action)
async function reload(flipSel) {
  const before = flipSel ? captureRects(flipSel) : null;
  await refresh();
  await render();
  if (before) playFlip(flipSel, before, { duration: 900, stagger: 110 });
}

// ---------- Files ----------
function checkFile(f) {
  if (!f) return null;
  const ext = f.name.split('.').pop().toLowerCase();
  if (!MIME[ext]) return 'Upload a PDF or Word file (.pdf, .doc or .docx).';
  if (f.size > 20 * 1024 * 1024) return 'This file is over 20 MB. Upload a smaller file.';
  return null;
}
async function uploadFile(f) {
  const ext = f.name.split('.').pop().toLowerCase();
  const safe = f.name.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(-80);
  const path = `${st.uid}/${Date.now()}-${safe}`;
  const { error } = await sb.storage.from(BUCKET).upload(path, f, { contentType: MIME[ext], upsert: false });
  if (error) throw error;
  return { file_path: path, file_name: f.name, file_type: ext === 'pdf' ? 'pdf' : 'word' };
}
async function handleUpload(id, f, zone) {
  const r = reso(id);
  if (!r || !f) return;
  const err = checkFile(f);
  if (err) { toast(err, { error: true }); return; }
  if (zone) zone.insertAdjacentHTML('beforeend', '<div class="progress"><span></span></div>');
  try {
    const replacing = !!r.file_path;
    const fileFields = await uploadFile(f);
    const { error } = await sb.from('resolutions').update(fileFields).eq('id', id);
    if (error) throw error;
    await sb.from('resolution_events').insert({ resolution_id: id, actor_id: st.uid, text: `${replacing ? 'Replaced the file with' : 'Uploaded'} ${f.name}` });
    await reload();
    toast(`Uploaded ${f.name}.`);
    askAI(id);
  } catch (e) {
    toast('Upload failed. ' + errText(e), { error: true });
    const p = zone && zone.querySelector('.progress'); if (p) p.remove();
  }
}
function showChosen(zone, f) {
  const p = zone.querySelector('.dz-file');
  p.textContent = f ? `Selected: ${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)` : '';
}

// ---------- Quick search ----------
let cmdkActive = 0; let cmdkItems = [];
function searchItems(q) {
  const items = navItems().map(([id, label]) => ({ kind: 'Page', label, href: '#/' + id }));
  D.resolutions.forEach((r) => items.push({ kind: 'Resolution', label: `${r.number} ${r.title}`, sub: STATUS[r.status], href: '#/resolution/' + r.id, text: `${(r.tags || []).join(' ')} ${authorName(r)} ${catName(r.category_id)}` }));
  sortedSessions().forEach((s) => items.push({ kind: 'Session', label: s.title, sub: fmt(s.session_date), href: '#/agenda/' + s.id }));
  if (!q.trim()) {
    const ns = nextSession();
    return [...(ns ? [{ kind: 'Session', label: `${ns.title} agenda`, sub: 'Next session', href: '#/agenda/' + ns.id }] : []), ...items.filter((i) => i.kind === 'Page')].slice(0, 10);
  }
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((i) => words.every((w) => `${i.label} ${i.sub || ''} ${i.text || ''}`.toLowerCase().includes(w))).slice(0, 10);
}
function renderCmdk() {
  const q = $('#cmdk-q').value;
  cmdkItems = searchItems(q);
  cmdkActive = Math.min(cmdkActive, Math.max(0, cmdkItems.length - 1));
  $('#cmdk-list').innerHTML = cmdkItems.length ? cmdkItems.map((it, i) => `<li class="cmdk-item" role="option" id="cmdk-${i}" data-idx="${i}" aria-selected="${i === cmdkActive}">
    <span class="cmdk-kind">${it.kind}</span><span class="cmdk-label">${esc(it.label)}</span>${it.sub ? `<span class="cmdk-sub">${esc(it.sub)}</span>` : ''}</li>`).join('')
    : `<li class="cmdk-empty">Nothing matches "${esc(q)}". Try a resolution number, a title word or an author.</li>`;
  $('#cmdk-q').setAttribute('aria-activedescendant', cmdkItems.length ? 'cmdk-' + cmdkActive : '');
  const act = $('#cmdk-' + cmdkActive); if (act) act.scrollIntoView({ block: 'nearest' });
}
function openSearch() {
  if ($('#app').hidden || $('#cmdk').open) return;
  $('#cmdk-q').value = ''; cmdkActive = 0; renderCmdk();
  $('#cmdk').showModal(); $('#cmdk-q').focus();
}
function goCmdk(i) {
  const it = cmdkItems[i]; if (!it) return;
  $('#cmdk').close();
  if (location.hash === it.href) navigate(); else location.hash = it.href;
}


// ---------- Actions ----------
async function setStatus(id, status, summary, undoTo, msg) {
  const r = reso(id);
  const { error } = await sb.rpc('set_resolution_status', { rid: id, new_status: status, new_summary: summary == null ? null : summary });
  if (error) { toast(errText(error), { error: true }); return; }
  st.celebrate = ['presented', 'published'].includes(status) ? id : null;
  await reload();
  toast(msg, {
    undo: undoTo ? async () => {
      const { error: e2 } = await sb.rpc('set_resolution_status', { rid: id, new_status: undoTo, new_summary: null });
      if (e2) { toast(errText(e2), { error: true }); return; }
      await reload(); toast(`Undone. ${r.number} is ${STATUS[undoTo].toLowerCase()} again.`);
    } : null,
  });
}
async function saveAgenda(sid, ids) {
  const before = captureRects('.agenda-item');
  const { error } = await sb.rpc('order_agenda_items', { sid, ids });
  if (error) { toast(errText(error), { error: true }); return; }
  await refresh(); await render();
  playFlip('.agenda-item', before, { duration: 350 });
}
async function setMember(id, role, status, msg) {
  const { error } = await sb.rpc('admin_set_member', { target: id, new_role: role, new_status: status });
  if (error) { toast(errText(error), { error: true }); return; }
  await reload(); toast(msg);
}

const actions = {
  async logout() { await sb.auth.signOut(); location.hash = '#/login'; },
  async recheck(_, btn) {
    busy(btn, true);
    const { data } = await sb.from('profiles').select('*').eq('id', st.uid).maybeSingle();
    st.me = data;
    if (data && data.status === 'approved') { showApp(); location.hash = '#/dashboard'; navigate(); toast('You\'re approved. Welcome to the portal.'); }
    else { viewStatus(); toast('Still waiting for approval.'); }
  },
  reload: () => navigate(),
  'toggle-nav': () => document.body.classList.toggle('nav-open'),
  theme: () => { toggleTheme(); themeButton($('#theme-btn')); },
  search: openSearch,
  bell: () => { st.bellOpen = !st.bellOpen; renderBell(); },
  async 'read-all'() {
    await sb.from('notifications').update({ read: true }).eq('user_id', st.uid).eq('read', false);
    D.notes.forEach((n) => { n.read = true; }); renderBell();
  },
  async 'open-note'(id) {
    const n = D.notes.find((x) => String(x.id) === id); if (!n) return;
    st.bellOpen = false;
    if (!n.read) { n.read = true; sb.from('notifications').update({ read: true }).eq('id', n.id).then(() => {}); }
    renderBell();
    if (location.hash === n.href) navigate(); else location.hash = n.href;
  },
  async nightly(_, btn) {
    busy(btn, true);
    const before = captureRects('.slip');
    const flaggedBefore = new Set(D.resolutions.filter(isFlagged).map((r) => r.id));
    const { data, error } = await sb.rpc('run_nightly');
    busy(btn, false);
    if (error) { toast(errText(error), { error: true }); return; }
    await refresh(); await render();
    playFlip('.slip', before, { duration: 900, stagger: 110 });
    if (!reduced()) setTimeout(() => D.resolutions.filter((r) => isFlagged(r) && !flaggedBefore.has(r.id)).forEach((r) => { const el = $(`.slip[data-key="${r.id}"]`); if (el) el.classList.add('pulse-flag'); }), 700);
    const parts = [];
    if (data.closed) parts.push(`closed ${plural(data.closed, 'session')}`);
    if (data.carried) parts.push(`carried over ${plural(data.carried, 'resolution')}`);
    if (data.flagged) parts.push(`flagged ${data.flagged}`);
    parts.push(`queued ${plural(data.reminders, 'reminder')}`);
    toast(`Nightly job ${parts.join(', ')}.${data.stuck ? ` ${plural(data.stuck, 'resolution')} couldn't move because no later session exists.` : ''}`);
  },
  present: (id) => setStatus(id, 'presented', null, 'submitted', `Marked ${reso(id).number} as presented.`),
  publish(id, btn) {
    const box = $('#summary-edit');
    if (!box.value.trim()) { toast('Write a summary before publishing. Visitors see it first.', { error: true }); box.focus(); box.classList.add('shake'); setTimeout(() => box.classList.remove('shake'), 400); return; }
    busy(btn, true);
    return setStatus(id, 'published', box.value.trim(), 'presented', `Published ${reso(id).number}. It's on the public website now.`);
  },
  async 'save-summary'(id, btn) {
    busy(btn, true);
    const { error } = await sb.from('resolutions').update({ summary: $('#summary-edit').value.trim() }).eq('id', id);
    busy(btn, false);
    if (error) { toast(errText(error), { error: true }); return; }
    await reload(); toast('Summary saved.');
  },
  archive: (id) => setStatus(id, 'archived', null, 'published', `Archived ${reso(id).number}.`),
  restore: (id) => setStatus(id, 'published', null, 'archived', `Restored ${reso(id).number}.`),
  async 'close-session'(id, btn) {
    const s = sess(id);
    const left = D.resolutions.filter((r) => r.session_id === id && r.status === 'submitted').length;
    if (!confirm(`Close ${s.title}? ${left ? `${plural(left, 'resolution')} not marked as presented will move to the next session.` : 'Everything on its agenda was presented.'}`)) return;
    busy(btn, true);
    const { data, error } = await sb.rpc('close_session', { sid: id });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload();
    toast(`Closed ${s.title}.${data.carried ? ` Carried over ${plural(data.carried, 'resolution')}${data.flagged ? `, ${data.flagged} flagged` : ''}.` : ''}${data.stuck ? ' Add a later session so the rest can move.' : ''}`);
  },
  async 'no-reso'(id, btn) {
    busy(btn, true);
    const { error } = await sb.rpc('set_no_resolution', { sid: id, has_none: true });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload(); toast('Noted. You won\'t get deadline reminders for this session.');
  },
  async 'no-reso-undo'(id, btn) {
    busy(btn, true);
    const { error } = await sb.rpc('set_no_resolution', { sid: id, has_none: false });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload(); toast('Undone. Reminders are back on until you submit.');
  },
  async 'delete-reso'(id, btn) {
    const r = reso(id); if (!r) return;
    const where = ['published', 'archived'].includes(r.status) ? ' It will disappear from the public website.' : '';
    if (!confirm(`Delete ${r.number} "${r.title}" and its file for good?${where} This can't be undone.`)) return;
    busy(btn, true);
    const { data, error } = await sb.from('resolutions').delete().eq('id', id).select('id');
    if (error || !data || !data.length) { busy(btn, false); toast(error ? errText(error) : 'Only the super admin can delete resolutions.', { error: true }); return; }
    if (r.file_path) await sb.storage.from(BUCKET).remove([r.file_path]); // file goes too; the row is already gone either way
    location.hash = '#/resolutions';
    await reload(); toast(`Deleted ${r.number}.`);
  },
  async 'delete-session'(id, btn) {
    const s = sess(id);
    const n = D.resolutions.filter((r) => r.session_id === id && r.status !== 'rejected').length;
    if (n) { toast(`${s.title} has ${plural(n, 'resolution')}. Delete or move them first, so nothing is lost.`, { error: true }); return; }
    if (!confirm(`Delete ${s.title}? This removes the session and its submission period. It can't be undone.`)) return;
    busy(btn, true);
    const { error } = await sb.rpc('super_delete_session', { sid: id });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload(); toast(`Deleted ${s.title}.`);
  },
  async review(id, btn) {
    const decision = btn.dataset.decision;
    const box = $('#review-note'); const note = box ? box.value.trim() : '';
    if (decision === 'rejected' && !note) { toast('Add a reason so the author knows what to fix.', { error: true }); if (box) box.focus(); return; }
    busy(btn, true);
    const { error } = await sb.rpc('review_resolution', { rid: id, decision, note: note || null });
    busy(btn, false);
    if (error) { toast(errText(error), { error: true }); return; }
    await reload();
    toast(decision === 'approved' ? `Approved ${reso(id).number}. The author is emailed.` : decision === 'rejected' ? `Rejected ${reso(id).number}. The author is emailed the reason.` : `${reso(id).number} is awaiting review again.`);
  },
  async 'close-submissions'(id, btn) {
    const s = sess(id);
    if (!confirm(`Close submissions for ${s.title} now? The form turns off for everyone and members are emailed that the period has closed. You can reopen it before the deadline.`)) return;
    busy(btn, true);
    const { error } = await sb.rpc('set_submissions_closed', { sid: id, make_closed: true });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload(); toast(`Closed submissions for ${s.title}.`);
  },
  async 'reopen-submissions'(id, btn) {
    const s = sess(id);
    busy(btn, true);
    const { error } = await sb.rpc('set_submissions_closed', { sid: id, make_closed: false });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload(); toast(`Reopened submissions for ${s.title}. Members are emailed the deadline.`);
  },
  'agenda-move'(id, el) {
    const ids = agendaOf(id).map((a) => a.id);
    const i = Number(el.dataset.idx); const j = i + Number(el.dataset.dir);
    if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    return saveAgenda(id, ids);
  },
  async 'agenda-copy'(id) {
    const text = announcementText(sess(id));
    try { await navigator.clipboard.writeText(text); }
    catch (e) {
      const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select();
      document.execCommand('copy'); ta.remove();
    }
    toast('Announcement copied. Paste it in the group chat or post.');
  },
  'agenda-edit'(id) { st.agendaEdit = id; render(); const f = $('.agenda-item.is-editing input'); if (f) f.focus(); },
  'agenda-cancel'() { st.agendaEdit = null; render(); },
  async 'agenda-remove'(id) {
    const a = (D.agenda || []).find((x) => x.id === id); if (!a) return;
    if (!confirm(`Remove "${a.title}" from the agenda?`)) return;
    const { error } = await sb.from('agenda_items').delete().eq('id', id);
    if (error) { toast(errText(error), { error: true }); return; }
    await refresh(); await render();
    toast('Removed from the agenda.', {
      undo: async () => {
        const { error: e2 } = await sb.from('agenda_items').insert({ session_id: a.session_id, position: a.position, title: a.title, details: a.details });
        if (e2) { toast(errText(e2), { error: true }); return; }
        await refresh(); await render(); toast('Put back on the agenda.');
      },
    });
  },
  'member-approve': (id) => { const m = D.members.find((x) => x.id === id); return setMember(id, m.role, 'approved', `Approved ${m.full_name}.`); },
  'member-reject': (id) => { const m = D.members.find((x) => x.id === id); if (m.status === 'approved' && !confirm(`Remove ${m.full_name}'s access? They can't submit resolutions or appear on the public website until approved again.`)) return null; return setMember(id, m.role, 'rejected', `${m.full_name} no longer has access.`); },
  async 'member-super'(id, btn) {
    const m = D.members.find((x) => x.id === id);
    const make = !m.is_super;
    if (make && !confirm(`Make ${m.full_name} a super admin? They will be able to add and remove Communication Committee members, including you.`)) return;
    busy(btn, true);
    const { error } = await sb.rpc('super_set_super', { target: id, make_super: make });
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await reload(); toast(make ? `${m.full_name} is now a super admin.` : `${m.full_name} is no longer a super admin.`);
  },
  async 'save-title'(id, btn) {
    const box = $('#title-edit');
    const title = box.value.trim();
    if (title.length < 3 || title.length > 200) { toast('Use a title between 3 and 200 characters.', { error: true }); box.focus(); return; }
    busy(btn, true);
    const { error } = await sb.from('resolutions').update({ title }).eq('id', id);
    if (error) { busy(btn, false); toast(errText(error), { error: true }); return; }
    await sb.from('resolution_events').insert({ resolution_id: id, actor_id: st.uid, text: `Renamed to "${title}"` });
    await reload(); toast('Title saved.');
  },
  async 'ai-summary'(id, btn) {
    busy(btn, true);
    await askAI(id, false);
    busy(btn, false);
  },
  async 'photo-remove'(id, btn) {
    busy(btn, true);
    try { await savePhoto(btn.dataset.kind, id, null); await reload(); toast('Photo removed.'); }
    catch (e) { busy(btn, false); toast(errText(e), { error: true }); }
  },
  'use-cat': (id) => { $('#f-cat').value = id; $('#cat-suggest').innerHTML = ''; },
  'add-tag'(tag) {
    const input = $('#f-tags');
    const cur = input.value.split(',').map((t) => t.trim()).filter(Boolean);
    if (!cur.includes(tag)) cur.push(tag);
    input.value = cur.join(', ');
  },
};

const forms = {
  async login(f) {
    const err = f.querySelector('.form-error');
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); err.textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
    busy(btn, false);
    if (error) { err.textContent = errText(error); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }
  },
  async forgot(f) {
    const err = f.querySelector('.form-error');
    const email = f.email.value.trim();
    if (!email || !f.email.checkValidity()) { err.textContent = 'Add a valid email address.'; f.email.focus(); return; }
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); err.textContent = '';
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/portal/' });
    busy(btn, false);
    // Same message whether or not the account exists, so the form can't be used to find accounts
    if (error && !/not found|user/i.test(error.message)) { err.textContent = errText(error); return; }
    viewForgot(email);
  },
  async 'new-password'(f) {
    const err = f.querySelector('.form-error');
    const pass = f.password.value;
    if (pass.length < 8) { err.textContent = 'Use a password with at least 8 characters.'; f.password.focus(); return; }
    if (pass !== f.password2.value) { err.textContent = 'The two passwords don\'t match.'; f.password2.focus(); return; }
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); err.textContent = '';
    const { error } = await sb.auth.updateUser({ password: pass });
    busy(btn, false);
    if (error) { err.textContent = errText(error); return; }
    st.recovering = false;
    history.replaceState(null, '', location.pathname + '#/dashboard');
    toast('Password changed.');
    boot();
  },
  async signup(f) {
    const err = f.querySelector('.form-error');
    const name = f.full_name.value.trim(); const email = f.email.value.trim(); const pass = f.password.value;
    if (!name) { err.textContent = 'Add your full name.'; f.full_name.focus(); return; }
    if (!f.email.checkValidity() || !email) { err.textContent = 'Add a valid email address.'; f.email.focus(); return; }
    if (pass.length < 8) { err.textContent = 'Use a password with at least 8 characters.'; f.password.focus(); return; }
    const gov = f.role.value === 'governor';
    const college = gov ? f.college.value : '';
    const position = gov ? '' : f.position_title.value;
    if (gov && !college) { err.textContent = 'Choose the college you represent.'; f.college.focus(); return; }
    if (!gov && !position) { err.textContent = 'Choose your department.'; f.position_title.focus(); return; }
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); err.textContent = '';
    const { data, error } = await sb.auth.signUp({
      email, password: pass,
      options: { data: { full_name: name, role: f.role.value, college, position_title: position }, emailRedirectTo: location.origin + '/portal/' },
    });
    busy(btn, false);
    if (error) { err.textContent = errText(error); return; }
    if (!data.session) viewCheckEmail(email);
  },
  async submit(f) {
    const title = f.title.value.trim();
    const file = f.file.files[0];
    const errBox = $('#form-error');
    const err = title.length < 3 ? 'Add a title for the resolution.' : checkFile(file);
    if (err) { errBox.textContent = err; const t = title.length < 3 ? f.title : f.querySelector('.dropzone'); t.classList.remove('shake'); void t.offsetWidth; t.classList.add('shake'); return; }
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); errBox.textContent = '';
    try {
      const fileFields = file ? await uploadFile(file) : {};
      const tags = f.tags.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
      const cat = f.category.value;
      const row = {
        title, category_id: cat || null, session_id: f.session.value || null, tags: tags.length ? tags : ai.suggestTags(title),
        summary: ai.draftSummary(title, catName(cat)), summary_status: 'draft', ...fileFields,
      };
      const { data, error } = await sb.from('resolutions').insert(row).select('id, number').single();
      if (error) throw error;
      location.hash = '#/resolution/' + data.id;
      toast(`Submitted ${data.number}.`);
      askAI(data.id);
    } catch (e) {
      busy(btn, false);
      errBox.textContent = 'Couldn\'t submit. ' + errText(e);
    }
  },
  async 'agenda-announce'(f) {
    const errBox = f.querySelector('.form-error');
    const val = (n) => f.elements[n].value.trim() || null;
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); errBox.textContent = '';
    const { error } = await sb.from('sessions').update({
      agenda_greeting: val('greeting'), agenda_what: val('what'), agenda_where: val('where'),
      agenda_when: val('when'), agenda_order: val('order'), agenda_note: val('note'),
    }).eq('id', f.dataset.id);
    if (error) { busy(btn, false); errBox.textContent = errText(error); return; }
    await refresh(); await render();
    toast('Announcement saved.');
  },
  async 'agenda-item'(f) {
    const errBox = f.querySelector('.form-error');
    const title = f.title.value.trim(); const details = f.details.value.trim() || null;
    if (!title) { errBox.textContent = 'Type the agenda item.'; f.title.focus(); return; }
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); errBox.textContent = '';
    const id = f.dataset.id; const sid = f.dataset.session;
    const items = agendaOf(sid);
    const { error } = id
      ? await sb.from('agenda_items').update({ title, details }).eq('id', id)
      : await sb.from('agenda_items').insert({ session_id: sid, title, details, position: items.length ? Math.max(...items.map((a) => a.position)) + 1 : 1 });
    if (error) { busy(btn, false); errBox.textContent = errText(error); return; }
    st.agendaEdit = null;
    await refresh(); await render();
    toast(id ? 'Agenda item saved.' : 'Added to the agenda.');
    if (!id) { const t = $('.agenda-form:not(.agenda-item .agenda-form) input[name="title"]'); if (t) t.focus(); }
  },
  async 'save-session'(f) {
    const errBox = $('#form-error');
    const fail = (msg, el) => { errBox.textContent = msg; if (el) el.focus(); };
    const id = f.dataset.id || null;
    const title = f.title.value.trim(); const date = f.date.value; const time = f.time.value || '13:00';
    if (title.length < 3) return fail('Add a session title.', f.title);
    if (!date) return fail('Add the session date.', f.date);
    const s = id ? sess(id) : null;
    if (s && s.submission_deadline && new Date(s.submission_deadline) > new Date(`${date}T${time}:00+08:00`)) {
      return fail(`The submission deadline (${fmtWhen(new Date(s.submission_deadline))}) is after this new session time. Change the submission period first.`, f.date);
    }
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); errBox.textContent = '';
    const row = { title, session_date: date, session_time: time };
    const { data, error } = id
      ? await sb.from('sessions').update(row).eq('id', id).select('id').single()
      : await sb.from('sessions').insert({ ...row, status: date < todayPH() ? 'held' : 'upcoming' }).select('id').single();
    if (error) { busy(btn, false); return fail(errText(error)); }
    if (id) { location.hash = '#/sessions'; toast(`Saved ${title}.`); return; }
    location.hash = date < todayPH() ? '#/sessions' : '#/submission-form/' + data.id;
    toast(`Added ${title}.${date < todayPH() ? '' : ' Now set when submissions open and the deadline.'}`);
  },
  async 'save-period'(f) {
    const errBox = $('#form-error');
    const fail = (msg, el) => { errBox.textContent = msg; if (el) el.focus(); };
    const s = sess(f.session.value);
    if (!s) return fail('Pick a session.');
    const had = hasPeriod(s);
    const opens = fromLocalInput(f.opens.value); const deadline = fromLocalInput(f.deadline.value);
    if (!opens) return fail('Set when submissions open.', f.opens);
    if (!deadline) return fail('Set the submission deadline.', f.deadline);
    if (new Date(opens) >= new Date(deadline)) return fail('The deadline has to be after submissions open.', f.deadline);
    if (new Date(deadline) > sessionStart(s)) return fail(`Set the deadline before the session starts (${fmtWhen(sessionStart(s))}).`, f.deadline);
    if (!had && new Date(deadline) <= new Date()) return fail('The deadline has already passed. Pick a later time.', f.deadline);
    const hours = f.reminders.value.split(',').map((x) => x.trim()).filter(Boolean).map(Number);
    if (hours.some((h) => !Number.isInteger(h) || h < 1 || h > 720)) return fail('Reminder times must be whole hours between 1 and 720, like 72, 24, 3.', f.reminders);
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true); errBox.textContent = '';
    const { error } = await sb.from('sessions').update({
      submissions_open_at: opens, submission_deadline: deadline, description: f.description.value.trim() || null,
      reminder_hours: [...new Set(hours)].sort((a, b) => b - a),
    }).eq('id', s.id);
    if (error) { busy(btn, false); return fail(errText(error)); }
    await sb.rpc('run_submission_jobs_now'); // send the opening or new-deadline email right away instead of waiting for the next run
    location.hash = '#/submissions/' + s.id;
    toast(had ? 'Submission period saved.' : new Date(opens) <= new Date() ? `Submissions for ${s.title} are open. Every member is being emailed.` : `Submission period added. Members are emailed when it opens.`);
  },
  async 'add-cat'(f) {
    const name = f.name.value.trim(); if (!name) return;
    const { error } = await sb.from('categories').insert({ name });
    if (error) { toast(/duplicate/i.test(error.message) ? 'That category already exists.' : errText(error), { error: true }); return; }
    await reload(); toast(`Added ${name}.`);
  },
  async profile(f) {
    const btn = f.querySelector('button[type="submit"]');
    busy(btn, true);
    const row = { full_name: f.full_name.value.trim() };
    if (f.position_title) row.position_title = f.position_title.value.trim() || null;
    if (f.college) row.college = f.college.value || null;
    const { error } = await sb.from('profiles').update(row).eq('id', st.uid);
    busy(btn, false);
    if (error) { toast(errText(error), { error: true }); return; }
    await reload(); toast('Profile saved.');
  },
};

function liveTitle(input) {
  const text = input.value;
  const sug = text.trim().length > 3 ? ai.suggestCategory(text, D.categories) : null;
  $('#cat-suggest').innerHTML = sug && $('#f-cat').value !== sug.id ? `Suggested category: <button type="button" class="link-btn" data-action="use-cat" data-id="${sug.id}">${esc(sug.name)}</button>` : '';
  const tags = text.trim().length > 3 ? ai.suggestTags(text) : [];
  $('#tag-suggest').innerHTML = tags.length ? 'Suggested tags: ' + tags.map((t) => `<button type="button" class="tag tag-btn" data-action="add-tag" data-id="${esc(t)}">${esc(t)}</button>`).join(' ') : '';
  const sim = text.trim().length > 5 ? ai.similar(text, D.resolutions) : [];
  $('#dupe-warn').innerHTML = sim.length ? `<div class="warn"><strong>This looks similar to existing resolutions.</strong> Check them before submitting.
    <ul>${sim.map(({ r }) => `<li><a href="#/resolution/${r.id}" target="_blank">${esc(r.number)}</a> ${esc(r.title)} (${STATUS[r.status].toLowerCase()})</li>`).join('')}</ul></div>` : '';
}

// ---------- Events ----------
document.addEventListener('click', async (e) => {
  if (st.bellOpen && !e.target.closest('#bell')) { st.bellOpen = false; renderBell(); }
  const item = e.target.closest('.cmdk-item');
  if (item) { goCmdk(Number(item.dataset.idx)); return; }
  if (e.target.id === 'cmdk') { $('#cmdk').close(); return; }
  const a = e.target.closest('[data-action]');
  if (!a || a.disabled) return;
  const fn = actions[a.dataset.action];
  if (fn) { e.preventDefault(); await fn(a.dataset.id, a, e); }
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-form]'); if (!f) return;
  e.preventDefault();
  if (forms[f.dataset.form]) forms[f.dataset.form](f);
});
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'cmdk-q') { cmdkActive = 0; renderCmdk(); return; }
  if (t.matches('[data-live="title"]')) liveTitle(t);
  if (t.id === 'sp-remind') $('#sp-remind-say').textContent = remindSay(t.value);
  if (t.matches('[data-filter]')) { listFilters[t.dataset.filter] = t.value; $('#reso-list').innerHTML = resoListHtml(); }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('[data-photo]')) handlePhoto(t);
  else if (t.matches('[data-upload]')) handleUpload(t.dataset.upload, t.files[0], t.closest('.dropzone'));
  else if (t.id === 'f-file') {
    const err = checkFile(t.files[0]);
    if (err) { toast(err, { error: true }); t.value = ''; showChosen(t.closest('.dropzone'), null); return; }
    showChosen(t.closest('.dropzone'), t.files[0]); $('#form-error').textContent = '';
  } else if (t.matches('[data-member-role]')) {
    const m = D.members.find((x) => x.id === t.dataset.memberRole);
    setMember(m.id, t.value, m.status, `${m.full_name} is now ${ROLE_NAMES[t.value]}.`);
  } else if (t.matches('[data-member-college]')) {
    const m = D.members.find((x) => x.id === t.dataset.memberCollege);
    sb.rpc('admin_set_college', { target: m.id, c: t.value || null }).then(async ({ error }) => {
      if (error) { toast(errText(error), { error: true }); return; }
      await reload(); toast(t.value ? `${m.full_name} is now ${t.value} Governor.` : `Removed ${m.full_name}'s college.`);
    });
  } else if (t.matches('input[name="role"]') && $('#s-college-wrap')) {
    $('#s-college-wrap').hidden = t.value !== 'governor';
    $('#s-dept-wrap').hidden = t.value === 'governor';
  } else if (t.id === 'f-cat') { const ti = $('#f-title'); if (ti) liveTitle(ti); }
  else if (t.matches('[data-period-session]')) location.hash = '#/submission-form/' + t.value;
  else if (t.matches('[data-stats-session]')) location.hash = t.value ? `#/stats/${t.value}` : '#/stats';
});
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openSearch(); return; }
  if (e.key === '/' && !e.target.closest('input, textarea, select, [contenteditable]')) { e.preventDefault(); openSearch(); return; }
  if ($('#cmdk').open && e.target.id === 'cmdk-q') {
    if (e.key === 'ArrowDown') { e.preventDefault(); cmdkActive = Math.min(cmdkItems.length - 1, cmdkActive + 1); renderCmdk(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); cmdkActive = Math.max(0, cmdkActive - 1); renderCmdk(); }
    else if (e.key === 'Enter') { e.preventDefault(); goCmdk(cmdkActive); }
    return;
  }
  if (e.key === 'Escape') {
    if (st.bellOpen) { st.bellOpen = false; renderBell(); }
  }
});

// Drag and drop: files onto drop zones, agenda items to reorder
let dragKey = null;
const clearDropMarks = () => $$('.drop-before, .drop-after').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
document.addEventListener('dragstart', (e) => {
  const li = e.target.closest && e.target.closest('.agenda-item[draggable="true"]'); if (!li) return;
  dragKey = li.dataset.key;
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragKey);
  requestAnimationFrame(() => li.classList.add('dragging'));
});
document.addEventListener('dragend', () => { dragKey = null; $$('.dragging').forEach((el) => el.classList.remove('dragging')); clearDropMarks(); });
document.addEventListener('dragover', (e) => {
  if (dragKey) {
    const li = e.target.closest('.agenda-item'); if (!li) return;
    e.preventDefault();
    const r = li.getBoundingClientRect();
    clearDropMarks();
    if (li.dataset.key !== dragKey) li.classList.add(e.clientY > r.top + r.height / 2 ? 'drop-after' : 'drop-before');
    return;
  }
  if (!(e.dataTransfer && [...e.dataTransfer.types].includes('Files'))) return;
  e.preventDefault();
  const z = e.target.closest('.dropzone');
  $$('.dropzone.is-over').forEach((x) => { if (x !== z) x.classList.remove('is-over'); });
  if (z) { z.classList.add('is-over'); e.dataTransfer.dropEffect = 'copy'; } else e.dataTransfer.dropEffect = 'none';
});
document.addEventListener('dragleave', (e) => {
  const z = e.target.closest && e.target.closest('.dropzone');
  if (z && !z.contains(e.relatedTarget)) z.classList.remove('is-over');
});
document.addEventListener('drop', (e) => {
  if (dragKey) {
    e.preventDefault();
    const li = e.target.closest('.agenda-item');
    if (li && li.dataset.key !== dragKey) {
      const sid = li.dataset.session;
      const ids = agendaOf(sid).map((a) => a.id);
      const after = li.classList.contains('drop-after');
      ids.splice(ids.indexOf(dragKey), 1);
      let to = ids.indexOf(li.dataset.key); if (after) to++;
      ids.splice(to, 0, dragKey);
      saveAgenda(sid, ids);
    }
    dragKey = null; clearDropMarks();
    return;
  }
  if (!(e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length)) return;
  e.preventDefault();
  const z = e.target.closest('.dropzone');
  $$('.dropzone.is-over').forEach((x) => x.classList.remove('is-over'));
  if (!z) return;
  const f = e.dataTransfer.files[0];
  if (z.dataset.drop === 'form') {
    const err = checkFile(f); if (err) { toast(err, { error: true }); return; }
    const input = z.querySelector('input[type="file"]');
    const dt = new DataTransfer(); dt.items.add(f); input.files = dt.files;
    showChosen(z, f); $('#form-error').textContent = '';
  } else handleUpload(z.dataset.drop, f, z);
});

const loggedOutView = () => { const p = route().page; if (p === 'signup') viewSignup(); else if (p === 'forgot') viewForgot(); else viewLogin(); };
window.addEventListener('hashchange', () => {
  if (st.recovering) return;
  if (!st.session) { loggedOutView(); return; }
  navigate();
});
setInterval(() => { if (st.me && st.me.status === 'approved' && !document.hidden) refreshNotes(); }, 60000);

// ---------- Boot ----------
function showApp() { $('#auth').hidden = true; $('#app').hidden = false; }

// Opened from a password reset email: show "Set a new password" instead of the portal
st.recovering = /type=recovery/.test(location.hash + location.search);

async function boot() {
  if (st.recovering && st.session) { viewNewPassword(); return; }
  if (!st.session) {
    st.me = null; st.uid = null;
    if (st.recovering) { viewLogin('This password reset link is invalid or has expired. Request a new one with Forgot password.'); st.recovering = false; return; }
    loggedOutView();
    return;
  }
  st.uid = st.session.user.id;
  const { data, error } = await sb.from('profiles').select('*').eq('id', st.uid).maybeSingle();
  if (error) { viewLogin(`Couldn't load your account. ${esc(errText(error))}`); return; }
  st.me = data;
  if (!data || data.status !== 'approved') { viewStatus(); return; }
  showApp();
  if (['login', 'signup', ''].includes(route().page)) location.hash = '#/dashboard';
  st.lastUnread = null;
  await navigate();
}

sb.auth.onAuthStateChange((event, session) => {
  const prev = st.session && st.session.user.id;
  st.session = session;
  if (event === 'PASSWORD_RECOVERY') { st.recovering = true; setTimeout(boot, 0); return; }
  const now = session && session.user.id;
  if (event === 'INITIAL_SESSION' || event === 'SIGNED_OUT' || prev !== now) setTimeout(boot, 0);
});
