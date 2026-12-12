// تذكيرات الموظفين — بيشتغل من GitHub Actions كل 5 دقايق.
// بيقرا المواعيد من إعدادات التطبيق، ويبعت تنبيه للموبايل عن طريق FCM HTTP v1.
// مفتاح الخدمة بييجي من GitHub Secrets ومش بيدخل الصفحة.
import { createSign } from 'node:crypto';

const TZ = 'Africa/Cairo';
const SCOPES = [
  'https://www.googleapis.com/auth/firebase.messaging',
  'https://www.googleapis.com/auth/firebase.database'
];

const SLOTS = [
  { key: 'checkIn', field: 'checkIn' },
  { key: 'breakStart', field: 'breakStart' },
  { key: 'breakEnd', field: 'breakEnd' },
  { key: 'checkOut', field: 'checkOut' }
];

const TEXT = {
  checkIn: { title: 'تذكير الحضور', body: 'لسه مسجلتش حضورك النهاردة. سجل حضورك قبل ما الوقت يعدي.' },
  breakStart: { title: 'تذكير الاستراحة', body: 'معاد الاستراحة قرّب. تقدر تبدأ استراحتك دلوقتي.' },
  breakEnd: { title: 'نهاية الاستراحة', body: 'استراحتك خلصت — ارجع كمّل شغلك.' },
  checkOut: { title: 'تذكير الانصراف', body: 'معاد الانصراف قرّب. ما تنساش تسجل انصرافك.' }
};

export function cairoNow(d = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short'
  });
  const p = {};
  for (const part of fmt.formatToParts(d)) if (part.type !== 'literal') p[part.type] = part.value;
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return {
    y: +p.year, m: +p.month, d: +p.day, hh: +p.hour, mm: +p.minute, wd,
    dateStr: `${p.year}-${p.month}-${p.day}`, ym: `${p.year}-${p.month}`, dayKey: String(+p.day)
  };
}

function onLeave(leaves, uid, dateStr) {
  return Object.values(leaves || {}).some(l => {
    if (!l || l.userId !== uid) return false;
    if (String(l.status || '').toLowerCase() !== 'approved') return false;
    const a = String(l.startDate || ''), b = String(l.endDate || l.startDate || '');
    return a && dateStr >= a && dateStr <= b;
  });
}

function lastSessionClosed(day) {
  const sessions = day && day.sessions ? Object.values(day.sessions) : [];
  if (!sessions.length) return false;
  const last = sessions[sessions.length - 1] || {};
  return !!last.checkOut;
}

// بترجع التذكيرات المستحقة دلوقتي لموظف واحد
export function dueFor(user, rem, att, leaves, now) {
  const out = [];
  if (!rem || !rem.enabled) return out;
  if (!Array.isArray(rem.workDays) || !rem.workDays.includes(now.wd)) return out;
  const tokens = Object.keys((user && user.pushTokens) || {});
  if (!tokens.length) return out;
  if (onLeave(leaves, user.id, now.dateStr)) return out;
  const day = (((att || {})[user.id] || {})[now.ym] || {})[now.dayKey] || {};
  const overrides = user.reminderTimes || {};
  for (const s of SLOTS) {
    const t = overrides[s.field] || rem[s.field];
    if (!t) continue;
    const bits = String(t).split(':');
    const hh = parseInt(bits[0], 10), mm = parseInt(bits[1] || '0', 10);
    if (isNaN(hh) || isNaN(mm)) continue;
    const dueMin = hh * 60 + mm - (Number(rem.leadMinutes) || 0);
    const late = (now.hh * 60 + now.mm) - dueMin;
    if (late < 0 || late > (Number(rem.windowMinutes) || 15)) continue;
    if (s.key === 'checkIn' && day.checkIn) continue;
    if (s.key === 'breakStart' && (day.activeBreak || day.breakStartISO)) continue;
    if (s.key === 'breakEnd' && !day.activeBreak) continue;
    if (s.key === 'checkOut' && lastSessionClosed(day)) continue;
    out.push({ slot: s.key, time: t, tokens, late });
  }
  return out;
}

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function accessToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const aud = sa.token_uri || 'https://oauth2.googleapis.com/token';
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claim = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPES.join(' '), aud, iat: now, exp: now + 3600 }));
  const signer = createSign('RSA-SHA256');
  signer.update(head + '.' + claim);
  const assertion = head + '.' + claim + '.' + b64url(signer.sign(sa.private_key));
  const res = await fetch(aud, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
  });
  if (!res.ok) throw new Error('token ' + res.status + ': ' + (await res.text()).slice(0, 300));
  return (await res.json()).access_token;
}

