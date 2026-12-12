/**
 * dingyao Worker — static assets + server-side Chatwoot proxy.
 *
 * 為什麼存在：2026-10-19 前 dist/js/lm-form.js 與 8 個頁面的行內 script
 * 直接以 `api_access_token: '...'` 呼叫 Chatwoot，等於把 administrator
 * 的 API token 公開在 HTML 原始碼（任何人可讀 15 筆聯絡人）。本 Worker
 * 讓瀏覽器只打自家同源端點 /api/lead，token 只存在於 Worker secret
 * （env.CHATWOOT_API_TOKEN），永不進前端、永不進 repo。
 */

const CHATWOOT_BASE = 'https://chat.dingyaoadvisory.tw/api/v1/accounts/2';
const CHATWOOT_CONTACTS = CHATWOOT_BASE + '/contacts';
const CHATWOOT_CONVERSATIONS = CHATWOOT_BASE + '/conversations';
const INBOX_ID = 2;
const MAX_BODY_BYTES = 8192;

// ⚠️ 2026-10-24 泰坦人實測：站上 9 處 `gtag('event','generate_lead')` 全部是空包彈。
//    GTM 容器 GTM-PVWHRBWG 只有 __googtag（G-4H4T55YXB0）+ clarity + ahrefs + chatwoot，
//    **沒有任何自訂事件 trigger、也沒有 GA4 事件標籤（__gaawe）**；而 GTM 載入的 gtag.js
//    綁在它自己的 queue，頁面呼叫 gtag() 只會 push 進 window.dataLayer，沒有人消費。
//    實測：頁面執行 gtag('event','qa_probe') 後 30 秒內 **零** collect 請求（見 2026-10-24 報告）。
//    ⇒ 名單成功，GA4 卻永遠不會有 generate_lead。
//    解法：由 Worker 在「Chatwoot 真的建檔成功」之後直接送 Measurement Protocol，
//    只依成功訊號觸發，不受前端／GTM／同意模式影響。
//
// 🔁 2026-12-12 複查（Ads 轉換「表單送出（lead_submit）」卡在「正在等待轉換」）：
//    GTM v15（live，實抓 gtm.js 內 version:"15"）確實已有 tag 23「GA4 - L3 lead_submit」
//    （gaawe，eventName=lead_submit，firing=CE lead_submit + CE generate_lead）與 tag 27
//    Ads 全站代碼 AW-18429039488；GA4 keyEvent lead_submit 也已存在。設定沒缺。
//    真正的缺口有兩個：
//      (a) 同意模式預設 analytics_storage=denied → 沒點 cookie 同意的訪客，前端 GA4 命中
//          完全不會產生（實測未同意時 0 個 /collect 請求），前端那條等於不存在；
//      (b) v14/v15 是 12-11 才發布，之後沒有任何一筆表單送出（12-11 只有 7 個 page_view）。
//    因此改由這條 MP 同一批多送 lead_submit（Ads 直接吃得到，不依賴前端與同意橫幅）。
const GA4_MEASUREMENT_ID = 'G-4H4T55YXB0';

// 只允許官網實際會送出的來源值，其他一律降級為 website，
// 避免 proxy 被當成任意寫入 Chatwoot 的跳板。
const ALLOWED_SOURCES = new Set([
  'home_page',
  'contact_page',
  'contact_page_en',
  'consultation_page',
  'lead_magnet',
  'tour_page',
  'website',
  // 2026-10-31 泰坦人：策略驗證需要「可信分母」，QA 送單必須可辨識、可排除。
  // 原本 qa_test 不在白名單 → 被 normalizeSource 正規化成 'website'，
  // 導致測試單混進真實來源、分母被污染且事後無法區分。
  'qa_test'
]);

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8' };

