// ISL-1 Telegram bot — Cloudflare Worker (free plan).
// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Salavat (SALYCH MUSIC).
//
// What it does:
//   * ISL-1 TRY: free 10-day version (APK + manuals) for everyone.
//   * ISL-1: sold for Telegram Stars (price in USD, converted automatically) and optionally USDT via @CryptoBot.
//     Holiday sale until a date, promo codes. After payment the bot sends the files; /mypro sends them again.
//   * "Хочу бесплатно!": a video review in Instagram for a free ISL-1. The person leaves their Instagram, the admin
//     approves or rejects the request, an approved person gets a one-time code (ISL-XXXX-XXXX) for /promo.
//   * Contact lists for the admin: downloaded TRY, got ISL-1 for a review, bought.
//   * Files and branding images live in Telegram itself: the admin sends them to the bot once.
//   * Playback Live (second app): free TRY (up to 5 songs, no time limit) and the full version for
//     Stars / USDT. Own price (PL_PRICE_USD), own promo codes (PL_PROMO_CODES), own buyers ("plbuyer:<id>").
//
// Secrets (Cloudflare → Worker → Settings → Variables and Secrets):
//   BOT_TOKEN         token from @BotFather
//   WEBHOOK_SECRET    random string A–Z a–z 0–9 _ - (16+ chars); protects the webhook, /setup and /claim
//   CRYPTO_PAY_TOKEN  (optional) token of your app in @CryptoBot → Crypto Pay; enables USDT
// Variables (wrangler.toml [vars], editable in the dashboard):
//   PRICE_USD        regular ISL-1 price, e.g. 9.99
//   SALE_PRICE_USD   sale price, e.g. 8.99 (empty = no sale)
//   SALE_UNTIL       end of the sale, ISO time, e.g. 2027-01-01T00:00:00+03:00
//   PROMO_CODES      code=price pairs, e.g. salychmusic=7.99,friend=5
//   STARS_PER_USD    conversion for Stars, e.g. 50 (≈ what buyers pay per Star)
//   PL_PRICE_USD, PL_SALE_PRICE_USD, PL_SALE_UNTIL, PL_PROMO_CODES — the same for Playback Live
//   ADMIN_ID         (optional) your Telegram id; or claim admin once with /claim <WEBHOOK_SECRET>
// KV binding: DB

const SOURCE_URL = "https://github.com/SalychViet/Instant-Sampler-IS-1";
const VERSION = "0.4.2";

const TRIAL_DAYS = 10;

// Playback Live — the second app sold by this bot.
const PL_VERSION = "0.2";
const PL_SOURCE_URL = "https://github.com/SalychViet/playback-live";
const PL_VIDEO = "https://youtu.be/nhv7El1uVls"; // video lesson on YouTube
const PL_MAX_SONGS = 5;
const INSTAGRAM = `<a href="https://www.instagram.com/salychmusic?obrf=aGpxZzN2NmlqYzVx&amp;utm_source=qr">@salychmusic</a>`;

// Admin sends documents with exactly these names (the folder "ISL-1 Bot" on the Desktop).
const FILES = {
  "ISL-1_TRY_0.4.2.apk": "try_apk",
  "ISL-1_TRY_Install_RU.pdf": "try_install",
  "ISL-1_TRY_Install_EN.pdf": "try_install_en",
  "ISL-1_0.4.2.apk": "isl_apk",
  "ISL-1_Install_RU.pdf": "isl_install",
  "ISL-1_Install_EN.pdf": "isl_install_en",
  "ISL-1_Manual_RU.pdf": "isl_manual_ru",
  "ISL-1_Manual_EN.pdf": "isl_manual_en",
  "ISL-1_Looper_RU.pdf": "isl_looper_ru",
  "ISL-1_Looper_EN.pdf": "isl_looper_en",
  [`Playback_Live_TRY_${PL_VERSION}.apk`]: "pl_try_apk",
  [`Playback_Live_${PL_VERSION}.apk`]: "pl_apk",
  "Playback_Live_Install_RU.pdf": "pl_install",
  "Playback_Live_Install_EN.pdf": "pl_install_en",
  "Playback_Live_Manual_RU.pdf": "pl_manual_ru",
  "Playback_Live_Manual_EN.pdf": "pl_manual_en",
  "Playback_Live_Lessons.mp4": "pl_lessons",
};
// Branding images (kept out of the public repo): sent to the bot once as files.
const IMAGES = { "ISL-1_bot_banner.jpg": "isl_banner", "ISL-1_bot_avatar.jpg": "isl_avatar", "Playback_Live_announce.jpg": "pl_announce" };
const MANUALS = ["isl_manual_ru", "isl_manual_en", "isl_looper_ru", "isl_looper_en"];
const KIT = {
  try: ["try_apk", "try_install", "try_install_en", ...MANUALS],
  full: ["isl_apk", "isl_install", "isl_install_en", ...MANUALS],
  pl_try: ["pl_try_apk", "pl_install", "pl_install_en", "pl_manual_ru", "pl_manual_en", "pl_lessons"],
  pl_full: ["pl_apk", "pl_install", "pl_install_en", "pl_manual_ru", "pl_manual_en", "pl_lessons"],
};
const KIT_NAME = { try: "ISL-1 TRY", full: "ISL-1", pl_try: "Playback Live TRY", pl_full: "Playback Live" };
// How many first files of a kit must be uploaded before it can be sent (video lessons are optional).
const KIT_REQUIRED = { try: 2, full: 2, pl_try: 2, pl_full: 2 };
const isPlKit = (kind) => kind.startsWith("pl_");

// ------------------------------------------------------------------ pricing

function cents(usd) { return Math.round(parseFloat(usd) * 100); }
const fmt = (c) => (c / 100).toFixed(2);

// Product: "isl" (variables PRICE_USD…) or "pl" (variables PL_PRICE_USD…).
const VAR = (pr, name) => (pr === "pl" ? "PL_" : "") + name;

function promoTable(env, pr = "isl") {
  const t = {};
  for (const part of String(env[VAR(pr, "PROMO_CODES")] || "").split(",")) {
    const [k, v] = part.split("=").map((s) => (s || "").trim());
    if (k && parseFloat(v) > 0) t[k.toLowerCase()] = cents(v);
  }
  return t;
}

/** Current price of ISL-1 (pr "isl") or Playback Live (pr "pl"). code: promo code (any case) or empty. */
function price(env, code, now = Date.now(), pr = "isl") {
  const regular = cents(env[VAR(pr, "PRICE_USD")] || (pr === "pl" ? "4.99" : "9.99"));
  const saleP = env[VAR(pr, "SALE_PRICE_USD")], saleU = env[VAR(pr, "SALE_UNTIL")];
  const saleC = saleP ? cents(saleP) : 0;
  const saleUntil = saleU ? Date.parse(saleU) : 0;
  const saleOn = saleC > 0 && saleC < regular && saleUntil > now;
  let c = saleOn ? saleC : regular;
  const promos = promoTable(env, pr);
  const key = String(code || "").toLowerCase();
  const promoOn = !!(key && promos[key] && promos[key] < c);
  if (promoOn) c = promos[key];
  const rate = parseFloat(env.STARS_PER_USD || "50") || 50;
  return {
    cents: c,
    usd: fmt(c),
    regularUsd: fmt(regular),
    stars: Math.max(1, Math.round((c * rate) / 100)),
    regularStars: Math.max(1, Math.round((regular * rate) / 100)),
    saleOn,
    saleUntil,
    promo: promoOn ? key : "",
    pr,
  };
}
const plPrice = (env, code) => price(env, code, Date.now(), "pl");
const usdtOn = (env) => !!env.CRYPTO_PAY_TOKEN;
function isPromo(env, code, pr = "isl") { return !!promoTable(env, pr)[String(code || "").toLowerCase()]; }

// ------------------------------------------------------------------ texts (RU / EN)

