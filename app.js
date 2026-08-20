/* ============================================================
   活力天气 - 核心逻辑
   城市管理 / Open-Meteo 天气拉取 / 主题定制 / 本地缓存 / PWA
   ============================================================ */
"use strict";

/* ---------- 常量 ---------- */
const GEO_URL = "https://geocoding-api.open-meteo.com/v1/search?count=10&language=zh&format=json&name=";
const FORECAST_URL =
  "https://api.open-meteo.com/v1/forecast?current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m,is_day" +
  "&hourly=temperature_2m,weather_code,precipitation_probability" +
  "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset" +
  "&timezone=auto&forecast_days=7";
const REVERSE_GEO_URL = "https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=zh&latitude=";

const CACHE_TTL = 30 * 60 * 1000; // 天气缓存有效期 30 分钟

/* WMO 天气代码 -> [中文描述, emoji] */
const WMO = {
  0: ["晴", "☀️"], 1: ["大致晴朗", "🌤️"], 2: ["多云", "⛅"], 3: ["阴", "☁️"],
  45: ["雾", "🌫️"], 48: ["雾凇", "🌫️"],
  51: ["毛毛雨", "🌦️"], 53: ["毛毛雨", "🌦️"], 55: ["毛毛雨", "🌧️"],
  56: ["冻毛毛雨", "🌧️"], 57: ["冻毛毛雨", "🌧️"],
  61: ["小雨", "🌦️"], 63: ["中雨", "🌧️"], 65: ["大雨", "🌧️"],
  66: ["冻雨", "🌧️"], 67: ["冻雨", "🌧️"],
  71: ["小雪", "🌨️"], 73: ["中雪", "❄️"], 75: ["大雪", "❄️"],
  77: ["雪粒", "❄️"],
  80: ["阵雨", "🌦️"], 81: ["阵雨", "🌧️"], 82: ["强阵雨", "⛈️"],
  85: ["阵雪", "🌨️"], 86: ["强阵雪", "❄️"],
  95: ["雷雨", "⛈️"], 96: ["雷雨伴冰雹", "⛈️"], 99: ["雷雨伴冰雹", "⛈️"],
};
const NIGHT_CODES = { 0: 1 }; // 夜间晴朗换月亮

/* 演示城市（网络不可用时用于离线体验与联调） */
const DEMO_CITIES = [
  { id: "demo-beijing", name: "北京", lat: 39.9042, lon: 116.4074 },
  { id: "demo-shanghai", name: "上海", lat: 31.2304, lon: 121.4737 },
  { id: "demo-guangzhou", name: "广州", lat: 23.1291, lon: 113.2644 },
  { id: "demo-shenzhen", name: "深圳", lat: 22.5431, lon: 114.0579 },
  { id: "demo-hangzhou", name: "杭州", lat: 30.2741, lon: 120.1551 },
  { id: "demo-chengdu", name: "成都", lat: 30.5728, lon: 104.0668 },
  { id: "demo-wuhan", name: "武汉", lat: 30.5928, lon: 114.3055 },
  { id: "demo-xian", name: "西安", lat: 34.3416, lon: 108.9398 },
  { id: "demo-chongqing", name: "重庆", lat: 29.563, lon: 106.5516 },
  { id: "demo-nanjing", name: "南京", lat: 32.0603, lon: 118.7969 },
];
const DEMO_CODE_POOL = [0, 0, 1, 1, 2, 2, 3, 61, 80, 95];