/**
 * /go/<key> 短網址表（2026-10-22 老闆需求）
 *
 * 為什麼需要：LINE 官方帳號回覆有 500 字上限，一條 PDF 網址加 UTM 就吃掉
 * 161 字（例：assets.dingyaoadvisory.tw/whitepapers/dingyao-bank-vs-taiwan-
 * whitepaper-2026-zh.pdf?utm_source=line&utm_medium=oa&utm_campaign=whitebook
 * &utm_content=bank）。改成 dingyaoadvisory.tw/go/wb-bank 只要 36 字。
 *
 * 規則：
 *  - key 小寫比對（大小寫不敏感），結尾斜線由上方 path 正規化處理
 *  - UTM 固定 utm_source=line&utm_medium=oa，另帶 utm_campaign / utm_content
 *  - 未知 key → 302 回首頁（不 404，避免 LINE 內建瀏覽器停住）
 *  - Cache-Control: no-store，之後改表不需清 Cloudflare 快取
 */
const HOME_URL = 'https://dingyaoadvisory.tw/';
const ASSET_BASE = 'https://assets.dingyaoadvisory.tw/whitepapers/';
const UTM_FIXED = 'utm_source=line&utm_medium=oa';

// key: [目標 URL, utm_campaign, utm_content]
const GO_LINKS = new Map([
  ['wb-bank', [ASSET_BASE + 'dingyao-bank-vs-taiwan-whitepaper-2026-zh.pdf', 'whitebook', 'bank']],
  ['wb-prop', [ASSET_BASE + 'dingyao-property-whitepaper-2026-zh.pdf', 'whitebook', 'prop']],
  ['wb-edu',  [ASSET_BASE + 'dingyao-education-whitepaper-2026-zh.pdf', 'whitebook', 'edu']],
  ['wb-rent', [ASSET_BASE + 'dingyao-rental-management-whitepaper-2026-zh.pdf', 'whitebook', 'rent']],
  ['bank',    ['https://dingyaoadvisory.tw/south-africa-bank-account', 'menu', 'bank']],
  ['prop',    ['https://dingyaoadvisory.tw/south-africa-property', 'menu', 'prop']],
  ['edu',     ['https://dingyaoadvisory.tw/education', 'menu', 'edu']],
  ['book',    ['https://cal.com/dingyao/30min', 'booking', 'human']],
  ['consult', ['https://dingyaoadvisory.tw/consultation', 'menu', 'consult']],
  ['line',    ['https://dingyaoadvisory.tw/', 'menu', 'home']]
]);

/** 302 + no-store。用 Response.redirect 當基底，再補上 no-store（其 headers 不可直接改）。 */
function redirect(target) {
  const base = Response.redirect(target, 302);
  return new Response(base.body, {
    status: 302,
    headers: {
      'Location': target,
      'Cache-Control': 'no-store'
    }
  });
}

function handleShortLink(key) {
  // 允許 /l/bank.html 這種實體檔寫法（dist/l/*.html 是雙保險用）
  const cleaned = String(key || '').toLowerCase().replace(/\.html$/, '');
  const entry = GO_LINKS.get(cleaned);
  if (!entry) return redirect(HOME_URL);
  const target = entry[0]
    + (entry[0].includes('?') ? '&' : '?')
    + UTM_FIXED + '&utm_campaign=' + entry[1] + '&utm_content=' + entry[2];
  return redirect(target);
}


function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function str(value, max = 500) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, max);
}

function normalizeSource(source) {
  const s = str(source, 40).toLowerCase();
  if (!s) return 'website';
  if (ALLOWED_SOURCES.has(s)) return s;
  // Lead magnet 有多個檔案（lm_allocation_guide / lm_passport_checklist ...）
  if (/^lm_[a-z0-9_]{1,37}$/.test(s)) return s;
  return 'website';
}

/**
 * 在 Chatwoot 找既有聯絡人。
 *
 * 為什麼需要：Chatwoot 對 phone_number 有唯一性限制，重複 create 會回
 * 422 "Phone number has already been taken"。原版直接把 422 傳回前端，
 * 造成「同一支電話第二次諮詢必定失敗」——回訪客戶全掉單，而且
 * GA4 的 generate_lead 只在成功時觸發，所以從數據完全看不出來。
 *
 * 先用 email 搜（Chatwoot 的 search 是跨欄位模糊比對），
 * 沒中就再用電話搜；兩者都比對到完全相同才視為同一人。
 */