function saleDate(p, lc) {
  // the day before SALE_UNTIL, in Moscow time (the sale lasts "until 31 December inclusive")
  const d = new Date(p.saleUntil - 1 + 3 * 3600 * 1000);
  const months = lc === "ru"
    ? ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"]
    : ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return lc === "ru" ? `${d.getUTCDate()} ${months[d.getUTCMonth()]}` : `${months[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function priceLine(p, lc) {
  const ru = lc === "ru";
  let s;
  if (p.promo) {
    s = ru ? `💎 Цена по промокоду <b>${p.promo}</b>: <s>$${p.regularUsd}</s> <b>$${p.usd}</b> · <b>${p.stars} ⭐</b>`
           : `💎 Price with code <b>${p.promo}</b>: <s>$${p.regularUsd}</s> <b>$${p.usd}</b> · <b>${p.stars} ⭐</b>`;
  } else if (p.saleOn) {
    s = ru ? `🔥 Скидка до ${saleDate(p, lc)}: <s>$${p.regularUsd}</s> <b>$${p.usd}</b> · <b>${p.stars} ⭐</b>`
           : `🔥 Sale until ${saleDate(p, lc)}: <s>$${p.regularUsd}</s> <b>$${p.usd}</b> · <b>${p.stars} ⭐</b>`;
  } else {
    const name = p.pr === "pl" ? "Playback Live" : "ISL-1";
    s = ru ? `Цена ${name}: <b>$${p.usd}</b> · <b>${p.stars} ⭐</b>` : `${name} price: <b>$${p.usd}</b> · <b>${p.stars} ⭐</b>`;
  }
  return s;
}

const T = {
  ru: {
    welcome: (p) =>
      `🎛 <b>ISL-1</b> — семплер, секвенсор, лупер и KAOSS-эффекты для Android 10+.\n\n` +
      `🔁 Лупы прямо на падах, запись с микрофона, из телефона и из самого приложения, 64 пада, 50 эффектов, Ableton Link, экспорт WAV/MP3 320.\n\n` +
      `🚀 <b>ISL-1 TRY</b> — все функции бесплатно на ${TRIAL_DAYS} дней.\n` +
      `🎁 Снимите видеоотзыв в Instagram — и получите полную версию бесплатно.\n\n` +
      priceLine(p, "ru") + `\nЕсть промокод? Отправьте <code>/promo КОД</code>`,
    btnTry: `🚀 Скачать ISL-1 TRY (${TRIAL_DAYS} дней)`,
    btnBuy: "⭐ Купить ISL-1",
    btnWant: "🎁 Хочу бесплатно!",
    btnMyPro: "📦 Мой ISL-1",
    btnAbout: "ℹ️ О программе",
    btnSupport: "💬 Поддержка",
    sendingTry: "Отправляю ISL-1 TRY 👇 Инструкции и руководства — на русском и английском. Начните с инструкции по установке.",
    tryOffer:
      `⏳ <b>ISL-1 TRY работает ${TRIAL_DAYS} дней</b> с первого запуска, все функции открыты. Потом приложение перестанет работать.\n\n` +
      `🎁 <b>Полная версия бесплатно!</b> Если за эти ${TRIAL_DAYS} дней вы запишете видеоотзыв со своими впечатлениями в Instagram ` +
      `и отметите аккаунт <b>${INSTAGRAM}</b>, вы сможете получить полную версию бесплатно.\n` +
      `В кадре должно быть видно приложение, либо это может быть запись с экрана.\n\n` +
      `Записали? Нажмите кнопку ниже 👇`,
    wantAsk:
      `🎁 <b>Полная версия за видеоотзыв</b>\n\n` +
      `1. Запишите видеоотзыв со своими впечатлениями в Instagram: в кадре приложение или запись с экрана.\n` +
      `2. Отметьте аккаунт <b>${INSTAGRAM}</b>.\n` +
      `3. Отправьте сюда свой Instagram-аккаунт одним сообщением, например <code>@your_name</code>.\n\n` +
      `Автор проверит отзыв, и вам придёт одноразовый промокод.`,
    igBad: "Не похоже на Instagram-аккаунт 🤔 Отправьте его так: <code>@your_name</code>",
    wantSent: (ig) => `✅ Заявка принята, Instagram: <b>@${ig}</b>. Автор проверит отзыв, ответ придёт сюда.`,
    wantPending: "Ваша заявка уже у автора на проверке ⏳ Ответ придёт сюда.",
    wantHave: "У вас уже есть ISL-1 — отправить файлы ещё раз: /mypro",
    wantApproved: (code) => `У вас уже есть промокод: <code>${code}</code>\nОтправьте <code>/promo ${code}</code>`,
    reviewApproved: (code) =>
      `🎉 <b>Отзыв принят, спасибо!</b>\n\nВаш одноразовый промокод: <code>${code}</code>\n` +
      `Нажмите кнопку ниже или отправьте <code>/promo ${code}</code>`,
    reviewRejected: "😔 Автор не смог подтвердить отзыв. Проверьте, что видео опубликовано, в кадре видно приложение и отмечен " + INSTAGRAM + ", и подайте заявку ещё раз.",
    btnRedeem: "🎁 Получить ISL-1",
    reviewThanks: "🎉 Промокод принят! Вот ваш ISL-1 👇 Начните с инструкции по установке. Новую версию ставьте поверх: файлы всегда здесь — /mypro",
    codeUsed: "Этот промокод уже использован.",
    notReady: "Файлы ещё загружаются, попробуйте чуть позже 🙏",
    terms:
      `<b>Условия покупки ISL-1</b>\n\n` +
      `• Вы покупаете файл приложения ISL-1 ${VERSION} для Android 10+ и руководства (RU/EN).\n` +
      `• Файлы приходят сюда сразу после оплаты; повторно — командой /mypro.\n` +
      `• Перед покупкой попробуйте бесплатную ISL-1 TRY: все функции на ${TRIAL_DAYS} дней.\n` +
      `• Если ISL-1 не запускается на вашем устройстве, напишите в /paysupport в течение 14 дней — вернём оплату.\n` +
      `• Лицензия GNU GPL v3; исходный код: ${SOURCE_URL}\n` +
      `• Бот хранит ваш Telegram id, имя и username, чтобы выдавать покупку и вести статистику; эти данные никому не передаются.\n` +
      `• Продавец: Salavat (SALYCH MUSIC).`,
    choosePay: "Нажимая кнопку оплаты, вы соглашаетесь с условиями выше.",
    payStars: (p) => `⭐ Оплатить ${p.stars} Stars`,
    payUsdt: (p) => `💵 Оплатить ${p.usd} USDT`,
    invoiceDesc: `ISL-1 ${VERSION}: лупер на падах, 64 пада, 50 эффектов KAOSS, Ableton Link, WAV/MP3 320, проекты. APK для Android 10+ и руководства.`,
    usdtInvoice: "Счёт в USDT создан. Оплатите в @CryptoBot по кнопке ниже, затем нажмите «Проверить оплату».",
    btnOpenInvoice: "💵 Оплатить в CryptoBot",
    btnCheck: "✅ Проверить оплату",
    notPaidYet: "Оплата ещё не пришла. Если вы уже оплатили — подождите минуту и нажмите ещё раз.",
    usdtOff: "Оплата в USDT сейчас недоступна, воспользуйтесь Stars ⭐",
    thanks: "Спасибо за покупку! 🎉 Вот ваш ISL-1 👇 Начните с инструкции по установке.",
    alreadyBought: "У вас уже есть ISL-1 — отправляю файлы ещё раз 👇",
    noPurchase: "Покупок ISL-1 на этом аккаунте не найдено. Купить: /buy",
    about:
      `<b>ISL-1 ${VERSION}</b> · © 2026 Salavat (SALYCH MUSIC)\n` +
      `Свободная программа: GNU GPL v3 или новее. Исходный код:\n${SOURCE_URL}\n\n` +
      `Ableton Link — товарный знак Ableton AG; ISL-1 не связан с Ableton.`,
    support: "Напишите вопрос одним сообщением так:\n<code>/support ваш текст</code>\nи я передам его автору.",
    paysupport: "Проблема с оплатой или файлами? Напишите одним сообщением:\n<code>/paysupport ваш текст</code>\nУкажите, чем оплачивали. Автор ответит здесь.",
    sentToAuthor: "Сообщение отправлено автору ✅ Ответ придёт сюда.",
    priceChanged: "Цена изменилась, откройте покупку заново: /buy",
    promoHow: "Отправьте промокод так: <code>/promo КОД</code>",
    promoOk: (p) => `🎟 Промокод <b>${p.promo}</b> применён!\n` + priceLine(p, "ru"),
    promoBad: "Такого промокода нет 🤷 Проверьте написание.",
    promoNoGain: "Промокод действует, но сейчас цена и так ниже 🙂",
    btnFaq: "❓ Частые вопросы",
    btnMenu: "🏠 Меню",
    btnAskAuthor: "📨 Не помогло — спросить автора",
    btnAsk: "💬 Моего вопроса тут нет",
    faqTitle: "❓ <b>Частые вопросы</b>\nВыберите тему — или просто напишите вопрос своими словами, я постараюсь ответить сразу.",
    faqHelped: "Если ответ не помог — нажмите кнопку ниже, и я передам ваш вопрос автору.",
    faqNoMatch: "Готового ответа на это у меня нет 🤔\nПередать ваше сообщение автору? Он ответит здесь же.",
    askHow: "Напишите вопрос одним сообщением своими словами — я поищу ответ, а если не найду, предложу отправить его автору.",
    askExpired: "Не нашёл ваш вопрос — напишите его ещё раз одним сообщением.",
    // ---- Playback Live
    btnPl: "🎤 Playback Live — фонограммы на сцене",
    plPage: (p) =>
      `🎤 <b>Playback Live</b> — приложение для живых выступлений под фонограмму на Android 10+.\n\n` +
      `🎚 Песни из стемов: каждый трек на свой выход звуковой карты, клик и подсказки — в наушники, музыка — в зал.\n` +
      `🎛 Экран для сцены: волна песни, переходы и пауза ровно по тактам, локаторы как в Ableton.\n` +
      `⏱ Метроном с отсчётом, смена темпа и тональности без искажений, Ableton Link.\n` +
      `🔌 USB-звуковые карты, включая прямой режим для карт с 4 выходами (проверено на Traktor Audio 2).\n\n` +
      `🚀 <b>Playback Live TRY</b> — бесплатно, все функции, до ${PL_MAX_SONGS} песен, без ограничения по времени.\n` +
      `🎁 Снимите видеоотзыв в Instagram — и получите полную версию бесплатно.\n` +
      `📄 Вместе с приложением: инструкция по установке и руководство (PDF, RU/EN) и видеоуроки.\n\n` +
      priceLine(p, "ru") + `\nЕсть промокод? Отправьте <code>/promo КОД</code>`,
    btnPlTry: `🚀 Скачать Playback Live TRY (${PL_MAX_SONGS} песен)`,
    btnPlVideo: "🎬 Видеоурок на YouTube",
    btnPlBuy: "⭐ Купить Playback Live",
    btnPlMy: "📦 Мой Playback Live",
    sendingPlTry: `Отправляю Playback Live TRY 👇 Инструкции и руководство — на русском и английском, видеоуроки — там же. Начните с инструкции по установке.`,
    plTryAfter: `Понравилось? Полная версия без ограничения песен — кнопка ниже. Новую версию ставьте поверх: песни и настройки сохранятся.`,
    plTerms:
      `<b>Условия покупки Playback Live</b>\n\n` +
      `• Вы покупаете файл приложения Playback Live ${PL_VERSION} для Android 10+, руководства (RU/EN) и видеоуроки.\n` +
      `• Файлы приходят сюда сразу после оплаты; повторно — командой /myplayback.\n` +
      `• Перед покупкой попробуйте бесплатную Playback Live TRY: все функции, до ${PL_MAX_SONGS} песен. Обязательно проверьте свою звуковую карту.\n` +
      `• Если Playback Live не запускается на вашем устройстве, напишите в /paysupport в течение 14 дней — вернём оплату.\n` +
      `• Лицензия GNU GPL v3; исходный код: ${PL_SOURCE_URL}\n` +
      `• Бот хранит ваш Telegram id, имя и username, чтобы выдавать покупку и вести статистику; эти данные никому не передаются.\n` +
      `• Продавец: Salavat (SALYCH MUSIC).`,
    plInvoiceDesc: `Playback Live ${PL_VERSION}: фонограммы на сцене — стемы по выходам карты, клик в наушники, переходы по тактам, локаторы, варпинг, Ableton Link. APK для Android 10+, руководства и видеоуроки.`,
    plThanks: "Спасибо за покупку! 🎉 Вот ваш Playback Live 👇 Начните с инструкции по установке. Это отдельное от TRY приложение: песни нужно добавить заново.",
    plAlreadyBought: "У вас уже есть Playback Live — отправляю файлы ещё раз 👇",
    plNoPurchase: "Покупок Playback Live на этом аккаунте не найдено. Купить: /buyplayback",
    btnPlWant: "🎁 Хочу Playback Live бесплатно!",
    btnPlAbout: "ℹ️ О Playback Live",
    plWantTitle: "🎤 <b>Playback Live</b>\n",
    plWantHave: "У вас уже есть Playback Live — отправить файлы ещё раз: /myplayback",
    plBtnRedeem: "🎁 Получить Playback Live",
    plReviewApprovedHead: "🎤 <b>Playback Live</b>\n",
    plReviewThanks: "🎉 Промокод принят! Вот ваш Playback Live 👇 Начните с инструкции по установке. Файлы всегда здесь — /myplayback",
    plTryOffer:
      `🎤 <b>Playback Live TRY</b>: все функции, до ${PL_MAX_SONGS} песен, без ограничения по времени. Проверьте свою звуковую карту — в PDF «Install» есть раздел о подключении.\n\n` +
      `🎁 <b>Полная версия бесплатно!</b> Запишите видеоотзыв о Playback Live в Instagram и отметьте <b>${INSTAGRAM}</b> — в кадре приложение или запись с экрана. Затем нажмите кнопку ниже 👇`,
    plAbout:
      `<b>Playback Live ${PL_VERSION}</b> · © 2026 Salavat (SALYCH MUSIC)\n` +
      `Свободная программа: GNU GPL v3 или новее. Исходный код:\n${PL_SOURCE_URL}\n\n` +
      `Использует Ableton Link (GPL), Signalsmith Stretch (MIT). Ableton Link — товарный знак Ableton AG; Playback Live не связан с Ableton.`,
    plFaqTitle: "❓ <b>Playback Live: частые вопросы</b>\nВыберите тему — или напишите вопрос своими словами.",
  },
  en: {
    welcome: (p) =>
      `🎛 <b>ISL-1</b> — a sampler, sequencer, looper and KAOSS effects for Android 10+.\n\n` +
      `🔁 Loops right on the pads, recording from the mic, the phone and the app itself, 64 pads, 50 effects, Ableton Link, WAV/MP3 320 export.\n\n` +
      `🚀 <b>ISL-1 TRY</b> — all features free for ${TRIAL_DAYS} days.\n` +
      `🎁 Post a video review on Instagram and get the full version for free.\n\n` +
      priceLine(p, "en") + `\nHave a promo code? Send <code>/promo CODE</code>`,
    btnTry: `🚀 Download ISL-1 TRY (${TRIAL_DAYS} days)`,
    btnBuy: "⭐ Buy ISL-1",
    btnWant: "🎁 I want it for free!",
    btnMyPro: "📦 My ISL-1",
    btnAbout: "ℹ️ About",
    btnSupport: "💬 Support",
    sendingTry: "Here is ISL-1 TRY 👇 The install guide and manuals are included in English and Russian.",
    tryOffer:
      `⏳ <b>ISL-1 TRY works for ${TRIAL_DAYS} days</b> from the first launch with all features on. After that the app stops working.\n\n` +
      `🎁 <b>Get the full version for free!</b> If within these ${TRIAL_DAYS} days you post a video review with your impressions on Instagram ` +
      `and tag <b>${INSTAGRAM}</b>, you can get the full version for free.\n` +
      `The app must be visible in the video, or it can be a screen recording.\n\n` +
      `Done? Tap the button below 👇`,
    wantAsk:
      `🎁 <b>Full version for a video review</b>\n\n` +
      `1. Post a video review with your impressions on Instagram: the app in frame, or a screen recording.\n` +
      `2. Tag <b>${INSTAGRAM}</b>.\n` +
      `3. Send your Instagram account here in one message, e.g. <code>@your_name</code>.\n\n` +
      `The author will check the review and you will get a one-time promo code.`,
    igBad: "That doesn't look like an Instagram account 🤔 Send it like this: <code>@your_name</code>",
    wantSent: (ig) => `✅ Request received, Instagram: <b>@${ig}</b>. The author will check the review; the answer will come here.`,
    wantPending: "Your request is already with the author ⏳ The answer will come here.",
    wantHave: "You already have ISL-1 — get the files again: /mypro",
    wantApproved: (code) => `You already have a promo code: <code>${code}</code>\nSend <code>/promo ${code}</code>`,
    reviewApproved: (code) =>
      `🎉 <b>Review accepted, thank you!</b>\n\nYour one-time promo code: <code>${code}</code>\n` +
      `Tap the button below or send <code>/promo ${code}</code>`,
    reviewRejected: "😔 The author could not confirm your review. Check that the video is published, the app is visible and " + INSTAGRAM + " is tagged, then apply again.",
    btnRedeem: "🎁 Get ISL-1",
    reviewThanks: "🎉 Code accepted! Here is your ISL-1 👇 Files are always here: /mypro",
    codeUsed: "This promo code has already been used.",
    notReady: "Files are still being uploaded, please try again a bit later 🙏",
    terms:
      `<b>ISL-1 purchase terms</b>\n\n` +
      `• You are buying the ISL-1 ${VERSION} app file for Android 10+ and the manuals (EN/RU).\n` +
      `• The files arrive here right after payment; get them again any time with /mypro.\n` +
      `• Please try the free ISL-1 TRY first: all features for ${TRIAL_DAYS} days.\n` +
      `• If ISL-1 does not run on your device, contact /paysupport within 14 days for a refund.\n` +
      `• Licensed under the GNU GPL v3; source code: ${SOURCE_URL}\n` +
      `• The bot stores your Telegram id, name and username to deliver your purchase and keep statistics; they are not shared with anyone.\n` +
      `• Seller: Salavat (SALYCH MUSIC).`,
    choosePay: "By tapping a payment button you agree to the terms above.",
    payStars: (p) => `⭐ Pay ${p.stars} Stars`,
    payUsdt: (p) => `💵 Pay ${p.usd} USDT`,
    invoiceDesc: `ISL-1 ${VERSION}: looper on pads, 64 pads, 50 KAOSS effects, Ableton Link, WAV/MP3 320, projects. APK for Android 10+ and manuals.`,
    usdtInvoice: "USDT invoice created. Pay in @CryptoBot with the button below, then tap “Check payment”.",
    btnOpenInvoice: "💵 Pay in CryptoBot",
    btnCheck: "✅ Check payment",
    notPaidYet: "Payment has not arrived yet. If you have paid, wait a minute and tap again.",
    usdtOff: "USDT payment is not available right now, please use Stars ⭐",
    thanks: "Thank you for your purchase! 🎉 Here is your ISL-1 👇 Start with the install guide.",
    alreadyBought: "You already own ISL-1 — sending the files again 👇",
    noPurchase: "No ISL-1 purchase found for this account. Buy: /buy",
    about:
      `<b>ISL-1 ${VERSION}</b> · © 2026 Salavat (SALYCH MUSIC)\n` +
      `Free software: GNU GPL v3 or later. Source code:\n${SOURCE_URL}\n\n` +
      `Ableton Link is a trademark of Ableton AG; ISL-1 is not affiliated with Ableton.`,
    support: "Send your question in one message like this:\n<code>/support your text</code>\nand I will pass it to the author.",
    paysupport: "Problem with a payment or the files? Send one message:\n<code>/paysupport your text</code>\nSay how you paid. The author will reply here.",
    sentToAuthor: "Message sent to the author ✅ The reply will come here.",
    priceChanged: "The price has changed, please start the purchase again: /buy",
    promoHow: "Send your promo code like this: <code>/promo CODE</code>",
    promoOk: (p) => `🎟 Promo code <b>${p.promo}</b> applied!\n` + priceLine(p, "en"),
    promoBad: "No such promo code 🤷 Please check the spelling.",
    promoNoGain: "The code is valid, but the current price is already lower 🙂",
    btnFaq: "❓ FAQ",
    btnMenu: "🏠 Menu",
    btnAskAuthor: "📨 Didn't help — ask the author",
    btnAsk: "💬 My question is not here",
    faqTitle: "❓ <b>Frequently asked questions</b>\nPick a topic — or just type your question, I will try to answer right away.",
    faqHelped: "If this did not help, tap the button below and I will pass your question to the author.",
    faqNoMatch: "I don't have a ready answer for this 🤔\nShall I send your message to the author? The reply will come here.",
    askHow: "Type your question in one message — I will look for an answer, and if there is none, offer to send it to the author.",
    askExpired: "I could not find your question — please send it again in one message.",
    // ---- Playback Live
    btnPl: "🎤 Playback Live — backing tracks on stage",
    plPage: (p) =>
      `🎤 <b>Playback Live</b> — an app for live shows with backing tracks on Android 10+.\n\n` +
      `🎚 Songs from stems: every track to its own output of your audio interface, click and cues to the headphones, music to the room.\n` +
      `🎛 A stage screen: song waveform, jumps and pause exactly on the bar, locators like in Ableton.\n` +
      `⏱ Metronome with count-in, tempo and key change without artifacts, Ableton Link.\n` +
      `🔌 USB audio interfaces, including a direct mode for 4-output cards (tested with Traktor Audio 2).\n\n` +
      `🚀 <b>Playback Live TRY</b> — free, all features, up to ${PL_MAX_SONGS} songs, no time limit.\n` +
      `🎁 Post a video review on Instagram and get the full version for free.\n` +
      `📄 Comes with an install guide and a user guide (PDF, EN/RU) and video lessons.\n\n` +
      priceLine(p, "en") + `\nHave a promo code? Send <code>/promo CODE</code>`,
    btnPlTry: `🚀 Download Playback Live TRY (${PL_MAX_SONGS} songs)`,
    btnPlVideo: "🎬 Video lesson on YouTube (in Russian)",
    btnPlBuy: "⭐ Buy Playback Live",
    btnPlMy: "📦 My Playback Live",
    sendingPlTry: `Here is Playback Live TRY 👇 The install guide and user guide are included in English and Russian, plus video lessons. Start with the install guide.`,
    plTryAfter: `Like it? The full version has no song limit — tap the button below. Install new versions over the old one: songs and settings are kept.`,
    plTerms:
      `<b>Playback Live purchase terms</b>\n\n` +
      `• You are buying the Playback Live ${PL_VERSION} app file for Android 10+, the guides (EN/RU) and the video lessons.\n` +
      `• The files arrive here right after payment; get them again any time with /myplayback.\n` +
      `• Please try the free Playback Live TRY first: all features, up to ${PL_MAX_SONGS} songs. Be sure to check your audio interface.\n` +
      `• If Playback Live does not run on your device, contact /paysupport within 14 days for a refund.\n` +
      `• Licensed under the GNU GPL v3; source code: ${PL_SOURCE_URL}\n` +
      `• The bot stores your Telegram id, name and username to deliver your purchase and keep statistics; they are not shared with anyone.\n` +
      `• Seller: Salavat (SALYCH MUSIC).`,
    plInvoiceDesc: `Playback Live ${PL_VERSION}: backing tracks on stage — stems to card outputs, click to headphones, bar-quantized jumps, locators, warping, Ableton Link. APK for Android 10+, guides and video lessons.`,
    plThanks: "Thank you for your purchase! 🎉 Here is your Playback Live 👇 Start with the install guide. It is a separate app from TRY — add your songs again.",
    plAlreadyBought: "You already own Playback Live — sending the files again 👇",
    plNoPurchase: "No Playback Live purchase found for this account. Buy: /buyplayback",
    btnPlWant: "🎁 Free Playback Live!",
    btnPlAbout: "ℹ️ About Playback Live",
    plWantTitle: "🎤 <b>Playback Live</b>\n",
    plWantHave: "You already have Playback Live — get the files again: /myplayback",
    plBtnRedeem: "🎁 Get Playback Live",
    plReviewApprovedHead: "🎤 <b>Playback Live</b>\n",
    plReviewThanks: "🎉 Code accepted! Here is your Playback Live 👇 Start with the install guide. Files are always here: /myplayback",
    plTryOffer:
      `🎤 <b>Playback Live TRY</b>: all features, up to ${PL_MAX_SONGS} songs, no time limit. Check your audio interface — the “Install” PDF has a section on connecting it.\n\n` +
      `🎁 <b>Get the full version for free!</b> Post a video review of Playback Live on Instagram and tag <b>${INSTAGRAM}</b> — the app in frame or a screen recording. Then tap the button below 👇`,
    plAbout:
      `<b>Playback Live ${PL_VERSION}</b> · © 2026 Salavat (SALYCH MUSIC)\n` +
      `Free software: GNU GPL v3 or later. Source code:\n${PL_SOURCE_URL}\n\n` +
      `Uses Ableton Link (GPL) and Signalsmith Stretch (MIT). Ableton Link is a trademark of Ableton AG; Playback Live is not affiliated with Ableton.`,
    plFaqTitle: "❓ <b>Playback Live: FAQ</b>\nPick a topic — or just type your question.",
  },
};

function lang(user) {
  const c = (user && user.language_code) || "";
  return /^(ru|uk|be|kk)/.test(c) ? "ru" : "en";
}

const langMenu = () => kb([[{ text: "🇷🇺 Русский", callback_data: "lang:ru" }, { text: "🇬🇧 English", callback_data: "lang:en" }]]);
const LANG_ASK = "🌐 Выберите язык / Choose your language";

// ------------------------------------------------------------------ Telegram API

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.log(`tg ${method} failed:`, JSON.stringify(j).slice(0, 300));
  return j;
}

/** multipart call (for uploading the bot avatar) */
async function tgForm(env, method, form) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, { method: "POST", body: form });
  const j = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.log(`tg ${method} failed:`, JSON.stringify(j).slice(0, 300));
  return j;
}

const send = (env, chat_id, text, extra = {}) =>
  tg(env, "sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

const kb = (rows) => ({ reply_markup: { inline_keyboard: rows } });
const codeSuffix = (code) => (code ? ":" + code : "");

function mainMenu(t, code) {
  return kb([
    [{ text: "🌐 Язык / Language", callback_data: "langask" }],
    [{ text: t.btnTry, callback_data: "try" }],
    [{ text: t.btnBuy, callback_data: "buy" + codeSuffix(code) }],
    [{ text: t.btnWant, callback_data: "want" }],
    [{ text: t.btnPl, callback_data: "pl" }],
    [{ text: t.btnMyPro, callback_data: "mypro" }, { text: t.btnAbout, callback_data: "about" }],
    [{ text: t.btnFaq, callback_data: "faq" }, { text: t.btnSupport, callback_data: "support" }],
  ]);
}

// ------------------------------------------------------------------ FAQ (automatic answers)
// Free-text questions are matched against these topics by keywords; the best match is answered at once.
// No match → the bot offers to forward the question to the author. Edit answers here; keywords are regexes.
const FAQ = [
  {
    id: "install",
    kw: /установ|устанавл|поставит|install|\bapk\b|неизвестн\w* источник|unknown source/,
    q: { ru: "Как установить приложение?", en: "How do I install the app?" },
    a: {
      ru: "📲 <b>Как установить</b>\n1. Скачайте APK в этом чате: ISL-1 TRY — кнопка «🚀 Скачать ISL-1 TRY», ISL-1 — приходит после оплаты или по /mypro.\n" +
          "2. Откройте файл на телефоне.\n3. Android попросит разрешить установку из неизвестных источников для Telegram или файлового менеджера — разрешите.\n" +
          "4. Нажмите «Установить».\n\nЕсли Google Play Protect предупредит о неизвестном приложении: «Подробнее» → «Всё равно установить».\n" +
          "Пошагово с картинками — в PDF «Install», он приходит вместе с APK.",
      en: "📲 <b>How to install</b>\n1. Get the APK in this chat: ISL-1 TRY — the “🚀 Download ISL-1 TRY” button, ISL-1 — sent after payment or via /mypro.\n" +
          "2. Open the file on your phone.\n3. Android will ask to allow installing from unknown sources for Telegram or your file manager — allow it.\n" +
          "4. Tap “Install”.\n\nIf Google Play Protect warns about an unknown app: “More details” → “Install anyway”.\n" +
          "A step-by-step guide with pictures is in the “Install” PDF that comes with the APK.",
    },
  },
  {
    id: "devices",
    kw: /iphone|айфон|\bios\b|ipad|айпад|apple|эппл|планшет|tablet|требован|requirement|совмест|compatib|подойд|пойд[её]т|поддерж\w* (мой|телефон|устройств)|android ?\d|андроид ?\d|верси\w* андроид|which (phone|device)/,
    q: { ru: "На каких устройствах работает?", en: "Which devices are supported?" },
    a: {
      ru: "📱 ISL-1 работает на <b>Android 10 и новее</b> — телефоны и планшеты. Для iPhone и iPad версии нет.\n\n" +
          "Проще всего проверить своё устройство так: поставьте бесплатную ISL-1 TRY: это та же программа на 10 дней.",
      en: "📱 ISL-1 runs on <b>Android 10 or newer</b> — phones and tablets. There is no iPhone/iPad version.\n\n" +
          "The easiest way to check your device: install the free ISL-1 TRY: the same app for 10 days.",
    },
  },
  {
    id: "try",
    kw: /разниц|отлича|отличи|\btry\b|пробн|триал|trial|10 дн|бесплатн|\bfree\b|отзыв|review|инстаграм|instagram|истек|закончил\w* срок|перестал\w* работ/,
    q: { ru: "Что такое TRY и как получить бесплатно?", en: "What is TRY and how do I get it for free?" },
    a: {
      ru: `🚀 <b>ISL-1 TRY</b> — та же программа со всеми функциями, но работает ${TRIAL_DAYS} дней с первого запуска, потом перестаёт работать.\n\n` +
          `🎁 <b>Бесплатно за отзыв:</b> за эти ${TRIAL_DAYS} дней запишите видеоотзыв со своими впечатлениями в Instagram (в кадре приложение или запись с экрана), отметьте ${INSTAGRAM} и нажмите «🎁 Хочу бесплатно!» в меню. После проверки придёт одноразовый промокод.\n\n` +
          `ISL-1 ставится отдельным приложением рядом с TRY. Чтобы перенести работу, сохраните проект: PRJCT → SAVE, потом LOAD.`,
      en: `🚀 <b>ISL-1 TRY</b> is the same app with all features, but it works for ${TRIAL_DAYS} days from the first launch and then stops.\n\n` +
          `🎁 <b>Free for a review:</b> within these ${TRIAL_DAYS} days post a video review with your impressions on Instagram (the app in frame or a screen recording), tag ${INSTAGRAM} and tap “🎁 I want it for free!” in the menu. After a check you get a one-time promo code.\n\n` +
          `ISL-1 installs as a separate app next to TRY. To move your work, save the project: PRJCT → SAVE, then LOAD.`,
    },
  },
  {
    id: "notreceived",
    kw: /не приш|не получ|после оплат|не приход|не пришл|не отправ|где (мои )?файл|потерял|удалил|оплатил|заплатил|didn.?t (get|receive|come)|not (received|arrived)|where .*(file|apk)|lost|paid/,
    q: { ru: "Оплатил, но файлы не пришли", en: "I paid but did not get the files" },
    a: {
      ru: "📦 Файлы ISL-1 приходят в этот чат сразу после оплаты. Получить их ещё раз можно в любой момент: /mypro или кнопка «📦 Мой ISL-1».\n\n" +
          "Платили в USDT — откройте сообщение со счётом и нажмите «✅ Проверить оплату».\n" +
          "Не помогло — напишите <code>/paysupport</code> и опишите, чем и когда платили.",
      en: "📦 ISL-1 files arrive in this chat right after payment. Get them again any time: /mypro or the “📦 My ISL-1” button.\n\n" +
          "Paid in USDT — open the invoice message and tap “✅ Check payment”.\n" +
          "Still nothing — send <code>/paysupport</code> and say how and when you paid.",
    },
  },
  {
    id: "pay",
    kw: /оплат|заплат|купит|купить|покупк|звезд|звёзд|stars?\b|usdt|крипт|crypto|карт[аоуы]|card|цена|стоит|стоимост|сколько|price|cost|how much|pay|buy/,
    q: { ru: "Как оплатить и сколько стоит?", en: "How do I pay and how much is it?" },
    a: {
      ru: (p) => "💳 <b>Как купить ISL-1</b>\nКнопка «⭐ Купить ISL-1» → выберите способ:\n" +
          "• <b>Telegram Stars</b> ⭐ — звёзды покупаются прямо в Telegram;\n• <b>USDT</b> через @CryptoBot.\n\n" +
          priceLine(p, "ru") + "\nЕсть промокод? <code>/promo КОД</code>",
      en: (p) => "💳 <b>How to buy ISL-1</b>\nTap “⭐ Buy ISL-1” and choose:\n" +
          "• <b>Telegram Stars</b> ⭐ — buy Stars right in Telegram;\n• <b>USDT</b> via @CryptoBot.\n\n" +
          priceLine(p, "en") + "\nHave a promo code? <code>/promo CODE</code>",
    },
  },
  {
    id: "update",
    kw: /обнов|нов\w* верси|update|upgrade|new version|переустан|reinstall|друг\w* (телефон|устройств)|нов\w* (телефон|устройств)|сменил телефон|another (phone|device)|new (phone|device)|перенес|перенос|transfer/,
    q: { ru: "Обновления и новый телефон", en: "Updates and a new phone" },
    a: {
      ru: "🔄 Обновления для владельцев ISL-1 бесплатны: /mypro всегда присылает последнюю версию.\n" +
          "Новую версию ставьте поверх старой — пады, паттерны и настройки сохранятся.\n\n" +
          "Новый телефон: войдите в тот же Telegram-аккаунт → /mypro → установите APK. Проекты переносите файлами .sal (PRJCT → SAVE, потом LOAD на новом телефоне).",
      en: "🔄 Updates are free for ISL-1 owners: /mypro always sends the latest version.\n" +
          "Install the new version over the old one — pads, patterns and settings are kept.\n\n" +
          "New phone: use the same Telegram account → /mypro → install the APK. Move projects as .sal files (PRJCT → SAVE, then LOAD on the new phone).",
    },
  },
  {
    id: "refund",
    kw: /возврат|верн\w* (деньг|оплат|звезд|звёзд)|refund|money back/,
    q: { ru: "Можно ли вернуть оплату?", en: "Can I get a refund?" },
    a: {
      ru: "↩️ Если ISL-1 не запускается на вашем устройстве, напишите в течение 14 дней после покупки: <code>/paysupport ваш текст</code> — оплату вернём.\n" +
          "Перед покупкой советуем проверить бесплатную ISL-1 TRY: это та же программа.",
      en: "↩️ If ISL-1 does not run on your device, write within 14 days of purchase: <code>/paysupport your text</code> — we will refund you.\n" +
          "Please try the free ISL-1 TRY first: it is the same app.",
    },
  },
  {
    id: "link",
    kw: /ableton|абл?етон|\blink\b|линк|синхрон|sync|\blive\b/,
    q: { ru: "Как работает Ableton Link?", en: "How does Ableton Link work?" },
    a: {
      ru: "🔗 Ableton Link: <b>SETUP → Ableton Link</b> → включить.\n" +
          "Телефон и компьютер (или другие Link-приложения) должны быть в одной Wi-Fi сети; в Ableton Live включите LINK слева вверху.\n" +
          "Темп, такт и старт/стоп станут общими. Если звук спешит или отстаёт — подстройте сдвиг задержки там же, в SETUP.",
      en: "🔗 Ableton Link: <b>SETUP → Ableton Link</b> → turn it on.\n" +
          "The phone and the computer (or other Link apps) must be on the same Wi-Fi; in Ableton Live turn on LINK at the top left.\n" +
          "Tempo, bar and start/stop become shared. If the sound is early or late, adjust the latency offset in SETUP.",
    },
  },
  {
    id: "promo",
    kw: /промо|promo|скидк|discount|купон|coupon/,
    q: { ru: "Как ввести промокод?", en: "How do I use a promo code?" },
    a: {
      ru: (p) => "🎟 Отправьте промокод так: <code>/promo КОД</code> — цена пересчитается сразу.\n" + priceLine(p, "ru"),
      en: (p) => "🎟 Send your code like this: <code>/promo CODE</code> — the price updates at once.\n" + priceLine(p, "en"),
    },
  },
  {
    id: "formats",
    kw: /формат|format|\bwav\b|\bmp3\b|flac|aiff|\bogg\b|импорт|import|семпл|сэмпл|sample|запис\w* (звук|с микрофон|микрофон)|микрофон|microphone|экспорт|export/,
    q: { ru: "Какие форматы звука поддерживаются?", en: "Which audio formats are supported?" },
    a: {
      ru: "🎵 <b>Импорт</b>: WAV, AIFF, MP3, FLAC, OGG, AAC/M4A — кнопка IMPORT загружает файл прямо на выбранный пад.\n" +
          "<b>Запись</b>: с микрофона и внутренний звук телефона (кнопка SRC, потом SAMPLE и удерживайте пад), а также звук самого приложения (SRC → SELF).\n" +
          "<b>Экспорт</b>: WAV и MP3 320 кбит/с до 10 минут.",
      en: "🎵 <b>Import</b>: WAV, AIFF, MP3, FLAC, OGG, AAC/M4A — the IMPORT button loads a file straight onto the selected pad.\n" +
          "<b>Recording</b>: microphone and the phone's internal audio (the SRC button, then SAMPLE and hold a pad), plus the app's own sound (SRC → SELF).\n" +
          "<b>Export</b>: WAV and MP3 320 kbps up to 10 minutes.",
    },
  },
  {
    id: "safe",
    kw: /вирус|безопас|virus|malware|\bsafe\b|play protect|google play|play market|play store|плей ?маркет|гугл ?плей|магазин/,
    q: { ru: "Почему нет в Google Play? Это безопасно?", en: "Why not on Google Play? Is it safe?" },
    a: {
      ru: "🛡 ISL-1 распространяется файлом APK через этот бот, в Google Play его нет.\n" +
          "Код приложения полностью открыт (GNU GPL v3), его может проверить любой: " + SOURCE_URL + "\n" +
          "Предупреждение Play Protect о «неизвестном приложении» — стандартное для любых APK не из магазина: «Подробнее» → «Всё равно установить».",
      en: "🛡 ISL-1 is distributed as an APK through this bot; it is not on Google Play.\n" +
          "The source code is fully open (GNU GPL v3) and anyone can check it: " + SOURCE_URL + "\n" +
          "Play Protect's “unknown app” warning is standard for any APK from outside the store: “More details” → “Install anyway”.",
    },
  },
  {
    id: "trouble",
    kw: /вылета|краш|крэш|crash|закрыва|не запуска|не открыва|не работает|завис|тормоз|freez|нет звука|не слышно|без звука|тих|no sound|задержк|опаздыва|latency|lag/,
    q: { ru: "Вылетает, нет звука или задержка", en: "Crashes, no sound or latency" },
    a: {
      ru: "🛠 Что проверить:\n1. Перезапустите приложение: смахните его из недавних и откройте снова.\n2. Нужен Android 10 или новее.\n" +
          "3. Нет звука — громкость телефона, фейдеры SEQ и LOOPER справа, и что на паде есть семпл.\n" +
          "4. Задержка — с проводными наушниками или динамиком она меньше; Bluetooth всегда добавляет задержку.\n\n" +
          "Не помогло — нажмите кнопку ниже и укажите модель телефона и версию Android.",
      en: "🛠 Things to check:\n1. Restart the app: swipe it away from recent apps and open it again.\n2. Android 10 or newer is required.\n" +
          "3. No sound — phone volume, the SEQ and LOOPER faders on the right, and that the pad has a sample.\n" +
          "4. Latency — it is lower with wired headphones or the speaker; Bluetooth always adds delay.\n\n" +
          "Still stuck — tap the button below and include your phone model and Android version.",
    },
  },
  {
    id: "manual",
    kw: /инструкц|руководств|мануал|manual|guide|как пользоват|как работает|как сдела|как записат|how to (use|make)|tutorial|обучени|язык|language|english|английск|русск/,
    q: { ru: "Где руководство? Какой язык?", en: "Where is the manual? Which language?" },
    a: {
      ru: "📖 Руководство пользователя и инструкция по установке приходят вместе с APK на русском и английском. Надписи на панели приложения — на английском.",
      en: "📖 The user manual and the install guide come with the APK in English and Russian. The app panel labels are in English.",
    },
  },
];
const FAQ_GREETING = /^(привет\w*|здравствуй\w*|добр\w* (день|утро|вечер)|хай|hi|hello|hey|салам\w*|start|старт|меню|menu)[!. ]*$/;

// JS \w and \b know only Latin letters: let \w also match Cyrillic, and treat ё as е.
const faqRe = (re) => new RegExp(re.source.replace(/\\w/g, "[\\wа-яё]").replace(/ё/g, "е"), "g");

// Playback Live topics: answered from its own FAQ menu and matched in free text by Playback-specific words.
const PL_FAQ = [
  {
    id: "plinstall", pl: true,
    kw: /playback\w*.*(установ|install)|(установ|install)\w*.*playback|плейбек\w*.*установ/,
    q: { ru: "Как установить Playback Live?", en: "How do I install Playback Live?" },
    a: {
      ru: "📲 <b>Установка Playback Live</b>\n1. Коснитесь APK в этом чате: TRY — кнопка «🚀 Скачать Playback Live TRY», полная версия — после оплаты или по /myplayback.\n" +
          "2. Android попросит разрешить установку из Telegram — разрешите.\n3. «Установить» → «Открыть».\n\n" +
          "Если Google Play Защита предупредит: «Подробнее» → «Всё равно установить». Пошагово — в PDF «Playback_Live_Install».",
      en: "📲 <b>Installing Playback Live</b>\n1. Tap the APK in this chat: TRY — the “🚀 Download Playback Live TRY” button, full version — after payment or via /myplayback.\n" +
          "2. Android asks to allow installs from Telegram — allow it.\n3. “Install” → “Open”.\n\n" +
          "If Google Play Protect warns: “More details” → “Install anyway”. Step by step — in the “Playback_Live_Install” PDF.",
    },
  },
  {
    id: "plcard", pl: true,
    kw: /звуков\w* карт|аудио ?интерфейс|audio interface|sound card|traktor|focusrite|behringer|\busb\b|otg|выход\w* 3|наушник\w*.*клик|клик.*наушник|прям\w* usb|direct usb/,
    q: { ru: "Какие звуковые карты подходят?", en: "Which audio interfaces work?" },
    a: {
      ru: "🔌 Playback Live работает с USB-картами, которые Android видит как аудиоустройство (class compliant), через переходник USB-C (OTG). Без карты звук идёт в динамик или наушники телефона.\n\n" +
          "Проверено на <b>Traktor Audio 2 MK2</b> в режиме «Прямой USB»: мастер на 1-2, наушники на 3-4. Если у вас 4 выхода и звук с 3-4 слышен и на 1-2 — в настройках выберите <b>Режим каналов карты → Прямой USB</b>.\n\n" +
          "Лучший способ проверить свою карту — бесплатная Playback Live TRY и кнопка «Тест выходов» в настройках.",
      en: "🔌 Playback Live works with USB interfaces Android sees as audio devices (class compliant), through a USB-C (OTG) adapter. Without an interface the sound goes to the phone speaker or headphones.\n\n" +
          "Tested with <b>Traktor Audio 2 MK2</b> in “Direct USB” mode: master on 1-2, headphones on 3-4. If you have 4 outputs and the sound of 3-4 is also heard on 1-2, choose <b>Card channel mode → Direct USB</b> in the settings.\n\n" +
          "The best way to check your interface is the free Playback Live TRY and the “Output test” button in the settings.",
    },
  },
  {
    id: "pltry", pl: true,
    kw: /5 песен|пять песен|5 songs|five songs|playback\w* try|огранич\w*.*пес|song limit/,
    q: { ru: "Чем TRY отличается от полной?", en: "TRY vs the full version?" },
    a: (p) => ({
      ru: `🚀 В <b>Playback Live TRY</b> работают все функции, срок не ограничен, но можно добавить не больше <b>${PL_MAX_SONGS} песен</b>. Полная версия — без ограничений, $${p.usd} · ${p.stars} ⭐: /buyplayback\n\n` +
          "TRY и полная — разные приложения, их можно поставить рядом. Песни из TRY в полную версию нужно добавить заново.",
      en: `🚀 <b>Playback Live TRY</b> has every feature and no time limit, but up to <b>${PL_MAX_SONGS} songs</b>. The full version has no limits, $${p.usd} · ${p.stars} ⭐: /buyplayback\n\n` +
          "TRY and the full version are separate apps and can be installed side by side. Songs from TRY must be added again in the full version.",
    }),
  },
  {
    id: "plclicks", pl: true,
    kw: /щелч|треск|заика|пропуск\w* звук|dropout|click\w* and|crackl|glitch|буфер|buffer|latency|задержк/,
    q: { ru: "Щелчки и пропуски звука", en: "Clicks and dropouts" },
    a: {
      ru: "🎧 Увеличьте <b>Буфер</b> в настройках (80 или 160 мс). Блок «Надёжность звука» считает сбои, а кнопка «Отчёт о карте» соберёт данные о карте и телефоне — пришлите файл через /support.\n\nПеред концертом включите «Не беспокоить» и закройте лишние приложения.",
      en: "🎧 Increase the <b>Buffer</b> in the settings (80 or 160 ms). The “Audio reliability” block counts dropouts, and “Card report” collects data about the interface and the phone — send the file via /support.\n\nBefore a show turn on Do Not Disturb and close other apps.",
    },
  },
  {
    id: "plupdate", pl: true,
    kw: /playback\w*.*(обнов|update|верси)|(обнов|update)\w*.*playback/,
    q: { ru: "Как обновить Playback Live?", en: "How do I update Playback Live?" },
    a: {
      ru: "🔄 Откройте новый APK и нажмите «Обновить» — поверх старой версии. Песни, плейлисты и настройки сохранятся. Не удаляйте приложение перед обновлением: Android сотрёт его данные. Файлы всегда здесь: /myplayback",
      en: "🔄 Open the new APK and tap “Update” — over the old version. Songs, playlists and settings are kept. Do not uninstall before updating: Android erases the app data. Files are always here: /myplayback",
    },
  },
];

function plFaqMenu(t, lc) {
  return kb([...PL_FAQ.map((f) => [{ text: f.q[lc], callback_data: "plfaq:" + f.id }]), [{ text: t.btnAsk, callback_data: "askhow" }], [{ text: t.btnPl, callback_data: "pl" }]]);
}

function faqMatch(text) {
  const s = text.toLowerCase().replace(/ё/g, "е");
  let best = null, bestScore = 0;
  for (const f of [...FAQ, ...PL_FAQ]) {
    const re = faqRe(f.kw);
    const score = (s.match(re) || []).length;
    if (score > bestScore) { best = f; bestScore = score; }
  }
  return best;
}

function faqAnswer(env, f, lc, code = "") {
  if (typeof f.a === "function") return f.a(f.pl ? plPrice(env, code) : price(env, code))[lc];
  const a = f.a[lc];
  return typeof a === "function" ? a(f.pl ? plPrice(env, code) : price(env, code)) : a;
}

function faqMenu(t, lc) {
  return kb([...FAQ.map((f) => [{ text: f.q[lc], callback_data: "faq:" + f.id }]), [{ text: t.btnAsk, callback_data: "askhow" }]]);
}

/** Free text from a buyer: answer from the FAQ, or offer to forward the question to the author. */
async function onFreeText(env, m, t, text) {
  const lc = lang(m.from);
  const chat = m.chat.id;
  if (text.length < 2 || faqRe(FAQ_GREETING).test(text.toLowerCase().replace(/ё/g, "е"))) return welcome(env, chat, t, "");
  await env.DB.put("q:" + m.from.id, text.slice(0, 3500), { expirationTtl: 86400 });
  const f = faqMatch(text);
  if (f) {
    return send(env, chat, faqAnswer(env, f, lc) + "\n\n" + t.faqHelped, kb([
      [{ text: t.btnAskAuthor, callback_data: "ask" }],
      f.pl ? [{ text: t.btnFaq, callback_data: "plfaq" }, { text: t.btnPl, callback_data: "pl" }]
           : [{ text: t.btnFaq, callback_data: "faq" }, { text: t.btnMenu, callback_data: "menu" }],
    ]));
  }
  return send(env, chat, t.faqNoMatch, kb([
    [{ text: t.btnAskAuthor, callback_data: "ask" }],
    [{ text: t.btnFaq, callback_data: "faq" }, { text: t.btnMenu, callback_data: "menu" }],
  ]));
}

// ------------------------------------------------------------------ storage helpers

async function isAdmin(env, id) {
  const fixed = String(env.ADMIN_ID || "").trim();
  if (fixed) return String(id) === fixed;
  return String(id) === String((await env.DB.get("admin")) || "");
}
async function adminChat(env) {
  return String(env.ADMIN_ID || "").trim() || (await env.DB.get("admin"));
}

async function getFileIds(env, kind) {
  return Promise.all(KIT[kind].map((k) => env.DB.get("file:" + k)));
}

async function sendKit(env, chatId, kind, t) {
  const ids = await getFileIds(env, kind);
  if (ids.slice(0, KIT_REQUIRED[kind]).some((v) => !v)) {
    await send(env, chatId, t.notReady);
    const a = await adminChat(env);
    if (a) await send(env, a, `⚠️ Нет файла для ${KIT_NAME[kind]} — пришлите его боту, список: /files`);
    return false;
  }
  const docs = ids.filter(Boolean);
  const media = docs.map((id, i) => ({
    type: "document",
    media: id,
    ...(i === docs.length - 1 ? { caption: `${KIT_NAME[kind]} ${isPlKit(kind) ? PL_VERSION : VERSION} · ${isPlKit(kind) ? PL_SOURCE_URL : SOURCE_URL}` } : {}),
  }));
  if (media.length === 1) await tg(env, "sendDocument", { chat_id: chatId, document: media[0].media, caption: media[0].caption });
  else await tg(env, "sendMediaGroup", { chat_id: chatId, media });
  return true;
}

// Purchase records: "buyer:<id>" — ISL-1, "plbuyer:<id>" — Playback Live.
const BUYER = (pr) => (pr === "pl" ? "plbuyer:" : "buyer:");

async function getPurchase(env, userId, pr = "isl") {
  const v = await env.DB.get(BUYER(pr) + userId);
  return v ? JSON.parse(v) : null;
}

/** Record a purchase once and deliver. `ref` is unique per payment (charge id / invoice id). */
async function completePurchase(env, user, chatId, method, ref, amount, promo = "", resendIfDone = true, pr = "isl") {
  const t = T[lang(user)];
  const kit = pr === "pl" ? "pl_full" : "full";
  const refKey = "paid:" + method + ":" + ref;
  if (await env.DB.get(refKey)) {
    if (resendIfDone && (await sendKit(env, chatId, kit, t))) await trackProDownload(env, user, pr);
    return;
  }
  const rec = { ...contactOf(user), method, ref: String(ref), amount: String(amount), promo, date: new Date().toISOString(), ...(pr === "pl" ? { product: "pl" } : {}) };
  await env.DB.put(refKey, JSON.stringify(rec));
  await env.DB.put(BUYER(pr) + user.id, JSON.stringify(rec));
  await trackSale(env, method, amount, pr);
  await send(env, chatId, pr === "pl" ? t.plThanks : t.thanks);
  if (await sendKit(env, chatId, kit, t)) await trackProDownload(env, user, pr);
  const a = await adminChat(env);
  if (a) {
    const who = user.username ? "@" + user.username : user.first_name || "";
    await send(env, a,
      `💰 Продажа ${pr === "pl" ? "Playback Live" : "ISL-1"}: ${escapeHtml(amount)} ${method === "stars" ? "⭐" : method === "usdt" ? "USDT" : ""}` +
      (promo ? ` · промокод ${escapeHtml(promo)}` : "") +
      ` от ${escapeHtml(who)} (<code>${user.id}</code>)\nref: <code>${escapeHtml(String(ref))}</code>`);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

// ------------------------------------------------------------------ statistics and contacts (admin only)
// One KV record "stats" with totals and per-month numbers (Moscow time). Contacts: "try:<id>" downloaded TRY,
// "reviewer:<id>" got ISL-1 for a review, "buyer:<id>" bought.
// The admin's own downloads are not counted.
const STAR_PAYOUT_USD = 0.013;   // ≈ what one Star brings on withdrawal via Fragment (override with env STAR_PAYOUT_USD)

const monthKey = (d = new Date(Date.now())) => new Date(d.getTime() + 3 * 3600e3).toISOString().slice(0, 7);
const emptyBlock = () => ({ tryDl: 0, tryUsers: 0, reviewN: 0, proDl: 0, starsN: 0, starsSum: 0, usdtN: 0, usdtSum: 0, manualN: 0, refundN: 0, refundStars: 0 });
// Playback Live numbers live in the same blocks under "pl*" names (added lazily, old records have none).
const PL_FIELDS = ["plTryDl", "plTryUsers", "plDl", "plStarsN", "plStarsSum", "plUsdtN", "plUsdtSum", "plManualN", "plRefundN", "plRefundStars"];
const plGet = (b, k) => b[k] || 0;

async function getStats(env) {
  const raw = await env.DB.get("stats");
  if (raw) return JSON.parse(raw);
  // First run: rebuild sales from the payments already recorded.
  const s = { total: emptyBlock(), months: {} };
  for (const name of await listKeys(env, "paid:")) {
    const rec = JSON.parse((await env.DB.get(name)) || "null");
    if (rec) addSale(s, rec.method, Number(rec.amount) || 0, rec.date ? new Date(rec.date) : undefined, rec.product === "pl" ? "pl" : "isl");
  }
  return s;
}

function bump(s, fn, date) {
  fn(s.total);
  const m = monthKey(date);
  s.months[m] = s.months[m] || emptyBlock();
  fn(s.months[m]);
}

function addSale(s, method, amount, date, pr = "isl") {
  if (pr === "pl") {
    return bump(s, (b) => {
      if (method === "stars") { b.plStarsN = plGet(b, "plStarsN") + 1; b.plStarsSum = plGet(b, "plStarsSum") + amount; }
      else if (method === "usdt") { b.plUsdtN = plGet(b, "plUsdtN") + 1; b.plUsdtSum = Math.round((plGet(b, "plUsdtSum") + amount) * 100) / 100; }
      else b.plManualN = plGet(b, "plManualN") + 1;
    }, date);
  }
  bump(s, (b) => {
    if (method === "stars") { b.starsN++; b.starsSum += amount; }
    else if (method === "usdt") { b.usdtN++; b.usdtSum = Math.round((b.usdtSum + amount) * 100) / 100; }
    else b.manualN++;
  }, date);
}

async function saveStats(env, s) {
  // keep the last 24 months
  const keys = Object.keys(s.months).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - 24))) delete s.months[k];
  await env.DB.put("stats", JSON.stringify(s));
}

async function listKeys(env, prefix) {
  const out = [];
  let cursor;
  do {
    const r = await env.DB.list({ prefix, cursor });
    out.push(...r.keys.map((k) => k.name));
    cursor = r.list_complete ? undefined : r.cursor;
  } while (cursor);
  return out;
}

const contactOf = (user) => ({
  user_id: user.id, username: user.username || "", first_name: user.first_name || "", last_name: user.last_name || "",
  language: user.language_code || "",
});

/** A TRY kit was delivered: count it and remember the contact ("try:<id>" ISL-1, "pltry:<id>" Playback Live). */
async function trackTry(env, user, pr = "isl") {
  if (!user || (await isAdmin(env, user.id))) return;
  const key = (pr === "pl" ? "pltry:" : "try:") + user.id;
  const old = JSON.parse((await env.DB.get(key)) || "null");
  const now = new Date(Date.now()).toISOString();
  await env.DB.put(key, JSON.stringify({ ...contactOf(user), first_date: old ? old.first_date : now, last_date: now, downloads: (old ? old.downloads : 0) + 1 }));
  const s = await getStats(env);
  if (pr === "pl") bump(s, (b) => { b.plTryDl = plGet(b, "plTryDl") + 1; if (!old) b.plTryUsers = plGet(b, "plTryUsers") + 1; });
  else bump(s, (b) => { b.tryDl = (b.tryDl || 0) + 1; if (!old) b.tryUsers = (b.tryUsers || 0) + 1; });
  await saveStats(env, s);
}

async function trackReview(env, pr = "isl") {
  const s = await getStats(env);
  bump(s, pr === "pl" ? (b) => { b.plReviewN = plGet(b, "plReviewN") + 1; } : (b) => { b.reviewN = (b.reviewN || 0) + 1; });
  await saveStats(env, s);
}

/** A full ISL-1 kit was delivered (purchase, review or /mypro). */
async function trackProDownload(env, user, pr = "isl") {
  if (!user || (await isAdmin(env, user.id))) return;
  const s = await getStats(env);
  bump(s, pr === "pl" ? (b) => { b.plDl = plGet(b, "plDl") + 1; } : (b) => { b.proDl++; });
  await saveStats(env, s);
}

async function trackSale(env, method, amount, pr = "isl") {
  const s = await getStats(env);
  addSale(s, method, Number(amount) || 0, undefined, pr);
  await saveStats(env, s);
}

async function trackRefund(env, stars, pr = "isl") {
  const s = await getStats(env);
  bump(s, pr === "pl"
    ? (b) => { b.plRefundN = plGet(b, "plRefundN") + 1; b.plRefundStars = plGet(b, "plRefundStars") + (Number(stars) || 0); }
    : (b) => { b.refundN++; b.refundStars += Number(stars) || 0; });
  await saveStats(env, s);
}

const MONTHS_RU = ["январь", "февраль", "март", "апрель", "май", "июнь", "июль", "август", "сентябрь", "октябрь", "ноябрь", "декабрь"];

const money = (x) => (Math.round(x * 100) / 100).toFixed(2);

function statsBlock(env, b) {
  const rate = Number(env.STAR_PAYOUT_USD) || STAR_PAYOUT_USD;
  const netStars = b.starsSum - b.refundStars;
  const starsUsd = netStars * rate;
  return `🚀 TRY — скачиваний: <b>${b.tryDl || 0}</b> · людей: ${b.tryUsers || 0}\n` +
    `🎁 За отзыв: <b>${b.reviewN || 0}</b>\n` +
    `💎 ISL-1 — продаж: <b>${b.starsN + b.usdtN}</b>` + (b.manualN ? ` · выдано вручную: ${b.manualN}` : "") + ` · выдач файлов: ${b.proDl}\n` +
    `⭐ Stars: <b>${netStars} ⭐</b> · продаж: ${b.starsN}` + (b.refundN ? ` · возвратов: ${b.refundN} (−${b.refundStars} ⭐)` : "") + ` · ≈ $${money(starsUsd)} к выводу\n` +
    `💵 USDT: <b>${money(b.usdtSum)}</b> · продаж: ${b.usdtN}\n` +
    plStatsLines(b, rate) +
    `💰 Итого ≈ <b>$${money(starsUsd + b.usdtSum + (plGet(b, "plStarsSum") - plGet(b, "plRefundStars")) * rate + plGet(b, "plUsdtSum"))}</b>`;
}

function plStatsLines(b, rate) {
  const net = plGet(b, "plStarsSum") - plGet(b, "plRefundStars");
  return `🎤 Playback Live — TRY: <b>${plGet(b, "plTryDl")}</b> · людей: ${plGet(b, "plTryUsers")} · за отзыв: ${plGet(b, "plReviewN")} · ` +
    `продаж: <b>${plGet(b, "plStarsN") + plGet(b, "plUsdtN")}</b>` + (plGet(b, "plManualN") ? ` · вручную: ${plGet(b, "plManualN")}` : "") +
    ` · ⭐ ${net}` + (plGet(b, "plRefundN") ? ` (возвратов ${plGet(b, "plRefundN")})` : "") + ` · USDT ${money(plGet(b, "plUsdtSum"))} · ≈ $${money(net * rate + plGet(b, "plUsdtSum"))}\n`;
}

async function showStats(env, chat) {
  const s = await getStats(env);
  const m = monthKey();
  const cur = s.months[m] || emptyBlock();
  const [, mm] = m.split("-");
  const tryContacts = (await listKeys(env, "try:")).length;
  const reviewers = (await listKeys(env, "reviewer:")).length;
  const buyers = (await listKeys(env, "buyer:")).length;
  const plTry = (await listKeys(env, "pltry:")).length;
  const plBuyers = (await listKeys(env, "plbuyer:")).length;
  const plReviewers = (await listKeys(env, "plreviewer:")).length;
  return send(env, chat,
    `📊 <b>Статистика ISL-1</b>\n\n<b>За всё время</b>\n${statsBlock(env, s.total)}\n\n` +
    `<b>За ${MONTHS_RU[Number(mm) - 1]}</b>\n${statsBlock(env, cur)}\n\n` +
    `👥 Контакты ISL-1: скачали TRY — ${tryContacts}, за отзыв — ${reviewers}, купили — ${buyers}.\n` +
    `🎤 Playback Live: скачали TRY — ${plTry}, за отзыв — ${plReviewers}, купили — ${plBuyers}. Списки: /list, таблицы: /contacts\n` +
    `<i>Stars в долларах — примерно, по курсу вывода ~$${Number(env.STAR_PAYOUT_USD) || STAR_PAYOUT_USD} за ⭐; Stars можно вывести через 21 день после оплаты.</i>`);
}

function csv(rows, cols) {
  const cell = (v) => {
    const s = String(v == null ? "" : v);
    return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return "﻿" + [cols.join(";"), ...rows.map((r) => cols.map((c) => cell(r[c])).join(";"))].join("\r\n") + "\r\n";
}

async function sendCsv(env, chat, name, text, caption) {
  const form = new FormData();
  form.append("chat_id", String(chat));
  form.append("caption", caption);
  form.append("document", new Blob([text], { type: "text/csv" }), name);
  return tgForm(env, "sendDocument", form);
}

const LISTS = {
  try: { prefix: "try:", title: "🚀 Скачали TRY", file: "ISL-1_TRY", date: "last_date",
         cols: ["user_id", "username", "first_name", "last_name", "language", "first_date", "last_date", "downloads"] },
  review: { prefix: "reviewer:", title: "🎁 Скачали за отзыв", file: "ISL-1_review", date: "date",
            cols: ["user_id", "username", "first_name", "last_name", "language", "date", "instagram", "code"] },
  buy: { prefix: "buyer:", title: "💎 Купили", file: "ISL-1_buyers", date: "date",
         cols: ["user_id", "username", "first_name", "last_name", "language", "date", "method", "amount", "promo", "ref"] },
  pltry: { prefix: "pltry:", title: "🎤 Скачали Playback Live TRY", file: "Playback_Live_TRY", date: "last_date",
           cols: ["user_id", "username", "first_name", "last_name", "language", "first_date", "last_date", "downloads"] },
  plreview: { prefix: "plreviewer:", title: "🎤 Playback Live за отзыв", file: "Playback_Live_review", date: "date",
              cols: ["user_id", "username", "first_name", "last_name", "language", "date", "instagram", "code"] },
  plbuy: { prefix: "plbuyer:", title: "🎤 Купили Playback Live", file: "Playback_Live_buyers", date: "date",
           cols: ["user_id", "username", "first_name", "last_name", "language", "date", "method", "amount", "promo", "ref"] },
};

async function listRows(env, l) {
  const rows = [];
  for (const k of await listKeys(env, l.prefix)) { const v = await env.DB.get(k); if (v) rows.push(JSON.parse(v)); }
  return rows.sort((a, b) => String(b[l.date]).localeCompare(String(a[l.date])));
}

/** /contacts [try|review|buy] — the contact lists as CSV files (open in Excel / Numbers / Google Sheets). */
async function sendContacts(env, chat, which) {
  const day = new Date(Date.now()).toISOString().slice(0, 10);
  const names = LISTS[which] ? [which] : Object.keys(LISTS);
  for (const n of names) {
    const l = LISTS[n];
    const rows = await listRows(env, l);
    await sendCsv(env, chat, `${l.file}_${day}.csv`, csv(rows, l.cols), `${l.title}: ${rows.length}`);
  }
}

/** /list [try|review|buy] — the latest people of a category right in the chat. */
async function showList(env, chat, which) {
  const l = LISTS[which];
  if (!l) return send(env, chat, "Какой список показать?", listsMenu());
  const rows = await listRows(env, l);
  const line = (r) => {
    const who = r.username ? "@" + escapeHtml(r.username) : escapeHtml([r.first_name, r.last_name].filter(Boolean).join(" ") || "без имени");
    const ig = r.instagram ? ` · IG @${escapeHtml(r.instagram)}` : "";
    return `${who} · <code>${r.user_id}</code> · ${String(r[l.date] || "").slice(0, 10)}${ig}`;
  };
  return send(env, chat,
    `<b>${l.title}: ${rows.length}</b>\n` + (rows.slice(0, 50).map(line).join("\n") || "пока никого") +
    (rows.length > 50 ? `\n… показаны последние 50, полный список: /contacts ${which}` : ""));
}

function listsMenu() {
  return kb([
    [{ text: LISTS.try.title, callback_data: "adm:try" }],
    [{ text: LISTS.review.title, callback_data: "adm:review" }],
    [{ text: LISTS.buy.title, callback_data: "adm:buy" }],
    [{ text: LISTS.pltry.title, callback_data: "adm:pltry" }],
    [{ text: LISTS.plreview.title, callback_data: "adm:plreview" }],
    [{ text: LISTS.plbuy.title, callback_data: "adm:plbuy" }],
    [{ text: "📬 Заявки на отзыв", callback_data: "adm:req" }],
  ]);
}

// ------------------------------------------------------------------ new version announcement
// /broadcast — preview of the message about the new version and a button that sends it to everyone who
// downloaded any version (TRY, review, purchase), each in their language and once per version.
// Telegram calls per run are limited, so it goes in batches: the admin presses «Дальше» until everyone has it.
// "news:<VERSION>:<id>" — this person already got the announcement.
const NEWS_VIDEO = "https://youtu.be/NbsAly-ql-M";
const BC_BATCH = 35;
const NEWS = {
  ru: {
    text: `🎛 <b>Вышел ISL-1 ${VERSION}!</b> Обновитесь — это бесплатно.\n\n` +
      `• <b>iLOOPER</b> — записывает только новую партию, лупы продолжают играть\n` +
      `• <b>LIVE REC</b> — запись всего выступления в WAV 24 бит\n` +
      `• <b>EQ</b> на каждом пэде и <b>PreLC</b> — срез низа перед семплированием\n` +
      `• без фазинга при дозаписи, барабаны не проседают под лупами\n\n` +
      `🎬 Видео об обновлении: ${NEWS_VIDEO}\n\n` +
      `Нажмите кнопку ниже и установите новую версию поверх старой — пады, паттерны и настройки сохранятся.`,
    full: "📥 Получить ISL-1 " + VERSION,
    try: "📥 Получить ISL-1 TRY " + VERSION,
  },
  en: {
    text: `🎛 <b>ISL-1 ${VERSION} is out!</b> The update is free.\n\n` +
      `• <b>iLOOPER</b> records only the new part while your loops keep playing\n` +
      `• <b>LIVE REC</b> records your whole jam to 24-bit WAV\n` +
      `• <b>EQ</b> on every pad and <b>PreLC</b>, a low cut before sampling\n` +
      `• no phasing when you overdub, drums no longer dip under loops\n\n` +
      `🎬 Video about the update: ${NEWS_VIDEO}\n\n` +
      `Tap the button below and install the new version over the old one — pads, patterns and settings are kept.`,
    full: "📥 Get ISL-1 " + VERSION,
    try: "📥 Get ISL-1 TRY " + VERSION,
  },
};

function newsMessage(lc, full) {
  const n = NEWS[lc];
  return [n.text, { disable_web_page_preview: false, ...kb([[{ text: full ? n.full : n.try, callback_data: full ? "mypro" : "try" }], [{ text: "🎬 YouTube", url: NEWS_VIDEO }]]) }];
}

/** Everyone who downloaded any version, minus the author: id → { full, record key }. */
async function newsRecipients(env) {
  const out = new Map();
  for (const [prefix, full] of [["try:", false], ["reviewer:", true], ["buyer:", true]]) {
    for (const k of await listKeys(env, prefix)) {
      const id = k.slice(prefix.length);
      if (!/^\d+$/.test(id) || (await isAdmin(env, id))) continue;
      const old = out.get(id);
      out.set(id, { full: full || (old ? old.full : false), key: old ? old.key : k });
    }
  }
  return out;
}

async function newsPending(env) {
  const all = await newsRecipients(env);
  const left = [];
  for (const [id, r] of all) if (!(await env.DB.get(`news:${VERSION}:${id}`))) left.push([id, r]);
  return { all, left };
}

async function newsLang(env, id, key) {
  const saved = await env.DB.get("lang:" + id);
  if (saved === "ru" || saved === "en") return saved;
  const rec = JSON.parse((await env.DB.get(key)) || "{}");
  return lang({ language_code: rec.language });
}

/** /broadcast: both versions of the message as they will look, and the count. */
async function newsPreview(env, chat) {
  const { all, left } = await newsPending(env);
  for (const lc of ["ru", "en"]) await send(env, chat, ...newsMessage(lc, true));
  const full = left.filter(([, r]) => r.full).length;
  return send(env, chat,
    `Выше — сообщение о версии ${VERSION} (у скачавших TRY кнопка ведёт на TRY).\n` +
    `Получат: <b>${left.length}</b> (полная версия: ${full}, TRY: ${left.length - full}). Уже получили: ${all.size - left.length}.`,
    left.length ? kb([[{ text: `✅ Разослать ${left.length}`, callback_data: "bc:go" }]]) : {});
}

/** One batch of the announcement; the button continues with the next one. */
async function newsSend(env, chat) {
  const { left } = await newsPending(env);
  if (!left.length) return send(env, chat, `Сообщение о версии ${VERSION} уже получили все ✅`);
  let ok = 0, failed = 0;
  for (const [id, r] of left.slice(0, BC_BATCH)) {
    const res = await send(env, id, ...newsMessage(await newsLang(env, id, r.key), r.full));
    if (res.ok) ok++; else failed++;   // заблокировал бота или удалил аккаунт — больше не пробуем
    await env.DB.put(`news:${VERSION}:${id}`, res.ok ? "1" : "failed");
  }
  const rest = left.length - ok - failed;
  return send(env, chat,
    `Отправлено: ${ok}` + (failed ? `, не доставлено: ${failed} (заблокировали бота)` : "") + `. Осталось: ${rest}.`,
    rest ? kb([[{ text: `▶ Дальше (${Math.min(rest, BC_BATCH)})`, callback_data: "bc:go" }]]) : {});
}

// ------------------------------------------------------------------ Playback Live announcement
// /announce — preview of the Playback Live announcement (photo "Playback_Live_announce.jpg" + text) and a button
// that sends it in batches to everyone who downloaded ISL-1 (TRY, review, purchase), each in their language, once.
// People who already have Playback Live are skipped. "plnews:<id>" — this person already got it.
const PL_NEWS = {
  ru: (link) =>
    `🎤 <b>Новое приложение от SALYCH MUSIC — Playback Live</b>\n\n` +
    `Для живых выступлений под фонограмму на Android 10+:\n` +
    `• стемы песни — каждый трек на свой выход звуковой карты, клик и подсказки — в наушники\n` +
    `• экран для сцены: волна песни, переходы и пауза ровно по тактам, локаторы\n` +
    `• смена темпа и тональности без искажений, метроном, Ableton Link\n\n` +
    `🚀 Бесплатная TRY — все функции, до ${PL_MAX_SONGS} песен. Полная версия — $4.99.\n` +
    `👉 ${link}\n\n` +
    `С уважением, ${INSTAGRAM}`,
  en: (link) =>
    `🎤 <b>A new app from SALYCH MUSIC — Playback Live</b>\n\n` +
    `For live shows with backing tracks on Android 10+:\n` +
    `• song stems — every track to its own output of your audio interface, click and cues to the headphones\n` +
    `• a stage screen: song waveform, jumps and pause exactly on the bar, locators\n` +
    `• tempo and key change without artifacts, metronome, Ableton Link\n\n` +
    `🚀 Free TRY — all features, up to ${PL_MAX_SONGS} songs. Full version — $4.99.\n` +
    `👉 ${link}\n\n` +
    `Best regards, ${INSTAGRAM}`,
};
const PL_NEWS_BTN = { ru: ["🚀 Скачать Playback Live TRY", "🎤 Подробнее"], en: ["🚀 Download Playback Live TRY", "🎤 More"] };

async function plNewsSend1(env, chat, lc) {
  const me = (await env.DB.get("me")) || "";
  const text = PL_NEWS[lc](me ? `https://t.me/${me}?start=pl` : PL_SOURCE_URL);
  const markup = kb([[{ text: PL_NEWS_BTN[lc][0], callback_data: "pltry" }], [{ text: PL_NEWS_BTN[lc][1], callback_data: "pl" }]]);
  const photo = await env.DB.get("img:pl_announce");
  if (photo) return tg(env, "sendPhoto", { chat_id: chat, photo, caption: text, parse_mode: "HTML", ...markup });
  return send(env, chat, text, markup);
}