/* 按城市 id 生成稳定的伪随机模拟天气（纬度越低基准温度越高） */
function makeDemoWeather(city) {
  let s = 0;
  for (const ch of city.id) s = (s * 31 + ch.codePointAt(0)) | 0;
  s = Math.abs(s) || 1;
  const rnd = () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
  const base = Math.round(30 - Math.abs(city.lat - 21) * 0.55 + (rnd() - 0.5) * 4);
  const now = new Date();
  const p2 = (n) => String(n).padStart(2, "0");
  const fmtHour = (t) => `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}T${p2(t.getHours())}:00`;
  const fmtDay = (t) => `${t.getFullYear()}-${p2(t.getMonth() + 1)}-${p2(t.getDate())}`;
  const pool = () => DEMO_CODE_POOL[Math.floor(rnd() * DEMO_CODE_POOL.length)];
  const isRainy = (code) => code >= 51;

  const hourly = { time: [], temperature_2m: [], weather_code: [], precipitation_probability: [] };
  for (let i = 0; i < 24; i++) {
    const t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), now.getHours() + i);
    const hour = t.getHours();
    const temp = base + Math.round(4 * Math.sin(((hour - 9) / 24) * 2 * Math.PI)) + (rnd() - 0.5) * 2;
    const code = pool();
    hourly.time.push(fmtHour(t));
    hourly.temperature_2m.push(temp);
    hourly.weather_code.push(code);
    hourly.precipitation_probability.push(isRainy(code) ? 35 + Math.round(rnd() * 55) : Math.round(rnd() * 20));
  }

  const daily = {
    time: [], weather_code: [], temperature_2m_max: [], temperature_2m_min: [],
    precipitation_probability_max: [], sunrise: [], sunset: [],
  };
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  for (let i = 0; i < 7; i++) {
    const t = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const off = (rnd() - 0.5) * 6;
    const code = pool();
    daily.time.push(fmtDay(t));
    daily.weather_code.push(code);
    daily.temperature_2m_max.push(base + off + 3);
    daily.temperature_2m_min.push(base + off - 4);
    daily.precipitation_probability_max.push(isRainy(code) ? 30 + Math.round(rnd() * 60) : Math.round(rnd() * 25));
    daily.sunrise.push(`${fmtDay(t)}T0${5 + Math.floor(rnd() * 2)}:1${Math.floor(rnd() * 6)}`);
    daily.sunset.push(`${fmtDay(t)}T1${8 + Math.floor(rnd() * 2)}:${Math.floor(rnd() * 6)}${Math.floor(rnd() * 9)}`);
  }

  const hourNow = now.getHours();
  const curTemp = base + Math.round(4 * Math.sin(((hourNow - 9) / 24) * 2 * Math.PI));
  const curCode = hourly.weather_code[0];
  return {
    current: {
      temperature_2m: curTemp,
      apparent_temperature: curTemp + 1,
      relative_humidity_2m: Math.round(45 + rnd() * 40),
      weather_code: curCode,
      wind_speed_10m: Math.round(5 + rnd() * 18),
      is_day: hourNow >= 6 && hourNow < 19 ? 1 : 0,
    },
    hourly,
    daily,
  };
}

/* 预设主题：活泼系 5 套 */
const THEMES = {
  candy:  { name: "糖果粉", bg1: "#ff9a9e", bg2: "#fecfef", accent: "#ff6b8a", accent2: "#ff8fab", card: "rgba(255,255,255,0.55)", text: "#5c3a4a" },
  aurora: { name: "极光青", bg1: "#0f4c5c", bg2: "#2dd4bf", accent: "#2dd4bf", accent2: "#67e8f9", card: "rgba(255,255,255,0.16)", text: "#eafff9" },
  sunset: { name: "日落橙", bg1: "#ff512f", bg2: "#f09819", accent: "#ffd166", accent2: "#ff9f1c", card: "rgba(255,255,255,0.38)", text: "#4a2c17" },
  mint:   { name: "薄荷绿", bg1: "#11998e", bg2: "#a8e063", accent: "#0f9b8e", accent2: "#6bcb77", card: "rgba(255,255,255,0.5)", text: "#1d3a2f" },
  galaxy: { name: "星空紫", bg1: "#1a1a40", bg2: "#7b2ff7", accent: "#a78bfa", accent2: "#e879f9", card: "rgba(255,255,255,0.14)", text: "#f3e8ff" },
};

/* ---------- 状态 ---------- */
const state = {
  cities: [],          // [{id, name, lat, lon, country, admin1}]
  currentCityId: null,
  theme: { preset: "candy", custom: null, dark: false },
};

/* ---------- 工具函数 ---------- */
const $ = (id) => document.getElementById(id);

function saveJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 存储满或不可用时忽略 */ }
}
function loadJson(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch (e) { return null; }
}

function hexToRgba(hex, alpha) {
  if (!hex || !hex.startsWith("#")) return hex;
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}
function mixHex(hex, target, ratio) {
  const n = parseInt(hex.slice(1), 16);
  const t = parseInt(target.slice(1), 16);
  const r = Math.round(((n >> 16) & 255) * (1 - ratio) + ((t >> 16) & 255) * ratio);
  const g = Math.round(((n >> 8) & 255) * (1 - ratio) + ((t >> 8) & 255) * ratio);
  const b = Math.round((n & 255) * (1 - ratio) + (t & 255) * ratio);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}
