import { NextResponse } from 'next/server';
import { appwrite } from '@/lib/appwrite';
import { auth } from '@clerk/nextjs';
import { Query, ID } from 'node-appwrite';
import crypto from 'crypto';
import { getUserEmail, send1HourPrepEmail, sendTomorrowReminderEmail } from '@/lib/mail-templates';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { getOrFetch, invalidateCache } from '@/lib/server-cache';

// Never prerender at build time: every request needs the live session/DB.
export const dynamic = 'force-dynamic';


function getNotificationId(prefix: string, meetingId: string, suffix?: string | number): string {
  const input = suffix ? `${prefix}_${meetingId}_${suffix}` : `${prefix}_${meetingId}`;
  return crypto.createHash('md5').update(input).digest('hex');
}

const DATABASE_ID = 'castdb';
const COLLECTION_ID = 'notifications';
const ALL_PREFIXES = ['sched', 'prep', 'soon', 'started', 'past', 'done', 'email_1h', 'email_24h'];

/** Every matching document ID, following cursors with projection (no SELECT *). */
async function listAllDocumentIds(queries: string[], max = 1000): Promise<string[]> {
  const ids: string[] = [];
  let cursor: string | undefined;
  while (ids.length < max) {
    const page = await appwrite.databases.listDocuments(DATABASE_ID, COLLECTION_ID, [
      ...queries,
      Query.select(['$id']),
      Query.limit(100),
      ...(cursor ? [Query.cursorAfter(cursor)] : []),
    ]);
    for (const d of page.documents) ids.push(d.$id);
    if (page.documents.length < 100) break;
    cursor = page.documents[page.documents.length - 1].$id;
  }
  return ids;
}

/** Single-batch existence check (eliminates N+1 getDocument loops, projects $id only). */
async function findExistingIds(ids: string[]) {
  const existing = new Set<string>();
  if (ids.length === 0) return existing;
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += 100) {
    chunks.push(ids.slice(i, i + 100));
  }
  const pages = await Promise.all(
    chunks.map((chunk) =>
      appwrite.databases.listDocuments(DATABASE_ID, COLLECTION_ID, [
        Query.equal('$id', chunk),
        Query.select(['$id']),
        Query.limit(100),
      ])
    )
  );
  for (const res of pages) {
    for (const d of res.documents) existing.add(d.$id);
  }
  return existing;
}

const appwriteErrorResponse = (error: any, label: string) => {
  console.error(`[${label}]:`, error?.code, error?.type, error?.message);
  const status = typeof error?.code === 'number' && error.code >= 400 && error.code < 600 ? error.code : 500;
  return NextResponse.json({ error: error?.message || 'Internal Server Error', type: error?.type }, { status });
};