async function plNewsPending(env) {
  const all = await newsRecipients(env);
  const left = [];
  for (const [id, r] of all) {
    if (await env.DB.get("plnews:" + id)) continue;
    if ((await env.DB.get("pltry:" + id)) || (await hasFull(env, id, "pl"))) continue;
    left.push([id, r]);
  }
  return { all, left };
}

async function plNewsPreview(env, chat) {
  const { left } = await plNewsPending(env);
  for (const lc of ["ru", "en"]) await plNewsSend1(env, chat, lc);
  const pic = await env.DB.get("img:pl_announce");
  return send(env, chat,
    `Выше — анонс Playback Live на русском и английском${pic ? "" : " (картинки нет: пришлите файл Playback_Live_announce.jpg)"}.\n` +
    `Получат: <b>${left.length}</b> — все, кто скачивал ISL-1, кроме тех, у кого уже есть Playback Live.`,
    left.length ? kb([[{ text: `✅ Разослать ${left.length}`, callback_data: "plbc:go" }]]) : {});
}

async function plNewsSend(env, chat) {
  const { left } = await plNewsPending(env);
  if (!left.length) return send(env, chat, "Анонс Playback Live уже получили все ✅");
  let ok = 0, failed = 0;
  for (const [id, r] of left.slice(0, BC_BATCH)) {
    const res = await plNewsSend1(env, id, await newsLang(env, id, r.key));
    if (res.ok) ok++; else failed++;
    await env.DB.put("plnews:" + id, res.ok ? "1" : "failed");
  }
  const rest = left.length - ok - failed;
  return send(env, chat,
    `Анонс: отправлено ${ok}` + (failed ? `, не доставлено: ${failed} (заблокировали бота)` : "") + `. Осталось: ${rest}.`,
    rest ? kb([[{ text: `▶ Дальше (${Math.min(rest, BC_BATCH)})`, callback_data: "plbc:go" }]]) : {});
}