const darken = (hex, r) => mixHex(hex, "#000000", r);

function fetchWithTimeout(url, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer));
}

function wmoInfo(code, isDay = true) {
  const info = WMO[code] || ["未知", "🌡️"];
  if (NIGHT_CODES[code] && !isDay) return ["晴（夜间）", "🌙"];
  return info;
}

let toastTimer = null;
function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
}

/* ---------- 主题系统 ---------- */
function saveTheme() { saveJson("weather_theme", state.theme); }
function loadTheme() {
  const t = loadJson("weather_theme");
  if (t) state.theme = { preset: THEMES[t.preset] ? t.preset : "candy", custom: t.custom || null, dark: !!t.dark };
}

function applyTheme() {
  const t = state.theme;
  const preset = THEMES[t.preset] || THEMES.candy;
  const v = { ...preset };
  if (t.custom) {
    // 未自定义的字段回退到预设值（避免 undefined 覆盖）
    v.bg1 = t.custom.bg1 || v.bg1;
    v.bg2 = t.custom.bg2 || v.bg2;
    v.accent = t.custom.accent || v.accent;
    v.card = hexToRgba(t.custom.card || "#ffffff", 0.72);
  }
  if (t.dark) {
    v.bg1 = darken(v.bg1, 0.68);
    v.bg2 = darken(v.bg2, 0.68);
    v.card = "rgba(0,0,0,0.26)";
    v.text = "#f5f5f7";
  }
  const s = document.body.style;
  s.setProperty("--bg1", v.bg1);
  s.setProperty("--bg2", v.bg2);
  s.setProperty("--accent", v.accent);
  s.setProperty("--accent2", v.accent2);
  s.setProperty("--card", v.card);
  s.setProperty("--text", v.text);
  s.setProperty("--text-dim", hexToRgba(v.text, 0.62));
  document.body.dataset.theme = t.preset;
  document.body.dataset.dark = t.dark ? "1" : "0";
  const meta = $("metaTheme");
  if (meta) meta.content = t.dark ? darken(v.accent, 0.45) : v.accent;
}

function renderThemeGrid() {
  const grid = $("themeGrid");
  grid.innerHTML = "";
  for (const key of Object.keys(THEMES)) {
    const t = THEMES[key];
    const btn = document.createElement("button");
    btn.className = "theme-card" + (state.theme.preset === key ? " active" : "");
    btn.innerHTML =
      `<span class="swatch" style="background:linear-gradient(135deg,${t.bg1},${t.bg2})"></span>` +
      `<span class="t-name">${t.name}</span>`;
    btn.addEventListener("click", () => {
      state.theme.preset = key;
      state.theme.custom = null;
      applyTheme(); saveTheme(); renderThemeGrid(); syncColorInputs();
    });
    grid.appendChild(btn);
  }
}

function syncColorInputs() {
  const t = state.theme;
  const preset = THEMES[t.preset] || THEMES.candy;
  const c = t.custom || {};
  $("colorBg1").value = c.bg1 || preset.bg1;
  $("colorBg2").value = c.bg2 || preset.bg2;
  $("colorAccent").value = c.accent || preset.accent;
  $("colorCard").value = c.card || "#ffffff";
  $("darkToggle").checked = t.dark;
}

function bindColorInputs() {
  const mapping = { colorBg1: "bg1", colorBg2: "bg2", colorAccent: "accent", colorCard: "card" };
  for (const [inputId, key] of Object.entries(mapping)) {
    $(inputId).addEventListener("input", (e) => {
      state.theme.custom = state.theme.custom || {};
      state.theme.custom[key] = e.target.value;
      applyTheme(); saveTheme(); renderThemeGrid();
    });
  }
  $("darkToggle").addEventListener("change", (e) => {
    state.theme.dark = e.target.checked;
    applyTheme(); saveTheme();
  });
}

/* ---------- 城市管理 ---------- */
function saveCities() { saveJson("weather_cities", state.cities); }

function loadCities() {
  const list = loadJson("weather_cities");
  state.cities = Array.isArray(list) ? list : [];
  const cur = loadJson("weather_current");
  if (cur && state.cities.some((c) => c.id === cur)) state.currentCityId = cur;
}

