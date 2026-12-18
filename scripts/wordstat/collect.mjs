#!/usr/bin/env node
/**
 * Минимальный сборщик частот из Яндекс Вордстат.
 * Требуется вход в Яндекс (сессия хранится в профиле браузера).
 *
 * Использует внутренний API getTable с той же страницы (same-origin + cookies).
 */

import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ORIGIN = "https://wordstat.yandex.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

function getTableUrl(origin) {
  return `${origin.replace(/\/$/, "")}/wordstat/api/getTable`;
}

function wordstatHeaders(origin) {
  const base = origin.replace(/\/$/, "");
  return {
    accept: "application/json",
    "content-type": "application/json",
    referer: `${base}/`,
    origin: base,
    "user-agent": USER_AGENT,
  };
}

function fallbackOrigins(requestedOrigin) {
  const requested = requestedOrigin.replace(/\/$/, "");
  return [
    ...new Set([
      requested,
      "https://wordstat.yandex.com",
      "https://wordstat.yandex.ru",
      "https://wordstat.yandex.by",
    ]),
  ];
}

function dbnameForOrigin(origin) {
  try {
    return new URL(origin).hostname.endsWith(".by") ? "bel" : "rus";
  } catch {
    return "rus";
  }
}

function isWordstatUrl(pageUrl) {
  try {
    const host = new URL(pageUrl).hostname;
    return (
      host === "wordstat.yandex.ru" ||
      host === "wordstat.yandex.by" ||
      host === "wordstat.yandex.com"
    );
  } catch {
    return false;
  }
}

/** Домен в CLI (.by) и в браузере (.ru) часто расходятся — API вызываем по фактическому URL вкладки. */
function originFromPage(pageUrl, requestedOrigin) {
  if (isWordstatUrl(pageUrl)) {
    const u = new URL(pageUrl);
    return `${u.protocol}//${u.host}`;
  }
  return requestedOrigin.replace(/\/$/, "");
}

const REQUEST_TIMEOUT_MS = 25_000;

function hasTablePayload(data) {
  if (!data || typeof data !== "object") return false;
  if (data.error && !data.table && !data.tableData) return false;
  return (
    data.totalValue != null ||
    data.table != null ||
    data.tableData != null ||
    data?.table?.tableData != null
  );
}

function summarizeApiResult(res) {
  if (!res) return "нет ответа";
  if (res.ok && hasTablePayload(res.data)) {
    return `ok, показов: ${res.data.totalValue ?? "—"}`;
  }
  const bits = [];
  if (res.status) bits.push(`HTTP ${res.status}`);
  if (res.error) bits.push(res.error);
  if (res.data?.error) bits.push(String(res.data.error));
  if (res.data && typeof res.data === "object") {
    bits.push(`поля: ${Object.keys(res.data).slice(0, 8).join(",")}`);
  }
  if (typeof res.raw === "string" && res.raw.startsWith("<")) {
    bits.push("ответ HTML (капча или редирект?)");
  } else if (res.raw) {
    bits.push(String(res.raw).slice(0, 100));
  }
  return bits.join(" · ") || "неизвестная ошибка";
}

/** getTable не принимает startDate/endDate (они только у getGraph). */
function buildTableBody({ origin, regions, searchValue, dbname }) {
  return {
    currentDevice: "desktop,phone,tablet",
    dbname: dbname ?? dbnameForOrigin(origin),
    filters: { region: String(regions), tableType: "popular" },
    searchValue,
  };
}

async function probeTableApi(context, page, origin, regions, { verbose = true } = {}) {
  const host = new URL(origin).hostname;
  const candidates =
    host === "wordstat.yandex.ru" || host === "wordstat.yandex.com"
      ? ["rus", "bel"]
      : host === "wordstat.yandex.by"
        ? ["bel", "rus"]
        : [dbnameForOrigin(origin), "rus", "bel"];
  const unique = [...new Set(candidates)];

  let last = null;
  for (const dbname of unique) {
    const body = buildTableBody({
      origin,
      regions,
      searchValue: "тест",
      dbname,
    });
    const res = await fetchGetTable(context, page, origin, body);
    last = { res, dbname };
    if (verbose) {
      console.log(`  API dbname=${dbname}: ${summarizeApiResult(res)}`);
    }
    if (res.ok && hasTablePayload(res.data)) {
      return last;
    }
  }
  return last;
}