// ------------------------------------------------------------------ free ISL-1 for a video review
// "ig:<id>"  the bot waits for this person's Instagram (1 hour)
// "req:<id>" request: status pending / approved / rejected
// "code:<CODE>" one-time promo code; "reviewer:<id>" a person who redeemed one

const parseInstagram = (text) => {
  const s = String(text).trim().replace(/^https?:\/\/(www\.)?instagram\.com\//i, "").replace(/^@/, "").split(/[/?#]/)[0];
  return /^[A-Za-z0-9._]{1,30}$/.test(s) ? s.toLowerCase() : "";
};
const normCode = (s) => String(s || "").trim().toUpperCase();
// Review flow for both apps. ISL-1: "ig:", "req:", "reviewer:", codes ISL-XXXX-XXXX.
// Playback Live: "plig:", "plreq:", "plreviewer:", codes PLL-XXXX-XXXX. Codes of both live under "code:<CODE>".
const RV = {
  isl: { ig: "ig:", req: "req:", rev: "reviewer:", pre: "ISL", name: "ISL-1", ok: "rv_ok", no: "rv_no", redeem: "redeem", kit: "full" },
  pl: { ig: "plig:", req: "plreq:", rev: "plreviewer:", pre: "PLL", name: "Playback Live", ok: "plrv_ok", no: "plrv_no", redeem: "plredeem", kit: "pl_full" },
};
const isReviewCode = (s) => /^(ISL|PLL)-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(normCode(s));
const codeProduct = (s) => (normCode(s).startsWith("PLL-") ? "pl" : "isl");

function newCode(pr = "isl") {
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";   // no 0/O, 1/I
  const b = crypto.getRandomValues(new Uint8Array(8));
  const p = [...b].map((x) => abc[x % abc.length]).join("");
  return `${RV[pr].pre}-${p.slice(0, 4)}-${p.slice(4)}`;
}

const hasFull = async (env, id, pr = "isl") => !!((await getPurchase(env, id, pr)) || (await env.DB.get(RV[pr].rev + id)));

async function getRequest(env, id, pr = "isl") {
  return JSON.parse((await env.DB.get(RV[pr].req + id)) || "null");
}

async function wantFree(env, user, chat, t, pr = "isl") {
  const v = RV[pr];
  if (await hasFull(env, user.id, pr)) return send(env, chat, pr === "pl" ? t.plWantHave : t.wantHave);
  const r = await getRequest(env, user.id, pr);
  if (r && r.status === "pending") return send(env, chat, t.wantPending);
  if (r && r.status === "approved") return send(env, chat, t.wantApproved(r.code), kb([[{ text: pr === "pl" ? t.plBtnRedeem : t.btnRedeem, callback_data: v.redeem + ":" + r.code }]]));
  // only one Instagram question at a time: answering it goes to the app asked last
  await env.DB.delete(RV[pr === "pl" ? "isl" : "pl"].ig + user.id);
  await env.DB.put(v.ig + user.id, "1", { expirationTtl: 3600 });
  return send(env, chat, (pr === "pl" ? t.plWantTitle : "") + t.wantAsk);
}

function requestCard(r, pr = "isl") {
  const v = RV[pr];
  const who = r.username ? "@" + escapeHtml(r.username) : escapeHtml(r.first_name || "без имени");
  return {
    text: `🎁 <b>Заявка на ${v.name} за отзыв</b>\nTelegram: ${who} (<code>${r.user_id}</code>)\nInstagram: <a href="https://instagram.com/${r.instagram}">@${r.instagram}</a>\nДата: ${r.date.slice(0, 10)}`,
    keyboard: kb([[{ text: "✅ Одобрить", callback_data: v.ok + ":" + r.user_id }, { text: "❌ Отклонить", callback_data: v.no + ":" + r.user_id }]]),
  };
}

async function onInstagram(env, m, t, text, pr = "isl") {
  const v = RV[pr];
  const ig = parseInstagram(text);
  if (!ig) return send(env, m.chat.id, t.igBad);
  await env.DB.delete(v.ig + m.from.id);
  const r = { ...contactOf(m.from), chat: m.chat.id, instagram: ig, status: "pending", date: new Date(Date.now()).toISOString() };
  await env.DB.put(v.req + m.from.id, JSON.stringify(r));
  await send(env, m.chat.id, t.wantSent(ig));
  const a = await adminChat(env);
  if (a) {
    const c = requestCard(r, pr);
    await send(env, a, c.text, c.keyboard);
  }
}

/** /requests — all requests waiting for a decision (both apps). */
async function showRequests(env, chat) {
  const rows = [];
  for (const pr of ["isl", "pl"]) {
    for (const k of await listKeys(env, RV[pr].req)) {
      const r = JSON.parse((await env.DB.get(k)) || "null");
      if (r && r.status === "pending") rows.push([r, pr]);
    }
  }
  if (!rows.length) return send(env, chat, "Активных заявок нет ✅");
  await send(env, chat, `📬 Активных заявок: <b>${rows.length}</b>`);
  for (const [r, pr] of rows.slice(0, 10)) {
    const c = requestCard(r, pr);
    await send(env, chat, c.text, c.keyboard);
  }
}

async function decideRequest(env, q, approve, uid, pr = "isl") {
  const v = RV[pr];
  const chat = q.message ? q.message.chat.id : q.from.id;
  const r = await getRequest(env, uid, pr);
  if (!r || r.status !== "pending") return send(env, chat, "Заявка уже обработана.");
  const t = T[lang({ language_code: r.language })];
  if (q.message) await tg(env, "editMessageReplyMarkup", { chat_id: chat, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } });
  if (!approve) {
    r.status = "rejected";
    await env.DB.put(v.req + uid, JSON.stringify(r));
    await send(env, r.chat, t.reviewRejected);
    return send(env, chat, `❌ Заявка ${v.name} @${r.instagram} отклонена.`);
  }
  r.status = "approved";
  r.code = newCode(pr);
  await env.DB.put("code:" + r.code, JSON.stringify({ for_user: r.user_id, instagram: r.instagram, used_by: 0, date: new Date(Date.now()).toISOString(), product: pr }));
  await env.DB.put(v.req + uid, JSON.stringify(r));
  await send(env, r.chat, (pr === "pl" ? t.plReviewApprovedHead : "") + t.reviewApproved(r.code), kb([[{ text: pr === "pl" ? t.plBtnRedeem : t.btnRedeem, callback_data: v.redeem + ":" + r.code }]]));
  return send(env, chat, `✅ Заявка ${v.name} @${r.instagram} одобрена, промокод <code>${r.code}</code> отправлен.`);
}

