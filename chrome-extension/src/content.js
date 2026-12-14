// claude.ai のダイアログは CDS コンポーネント化され、section の並びも
// ラッパ div の階層も頻繁に変わる。唯一安定している足掛かりが
// メーターの role="meter" なので、そこを起点に行を引き当てる。
const MeterSelector = '[role="dialog"] [role="meter"]';
// メーターから行までの最大階層。現状は4段(メーター→w-full→flex-1→メーター欄→行)
const MaxRowDepth = 8;

// 表示は要素を足さず、Claude の使用率「31%」に属性を付けて content.css の ::after で出す。
// 「31%」は React が文字を丸ごと書き替える要素なので、子要素を差し込むと
// 次の更新で消される。属性は React が触らないので残る。
// 値は「 / <経過率>\n<終了日時>[\n<残り>]」で、「31% / 46.00%」の下に日時が並ぶ
const InfoAttr = "data-tempoc-info";
// ::after の文字色。使用率の文字は危険色になることがあるので、副表示は
// 「Resets at …」と同じ控えめな色にそろえる
const SubColorVar = "--tempoc-sub";

const Hour5 = "hour5";
const Day7  = "day7";

// メーターが属する行。行は [見出し欄, メーター欄] の2欄なので、
// メーターから上へ辿って「メーター側の枝より前に兄弟がある」最初の祖先が行になる
// (メーター欄の中ではメーターが先頭、行の中では見出し欄の後ろ)。
// 行の外側の形には依存しない: 7日の行は開閉用のラッパ
// [行, 内訳パネル] に包まれていて、コンテナ直下の子ではない。
function rowOf(meter) {
  let e = meter;
  for (let depth = 0; depth < MaxRowDepth; depth++) {
    const parent = e.parentElement;
    if (!parent) return null;
    if (e.previousElementSibling) return parent;
    e = parent;
  }
  // 行の形が変わって見つからない。大きな塊を書き換えるより何も出さない方を選ぶ
  return null;
}

// 行の中の各部品。行は [見出し欄, メーター欄]、見出し欄は [見出し, 「Resets at …」]、
// メーター欄は [メーターの塊, 使用率「31%」]
function partsOf(meter) {
  const row = rowOf(meter);
  if (!row || row.children.length < 2) return null;
  const meterCol = row.children[1];
  const usage = meterCol.lastElementChild;
  if (!usage || usage.contains(meter) || !meterCol.contains(meter)) return null;
  return {
    row: row,
    bar: meter.firstElementChild,
    usage: usage,
    resetLine: row.children[0].lastElementChild,
  };
}

// 使用量2行(5時間/7日)を返す。クラス名にも階層数にも依存しない。
// 順序は DOM 順 = 5時間, 7日。
function findUsageRows() {
  const meters = Array.from(document.querySelectorAll(MeterSelector));
  if (meters.length < 2) return null;
  const hour5 = partsOf(meters[0]);
  const day7 = partsOf(meters[1]);
  if (!hour5 || !day7 || hour5.row === day7.row) return null;
  if (hour5.row.contains(day7.row) || day7.row.contains(hour5.row)) return null;
  return { hour5: hour5, day7: day7 };
}

const state = {
  hour5: { obj: undefined, show: true, danger: 10, warning: 0, colorEnabled: true, showRemain: false, barColor: null, barNode: null, barObserver: null },
  day7:  { obj: undefined, show: true, danger: 10, warning: 0, colorEnabled: true, showRemain: true,  barColor: null, barNode: null, barObserver: null },
};

var locale = undefined;
var decimalPlaces = 2;
var durationStyle = 'short';
var percentFormat = '{}%';
var refreshInterval = 0;
var refreshTimer = null;
var utilizationWarning = 98;
var utilizationDanger  = 100;
// 設定を受け取った = 使用量ページにいる。それまでは何も描かない
var active = false;

