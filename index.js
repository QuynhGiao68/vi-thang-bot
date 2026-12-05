// Ví tháng này — bot Telegram quản lý chi tiêu cá nhân
// Chạy trên Cloudflare Workers (gói miễn phí), lưu dữ liệu trong Workers KV.
// Cần 3 secret: BOT_TOKEN, WEBHOOK_SECRET, CHAT_ID. Cần 1 KV binding tên DATA.

const TZ_OFFSET = 7 * 3600 * 1000; // giờ Việt Nam
const KEEP_RATIO = 0.6; // ngày bị cắt vì đi chơi vẫn giữ ít nhất 60% mức
const WARN_RATIO = 0.8; // tiêu từ 80% mức thì báo sắp chạm mốc

// ---------- Ngày tháng ----------
const pd = s => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const fd = t => t.getUTCFullYear() + "-" + String(t.getUTCMonth() + 1).padStart(2, "0") + "-" + String(t.getUTCDate()).padStart(2, "0");
const addD = (s, n) => { const t = pd(s); t.setUTCDate(t.getUTCDate() + n); return fd(t); };
const todayVN = () => fd(new Date(Date.now() + TZ_OFFSET));
const endOf = s => {
  const t = pd(s);
  const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 2, 0)).getUTCDate();
  const e = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, Math.min(t.getUTCDate(), dim)));
  e.setUTCDate(e.getUTCDate() - 1);
  return fd(e);
};
const dm = s => { const t = pd(s); return t.getUTCDate() + "/" + (t.getUTCMonth() + 1); };
const WD = ["CN", "T2", "T3", "T4", "T5", "T6", "T7"];
const wd = s => WD[pd(s).getUTCDay()];
const daysBetween = (a, b) => Math.round((pd(b) - pd(a)) / 864e5);

// ---------- Tiền ----------
const vnd = n => Math.round(n).toLocaleString("vi-VN") + "đ";
const uid = () => Math.random().toString(36).slice(2, 10);

export function parseMoney(raw) {
  const s = raw.trim().toLowerCase();
  const m = s.match(/^(\d+(?:[.,]\d+)*)\s*(k|nghìn|nghin|ngàn|ngan|tr|triệu|trieu|củ|cu|m)?(\d{1,3})?\s*(?:đ|vnđ|vnd|d)?(?=\s|$)/);
  if (!m) return null;
  const num = m[1], u = m[2];
  let n;
  if (!u && /^\d{1,3}([.,]\d{3})+$/.test(num)) n = +num.replace(/[.,]/g, "");
  else {
    let q = num;
    if (q.includes(",")) q = q.replace(/\./g, "").replace(",", ".");
    else if ((q.match(/\./g) || []).length > 1) q = q.replace(/\./g, "");
    n = parseFloat(q);
  }
  let mult = 1;
  if (u) mult = /^(tr|triệu|trieu|củ|cu|m)$/.test(u) ? 1e6 : 1e3;
  else if (n < 1000) mult = 1e3; // gõ "45" hiểu là 45k
  let v = n * mult;
  if (m[3] && u) v += (+m[3] / Math.pow(10, m[3].length)) * mult; // 1tr2
  if (!(v > 0)) return null;
  return { amount: Math.round(v), note: raw.trim().slice(m[0].length).trim() };
}