async function redeemCode(env, user, chat, t, raw) {
  const code = normCode(raw);
  const pr = codeProduct(code);
  const v = RV[pr];
  const rec = JSON.parse((await env.DB.get("code:" + code)) || "null");
  if (!rec) return send(env, chat, t.promoBad);
  if (rec.used_by) {
    if (rec.used_by !== user.id) return send(env, chat, t.codeUsed);
    return pr === "pl" ? myPl(env, user, chat, t) : myPro(env, user, chat, t);
  }
  rec.used_by = user.id;
  rec.used_date = new Date(Date.now()).toISOString();
  await env.DB.put("code:" + code, JSON.stringify(rec));
  await env.DB.put(v.rev + user.id, JSON.stringify({ ...contactOf(user), date: rec.used_date, instagram: rec.instagram, code }));
  await trackReview(env, pr);
  await send(env, chat, pr === "pl" ? t.plReviewThanks : t.reviewThanks);
  if (await sendKit(env, chat, v.kit, t)) await trackProDownload(env, user, pr);
  const a = await adminChat(env);
  if (a) await send(env, a, `🎁 Промокод ${v.name} <code>${code}</code> использован: ${user.username ? "@" + escapeHtml(user.username) : escapeHtml(user.first_name || "")} (<code>${user.id}</code>), Instagram @${rec.instagram}`);
}