// Claude の使用率バーの色を React の再描画(class の書き戻し)から守る。
// バーがノードごと差し替わったら render() が新しいノードで作り直す
function watchBar(key, bar) {
  const s = state[key];
  if (s.barNode === bar) return;
  if (s.barObserver) s.barObserver.disconnect();
  s.barNode = bar;
  s.barObserver = null;
  if (!bar) return;
  s.barObserver = new MutationObserver(() => {
    if (s.barColor) applyBarColor(bar, s.barColor);
  });
  s.barObserver.observe(bar, { attributes: true, attributeFilter: ["class"] });
}

const UsagePattern = /^\/api\/organizations\/[^/]+\/usage$/;
const AccountProfilePath = "/api/account_profile";

// fetch の第1引数は文字列（相対・絶対）・URL・Request のどれでも来るので、
// パス名に揃えてから照合する。
function resourceToPath(resource) {
  try {
    const url = typeof resource === "string" ? resource
      : (resource && (resource.url || resource.href)) || String(resource);
    return new URL(url, location.href).pathname;
  } catch (e) {
    return "";
  }
}

function isTargetAPI(path) {
  return UsagePattern.test(path) || path === AccountProfilePath;
}

// usage API の応答は seven_day / five_hour を直接持つ形と、
// limits[] に kind 付きで並べる形がある。後者は percent で使用率を持つ。
function findLimit(data, kind) {
  if (!data || !Array.isArray(data.limits)) return null;
  return data.limits.find((l) => l && l.kind === kind) || null;
}

function normalizeWindow(o) {
  if (!o) return null;
  const utilization = o.percent ?? o.utilization;
  if (utilization === undefined || utilization === null) return null;
  return { utilization: Number(utilization), resets_at: o.resets_at ?? null };
}

function createDuration(ms) {
  if (ms < 0) ms = 0;
  return {
    days: Math.floor(ms / (1000 * 60 * 60 * 24)),
    hours: Math.floor((ms / (1000 * 60 * 60)) % 24),
    minutes: Math.floor((ms / (1000 * 60)) % 60),
  };
}

function setAttr(el, name, value) {
  if (!el) return;
  if (value === null) {
    if (el.hasAttribute(name)) el.removeAttribute(name);
  } else if (el.getAttribute(name) !== value) {
    el.setAttribute(name, value);
  }
}

function applyBarColor(bar, colorClass) {
  if (!bar || bar.classList.contains(colorClass)) return;
  bar.classList.remove("bg-fill-danger", "bg-fill-warning", "bg-fill-accent");
  bar.classList.add(colorClass);
}

// 窓の経過率と、表示する文字列。窓が始まっていなければ null
function windowTexts(key, obj) {
  if (!obj || obj.resets_at === null) return null;
  const now = new Date();
  const end = new Date(obj.resets_at);
  const start = new Date(end);
  if (key === Day7) {
    start.setDate(end.getDate() - 7);
  } else {
    start.setHours(end.getHours() - 5);
  }
  const percent = ((now - start) / (end - start)) * 100;

  // 改行は content.css の white-space: pre-line で効く
  let reset = end.toLocaleString(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short'
  });
  if (state[key].showRemain) {
    const df = new Intl.DurationFormat(locale, { style: durationStyle });
    reset += "\n" + df.format(createDuration(end - now));
  }
  return {
    percent: percent,
    elapsed: percentFormat.replace('{}', percent.toFixed(decimalPlaces)),
    reset: reset,
  };
}

function colorFor(s, val, percent) {
  if (!s.colorEnabled) return "bg-fill-accent";
  if (val >= utilizationDanger) return "bg-fill-danger";
  const diff = val - percent;
  if (diff > s.danger) return "bg-fill-danger";
  if (diff > s.warning || val >= utilizationWarning) return "bg-fill-warning";
  return "bg-fill-accent";
}

