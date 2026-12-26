// WholeClass daily-push: sends the daily thought as a push notification.
//  - mode "cron": called by the 7:00 AM ET schedule (header x-cron-secret); sends today's thought once.
//  - mode "send": an admin taps Send now in the console (Authorization: the admin's sign-in); sends that thought to everyone.
//  - mode "test": an admin sends a thought only to their own devices.
// Keys live in Supabase Vault and are read with the service role; nothing secret is in this file.
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const ALLOWED = ['https://wholeclass.app', 'https://www.wholeclass.app', 'https://merchcorphub.github.io'];
const cors = (o: string | null) => ({
  'Access-Control-Allow-Origin': o && ALLOWED.includes(o) ? o : 'https://wholeclass.app',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Vary': 'Origin',
});
const json = (b: unknown, s: number, o: string | null) => new Response(JSON.stringify(b), { status: s, headers: { ...cors(o), 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405, origin);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  let body: Record<string, string> = {};
  try { body = await req.json(); } catch (_) { /* empty */ }
  const mode = body.mode === 'send' || body.mode === 'test' ? body.mode : 'cron';

  const { data: cfg, error: cfgErr } = await db.rpc('push_config');
  if (cfgErr || !cfg?.public || !cfg?.private) return json({ error: 'Push keys are not set up.' }, 500, origin);

  let onlyMember: string | null = null;
  if (mode === 'cron') {
    if (!cfg.cron || req.headers.get('x-cron-secret') !== cfg.cron) return json({ error: 'Not allowed.' }, 401, origin);
  } else {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: who } = await db.auth.getUser(token);
    if (!who?.user) return json({ error: 'Please sign in again.' }, 401, origin);
    const { data: isAdmin } = await db.rpc('push_is_admin', { p_member: who.user.id });
    if (!isAdmin) return json({ error: 'Only an admin can send notifications.' }, 403, origin);
    if (!body.thought_id) return json({ error: 'Choose a thought to send.' }, 400, origin);
    if (mode === 'test') onlyMember = who.user.id;
  }

  const { data: t } = await db.rpc('push_due', { p_thought: mode === 'cron' ? null : body.thought_id });
  if (!t) return json({ sent: 0, note: mode === 'cron' ? 'Nothing due right now.' : 'Thought not found.' }, 200, origin);
  const { data: targets } = await db.rpc('push_targets', { p_member: onlyMember });

  webpush.setVapidDetails('mailto:askpaul.pp@gmail.com', cfg.public, cfg.private);
  const text = String(t.thought || '');
  const payload = JSON.stringify({
    title: 'Today\u2019s thought \u00b7 WholeClass',
    body: text.length > 160 ? text.slice(0, 157) + '\u2026' : text,
    url: '/thoughts.html?d=' + t.show_on,
    tag: 'wc-thought-' + t.show_on,
  });
  const ok: string[] = [], gone: string[] = [], failed: string[] = [];
  await Promise.all((targets || []).map(async (s: { endpoint: string; p256dh: string; auth: string }) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 12, urgency: 'normal' });
      ok.push(s.endpoint);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) gone.push(s.endpoint); else failed.push(s.endpoint);
    }
  }));
  await db.rpc('push_record', { p_thought: t.id, p_ok: ok, p_gone: gone, p_failed: failed, p_mark: mode !== 'test' });
  return json({ sent: ok.length, removed: gone.length, failed: failed.length, devices: (targets || []).length }, 200, origin);
});