// ------------------------------------------------------------------ Crypto Pay (USDT)

async function cryptoPay(env, method, params) {
  const r = await fetch(`https://pay.crypt.bot/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json", "Crypto-Pay-API-Token": env.CRYPTO_PAY_TOKEN },
    body: JSON.stringify(params),
  });
  const j = await r.json().catch(() => ({ ok: false }));
  if (!j.ok) console.log(`cryptopay ${method} failed:`, JSON.stringify(j).slice(0, 300));
  return j;
}

async function hmacHex(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return x === 0;
}

async function handleCryptoWebhook(request, env) {
  if (!env.CRYPTO_PAY_TOKEN) return new Response("off", { status: 404 });
  const raw = await request.text();
  const secret = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(env.CRYPTO_PAY_TOKEN));
  if (!safeEqual(await hmacHex(secret, raw), request.headers.get("crypto-pay-api-signature") || "")) {
    return new Response("bad signature", { status: 401 });
  }
  const upd = JSON.parse(raw);
  if (upd.update_type === "invoice_paid" && upd.payload) await deliverIfInvoicePaid(env, upd.payload, null, false);
  return new Response("ok");
}

async function deliverIfInvoicePaid(env, inv, expectUserId, resendIfDone = true) {
  // Invoices can only be created with our Crypto Pay token, i.e. by this bot, at the price of that moment.
  if (!inv || inv.status !== "paid" || inv.asset !== "USDT") return false;
  const p = String(inv.payload || "").split(":"); // pro|pl:<userId>:<chatId>:<lang>:<promo>
  if ((p[0] !== "pro" && p[0] !== "pl") || !/^\d+$/.test(p[1] || "")) return false;
  const userId = Number(p[1]);
  if (expectUserId && userId !== expectUserId) return false;
  const user = { id: userId, language_code: p[3] === "ru" ? "ru" : "en" };
  await completePurchase(env, user, Number(p[2] || userId), "usdt", inv.invoice_id, inv.amount, p[4] || "", resendIfDone, p[0] === "pl" ? "pl" : "isl");
  return true;
}

// ------------------------------------------------------------------ Telegram update handling

async function handleUpdate(upd, env) {
  if ((await env.DB.get("cmds_rev")) !== COMMANDS_REV) await setCommands(env);
  // The language chosen in the bot replaces the one from the Telegram app in every handler.
  const from = (upd.pre_checkout_query || upd.callback_query || upd.message || {}).from;
  if (from) {
    const saved = await env.DB.get("lang:" + from.id);
    if (saved) from.language_code = saved;
    else from.langUnset = true;
  }
  if (upd.pre_checkout_query) return onPreCheckout(upd.pre_checkout_query, env);
  if (upd.callback_query) return onCallback(upd.callback_query, env);
  const m = upd.message;
  if (!m || !m.from) return;
  if (m.successful_payment) return onPaid(m, env);
  if (m.document && (await isAdmin(env, m.from.id))) return onAdminDocument(m, env);
  if (typeof m.text === "string") return onText(m, env);
}

async function welcome(env, chat, t, code) {
  const p = price(env, code);
  const banner = await env.DB.get("img:isl_banner");
  if (banner) return tg(env, "sendPhoto", { chat_id: chat, photo: banner, caption: t.welcome(p), parse_mode: "HTML", ...mainMenu(t, p.promo) });
  return send(env, chat, t.welcome(p), mainMenu(t, p.promo));
}

async function onText(m, env) {
  const t = T[lang(m.from)];
  const chat = m.chat.id;
  const text = m.text.trim();
  const [cmdRaw, ...rest] = text.split(/\s+/);
  const cmd = cmdRaw.toLowerCase().replace(/@.*$/, "");
  const arg = text.slice(cmdRaw.length).trim();

  switch (cmd) {
    case "/start":
      if (arg === "try" || arg === "free") return sendTry(env, chat, t, m.from);
      if (arg === "buy") return showTerms(env, chat, t, "");
      if (arg === "want") return wantFree(env, m.from, chat, t);
      if (arg === "pl" || arg === "playback") return plWelcome(env, chat, t, "");
      if (arg === "pltry") return sendPlTry(env, chat, t, m.from);
      if (arg === "plbuy") return showPlTerms(env, chat, t, "");
      if (arg === "plwant") return wantFree(env, m.from, chat, t, "pl");
      if (arg && arg.startsWith("pl_") && isPromo(env, arg.slice(3), "pl")) return applyPlPromo(env, chat, t, arg.slice(3));
      if (isReviewCode(arg)) return redeemCode(env, m.from, chat, t, arg);
      if (arg && isPromo(env, arg)) return applyPromo(env, chat, t, arg);
      if (m.from.langUnset) return send(env, chat, LANG_ASK, langMenu());
      return welcome(env, chat, t, "");
    case "/language":
    case "/lang":
      return send(env, chat, LANG_ASK, langMenu());
    case "/try":
    case "/free":
      return sendTry(env, chat, t, m.from);
    case "/want":
      return wantFree(env, m.from, chat, t);
    case "/buy":
      return showTerms(env, chat, t, arg && isPromo(env, arg) ? arg : "");
    case "/promo":
      if (!arg) return send(env, chat, t.promoHow);
      if (isReviewCode(arg)) return redeemCode(env, m.from, chat, t, arg);
      if (!isPromo(env, arg) && isPromo(env, arg, "pl")) return applyPlPromo(env, chat, t, arg);
      return applyPromo(env, chat, t, arg);
    case "/terms":
      return send(env, chat, t.terms);
    case "/playback":
      return plWelcome(env, chat, t, "");
    case "/trypl":
    case "/tryplayback":
      return sendPlTry(env, chat, t, m.from);
    case "/buyplayback":
      return showPlTerms(env, chat, t, arg && isPromo(env, arg, "pl") ? arg : "");
    case "/myplayback":
      return myPl(env, m.from, chat, t);
    case "/wantplayback":
      return wantFree(env, m.from, chat, t, "pl");
    case "/mypro":
      return myPro(env, m.from, chat, t);
    case "/about":
      return send(env, chat, t.about);
    case "/myid":
      return send(env, chat, `Your id: <code>${m.from.id}</code>`);
    case "/claim":
      return claimAdmin(env, m, arg);
    case "/faq":
    case "/help":
      return send(env, chat, t.faqTitle, faqMenu(t, lang(m.from)));
    case "/support":
    case "/paysupport":
      if (!arg) return send(env, chat, cmd === "/paysupport" ? t.paysupport : t.support);
      return forwardToAdmin(env, m.from, chat, cmd, arg, t);
  }
  if (!cmd.startsWith("/") && (await env.DB.get("ig:" + m.from.id))) return onInstagram(env, m, t, text);
  if (!cmd.startsWith("/") && (await env.DB.get("plig:" + m.from.id))) return onInstagram(env, m, t, text, "pl");
  if (await isAdmin(env, m.from.id)) return onAdminText(m, env, cmd, rest, arg);
  if (cmd.startsWith("/")) return welcome(env, chat, t, "");
  return onFreeText(env, m, t, text);
}

async function applyPromo(env, chat, t, code) {
  if (!isPromo(env, code)) return send(env, chat, t.promoBad);
  const p = price(env, code);
  if (!p.promo) return send(env, chat, t.promoNoGain);
  return showTerms(env, chat, t, p.promo, t.promoOk(p) + "\n\n");
}

async function sendTry(env, chat, t, user) {
  const ids = await getFileIds(env, "try");
  if (ids[0] && ids[1]) await send(env, chat, t.sendingTry);
  if (await sendKit(env, chat, "try", t)) {
    await trackTry(env, user);
    await send(env, chat, t.tryOffer, kb([[{ text: t.btnWant, callback_data: "want" }]]));
  }
}

async function showTerms(env, chat, t, code, prefix = "") {
  const p = price(env, code);
  const rows = [[{ text: t.payStars(p), callback_data: "pay_stars" + codeSuffix(p.promo) }]];
  if (usdtOn(env)) rows.push([{ text: t.payUsdt(p), callback_data: "pay_usdt" + codeSuffix(p.promo) }]);
  await send(env, chat, prefix + t.terms + "\n\n" + priceLine(p, t === T.ru ? "ru" : "en") + "\n" + t.choosePay, kb(rows));
}

// ---- Playback Live

function plMenu(t, code) {
  return kb([
    [{ text: t.btnPlTry, callback_data: "pltry" }],
    [{ text: t.btnPlVideo, url: PL_VIDEO }],
    [{ text: t.btnPlBuy, callback_data: "plbuy" + codeSuffix(code) }],
    [{ text: t.btnPlWant, callback_data: "plwant" }],
    [{ text: t.btnPlMy, callback_data: "plmy" }, { text: t.btnPlAbout, callback_data: "plabout" }],
    [{ text: t.btnFaq, callback_data: "plfaq" }, { text: t.btnSupport, callback_data: "support" }],
    [{ text: t.btnMenu, callback_data: "menu" }],
  ]);
}

async function plWelcome(env, chat, t, code, prefix = "") {
  return send(env, chat, prefix + t.plPage(plPrice(env, code)), plMenu(t, plPrice(env, code).promo));
}

async function sendPlTry(env, chat, t, user) {
  const ids = await getFileIds(env, "pl_try");
  if (ids[0]) await send(env, chat, t.sendingPlTry);
  if (await sendKit(env, chat, "pl_try", t)) {
    await trackTry(env, user, "pl");
    await send(env, chat, t.plTryOffer, kb([[{ text: t.btnPlVideo, url: PL_VIDEO }], [{ text: t.btnPlWant, callback_data: "plwant" }], [{ text: t.btnPlBuy, callback_data: "plbuy" }]]));
  }
}

async function showPlTerms(env, chat, t, code, prefix = "") {
  const p = plPrice(env, code);
  const rows = [[{ text: t.payStars(p), callback_data: "plpay_stars" + codeSuffix(p.promo) }]];
  if (usdtOn(env)) rows.push([{ text: t.payUsdt(p), callback_data: "plpay_usdt" + codeSuffix(p.promo) }]);
  await send(env, chat, prefix + t.plTerms + "\n\n" + priceLine(p, t === T.ru ? "ru" : "en") + "\n" + t.choosePay, kb(rows));
}

async function applyPlPromo(env, chat, t, code) {
  const p = plPrice(env, code);
  if (!p.promo) return send(env, chat, t.promoNoGain);
  return showPlTerms(env, chat, t, p.promo, t.promoOk(p) + "\n\n");
}

async function myPl(env, user, chat, t) {
  if (!(await hasFull(env, user.id, "pl"))) return send(env, chat, t.plNoPurchase);
  await send(env, chat, t.plAlreadyBought);
  if (await sendKit(env, chat, "pl_full", t)) await trackProDownload(env, user, "pl");
}

async function myPro(env, user, chat, t) {
  if (!(await hasFull(env, user.id))) return send(env, chat, t.noPurchase);
  await send(env, chat, t.alreadyBought);
  if (await sendKit(env, chat, "full", t)) await trackProDownload(env, user);
}

async function forwardToAdmin(env, from, chat, cmd, text, t) {
  const a = await adminChat(env);
  if (!a) return;
  const who = from.username ? "@" + from.username : from.first_name || "";
  const bought = await getPurchase(env, from.id);
  const plBought = await getPurchase(env, from.id, "pl");
  await send(env, a,
    `${cmd === "/paysupport" ? "🧾 PAYSUPPORT" : cmd === "ask" ? "❓ ВОПРОС (автоответ не помог)" : "💬 SUPPORT"} от ${escapeHtml(who)} (<code>${from.id}</code>)` +
    (bought ? `\nISL-1 куплен: ${bought.method} ${escapeHtml(bought.amount)}, ref <code>${escapeHtml(bought.ref)}</code>` : "") +
    (plBought ? `\nPlayback Live куплен: ${plBought.method} ${escapeHtml(plBought.amount)}, ref <code>${escapeHtml(plBought.ref)}</code>` : "") +
    `\n\n${escapeHtml(text)}\n\nОтветить: <code>/reply ${from.id} текст</code>`);
  await send(env, chat, t.sentToAuthor);
}

async function onCallback(q, env) {
  const t = T[lang(q.from)];
  const chat = q.message ? q.message.chat.id : q.from.id;
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
  const [d, code = ""] = String(q.data || "").split(":");
  if (d === "langask") return send(env, chat, LANG_ASK, langMenu());
  if (d === "lang" && (code === "ru" || code === "en")) {
    await env.DB.put("lang:" + q.from.id, code);
    return welcome(env, chat, T[code], "");
  }
  if (d === "try" || d === "free") return sendTry(env, chat, t, q.from);
  if (d === "want") return wantFree(env, q.from, chat, t);
  if (d === "redeem" || d === "plredeem") return redeemCode(env, q.from, chat, t, code);
  if (["rv_ok", "rv_no", "plrv_ok", "plrv_no", "adm", "bc", "plbc"].includes(d) && !(await isAdmin(env, q.from.id))) return;
  if (d === "bc") return newsSend(env, chat);
  if (d === "plbc") return plNewsSend(env, chat);
  if (d === "rv_ok" || d === "rv_no") return decideRequest(env, q, d === "rv_ok", code);
  if (d === "plrv_ok" || d === "plrv_no") return decideRequest(env, q, d === "plrv_ok", code, "pl");
  if (d === "adm") return code === "req" ? showRequests(env, chat) : showList(env, chat, code);
  if (d === "buy") return showTerms(env, chat, t, code);
  if (d === "mypro") return myPro(env, q.from, chat, t);
  if (d === "about") return send(env, chat, t.about);
  if (d === "support") return send(env, chat, t.support);
  if (d === "menu") return welcome(env, chat, t, "");
  if (d === "pl") return plWelcome(env, chat, t, code);
  if (d === "pltry") return sendPlTry(env, chat, t, q.from);
  if (d === "plbuy") return showPlTerms(env, chat, t, code);
  if (d === "plmy") return myPl(env, q.from, chat, t);
  if (d === "plwant") return wantFree(env, q.from, chat, t, "pl");
  if (d === "plabout") return send(env, chat, t.plAbout, kb([[{ text: t.btnPl, callback_data: "pl" }]]));
  if (d === "plfaq") {
    const f = code && PL_FAQ.find((x) => x.id === code);
    if (!f) return send(env, chat, t.plFaqTitle, plFaqMenu(t, lang(q.from)));
    return send(env, chat, faqAnswer(env, f, lang(q.from)), kb([[{ text: t.btnFaq, callback_data: "plfaq" }, { text: t.btnPl, callback_data: "pl" }]]));
  }
  if (d === "faq" && !code) return send(env, chat, t.faqTitle, faqMenu(t, lang(q.from)));
  if (d === "faq") {
    const f = FAQ.find((x) => x.id === code);
    if (!f) return send(env, chat, t.faqTitle, faqMenu(t, lang(q.from)));
    return send(env, chat, faqAnswer(env, f, lang(q.from)), kb([[{ text: t.btnFaq, callback_data: "faq" }, { text: t.btnMenu, callback_data: "menu" }]]));
  }
  if (d === "askhow") return send(env, chat, t.askHow);
  if (d === "ask") {
    const question = await env.DB.get("q:" + q.from.id);
    if (!question) return send(env, chat, t.askExpired);
    await env.DB.delete("q:" + q.from.id);
    return forwardToAdmin(env, q.from, chat, "ask", question, t);
  }
  if (d === "pay_stars" || d === "plpay_stars") {
    const pl = d === "plpay_stars";
    const p = pl ? plPrice(env, code) : price(env, code);
    const name = pl ? "Playback Live" : "ISL-1";
    return tg(env, "sendInvoice", {
      chat_id: chat,
      title: name,
      description: pl ? t.plInvoiceDesc : t.invoiceDesc,
      payload: `${pl ? "pl" : "pro"}:${p.stars}:${p.promo}`,
      provider_token: "",
      currency: "XTR",
      prices: [{ label: name, amount: p.stars }],
    });
  }
  if (d === "pay_usdt" || d === "plpay_usdt") {
    if (!usdtOn(env)) return send(env, chat, t.usdtOff);
    const pl = d === "plpay_usdt";
    const p = pl ? plPrice(env, code) : price(env, code);
    const r = await cryptoPay(env, "createInvoice", {
      asset: "USDT",
      amount: p.usd,
      description: (pl ? t.plInvoiceDesc : t.invoiceDesc).slice(0, 1000),
      payload: `${pl ? "pl" : "pro"}:${q.from.id}:${chat}:${lang(q.from)}:${p.promo}`,
      expires_in: 3600,
    });
    if (!r.ok) return send(env, chat, t.usdtOff);
    const inv = r.result;
    const payUrl = inv.bot_invoice_url || inv.pay_url || inv.mini_app_invoice_url;
    return send(env, chat, t.usdtInvoice, kb([
      [{ text: t.btnOpenInvoice, url: payUrl }],
      [{ text: t.btnCheck, callback_data: "chk:" + inv.invoice_id }],
    ]));
  }
  if (d === "chk") {
    const r = await cryptoPay(env, "getInvoices", { invoice_ids: code });
    const inv = r.ok && r.result && r.result.items && r.result.items[0];
    if (!(await deliverIfInvoicePaid(env, inv, q.from.id))) return send(env, chat, t.notPaidYet);
  }
}

async function onPreCheckout(q, env) {
  const t = T[lang(q.from)];
  const [tag, , code = ""] = String(q.invoice_payload).split(":");
  const pl = tag === "pl";
  const p = pl ? plPrice(env, code) : price(env, code);
  const haveFiles = !!(await getFileIds(env, pl ? "pl_full" : "full"))[0];
  const ok = q.currency === "XTR" && (tag === "pro" || pl) && q.total_amount === p.stars && haveFiles;
  return tg(env, "answerPreCheckoutQuery", ok
    ? { pre_checkout_query_id: q.id, ok: true }
    : { pre_checkout_query_id: q.id, ok: false, error_message: haveFiles ? t.priceChanged : t.notReady });
}

async function onPaid(m, env) {
  const p = m.successful_payment;
  const tag = String(p.invoice_payload).split(":")[0];
  if (p.currency !== "XTR" || (tag !== "pro" && tag !== "pl")) return;
  const promo = String(p.invoice_payload).split(":")[2] || "";
  await completePurchase(env, m.from, m.chat.id, "stars", p.telegram_payment_charge_id, p.total_amount, promo, true, tag === "pl" ? "pl" : "isl");
}

// ------------------------------------------------------------------ admin

async function claimAdmin(env, m, secret) {
  if (String(env.ADMIN_ID || "").trim() || (await env.DB.get("admin"))) return send(env, m.chat.id, "Администратор уже назначен.");
  if (!env.WEBHOOK_SECRET || secret !== env.WEBHOOK_SECRET) return send(env, m.chat.id, "Неверный ключ.");
  await env.DB.put("admin", String(m.from.id));
  return send(env, m.chat.id,
    "✅ Вы администратор бота.\n\nТеперь отправьте боту <b>как файлы</b> 12 файлов из папки «ISL-1 Bot» на рабочем столе.\nСписок команд: /admin");
}

/** Download a file the bot received and return its bytes. */
async function downloadFile(env, fileId) {
  const f = await tg(env, "getFile", { file_id: fileId });
  if (!f.ok) return null;
  const r = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${f.result.file_path}`);
  return r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
}

