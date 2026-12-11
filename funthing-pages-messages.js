/* FunThing 导航页 · ShareMore 匿名留言 API（Cloudflare Pages Functions）
   路由: GET /api/messages   获取留言（新 → 旧）
         POST /api/messages  提交留言，JSON: { "name": "昵称(可空)", "text": "内容" }
   KV 绑定: MESSAGES（与 admin.js 留言管理共用同一命名空间）

   ⚠️ 修复说明（2026-12-11）：
   旧版每次 GET 用 list(600) + get() 前 100 条 = 消耗 101 次 KV 读取，
   约 1000 次访问就耗尽每日免费额度（10 万次），导致 "KV list() limit exceeded"。
   新版改为单键存储：全部留言存成一个 JSON 数组放在一个 key 里，
   每次读写只需 1 次 KV 操作，读取量降低约 100 倍。

   ⚠️ 兼容注意：后台 admin.js 若按旧 key（msg:<时间戳>:<随机串>）单独读取/删除留言，
   需同步适配（见文件末尾「后台适配说明」）。若后台只用本 API 增删查，则无需改动。 */

const STORE_KEY = 'msg:all';      // 单键：所有留言存这里（JSON 数组，新→旧）
const LEGACY_PREFIX = 'msg:';     // 旧版单条 key 前缀（用于一次性迁移）
const MAX_MESSAGES = 100;         // 最多保留的留言条数

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS_HEADERS, ...extraHeaders },
  });
}

/* ---- 读：单键一次 get；顺带把旧版散装 key 迁移到单键（仅一次） ---- */
async function readAll(env) {
  let list = await env.MESSAGES.get(STORE_KEY, 'json');
  if (Array.isArray(list)) return list;

  // 迁移旧数据：list() 散装 key → 合并进单键。只在首次触发，之后不再走这里。
  try {
    const legacy = await env.MESSAGES.list({ limit: 600 });
    const keys = legacy.keys.map(k => k.name).filter(n => n.startsWith(LEGACY_PREFIX) && n !== STORE_KEY);
    const items = [];
    for (const name of keys) {
      const item = await env.MESSAGES.get(name, 'json');
      if (item && typeof item === 'object' && item.text) items.push(item);
    }
    items.sort((a, b) => String(b.time || '').localeCompare(String(a.time || ''))); // 新→旧
    if (items.length) {
      await env.MESSAGES.put(STORE_KEY, JSON.stringify(items));
      // 删除旧 key（失败不影响迁移结果）
      try { await Promise.all(keys.map(n => env.MESSAGES.delete(n))); } catch (e) {}
    }
    return items;
  } catch (e) {
    return []; // KV 异常时优雅降级，不 500
  }
}

export async function onRequestGet(context) {
  const { env } = context;
  try {
    const messages = await readAll(env);
    // 短时 CDN 缓存，进一步降低 KV 读取（留言非实时强一致，60 秒可接受）
    return json({ ok: true, messages: messages.slice(0, MAX_MESSAGES) }, 200, {
      'Cache-Control': 'public, max-age=60'
    });
  } catch (err) {
    return json({ ok: true, messages: [], degraded: String(err && err.message || err).slice(0, 80) });
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try { body = await request.json(); } catch (e) {
    return json({ ok: false, error: 'bad request' }, 400);
  }
  const name = String(body.name || '').trim().slice(0, 16) || '匿名';
  const text = String(body.text || '').trim().slice(0, 200);
  if (!text) return json({ ok: false, error: 'empty message' }, 400);

  const message = { name, text, time: new Date().toISOString() };

  try {
    const list = await readAll(env);                 // 1 次 get（首次迁移除外）
    const next = [message].concat(list).slice(0, MAX_MESSAGES); // 新→旧，裁剪到上限
    await env.MESSAGES.put(STORE_KEY, JSON.stringify(next));    // 1 次 put
    return json({ ok: true, message });
  } catch (err) {
    return json({ ok: false, error: 'kv-write-failed', message: '留言写入失败，请稍后重试', detail: String(err && err.message || err).slice(0, 80) }, 503);
  }
}

/* ============================================================
   后台适配说明（admin.js）
   ------------------------------------------------------------
   若后台留言管理是按旧 key（msg:<时间戳>:<随机串>）逐条读取/删除的，
   改为单键后需要同步改 admin.js：
   - 列出留言：await env.MESSAGES.get('msg:all', 'json') → 数组
   - 删除留言：读数组 → 过滤掉指定 time/text → put 回去
   - 清空留言：await env.MESSAGES.delete('msg:all')
   若后台只通过 /api/messages 增删查，则本文件可直接替换，无需改 admin.js。
   ============================================================ */