function renderWindow(key, parts) {
  const s = state[key];
  const texts = s.show ? windowTexts(key, s.obj) : null;

  const info = texts ? " / " + texts.elapsed + "\n" + texts.reset : null;
  setAttr(parts.usage, InfoAttr, info);
  if (info !== null && parts.resetLine) {
    const color = getComputedStyle(parts.resetLine).color;
    if (parts.usage.style.getPropertyValue(SubColorVar) !== color) {
      parts.usage.style.setProperty(SubColorVar, color);
    }
  }

  // 使用率バー（Claude 本来のバー）: 閾値に応じて色付け
  if (!s.obj) return;
  const percent = texts ? texts.percent : 0;
  const colorClass = colorFor(s, s.obj.utilization, percent);
  if (s.barColor !== colorClass) {
    console.debug("[TEMPOC] color", key, {
      utilization: s.obj.utilization,
      elapsedPercent: percent.toFixed(2),
      color: colorClass,
      resets_at: s.obj.resets_at,
    });
  }
  s.barColor = colorClass;
  watchBar(key, parts.bar);
  applyBarColor(parts.bar, colorClass);
}

function render() {
  if (!active) return;
  const rows = findUsageRows();
  if (!rows) return;
  renderWindow(Hour5, rows.hour5);
  renderWindow(Day7, rows.day7);
  equalizeUsageWidths(rows);
}

// 使用率の欄は中身の幅で伸び縮みし、その分メーターが縮む。行ごとに文字数が
// 違うとバーの長さがばらつくので、同じ section の行(5時間・7日・7日の
// モデル別内訳)の使用率欄を、いちばん広いものにそろえる。
// 「Usage credits」など別 section の行は形が違うので巻き込まない
var usageWidthKey = null;
function equalizeUsageWidths(rows) {
  const scope = rows.hour5.row.closest("section");
  const usages = scope
    ? Array.from(scope.querySelectorAll('[role="meter"]')).map((m) => partsOf(m)).filter(Boolean).map((p) => p.usage)
    : [rows.hour5.usage, rows.day7.usage];
  // 中身も顔ぶれも見え方(内訳の開閉)も変わっていなければ測り直さない
  // (測るたびにレイアウトが走る)
  const key = usages.map((u) =>
    u.textContent + "\u0001" + (u.getAttribute(InfoAttr) || "") + "\u0001" + (u.getClientRects().length > 0)
  ).join("\u0002");
  if (key === usageWidthKey && usages.every((u) => u.style.minWidth)) return;
  usageWidthKey = key;
  usages.forEach((u) => { u.style.minWidth = ""; });
  const width = Math.max(...usages.map((u) => u.getBoundingClientRect().width));
  if (width > 0) usages.forEach((u) => { u.style.minWidth = Math.ceil(width) + "px"; });
}

// ダイアログの開き直しや React の再描画で要素が差し替わると属性も消えるので、
// DOM が変わるたびに描き直す(MutationObserver が変更をまとめて1回呼ぶ)。
// 書き込むのは属性だけで、観測しているのは childList なので、
// 自分の書き込みで観測が回り続けることはない
const domObserver = new MutationObserver(() => {
  if (active) render();
});
domObserver.observe(document.documentElement, { childList: true, subtree: true });

// 経過率と残り時間は時刻だけで決まるので、使用量ページにいる間は毎分の
// 区切りで描き直す(Claude の「Now」と同じ刻み)。Auto-refresh とは別物
var clockTimer = null;
function startClock() {
  if (clockTimer) return;
  const tick = () => {
    clockTimer = setTimeout(tick, 60000 - (Date.now() % 60000));
    render();
  };
  clockTimer = setTimeout(tick, 60000 - (Date.now() % 60000));
}

function stopClock() {
  if (clockTimer) clearTimeout(clockTimer);
  clockTimer = null;
}

function setupRefreshTimer() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  if (refreshInterval > 0) {
    refreshTimer = setInterval(render, refreshInterval * 60 * 1000);
  }
}

