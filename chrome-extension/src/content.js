const Day7ProgressElementId = "day7Progress";
const Hour5ProgressElementId = "hour5Progress";

// claude.ai のダイアログは CDS コンポーネント化され、section の並びも
// ラッパ div の階層も頻繁に変わる。唯一安定している足掛かりが
// メーターの role="meter" なので、そこを起点に行を引き当てる。
const MeterSelector = '[role="dialog"] [role="meter"]';
// TEMPOC が挿入した行の目印
const TempocAttr = "data-tempoc";
// メーターから行までの最大階層。現状は4段(メーター→w-full→flex-1→メーター欄→行)
const MaxRowDepth = 8;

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
  // 行の形が変わって見つからない。大きな塊を複製するより何も出さない方を選ぶ
  return null;
}

// 使用量2行(5時間/7日)を返す。クラス名にも階層数にも依存しない。
// 順序は DOM 順 = 5時間, 7日。
function findUsageRows() {
  const meters = Array.from(document.querySelectorAll(MeterSelector));
  if (meters.length < 2) return null;

  const hour5 = rowOf(meters[0]);
  const day7 = rowOf(meters[1]);
  if (!hour5 || !day7 || hour5 === day7) return null;
  if (hour5.contains(day7) || day7.contains(hour5)) return null;
  return { hour5: hour5, day7: day7 };
}

// 行の中の塗りバー。メーターの唯一の子が塗り
function fillBarOf(row) {
  const meter = row ? row.querySelector('[role="meter"]') : null;
  return meter ? meter.firstElementChild : null;
}

// Claude 本来の行(クローンではない側)を id から引く。React の再描画で
// ノードが差し替わるため、キャッシュせず都度引き直す
function originalRow(id) {
  const rows = findUsageRows();
  if (!rows) return null;
  return id === Day7ProgressElementId ? rows.day7 : rows.hour5;
}

function originalBar(id) {
  return fillBarOf(originalRow(id));
}

var day7Elm = undefined;
var day7Obj = undefined;
var day7Danger = 10;
var day7Warning = 0;
var day7ColorEnabled = true;

var hour5Elm = undefined;
var hour5Obj = undefined;
var hour5Danger = 10;
var hour5Warning = 0;
var hour5ColorEnabled = true;

var locale = undefined;
var decimalPlaces = 2;
var durationStyle = 'short';
var showRemainDay7 = true;
var showRemainHour5 = false;
var percentFormat = '{}%';
var refreshInterval = 0;
var refreshTimer = null;
var utilizationWarning = 98;
var utilizationDanger  = 100;

// Desired color state — enforced against Claude's React re-renders
var day7BarColor = null;
var hour5BarColor = null;
var day7BarObserver = null;
var hour5BarObserver = null;

function makeBarObserver(getBar, getColor) {
  const bar = getBar();
  if (!bar) return null;
  const obs = new MutationObserver(() => {
    const desired = getColor();
    if (!desired) return;
    const b = getBar();
    if (b && !b.classList.contains(desired)) {
      b.classList.remove("bg-fill-danger", "bg-fill-warning", "bg-fill-accent");
      b.classList.add(desired);
    }
  });
  obs.observe(bar, { attributes: true, attributeFilter: ["class"] });
  return obs;
}

function waitForRows() {
  return new Promise((resolve) => {
    const rows = findUsageRows();
    if (rows) {
      return resolve(rows);
    }

    const observer = new MutationObserver((mutations, obs) => {
      const r = findUsageRows();
      if (r) {
        obs.disconnect();
        resolve(r);
      }
    });

    // document_start で走るため body はまだ存在しない場合がある。
    // documentElement を監視すれば body 生成後の挿入も拾える
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  });
}

const _createElementInFlight = {};