function shortUrl(url, max = 72) {
  if (url.length <= max) return url;
  return `${url.slice(0, max - 1)}…`;
}

let lastStatusLogAt = 0;
function logStatus(message) {
  const now = Date.now();
  if (now - lastStatusLogAt < 12_000) return;
  lastStatusLogAt = now;
  console.log(message);
}

function usage() {
  console.log(`
Сбор статистики Вордстат → CSV

  node collect.mjs [опции]

Опции:
  --queries <file>    Файл со списком фраз (по умолчанию: queries.txt)
  --regions <ids>     ID регионов через запятую (по умолчанию: 149 — Минск)
  --out <file>        CSV-файл (по умолчанию: wordstat-results.csv)
  --profile <dir>     Профиль Chromium с сессией Яндекса (по умолчанию: .wordstat-profile)
  --mode <summary|full>  summary: одна строка на запрос; full: популярные + ассоциации
  --delay <ms>        Пауза между запросами (по умолчанию: ui=2000, api=400)
  --headless          Без окна браузера (нужна уже сохранённая сессия)
  --origin <url>      База Вордстата (по умолчанию: https://wordstat.yandex.com)
  --strategy <ui|api> ui — клики в поиск и чтение таблиц с экрана (по умолчанию); api — прямой getTable
  --limit <n>         Взять только первые n фраз (для теста: --limit 2)

Пример:
  node collect.mjs --queries queries.txt --regions 157,29630,149 --out out.csv
`);
}

function parseArgs(argv) {
  const opts = {
    queries: path.join(__dirname, "queries.txt"),
    regions: "149",
    out: path.join(__dirname, "wordstat-results.csv"),
    profile: path.join(__dirname, ".wordstat-profile"),
    mode: "summary",
    delay: null,
    headless: false,
    origin: process.env.WORDSTAT_ORIGIN || DEFAULT_ORIGIN,
    strategy: "ui",
    limit: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") {
      usage();
      process.exit(0);
    }
    if (a === "--headless") {
      opts.headless = true;
      continue;
    }
    const next = argv[i + 1];
    const take = (key) => {
      if (!next || next.startsWith("--")) {
        console.error(`Нужно значение для ${a}`);
        process.exit(1);
      }
      opts[key] = next;
      i++;
    };
    if (a === "--queries") take("queries");
    else if (a === "--regions") take("regions");
    else if (a === "--out") take("out");
    else if (a === "--profile") take("profile");
    else if (a === "--mode") take("mode");
    else if (a === "--delay") opts.delay = Number(next) || 400, i++;
    else if (a === "--origin") take("origin");
    else if (a === "--strategy") take("strategy");
    else if (a === "--limit") {
      opts.limit = Number(next);
      if (!Number.isFinite(opts.limit) || opts.limit < 1) {
        console.error("--limit должно быть числом ≥ 1");
        process.exit(1);
      }
      i++;
    }
  }

  if (!["ui", "api"].includes(opts.strategy)) {
    console.error("--strategy должен быть ui или api");
    process.exit(1);
  }

  if (opts.delay == null) {
    opts.delay = opts.strategy === "ui" ? 800 : 400;
  }

  if (!["summary", "full"].includes(opts.mode)) {
    console.error("--mode должен быть summary или full");
    process.exit(1);
  }

  return opts;
}

/** @returns {{ query: string, group: string }[]} */
function readQueries(filePath) {
  const text = fs.readFileSync(filePath, "utf8");
  const items = [];
  let group = "";
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith("#")) {
      group = trimmed.replace(/^#\s*/, "");
      continue;
    }
    items.push({ query: trimmed, group });
  }
  return items;
}

function csvEscape(value) {
  const s = value == null ? "" : String(value);
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function rowsToCsv(rows, headers) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(headers.map((h) => csvEscape(row[h])).join(","));
  }
  return lines.join("\n") + "\n";
}

async function fetchGetTableFromPage(page, origin, body) {
  const apiUrl = getTableUrl(origin);
  return page.evaluate(
    async ({ url, payload }) => {
    try {
      const r = await fetch(url, {
        method: "POST",
        credentials: "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify(payload),
      });
      const text = await r.text();
      let json;
      try {
        json = JSON.parse(text);
      } catch {
        return { ok: false, status: r.status, error: "invalid_json", raw: text.slice(0, 300) };
      }
      if (!r.ok) {
        return { ok: false, status: r.status, error: json?.error || "http_error", raw: json };
      }
      return { ok: true, data: json };
    } catch (e) {
      return { ok: false, status: 0, error: e?.message || "fetch_failed" };
    }
  },
    { url: apiUrl, payload: body }
  );
}