async function onAdminDocument(m, env) {
  const name = m.document.file_name || "";
  if (IMAGES[name]) return onAdminImage(m, env, IMAGES[name]);
  const key = FILES[name];
  if (!key) {
    return send(env, m.chat.id,
      `Не знаю файл <code>${escapeHtml(name)}</code>. Ожидаю одно из:\n` + [...Object.keys(FILES), ...Object.keys(IMAGES)].map((f) => "• " + f).join("\n"));
  }
  await env.DB.put("file:" + key, m.document.file_id);
  return send(env, m.chat.id, `✅ ${escapeHtml(name)} сохранён.` + (await progress(env, key.startsWith("pl_"))));
}

/** How many files are still missing — for ISL-1 (files + images) or for Playback Live. */
async function progress(env, pl = false) {
  const files = Object.values(FILES).filter((k) => k.startsWith("pl_") === pl).map((k) => "file:" + k);
  // the Playback Live announcement picture is optional and not counted
  const need = pl ? files : [...files, ...Object.values(IMAGES).filter((k) => !k.startsWith("pl_")).map((k) => "img:" + k)];
  const have = await Promise.all(need.map((k) => env.DB.get(k)));
  const left = have.filter((v) => !v).length;
  return left ? `\nОсталось${pl ? " для Playback Live" : ""}: ${left}` : pl ? "\nPlayback Live: всё на месте 🎉" : "\nВсё на месте 🎉 Бот готов к продажам.";
}

