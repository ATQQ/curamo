import { Elysia, t } from 'elysia';
import { db } from '../db';
import { asyncTasks } from '../db/schema';
import { eq, desc, and } from 'drizzle-orm';
import { taskQueue } from '../services/task-queue';

export const asyncTasksRoutes = new Elysia({ prefix: '/async-tasks' })
  .get('/', async ({ query }) => {
    const { type, status, limit } = query as { type?: string, status?: any, limit?: string };
    
    let conditions = [];
    if (type) conditions.push(eq(asyncTasks.type, type));
    if (status) conditions.push(eq(asyncTasks.status, status));
    
    let queryBuilder = db.select().from(asyncTasks);
    
    if (conditions.length > 0) {
      // @ts-ignore
      queryBuilder = queryBuilder.where(and(...conditions));
    }
    
    // @ts-ignore
    queryBuilder = queryBuilder.orderBy(desc(asyncTasks.createdAt));

    if (limit) {
      // @ts-ignore
      queryBuilder = queryBuilder.limit(parseInt(limit));
    }
    
    return await queryBuilder.all();
  })
  .get('/:id', async ({ params: { id } }) => {
    const task = await db.select().from(asyncTasks).where(eq(asyncTasks.id, id)).get();
    if (!task) {
      throw new Error('Task not found');
    }
    return task;
  })
  // 获取队列状态
  .get('/queue/status', async () => {
    const status = taskQueue.getStatus();
    const queuedTasks = taskQueue.getQueuedTasks();
    
    // 获取数据库中等待和处理的任务
    const pendingTasks = await db.select()
      .from(asyncTasks)
      .where(and(
        eq(asyncTasks.status, 'pending'),
        eq(asyncTasks.type, 'summarize')
      ))
      .all();
    
    const processingTasks = await db.select()
      .from(asyncTasks)
      .where(and(
        eq(asyncTasks.status, 'processing'),
        eq(asyncTasks.type, 'summarize')
      ))
      .all();
    
    return {
      ...status,
      pendingCount: pendingTasks.length,
      processingCount: processingTasks.length,
      queuedTasks: queuedTasks.map(t => ({
        taskId: t.taskId,
        type: t.type,
        priority: t.priority,
        createdAt: t.createdAt
      }))
    };
  })
  // 取消任务
  .delete('/queue/:taskId', async ({ params: { taskId } }) => {
    const result = taskQueue.cancelTask(taskId);
    if (result.cancelled) {
      // 更新数据库状态
      await db.update(asyncTasks)
        .set({ status: 'failed', error: 'Cancelled by user' })
        .where(eq(asyncTasks.id, taskId));
      return { success: true, message: 'Task cancelled', wasProcessing: result.wasProcessing };
    }
    return { success: false, message: 'Task not found in queue' };
  });