async function fetchGetTableFromRequest(context, origin, body) {
  const getTable = getTableUrl(origin);
  const headers = wordstatHeaders(origin);
  const response = await context.request.post(getTable, {
    data: body,
    headers,
    timeout: REQUEST_TIMEOUT_MS,
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, status: response.status(), error: "invalid_json", raw: text.slice(0, 300) };
  }
  if (!response.ok()) {
    return { ok: false, status: response.status(), error: json?.error || "http_error", raw: json };
  }
  return { ok: true, data: json };
}

/** Сначала fetch из вкладки (куки), затем HTTP-клиент Playwright. */
async function fetchGetTable(context, page, origin, body) {
  if (!isWordstatUrl(page.url())) {
    return {
      ok: false,
      status: 0,
      error: "not_on_wordstat",
      hint: "open_wordstat",
    };
  }

  const fromPage = await fetchGetTableFromPage(page, origin, body);
  if (fromPage.ok && hasTablePayload(fromPage.data)) {
    return fromPage;
  }

  try {
    const fromRequest = await fetchGetTableFromRequest(context, origin, body);
    if (fromRequest.ok && hasTablePayload(fromRequest.data)) {
      return fromRequest;
    }
    return fromRequest.ok ? fromRequest : fromPage;
  } catch (err) {
    return { ...fromPage, fallbackError: err.message };
  }
}

function isYandexAuthPage(url) {
  try {
    const host = new URL(url).hostname;
    return (
      host.includes("passport.yandex") ||
      host.includes("oauth.yandex") ||
      host === "id.yandex.ru" ||
      host === "id.yandex.by"
    );
  } catch {
    return false;
  }
}

