import { NextResponse } from 'next/server';
import { auth, currentUser } from '@clerk/nextjs';
import { randomBytes } from 'crypto';
import { appwrite } from '@/lib/appwrite';
import { checkRateLimit, rateLimitResponse } from '@/lib/rate-limit';
import { getOrFetch } from '@/lib/server-cache';

// Never prerender at build time: every request needs the live session/DB.
export const dynamic = 'force-dynamic';

/**
 * Mirrors the signed-in Clerk user into Appwrite Auth.
 *
 * Cached server-side for 10 min + rate-limited so page reloads and remounts
 * don't fire redundant Appwrite Auth lookups.
 */
export async function POST() {
  const { userId } = auth();
  if (!userId) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const rl = checkRateLimit({
    namespace: 'db:auth-sync',
    identifier: userId,
    limit: 10,
    windowMs: 5 * 60_000,
  });
  if (!rl.allowed) return rateLimitResponse(rl.retryAfterSec);

  try {
    const result = await getOrFetch(
      `auth-sync:${userId}`,
      10 * 60_000,
      async () => {
        try {
          await appwrite.users.get(userId);
          return { success: true, created: false };
        } catch (e: any) {
          const isNotFound = e?.code === 404 || e?.status === 404;
          if (!isNotFound) throw e;
        }

        const clerkUser = await currentUser();
        const email = clerkUser?.emailAddresses?.[0]?.emailAddress || undefined;
        const name =
          [clerkUser?.firstName, clerkUser?.lastName].filter(Boolean).join(' ') ||
          clerkUser?.username ||
          undefined;

        const unusedPassword = `${randomBytes(24).toString('base64url')}A1!`;
        await appwrite.users.create(userId, email, undefined, unusedPassword, name);
        return { success: true, created: true };
      },
      { tier: 'memory' }
    );

    return NextResponse.json(result);
  } catch (error: any) {
    console.error('[Appwrite Auth Sync] Failed:', error?.message || error);
    return NextResponse.json(
      { success: false, message: 'Appwrite sync skipped (offline/unreachable)' },
      { status: 200 }
    );
  }
}