const CATS = [
  ["Ăn uống", /(ăn|cơm|phở|bún|mì|cafe|cà phê|cf|trà|sữa|nước|bánh|lẩu|nướng|snack|đồ ăn|chè|kem)/],
  ["Đi lại", /(xăng|grab|be |gửi xe|taxi|bus|vé xe|xe ôm)/],
  ["Mua sắm", /(mua|áo|quần|giày|dép|túi|shopee|lazada|tiktok|mỹ phẩm|son|skincare)/],
  ["Đi chơi", /(chơi|phim|karaoke|game|du lịch|concert)/],
  ["Học tập", /(sách|học|photo|in tài liệu|khóa|khoá)/],
];
function guessCat(note) {
  const low = note.toLowerCase();
  for (const [name] of CATS) if (low.includes("#" + name.toLowerCase())) return name;
  const tag = note.match(/#(\S+)/);
  if (tag) return tag[1];
  const n = " " + note.toLowerCase() + " ";
  for (const [name, re] of CATS) if (re.test(n)) return name;
  return "";
}

// ---------- Tính mức tiêu từng ngày ----------
export function compute(st, T) {
  const days = [];
  for (let d = st.start; d <= st.end; d = addD(d, 1)) days.push(d);
  const N = days.length, idx = {};
  days.forEach((d, i) => (idx[d] = i));
  const at = d => idx[d] ?? (d < st.start ? 0 : N - 1);
  const base = Array(N).fill(0), cut = Array(N).fill(0), extra = Array(N).fill(0), spent = Array(N).fill(0);
  const log = {}, tripInfo = {};

  // Tiền tháng và khoản lớn: chia đều cho các ngày từ ngày nhập tới cuối tháng
  for (const f of st.incomes) { const i = at(f.date); for (let j = i; j < N; j++) base[j] += f.amount / (N - i); }
  for (const f of st.bigs) { const i = at(f.date); for (let j = i; j < N; j++) base[j] -= f.amount / (N - i); }
  for (const e of st.exps) if (idx[e.date] != null) spent[idx[e.date]] += e.amount;

  // Đi chơi: phần vượt mức cắt vào mấy ngày ngay sau, mỗi ngày giữ ít nhất 60%
  for (const t of st.trips) {
    const i = idx[t.date]; if (i == null) continue;
    const ex = t.amount - base[i], after = N - 1 - i;
    if (ex <= 0) { tripInfo[t.id] = { none: 1 }; continue; }
    if (after <= 0) { tripInfo[t.id] = { fund: ex }; continue; }
    const maxCut = Math.max(base[i] * (1 - KEEP_RATIO), 1);
    const k = Math.min(after, Math.max(1, Math.ceil(ex / maxCut)));
    extra[i] += ex;
    for (let j = i + 1; j <= i + k; j++) cut[j] += ex / k;
    tripInfo[t.id] = { k, per: ex / k, tight: ex / k > maxCut + 1 };
  }

  // Chạy từng ngày: dư vào quỹ, vượt thì lấy quỹ bù, thiếu nữa thì cắt đều các ngày còn lại
  let fund = 0, overMonth = 0;
  const settle = (i, over) => {
    const take = Math.min(fund, over); fund -= take;
    const rest = over - take, left = N - 1 - i;
    if (rest > 0 && left > 0) for (let j = i + 1; j < N; j++) cut[j] += rest / left;
    else if (rest > 0) overMonth += rest;
    log[days[i]] = { over, take, rest, left };
  };
  for (let i = 0; i < N && days[i] <= T; i++) {
    const allow = base[i] - cut[i] + extra[i];
    if (days[i] < T) {
      const diff = allow - spent[i];
      if (diff >= 0) { fund += diff; log[days[i]] = { left: diff, kind: "du" }; } else settle(i, -diff);
    } else if (spent[i] > allow) settle(i, spent[i] - allow);
  }
  const allow = days.map((d, i) => base[i] - cut[i] + extra[i]);
  return { days, idx, allow, spent, fund, overMonth, log, tripInfo };
}

// ---------- Câu trả lời (ngắn, màu hồng) ----------
const esc = s => String(s ?? "").replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
// Số gọn: 45k, 96,8k, 1,2tr
const k = n => {
  const a = Math.abs(Math.round(n)), sign = n < 0 ? "-" : "";
  if (a >= 1e6) return sign + (+(a / 1e6).toFixed(2)).toLocaleString("vi-VN") + "tr";
  if (a >= 1e3) return sign + (+(a / 1e3).toFixed(a >= 1e5 ? 0 : 1)).toLocaleString("vi-VN") + "k";
  return sign + a + "đ";
};
const bar = (p, n = 10) => { const f = Math.max(0, Math.min(n, Math.round(p * n))); return "🩷".repeat(f) + "🤍".repeat(n - f); };

// Dòng trạng thái hôm nay: 1–2 dòng
function todayLine(st, T) {
  if (T > st.end) return "🌸 Tháng này hết rồi. Gõ <b>tháng mới 4tr</b>";
  if (T < st.start) return "🌸 Tháng chưa bắt đầu.";
  const c = compute(st, T), i = c.idx[T], a = Math.max(c.allow[i], 0), s = c.spent[i];
  if (s > a + 0.5) {
    const L = c.log[T] || {};
    const parts = [];
    if (L.take) parts.push(`quỹ bù ${k(L.take)}`);
    if (L.rest > 0) parts.push(L.left > 0 ? `cắt ${k(L.rest / L.left)}/ngày × ${L.left} ngày tới` : `lố tháng ${k(L.rest)}`);
    return `🔴 Vượt <b>${k(s - a)}</b> (mức ${k(a)})${parts.length ? "\n↳ " + parts.join(" · ") : ""}`;
  }
  const r = a - s, p = a > 0 ? s / a : 1;
  const dot = p >= WARN_RATIO ? "🟡" : "🟢";
  return `${dot} Còn <b>${k(r)}</b> / ${k(a)}${p >= WARN_RATIO ? " · sắp chạm mốc" : ""}`;
}

function monthText(st, T) {
  const total = st.incomes.reduce((a, b) => a + b.amount, 0);
  const big = st.bigs.reduce((a, b) => a + b.amount, 0);
  const sp = st.exps.reduce((a, b) => a + b.amount, 0);
  const c = compute(st, T > st.end ? st.end : T);
  const pool = total - big;
  const left = T > st.end ? 0 : daysBetween(T, st.end) + 1;
  const by = {};
  for (const e of st.exps) { const n = e.cat || "Khác"; by[n] = (by[n] || 0) + e.amount; }
  const top = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([n, v]) => `${esc(n)} ${k(v)}`).join(" · ");
  return `🌸 <b>Tháng ${dm(st.start)}–${dm(st.end)}</b> · còn ${left} ngày
${bar(pool > 0 ? sp / pool : 1)}
Đã tiêu <b>${k(sp)}</b> / ${k(pool)}${big ? ` (đã trừ khoản lớn ${k(big)})` : ""}
Quỹ dư <b>${k(c.fund)}</b>${c.overMonth > 0 ? ` · 🔴 lố ${k(c.overMonth)}` : ""}${top ? "\nNhiều nhất: " + top : ""}`;
}

