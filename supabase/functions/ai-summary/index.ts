// AI summary for one resolution, using Google Gemini (free tier).
// The portal calls this right after a resolution is submitted or its file is replaced.
// It reads the PDF itself (Word files: title only), drafts a summary, tags and a category,
// and saves the summary as a draft. The Communication Committee still reviews it before
// it goes public. If Gemini fails or no key is set, nothing changes and the portal keeps
// its own drafted summary.
//
// Secret needed (Supabase dashboard > Edge Functions > Secrets): GEMINI_API_KEY
import { createClient } from 'npm:@supabase/supabase-js@2';

const MODEL = 'gemini-2.5-flash';
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

function toBase64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const key = Deno.env.get('GEMINI_API_KEY');
  if (!key) return json({ ok: false, reason: 'GEMINI_API_KEY is not set' });

  const { id } = await req.json().catch(() => ({}));
  if (!id) return json({ ok: false, reason: 'Missing resolution id' }, 400);

  // Read the resolution as the signed-in member, so people can only summarise what they can see
  const asUser = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, {
    global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
  });
  const { data: r } = await asUser.from('resolutions')
    .select('id, title, file_path, file_type, summary_status').eq('id', id).maybeSingle();
  if (!r) return json({ ok: false, reason: 'Resolution not found' }, 404);
  if (r.summary_status === 'approved') return json({ ok: false, reason: 'Summary already approved' });

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
  const { data: cats } = await admin.from('categories').select('id, name');

  const parts: Record<string, unknown>[] = [];
  if (r.file_path && r.file_type === 'pdf') {
    const { data: file } = await admin.storage.from('resolutions').download(r.file_path);
    if (file && file.size < 15 * 1024 * 1024) {
      parts.push({ inline_data: { mime_type: 'application/pdf', data: toBase64(new Uint8Array(await file.arrayBuffer())) } });
    }
  }
  parts.push({
    text: `You help a student legislature. Read this resolution${parts.length ? ' (attached PDF)' : ''} titled "${r.title}".
Return JSON with:
- "summary": 2 to 4 plain sentences for students: what the resolution asks for and why. No preamble.
- "tags": 2 to 5 short lowercase keywords.
- "category": the best fit from this list, exactly as written: ${(cats ?? []).map((c) => c.name).join(', ')}.
Only use facts from the resolution. If there is no file, summarise from the title only and keep it to 1 to 2 sentences.`,
  });

  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: { responseMimeType: 'application/json', temperature: 0.3 },
    }),
  });
  if (!res.ok) return json({ ok: false, reason: `Gemini error ${res.status}` });
  const out = await res.json();
  let ai: { summary?: string; tags?: string[]; category?: string };
  try { ai = JSON.parse(out.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}'); } catch { return json({ ok: false, reason: 'Unreadable AI reply' }); }
  if (!ai.summary) return json({ ok: false, reason: 'No summary returned' });

  const update: Record<string, unknown> = { summary: ai.summary.trim().slice(0, 1500), summary_status: 'draft' };
  if (Array.isArray(ai.tags) && ai.tags.length) update.tags = ai.tags.slice(0, 5).map((t) => String(t).toLowerCase().trim()).filter(Boolean);
  const cat = (cats ?? []).find((c) => c.name.toLowerCase() === String(ai.category ?? '').toLowerCase());
  await admin.from('resolutions').update(update).eq('id', r.id);
  await admin.from('resolution_events').insert({ resolution_id: r.id, text: 'AI drafted a summary and tags for review' });
  return json({ ok: true, summary: update.summary, tags: update.tags, suggested_category: cat ? { id: cat.id, name: cat.name } : null });
});
