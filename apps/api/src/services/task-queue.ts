import { db } from '../db';
import { asyncTasks, articles, settings, templates } from '../db/schema';
import { eq, and, inArray } from 'drizzle-orm';
import { agentService } from '../agent/service';

// 任务类型
export type TaskType = 'summarize' | 'translate' | 'generate';

// 队列任务接口
interface QueueTask {
  taskId: string;
  type: TaskType;
  payload: Record<string, any>;
  priority: number; // 数字越小优先级越高
  createdAt: Date;
  abortController: AbortController;
}

// 任务队列类 - 单例模式
class TaskQueue {
  private static instance: TaskQueue;
  private queue: QueueTask[] = [];
  private processing: boolean = false;
  private currentTask: QueueTask | null = null;
  private maxConcurrent: number = 1; // 同时只处理一个任务
  private taskHandlers: Map<TaskType, (task: QueueTask, signal: AbortSignal) => Promise<void>> = new Map();
  private cancelledTasks: Set<string> = new Set();

  private constructor() {
    // 注册任务处理器
    this.taskHandlers.set('summarize', this.handleSummarizeTask.bind(this));
    this.taskHandlers.set('translate', this.handleTranslateTask.bind(this));
    this.taskHandlers.set('generate', this.handleGenerateTask.bind(this));
  }

  static getInstance(): TaskQueue {
    if (!TaskQueue.instance) {
      TaskQueue.instance = new TaskQueue();
    }
    return TaskQueue.instance;
  }

  // 检查文章是否已有进行中或等待中的任务
  async hasPendingTaskForArticle(articleId: string, taskType: TaskType): Promise<boolean> {
    const existingTasks = await db.select()
      .from(asyncTasks)
      .where(and(
        eq(asyncTasks.type, taskType),
        inArray(asyncTasks.status, ['pending', 'processing'])
      ))
      .all();
    
    return existingTasks.some(task => {
      const payload = task.payload as any;
      return payload?.articleId === articleId;
    });
  }

  // 添加任务到队列（带去重检查）
  async addTask(taskId: string, type: TaskType, payload: Record<string, any>, priority: number = 5): Promise<{ added: boolean; reason?: string }> {
    // 检查是否已有相同文章的任务
    if (payload.articleId) {
      const hasExisting = await this.hasPendingTaskForArticle(payload.articleId, type);
      if (hasExisting) {
        console.log(`[Queue] Task for article ${payload.articleId} already exists`);
        return { added: false, reason: 'Task already exists for this article' };
      }
    }

    const abortController = new AbortController();
    const task: QueueTask = {
      taskId,
      type,
      payload,
      priority,
      createdAt: new Date(),
      abortController
    };
    
    // 按优先级插入（数字小的排前面）
    const insertIndex = this.queue.findIndex(t => t.priority > priority);
    if (insertIndex === -1) {
      this.queue.push(task);
    } else {
      this.queue.splice(insertIndex, 0, task);
    }
    
    console.log(`[Queue] Task ${taskId} added to queue. Queue length: ${this.queue.length}`);
    
    // 如果没有在处理任务，启动处理
    if (!this.processing) {
      this.processNext();
    }
    
    return { added: true };
  }

  // 处理下一个任务
  private async processNext(): Promise<void> {
    if (this.queue.length === 0) {
      this.processing = false;
      this.currentTask = null;
      console.log('[Queue] No more tasks, queue is empty');
      return;
    }

    this.processing = true;
    this.currentTask = this.queue.shift()!;
    const task = this.currentTask;
    
    // 检查是否已被取消
    if (this.cancelledTasks.has(task.taskId)) {
      this.cancelledTasks.delete(task.taskId);
      await this.markTaskCancelled(task.taskId);
      this.processNext();
      return;
    }
    
    console.log(`[Queue] Processing task ${task.taskId} (${task.type})`);
    
    // 更新任务状态为处理中
    await db.update(asyncTasks)
      .set({ status: 'processing' })
      .where(eq(asyncTasks.id, task.taskId));

    const handler = this.taskHandlers.get(task.type);
    if (!handler) {
      console.error(`[Queue] No handler for task type: ${task.type}`);
      await this.markTaskFailed(task.taskId, `Unknown task type: ${task.type}`);
      this.processNext();
      return;
    }

    try {
      await handler(task, task.abortController.signal);
      console.log(`[Queue] Task ${task.taskId} completed`);
    } catch (error: any) {
      // 如果是取消导致的错误，标记为取消
      if (error.name === 'AbortError' || this.cancelledTasks.has(task.taskId)) {
        console.log(`[Queue] Task ${task.taskId} was cancelled`);
        await this.markTaskCancelled(task.taskId);
        this.cancelledTasks.delete(task.taskId);
      } else {
        console.error(`[Queue] Task ${task.taskId} failed:`, error);
        await this.markTaskFailed(task.taskId, error.message);
      }
    }

    // 处理下一个
    this.processNext();
  }

  // 标记任务取消
  private async markTaskCancelled(taskId: string): Promise<void> {
    await db.update(asyncTasks)
      .set({ status: 'failed', error: 'Cancelled by user' })
      .where(eq(asyncTasks.id, taskId));
  }

  // 标记任务失败
  private async markTaskFailed(taskId: string, error: string): Promise<void> {
    await db.update(asyncTasks)
      .set({ status: 'failed', error })
      .where(eq(asyncTasks.id, taskId));
  }