async function openWordstat(page, origin) {
  const base = origin.replace(/\/$/, "");
  console.log("Открываю Вордстат в браузере…");
  await page.goto(base, { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForTimeout(1500);
  console.log(`Вкладка: ${shortUrl(page.url())}`);
}

async function tryProbeOnOrigins(context, page, origins, regions) {
  for (const tryOrigin of origins) {
    await openWordstat(page, tryOrigin);
    const effectiveOrigin = originFromPage(page.url(), tryOrigin);
    if (!isWordstatUrl(page.url())) {
      continue;
    }
    if (effectiveOrigin !== tryOrigin.replace(/\/$/, "")) {
      console.log(`Открыт хост: ${effectiveOrigin}`);
    }
    console.log(`Проверяю API на ${effectiveOrigin}…`);
    const probed = await probeTableApi(context, page, effectiveOrigin, regions);
    const res = probed?.res;
    if (res?.ok && hasTablePayload(res.data)) {
      return { origin: effectiveOrigin, dbname: probed.dbname };
    }
    if (res?.status === 404 || res?.error === "invalid_json") {
      console.log(`  ${effectiveOrigin}: нет getTable (404/HTML) — следующий домен…`);
    }
  }
  return null;
}

async function ensureLoggedIn(context, page, requestedOrigin, regions, loginTimeoutMs = 600_000) {
  const requested = requestedOrigin.replace(/\/$/, "");
  const originsToTry = fallbackOrigins(requested);

  let session = await tryProbeOnOrigins(context, page, originsToTry, regions);
  if (session) {
    console.log(`Сессия активна (${session.origin}, dbname=${session.dbname}), начинаю сбор.`);
    return session;
  }

  const start = Date.now();
  let loggedNetworkHint = false;
  let loggedLoginHint = false;
  let offSiteTicks = 0;

  let effectiveOrigin = originFromPage(page.url(), requestedOrigin);

  while (Date.now() - start < loginTimeoutMs) {
    const url = page.url();
    effectiveOrigin = originFromPage(url, requestedOrigin);
    const elapsed = Math.round((Date.now() - start) / 1000);

    // На форме входа ничего не перезагружаем — даём спокойно ввести логин и 2FA.
    if (isYandexAuthPage(url)) {
      if (!loggedLoginHint) {
        console.log(
          "Страница входа Яндекса — введите логин/пароль. Вкладку не перезагружаем."
        );
        loggedLoginHint = true;
      } else {
        logStatus(`… вход (${elapsed} с), ждём завершения авторизации`);
      }
      await page.waitForTimeout(10_000);
      continue;
    }

    if (!isWordstatUrl(url)) {
      offSiteTicks++;
      logStatus(`… не Вордстат (${elapsed} с): ${shortUrl(url)}`);
      if (offSiteTicks >= 8 && !isYandexAuthPage(url)) {
        console.log("Долго не на Вордстате — открываю главную ещё раз (passport не трогаем).");
        await openWordstat(page, requestedOrigin);
        effectiveOrigin = originFromPage(page.url(), requestedOrigin);
        offSiteTicks = 0;
      }
      await page.waitForTimeout(3000);
      continue;
    }
    offSiteTicks = 0;

    console.log(`Проверяю API (${elapsed} с, ${effectiveOrigin})…`);
    const probed = await probeTableApi(context, page, effectiveOrigin, regions);
    const res = probed?.res;
    if (res?.ok && hasTablePayload(res.data)) {
      console.log(`Сессия активна (${effectiveOrigin}, dbname=${probed.dbname}), начинаю сбор.`);
      return { origin: effectiveOrigin, dbname: probed.dbname };
    }
    if (res?.status === 404) {
      console.log("  Подсказка: войдите на https://wordstat.yandex.com в этом окне Chromium — API на .ru иногда отдаёт 404.");
    }
    if (res && !hasTablePayload(res.data)) {
      console.log(
        "Вордстат открыт, но API не отдал статистику. Убедитесь, что вы вошли в Яндекс в ЭТОМ окне Chromium (не в обычном браузере), нет капчи, вручную введите «тест» в поиск на сайте."
      );
    }

    if (isYandexAuthPage(page.url())) {
      continue;
    }

    if (!res?.ok) {
      if (!loggedNetworkHint && (res.hint === "open_wordstat" || res.error?.includes("fetch"))) {
        console.log(
          `API недоступен (${res.error}). Если вы в Беларуси: --origin https://wordstat.yandex.by`
        );
        loggedNetworkHint = true;
      } else if (!loggedNetworkHint && res.status === 0) {
        console.log(`Сеть: ${res.error}. Откройте ${effectiveOrigin} вручную в этом же окне.`);
        loggedNetworkHint = true;
      } else {
        logStatus(
          `… API пока не отвечает (${res.status || "—"}: ${res.error || res.data?.error || "нет данных"})`
        );
      }
    } else if (!hasTablePayload(res.data)) {
      logStatus(
        `… ответ без статистики${res.data?.error ? ` (${res.data.error})` : ""} — возможно, нужен вход в интерфейсе`
      );
    }

    await page.waitForTimeout(8000);
  }
  throw new Error(
    `Не удалось получить доступ к Вордстату (${effectiveOrigin}). Войдите в Яндекс в окне Playwright.`
  );
}

async function findSearchInput(page) {
  const locators = [
    page.getByRole("textbox").first(),
    page.locator('[placeholder*="запрос" i], [placeholder*="слов" i], [placeholder*="фраз" i]').first(),
    page.locator('input[type="text"]:visible').first(),
    page.locator('[class*="Textinput"] input:visible').first(),
    page.locator('[class*="search"] input:visible').first(),
    page.locator("input:visible").first(),
  ];
  for (const loc of locators) {
    try {
      if ((await loc.count()) > 0 && (await loc.isVisible())) {
        return loc;
      }
    } catch {
      /* next */
    }
  }
  return null;
}

async function scrapeWordstatDom(page) {
  await page
    .locator("tr.StarTable-Row .StarTable-Cell_name_value")
    .first()
    .waitFor({ state: "visible", timeout: 12_000 })
    .catch(() => {});

  return page.evaluate(() => {
    const cleanShows = (s) => String(s ?? "").replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");

    /** Вордстат: StarTable-Cell_name_value = число, StarTable-Cell_name_text = фраза */
    const rowsFromStarRoot = (root) => {
      const out = [];
      for (const tr of root.querySelectorAll("tr.StarTable-Row")) {
        const textCell = tr.querySelector(
          ".StarTable-Cell_name_text, .StarTable-Cell_type_text"
        );
        const valueCell = tr.querySelector(
          ".StarTable-Cell_name_value, .StarTable-Cell_type_value"
        );
        const phrase = (textCell?.textContent || "").trim();
        const shows = cleanShows(valueCell?.textContent);
        if (phrase && shows && /^\d/.test(shows)) {
          out.push({ phrase, shows });
        }
      }
      return out;
    };

    const bodies = [...document.querySelectorAll("tbody.StarTable-Body")];
    let popular = [];
    let associations = [];
    if (bodies.length >= 2) {
      popular = rowsFromStarRoot(bodies[0]);
      associations = rowsFromStarRoot(bodies[1]);
    } else if (bodies.length === 1) {
      popular = rowsFromStarRoot(bodies[0]);
    } else {
      popular = rowsFromStarRoot(document);
    }

    const totalValue = popular[0]?.shows ?? null;

    return { totalValue, popular, associations };
  });
}

function domResultToJson(scraped) {
  return {
    totalValue: scraped.totalValue,
    table: {
      tableData: {
        popular: (scraped.popular || []).map((r) => ({ text: r.phrase, value: r.shows })),
        associations: (scraped.associations || []).map((r) => ({
          text: r.phrase,
          value: r.shows,
        })),
      },
    },
  };
}

function isGetTableResponse(response) {
  const req = response.request();
  return (
    req.method() === "POST" &&
    response.url().includes("/wordstat/api/getTable") &&
    response.status() === 200
  );
}

const UI_NETWORK_WAIT_MS = 6_000;

function regionsInUrl(pageUrl, regions) {
  try {
    return new URL(pageUrl).searchParams.get("regions") === String(regions);
  } catch {
    return false;
  }
}

function wordstatSearchUrl(base, query, regions) {
  const params = new URLSearchParams({
    pageType: "top-queries",
    query,
    regions: String(regions),
  });
  return `${base.replace(/\/$/, "")}/?${params.toString()}`;
}

/** Регион задаётся в URL; без этого Вордстат считает «все регионы». */
async function applyRegions(page, origin, regions) {
  const base = origin.replace(/\/$/, "");
  const regionStr = String(regions);
  if (regionsInUrl(page.url(), regionStr)) {
    return;
  }
  await page.goto(`${base}/?pageType=top-queries&regions=${encodeURIComponent(regionStr)}`, {
    waitUntil: "domcontentloaded",
    timeout: 120_000,
  });
  await page.waitForTimeout(600);
}

async function submitSearch(page, origin, query, regions) {
  const base = origin.replace(/\/$/, "");
  const searchUrl = wordstatSearchUrl(base, query, regions);

  const networkPromise = page
    .waitForResponse(isGetTableResponse, { timeout: UI_NETWORK_WAIT_MS })
    .then(async (response) => {
      try {
        const data = await response.json();
        return hasTablePayload(data) ? data : null;
      } catch {
        return null;
      }
    })
    .catch(() => null);

  await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 120_000 });

  const fromNetwork = await networkPromise;
  if (fromNetwork) {
    return { ok: true, data: fromNetwork, source: "network" };
  }

  await page.waitForTimeout(1200);

  const scraped = await scrapeWordstatDom(page);
  if (!scraped.popular?.length && !scraped.totalValue) {
    return { ok: false, error: "empty_dom", data: null };
  }
  return { ok: true, data: domResultToJson(scraped), source: "dom" };
}