function renderCityBar() {
  const bar = $("cityBar");
  bar.innerHTML = "";
  for (const city of state.cities) {
    const pill = document.createElement("button");
    pill.className = "city-pill" + (city.id === state.currentCityId ? " active" : "");
    pill.textContent = city.name;
    pill.addEventListener("click", () => switchCity(city.id));
    bar.appendChild(pill);
  }
}

function renderCityManage() {
  const list = $("cityManage");
  list.innerHTML = "";
  state.cities.forEach((city, idx) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "cm-name" + (city.id === state.currentCityId ? " active" : "");
    name.textContent = city.name;
    li.appendChild(name);
    const btnUp = document.createElement("button");
    btnUp.className = "cm-btn";
    btnUp.textContent = "↑";
    btnUp.title = "上移";
    btnUp.disabled = idx === 0;
    btnUp.addEventListener("click", () => moveCity(idx, -1));
    const btnDown = document.createElement("button");
    btnDown.className = "cm-btn";
    btnDown.textContent = "↓";
    btnDown.title = "下移";
    btnDown.disabled = idx === state.cities.length - 1;
    btnDown.addEventListener("click", () => moveCity(idx, 1));
    const btnDel = document.createElement("button");
    btnDel.className = "cm-btn del";
    btnDel.textContent = "✕";
    btnDel.title = "删除";
    btnDel.addEventListener("click", () => removeCity(city.id));
    li.append(btnUp, btnDown, btnDel);
    list.appendChild(li);
  });
}

function showEmpty() {
  $("emptyState").classList.remove("hidden");
  $("weatherView").classList.add("hidden");
}
function showWeather() {
  $("emptyState").classList.add("hidden");
  $("weatherView").classList.remove("hidden");
}

function switchCity(id) {
  if (!state.cities.some((c) => c.id === id)) return;
  state.currentCityId = id;
  saveJson("weather_current", id);
  renderCityBar();
  renderCityManage();
  const city = state.cities.find((c) => c.id === id);
  showWeather();
  $("cityName").textContent = city.name;
  $("updatedAt").textContent = "加载中…";
  fetchWeather(city).catch(() => {});
}

function addCity(city) {
  if (state.cities.some((c) => c.id === city.id)) {
    toast(`「${city.name}」已在列表中`);
    return false;
  }
  state.cities.push(city);
  saveCities();
  renderCityBar();
  renderCityManage();
  switchCity(city.id);
  toast(`已添加「${city.name}」`);
  return true;
}

function removeCity(id) {
  const idx = state.cities.findIndex((c) => c.id === id);
  if (idx === -1) return;
  state.cities.splice(idx, 1);
  if (state.currentCityId === id) {
    state.currentCityId = state.cities.length ? state.cities[Math.min(idx, state.cities.length - 1)].id : null;
  }
  saveCities();
  renderCityBar();
  renderCityManage();
  if (!state.cities.length) {
    state.currentCityId = null;
    showEmpty();
    $("cityName").textContent = "--";
  } else {
    switchCity(state.currentCityId);
  }
}

function moveCity(idx, dir) {
  const target = idx + dir;
  if (target < 0 || target >= state.cities.length) return;
  [state.cities[idx], state.cities[target]] = [state.cities[target], state.cities[idx]];
  saveCities();
  renderCityBar();
  renderCityManage();
}

/* ---------- 城市搜索 ---------- */
let searchTimer = null;
function bindSearch() {
  $("searchInput").addEventListener("input", (e) => {
    clearTimeout(searchTimer);
    const q = e.target.value.trim();
    if (!q) {
      $("searchResults").innerHTML = '<li class="search-hint">输入关键词搜索城市</li>';
      return;
    }
    searchTimer = setTimeout(() => searchCities(q), 300);
  });
}

