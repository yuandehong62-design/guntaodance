/* 棍涛舞团 · 留言 API（Cloudflare Pages Functions）
   路由: /api/messages
   KV 绑定: MESSAGES（项目设置 → Functions → KV 命名空间绑定）
   每条留言记录：昵称/内容/时间/设备类型/大致IP（末位脱敏） */

const MAX_MESSAGES = 100; // 服务器最多保留的留言条数

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });
}

/* 设备类型识别（存代码，前端按语言显示名称） */
function deviceFromUA(ua) {
  ua = String(ua || '');
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  if (/Linux/i.test(ua)) return 'linux';
  return 'unknown';
}

/* 大致IP：IPv4 隐藏最后一段，IPv6 只保留前两组 */
function maskIp(ip) {
  ip = String(ip || '').trim();
  if (!ip) return '';
  if (ip.includes(':')) {
    const parts = ip.split(':').filter(Boolean);
    return parts.slice(0, 2).join(':') + '::…';
  }
  const parts = ip.split('.');
  if (parts.length === 4) return parts.slice(0, 3).join('.') + '.x';
  return ip;
}

export async function onRequest(context) {
  const request = context.request;
  const MESSAGES = context.env.MESSAGES;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // KV 未绑定或配额耗尽时优雅降级：读返回空列表，写返回明确错误，避免 500 崩溃
  if (!MESSAGES || typeof MESSAGES.list !== 'function') {
    if (request.method === 'GET') return json({ ok: true, messages: [], degraded: 'kv-not-bound' });
    if (request.method === 'POST') return json({ ok: false, error: 'kv-not-bound', message: '留言服务暂未绑定存储，请联系站点管理员' }, 503);
  }

  if (request.method === 'GET') {
    try {
      const list = await MESSAGES.list({ limit: MAX_MESSAGES + 100 });
      const keys = list.keys.map(k => k.name).filter(n => n.startsWith('msg:')).sort().reverse(); // 新 → 旧
      const messages = [];
      for (const name of keys.slice(0, MAX_MESSAGES)) {
        const item = await MESSAGES.get(name, 'json');
        if (item && typeof item === 'object' && item.text) messages.push(item);
      }
      return json({ ok: true, messages });
    } catch (e) {
      // KV 每日 list() 配额耗尽等情况：返回空列表 + 降级标记，前端回退本地快照
      return json({ ok: true, messages: [], degraded: String(e && e.message || e).slice(0, 80) });
    }
  }

  if (request.method === 'POST') {
    let body;
    try { body = await request.json(); } catch (e) {
      return json({ ok: false, error: 'bad request' }, 400);
    }
    const name = String(body.name || '').trim().slice(0, 16) || '匿名';
    const text = String(body.text || '').trim().slice(0, 200);
    if (!text) return json({ ok: false, error: 'empty message' }, 400);
    const clientId = String(body.clientId || '').trim().slice(0, 80);

    const message = {
      name,
      text,
      time: new Date().toISOString(),
      device: deviceFromUA(request.headers.get('User-Agent')),
      ip: maskIp(request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For')),
    };

    try {
      // 幂等：离线补交同一条留言时只保存一次
      if (clientId) {
        const cached = await MESSAGES.get('dedupe:' + clientId, 'json');
        if (cached) return json({ ok: true, message: cached, deduplicated: true });
      }

      const key = 'msg:' + Date.now() + ':' + Math.random().toString(36).slice(2, 8);
      await MESSAGES.put(key, JSON.stringify(message));
      if (clientId) {
        await MESSAGES.put('dedupe:' + clientId, JSON.stringify(message), { expirationTtl: 60 * 60 * 24 * 30 });
      }
    } catch (e) {
      return json({ ok: false, error: 'kv-write-failed', message: '留言写入失败，请稍后重试', detail: String(e && e.message || e).slice(0, 80) }, 503);
    }

    // 裁剪最旧留言：非核心操作，失败不影响已成功写入的留言（KV list 配额可能耗尽）
    try {
      const all = await MESSAGES.list({ limit: 600 });
      const msgKeys = all.keys.map(k => k.name).filter(n => n.startsWith('msg:'));
      if (msgKeys.length > MAX_MESSAGES) {
        const sorted = msgKeys.sort(); // 旧 → 新
        const toDelete = sorted.slice(0, msgKeys.length - MAX_MESSAGES);
        await Promise.all(toDelete.map(n => MESSAGES.delete(n)));
      }
    } catch (e) { /* 裁剪失败忽略，留言已保存 */ }

    return json({ ok: true, message });
  }

  return json({ ok: false, error: 'method not allowed' }, 405);
}
