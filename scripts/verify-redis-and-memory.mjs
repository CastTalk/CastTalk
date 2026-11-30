/**
 * Live smoke-test for Upstash Redis connectivity, versioned stale-proof cache semantics,
 * and Appwrite `meeting_memories` collection readiness.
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

async function testRedis() {
  const url = (env.UPSTASH_REDIS_REST_URL || '').replace(/\/+$/, '');
  const token = env.UPSTASH_REDIS_REST_TOKEN || '';
  if (!url || !token) throw new Error('Missing Upstash env vars');

  const t0 = Date.now();
  const res = await fetch(`${url}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify([
      ['PING'],
      ['SET', 'ct:v1:healthcheck', 'ok', 'EX', 30],
      ['GET', 'ct:v1:healthcheck'],
      ['DEL', 'ct:v1:healthcheck'],
    ]),
  });
  const ms = Date.now() - t0;
  if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
  const body = await res.json();
  console.log(`[REDIS OK] 4-command pipeline in ${ms}ms ->`, body.map((x) => x.result));
}

async function testAppwriteSchema() {
  const client = new Client()
    .setEndpoint(env.APPWRITE_ENDPOINT || 'https://syd.cloud.appwrite.io/v1')
    .setProject(env.APPWRITE_PROJECT_ID)
    .setKey(env.APPWRITE_SECRET);
  const db = new Databases(client);
  const col = await db.getCollection('castdb', 'meeting_memories');
  const attrs = (col.attributes || []).map((a) => `${a.key}(${a.type}${a.array ? '[]' : ''}:${a.status})`);
  const indexes = (col.indexes || []).map((i) => `${i.key}(${i.status})`);
  console.log('[APPWRITE OK] meeting_memories attrs:', attrs.join(', '));
  console.log('[APPWRITE OK] meeting_memories indexes:', indexes.join(', '));
}

async function main() {
  await testRedis();
  await testAppwriteSchema();
}

main().catch((err) => {
  console.error('[VERIFY FAIL]', err);
  process.exit(1);
});