async function searchCities(q) {
  const box = $("searchResults");
  box.innerHTML = '<li class="search-hint">搜索中…</li>';
  try {
    const res = await fetchWithTimeout(GEO_URL + encodeURIComponent(q));
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    const results = (data.results || []).slice(0, 10);
    if (!results.length) {
      box.innerHTML = '<li class="search-error">未找到相关城市，试试别的关键词</li>';
      return;
    }
    box.innerHTML = "";
    for (const r of results) {
      const li = document.createElement("li");
      const region = [r.admin1, r.country].filter(Boolean).join("，");
      li.innerHTML = `${escapeHtml(r.name)} <small>${escapeHtml(region)}</small>`;
      li.addEventListener("click", () => {
        const ok = addCity({
          id: String(r.id),
          name: r.name,
          lat: r.latitude,
          lon: r.longitude,
          country: r.country || "",
          admin1: r.admin1 || "",
        });
        if (ok) closeOverlay("searchOverlay");
      });
      box.appendChild(li);
    }
  } catch (err) {
    // 网络不可用时回退到内置演示城市，保证离线可体验
    const hits = DEMO_CITIES.filter((c) => c.name.includes(q));
    if (hits.length) {
      box.innerHTML = "";
      for (const c of hits) {
        const li = document.createElement("li");
        li.innerHTML = `${escapeHtml(c.name)} <small>演示城市（离线可用）</small>`;
        li.addEventListener("click", () => {
          const ok = addCity({ id: c.id, name: c.name, lat: c.lat, lon: c.lon, country: "", admin1: "" });
          if (ok) closeOverlay("searchOverlay");
        });
        box.appendChild(li);
      }
    } else {
      box.innerHTML = '<li class="search-error">网络不可用，试试内置演示城市（北京/上海/广州等）</li>';
    }
  }
}

function escapeHtml(s) {
  const div = document.createElement("div");
  div.textContent = String(s);
  return div.innerHTML;
}

/* ---------- 定位 ---------- */
function locate() {
  if (!navigator.geolocation) {
    toast("当前浏览器不支持定位");
    return;
  }
  toast("正在定位…");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude, longitude } = pos.coords;
      let name = "我的位置";
      try {
        const res = await fetchWithTimeout(
          `${REVERSE_GEO_URL}${latitude}&longitude=${longitude}`
        );
        if (res.ok) {
          const info = await res.json();
          name = info.city || info.locality || info.principalSubdivision || name;
        }
      } catch (e) { /* 反向地理编码失败时用默认名 */ }
      addCity({
        id: `loc_${latitude.toFixed(3)}_${longitude.toFixed(3)}`,
        name,
        lat: latitude,
        lon: longitude,
        country: "",
        admin1: "",
      });
    },
    (err) => {
      toast("定位失败：需通过 HTTPS 或本地服务器访问");
    },
    { timeout: 10000, maximumAge: 600000 }
  );
}

/* ---------- 天气拉取与渲染 ---------- */
async function fetchWeather(city, force = false) {
  const cacheKey = "weather_cache_" + city.id;
  const cached = loadJson(cacheKey);
  if (!force && cached && Date.now() - cached.ts < CACHE_TTL) {
    renderWeather(cached.data);
    return;
  }
  const url = `${FORECAST_URL}&latitude=${city.lat}&longitude=${city.lon}`;
  try {
    const res = await fetchWithTimeout(url);
    if (!res.ok) throw new Error("HTTP " + res.status);
    const data = await res.json();
    saveJson(cacheKey, { ts: Date.now(), data });
    renderWeather(data);
  } catch (err) {
    if (cached) {
      renderWeather(cached.data);
      toast("网络异常，显示缓存数据");
    } else {
      renderWeather(makeDemoWeather(city), true);
      toast("无法连接天气服务，已加载演示数据");
    }
    throw err;
  }
}

function renderWeather(data, isDemo = false) {
  const cur = data.current || {};
  const daily = data.daily || {};
  const [desc, emoji] = wmoInfo(cur.weather_code, cur.is_day !== 0);
  $("curDesc").textContent = desc;
  $("curEmoji").textContent = emoji;
  $("curTemp").textContent = `${Math.round(cur.temperature_2m)}°`;
  $("curFeels").textContent = `${Math.round(cur.apparent_temperature)}°`;
  $("curHumidity").textContent = `${Math.round(cur.relative_humidity_2m)}%`;
  $("curWind").textContent = `${Math.round(cur.wind_speed_10m)} km/h`;
  if (daily.sunrise && daily.sunrise[0]) {
    $("sunrise").textContent = daily.sunrise[0].slice(11, 16);
    $("sunset").textContent = daily.sunset[0].slice(11, 16);
  }
  if (isDemo) {
    $("updatedAt").textContent = "演示数据 · 网络不可用";
  } else {
    const now = new Date();
    $("updatedAt").textContent = `更新于 ${now.getHours().toString().padStart(2, "0")}:${now.getMinutes().toString().padStart(2, "0")}`;
  }
  renderHourly(data.hourly || {});
  renderDaily(daily);
}