async function createElement(id) {
  var prog = document.querySelector("#" + id);
  if (prog !== null) {
    return prog;
  }

  // 並走する呼び出しが既にあれば同じ Promise を返して重複挿入を防ぐ
  if (_createElementInFlight[id]) {
    return _createElementInFlight[id];
  }

  const promise = (async () => {
    const rows = await waitForRows();
    const target = (id === Day7ProgressElementId) ? rows.day7 : rows.hour5;

    // await 後に再確認（別の呼び出しが先に挿入済みの場合）
    var existing = document.querySelector("#" + id);
    if (existing !== null) {
      return existing;
    }

    // 経過の位置は Claude のメーターが「Now」の印で描くので、バーは出さない。
    // 正確なリセット時刻と経過率だけを、見出し欄の「Resets at …」の下に1行足す。
    // その行を中身なしで複製し、文字の見た目を Claude に合わせる
    const titleCol = target.querySelector(":scope > div");
    // 見出し欄が想定の [見出し, リセット時刻] でなければ挿入しない
    if (!titleCol || titleCol.children.length < 2) return null;
    const resetLine = titleCol.lastElementChild;
    const info = resetLine.cloneNode(false);
    info.id = id;
    info.setAttribute(TempocAttr, "");
    resetLine.after(info);
    return info;
  })();

  _createElementInFlight[id] = promise;
  promise.finally(() => { delete _createElementInFlight[id]; });
  return promise;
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

function applyBarColor(bar, colorClass) {
  if (!bar) return;
  bar.classList.remove("bg-fill-danger", "bg-fill-warning", "bg-fill-accent");
  bar.classList.add(colorClass);
}

function redraw(elm, obj, dangerAt, warningAt, colorEnabled) {
  if (!elm) return false;
  if (!obj) return false;

  const val = obj.utilization;
  const now = new Date();

  const notStarted = obj.resets_at === null;
  const end = new Date(obj.resets_at);

  const start = new Date(end);

  if (elm.id === Day7ProgressElementId) {
    start.setDate(end.getDate() - 7);
  } else {
    start.setHours(end.getHours() - 5);
  }

  const total = end - start;
  const elapsed = now - start;
  const remain = end - now;
  const percent = (elapsed / total) * 100;

  const duration = createDuration(remain);

  const showRemain = (elm.id === Day7ProgressElementId) ? showRemainDay7 : showRemainHour5;
  var suffix = "";
  if (showRemain) {
    const df = new Intl.DurationFormat(locale, { style: durationStyle });
    suffix = " (" + df.format(duration) + ")";
  }

  // 「<リセットの実時刻> (<残り>) · <経過率>」。窓が始まっていなければ空
  const percentText = percentFormat.replace('{}', percent.toFixed(decimalPlaces));
  elm.textContent = notStarted ? "" : end.toLocaleString(locale, {
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    weekday: 'short'
  }) + suffix + " · " + percentText;

  // 使用率バー（Claude 本来のバー）: 閾値に応じて色付け
  const getOriginalBar = () => originalBar(elm.id);

  let colorClass;
  if (colorEnabled) {
    if (val >= utilizationDanger) {
      colorClass = "bg-fill-danger";
    } else {
      const diff = val - percent;
      if (diff > dangerAt) {
        colorClass = "bg-fill-danger";
      } else if (diff > warningAt || val >= utilizationWarning) {
        colorClass = "bg-fill-warning";
      } else {
        colorClass = "bg-fill-accent";
      }
    }
    console.debug("[TEMPOC] redraw", elm.id, {
      utilization: val,
      elapsedPercent: percent.toFixed(2),
      diff: (val - percent).toFixed(2),
      dangerAt, warningAt,
      color: colorClass,
      resets_at: obj.resets_at,
    });
  } else {
    colorClass = "bg-fill-accent";
  }

  // Store desired color and enforce via observer
  if (elm.id === Day7ProgressElementId) {
    day7BarColor = colorClass;
    if (!day7BarObserver) {
      day7BarObserver = makeBarObserver(getOriginalBar, () => day7BarColor);
    }
  } else {
    hour5BarColor = colorClass;
    if (!hour5BarObserver) {
      hour5BarObserver = makeBarObserver(getOriginalBar, () => hour5BarColor);
    }
  }
  applyBarColor(getOriginalBar(), colorClass);

  return true;
}

function setupRefreshTimer() {
  if (refreshTimer) {
    clearInterval(refreshTimer);
    refreshTimer = null;
  }
  if (refreshInterval > 0) {
    refreshTimer = setInterval(() => {
      redraw(day7Elm, day7Obj, day7Danger, day7Warning, day7ColorEnabled);
      redraw(hour5Elm, hour5Obj, hour5Danger, hour5Warning, hour5ColorEnabled);
    }, refreshInterval * 60 * 1000);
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
      redraw(day7Elm, day7Obj, day7Danger, day7Warning, day7ColorEnabled);
      redraw(hour5Elm, hour5Obj, hour5Danger, hour5Warning, hour5ColorEnabled);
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

    if (day7) day7Obj = day7;
    console.debug(day7Obj);
    redraw(day7Elm, day7Obj, day7Danger, day7Warning, day7ColorEnabled);

    if (hour5) hour5Obj = hour5;
    console.debug(hour5Obj);
    redraw(hour5Elm, hour5Obj, hour5Danger, hour5Warning, hour5ColorEnabled);

  }).catch(err => {
    console.debug("[TEMPOC] failed to read", path, err);
  });
  return response;
};