async function findContact(env, email, phone) {
  const headers = { 'api_access_token': env.CHATWOOT_API_TOKEN };
  const queries = [];
  if (email) queries.push(email);
  if (phone) queries.push(phone.replace(/^\+/, ''));

  for (const q of queries) {
    let res;
    try {
      res = await fetch(
        CHATWOOT_CONTACTS + '/search?q=' + encodeURIComponent(q),
        { headers }
      );
    } catch (err) {
      continue;  // 搜尋失敗不阻斷流程，往下走 create
    }
    if (!res.ok) continue;

    let data = {};
    try {
      data = await res.json();
    } catch (err) {
      continue;
    }

    const list = Array.isArray(data && data.payload) ? data.payload : [];
    for (const c of list) {
      const cEmail = str(c.email, 254).toLowerCase();
      const cPhone = str(c.phone_number, 40).replace(/^\+/, '');
      if ((email && cEmail && cEmail === email.toLowerCase()) ||
          (phone && cPhone && cPhone === phone.replace(/^\+/, ''))) {
        return c;
      }
    }
  }
  return null;
}

/**
 * 建一筆新 conversation。
 *
 * 原本只 create contact，Chatwoot 不會自動開對話，等於名單進來卻沒有
 * 任何一筆待處理的諮詢；upsert 之後每次送出都留一筆 conversation，
 * 業務端才看得到「這個人今天又問了一次」。
 */
async function createConversation(env, contactId, message) {
  const content = str(message, 1000) || '（官網表單送出，未填訊息）';
  let res;
  try {
    res = await fetch(CHATWOOT_CONVERSATIONS, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'api_access_token': env.CHATWOOT_API_TOKEN
      },
      body: JSON.stringify({
        source_id: 'lead-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
        inbox_id: INBOX_ID,
        contact_id: contactId,
        status: 'open',
        message: { content }
      })
    });
  } catch (err) {
    return { ok: false, reason: 'unreachable' };
  }
  if (!res.ok) {
    // 把上游 body 帶回來，不然只知道 500 不知道為什麼（inbox 類型不對、
    // source_id 重複、contact 不存在…都可能是 500）。
    let detail = '';
    try {
      detail = str(await res.text(), 300);
    } catch (err) {
      detail = '';
    }
    return { ok: false, reason: 'status_' + res.status, detail };
  }
  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }
  return { ok: true, id: (data && data.id) || null };
}


/**
 * 伺服器端送 GA4 generate_lead（Measurement Protocol）。
 *
 * 觸發條件：Chatwoot 建檔／更新真的成功（呼叫端只在 ok 之後呼叫）。
 * client_id 取自瀏覽器 _ga cookie（同源 fetch 會帶）：`_ga=GA1.1.<cid>.<ts>` → `<cid>.<ts>`。
 * **沒有 _ga 就代表 analytics 同意未給，直接不送**（尊重同意，絕不繞過 cookie 橫幅）。
 *
 * 失敗一律吞掉：追蹤壞掉不可以影響收單。
 */
