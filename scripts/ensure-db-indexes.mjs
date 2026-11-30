/**
 * Idempotently creates SARGable composite indexes on Appwrite `castdb`,
 * prioritized by highest-traffic collections first:
 *   1. notifications  (polled every 25s)
 *   2. schedules      (queried by notifications, /upcoming, CastAI, cron)
 *   3. chats          (CastAI thread sidebar)
 *   4. messages       (CastAI thread loading & auto-titling)
 *   5. tasks          (CastAI user context)
 *   6. recordings     (CastAI user context)
 *
 * Usage: node scripts/ensure-db-indexes.mjs
 */
import fs from 'fs';
import path from 'path';
import { Client, Databases } from 'node-appwrite';

const envPath = path.join(process.cwd(), '.env.local');
const env = Object.fromEntries(
  fs.readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Za-z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
    })
);

const DATABASE_ID = 'castdb';
const client = new Client()
  .setEndpoint(env.APPWRITE_ENDPOINT || 'https://syd.cloud.appwrite.io/v1')
  .setProject(env.APPWRITE_PROJECT_ID)
  .setKey(env.APPWRITE_SECRET);
const db = new Databases(client);

const INDEX_PLAN = [
  // Priority 1: notifications (hottest table)
  { col: 'notifications', key: 'idx_notifs_user_type_created', attrs: ['userId', 'type', 'createdAt'], orders: ['ASC', 'ASC', 'DESC'] },
  { col: 'notifications', key: 'idx_notifs_user_read_type', attrs: ['userId', 'read', 'type'], orders: ['ASC', 'ASC', 'ASC'] },

  // Priority 2: schedules (2nd hottest table)
  { col: 'schedules', key: 'idx_sched_owner_starts', attrs: ['createdBy', 'startsAt'], orders: ['ASC', 'DESC'] },
  { col: 'schedules', key: 'idx_sched_starts', attrs: ['startsAt'], orders: ['ASC'] },
  { col: 'schedules', key: 'idx_sched_meeting_owner', attrs: ['meetingId', 'createdBy'], orders: ['ASC', 'ASC'] },

  // Priority 3: chats
  { col: 'chats', key: 'idx_chats_user_del_upd', attrs: ['userId', 'deleted', 'updatedAt'], orders: ['ASC', 'ASC', 'DESC'] },

  // Priority 4: messages
  { col: 'messages', key: 'idx_msgs_chat_user_created', attrs: ['chatId', 'userId', 'createdAt'], orders: ['ASC', 'ASC', 'ASC'] },

  // Priority 5: tasks & recordings
  { col: 'tasks', key: 'idx_tasks_user', attrs: ['userId'], orders: ['ASC'] },
  { col: 'recordings', key: 'idx_recordings_meeting', attrs: ['meetingId'], orders: ['ASC'] },
];

async function run() {
  for (const spec of INDEX_PLAN) {
    try {
      await db.createIndex(
        DATABASE_ID,
        spec.col,
        spec.key,
        'key',
        spec.attrs,
        spec.orders
      );
      console.log(`[CREATED] ${spec.col}.${spec.key} (${spec.attrs.join(', ')})`);
    } catch (err) {
      if (err?.code === 409) {
        console.log(`[EXISTS]  ${spec.col}.${spec.key}`);
      } else {
        console.error(`[ERROR]   ${spec.col}.${spec.key}:`, err?.code, err?.message);
      }
    }
  }
}

run();