async function collectQueryViaUi(page, origin, query, regions) {
  return submitSearch(page, origin, query, regions);
}

async function ensureWordstatUi(page, requestedOrigin, regions, loginTimeoutMs = 600_000) {
  const requested = requestedOrigin.replace(/\/$/, "");
  await openWordstat(page, requestedOrigin);

  const start = Date.now();
  let loggedLoginHint = false;

  while (Date.now() - start < loginTimeoutMs) {
    const url = page.url();

    if (isYandexAuthPage(url)) {
      if (!loggedLoginHint) {
        console.log("Страница входа — войдите в Яндекс. Вкладку не перезагружаем.");
        loggedLoginHint = true;
      }
      await page.waitForTimeout(10_000);
      continue;
    }

    if (!isWordstatUrl(url)) {
      await page.waitForTimeout(3000);
      continue;
    }

    const input = await findSearchInput(page);
    if (input) {
      const origin = originFromPage(url, requestedOrigin);
      await applyRegions(page, origin, regions);
      console.log(
        `Вордстат готов (${origin}). Регионы: ${regions}. Сбор по URL с query+regions.`
      );
      return { origin, dbname: dbnameForOrigin(origin) };
    }

    logStatus("… ждём интерфейс Вордстата (поле поиска)");
    await page.waitForTimeout(5000);
  }

  throw new Error(`Не удалось открыть Вордстат (${requested}). Войдите в окне Playwright.`);
}

