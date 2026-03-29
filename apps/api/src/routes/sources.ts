import { Elysia, t } from 'elysia';
import { db } from '../db';
import { sources, articles } from '../db/schema';
import { eq } from 'drizzle-orm';
import { syncSource } from '../services/rss';

export const sourcesRoutes = new Elysia({ prefix: '/sources' })
  .get('/', async () => {
    return await db.select().from(sources).all();
  })
  .post('/', async ({ body }) => {
    const [newSource] = await db.insert(sources).values(body).returning();
    return newSource;
  }, {
    body: t.Object({
      name: t.String(),
      url: t.String(),
      type: t.Optional(t.Union([t.Literal('rss'), t.Literal('manual')])),
      config: t.Optional(t.Object({})), // Accept any JSON object
    })
  })
  .post('/sync', async () => {
    const allSources = await db.select().from(sources).all();
    
    // Sync all sources and wait for completion
    const results = await Promise.allSettled(allSources.map(source => syncSource(source)));
    
    const rejected = results.filter(r => r.status === 'rejected');
    if (rejected.length > 0) {
      console.error(`Failed to sync ${rejected.length} sources`);
    }
    
    return { success: true, message: 'Sync completed for all sources', count: allSources.length };
  })
  .delete('/:id', async ({ params: { id } }) => {
    // 不删除关联的文章，而是将文章的 sourceId 设为 null
    // 这样文章可以独立存在
    await db.update(articles).set({ sourceId: null }).where(eq(articles.sourceId, id));
    
    // Delete the source
    const result = await db.delete(sources).where(eq(sources.id, id)).returning();
    
    if (!result.length) {
      throw new Error('Source not found');
    }
    
    return { success: true, message: 'Source deleted, articles preserved' };
  })
  .post('/:id/sync', async ({ params: { id } }) => {
    const source = await db.select().from(sources).where(eq(sources.id, id)).get();
    if (!source) {
      throw new Error('Source not found');
    }
    
    // Sync and wait for completion
    try {
      await syncSource(source);
      return { success: true, message: 'Sync completed' };
    } catch (err) {
      console.error(err);
      throw new Error('Sync failed');
    }
  });
