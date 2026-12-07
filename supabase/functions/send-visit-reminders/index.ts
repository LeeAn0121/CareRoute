// 1분마다(Cron) 호출되어, 지금 이 순간이 방문 예정 시간인 어르신을 찾아
// 등록된 모든 기기(push_subscriptions)에 Web Push 알림을 보낸다.
// 앱이 꺼져있거나 백그라운드여도 브라우저가 서비스워커의 'push' 이벤트를
// 깨워서 알림을 띄워주기 때문에, 클라이언트의 setInterval 방식과 달리
// 실제로 신뢰할 수 있는 알림이 된다.

import webpush from "npm:web-push@3.6.7";

const VAPID_PUBLIC_KEY = Deno.env.get("VAPID_PUBLIC_KEY")!;
const VAPID_PRIVATE_KEY = Deno.env.get("VAPID_PRIVATE_KEY")!;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

webpush.setVapidDetails(
  "mailto:careroute-admin@example.com",
  VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY,
);

function seoulNow() {
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  });
  const parts = Object.fromEntries(
    fmt.formatToParts(new Date()).map((p) => [p.type, p.value]),
  );
  const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return {
    ymd: `${parts.year}-${parts.month}-${parts.day}`,
    hm: `${parts.hour}:${parts.minute}`,
    weekday: weekdayMap[parts.weekday],
  };
}

const restHeaders = {
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
  "Content-Type": "application/json",
};

Deno.serve(async (req) => {
  if (req.headers.get('Authorization') !== `Bearer ${SERVICE_ROLE_KEY}`) {
    return new Response('Unauthorized', { status: 401 });
  }
  if (Deno.env.get('VISIT_ALERTS_ENABLED') !== 'true') {
    return new Response('Visit reminders temporarily paused for access-control recovery', { status: 503 });
  }
  const { ymd, hm, weekday } = seoulNow();
  const notifiedKey = `${ymd}_${hm}`;

  // Read every page before sending: a missing state page must never allow a reminder.
  const recipients: any[] = [];
  const planned = new Set<string>();
  const inactive = new Set<string>();
  const datedStart = new Map<string, string | null>();
  try {
    for (let offset = 0; ; offset += 500) {
      const recRes = await fetch(
        `${SUPABASE_URL}/rest/v1/recipients?select=id,name,address,visit_time,notes,recurring_weekdays,last_notified_key&order=id&offset=${offset}&limit=500`,
        { headers: restHeaders },
      );
      if (!recRes.ok) throw new Error("Recipient fetch failed");
      const rows = await recRes.json();
      if (!Array.isArray(rows)) throw new Error("Invalid recipients response");
      recipients.push(...rows);
      if (rows.length < 500) break;
    }
    for (let offset = 0; ; offset += 500) {
      const stateRes = await fetch(
        `${SUPABASE_URL}/rest/v1/visit_sessions?select=recipient_id,status,has_schedule_time,scheduled_start&visit_date=eq.${ymd}&order=id&offset=${offset}&limit=500`,
        { headers: restHeaders },
      );
      if (!stateRes.ok) throw new Error("Visit state fetch failed");
      const states = await stateRes.json();
      if (!Array.isArray(states)) throw new Error("Invalid visit state response");
      for (const row of states) {
        if (!row || typeof row.status !== "string" ||
            (row.recipient_id !== null && typeof row.recipient_id !== "string")) {
          throw new Error("Invalid visit state");
        }
        if (row.recipient_id) {
          (row.status === "planned" ? planned : inactive).add(row.recipient_id);
          if (row.has_schedule_time === true) {
            if (row.scheduled_start !== null && (typeof row.scheduled_start !== 'string' ||
                !/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(row.scheduled_start))) {
              throw new Error('Invalid dated visit time');
            }
            datedStart.set(row.recipient_id, row.scheduled_start);
          }
        }
      }
      if (states.length < 500) break;
    }
  } catch {
    return new Response("방문 상태 확인 실패", { status: 503 });
  }
  const isScheduledToday = (r: any) =>
    planned.has(r.id) ||
    r.notes?.split(",").map((value: string) => value.trim()).includes(ymd) ||
    (r.recurring_weekdays && r.recurring_weekdays.split(",").map(Number).includes(weekday));

  const startForToday = (r: any) => {
    if (datedStart.has(r.id)) return datedStart.get(r.id);
    const legacyTag = r.notes?.match(/TIME:(\d{2}:\d{2})/);
    return legacyTag?.[1] ?? (r.visit_time && r.visit_time !== '00:00:00' ? r.visit_time.slice(0, 5) : null);
  };
  const due = recipients.filter((r: any) =>
    isScheduledToday(r) && !inactive.has(r.id) &&
    startForToday(r) === hm &&
    r.last_notified_key !== notifiedKey
  );

  if (due.length === 0) {
    return new Response(JSON.stringify({ sent: 0, due: 0 }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  const subscriptionsByRecipient = new Map<string, any[]>();
  try {
    for (const recipient of due) {
      const response = await fetch(`${SUPABASE_URL}/rest/v1/rpc/authorized_visit_subscriptions`, {
        method: 'POST', headers: restHeaders,
        body: JSON.stringify({ p_recipient_id: recipient.id }),
      });
      if (!response.ok) throw new Error('Subscription authorization unavailable');
      const subscriptions = await response.json();
      if (!Array.isArray(subscriptions)) throw new Error('Invalid authorized subscriptions');
      subscriptionsByRecipient.set(recipient.id, subscriptions);
    }
  } catch {
    return new Response('알림 수신 계정 확인 실패', { status: 503 });
  }

  let sent = 0;
  const errors: any[] = [];
  for (const recipient of due) {
    const payload = JSON.stringify({
      title: "케어루트 알림 🚨",
      body: '예정된 방문 시간이 다가옵니다. 케어루트에서 일정을 확인해 주세요.',
      url: `/CareRoute/?focus=${recipient.id}`,
      recipientId: recipient.id,
    });

    for (const sub of subscriptionsByRecipient.get(recipient.id) || []) {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          payload,
        );
        sent++;
      } catch (err: any) {
        // 만료되었거나 사용자가 알림을 끈 구독은 정리
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          await fetch(`${SUPABASE_URL}/rest/v1/push_subscriptions?id=eq.${sub.id}`, {
            method: "DELETE",
            headers: restHeaders,
          });
        } else {
          console.error("push failed", err?.statusCode || 'unknown');
        }
        errors.push({
          statusCode: err?.statusCode,
        });
      }
    }

    await fetch(`${SUPABASE_URL}/rest/v1/recipients?id=eq.${recipient.id}`, {
      method: "PATCH",
      headers: restHeaders,
      body: JSON.stringify({ last_notified_key: notifiedKey }),
    });
  }

  return new Response(JSON.stringify({ sent, due: due.length, subscriptions: subscriptions.length, errors }), {
    headers: { "Content-Type": "application/json" },
  });
});