async function sendGa4Lead(env, request, source) {
  try {
    const secret = env.GA4_MP_API_SECRET;
    if (!secret) return;
    // 2026-10-31：QA 測試單不進 GA4 —— 否則「可信分母」會被自己的測試污染。
    if (source === 'qa_test') return;
    const cookie = request.headers.get('cookie') || '';
    const m = cookie.match(/_ga=GA\d\.\d\.(\d+\.\d+)/);
    if (!m) return;
    const category = /^lm_/.test(source) || source === 'lead_magnet' ? 'lead_magnet' : 'contact';
    // 2026-12-12：同一筆可信收單送兩個事件，一次 POST。
    //   generate_lead → 保留 90 天歷史序列（GA4 非 key event，純觀察用）。
    //   lead_submit   → Ads 轉換動作「表單送出（lead_submit）」直接吃這個（GA4 key event 16525498202）。
    // 為什麼兩顆都送：GA4 端 generate_lead 只有 1 筆（10/24 這條 MP），
    // 前端 gtag('event','generate_lead') 那條 90 天 0 筆；Ads 等的是 lead_submit，
    // 所以轉換資料只能靠這條伺服器端訊號，不能等前端修好。
    const common = {
      event_category: category,
      event_label: source,
      source,
      lead_type: category,
      lead_origin: 'worker_mp',
      funnel_layer: 'L3',
      engagement_time_msec: '1'
    };
    const payload = {
      client_id: m[1],
      events: [
        { name: 'generate_lead', params: common },
        { name: 'lead_submit', params: common }
      ]
    };
    await fetch(
      'https://www.google-analytics.com/mp/collect?measurement_id=' + GA4_MEASUREMENT_ID
        + '&api_secret=' + encodeURIComponent(secret),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    );
  } catch (err) {
    // 追蹤失敗不影響收單
  }
}


async function handleLead(request, env, ctx) {
  if (!env.CHATWOOT_API_TOKEN) {
    return json({ ok: false, error: 'Server misconfigured: missing CHATWOOT_API_TOKEN' }, 500);
  }

  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY_BYTES) {
    return json({ ok: false, error: 'Payload too large' }, 413);
  }

  let body;
  try {
    body = await request.json();
  } catch (err) {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  if (!body || typeof body !== 'object') {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const email = str(body.email, 254);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return json({ ok: false, error: 'Valid email required' }, 400);
  }

  const incoming = (body.custom_attributes && typeof body.custom_attributes === 'object')
    ? body.custom_attributes
    : {};

  const custom_attributes = { source: normalizeSource(incoming.source) };
  for (const key of ['budget', 'interest', 'message', 'plan', 'note', 'lm_consent', 'purpose']) {
    const value = str(incoming[key], 1000);
    if (value) custom_attributes[key] = value;
  }

  const payload = {
    inbox_id: INBOX_ID,
    name: str(body.name, 120) || '未具名（官網表單）',
    email,
    phone_number: str(body.phone_number, 40),
    custom_attributes
  };

  // ── upsert：先找既有聯絡人，避免 422 "Phone number has already been taken" ──
  const existing = await findContact(env, email, payload.phone_number);

  let res;
  try {
    if (existing) {
      // 命中就更新。custom_attributes 用合併，不覆蓋掉前一次的 interest/budget，
      // 這樣業務端看得到完整的諮詢軌跡（這次問 education、上次問 bank）。
      const merged = Object.assign({}, existing.custom_attributes || {}, custom_attributes);
      res = await fetch(CHATWOOT_CONTACTS + '/' + existing.id, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'api_access_token': env.CHATWOOT_API_TOKEN
        },
        body: JSON.stringify({
          name: payload.name,
          email: payload.email,
          phone_number: payload.phone_number,
          custom_attributes: merged
        })
      });
    } else {
      res = await fetch(CHATWOOT_CONTACTS, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'api_access_token': env.CHATWOOT_API_TOKEN
        },
        body: JSON.stringify(payload)
      });
    }
  } catch (err) {
    return json({ ok: false, error: 'Upstream unreachable' }, 502);
  }

  let data = {};
  try {
    data = await res.json();
  } catch (err) {
    data = {};
  }

  if (!res.ok) {
    // 不把上游原始錯誤訊息整包外洩，只回狀態碼與短訊息
    const detail = str((data && (data.message || data.error)) || '', 200);
    return json({ ok: false, error: detail || 'Chatwoot rejected the request', upstream_status: res.status }, res.status === 401 ? 502 : res.status);
  }

  // PUT 回傳的是 contact 物件本身；POST 回傳的是 {payload:{contact}}。兩種都要吃。
  const contact = (data && data.payload && data.payload.contact)
    || (data && data.id ? data : null)
    || existing
    || null;
  const contactId = contact && contact.id ? contact.id : (existing && existing.id) || null;

  // 每次送出都開一筆新 conversation。contact 只是名單，conversation 才是
  // 業務端 inbox 裡看得到的「有人來問」。
  //
  // ⚠️ 2026-10-21 實測：此 Chatwoot 實例的 POST /conversations 對「所有」inbox
  // （WebWidget 2 / LINE 1 / Facebook 4）一律回 500 Internal Server Error，
  // 屬伺服器端問題（Chatwoot v4.8.0 的 conversation builder 已知 bug 家族），
  // 不是 payload 寫錯，也不是 inbox 類型不符（官方文件允許 Website/Api/Phone/Email）。
  // 所以在 conversation 建不起來時，退而把諮詢軌跡寫回 contact 的
  // custom_attributes（inquiry_count / last_inquiry_at / last_inquiry_message），
  // 業務端至少在聯絡人頁看得到「這個人問了幾次、最近一次問什麼」。
  let conversation = null;
  if (contactId) {
    conversation = await createConversation(env, contactId, custom_attributes.message);

    if (!conversation || !conversation.ok) {
      try {
        const prev = (existing && existing.custom_attributes) || {};
        const trail = Object.assign({}, prev, custom_attributes, {
          inquiry_count: String(Number(prev.inquiry_count || 0) + 1),
          last_inquiry_at: new Date().toISOString(),
          last_inquiry_message: str(custom_attributes.message, 1000)
        });
        await fetch(CHATWOOT_CONTACTS + '/' + contactId, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'api_access_token': env.CHATWOOT_API_TOKEN
          },
          body: JSON.stringify({ custom_attributes: trail })
        });
      } catch (err) {
        // 軌跡寫入失敗不影響表單成功（客戶端的成功判定只看 ok:true）
      }
    }
  }

  // GA4 generate_lead：只有走到這裡才代表 Chatwoot 真的收單成功。
  // 前端 gtag 那條路是死的（見檔頭說明），所以由 Worker 補送。
  const ga4 = sendGa4Lead(env, request, custom_attributes.source);
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(ga4);
  } else {
    await ga4;
  }

  return json({
    ok: true,
    matched_existing: Boolean(existing),
    contact: contact || null,
    conversation
  });
}

