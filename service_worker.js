/**
 * Aqours Songs PWA Service Worker
 *
 * 担当する処理：
 * 1. アプリ本体の事前キャッシュ
 * 2. オフライン時のキャッシュ読み込み
 * 3. 全データの手動更新
 * 4. 更新進捗の通知
 * 5. キャッシュバージョン管理
 */

// ========================================
// キャッシュ設定
// ========================================

/**
 * キャッシュバージョン
 *
 * ファイルを更新した場合は必要に応じて変更する。
 * HTML側でバージョンを指定する必要はない。
 */
const CACHE_VERSION = {
    static: "v2",
    images: "v1",
    data: "v1"
};

/**
 * 実際に使用するキャッシュ名
 */
const CACHE_NAMES = {
    static: `aqours-static-${CACHE_VERSION.static}`,
    images: `aqours-images-${CACHE_VERSION.images}`,
    data: `aqours-data-${CACHE_VERSION.data}`
};

// GitHub Pagesのサブディレクトリにも対応
const BASE_URL = new URL("./", self.location.href);

/**
 * インストール時に最低限保存するファイル
 *
 * 実際に使用しているCSS・JSに合わせて変更する。
 */
const STATIC_FILES = [
    "./",
    "./index.html",
    "./manifest.json",

    // 実際に使用しているBootstrap
    "./css/bootstrap.css",
    "./js/bootstrap.bundle.js",

    // 基本画像
    "./images/Aqours.png",
    "./images/bg.jpg",
    "./images/icon.jpg"
];

const DATA_FILES = [
    "./data/songs.csv",
    "./data/lives.json"
];


// ========================================
// インストール
// ========================================

self.addEventListener("install", event => {

    event.waitUntil((async () => {

        // ページ本体をキャッシュ
        const staticCache =
            await caches.open(CACHE_NAMES.static);

        await staticCache.addAll(STATIC_FILES);

        // CSV・JSONをキャッシュ
        const dataCache =
            await caches.open(CACHE_NAMES.data);

        await dataCache.addAll(DATA_FILES);

        // 新しいService Workerを有効化
        await self.skipWaiting();

    })());
});


// ========================================
// 有効化
// ========================================

self.addEventListener("activate", event => {

    event.waitUntil((async () => {

        // 現在使用するキャッシュ名
        const currentNames = Object.values(CACHE_NAMES);

        // 保存済みキャッシュ一覧
        const allNames = await caches.keys();

        // このアプリの古いキャッシュのみ削除
        await Promise.all(
            allNames
                .filter(name =>
                    name.startsWith("aqours-") &&
                    !currentNames.includes(name)
                )
                .map(name => caches.delete(name))
        );

        // 現在開いているページにも適用
        await self.clients.claim();

    })());
});


// ========================================
// キャッシュの読み込み
// ========================================

/**
 * キャッシュ優先
 *
 * HTML・CSS・JS・画像に使用
 */
async function cacheFirst(request, cacheName) {

    const cache = await caches.open(cacheName);

    const cached = await cache.match(request);

    if (cached) {
        return cached;
    }

    const response = await fetch(request);

    if (response.ok) {
        await cache.put(request, response.clone());
    }

    return response;
}


/**
 * ネットワーク優先
 *
 * CSV・JSONに使用
 */
async function networkFirst(request, cacheName) {

    const cache = await caches.open(cacheName);

    try {

        const response = await fetch(request);

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        await cache.put(request, response.clone());

        return response;

    } catch (error) {

        const cached = await cache.match(request);

        if (cached) {
            return cached;
        }

        throw error;
    }
}


// ========================================
// fetchイベント
// ========================================

self.addEventListener("fetch", event => {

    const request = event.request;

    if (request.method !== "GET") {
        return;
    }

    const url = new URL(request.url);

    // 外部サイトと管理範囲外のリクエストは対象外
    if (
        url.origin !== self.location.origin ||
        !url.pathname.startsWith(BASE_URL.pathname)
    ) {
        return;
    }

    // ページ遷移時
    if (request.mode === "navigate") {

        event.respondWith(
            cacheFirst(
                new URL("./index.html", BASE_URL).href,
                CACHE_NAMES.static
            )
        );

        return;
    }

    // CSV・JSON
    if (
        url.pathname.endsWith(".csv") ||
        (
            url.pathname.endsWith(".json") &&
            !url.pathname.endsWith("manifest.json") &&
            !url.pathname.endsWith("assets.json")
        )
    ) {

        event.respondWith(
            networkFirst(request, CACHE_NAMES.data)
        );

        return;
    }

    // 画像
    if (url.pathname.includes("/images/")) {

        event.respondWith(
            cacheFirst(request, CACHE_NAMES.images)
        );

        return;
    }

    // その他
    event.respondWith(
        cacheFirst(request, CACHE_NAMES.static)
    );
});