export async function GET(req: Request) {
  try {
    const { userId } = auth();
    if (!userId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const rl = checkRateLimit({
      namespace: 'db:notifs:get',
      identifier: userId,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

    // Server-side cache (90s TTL > 60s poll interval so idle polls hit cache instead of missing;
    // invalidated immediately on every write or schedule change so zero staleness).
    const notifications = await getOrFetch(
      `notifications:${userId}`,
      90_000,
      async () => {
        const now = new Date();
        const nowMs = now.getTime();
        const cutoffMs = 24 * 60 * 60 * 1000;
        const cutoffIso = new Date(nowMs - cutoffMs).toISOString();

        // SARGable range query on indexed (createdBy, startsAt) with explicit column projection
        const schedulesResponse = await appwrite.databases.listDocuments(
          DATABASE_ID,
          'schedules',
          [
            Query.equal('createdBy', userId),
            Query.greaterThanEqual('startsAt', cutoffIso),
            Query.orderDesc('startsAt'),
            Query.select(['$id', '$createdAt', 'meetingId', 'title', 'description', 'startsAt', 'duration', 'meetingType']),
            Query.limit(100)
          ]
        );

        const candidateIds = schedulesResponse.documents
          .filter((s: any) => s.meetingId)
          .flatMap((s: any) => ALL_PREFIXES.map((p) => getNotificationId(p, s.meetingId)));
        const existingNotifIds = await findExistingIds(candidateIds);

    // Lazy-load email from Clerk ONLY if a schedule actually needs a reminder email right now
    let resolvedUserEmail: string | null | undefined;
    const getEmailLazy = async () => {
      if (resolvedUserEmail === undefined) {
        resolvedUserEmail = await getUserEmail(userId);
      }
      return resolvedUserEmail;
    };
    const notificationPromises: Promise<any>[] = [];

    for (const schedule of schedulesResponse.documents) {
      const startsAtTime = new Date(schedule.startsAt).getTime();
      const durationMins = Number(schedule.duration || 60);
      const durationMs = durationMins * 60000;
      const endsAtTime = startsAtTime + durationMs;
      const title = schedule.title;
      const meetingId = schedule.meetingId;
      const description = schedule.description;

      // Skip historical meetings older than 24 hours
      if (nowMs - startsAtTime > cutoffMs) {
        continue;
      }

      const formattedTime = new Date(schedule.startsAt).toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      });

      const diffMins = (startsAtTime - nowMs) / 60000;

      // EMAIL 1: Tomorrow / 24-Hour Reminder Email (between 18h and 28h away)
      if (diffMins > 18 * 60 && diffMins <= 28 * 60) {
        const email24hId = getNotificationId('email_24h', meetingId);
        if (!existingNotifIds.has(email24hId)) {
          const userEmail = await getEmailLazy();
          if (userEmail) {
            existingNotifIds.add(email24hId);
            notificationPromises.push(
              sendTomorrowReminderEmail({
                meetingId,
                title,
                startsAt: schedule.startsAt,
                duration: durationMins,
                description,
                recipientEmail: userEmail,
              })
                .then(() =>
                  appwrite.databases.createDocument(DATABASE_ID, COLLECTION_ID, email24hId, {
                    userId,
                    text: `Email reminder sent for tomorrow: ${title}`,
                    read: true,
                    type: 'email',
                    createdAt: new Date().toISOString(),
                  })
                )
                .catch((err: any) => console.error('[Tomorrow Email Error]:', err))
            );
          }
        }
      }

      // EMAIL 2: 1-Hour Prep Reminder Email (starts within 5m to 65m; deduped by deterministic ID)
      if (diffMins > 5 && diffMins <= 65) {
        const email1hId = getNotificationId('email_1h', meetingId);
        if (!existingNotifIds.has(email1hId)) {
          const userEmail = await getEmailLazy();
          if (userEmail) {
            existingNotifIds.add(email1hId);
            notificationPromises.push(
              send1HourPrepEmail({
                meetingId,
                title,
                startsAt: schedule.startsAt,
                duration: durationMins,
                description,
                recipientEmail: userEmail,
              })
                .then(() =>
                  appwrite.databases.createDocument(DATABASE_ID, COLLECTION_ID, email1hId, {
                    userId,
                    text: `1-Hour Prep Email sent: ${title}`,
                    read: true,
                    type: 'email',
                    createdAt: new Date().toISOString(),
                  })
                )
                .catch((err: any) => console.error('[1-Hour Prep Email Error]:', err))
            );
          }
        }
      }

      // 1. Preparation alert (starts in > 30 and <= 60 minutes)
      if (diffMins > 30 && diffMins <= 60) {
        const customId = getNotificationId('prep', meetingId);
        if (!existingNotifIds.has(customId)) {
          const text = `${title} starts in 1 hour. Please prepare and standby.`;
          notificationPromises.push(
            appwrite.databases.createDocument(
              DATABASE_ID,
              COLLECTION_ID,
              customId,
              {
                userId,
                text,
                read: false,
                type: 'alert',
                createdAt: new Date().toISOString()
              }
            ).catch((err: any) => {
              if (err.code !== 409) {
                console.error('[Generate Notification Error - prep]:', err);
              }
            })
          );
        }
      }


      // 2. Starting soon (starts in > 5 and <= 30 minutes)
      if (diffMins > 5 && diffMins <= 30) {
        const customId = getNotificationId('soon', meetingId);
        if (!existingNotifIds.has(customId)) {
          const text = `${title} starts in less than 30 minutes.`;
          notificationPromises.push(
            appwrite.databases.createDocument(
              DATABASE_ID,
              COLLECTION_ID,
              customId,
              {
                userId,
                text,
                read: false,
                type: 'alert',
                createdAt: new Date().toISOString()
              }
            ).catch((err: any) => {
              if (err.code !== 409) {
                console.error('[Generate Notification Error - soon]:', err);
              }
            })
          );
        }
      }

      // 3. Actual Start Time (started) (starts in <= 5 mins, and not ended yet)
      if (diffMins <= 5 && diffMins > -5) {
        const customId = getNotificationId('started', meetingId);
        if (!existingNotifIds.has(customId)) {
          const text = `${title} has started.`;
          notificationPromises.push(
            appwrite.databases.createDocument(
              DATABASE_ID,
              COLLECTION_ID,
              customId,
              {
                userId,
                text,
                read: false,
                type: 'alert',
                createdAt: new Date().toISOString()
              }
            ).catch((err: any) => {
              if (err.code !== 409) {
                console.error('[Generate Notification Error - started]:', err);
              }
            })
          );
        }
      }

      // 2. Way past schedule (past by > 15 mins, and not ended yet)
      if (nowMs - startsAtTime > 15 * 60000 && nowMs < endsAtTime) {
        const customId = getNotificationId('past', meetingId);
        if (!existingNotifIds.has(customId)) {
          const text = `${title} scheduled for ${formattedTime} is way past its schedule.`;
          notificationPromises.push(
            appwrite.databases.createDocument(
              DATABASE_ID,
              COLLECTION_ID,
              customId,
              {
                userId,
                text,
                read: false,
                type: 'alert',
                createdAt: new Date().toISOString()
              }
            ).catch((err: any) => {
              if (err.code !== 409) {
                console.error('[Generate Notification Error - past]:', err);
              }
            })
          );
        }
      }

      // 3. Meeting is now done (past endsAtTime)
      if (nowMs >= endsAtTime) {
        const customId = getNotificationId('done', meetingId);
        if (!existingNotifIds.has(customId)) {
          const text = `${title} is now done.`;
          notificationPromises.push(
            appwrite.databases.createDocument(
              DATABASE_ID,
              COLLECTION_ID,
              customId,
              {
                userId,
                text,
                read: false,
                type: 'success',
                createdAt: new Date().toISOString()
              }
            ).catch((err: any) => {
              if (err.code !== 409) {
                console.error('[Generate Notification Error - done]:', err);
              }
            })
          );
        }
      }

      // 4. Fallback (scheduled successfully)
      const schedCustomId = getNotificationId('sched', meetingId);
      if (!existingNotifIds.has(schedCustomId)) {
        const formattedDate = new Date(schedule.startsAt).toLocaleString('en-US', {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
          hour12: true
        });
        const text = `${title} scheduled for ${formattedDate}.`;
        notificationPromises.push(
          appwrite.databases.createDocument(
            DATABASE_ID,
            COLLECTION_ID,
            schedCustomId,
            {
              userId,
              text,
              read: false,
              type: schedule.meetingType === 'instant' ? 'success' : (schedule.meetingType === 'ai' ? 'ai' : 'scheduled'),
              createdAt: schedule.$createdAt || new Date().toISOString()
            }
          ).catch((err: any) => {
            if (err.code !== 409) {
              console.error('[Generate Notification Error - sched]:', err);
            }
          })
        );
      }
    }

    // Wait for all newly generated notifications to be created in DB
    if (notificationPromises.length > 0) {
      await Promise.all(notificationPromises);
    }

    // Fetch the latest 50 visible (non-deleted) notifications using explicit projection (no SELECT *)
    const finalResponse = await appwrite.databases.listDocuments(
      DATABASE_ID,
      COLLECTION_ID,
      [
        Query.equal('userId', userId),
        Query.notEqual('type', 'deleted'),
        Query.orderDesc('createdAt'),
        Query.select(['$id', 'text', 'read', 'type', 'createdAt']),
        Query.limit(50)
      ]
    );
    const finalDocuments = finalResponse.documents;

    const NOTIFICATION_PREFIXES = ['sched', 'prep', 'soon', 'started', 'past', 'done', 'email_1h', 'email_24h'];
    const scheduleByNotificationId = new Map<string, any>();
    for (const schedule of schedulesResponse.documents) {
      if (!schedule.meetingId) continue;
      for (const prefix of NOTIFICATION_PREFIXES) {
        scheduleByNotificationId.set(getNotificationId(prefix, schedule.meetingId), schedule);
      }
    }

    const JOINABLE_BEFORE_MS = 30 * 60000;
    const hrefFor = (docId: string): string => {
      const schedule = scheduleByNotificationId.get(docId);
      if (!schedule) return '/upcoming';
      const startsAt = new Date(schedule.startsAt).getTime();
      const endsAt = startsAt + Number(schedule.duration || 60) * 60000;
      const isJoinableNow = nowMs >= startsAt - JOINABLE_BEFORE_MS && nowMs < endsAt;
      return isJoinableNow ? `/meeting/${encodeURIComponent(schedule.meetingId)}` : '/upcoming';
    };

    return finalDocuments.map((doc: any) => ({
      id: doc.$id,
      text: doc.text,
      read: doc.read,
      type: doc.type,
      createdAt: doc.createdAt,
      href: hrefFor(doc.$id),
    }));
      }
    );

    return NextResponse.json(
      { notifications },
      { headers: { 'Cache-Control': 'no-store, max-age=0' } }
    );
  } catch (error: any) {
    console.warn('[Get Notifications Warning]: Appwrite unreachable, returning fallback:', error?.message || error);
    return NextResponse.json({ notifications: [], degraded: true }, { status: 200 });
  }
}

export async function POST(req: Request) {
  try {
    const { userId: activeUserId } = auth();
    if (!activeUserId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const rl = checkRateLimit({
      namespace: 'db:notifs:write',
      identifier: activeUserId,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

    const { text, type } = await req.json();
    if (!text || !type) {
      return NextResponse.json({ error: 'Missing text or type' }, { status: 400 });
    }

    const newDoc = await appwrite.databases.createDocument(
      DATABASE_ID,
      COLLECTION_ID,
      ID.unique(),
      {
        userId: activeUserId,
        text,
        read: false,
        type,
        createdAt: new Date().toISOString()
      }
    );

    invalidateCache(`notifications:${activeUserId}`);
    return NextResponse.json({ success: true, notification: newDoc });
  } catch (error: any) {
    return appwriteErrorResponse(error, 'Create Notification Error');
  }
}

export async function PUT(req: Request) {
  try {
    const { userId: activeUserId } = auth();
    if (!activeUserId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const rl = checkRateLimit({
      namespace: 'db:notifs:write',
      identifier: activeUserId,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

    const { ids, markAll } = await req.json();

    if (markAll) {
      // Paginate IDs only (no SELECT *) using indexed (userId, read, type)
      const unreadIds = await listAllDocumentIds([
        Query.equal('userId', activeUserId),
        Query.equal('read', false),
        Query.notEqual('type', 'deleted'),
      ]);

      for (let i = 0; i < unreadIds.length; i += 10) {
        const batch = unreadIds.slice(i, i + 10);
        await Promise.all(
          batch.map((docId) =>
            appwrite.databases
              .updateDocument(DATABASE_ID, COLLECTION_ID, docId, { read: true })
              .catch((err: any) => {
                if (err?.code !== 404) throw err;
              })
          )
        );
      }
      invalidateCache(`notifications:${activeUserId}`);
      return NextResponse.json({ success: true, updated: unreadIds.length, message: 'All notifications marked as read' });
    }

    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json({ error: 'Invalid notification IDs' }, { status: 400 });
    }

    // Batch ownership verification in ONE query (eliminates N+1 getDocument loop)
    const owned = await appwrite.databases.listDocuments(DATABASE_ID, COLLECTION_ID, [
      Query.equal('$id', ids.slice(0, 100)),
      Query.equal('userId', activeUserId),
      Query.select(['$id']),
      Query.limit(100),
    ]);

    await Promise.all(
      owned.documents.map((d: any) =>
        appwrite.databases
          .updateDocument(DATABASE_ID, COLLECTION_ID, d.$id, { read: true })
          .catch((err: any) => {
            if (err?.code !== 404) throw err;
          })
      )
    );

    invalidateCache(`notifications:${activeUserId}`);
    return NextResponse.json({ success: true });
  } catch (error: any) {
    return appwriteErrorResponse(error, 'Update Notifications Error');
  }
}

export async function DELETE(req: Request) {
  try {
    const { userId: activeUserId } = auth();
    if (!activeUserId) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    const rl = checkRateLimit({
      namespace: 'db:notifs:write',
      identifier: activeUserId,
      limit: 30,
      windowMs: 60_000,
    });
    if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

    const { searchParams } = new URL(req.url);
    const id = searchParams.get('id');
    const clearAll = searchParams.get('clearAll');

    if (clearAll === 'true') {
      // Soft-delete ALL visible notifications (ID projection only)
      const userNotifIds = await listAllDocumentIds([
        Query.equal('userId', activeUserId),
        Query.notEqual('type', 'deleted'),
      ]);
      for (let i = 0; i < userNotifIds.length; i += 10) {
        const batch = userNotifIds.slice(i, i + 10);
        await Promise.all(
          batch.map((docId) =>
            appwrite.databases
              .updateDocument(DATABASE_ID, COLLECTION_ID, docId, { type: 'deleted', read: true })
              .catch((err: any) => {
                if (err?.code !== 404) throw err;
              })
          )
        );
      }
      invalidateCache(`notifications:${activeUserId}`);
      return NextResponse.json({ success: true, cleared: userNotifIds.length, message: 'All notifications cleared' });
    }

    if (!id) {
      return NextResponse.json({ error: 'Notification ID is required' }, { status: 400 });
    }

    // Single projected ownership check
    const match = await appwrite.databases.listDocuments(DATABASE_ID, COLLECTION_ID, [
      Query.equal('$id', id),
      Query.select(['$id', 'userId']),
      Query.limit(1),
    ]);
    if (match.documents.length === 0) {
      invalidateCache(`notifications:${activeUserId}`);
      return NextResponse.json({ success: true, message: 'Notification already deleted' });
    }
    if (match.documents[0].userId !== activeUserId) {
      return NextResponse.json({ error: 'Unauthorized: Notification belongs to a different user' }, { status: 403 });
    }

    await appwrite.databases.updateDocument(DATABASE_ID, COLLECTION_ID, id, { type: 'deleted', read: true });
    invalidateCache(`notifications:${activeUserId}`);
    return NextResponse.json({ success: true, message: 'Notification marked as deleted' });
  } catch (error: any) {
    return appwriteErrorResponse(error, 'Delete Notification Error');
  }
}
