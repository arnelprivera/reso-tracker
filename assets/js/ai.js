// Built-in helper that suggests a category and tags, spots similar resolutions and drafts a
// starting summary. It runs in the browser with simple word matching. A Gemini-powered
// version can replace draftSummary later without changing the screens.

const STOP = new Set(('the a an and or of for to in on at by with from during into about this that be is are as it its our ' +
  'their all any new every each per more less than council student students resolution').split(' '));

export function tokens(text) {
  return (text || '').toLowerCase().replace(/[^a-z0-9\s-]/g, ' ').split(/\s+/)
    .filter((w) => w.length > 2 && !STOP.has(w));
}

const CAT_WORDS = {
  'academic affairs': ['exam', 'grade', 'class', 'curricul', 'academ', 'library', 'study', 'faculty', 'enrol', 'course', 'thesis'],
  'student welfare': ['mental', 'health', 'welfare', 'counsel', 'safety', 'wellness', 'clinic', 'shuttle', 'transport', 'help'],
  'finance & budget': ['budget', 'fund', 'fee', 'financ', 'allocat', 'expense', 'audit', 'collect', 'money', 'report'],
  'events & culture': ['event', 'festival', 'week', 'sport', 'fair', 'celebrat', 'concert', 'intramural', 'culture', 'foundation'],
  'campus facilities': ['wifi', 'wi-fi', 'room', 'building', 'facilit', 'parking', 'water', 'aircon', 'canteen', 'restroom', 'light', 'repair'],
  governance: ['amend', 'constitution', 'rule', 'election', 'policy', 'committee', 'term', 'senate', 'by-law', 'attendance'],
};

export function suggestCategory(text, categories) {
  const tk = tokens(text);
  let best = null; let score = 0;
  for (const c of categories) {
    const words = CAT_WORDS[c.name.toLowerCase()] || tokens(c.name);
    const s = tk.filter((w) => words.some((k) => w.startsWith(k))).length;
    if (s > score) { score = s; best = c; }
  }
  return best;
}

export const suggestTags = (text) => [...new Set(tokens(text))].slice(0, 4);

export function similar(text, list, excludeId) {
  const a = new Set(tokens(text));
  if (!a.size) return [];
  return list.filter((r) => r.id !== excludeId).map((r) => {
    const b = new Set([...tokens(r.title), ...(r.tags || [])]);
    const inter = [...a].filter((x) => b.has(x)).length;
    const union = new Set([...a, ...b]).size;
    return { r, score: union ? inter / union : 0 };
  }).filter((x) => x.score >= 0.2).sort((x, y) => y.score - x.score).slice(0, 3);
}

export function draftSummary(title, catName) {
  const t = title.trim().replace(/\.$/, '');
  return `This resolution proposes ${t.charAt(0).toLowerCase() + t.slice(1)}. It falls under ${catName || 'the council\'s general business'}. Check this draft against the file and add the key points before publishing.`;
}