// ========================================
// HTMLからの更新要求
// ========================================

/**
 * 更新処理の二重実行を防止する
 *
 * Service Workerが再起動された場合は初期化される。
 */
let updateRunning = false;

self.addEventListener("message", event => {

    if (event.data?.type !== "UPDATE_ALL_DATA") {
        return;
    }

    // HTMLから渡された通信用ポート
    const port = event.ports[0];

    if (!port) {
        return;
    }

    if (updateRunning) {

        port.postMessage({
            type: "ERROR",
            message: "現在、更新処理を実行中です。"
        });

        return;
    }

    /**
     * event.waitUntil()
     *
     * 更新処理が実行中であることを
     * ブラウザに通知する。
     */
    event.waitUntil((async () => {

        updateRunning = true;

        try {

            await updateAllData(port);

        } catch (error) {

            port.postMessage({
                type: "ERROR",
                message: error.message
            });

        } finally {

            updateRunning = false;

        }

    })());
});


// ========================================
// 全データ更新処理
// ========================================

/**
 * 全ファイルをサーバーから取得して保存する
 *
 * @param {MessagePort} port
 * HTML側への進捗通知に使用する
 */
async function updateAllData(port) {

    /**
     * assets.jsonをサーバーから取得
     *
     * Service Worker自身のfetch()なので、
     * このService Workerのfetchイベントによる
     * キャッシュ優先処理は通らない。
     */
    const listURL = new URL("assets.json", BASE_URL);

    const listResponse = await fetch(listURL, {
        cache: "no-store"
    });

    if (!listResponse.ok) {
        throw new Error("assets.jsonの取得に失敗しました");
    }

    const files = await listResponse.json();

    if (!Array.isArray(files) || files.length === 0) {
        throw new Error("assets.jsonの内容が不正です");
    }

    // 必須ファイルの登録漏れを確認
    for (const required of ["index.html", "data/songs.csv"]) {
        if (!files.includes(required)) {
            throw new Error(`${required}が一覧にありません`);
        }
    }

    // 保存先キャッシュ
    const cacheMap = {
        static: await caches.open(CACHE_NAMES.static),
        images: await caches.open(CACHE_NAMES.images),
        data: await caches.open(CACHE_NAMES.data)
    };

    let completed = 0;
    const failedFiles = [];

    /**
     * ファイルを1つずつダウンロードする
     *
     * iPhoneへの負荷を抑えるため、
     * 大量の並列通信は行わない。
     */
    for (const file of files) {

        try {

            // アプリのルートディレクトリを基準にする
            const url = new URL(file, BASE_URL);

            // 不正なパスや外部URLを拒否する
            if (
                url.origin !== BASE_URL.origin ||
                !url.pathname.startsWith(BASE_URL.pathname) ||
                url.search ||
                url.hash ||
                url.pathname.endsWith("/service_worker.js")
            ) {
                throw new Error("不正または対象外のパスです");
            }

            /**
             * 最新データを取得
             *
             * HTTPキャッシュを使用せずに取得する。
             */
            const response = await fetch(url, {
                cache: "no-store"
            });

            if (!response.ok || response.type !== "basic") {
                throw new Error(`取得失敗: ${response.status}`);
            }

            // ファイルの種類で保存先を決定
            let targetCache;

            if (file.startsWith("images/")) {

                targetCache = cacheMap.images;

            } else if (file.startsWith("data/")) {

                targetCache = cacheMap.data;

            } else {

                targetCache = cacheMap.static;
            }

            // 最新データを保存
            await targetCache.put(url.href, response.clone());

        } catch (error) {

            failedFiles.push(file);

            console.error(
                "更新失敗:",
                file,
                error
            );
        }

        completed++;

        /**
         * HTMLへ進捗を通知
         */
        port.postMessage({
            type: "PROGRESS",
            completed: completed,
            total: files.length,
            file: file
        });
    }

    /**
     * 取得に失敗したファイルがあれば
     * 更新完了にはしない。
     */
    if (failedFiles.length > 0) {

        throw new Error(
            `${failedFiles.length}件の取得に失敗しました: ` +
            failedFiles.slice(0, 5).join(", ")
        );
    }

    /**
     * 保存済みCSVの内容を取得
     *
     * HTML側のIndexedDB更新処理に渡す。
     */
    const csvURL = new URL("data/songs.csv", BASE_URL);

    const csvResponse =
        await cacheMap.data.match(csvURL.href);

    if (!csvResponse) {
        throw new Error("保存済みCSVが見つかりません");
    }

    const csvContent = await csvResponse.text();

    /**
     * 全ファイル取得完了をHTMLへ通知
     */
    port.postMessage({
        type: "DONE",
        total: files.length,
        csvContent: csvContent
    });
}