const { fetch: originalFetch } = window;
window.fetch = async (...args) => {
  const response = await originalFetch.apply(window, args);

  const path = resourceToPath(args[0]);
  if (!isTargetAPI(path)) {
    return response;
  }

  response.clone().json().then(data => {
    console.debug("[TEMPOC] API:", path);

    if (path === AccountProfilePath) {
      locale = data.locale;
      window.dispatchEvent(new CustomEvent("tempoc:locale", { detail: locale }));
      render();
      return;
    }

    const day7 = normalizeWindow(data.seven_day || findLimit(data, "seven_day"));
    const hour5 = normalizeWindow(data.five_hour || findLimit(data, "five_hour"));
    if (!day7 && !hour5) {
      // 想定外の形: 表示済みの値を消さずに残す
      console.debug("[TEMPOC] usage payload without known windows", data);
      return;
    }

    locale = document.documentElement.lang;
    window.dispatchEvent(new CustomEvent("tempoc:locale", { detail: locale }));

    if (day7) state.day7.obj = day7;
    if (hour5) state.hour5.obj = hour5;
    console.debug("[TEMPOC] usage", state.day7.obj, state.hour5.obj);
    render();

  }).catch(err => {
    console.debug("[TEMPOC] failed to read", path, err);
  });
  return response;
};

function applySettings(settings) {
  state.day7.show         = settings.showDay7          ?? true;
  state.day7.danger       = settings.day7Danger        ?? 10;
  state.day7.warning      = settings.day7Warning       ?? 0;
  state.day7.colorEnabled = settings.day7ColorEnabled  ?? true;
  state.day7.showRemain   = settings.showRemainDay7    ?? true;
  state.hour5.show         = settings.showHour5         ?? true;
  state.hour5.danger       = settings.hour5Danger       ?? 10;
  state.hour5.warning      = settings.hour5Warning      ?? 0;
  state.hour5.colorEnabled = settings.hour5ColorEnabled ?? true;
  state.hour5.showRemain   = settings.showRemainHour5   ?? false;
  decimalPlaces   = settings.decimalPlaces   ?? 2;
  durationStyle   = settings.durationStyle   ?? 'short';
  percentFormat   = settings.percentFormat   ?? '{}%';
  refreshInterval    = settings.refreshInterval    ?? 0;
  utilizationWarning = settings.utilizationWarning ?? 98;
  utilizationDanger  = settings.utilizationDanger  ?? 100;
  setupRefreshTimer();

  active = true;
  startClock();
  render();
}

// bridge.js (ISOLATED world) から設定を受け取る（初期 + SPA 再ナビゲーション）
window.addEventListener("tempoc:settings", (e) => {
  applySettings(e.detail);
});

// オプション画面での変更を即時反映
window.addEventListener("tempoc:settings-changed", (e) => {
  applySettings(e.detail);
});

// リスナー登録完了を bridge.js に通知して設定を要求する。
// document_start では bridge.js の登録順に依存しないよう DOM 構築後にも再送する
// (applySettings は冪等なので二重送信しても問題ない)
window.dispatchEvent(new CustomEvent("tempoc:ready"));
if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", () => {
    window.dispatchEvent(new CustomEvent("tempoc:ready"));
  });
}

// SPA ナビゲーション検知: 状態をリセットして bridge.js に再初期化を促す
function onNavigate() {
  // 使用量ページなら bridge.js が設定を送り直して有効に戻す
  active = false;
  stopClock();
  [Hour5, Day7].forEach((key) => {
    watchBar(key, null);
    state[key].barColor = null;
  });
  window.dispatchEvent(new CustomEvent("tempoc:navigate"));
}

const origPush    = history.pushState.bind(history);
const origReplace = history.replaceState.bind(history);
history.pushState    = (...a) => { origPush(...a);    onNavigate(); };
history.replaceState = (...a) => { origReplace(...a); onNavigate(); };
window.addEventListener("popstate", onNavigate);
window.addEventListener("hashchange", onNavigate);