async function onAdminImage(m, env, kind) {
  const bytes = await downloadFile(env, m.document.file_id);
  if (!bytes) return send(env, m.chat.id, "Не удалось скачать картинку, пришлите ещё раз.");
  const blob = new Blob([bytes], { type: "image/jpeg" });
  if (kind === "isl_banner" || kind === "pl_announce") {
    // re-upload as a photo once to get a photo file_id for welcome / announcement messages
    const form = new FormData();
    form.append("chat_id", String(m.chat.id));
    form.append("caption", kind === "isl_banner" ? "Баннер для приветствия ✅" : "Картинка для анонса Playback Live ✅ Рассылка: /announce");
    form.append("photo", blob, "banner.jpg");
    const r = await tgForm(env, "sendPhoto", form);
    if (!r.ok) return send(env, m.chat.id, "Не удалось сохранить картинку ❌");
    const sizes = r.result.photo || [];
    await env.DB.put("img:" + kind, sizes[sizes.length - 1].file_id);
  } else {
    const form = new FormData();
    form.append("photo", JSON.stringify({ type: "static", photo: "attach://avatar" }));
    form.append("avatar", blob, "avatar.jpg");
    const r = await tgForm(env, "setMyProfilePhoto", form);
    if (!r.ok) return send(env, m.chat.id, "Не удалось поставить аватар ❌ Поставьте его в @BotFather → /setuserpic.");
    await env.DB.put("img:isl_avatar", "set");
  }
  return send(env, m.chat.id, `✅ ${kind === "isl_banner" ? "Баннер" : kind === "pl_announce" ? "Анонс Playback Live" : "Аватар бота"} сохранён.` + (await progress(env, kind.startsWith("pl_"))));
}

async function onAdminText(m, env, cmd, rest, arg) {
  const chat = m.chat.id;
  if (cmd === "/admin") {
    const p = price(env, ""), pr = promoTable(env), plPr = promoTable(env, "pl"), me = (await env.DB.get("me")) || "ваш_бот";
    return send(env, chat,
      `<b>Команды автора</b>\n` +
      `• пришлите файл из папки релиза — бот запомнит его\n` +
      `/requests — активные заявки на ISL-1 за отзыв\n` +
      `/list — люди по категориям: скачали TRY, за отзыв, купили\n` +
      `/stats — скачивания и полученные деньги\n` +
      `/contacts — те же списки таблицами CSV; /contacts try, review или buy — один\n` +
      `/files — какие файлы загружены\n` +
      `/sales — последние продажи\n` +
      `/reply id текст — ответить покупателю\n` +
      `/refund id — вернуть Stars покупателю ISL-1; /refund id pl — покупателю Playback Live\n` +
      `/grant id — выдать ISL-1 вручную; /grant id pl — выдать Playback Live\n` +
      `/broadcast — сообщение о новой версии ISL-1 всем, кто скачивал ISL-1\n` +
      `/announce — анонс Playback Live всем, кто скачивал ISL-1\n\n` +
      `<b>Цены сейчас</b>\n${priceLine(p, "ru")}\n` +
      Object.keys(pr).map((c) => `🎟 ${escapeHtml(c)}: $${fmt(pr[c])} · ${price(env, c).stars} ⭐ · ссылка t.me/${escapeHtml(me)}?start=${escapeHtml(c)}`).join("\n") +
      `\n${priceLine(plPrice(env, ""), "ru")} · страница: t.me/${escapeHtml(me)}?start=pl\n` +
      Object.keys(plPr).map((c) => `🎟 ${escapeHtml(c)}: $${fmt(plPr[c])} · ${plPrice(env, c).stars} ⭐ · ссылка t.me/${escapeHtml(me)}?start=pl_${escapeHtml(c)}`).join("\n"),
      listsMenu());
  }
  if (cmd === "/stats") return showStats(env, chat);
  if (cmd === "/broadcast") return newsPreview(env, chat);
  if (cmd === "/announce") return plNewsPreview(env, chat);
  if (cmd === "/requests") return showRequests(env, chat);
  if (cmd === "/list") return showList(env, chat, (rest[0] || "").toLowerCase());
  if (cmd === "/contacts") return sendContacts(env, chat, (rest[0] || "").toLowerCase());
  if (cmd === "/files") {
    const rows = await Promise.all([
      ...Object.entries(FILES).map(async ([f, k]) => ((await env.DB.get("file:" + k)) ? "✅ " : "❌ ") + f),
      ...Object.entries(IMAGES).map(async ([f, k]) => ((await env.DB.get("img:" + k)) ? "✅ " : "❌ ") + f),
    ]);
    return send(env, chat, rows.join("\n"));
  }
  if (cmd === "/sales") {
    const pl = (rest[0] || "").toLowerCase() === "pl";
    const list = await env.DB.list({ prefix: BUYER(pl ? "pl" : "isl"), limit: 1000 });
    const recs = (await Promise.all(list.keys.slice(-20).map((k) => env.DB.get(k.name)))).filter(Boolean).map((v) => JSON.parse(v));
    return send(env, chat,
      `${pl ? "Покупателей Playback Live" : "Покупателей ISL-1 (Playback Live: /sales pl)"}: ${list.keys.length}${list.list_complete ? "" : "+"}\n` +
      recs.map((r) => `${r.date.slice(0, 10)} · ${r.method} ${escapeHtml(r.amount)}${r.promo ? " · " + escapeHtml(r.promo) : ""} · ${r.username ? "@" + escapeHtml(r.username) : ""} <code>${r.user_id}</code>`).join("\n") +
      (recs.length ? "" : "пока нет"));
  }
  if (cmd === "/reply" && rest.length >= 2) {
    const to = rest[0];
    const r = await send(env, to, `💬 Ответ автора ISL-1:\n\n${escapeHtml(arg.slice(to.length).trim())}`);
    return send(env, chat, r.ok ? "Отправлено ✅" : "Не получилось отправить ❌");
  }
  if (cmd === "/refund" && rest[0]) {
    const pr = (rest[1] || "").toLowerCase() === "pl" ? "pl" : "isl";
    const rec = await getPurchase(env, rest[0], pr);
    if (!rec || rec.method !== "stars") return send(env, chat, `Покупка ${pr === "pl" ? "Playback Live" : "ISL-1"} за Stars не найдена (USDT возвращайте вручную в @CryptoBot).`);
    const r = await tg(env, "refundStarPayment", { user_id: Number(rest[0]), telegram_payment_charge_id: rec.ref });
    if (r.ok) {
      await env.DB.delete(BUYER(pr) + rest[0]);
      await trackRefund(env, rec.amount, pr);
    }
    return send(env, chat, r.ok ? `Stars возвращены ✅, доступ к ${pr === "pl" ? "/myplayback" : "/mypro"} снят.` : "Ошибка возврата: " + escapeHtml(r.description || ""));
  }
  if (cmd === "/grant" && /^\d+$/.test(rest[0] || "")) {
    const uid = Number(rest[0]);
    const pr = (rest[1] || "").toLowerCase() === "pl" ? "pl" : "isl";
    await completePurchase(env, { id: uid, language_code: "ru" }, uid, "manual", "grant-" + (pr === "pl" ? "pl-" : "") + uid + "-" + Date.now(), 0, "", true, pr);
    return send(env, chat, pr === "pl" ? "Playback Live выдан ✅" : "Выдано ✅");
  }
  return send(env, chat, "Команды автора: /admin");
}

// Bot menu commands. Bump COMMANDS_REV when the list changes — the bot updates Telegram by itself on the next message.
const COMMANDS_REV = "8";
async function setCommands(env) {
  const out = {};
  const cmds = {
    ru: [["start", "Меню"], ["try", `Скачать ISL-1 TRY на ${TRIAL_DAYS} дней`], ["buy", "Купить ISL-1"], ["want", "Хочу бесплатно: ISL-1 за видеоотзыв"],
         ["faq", "Частые вопросы"], ["promo", "Ввести промокод"], ["mypro", "Получить мой ISL-1 ещё раз"], ["terms", "Условия покупки"],
         ["playback", "Playback Live — фонограммы на сцене"], ["buyplayback", "Купить Playback Live"], ["wantplayback", "Playback Live за видеоотзыв"], ["myplayback", "Получить мой Playback Live ещё раз"],
         ["paysupport", "Помощь с оплатой"], ["support", "Написать автору"], ["about", "О программе и исходный код"], ["language", "Язык / Language"]],
    en: [["start", "Menu"], ["try", `Download ISL-1 TRY for ${TRIAL_DAYS} days`], ["buy", "Buy ISL-1"], ["want", "Free ISL-1 for a video review"],
         ["faq", "Frequently asked questions"], ["promo", "Enter a promo code"], ["mypro", "Get your ISL-1 again"], ["terms", "Purchase terms"],
         ["playback", "Playback Live — backing tracks on stage"], ["buyplayback", "Buy Playback Live"], ["wantplayback", "Free Playback Live for a video review"], ["myplayback", "Get your Playback Live again"],
         ["paysupport", "Payment help"], ["support", "Contact the author"], ["about", "About and source code"], ["language", "Язык / Language"]],
  };
  for (const [lc, list] of Object.entries(cmds)) {
    const commands = list.map(([command, description]) => ({ command, description }));
    out["commands_" + lc] = await tg(env, "setMyCommands", lc === "en" ? { commands } : { commands, language_code: lc });
  }
  // The bot's profile follows the same revision.
  await tg(env, "setMyName", { name: "ISL-1 Sampler" });
  await tg(env, "setMyDescription", { language_code: "ru",
    description: `🎛 ISL-1 — семплер, секвенсор, лупер и KAOSS-эффекты для Android от SALYCH MUSIC. Скачайте ISL-1 TRY на ${TRIAL_DAYS} дней, купите полную версию или получите её бесплатно за видеоотзыв.\n\n🎤 Здесь же Playback Live — приложение для выступлений под фонограмму: бесплатная TRY на ${PL_MAX_SONGS} песен и полная версия.` });
  await tg(env, "setMyDescription", {
    description: `🎛 ISL-1 — a sampler, sequencer, looper and KAOSS effects for Android by SALYCH MUSIC. Download ISL-1 TRY for ${TRIAL_DAYS} days, buy the full version or get it free for a video review.\n\n🎤 Also here: Playback Live, an app for live shows with backing tracks — free TRY for ${PL_MAX_SONGS} songs and the full version.` });
  await tg(env, "setMyShortDescription", { language_code: "ru", short_description: `Лупер-семплер ISL-1 для Android от SALYCH MUSIC: ${TRIAL_DAYS} дней бесплатно, полная версия за ⭐` });
  await tg(env, "setMyShortDescription", { short_description: `ISL-1 looper sampler for Android by SALYCH MUSIC: ${TRIAL_DAYS} days free, full version for ⭐` });
  if (out.commands_ru.ok && out.commands_en.ok) await env.DB.put("cmds_rev", COMMANDS_REV);
  return out;
}

// ------------------------------------------------------------------ setup (run once from the browser)

async function setup(request, env) {
  const url = new URL(request.url);
  if (!env.WEBHOOK_SECRET || url.searchParams.get("key") !== env.WEBHOOK_SECRET) return new Response("forbidden", { status: 403 });
  const out = {};
  out.webhook = await tg(env, "setWebhook", {
    url: `${url.origin}/telegram`,
    secret_token: env.WEBHOOK_SECRET,
    allowed_updates: ["message", "callback_query", "pre_checkout_query"],
    drop_pending_updates: true,
  });
  Object.assign(out, await setCommands(env));
  const me = await tg(env, "getMe", {});
  const ok = Object.values(out).every((r) => r && r.ok);
  const user = me.ok ? me.result.username : "";
  if (user) await env.DB.put("me", user);
  return new Response(
    (ok ? `✅ Bot is set up: https://t.me/${user}\n\nNext, in Telegram send to the bot:\n/claim <your WEBHOOK_SECRET>\n\n` : "⚠️ Something failed:\n\n") +
    JSON.stringify(out, null, 2),
    { headers: { "content-type": "text/plain; charset=utf-8" } });
}

// ------------------------------------------------------------------ entry

export default {
  async fetch(request, rawEnv) {
    // Secrets pasted into the dashboard often carry a trailing newline or spaces — ignore them.
    const env = Object.assign({}, rawEnv, {
      BOT_TOKEN: String(rawEnv.BOT_TOKEN || "").trim(),
      WEBHOOK_SECRET: String(rawEnv.WEBHOOK_SECRET || "").trim(),
      CRYPTO_PAY_TOKEN: String(rawEnv.CRYPTO_PAY_TOKEN || "").trim(),
    });
    const url = new URL(request.url);
    if (request.method === "POST" && url.pathname === "/telegram") {
      if (!env.WEBHOOK_SECRET || request.headers.get("x-telegram-bot-api-secret-token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const upd = await request.json();
      try {
        await handleUpdate(upd, env);
      } catch (e) {
        console.log("update error:", e && e.stack ? e.stack : String(e));
      }
      return new Response("ok");
    }
    if (request.method === "POST" && url.pathname === "/cryptopay") return handleCryptoWebhook(request, env);
    if (url.pathname === "/setup") return setup(request, env);
    return new Response(`ISL-1 bot is running. rev ${COMMANDS_REV}`);
  },
};
