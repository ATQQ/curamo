import { db } from '../db';
import { sources, settings } from '../db/schema';
import { eq } from 'drizzle-orm';
import { syncSource } from './rss';

// codeflicker-fix: Issue-003/omqhsufe4v4b57d9aduy
// 定时同步间隔类型
export type SyncInterval = 'off' | '5min' | '15min';

// 类型检查函数
function isValidSyncInterval(value: string): value is SyncInterval {
  return ['off', '5min', '15min'].includes(value);
}

// 间隔映射到毫秒
const INTERVAL_MAP: Record<SyncInterval, number | null> = {
  'off': null,
  '5min': 5 * 60 * 1000,
  '15min': 15 * 60 * 1000,
};

// 设置 key
const SYNC_INTERVAL_KEY = 'sync_interval';
const LAST_SYNC_TIME_KEY = 'last_sync_time';

// 定时器 ID - 使用 ReturnType<typeof setInterval>
let syncTimer: ReturnType<typeof setInterval> | null = null;

/**
 * 获取当前同步间隔设置
 */
export async function getSyncInterval(): Promise<SyncInterval> {
  const result = await db
    .select()
    .from(settings)
    .where(eq(settings.key, SYNC_INTERVAL_KEY))
    .get();
  
  // codeflicker-fix: Issue-003/omqhsufe4v4b57d9aduy
  // 使用类型检查函数确保类型安全
  const value = result?.value;
  if (value && isValidSyncInterval(value)) {
    return value;
  }
  return 'off';
}

/**
 * 更新同步间隔设置
 */
export async function setSyncInterval(interval: SyncInterval): Promise<void> {
  const existing = await db
    .select()
    .from(settings)
    .where(eq(settings.key, SYNC_INTERVAL_KEY))
    .get();
  
  if (existing) {
    await db
      .update(settings)
      .set({ value: interval })
      .where(eq(settings.key, SYNC_INTERVAL_KEY));
  } else {
    await db.insert(settings).values({ key: SYNC_INTERVAL_KEY, value: interval });
  }
  
  // 重启定时器
  await restartScheduler();
}

/**
 * 获取上次同步时间
 */
export async function getLastSyncTime(): Promise<string | null> {
  const result = await db
    .select()
    .from(settings)
    .where(eq(settings.key, LAST_SYNC_TIME_KEY))
    .get();
  
  return result?.value || null;
}

/**
 * 更新上次同步时间
 */
async function updateLastSyncTime(): Promise<void> {
  const now = new Date().toISOString();
  const existing = await db
    .select()
    .from(settings)
    .where(eq(settings.key, LAST_SYNC_TIME_KEY))
    .get();
  
  if (existing) {
    await db
      .update(settings)
      .set({ value: now })
      .where(eq(settings.key, LAST_SYNC_TIME_KEY));
  } else {
    await db.insert(settings).values({ key: LAST_SYNC_TIME_KEY, value: now });
  }
}

/**
 * 同步所有订阅源
 */
async function syncAllSources(): Promise<void> {
  console.log('[Scheduler] Starting scheduled sync for all sources...');
  
  try {
    const allSources = await db.select().from(sources).all();
    
    if (allSources.length === 0) {
      console.log('[Scheduler] No sources to sync');
      return;
    }
    
    const results = await Promise.allSettled(
      allSources.map(source => syncSource(source))
    );
    
    const rejected = results.filter(r => r.status === 'rejected');
    if (rejected.length > 0) {
      console.error(`[Scheduler] Failed to sync ${rejected.length} sources`);
    }
    
    await updateLastSyncTime();
    console.log(`[Scheduler] Sync completed for ${allSources.length} sources`);
  } catch (err) {
    console.error('[Scheduler] Error during scheduled sync:', err);
  }
}

/**
 * 启动定时器
 */
function startTimer(intervalMs: number): void {
  if (syncTimer) {
    clearInterval(syncTimer);
  }
  
  syncTimer = setInterval(syncAllSources, intervalMs);
  console.log(`[Scheduler] Started sync timer with interval: ${intervalMs / 1000 / 60} minutes`);
}

/**
 * 停止定时器
 */
function stopTimer(): void {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
    console.log('[Scheduler] Stopped sync timer');
  }
}

/**
 * 重启定时器 (在更新设置后调用)
 */
export async function restartScheduler(): Promise<void> {
  const interval = await getSyncInterval();
  const intervalMs = INTERVAL_MAP[interval];
  
  if (intervalMs === null) {
    stopTimer();
    console.log('[Scheduler] Sync scheduler is disabled');
  } else {
    startTimer(intervalMs);
  }
}

/**
 * 初始化定时器 (应用启动时调用)
 */
export async function initScheduler(): Promise<void> {
  await restartScheduler();
}
