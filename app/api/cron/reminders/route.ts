import { NextResponse } from 'next/server';
import { appwrite } from '@/lib/appwrite';
import { Query } from 'node-appwrite';
import crypto from 'crypto';
import { getUserEmail, send1HourPrepEmail, sendTomorrowReminderEmail } from '@/lib/mail-templates';

// Never prerender at build time: every request needs the live session/DB.
export const dynamic = 'force-dynamic';

function getNotificationId(prefix: string, meetingId: string, suffix?: string | number): string {
  const input = suffix ? `${prefix}_${meetingId}_${suffix}` : `${prefix}_${meetingId}`;
  return crypto.createHash('md5').update(input).digest('hex');
}

const DATABASE_ID = 'castdb';
const SCHEDULES_COLLECTION = 'schedules';
const NOTIFICATIONS_COLLECTION = 'notifications';

export async function GET(req: Request) {
  try {
    // This route is public in middleware (Vercel Cron has no Clerk session), so the
    // secret is mandatory: without CRON_SECRET configured, nobody can trigger it.
    const authHeader = req.headers.get('authorization');
    if (!process.env.CRON_SECRET || authHeader !== `Bearer ${process.env.CRON_SECRET}`) {
      return NextResponse.json({ error: 'Unauthorized Cron Invocation' }, { status: 401 });
    }

    const now = new Date();
    const nowMs = now.getTime();
    const windowEndIso = new Date(nowMs + 28 * 60 * 60 * 1000).toISOString();

    // 1. SARGable range scan via idx_sched_starts + explicit column projection (no SELECT *)
    const schedulesResponse = await appwrite.databases.listDocuments(
      DATABASE_ID,
      SCHEDULES_COLLECTION,
      [
        Query.greaterThanEqual('startsAt', now.toISOString()),
        Query.lessThanEqual('startsAt', windowEndIso),
        Query.orderAsc('startsAt'),
        Query.select(['$id', 'meetingId', 'title', 'description', 'startsAt', 'duration', 'createdBy']),
        Query.limit(200),
      ]
    );

    // 2. Eliminate N+1: collect every candidate reminder notification ID before looping
    // and check existence in a single batched Query.equal('$id', chunk) with $id projection.
    interface PendingReminder {
      kind: '1h' | '24h';
      notifId: string;
      schedule: any;
    }
    const pendingReminders: PendingReminder[] = [];
    let processedCount = 0;

    for (const schedule of schedulesResponse.documents) {
      const startsAtTime = new Date(schedule.startsAt).getTime();
      const diffMins = (startsAtTime - nowMs) / 60000;
      if (diffMins < 0) continue;

      processedCount++;
      const meetingId = schedule.meetingId;

      if (diffMins > 30 && diffMins <= 60) {
        pendingReminders.push({
          kind: '1h',
          notifId: getNotificationId('email_1h', meetingId),
          schedule,
        });
      }
      if (diffMins > 18 * 60 && diffMins <= 28 * 60) {
        pendingReminders.push({
          kind: '24h',
          notifId: getNotificationId('email_24h', meetingId),
          schedule,
        });
      }
    }

    const existingNotifIds = new Set<string>();
    const uniqueCandidateIds = Array.from(new Set(pendingReminders.map((r) => r.notifId)));
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueCandidateIds.length; i += 100) {
      chunks.push(uniqueCandidateIds.slice(i, i + 100));
    }
    await Promise.all(
      chunks.map(async (chunk) => {
        const res = await appwrite.databases.listDocuments(
          DATABASE_ID,
          NOTIFICATIONS_COLLECTION,
          [Query.equal('$id', chunk), Query.select(['$id']), Query.limit(100)]
        );
        for (const doc of res.documents) {
          existingNotifIds.add(doc.$id);
        }
      })
    );

    // Deduplicate Clerk email lookups per user within this cron run
    const emailCache = new Map<string, Promise<string | null>>();
    const resolveUserEmail = (uid: string) => {
      let pending = emailCache.get(uid);
      if (!pending) {
        pending = getUserEmail(uid);
        emailCache.set(uid, pending);
      }
      return pending;
    };

    let emailsSent = 0;

    for (const reminder of pendingReminders) {
      if (existingNotifIds.has(reminder.notifId)) continue;

      const { schedule, kind, notifId } = reminder;
      const userId = schedule.createdBy;
      const userEmail = userId ? await resolveUserEmail(userId) : null;
      if (!userEmail) continue;

      const durationMins = Number(schedule.duration || 60);

      if (kind === '1h') {
        await send1HourPrepEmail({
          meetingId: schedule.meetingId,
          title: schedule.title,
          startsAt: schedule.startsAt,
          duration: durationMins,
          description: schedule.description,
          recipientEmail: userEmail,
        });

        await appwrite.databases.createDocument(
          DATABASE_ID,
          NOTIFICATIONS_COLLECTION,
          notifId,
          {
            userId,
            text: `1-Hour Prep Email sent: ${schedule.title}`,
            read: true,
            type: 'email',
            createdAt: new Date().toISOString(),
          }
        );
      } else {
        await sendTomorrowReminderEmail({
          meetingId: schedule.meetingId,
          title: schedule.title,
          startsAt: schedule.startsAt,
          duration: durationMins,
          description: schedule.description,
          recipientEmail: userEmail,
        });

        await appwrite.databases.createDocument(
          DATABASE_ID,
          NOTIFICATIONS_COLLECTION,
          notifId,
          {
            userId,
            text: `Email reminder sent for tomorrow: ${schedule.title}`,
            read: true,
            type: 'email',
            createdAt: new Date().toISOString(),
          }
        );
      }

      existingNotifIds.add(notifId);
      emailsSent++;
    }

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      processedCount,
      emailsSent,
    });
  } catch (error: any) {
    console.error('[Vercel Cron Reminders Error]:', error);
    return NextResponse.json({ error: error.message || 'Internal Server Error' }, { status: 500 });
  }
}
