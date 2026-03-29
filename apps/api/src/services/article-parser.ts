import * as cheerio from 'cheerio';

export interface ParsedArticle {
  title: string;
  content: string;
  url: string;
}

/**
 * 从 URL 解析文章标题和内容
 */
export async function parseArticleFromUrl(url: string): Promise<ParsedArticle> {
  // 验证 URL 格式
  try {
    new URL(url);
  } catch {
    throw new Error('Invalid URL format');
  }

  // 使用 Jina Reader API 获取内容（优先）
  try {
    const jinaUrl = `https://r.jina.ai/${url}`;
    const headers: Record<string, string> = {
      'Accept': 'text/plain',
      'X-Return-Format': 'markdown',
      'X-No-Cache': 'true',
    };
    if (process.env.JINA_API_KEY) {
      headers['Authorization'] = `Bearer ${process.env.JINA_API_KEY}`;
    }
    
    const resp = await fetch(jinaUrl, {
      headers,
      signal: AbortSignal.timeout(30000),
    });
    
    if (resp.ok) {
      const text = await resp.text();
      if (text.trim().length > 100) {
        // Jina 返回的是 markdown 格式，第一行通常是标题
        const lines = text.split('\n').filter(line => line.trim());
        let title = '';
        let contentStartIndex = 0;
        
        // 查找第一个标题（通常是 # 开头的行）
        for (let i = 0; i < Math.min(5, lines.length); i++) {
          if (lines[i].startsWith('# ')) {
            title = lines[i].replace(/^#\s+/, '').trim();
            contentStartIndex = i + 1;
            break;
          }
        }
        
        // 如果没找到标题，使用 URL 作为标题
        if (!title) {
          try {
            const urlObj = new URL(url);
            title = urlObj.hostname + urlObj.pathname;
          } catch {
            title = 'Untitled Article';
          }
        }
        
        const content = lines.slice(contentStartIndex).join('\n').trim();
        
        console.log(`[Jina] Parsed article from ${url}: ${text.length} chars`);
        return { title, content, url };
      }
    }
  } catch (e) {
    console.warn('[Jina] Reader failed, falling back to Cheerio:', e);
  }

  // 使用 Cheerio 兜底
  try {
    const resp = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CuramoBot/1.0; +https://github.com/curamo)',
      },
      signal: AbortSignal.timeout(30000),
    });
    
    if (!resp.ok) {
      throw new Error(`Failed to fetch URL: ${resp.status}`);
    }
    
    const html = await resp.text();
    const $ = cheerio.load(html);
    
    // 提取标题
    let title = '';
    // 优先使用 og:title
    title = $('meta[property="og:title"]').attr('content') || '';
    // 其次使用 title 标签
    if (!title) {
      title = $('title').text().trim();
    }
    // 再次使用 h1
    if (!title) {
      title = $('h1').first().text().trim();
    }
    // 最后使用 URL
    if (!title) {
      try {
        const urlObj = new URL(url);
        title = urlObj.hostname;
      } catch {
        title = 'Untitled Article';
      }
    }
    
    // 提取正文内容
    // 移除不需要的元素
    $('script, style, nav, header, footer, aside, noscript').remove();
    
    // 尝试找到主要内容区域
    const contentSelectors = [
      'article',
      '[role="main"]',
      'main',
      '.post-content',
      '.article-content',
      '.entry-content',
      '.content',
      '#content',
      '.post-body',
      '.article-body',
    ];
    
    let content = '';
    for (const selector of contentSelectors) {
      const el = $(selector);
      if (el.length && el.text().trim().length > 200) {
        content = el.text().trim();
        break;
      }
    }
    
    // 如果没找到主要内容区域，使用 body
    if (!content) {
      content = $('body').text().trim();
    }
    
    // 清理内容
    content = content
      .replace(/\s+/g, ' ')
      .replace(/\n\s*\n/g, '\n\n')
      .trim();
    
    console.log(`[Cheerio] Parsed article from ${url}: ${content.length} chars`);
    
    return { title, content, url };
  } catch (e) {
    console.error('[Cheerio] Error parsing article:', e);
    throw new Error('Failed to parse article from URL');
  }
}
