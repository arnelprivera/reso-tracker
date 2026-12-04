import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_KEY, BUCKET } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
export { BUCKET };

// Member portraits and group photos live in a public bucket. Only show URLs from it.
export const PHOTO_BUCKET = 'member-photos';
const PHOTO_PREFIX = `${SUPABASE_URL}/storage/v1/object/public/${PHOTO_BUCKET}/`;
export const photoUrl = (u) => (typeof u === 'string' && u.startsWith(PHOTO_PREFIX) ? u : null);
export async function uploadPhoto(folder, file) {
  const types = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
  if (!types[file.type]) throw new Error('Use a JPG, PNG or WebP photo.');
  if (file.size > 5 * 1024 * 1024) throw new Error('This photo is over 5 MB. Use a smaller one.');
  const path = `${folder}/${Date.now()}.${types[file.type]}`;
  const { error } = await sb.storage.from(PHOTO_BUCKET).upload(path, file, { contentType: file.type, cacheControl: '31536000' });
  if (error) throw error;
  return sb.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;
}

// Logo intro: shown on the first page of a visit, then the curtain lifts once the page is ready
(function intro() {
  const el = document.getElementById('intro');
  if (!el || document.documentElement.classList.contains('no-intro')) return;
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const minMs = still ? 400 : 1900; // let the logo animation finish
  const started = performance.now();
  let gone = false;
  const lift = () => {
    if (gone) return; gone = true;
    try { sessionStorage.setItem('reso-intro-seen', '1'); } catch (e) { /* ignore */ }
    setTimeout(() => {
      el.classList.add('is-out');
      document.documentElement.classList.remove('intro-on');
      setTimeout(() => el.classList.add('is-gone'), 800);
    }, Math.max(0, minMs - (performance.now() - started)));
  };
  if (document.readyState === 'complete') lift(); else window.addEventListener('load', lift, { once: true });
  setTimeout(lift, 3500); // never hold the page longer than this
})();

