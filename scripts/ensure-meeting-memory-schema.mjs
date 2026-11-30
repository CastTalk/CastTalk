/**
 * Idempotently creates the `meeting_memories` collection, attributes, and indexes
 * in Appwrite `castdb` so finalized consolidated meeting context persists permanently
 * while live meetings stay in Upstash Redis (zero DB hammering during meetings).
 *
 * Usage: node scripts/ensure-meeting-memory-schema.mjs
 */
import fs from 'fs';
import path from 'path';
import { Client, Databases } from 'node-appwrite';

const envPath = path.join(process.cwd(), '.env.local');
const env = Object.fromEntries(
  fs
    .readFileSync(envPath, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Za-z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^["']|["']$/g, '')];
    })
);

const DATABASE_ID = 'castdb';
const COLLECTION_ID = 'meeting_memories';

const client = new Client()
  .setEndpoint(env.APPWRITE_ENDPOINT || 'https://syd.cloud.appwrite.io/v1')
  .setProject(env.APPWRITE_PROJECT_ID)
  .setKey(env.APPWRITE_SECRET);
const db = new Databases(client);

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function ensureCollection() {
  try {
    await db.getCollection(DATABASE_ID, COLLECTION_ID);
    console.log(`[EXISTS]  collection ${COLLECTION_ID}`);
  } catch (err) {
    if (err?.code !== 404) throw err;
    await db.createCollection(DATABASE_ID, COLLECTION_ID, 'Meeting Memories');
    console.log(`[CREATED] collection ${COLLECTION_ID}`);
  }
}

const STRING_ATTRS = [
  { key: 'meetingId', size: 64, required: true, array: false },
  { key: 'title', size: 255, required: true, array: false },
  { key: 'startedAt', size: 64, required: true, array: false },
  { key: 'endedAt', size: 64, required: true, array: false },
  { key: 'participantIds', size: 64, required: false, array: true },
  { key: 'participants', size: 2000, required: false, array: false },
  { key: 'summary', size: 4000, required: false, array: false },
  // >16383 uses off-page TEXT storage in Appwrite (avoids MariaDB inline row-size limit)
  // and holds consolidated { topics, decisions, actionItems } in one compact JSON payload.
  { key: 'memoryJson', size: 32000, required: false, array: false },
  { key: 'keywords', size: 2000, required: false, array: false },
  { key: 'status', size: 32, required: false, array: false },
  { key: 'updatedAt', size: 64, required: true, array: false },
];

async function ensureAttributes() {
  for (const attr of STRING_ATTRS) {
    try {
      await db.createStringAttribute(
        DATABASE_ID,
        COLLECTION_ID,
        attr.key,
        attr.size,
        attr.required,
        undefined,
        attr.array
      );
      console.log(`[CREATED] attr ${attr.key} (string${attr.array ? '[]' : ''}, ${attr.size})`);
    } catch (err) {
      if (err?.code === 409) {
        console.log(`[EXISTS]  attr ${attr.key}`);
      } else {
        console.error(`[ERROR]   attr ${attr.key}:`, err?.code, err?.message);
      }
    }
  }

  try {
    await db.createIntegerAttribute(DATABASE_ID, COLLECTION_ID, 'chunkCount', false, 0, 100000, 0);
    console.log('[CREATED] attr chunkCount (integer)');
  } catch (err) {
    if (err?.code === 409) {
      console.log('[EXISTS]  attr chunkCount');
    } else {
      console.error('[ERROR]   attr chunkCount:', err?.code, err?.message);
    }
  }
}

async function waitForAttributesReady() {
  for (let attempt = 0; attempt < 25; attempt++) {
    const col = await db.getCollection(DATABASE_ID, COLLECTION_ID);
    const pending = (col.attributes || []).filter((a) => a.status !== 'available');
    if (pending.length === 0) {
      console.log('[READY]   All attributes available');
      return;
    }
    await sleep(1000);
  }
  console.warn('[WARN]    Timed out waiting for all attributes; attempting index creation anyway');
}

const INDEXES = [
  { key: 'idx_mm_meetingId', attrs: ['meetingId'], orders: ['ASC'] },
  { key: 'idx_mm_endedAt', attrs: ['endedAt'], orders: ['DESC'] },
];

async function ensureIndexes() {
  for (const idx of INDEXES) {
    try {
      await db.createIndex(DATABASE_ID, COLLECTION_ID, idx.key, 'key', idx.attrs, idx.orders);
      console.log(`[CREATED] index ${idx.key} (${idx.attrs.join(', ')})`);
    } catch (err) {
      if (err?.code === 409) {
        console.log(`[EXISTS]  index ${idx.key}`);
      } else {
        console.error(`[ERROR]   index ${idx.key}:`, err?.code, err?.message);
      }
    }
  }
}

async function main() {
  await ensureCollection();
  await ensureAttributes();
  await waitForAttributesReady();
  await ensureIndexes();
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