function flattenResponse(query, group, regions, json) {
  const rows = [];
  const total = json.totalValue ?? "";

  rows.push({
    group,
    query,
    regions,
    section: "total",
    phrase: query,
    shows: total,
  });

  const popular = json?.table?.tableData?.popular ?? [];
  const associations = json?.table?.tableData?.associations ?? [];

  for (const item of popular) {
    rows.push({
      group,
      query,
      regions,
      section: "popular",
      phrase: item.text ?? "",
      shows: item.value ?? "",
    });
  }
  for (const item of associations) {
    rows.push({
      group,
      query,
      regions,
      section: "associations",
      phrase: item.text ?? "",
      shows: item.value ?? "",
    });
  }

  return rows;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!fs.existsSync(opts.queries)) {
    console.error(`Файл со фразами не найден: ${opts.queries}`);
    console.error("Скопируйте queries.example.txt → queries.txt и отредактируйте.");
    process.exit(1);
  }

  let phrases = readQueries(opts.queries);
  if (!phrases.length) {
    console.error("Список фраз пуст.");
    process.exit(1);
  }
  if (opts.limit != null && phrases.length > opts.limit) {
    phrases = phrases.slice(0, opts.limit);
    console.log(`Тестовый прогон: только первые ${opts.limit} фраз из файла.`);
  }

  const context = await chromium.launchPersistentContext(opts.profile, {
    headless: opts.headless,
    channel: "chromium",
    viewport: { width: 1280, height: 800 },
  });

  const page = context.pages()[0] ?? (await context.newPage());

  try {
    const origin = opts.origin.replace(/\/$/, "");
    console.log(
      `Вордстат: ${origin} · стратегия: ${opts.strategy} · фраз: ${phrases.length}`
    );

    const session =
      opts.strategy === "ui"
        ? await ensureWordstatUi(page, opts.origin, opts.regions)
        : await ensureLoggedIn(context, page, opts.origin, opts.regions);
    const apiOrigin = session.origin;
    const dbname = session.dbname;

    const allRows = [];
    for (let i = 0; i < phrases.length; i++) {
      const { query, group } = phrases[i];
      const label = group ? `${group}: ${query}` : query;
      process.stdout.write(`[${i + 1}/${phrases.length}] ${label} … `);

      const res =
        opts.strategy === "ui"
          ? await collectQueryViaUi(page, apiOrigin, query, opts.regions)
          : await fetchGetTable(
              context,
              page,
              apiOrigin,
              buildTableBody({
                origin: apiOrigin,
                regions: opts.regions,
                searchValue: query,
                dbname,
              })
            );

      if (!res.ok) {
        console.log(`ошибка (${res.status ?? "—"}: ${res.error})`);
        allRows.push({
          group,
          query,
          regions: opts.regions,
          section: "error",
          phrase: res.error ?? "error",
          shows: "",
        });
      } else {
        const flat = flattenResponse(query, group, opts.regions, res.data);
        if (opts.mode === "summary") {
          const total = flat.find((r) => r.section === "total");
          allRows.push(total);
          const via = res.source ? ` (${res.source})` : "";
          console.log(`всего: ${total.shows}${via}`);
        } else {
          allRows.push(...flat);
          const via = res.source ? `, ${res.source}` : "";
          console.log(`ok (${flat.length - 1} строк${via})`);
        }
      }

      if (i < phrases.length - 1) {
        await page.waitForTimeout(opts.delay);
      }
    }

    const headers =
      opts.mode === "summary"
        ? ["group", "query", "regions", "shows"]
        : ["group", "query", "regions", "section", "phrase", "shows"];

    const csvRows =
      opts.mode === "summary"
        ? allRows.map(({ group, query, regions, shows }) => ({ group, query, regions, shows }))
        : allRows;

    fs.writeFileSync(opts.out, rowsToCsv(csvRows, headers), "utf8");
    console.log(`\nГотово: ${opts.out}`);
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});