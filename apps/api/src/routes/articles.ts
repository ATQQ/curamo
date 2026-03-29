import { Elysia, t } from 'elysia';
import { db } from '../db';
import { articles, settings, templates, asyncTasks, sources } from '../db/schema';
import { eq, desc, like, and, gte, lte, sql } from 'drizzle-orm';
import { agentService } from '../agent/service';
import { parseArticleFromUrl } from '../services/article-parser';

async function runSummarizeTask(taskId: string, articleId: string, options: any) {
  try {
    await db.update(asyncTasks).set({ status: 'processing' }).where(eq(asyncTasks.id, taskId));

    const article = await db.select().from(articles).where(eq(articles.id, articleId)).get();
    if (!article) throw new Error('Article not found');

    let targetLang = options.targetLang;
    if (!targetLang) {
      const setting = await db.select().from(settings).where(eq(settings.key, 'target_language')).get();
      targetLang = setting?.value || 'Chinese';
    }

    let templateContent = undefined;
    let extraPrompt = options.extraPrompt;
    
    if (options.templateId) {
      const template = await db.select().from(templates).where(eq(templates.id, options.templateId)).get();
      if (template) {
        templateContent = template.contentPattern;
        if (template.prompt) {
          extraPrompt = extraPrompt ? `${template.prompt}\n\n${extraPrompt}` : template.prompt;
        }
      }
    }

    let contentToUse = article.content || undefined;
    if (options.refetchContent) {
      console.log(`[Summarize] Refetching content for article ${articleId}`);
      const freshContent = await agentService.fetchArticleContent(article.url);
      if (freshContent) {
        contentToUse = freshContent;
        await db.update(articles)
          .set({ content: freshContent })
          .where(eq(articles.id, articleId));
      }
    }

    const summary = await agentService.summarizeContent(
      article.url, 
      contentToUse, 
      targetLang,
      templateContent,
      extraPrompt
    );
    
    await db.update(articles)
      .set({ aiSummary: summary })
      .where(eq(articles.id, articleId));

    await db.update(asyncTasks)
      .set({ status: 'completed', result: { summary } })
      .where(eq(asyncTasks.id, taskId));
      
  } catch (error: any) {
    console.error(`Task ${taskId} failed:`, error);
    await db.update(asyncTasks)
      .set({ status: 'failed', error: error.message })
      .where(eq(asyncTasks.id, taskId));
  }
}