function weekText(st, T) {
  const c = compute(st, T), out = [];
  for (let d = T, n = 0; d <= st.end && n < 7; d = addD(d, 1), n++) {
    const i = c.idx[d]; if (i == null) continue;
    const trip = st.trips.find(t => t.date === d);
    out.push(`${d === T ? "▸" : "  "} ${wd(d)} ${dm(d)}  <b>${k(Math.max(c.allow[i], 0))}</b>${trip ? "  🎀 " + esc(trip.note || "đi chơi") : ""}`);
  }
  return out.length ? "🌸 <b>7 ngày tới</b>\n" + out.join("\n") : "🌸 Hết tháng rồi.";
}

const HELP = `🌸 <b>Ví tháng này</b>
<b>45k ăn trưa</b> · ghi chi tiêu
<b>hôm qua 30k</b> · ghi bù hôm qua
<b>lớn 300k sửa xe</b> · khoản lớn
<b>đi chơi mai 400k</b> · hẹn đi chơi
<b>nạp 500k</b> · nạp thêm
<b>xem</b> · <b>lịch</b> · <b>tháng</b> · <b>xoá</b>
Tháng mới: <b>tháng mới 4tr</b>`;

// ---------- Telegram ----------
async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return r.json().catch(() => ({}));
}
const send = (env, chat_id, text, extra = {}) => tg(env, "sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

const loadState = async env => JSON.parse((await env.DATA.get("state")) || "null");
const saveState = (env, st) => env.DATA.put("state", JSON.stringify(st));

function askMarkup(date) {
  return { reply_markup: { inline_keyboard: [[
    { text: "🤍 Không đi", callback_data: "no:" + date },
    { text: "🎀 Có đi chơi", callback_data: "yes:" + date },
  ]] } };
}

// Xử lý một tin nhắn, trả về câu trả lời (dùng được cả khi test)
export async function handleText(env, text, T = todayVN()) {
  const raw = text.trim();
  const t = raw.toLowerCase().replace(/\s+/g, " ");
  let st = await loadState(env);

  if (/^\/?(start|help|hướng dẫn|huong dan|\?)$/.test(t)) return HELP;

  let m = t.match(/^\/?(tháng mới|thang moi|thangmoi)\s+(.+)$/);
  if (m) {
    const p = parseMoney(m[2]); if (!p) return "🌸 Gõ kiểu: <b>tháng mới 4tr</b>";
    if (st) await env.DATA.put("hist:" + st.start, JSON.stringify(st));
    st = { start: T, end: endOf(T), incomes: [{ id: uid(), date: T, amount: p.amount }], bigs: [], exps: [], trips: [], asked: {}, pending: null };
    await saveState(env, st);
    const c = compute(st, T);
    return `🌸 Tháng mới <b>${dm(st.start)}–${dm(st.end)}</b> · ${k(p.amount)}\nMỗi ngày <b>${k(c.allow[0])}</b>\n\n${HELP}`;
  }
  if (!st) return "🌸 Chưa có tháng nào. Gõ <b>tháng mới 4tr</b>";

  if (st.pending && st.pending.type === "trip") {
    const date = st.pending.date;
    if (/^(không|khong|ko|k|thôi|thoi)$/.test(t)) {
      st.asked[date] = 1; st.pending = null; await saveState(env, st);
      return "🤍 Ok, mai giữ mức bình thường.";
    }
    const p = parseMoney(raw);
    if (p) {
      st.trips.push({ id: uid(), date, amount: p.amount, note: p.note });
      st.asked[date] = 1; st.pending = null; await saveState(env, st);
      return tripReply(st, T, st.trips[st.trips.length - 1]);
    }
    st.pending = null; await saveState(env, st);
  }

  if (/^\/?(xem|hôm nay|hom nay|today)$/.test(t)) return `🌸 <b>Hôm nay ${wd(T)} ${dm(T)}</b>\n` + todayLine(st, T) + `\nQuỹ dư ${k(compute(st, T).fund)}`;
  if (/^\/?(lịch|lich|tuần|tuan)$/.test(t)) return weekText(st, T);
  if (/^\/?(tháng|thang)$/.test(t)) return monthText(st, T);

  if (/^\/?(xoá|xóa|xoa)$/.test(t)) {
    const last = [...st.exps].sort((a, b) => b.ts - a.ts)[0];
    if (!last) return "🌸 Chưa có gì để xoá.";
    st.exps = st.exps.filter(e => e.id !== last.id); await saveState(env, st);
    return `🗑 Đã xoá ${k(last.amount)}${last.note ? " · " + esc(last.note) : ""}\n` + todayLine(st, T);
  }
  if (/^(xoá|xóa|xoa) (lớn|lon)$/.test(t)) {
    const last = st.bigs.pop(); if (!last) return "🌸 Chưa có khoản lớn nào.";
    await saveState(env, st); return `🗑 Đã xoá khoản lớn ${k(last.amount)}\n` + todayLine(st, T);
  }
  if (/^(xoá|xóa|xoa) (đi chơi|di choi)$/.test(t)) {
    const last = st.trips.pop(); if (!last) return "🌸 Chưa có lịch đi chơi nào.";
    await saveState(env, st); return `🗑 Đã xoá đi chơi ${dm(last.date)}\n` + todayLine(st, T);
  }

  m = t.match(/^\/?(nạp|nap)\s+(.+)$/);
  if (m) {
    const p = parseMoney(m[2]); if (!p) return "🌸 Gõ kiểu: <b>nạp 500k</b>";
    st.incomes.push({ id: uid(), date: T > st.end ? st.end : T, amount: p.amount }); await saveState(env, st);
    return `💗 Nạp thêm <b>${k(p.amount)}</b>, đã chia lại các ngày\n` + todayLine(st, T);
  }

  m = raw.match(/^\/?(khoản lớn|khoan lon|lớn|lon)\s+(.+)$/i);
  if (m) {
    const p = parseMoney(m[2]); if (!p) return "🌸 Gõ kiểu: <b>lớn 300k sửa xe</b>";
    st.bigs.push({ id: uid(), date: T < st.start ? st.start : T, name: p.note, amount: p.amount }); await saveState(env, st);
    return `📌 Trừ khoản lớn <b>${k(p.amount)}</b>${p.note ? " · " + esc(p.note) : ""}\n` + todayLine(st, T);
  }

  m = raw.match(/^\/?(đi chơi|di choi|dichoi)\s+(mai|ngày mai|(\d{1,2})\/(\d{1,2}))\s+(.+)$/i);
  if (m) {
    let date;
    if (m[3]) {
      const y = +T.slice(0, 4), mo = +m[4], d = +m[3];
      date = fd(new Date(Date.UTC(y, mo - 1, d)));
      if (date < T) date = fd(new Date(Date.UTC(y + 1, mo - 1, d)));
    } else date = addD(T, 1);
    if (date > st.end) return `🌸 Ngày ${dm(date)} nằm ngoài tháng này (hết ${dm(st.end)}).`;
    const p = parseMoney(m[5]); if (!p) return "🌸 Gõ kiểu: <b>đi chơi mai 400k Vũng Tàu</b>";
    const trip = { id: uid(), date, amount: p.amount, note: p.note };
    st.trips.push(trip); st.asked[date] = 1; await saveState(env, st);
    return tripReply(st, T, trip);
  }

  let date = T, body = raw;
  m = raw.match(/^(hôm qua|hom qua|hqua)\s+(.+)$/i);
  if (m) { date = addD(T, -1); body = m[2]; }
  const p = parseMoney(body);
  if (p) {
    if (date < st.start || date > st.end) return "🌸 Ngày này nằm ngoài tháng hiện tại.";
    const cat = guessCat(p.note);
    let note = p.note;
    for (const [name] of CATS) note = note.replace(new RegExp("#" + name, "i"), "");
    note = note.replace(/#\S+/, "").trim();
    st.exps.push({ id: uid(), date, amount: p.amount, note, cat, ts: Date.now() });
    await saveState(env, st);
    return `🌸 <b>-${k(p.amount)}</b>${note ? " · " + esc(note) : ""}${date !== T ? " (hôm qua)" : ""}\n` + todayLine(st, T);
  }

  return "🌸 Mình chưa hiểu. Gõ <b>?</b> để xem cách dùng.";
}

function tripReply(st, T, trip) {
  const c = compute(st, T), inf = c.tripInfo[trip.id] || {};
  let how = "trong mức ngày, không cắt gì";
  if (inf.fund) how = "ngày cuối tháng, lấy quỹ dư";
  else if (inf.k) how = `cắt ${k(inf.per)}/ngày × ${inf.k} ngày sau${inf.tight ? " (hơi chật)" : ""}`;
  return `🎀 Đi chơi <b>${wd(trip.date)} ${dm(trip.date)}</b> · ${k(trip.amount)}${trip.note ? " · " + esc(trip.note) : ""}\n↳ ${how}`;
}

// Tin buổi tối: tổng kết hôm nay + hỏi mai có đi đâu
export async function eveningMessage(env, T = todayVN()) {
  const st = await loadState(env);
  if (!st) return null;
  if (T >= st.end) return { text: `${monthText(st, T)}\n\n🌸 Tháng hết hôm nay. Mai gõ <b>tháng mới 4tr</b>` };
  const Tm = addD(T, 1), c = compute(st, T);
  let text = `🌙 <b>Tổng kết ${dm(T)}</b>\n${todayLine(st, T)}`;
  if (st.asked[Tm] || st.trips.some(t => t.date === Tm)) return { text };
  text += `\n\nMai đi đâu chơi không? Mức mai <b>${k(c.allow[c.idx[Tm]])}</b>`;
  return { text, extra: askMarkup(Tm) };
}

async function handleCallback(env, cq) {
  const [kind, date] = (cq.data || "").split(":");
  const st = await loadState(env);
  await tg(env, "answerCallbackQuery", { callback_query_id: cq.id });
  if (!st) return;
  const chat = cq.message.chat.id;
  await tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: cq.message.message_id, reply_markup: { inline_keyboard: [] } });
  if (kind === "no") {
    st.asked[date] = 1; st.pending = null; await saveState(env, st);
    await send(env, chat, "🤍 Ok, mai giữ mức bình thường. Ngủ ngon!");
  } else if (kind === "yes") {
    st.pending = { type: "trip", date }; await saveState(env, st);
    await send(env, chat, "🎀 Dự trù bao nhiêu? Gõ kiểu <b>400k Vũng Tàu</b>");
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);

    // Mở link này một lần để nối bot với Worker: /setup?key=<WEBHOOK_SECRET>
    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) return new Response("Sai key", { status: 403 });
      const r = await tg(env, "setWebhook", { url: url.origin + "/webhook", secret_token: env.WEBHOOK_SECRET, allowed_updates: ["message", "callback_query"] });
      await tg(env, "setMyCommands", { commands: [
        { command: "xem", description: "Hôm nay còn bao nhiêu" },
        { command: "lich", description: "Mức tiêu 7 ngày tới" },
        { command: "thang", description: "Tổng kết tháng" },
        { command: "xoa", description: "Xoá khoản vừa ghi" },
        { command: "help", description: "Cách dùng" },
      ] });
      return new Response(r.ok ? "Đã nối bot thành công. Giờ mở Telegram nhắn cho bot nhé." : "Lỗi: " + JSON.stringify(r), { headers: { "content-type": "text/plain; charset=utf-8" } });
    }

    if (url.pathname === "/webhook" && req.method === "POST") {
      if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
      const upd = await req.json().catch(() => ({}));
      const msg = upd.message, cq = upd.callback_query;
      const chatId = String(msg?.chat?.id ?? cq?.message?.chat?.id ?? "");
      if (!chatId) return new Response("ok");

      if (msg?.text?.trim() === "/id") { await send(env, chatId, "Mã chat: <code>" + chatId + "</code>"); return new Response("ok"); }
      if (!env.CHAT_ID || chatId !== String(env.CHAT_ID)) {
        if (msg) await send(env, chatId, "Bot riêng. Chủ bot gõ /id để lấy mã chat.");
        return new Response("ok");
      }
      try {
        if (cq) await handleCallback(env, cq);
        else if (msg?.text) {
          const text = msg.text.replace(/^\/(lich)$/, "lịch").replace(/^\/(thang)$/, "tháng").replace(/^\/(xoa)$/, "xoá");
          await send(env, chatId, await handleText(env, text));
        }
      } catch (e) {
        await send(env, chatId, "🌸 Có lỗi, thử lại sau nhé.");
      }
      return new Response("ok");
    }
    return new Response("Ví tháng này đang chạy.", { headers: { "content-type": "text/plain; charset=utf-8" } });
  },

  // Cloudflare gọi hàm này theo lịch trong wrangler.toml (20:00 giờ Việt Nam)
  async scheduled(event, env, ctx) {
    if (!env.CHAT_ID) return;
    const m = await eveningMessage(env);
    if (m) ctx.waitUntil(send(env, env.CHAT_ID, m.text, m.extra || {}));
  },
};