async function dbGet(base, path, token) {
  const res = await fetch(`${base}/${path}.json?access_token=${encodeURIComponent(token)}`);
  if (!res.ok) throw new Error('db ' + path + ' ' + res.status + ': ' + (await res.text()).slice(0, 200));
  return res.json();
}

async function dbSet(base, path, value, token) {
  const res = await fetch(`${base}/${path}.json?access_token=${encodeURIComponent(token)}`, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
  });
  if (!res.ok) throw new Error('db write ' + path + ' ' + res.status);
}

async function dbRemove(base, path, token) {
  await fetch(`${base}/${path}.json?access_token=${encodeURIComponent(token)}`, { method: 'DELETE' });
}

async function sendPush(projectId, token, payload, accessTok) {
  const body = {
    message: {
      token,
      data: {
        title: payload.title, body: payload.body,
        link: payload.link, tag: payload.tag
      },
      webpush: {
        headers: { TTL: String(payload.ttl), Urgency: 'high' },
        fcm_options: { link: payload.link }
      },
      android: { priority: 'high' }
    }
  };
  const res = await fetch(`https://fcm.googleapis.com/v1/projects/${projectId}/messages:send`, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + accessTok, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (res.ok) return { ok: true };
  const text = (await res.text()).slice(0, 300);
  const dead = /UNREGISTERED|INVALID_ARGUMENT|NOT_FOUND|SENDER_ID_MISMATCH/.test(text);
  return { ok: false, dead, text };
}

async function main() {
  const sa = JSON.parse(process.env.FCM_SERVICE_ACCOUNT || '{}');
  if (!sa.client_email || !sa.private_key) throw new Error('FCM_SERVICE_ACCOUNT مش موجود أو ناقص');
  const base = (process.env.FIREBASE_DB_URL || `https://${sa.project_id}-default-rtdb.firebaseio.com`).replace(/\/$/, '');
  const now = cairoNow();
  if (now.hh < 6 || now.hh > 20) { console.log('خارج ساعات العمل — مفيش إرسال', now); return; }

  const token = await accessToken(sa);
  const [rem, users, att, leaves, log] = await Promise.all([
    dbGet(base, 'settings/companyRules/reminders', token),
    dbGet(base, 'users', token),
    dbGet(base, 'attendance', token),
    dbGet(base, 'leaves', token),
    dbGet(base, 'remindersLog/' + now.dateStr, token)
  ]);
  if (!rem || !rem.enabled) { console.log('التذكيرات مقفولة من الإعدادات'); return; }

  let sent = 0;
  for (const [uid, user] of Object.entries(users || {})) {
    if (!user) continue;
    const due = dueFor({ ...user, id: uid }, rem, att, leaves, now);
    for (const d of due) {
      if (log && log[d.slot] && log[d.slot][uid]) continue;
      const t = TEXT[d.slot];
      for (const tk of d.tokens) {
        const r = await sendPush(sa.project_id, tk, {
          title: t.title, body: t.body, link: './#reminders', tag: 'mozna-' + d.slot,
          ttl: (Number(rem.ttlMinutes) || 30) * 60
        }, token);
        if (r.ok) { sent++; console.log('sent', uid, d.slot, tk.slice(0, 12)); }
        else {
          console.log('fail', uid, d.slot, r.text);
          if (r.dead) await dbRemove(base, `pushTokens/${uid}/${tk}`, token);
        }
      }
      await dbSet(base, `remindersLog/${now.dateStr}/${d.slot}/${uid}`, { at: Date.now(), by: 'actions' }, token);
    }
  }
  console.log('done', { date: now.dateStr, time: `${now.hh}:${String(now.mm).padStart(2, '0')}`, sent });
}

// ---------- اختبار محلي للمنطق بدون شبكة ----------
function selfTest() {
  const rem = {
    enabled: true, leadMinutes: 5, checkIn: '08:00', breakStart: '12:30', breakEnd: '13:30',
    checkOut: '16:00', windowMinutes: 15, workDays: [0, 1, 2, 3, 4]
  };
  const user = { id: 'u1', pushTokens: { 'tok-a': { at: 1, ua: 'x', platform: 'android' } } };
  const at = (hh, mm, wd = 0) => ({ y: 2026, m: 12, d: 13, hh, mm, wd, dateStr: '2026-12-13', ym: '2026-12', dayKey: '13' });
  const att = {};
  const cases = [
    ['07:54 قبل الموعد بدقيقة — مفيش', at(7, 54), {}, 0],
    ['07:55 بالظبط — تذكير حضور', at(7, 55), {}, 1],
    ['08:05 متأخر 10 دقايق — لسه بيتبعت', at(8, 5), {}, 1],
    ['08:12 متأخر 17 دقيقة — بره النافذة', at(8, 12), {}, 0],
    ['07:55 بعد ما سجل حضور — مفيش', at(7, 55), { u1: { '2026-12': { '13': { checkIn: '07:50' } } } }, 0],
    ['12:25 استراحة', at(12, 25), {}, 1],
    ['13:25 نهاية استراحة من غير استراحة مفتوحة — مفيش', at(13, 25), {}, 0],
    ['13:25 نهاية استراحة واستراحة مفتوحة — تذكير', at(13, 25), { u1: { '2026-12': { '13': { activeBreak: 1734000000000 } } } }, 1],
    ['15:55 انصراف', at(15, 55), {}, 1],
    ['15:55 انصراف بعد ما سجل — مفيش', at(15, 55), { u1: { '2026-12': { '13': { sessions: { s1: { checkIn: '07:50', checkOut: '15:40' } } } } } }, 0],
    ['الجمعة (مش يوم عمل) — مفيش', at(7, 55, 5), {}, 0]
  ];
  let pass = 0;
  for (const [name, now, a, want] of cases) {
    const got = dueFor(user, rem, a, {}, now).length;
    const ok = got === want;
    if (ok) pass++;
    console.log((ok ? 'PASS' : 'FAIL') + '  ' + name + '  (got ' + got + ', want ' + want + ')');
  }
  // إجازة معتمدة
  const leave = { l1: { userId: 'u1', status: 'approved', startDate: '2026-12-13', endDate: '2026-12-13' } };
  const onLeaveGot = dueFor(user, rem, {}, leave, at(7, 55)).length;
  console.log((onLeaveGot === 0 ? 'PASS' : 'FAIL') + '  إجازة معتمدة — مفيش تذكير (got ' + onLeaveGot + ')');
  // استثناء لموظف واحد
  const ex = dueFor({ ...user, reminderTimes: { checkIn: '09:00' } }, rem, {}, {}, at(7, 55)).filter(d => d.slot === 'checkIn').length;
  console.log((ex === 0 ? 'PASS' : 'FAIL') + '  استثناء شخصي 09:00 — مفيش تذكير 07:55 (got ' + ex + ')');
  const ex2 = dueFor({ ...user, reminderTimes: { checkIn: '09:00' } }, rem, {}, {}, at(8, 55)).filter(d => d.slot === 'checkIn').length;
  console.log((ex2 === 1 ? 'PASS' : 'FAIL') + '  استثناء شخصي 09:00 — تذكير 08:55 (got ' + ex2 + ')');
  // التوقيت الصيفي: القاهرة +3 في يوليو
  const summer = cairoNow(new Date('2026-07-15T05:00:00Z'));
  console.log((summer.hh === 8 ? 'PASS' : 'FAIL') + '  التوقيت الصيفي: 05:00 UTC = ' + summer.hh + ':00 القاهرة (المفروض 8)');
  const winter = cairoNow(new Date('2026-12-13T05:00:00Z'));
  console.log((winter.hh === 7 ? 'PASS' : 'FAIL') + '  التوقيت الشتوي: 05:00 UTC = ' + winter.hh + ':00 القاهرة (المفروض 7)');
  console.log('self-test: ' + pass + '/' + cases.length);
}

if (process.argv.includes('--self-test')) selfTest();
else main().catch(e => { console.error(e.message); process.exit(1); });