/**
 * ── LM 名單匯出（2026-11-04 泰坦人，P0）────────────────────────────
 *
 * 為什麼存在：策略卡 LM-20261007-01／-02 的 KPI 是「名單筆數（分母）」，
 * 但本 Worker 原本只有寫入端點（POST /api/lead），Chatwoot token 又只存在
 * secret，導致名單數只能靠人工登入後台 → 策略無法自動驗證（2026-11-04
 * 水星人回報的量測缺口）。此端點把「讀名單」變成可自動化的唯讀操作。
 *
 * 安全設計：
 *  1. Chatwoot token 仍只留在 secret（env.CHATWOOT_API_TOKEN），不進前端。
 *  2. 呼叫端必須帶 `x-lm-key`，其 SHA-256 必須等於下面的常數。
 *     repo 是 public，因此**只放雜湊、不放金鑰**：拿到雜湊也無法回推金鑰。
 *  3. 回應只含 id／source／created_at，**不含 email／phone／name／訊息**，
 *     即使外流也只暴露「有幾筆、哪一天進來」。
 *  4. 唯讀：只打 Chatwoot GET /contacts，不改任何資料。
 *
 * 用法：
 *   curl -s -H "x-lm-key: $CHATWOOT_LM_EXPORT_KEY" \
 *     https://dingyaoadvisory.tw/api/lm-export
 *   金鑰本機存放：~/.hermes/secrets/chatwoot-lm-export.env
 */