export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const pad = (n) => String(n).padStart(2, '0');
export const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + 's')}`;
export const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Dates: plain dates ("2026-12-04") are calendar days; timestamps are shown in Philippine time.
export const todayPH = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
const isDay = (v) => typeof v === 'string' && v.length === 10;
const toDate = (v) => (isDay(v) ? new Date(v + 'T00:00:00+08:00') : new Date(v));
export function fmt(v, opts) {
  if (!v) return '';
  return toDate(v).toLocaleDateString('en-GB', Object.assign({ day: 'numeric', month: 'short', year: 'numeric' }, opts || {}, { timeZone: 'Asia/Manila' }));
}
export const fmtLong = (v) => fmt(v, { weekday: 'long', day: 'numeric', month: 'long', year: undefined });
export function daysUntil(day) {
  const a = new Date(todayPH() + 'T00:00:00Z'); const b = new Date(day + 'T00:00:00Z');
  return Math.round((b - a) / 86400000);
}
export const fmtTime = (t) => {
  if (!t) return '';
  const [h, m] = t.split(':').map(Number);
  return new Date(2000, 0, 1, h, m).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
};

export const initials = (name) => (name || '?').replace(/^(Sen\.|Gov\.|Hon\.)\s*/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

// Stand-in for a member who hasn't uploaded a photo: the Legislative shield
export const PERSON = '<img class="person-ph" src="/assets/img/logo-shield.png" alt="" aria-hidden="true">';

export const ICON = {
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5 10 17 19 7"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>',
  bell: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.9 1.9 0 0 0 3.4 0"/></svg>',
  sun: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  grip: '<svg class="i" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></svg>',
  file: '<svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/></svg>',
};

// Theme (light, dark, or follow the device)
export const currentTheme = () => document.documentElement.dataset.theme || (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
export function toggleTheme() {
  const next = currentTheme() === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem('reso-theme', next); } catch (e) { /* ignore */ }
  return next;
}
export function themeButton(btn) {
  const dark = currentTheme() === 'dark';
  btn.innerHTML = dark ? ICON.sun : ICON.moon;
  btn.setAttribute('aria-label', dark ? 'Switch to light mode' : 'Switch to dark mode');
  btn.title = btn.getAttribute('aria-label');
}

// Toast with optional Undo
let toastTimer = null;
let undoFn = null;
export function toast(msg, opts) {
  const o = opts || {};
  const t = $('#toast');
  if (!t) return;
  const ms = o.undo ? 7000 : (o.error ? 6000 : 3800);
  undoFn = o.undo || null;
  t.classList.toggle('error', !!o.error);
  t.innerHTML = `<span>${esc(msg)}</span>${o.undo ? '<button type="button" class="toast-btn" data-toast-undo>Undo</button>' : ''}${o.undo ? `<span class="toast-bar" style="animation-duration:${ms}ms"></span>` : ''}`;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.remove('show'); undoFn = null; }, ms);
}
document.addEventListener('click', async (e) => {
  if (!e.target.closest('[data-toast-undo]') || !undoFn) return;
  const fn = undoFn; undoFn = null;
  $('#toast').classList.remove('show');
  await fn();
});

// Turn Supabase errors into plain sentences
export function errText(err) {
  if (!err) return 'Something went wrong. Try again.';
  const m = err.message || String(err);
  if (/Invalid login credentials/i.test(m)) return 'That email and password don\'t match an account.';
  if (/Email not confirmed/i.test(m)) return 'Confirm your email first. Check your inbox for the link.';
  if (/User already registered/i.test(m)) return 'An account with this email already exists. Log in instead.';
  if (/Password should be/i.test(m)) return 'Use a password with at least 6 characters.';
  if (/row-level security|violates row-level/i.test(m)) return 'Your account isn\'t allowed to do that yet.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Can\'t reach the server. Check your internet connection and try again.';
  if (/rate limit/i.test(m)) return 'Too many attempts. Wait a minute and try again.';
  return m;
}

export function busy(btn, on) {
  if (!btn) return;
  btn.classList.toggle('is-busy', on);
  btn.disabled = on;
}

export async function signedUrl(path, download) {
  if (!path) return null;
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(path, 3600, download ? { download } : undefined);
  return error ? null : data.signedUrl;
}

// Word (.docx) files render as pages right in the browser; nothing is sent to another service.
// Old .doc files can't be read in the browser, so those stay download-only.
export const canPreviewWord = (name) => /\.docx$/i.test(name || '');
export async function renderWord(url, box) {
  box.innerHTML = '<div class="sk sk-card" aria-hidden="true"></div><p class="quiet">Opening the document…</p>';
  try {
    const [{ renderAsync }, res] = await Promise.all([
      import('https://cdn.jsdelivr.net/npm/docx-preview@0.3.5/+esm'),
      fetch(url),
    ]);
    if (!res.ok) throw new Error('download failed');
    box.innerHTML = '';
    await renderAsync(await res.blob(), box, null, {
      className: 'docx', inWrapper: true, ignoreWidth: false, ignoreHeight: false,
      breakPages: true, renderHeaders: true, renderFooters: true, useBase64URL: true,
    });
    // Full-width banners (letterheads) are placed at the text margin by the previewer, so they spill off the right edge.
    // Put any image wider than the text area back on the page: centered, and flush to the top when it sits in the header.
    box.querySelectorAll('section.docx').forEach((pageEl) => {
      const page = pageEl.getBoundingClientRect();
      const text = (pageEl.querySelector('article') || pageEl).getBoundingClientRect();
      pageEl.querySelectorAll('img').forEach((img) => {
        const holder = img.parentElement && img.parentElement.style.float ? img.parentElement : img;
        const r = holder.getBoundingClientRect();
        if (r.width <= text.width + 4) return;
        holder.style.marginLeft = `${(parseFloat(holder.style.marginLeft) || 0) + (page.left + (page.width - r.width) / 2 - r.left)}px`;
        if (img.closest('header') && r.width >= page.width * 0.9) holder.style.marginTop = `${(parseFloat(holder.style.marginTop) || 0) + (page.top - r.top)}px`;
      });
    });
    // Shrink the pages to fit narrow screens instead of scrolling sideways
    const fit = () => {
      const wrap = box.querySelector('.docx-wrapper'); const pageEl = box.querySelector('section.docx');
      if (!wrap || !pageEl) return;
      wrap.style.zoom = '';
      const need = pageEl.offsetWidth + 24; const have = box.clientWidth;
      if (need > have) wrap.style.zoom = String(Math.max(0.4, have / need));
    };
    fit();
    window.addEventListener('resize', fit);
  } catch (e) {
    box.innerHTML = '<p class="quiet">This document couldn\'t be shown here. Use Download to open it in Word.</p>';
  }
}
