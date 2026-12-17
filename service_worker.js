/**
 * Service Worker
 *
 * 役割：
 * 1. HTML・CSS・JavaScriptなどをキャッシュする
 * 2. オフラインでもページを表示できるようにする
 * 3. CSV・JSONの更新を取得する
 * 4. ジャケット画像を読み込み時にキャッシュする
 * 5. 古いバージョンのキャッシュを削除する
 */

// キャッシュのバージョン
// アプリを更新した際は、このバージョンを変更する
const CACHE_VERSION_STATIC = "v1";
const CACHE_VERSION_IMAGE = "v1";
const CACHE_VERSION_DATA = "v1";

// アプリ本体のキャッシュ名
const STATIC_CACHE = `aqours-static-${CACHE_VERSION_STATIC}`;

// 画像のキャッシュ名
const IMAGE_CACHE = `aqours-images-${CACHE_VERSION_IMAGE}`;

// データファイルのキャッシュ名
const DATA_CACHE = `aqours-data-${CACHE_VERSION_DATA}`;

// Service Workerが存在するディレクトリを基準にする
// GitHub Pagesのサブディレクトリにも対応
const BASE_URL = new URL("./", self.location.href);

// 事前キャッシュするファイル
const STATIC_FILES = [
    "./",
    "./index.html",
    "./manifest.json",

    // CSS
    "./css/bootstrap.min.css",

    // JavaScript
    "./js/bootstrap.bundle.min.js",

    // 基本画像
    "./images/Aqours.png",
    "./images/bg.jpg",
    "./images/icon.jpg"
];

// 事前キャッシュするデータ
const DATA_FILES = [
    "./data/songs.csv",
    "./data/lives.json"
];


/**
 * Service Workerインストール時
 *
 * 必要なファイルを事前にキャッシュする
 */
self.addEventListener("install", event => {

    event.waitUntil((async () => {

        // 静的ファイルのキャッシュを開く
        const staticCache = await caches.open(STATIC_CACHE);

        // 必要なファイルを保存する
        await staticCache.addAll(STATIC_FILES);

        // データファイルのキャッシュを開く
        const dataCache = await caches.open(DATA_CACHE);

        // CSV・JSONを保存する
        await dataCache.addAll(DATA_FILES);

        // 新しいService Workerを待機させずに有効化する
        await self.skipWaiting();

    })());
});


/**
 * Service Worker有効化時
 *
 * 古いバージョンのキャッシュを削除する
 */
self.addEventListener("activate", event => {

    event.waitUntil((async () => {

        // 現在使用するキャッシュ名
        const currentCaches = [
            STATIC_CACHE,
            IMAGE_CACHE,
            DATA_CACHE
        ];

        // 保存されている全キャッシュ名を取得
        const cacheNames = await caches.keys();

        // このアプリの不要になったキャッシュだけ削除
        await Promise.all(
            cacheNames
                .filter(name =>
                    name.startsWith("aqours-") &&
                    !currentCaches.includes(name)
                )
                .map(name => caches.delete(name))
        );

        // 現在開いているページにもService Workerを適用
        await self.clients.claim();

    })());
});


/**
 * ネットワークリクエストを取得する
 *
 * ファイルの種類に応じてキャッシュ方法を変更する
 */
self.addEventListener("fetch", event => {

    const request = event.request;

    // GET以外のリクエストは処理しない
    if (request.method !== "GET") {
        return;
    }

    const url = new URL(request.url);

    // 外部サイトへの通信は処理しない
    if (url.origin !== self.location.origin) {
        return;
    }

    // Service Workerの管理範囲外は処理しない
    if (!url.pathname.startsWith(BASE_URL.pathname)) {
        return;
    }

    /**
     * CSV・JSON
     *
     * オンライン時は最新データを取得
     * オフライン時はキャッシュを使用
     */
    if (
        url.pathname.endsWith(".csv") ||
        url.pathname.endsWith(".json") &&
        !url.pathname.endsWith("manifest.json")
    ) {

        event.respondWith(
            networkFirst(request, DATA_CACHE)
        );

        return;
    }

    /**
     * ジャケット画像
     *
     * キャッシュがあれば使用
     * なければネットワークから取得
     */
    if (url.pathname.includes("/images/jacket/")) {

        event.respondWith(
            cacheFirst(request, IMAGE_CACHE)
        );

        return;
    }

    /**
     * HTML・CSS・JavaScript・基本画像
     *
     * キャッシュがあれば優先して使用する
     */
    event.respondWith((async () => {

        // ページ遷移の場合はトップページを返せるようにする
        const fallbackURL = new URL("./index.html", BASE_URL);

        const cache = await caches.open(STATIC_CACHE);

        // キャッシュを確認
        const cached = await cache.match(request);

        if (cached) {
            return cached;
        }

        // キャッシュがない場合はネットワークから取得
        try {
            const response = await fetch(request);

            // 正常なレスポンスのみキャッシュ
            if (response.ok) {
                await cache.put(request, response.clone());
            }

            return response;

        } catch (error) {

            // ページ遷移の場合はindex.htmlを返す
            if (request.mode === "navigate") {
                const fallback = await cache.match(fallbackURL);

                if (fallback) {
                    return fallback;
                }
            }

            // キャッシュがなければエラー
            throw error;
        }

    })());
});


/**
 * キャッシュ優先
 *
 * 画像など、頻繁に更新されないファイル向け
 */
async function cacheFirst(request, cacheName) {

    const cache = await caches.open(cacheName);

    // キャッシュを確認
    const cached = await cache.match(request);

    if (cached) {
        return cached;
    }

    // 存在しなければネットワークから取得
    const response = await fetch(request);

    // 正常に取得できた場合のみ保存
    if (response.ok) {
        await cache.put(request, response.clone());
    }

    return response;
}


/**
 * ネットワーク優先
 *
 * CSVやJSONなど、更新されるデータ向け
 */
async function networkFirst(request, cacheName) {

    const cache = await caches.open(cacheName);

    try {

        // 最新ファイルを取得
        const response = await fetch(request);

        // 正常に取得できた場合のみキャッシュを更新
        if (response.ok) {
            await cache.put(request, response.clone());
        }

        return response;

    } catch (error) {

        // ネットワーク取得失敗時はキャッシュを確認
        const cached = await cache.match(request);

        if (cached) {
            return cached;
        }

        // キャッシュもなければエラー
        throw error;
    }
}