const LM_EXPORT_KEY_SHA256 = 'aaa71ca7be086a9b37b9baef5cc0ec3be18386053a6361cdf577111057fd478b';
const LM_EXPORT_MAX_PAGES = 20;   // 100 筆/頁 → 上限 2,000 筆，遠超目前規模

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function handleLmExport(request, env) {
  if (!env.CHATWOOT_API_TOKEN) {
    return json({ ok: false, error: 'Server misconfigured: missing CHATWOOT_API_TOKEN' }, 500);
  }
  const key = request.headers.get('x-lm-key') || '';
  if (!key) return json({ ok: false, error: 'unauthorized' }, 401);
  if ((await sha256Hex(key)) !== LM_EXPORT_KEY_SHA256) {
    return json({ ok: false, error: 'unauthorized' }, 401);
  }

  const headers = { 'api_access_token': env.CHATWOOT_API_TOKEN };
  const items = [];
  let total = null;
  let pages = 0;

  for (let page = 1; page <= LM_EXPORT_MAX_PAGES; page++) {
    let res;
    try {
      res = await fetch(CHATWOOT_CONTACTS + '?page=' + page + '&per_page=100', { headers });
    } catch (err) {
      return json({ ok: false, error: 'chatwoot_unreachable', page }, 502);
    }
    if (!res.ok) {
      let detail = '';
      try { detail = str(await res.text(), 200); } catch (err) { detail = ''; }
      // 401／403 代表 token 缺 contacts read 權限 —— 明確回報，不靜默失敗
      return json({ ok: false, error: 'chatwoot_status_' + res.status, detail, page }, 502);
    }
    let data = {};
    try { data = await res.json(); } catch (err) { data = {}; }
    if (data && data.meta && typeof data.meta.count === 'number') total = data.meta.count;
    const list = Array.isArray(data && data.payload) ? data.payload : [];
    if (!list.length) break;
    for (const c of list) {
      const attrs = (c && c.custom_attributes) || {};
      items.push({
        id: (c && c.id) || null,
        source: attrs.source || null,
        created_at: (c && c.created_at) || null
      });
    }
    pages = page;
    if (total !== null && items.length >= total) break;
  }

  return json({
    ok: true,
    contact_total_in_chatwoot: total,
    scanned: items.length,
    pages,
    exported_at: new Date().toISOString(),
    items
  });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    // ── www → non-www（301）2026-11-10 泰坦人 ────────────────────────────
    // 為什麼：www.dingyaoadvisory.tw 是本 Worker 的第二個 custom domain，資產層對
    // path 一視同仁 → 整個 www 子網域是主站的完整鏡像（首頁 HTTP size 兩邊同為
    // 114340、title 相同）。GSC 已出現「替代頁面（有適當標準標記）14」與
    // 「重複網頁，使用者未選取標準網頁 3」。主網域是唯一 canonical，www 一律 301。
    //
    // 保留 query string；pathname 先套用 apex 的 html_handling: auto-trailing-slash
    // 正規化（`/about/`、`/about.html`、`/about/index.html` → `/about`、`/index.html`
    // → `/`），直接 301 到終點。為什麼：若原樣轉發，`www/about/` 會變成
    //   301 → apex/about/ → 307 → apex/about（實測 2 跳），而 307 是暫時轉址、
    //   Googlebot 每爬一次都要重走；301 的目標必須是終點，不能是另一條轉址。
    //
    // GET/HEAD 用 301；其他方法用 308 —— 301 會被瀏覽器改寫成 GET，任何非 GET
    // 請求（例如舊客戶端打 www 的 /api/*）會靜默變形。
    //
    // ⚠️ 這段必須搭配 wrangler.jsonc 的 `run_worker_first: ["/*", …排除靜態資產]`。
    //    Static Assets 預設「先服務資產、Worker 不執行」，而 www 的 /、/blog、/about
    //    全都有實體檔 → 只改 Worker 的話這段程式對那些路徑永遠不會被叫到
    //    （2026-11-10 實測：www 缺頁仍回資產層的 `public, max-age=0` + cf-cache-status
    //    HIT ⇒ Worker 沒跑）。
    // 尾點（`www.dingyaoadvisory.tw.` 這種 FQDN 寫法）也要命中，否則該寫法仍是完整鏡像。
    const reqHost = url.hostname.replace(/\.$/, '');
    if (reqHost === 'www.dingyaoadvisory.tw') {
      let p = url.pathname;
      if (p.endsWith('/index.html')) p = p.slice(0, -'/index.html'.length) || '/';
      else if (p.endsWith('.html')) p = p.slice(0, -'.html'.length);
      if (p.length > 1) p = p.replace(/\/+$/, '') || '/';
      const target = 'https://dingyaoadvisory.tw' + p + url.search;
      const status = (request.method === 'GET' || request.method === 'HEAD') ? 301 : 308;
      return new Response(null, {
        status,
        headers: {
          'Location': target,
          // 永久導向可以快取，但只給 1 小時上限：日後若要改回或改規則，不必逐 URL purge。
          // ⚠️ max-age 只管 CDN／中間層；301 一旦進瀏覽器就是近乎永久，rollback 需使用者清快取。
          'Cache-Control': 'public, max-age=3600'
        }
      });
    }

    // ── apex `.html` 重複網址 → 乾淨網址（301）2026-11-23 泰坦人 ──────────
    // 為什麼：wrangler.jsonc 的 assets.html_handling: "auto-trailing-slash" 會讓資產層
    // 對 `*.html` 一律回 **307**（暫時轉址）。307 不併訊號：GSC 近 12 個月有 21 組
    // 「`.html` ＋ 乾淨網址」同內容兩者都吃到曝光（最高 86 次）→ 權重被切開。
    // 這裡在 Worker 層先攔下來直接 **301** 到去副檔名的終點，Google 才會併。
    //
    // 正規化與上面 www 段一致：`/index.html` → `/`、`/x.html` → `/x`、`/a/b/index.html`
    // → `/a/b`，保留 query string；GET/HEAD 用 301，其他方法用 308（301 會被瀏覽器
    // 改寫成 GET，非 GET 請求會靜默變形）。
    //
    // ⚠️ 不要改 assets.html_handling：那是資產層行為，改了會連帶影響目錄索引與 404；
    //    也**不要動上面 www 段**。這段的 301 目標必須是終點（不可再指向另一條轉址）。
    if (reqHost === 'dingyaoadvisory.tw' && /\.html$/i.test(url.pathname)) {
      let p = url.pathname;
      if (/\/index\.html$/i.test(p)) p = p.slice(0, -'/index.html'.length) || '/';
      else p = p.slice(0, -'.html'.length) || '/';
      if (p.length > 1) p = p.replace(/\/+$/, '') || '/';

      // 去副檔名後的終點本身可能還在 `dist/_redirects` 裡（例：
      // /blog/south-africa-defence-exports-en → /blog/south-africa-investment-opportunities-2026-en）。
      // 那種情況直接 301 到「終點的路徑」會變成 301 → 301 兩跳，Google 併訊號的效果打折。
      // 這裡用一次 ASSETS 子請求把鏈走完（上限 3 跳），只認最終 200 的終點；
      // 若最終不是 200（例如該 .html 對應的頁已不存在 → 404），就**不介入**，
      // 讓下面的資產層照原行為回 404，不製造「301 → 404」。
      let finalPath = p;
      try {
        for (let i = 0; i < 3; i++) {
          const probe = await env.ASSETS.fetch(
            new Request('https://dingyaoadvisory.tw' + finalPath, { method: 'GET', redirect: 'manual' })
          );
          if (probe.status < 300 || probe.status >= 400) break;
          const loc = probe.headers.get('Location');
          if (!loc) break;
          const nextPath = new URL(loc, 'https://dingyaoadvisory.tw').pathname.replace(/\/+$/, '') || '/';
          if (nextPath === finalPath) break;
          finalPath = nextPath;
        }
        const done = await env.ASSETS.fetch(
          new Request('https://dingyaoadvisory.tw' + finalPath, { method: 'GET', redirect: 'manual' })
        );
        if (done.status !== 200) {
          return env.ASSETS.fetch(request); // 終點不是 200 → 不介入（維持 404 語意）
        }
      } catch (err) {
        return env.ASSETS.fetch(request);
      }

      const status = (request.method === 'GET' || request.method === 'HEAD') ? 301 : 308;
      return new Response(null, {
        status,
        headers: {
          'Location': 'https://dingyaoadvisory.tw' + finalPath + url.search,
          // 與 www 段同口徑：可快取但只給 1 小時上限，日後改規則不必逐 URL purge。
          'Cache-Control': 'public, max-age=3600'
        }
      });
    }

    if (path === '/api/lead') {
      if (request.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: {
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
          }
        });
      }
      if (request.method !== 'POST') {
        return json({ ok: false, error: 'Method not allowed' }, 405);
      }
      return handleLead(request, env, ctx);
    }

    if (path === '/api/health') {
      return json({ ok: true, chatwoot_token_configured: Boolean(env.CHATWOOT_API_TOKEN) });
    }

    // 唯讀名單匯出（需 x-lm-key）。GET／HEAD 皆可，POST 一律 405。
    if (path === '/api/lm-export') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, {
          status: 405,
          headers: { 'Allow': 'GET, HEAD', 'Cache-Control': 'no-store' }
        });
      }
      const res = await handleLmExport(request, env);
      res.headers.set('Cache-Control', 'no-store');
      return res;
    }

    // 短網址：/go/<key> 與 /l/<key>（同一張 GO_LINKS 表；/l/ 是 2026-10-22 新增的
    // 乾淨前綴 —— 老闆瀏覽器裡可能還存著 /go/* 的舊 404，/l/* 從未被訪問過，
    // 保證不會命中任何客戶端快取）。裸 /go、/l 或未知 key → 首頁。
    if (/^\/(go|l)(\/|$)/.test(path)) {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response(null, {
          status: 405,
          headers: { 'Allow': 'GET, HEAD', 'Cache-Control': 'no-store' }
        });
      }
      const prefix = path.startsWith('/go/') ? '/go' : '/l';
      // '/go/<key>' → slice(4)、'/l/<key>' → slice(3)
      return handleShortLink(path.length > prefix.length ? path.slice(prefix.length + 1) : '');
    }

    // ⚠️ 下面這行是 `dist/_redirects`（100+ 條 SEO 301）的唯一活路，不要改成
    //    「改寫 / 統一」資產回應的寫法（例如把 301 改成 200、或自行組 body）。
    //    2026-11-10 起 run_worker_first 是 "/*"，_redirects 由 ASSETS 在 Worker 之後
    //    套用；一旦在這裡吞掉或改寫非 200 的資產回應，那 100+ 條轉址會靜默失效，
    //    已被 301 收斂的舊文會立刻變回可索引的重複內容。
    const assetRes = await env.ASSETS.fetch(request);

    // 404 一律 no-store（2026-10-22 修）
    //
    // 為什麼：Static Assets 的 404 頁預設帶 `cache-control: public, max-age=0,
    // must-revalidate`，實測 cf-cache-status: HIT —— 也就是某個 URL 一旦在
    // 功能上線前被拜訪過，那個 404 會被釘在邊緣（與瀏覽器）快取上，之後即使
    // /go/<key> 已經會 302，使用者（老闆 Chrome，H3）仍可能看到 404 頁。
    // 404 沒有任何快取價值，改成 no-store 讓新路由/新頁面一上線就立即正確。
    if (assetRes.status === 404) {
      const headers = new Headers(assetRes.headers);
      headers.set('Cache-Control', 'no-store');
      headers.delete('cf-cache-status');
      return new Response(assetRes.body, {
        status: 404,
        statusText: assetRes.statusText,
        headers
      });
    }

    return assetRes;
  }
};