export const articlesRoutes = new Elysia({ prefix: '/articles' })
  .post('/:id/translate', async ({ params: { id }, body }) => {
    const article = await db.select().from(articles).where(eq(articles.id, id)).get();
    if (!article) throw new Error('Article not found');

    let targetLang = body.targetLang;
    if (!targetLang) {
      const setting = await db.select().from(settings).where(eq(settings.key, 'target_language')).get();
      targetLang = setting?.value || 'Chinese';
    }
    
    const translatedTitle = await agentService.translateTitle(article.title, targetLang);
    
    // If result is just the translated text, use it.
    const result = typeof translatedTitle === 'string' ? translatedTitle : JSON.stringify(translatedTitle);

    await db.update(articles)
      .set({ translatedTitle: result })
      .where(eq(articles.id, id));
      
    return { translatedTitle: result };
  }, {
    body: t.Object({
      targetLang: t.Optional(t.String())
    })
  })
  .post('/:id/summarize', async ({ params: { id }, body }) => {
    const article = await db.select().from(articles).where(eq(articles.id, id)).get();
    if (!article) throw new Error('Article not found');

    const [task] = await db.insert(asyncTasks).values({
      type: 'summarize',
      status: 'pending',
      payload: { articleId: id, ...body }
    }).returning();

    // Trigger async processing (fire and forget)
    runSummarizeTask(task.id, id, body);
    
    return { taskId: task.id, status: 'pending' };
  }, {
    body: t.Object({
      targetLang: t.Optional(t.String()),
      templateId: t.Optional(t.String()),
      extraPrompt: t.Optional(t.String()),
      refetchContent: t.Optional(t.Boolean()),
    })
  })
  .get('/', async ({ query }) => {
    const { sourceId, limit, title, year, yearMonth, date } = query as {
      sourceId?: string;
      limit?: string;
      title?: string;
      year?: string;
      yearMonth?: string;
      date?: string;
    };
    
    // 构建查询条件
    const conditions: any[] = [];
    
    // 按订阅源筛选
    if (sourceId && sourceId !== 'all') {
      if (sourceId === 'manual') {
        // 筛选手动添加的文章（sourceId 为 null）
        conditions.push(sql`${articles.sourceId} IS NULL`);
      } else {
        conditions.push(eq(articles.sourceId, sourceId));
      }
    }
    
    // 按标题模糊搜索
    if (title) {
      conditions.push(like(articles.title, `%${title}%`));
    }
    
    // 按年份筛选
    if (year) {
      const startOfYear = new Date(`${year}-01-01T00:00:00.000Z`);
      const endOfYear = new Date(`${year}-12-31T23:59:59.999Z`);
      conditions.push(and(
        gte(articles.publishedAt, startOfYear),
        lte(articles.publishedAt, endOfYear)
      ));
    }
    
    // 按年月筛选 (格式：YYYY-MM)
    if (yearMonth) {
      const [y, m] = yearMonth.split('-').map(Number);
      const startOfMonth = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0, 0));
      const endOfMonth = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
      conditions.push(and(
        gte(articles.publishedAt, startOfMonth),
        lte(articles.publishedAt, endOfMonth)
      ));
    }
    
    // 按具体日期筛选 (格式：YYYY-MM-DD)
    if (date) {
      const [y, m, d] = date.split('-').map(Number);
      const startOfDay = new Date(Date.UTC(y, m - 1, d, 0, 0, 0, 0));
      const endOfDay = new Date(Date.UTC(y, m - 1, d, 23, 59, 59, 999));
      conditions.push(and(
        gte(articles.publishedAt, startOfDay),
        lte(articles.publishedAt, endOfDay)
      ));
    }
    
    // 获取文章列表并关联订阅源名称
    let queryBuilder = db
      .select({
        id: articles.id,
        title: articles.title,
        url: articles.url,
        content: articles.content,
        rawContent: articles.rawContent,
        publishedAt: articles.publishedAt,
        aiSummary: articles.aiSummary,
        translatedTitle: articles.translatedTitle,
        tags: articles.tags,
        category: articles.category,
        status: articles.status,
        sourceId: articles.sourceId,
        sourceName: sources.name,
      })
      .from(articles)
      .leftJoin(sources, eq(articles.sourceId, sources.id));
    
    // 应用筛选条件
    if (conditions.length > 0) {
      queryBuilder = queryBuilder.where(and(...conditions)) as any;
    }
    
    let articlesList = await queryBuilder.orderBy(desc(articles.publishedAt));

    // Apply limit if provided
    if (limit) {
      articlesList = articlesList.slice(0, parseInt(limit));
    }
    
    // 为没有订阅源的文章设置默认名称
    return articlesList.map(a => ({
      ...a,
      sourceName: a.sourceName || '手动添加',
    }));
  })
  .get('/:id', async ({ params: { id } }) => {
    const article = await db.select().from(articles).where(eq(articles.id, id)).get();
    if (!article) {
      throw new Error('Article not found');
    }
    return article;
  })
  .post('/', async ({ body }) => {
    // Manual article addition
    const [article] = await db.insert(articles).values({
        title: body.title,
        url: body.url || '', // URL might be empty for pasted content? But schema says notNull.
                             // Schema: url: text('url').notNull().unique()
                             // So URL is required.
                             // If user pastes content, we might generate a fake URL or hash.
        content: body.content,
        sourceId: body.sourceId,
        status: 'unread',
        publishedAt: new Date(),
    }).returning();
    return article;
  }, {
      body: t.Object({
          title: t.String(),
          url: t.String(), // Required by schema
          content: t.Optional(t.String()),
          sourceId: t.Optional(t.String()),
      })
  })
  // 解析 URL 获取文章元数据
  .post('/fetch', async ({ body }) => {
    const { url } = body;
    
    try {
      const parsed = await parseArticleFromUrl(url);
      return {
        success: true,
        title: parsed.title,
        content: parsed.content,
        url: parsed.url,
      };
    } catch (error: any) {
      return {
        success: false,
        error: error.message || 'Failed to parse article',
      };
    }
  }, {
    body: t.Object({
      url: t.String(),
    })
  })
  // 手动添加文章（带解析）
  // 手动添加的文章 sourceId 为 null，独立存在不关联订阅源
  .post('/manual', async ({ body }) => {
    const { url, title, content } = body;
    
    // 检查 URL 是否已存在
    const existing = await db.select().from(articles).where(eq(articles.url, url)).get();
    if (existing) {
      return { success: false, error: 'Article with this URL already exists', article: existing };
    }
    
    // 如果没有提供 title，尝试从 URL 解析
    let articleTitle = title;
    let articleContent = content;
    
    if (!articleTitle || !articleContent) {
      try {
        const parsed = await parseArticleFromUrl(url);
        if (!articleTitle) articleTitle = parsed.title;
        if (!articleContent) articleContent = parsed.content;
      } catch (e) {
        console.error('Failed to parse article:', e);
        if (!articleTitle) articleTitle = url;
      }
    }
    
    // 手动添加的文章不关联订阅源，sourceId 为 null
    const [article] = await db.insert(articles).values({
      title: articleTitle || url,
      url,
      content: articleContent,
      sourceId: null, // 手动添加的文章不关联订阅源
      status: 'unread',
      publishedAt: new Date(),
    }).returning();
    
    return { success: true, article };
  }, {
    body: t.Object({
      url: t.String(),
      title: t.Optional(t.String()),
      content: t.Optional(t.String()),
    })
  })
  // 删除文章
  .delete('/:id', async ({ params: { id } }) => {
    const result = await db.delete(articles).where(eq(articles.id, id)).returning();
    
    if (!result.length) {
      throw new Error('Article not found');
    }
    
    return { success: true, message: 'Article deleted' };
  });