function applySettings(settings) {
  const { showDay7, showHour5 } = settings;

  day7Danger        = settings.day7Danger        ?? 10;
  day7Warning       = settings.day7Warning       ?? 0;
  day7ColorEnabled  = settings.day7ColorEnabled  ?? true;
  if (!day7ColorEnabled) {
    day7BarColor = "bg-fill-accent";
    applyBarColor(originalBar(Day7ProgressElementId), "bg-fill-accent");
  }
  hour5Danger       = settings.hour5Danger       ?? 10;
  hour5Warning      = settings.hour5Warning      ?? 0;
  hour5ColorEnabled = settings.hour5ColorEnabled ?? true;
  if (!hour5ColorEnabled) {
    hour5BarColor = "bg-fill-accent";
    applyBarColor(originalBar(Hour5ProgressElementId), "bg-fill-accent");
  }
  showRemainDay7  = settings.showRemainDay7  ?? true;
  showRemainHour5 = settings.showRemainHour5 ?? false;
  decimalPlaces   = settings.decimalPlaces   ?? 2;
  durationStyle   = settings.durationStyle   ?? 'short';
  percentFormat   = settings.percentFormat   ?? '{}%';
  refreshInterval    = settings.refreshInterval    ?? 0;
  utilizationWarning = settings.utilizationWarning ?? 98;
  utilizationDanger  = settings.utilizationDanger  ?? 100;
  setupRefreshTimer();

  // React の再描画で行ごと差し替わると、挿入した行も一緒に消える。そのときは作り直す
  if (day7Elm && !day7Elm.isConnected) day7Elm = undefined;
  if (hour5Elm && !hour5Elm.isConnected) hour5Elm = undefined;

  if (showDay7) {
    if (!day7Elm) {
      createElement(Day7ProgressElementId).then((elm) => {
        day7Elm = elm;
        redraw(day7Elm, day7Obj, day7Danger, day7Warning, day7ColorEnabled);
      });
    } else {
      day7Elm.style.display = "";
      redraw(day7Elm, day7Obj, day7Danger, day7Warning, day7ColorEnabled);
    }
  } else if (day7Elm) {
    day7Elm.style.display = "none";
  }

  if (showHour5) {
    if (!hour5Elm) {
      createElement(Hour5ProgressElementId).then((elm) => {
        hour5Elm = elm;
        redraw(hour5Elm, hour5Obj, hour5Danger, hour5Warning, hour5ColorEnabled);
      });
    } else {
      hour5Elm.style.display = "";
      redraw(hour5Elm, hour5Obj, hour5Danger, hour5Warning, hour5ColorEnabled);
    }
  } else if (hour5Elm) {
    hour5Elm.style.display = "none";
  }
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

// SPA ナビゲーション検知: DOM 参照をリセットして bridge.js に再初期化を促す
function onNavigate() {
  day7Elm  = undefined;
  hour5Elm = undefined;
  if (day7BarObserver)  { day7BarObserver.disconnect();  day7BarObserver  = null; }
  if (hour5BarObserver) { hour5BarObserver.disconnect(); hour5BarObserver = null; }
  day7BarColor  = null;
  hour5BarColor = null;
  window.dispatchEvent(new CustomEvent("tempoc:navigate"));
}

const origPush    = history.pushState.bind(history);
const origReplace = history.replaceState.bind(history);
history.pushState    = (...a) => { origPush(...a);    onNavigate(); };
history.replaceState = (...a) => { origReplace(...a); onNavigate(); };
window.addEventListener("popstate", onNavigate);
window.addEventListener("hashchange", onNavigate);