  // 处理总结任务
  private async handleSummarizeTask(task: QueueTask, signal: AbortSignal): Promise<void> {
    const { articleId, options } = task.payload;
    
    const article = await db.select().from(articles).where(eq(articles.id, articleId)).get();
    if (!article) throw new Error('Article not found');

    // 检查是否被取消
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    let targetLang = options?.targetLang;
    if (!targetLang) {
      const setting = await db.select().from(settings).where(eq(settings.key, 'target_language')).get();
      targetLang = setting?.value || 'Chinese';
    }

    let templateContent = undefined;
    let extraPrompt = options?.extraPrompt;
    
    if (options?.templateId && typeof options.templateId === 'string') {
      const template = await db.select().from(templates).where(eq(templates.id, options.templateId)).get();
      if (template) {
        templateContent = template.contentPattern;
        if (template.prompt) {
          extraPrompt = extraPrompt ? `${template.prompt}\n\n${extraPrompt}` : template.prompt;
        }
      }
    }

    let contentToUse = article.content || undefined;
    if (options?.refetchContent) {
      console.log(`[Summarize] Refetching content for article ${articleId}`);
      const freshContent = await agentService.fetchArticleContent(article.url);
      if (freshContent) {
        contentToUse = freshContent;
        await db.update(articles)
          .set({ content: freshContent })
          .where(eq(articles.id, articleId));
      }
    }

    // 检查是否被取消
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const summary = await agentService.summarizeContent(
      article.url, 
      contentToUse, 
      targetLang,
      templateContent,
      extraPrompt
    );
    
    // 最终检查是否被取消
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    
    await db.update(articles)
      .set({ aiSummary: summary })
      .where(eq(articles.id, articleId));

    await db.update(asyncTasks)
      .set({ status: 'completed', result: { summary } })
      .where(eq(asyncTasks.id, task.taskId));
  }

  // 处理翻译任务
  private async handleTranslateTask(task: QueueTask, signal: AbortSignal): Promise<void> {
    const { articleId, targetLang } = task.payload;
    
    const article = await db.select().from(articles).where(eq(articles.id, articleId)).get();
    if (!article) throw new Error('Article not found');

    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    let lang = targetLang;
    if (!lang) {
      const setting = await db.select().from(settings).where(eq(settings.key, 'target_language')).get();
      lang = setting?.value || 'Chinese';
    }

    const translatedTitle = await agentService.translateTitle(article.title, lang);
    const translatedTitleStr = typeof translatedTitle === 'string' ? translatedTitle : JSON.stringify(translatedTitle);
    
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    
    await db.update(articles)
      .set({ translatedTitle: translatedTitleStr })
      .where(eq(articles.id, articleId));

    await db.update(asyncTasks)
      .set({ status: 'completed', result: { translatedTitle } })
      .where(eq(asyncTasks.id, task.taskId));
  }

  // 处理生成任务
  private async handleGenerateTask(task: QueueTask, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    
    await db.update(asyncTasks)
      .set({ status: 'completed', result: { generated: true } })
      .where(eq(asyncTasks.id, task.taskId));
  }

  // 获取队列状态
  getStatus(): {
    queueLength: number;
    processing: boolean;
    currentTask: { taskId: string; type: TaskType } | null;
  } {
    return {
      queueLength: this.queue.length,
      processing: this.processing,
      currentTask: this.currentTask ? {
        taskId: this.currentTask.taskId,
        type: this.currentTask.type
      } : null
    };
  }

  // 获取队列中的任务列表
  getQueuedTasks(): QueueTask[] {
    return [...this.queue];
  }

  // 取消任务（包括正在处理的）
  cancelTask(taskId: string): { cancelled: boolean; wasProcessing: boolean } {
    // 检查是否在队列中
    const index = this.queue.findIndex(t => t.taskId === taskId);
    if (index !== -1) {
      const task = this.queue[index];
      task.abortController.abort();
      this.queue.splice(index, 1);
      console.log(`[Queue] Task ${taskId} cancelled from queue`);
      return { cancelled: true, wasProcessing: false };
    }
    
    // 检查是否正在处理
    if (this.currentTask && this.currentTask.taskId === taskId) {
      this.currentTask.abortController.abort();
      this.cancelledTasks.add(taskId);
      console.log(`[Queue] Task ${taskId} cancelled while processing`);
      return { cancelled: true, wasProcessing: true };
    }
    
    return { cancelled: false, wasProcessing: false };
  }

  // 清空队列
  clearQueue(): void {
    this.queue.forEach(t => t.abortController.abort());
    this.queue = [];
    console.log('[Queue] Queue cleared');
  }

  // 恢复未完成的任务（服务启动时调用）
  async recoverPendingTasks(): Promise<void> {
    console.log('[Queue] Recovering pending tasks...');
    
    // 查找所有未完成的任务
    const pendingTasks = await db.select()
      .from(asyncTasks)
      .where(inArray(asyncTasks.status, ['pending', 'processing']))
      .all();
    
    if (pendingTasks.length === 0) {
      console.log('[Queue] No pending tasks to recover');
      return;
    }
    
    console.log(`[Queue] Found ${pendingTasks.length} pending tasks`);
    
    // 将所有任务状态重置为 pending，然后重新加入队列
    for (const task of pendingTasks) {
      // 重置状态为 pending
      await db.update(asyncTasks)
        .set({ status: 'pending' })
        .where(eq(asyncTasks.id, task.id));
      
      // 添加到队列
      const payload = task.payload as Record<string, any>;
      await this.addTask(task.id, task.type as TaskType, payload, 5);
    }
    
    console.log(`[Queue] Recovered ${pendingTasks.length} tasks`);
  }
}

// 导出单例
export const taskQueue = TaskQueue.getInstance();