function renderHourly(hourly) {
  const box = $("hourlyScroll");
  box.innerHTML = "";
  const times = hourly.time || [];
  const startIdx = Math.min(Math.max(new Date().getHours(), 0), Math.max(times.length - 24, 0));
  const endIdx = Math.min(startIdx + 24, times.length);
  for (let i = startIdx; i < endIdx; i++) {
    const [d, e] = wmoInfo(hourly.weather_code[i], true);
    const item = document.createElement("div");
    item.className = "hour-item" + (i === startIdx ? " now" : "");
    const rain = hourly.precipitation_probability[i];
    item.innerHTML =
      `<div class="h-time">${times[i].slice(11, 16)}</div>` +
      `<span class="h-emoji">${e}</span>` +
      `<div class="h-temp">${Math.round(hourly.temperature_2m[i])}°</div>` +
      (rain != null ? `<div class="h-rain">💧${Math.round(rain)}%</div>` : "");
    box.appendChild(item);
  }
}

function renderDaily(daily) {
  const list = $("dailyList");
  list.innerHTML = "";
  const times = daily.time || [];
  for (let i = 0; i < times.length; i++) {
    const [d, e] = wmoInfo(daily.weather_code[i], true);
    const li = document.createElement("li");
    li.className = "daily-row";
    const rain = daily.precipitation_probability_max[i];
    li.innerHTML =
      `<span class="d-day${i === 0 ? " today" : ""}">${dayLabel(times[i], i)}</span>` +
      `<span class="d-emoji">${e}</span>` +
      `<span class="d-rain">${rain != null ? "💧 " + Math.round(rain) + "%" : ""}</span>` +
      `<span class="d-temps"><span class="d-max">${Math.round(daily.temperature_2m_max[i])}°</span>` +
      `<span class="d-min">${Math.round(daily.temperature_2m_min[i])}°</span></span>`;
    list.appendChild(li);
  }
}

function dayLabel(dateStr, idx) {
  if (idx === 0) return "今天";
  if (idx === 1) return "明天";
  return "周" + "日一二三四五六"[new Date(dateStr + "T00:00:00").getDay()];
}

/* ---------- 弹层 ---------- */
function openOverlay(id) {
  $(id).classList.remove("hidden");
  if (id === "settingsOverlay") {
    renderThemeGrid();
    syncColorInputs();
    renderCityManage();
  }
  if (id === "searchOverlay") {
    setTimeout(() => $("searchInput").focus(), 80);
  }
}
function closeOverlay(id) {
  $(id).classList.add("hidden");
}

/* ---------- 事件绑定 ---------- */
function bindEvents() {
  $("btnSearch").addEventListener("click", () => openOverlay("searchOverlay"));
  $("btnEmptySearch").addEventListener("click", () => openOverlay("searchOverlay"));
  $("btnSettings").addEventListener("click", () => openOverlay("settingsOverlay"));
  $("btnEmptyLocate").addEventListener("click", locate);
  $("btnManageAdd").addEventListener("click", () => {
    closeOverlay("settingsOverlay");
    openOverlay("searchOverlay");
  });
  $("btnRefresh").addEventListener("click", () => {
    if (!state.currentCityId) return;
    const btn = $("btnRefresh");
    btn.classList.add("spinning");
    const city = state.cities.find((c) => c.id === state.currentCityId);
    fetchWeather(city, true)
      .then(() => toast("已刷新"))
      .catch(() => {})
      .finally(() => btn.classList.remove("spinning"));
  });
  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => closeOverlay(btn.dataset.close));
  });
  document.querySelectorAll(".overlay").forEach((ov) => {
    ov.addEventListener("click", (e) => {
      if (e.target === ov) ov.classList.add("hidden");
    });
  });
}

/* ---------- PWA ---------- */
function registerSW() {
  if (location.protocol === "file:") {
    console.warn("file 协议下无法注册 Service Worker，请用本地服务器打开");
    return;
  }
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

/* ---------- 启动 ---------- */
function init() {
  loadTheme();
  applyTheme();
  loadCities();
  bindEvents();
  bindColorInputs();
  bindSearch();
  registerSW();
  renderThemeGrid();
  if (state.cities.length) {
    if (!state.currentCityId) state.currentCityId = state.cities[0].id;
    renderCityBar();
    renderCityManage();
    switchCity(state.currentCityId);
  } else {
    showEmpty();
  }
}

document.addEventListener("DOMContentLoaded", init);
