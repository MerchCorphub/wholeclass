// WholeClass daily-push: sends daily notifications.
//  - mode "cron": called by the 7:00 AM ET schedule (header x-cron-secret). Sends today's member thought once, and the
//    admins' private daily reminder once (to admin devices only).
//  - mode "send": an admin taps Send now in the console; sends that thought to every member device.
//  - mode "test": an admin sends a thought only to their own devices.
//  - mode "reminder-test": an admin sends the private daily reminder to admin devices now.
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
type Sub = { endpoint: string; p256dh: string; auth: string };

async function deliver(targets: Sub[], payload: string) {
  const ok: string[] = [], gone: string[] = [], failed: string[] = [];
  await Promise.all((targets || []).map(async (s) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 12, urgency: 'normal' }); ok.push(s.endpoint); }
    catch (e) { const code = (e as { statusCode?: number }).statusCode; if (code === 404 || code === 410) gone.push(s.endpoint); else failed.push(s.endpoint); }
  }));
  return { ok, gone, failed };
}

// One quote per day from the reminder text (lines in curly quotes), rotating by day of the year
function reminderLine(body: string, day: number) {
  const quotes = [...body.matchAll(/\u201c([^\u201d]+)\u201d/g)].map(m => m[1].trim()).filter(Boolean);
  if (quotes.length) return quotes[day % quotes.length];
  const lines = body.split('\n').map(l => l.trim()).filter(l => l.length > 20);
  return lines.length ? lines[day % lines.length] : 'Your daily reminder is ready.';
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin');
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(origin) });
  if (req.method !== 'POST') return json({ error: 'Use POST.' }, 405, origin);
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  let body: Record<string, string> = {};
  try { body = await req.json(); } catch (_) { /* empty */ }
  const mode = ['send', 'test', 'reminder-test'].includes(body.mode) ? body.mode : 'cron';

  const { data: cfg, error: cfgErr } = await db.rpc('push_config');
  if (cfgErr || !cfg?.public || !cfg?.private) return json({ error: 'Push keys are not set up.' }, 500, origin);
  webpush.setVapidDetails('mailto:support@wholeclass.app', cfg.public, cfg.private);

  let adminId: string | null = null;
  if (mode === 'cron') {
    if (!cfg.cron || req.headers.get('x-cron-secret') !== cfg.cron) return json({ error: 'Not allowed.' }, 401, origin);
  } else {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: who } = await db.auth.getUser(token);
    if (!who?.user) return json({ error: 'Please sign in again.' }, 401, origin);
    const { data: isAdmin } = await db.rpc('push_is_admin', { p_member: who.user.id });
    if (!isAdmin) return json({ error: 'Only an admin can send notifications.' }, 403, origin);
    adminId = who.user.id;
  }

  const result: Record<string, unknown> = {};

  // ---- members' daily thought ----
  if (mode === 'cron' || mode === 'send' || mode === 'test') {
    if (mode !== 'cron' && !body.thought_id) return json({ error: 'Choose a thought to send.' }, 400, origin);
    const { data: t } = await db.rpc('push_due', { p_thought: mode === 'cron' ? null : body.thought_id });
    if (t) {
      const { data: targets } = await db.rpc('push_targets', { p_member: mode === 'test' ? adminId : null });
      const text = String(t.thought || '');
      const r = await deliver(targets || [], JSON.stringify({ title: 'Today\u2019s thought \u00b7 WholeClass', body: text.length > 160 ? text.slice(0, 157) + '\u2026' : text, url: '/thoughts.html?d=' + t.show_on, tag: 'wc-thought-' + t.show_on }));
      await db.rpc('push_record', { p_thought: t.id, p_ok: r.ok, p_gone: r.gone, p_failed: r.failed, p_mark: mode !== 'test' });
      Object.assign(result, { sent: r.ok.length, removed: r.gone.length, failed: r.failed.length, devices: (targets || []).length });
    } else if (mode !== 'cron') {
      return json({ sent: 0, note: 'Thought not found.' }, 200, origin);
    }
  }

  // ---- admins' private daily reminder ----
  if (mode === 'cron' || mode === 'reminder-test') {
    const { data: rem } = await db.rpc('admin_reminder_due', { p_force: mode === 'reminder-test' });
    if (rem) {
      const { data: targets } = await db.rpc('admin_reminder_targets');
      const line = reminderLine(String(rem.body || ''), Number(rem.day || 0));
      const r = await deliver(targets || [], JSON.stringify({ title: rem.title || 'My Daily Reminder', body: line, url: '/admin.html#overview', tag: 'wc-reminder-' + rem.today }));
      await db.rpc('push_record', { p_thought: null, p_ok: r.ok, p_gone: r.gone, p_failed: r.failed, p_mark: false });
      if (mode === 'cron' && (targets || []).length) await db.rpc('admin_reminder_mark');
      result.reminder = { sent: r.ok.length, devices: (targets || []).length, line };
    }
  }

  if (!Object.keys(result).length) result.note = 'Nothing due right now.';
  return json(result, 200, origin);
});
