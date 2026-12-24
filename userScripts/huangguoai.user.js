// ==UserScript==
// @name         黄果短剧
// @namespace    gmspider
// @version      2026.12.24
// @description  黄果短剧 GMSpider
// @author       Luomo
// @match        https://huangguoai.com/*
// @match        https://klhs.sugkkcrg.cc/*
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
    const GMSpiderArgs = {};
    if (typeof GmSpiderInject !== 'undefined') {
        try {
            const args = JSON.parse(GmSpiderInject.GetSpiderArgs());
            GMSpiderArgs.fName = args.shift();
            GMSpiderArgs.fArgs = args;
        } catch (e) {
            // 参数未就绪/已被取空：退回首页调用，不静默死亡
            GMSpiderArgs.fName = "homeContent";
            GMSpiderArgs.fArgs = [true];
        }
    } else {
        // Chrome 调试时手动指定方法
        GMSpiderArgs.fName = "homeContent";
        GMSpiderArgs.fArgs = [true];
    }
    Object.freeze(GMSpiderArgs);

    const SITE = location.origin;
    const LIST_MAX_W = 240;      // 列表封面降采样宽度（盒子性能弱，取小一些）
    const LIST_QUALITY = 0.65;
    const DETAIL_MAX_W = 360;
    const COVER_CONCURRENCY = 4;   // 封面并发上限：一次解太多会把弱盒子拖死
    const COVER_TIMEOUT = 12000;   // 单图看门狗：卡住就放弃这一张，不让整页等死
    const COVERS_TIMEOUT = 8000;   // covers 接口兜底超时：卡住直接返回空，不让整页等死
    const PLAYBACK_TIMEOUT = 10000;
    const MAX_CACHE = 300;         // 封面缓存条数上限（盒子 localStorage 配额有限）

    // ==================== 图片解密管线 ====================
    // 封面字节是 AES-CBC 密文；2026-12 起站点 worker 要求每条消息自带密钥，故改用 crypto.subtle 自解。
    // 密钥由站点 crypto-image-protocol.js 公开在 window.CryptoImageProtocol，读不到时用当前值兜底。
    const KEY_FALLBACK = 'f5d965df75336270';
    const IV_FALLBACK = '97b60394abc2fbe1';

    function readKeyIv() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const p = root.CryptoImageProtocol || {};
        return {key: p.decryptKey || KEY_FALLBACK, iv: p.decryptIV || IV_FALLBACK};
    }

    /** 图片魔数判定：JPEG/PNG/GIF/WEBP。用来区分密文与明文。 */
    function isImageBytes(u8) {
        if (u8.length < 12) return false;
        if (u8[0] === 0xff && u8[1] === 0xd8 && u8[2] === 0xff) return true;
        if (u8[0] === 0x89 && u8[1] === 0x50 && u8[2] === 0x4e && u8[3] === 0x47) return true;
        if (u8[0] === 0x47 && u8[1] === 0x49 && u8[2] === 0x46) return true;
        return u8[0] === 0x52 && u8[1] === 0x49 && u8[2] === 0x46 && u8[8] === 0x57;
    }

    async function decodeCoverBytes(buf) {
        if (isImageBytes(new Uint8Array(buf))) return new Blob([buf]);
        const kv = readKeyIv();
        const enc = new TextEncoder();
        const key = await crypto.subtle.importKey('raw', enc.encode(kv.key), {name: 'AES-CBC'}, false, ['decrypt']);
        return new Blob([await crypto.subtle.decrypt({name: 'AES-CBC', iv: enc.encode(kv.iv)}, key, buf)]);
    }

    function lsGet(key) {
        try {
            return localStorage.getItem(key);
        } catch (e) {
            return null;
        }
    }

    function lsSet(key, val) {
        try {
            localStorage.setItem(key, val);
        } catch (e) {
        }
    }

    /** 写封面缓存并裁剪：只保留最近写入的 MAX_CACHE 条，避免弱盒子配额被撑满。
        淘汰顺序按写入先后，非严格 LRU——热图长期不重写也可能被挤出，最坏重新解密一次。 */
    function cachePut(key, uri) {
        lsSet(key, uri);
        try {
            const meta = JSON.parse(lsGet('hgg:meta') || '[]');
            const i = meta.indexOf(key);
            if (i >= 0) meta.splice(i, 1);
            meta.push(key);
            while (meta.length > MAX_CACHE) {
                localStorage.removeItem(meta.shift());
            }
            lsSet('hgg:meta', JSON.stringify(meta));
        } catch (e) {
        }
    }

    /** 给 Promise 加超时：超时或出错都返回 null，封面失败一律降级为空串。 */
    function withTimeout(p, ms) {
        return new Promise(function (resolve) {
            const t = setTimeout(function () {
                resolve(null);
            }, ms);
            p.then(function (v) {
                clearTimeout(t);
                resolve(v);
            }, function () {
                clearTimeout(t);
                resolve(null);
            });
        });
    }

    /** 有限并发 map：解密+解码是重活，必须限流。 */
    function mapLimit(arr, limit, fn) {
        return new Promise(function (resolve) {
            const out = new Array(arr.length);
            let next = 0, done = 0;
            if (!arr.length) return resolve(out);
            function run() {
                if (next >= arr.length) return;
                const idx = next++;
                Promise.resolve(fn(arr[idx])).then(function (v) {
                    out[idx] = v;
                }, function () {
                    out[idx] = '';
                }).then(function () {
                    if (++done === arr.length) resolve(out);
                    else run();
                });
            }
            for (let i = 0; i < Math.min(limit, arr.length); i++) run();
        });
    }

    /** blob → data URI：解码期直接降采样，不产生全尺寸中间位图。 */
    function downscale(blob, maxWidth, quality) {
        return createImageBitmap(blob, {resizeWidth: maxWidth, resizeQuality: 'low'}).then(function (bmp) {
            const canvas = document.createElement('canvas');
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            canvas.getContext('2d').drawImage(bmp, 0, 0);
            bmp.close();
            return canvas.toDataURL('image/jpeg', quality);
        });
    }

    /** 站点选图规则：原图 host 在 webp.hosts 内时，WebP 版是 base + pathname + '.webp'（不带签名）。 */
    function webpUrl(src) {
        let w = null;
        try {
            const node = document.getElementById('crypto-image-config');
            w = node ? (JSON.parse(node.textContent || '{}').cdn || {}).webp : null;
        } catch (e) {
        }
        if (!w || !w.enabled || !w.base || !Array.isArray(w.hosts)) return '';
        try {
            const u = new URL(src);
            if (w.hosts.indexOf(u.host.toLowerCase()) < 0) return '';
            return w.base.replace(/\/+$/, '') + u.pathname + '.webp';
        } catch (e) {
            return '';
        }
    }

    async function fetchCover(url, maxWidth, quality) {
        const r = await fetch(url);
        if (!r.ok) throw new Error('cover ' + r.status);
        return downscale(await decodeCoverBytes(await r.arrayBuffer()), maxWidth, quality);
    }

    // 原图签名常 403/504，与站点加载器一致：先取 WebP（更小），失败再退回原图
    async function coverToDataUri(url, maxWidth, quality) {
        const webp = webpUrl(url);
        if (webp) {
            try {
                return await fetchCover(webp, maxWidth, quality);
            } catch (e) {
            }
        }
        return fetchCover(url, maxWidth, quality);
    }

    /** 按缓存键取封面 data URI：localStorage 缓存 → 解密生成。失败返回空串。
        签名 URL 约几小时过期，data URI 不会，所以缓存的是 data URI。 */
    async function getPicDataUri(cacheKey, rawUrl, maxWidth, quality) {
        if (!cacheKey || !rawUrl) return '';
        const key = 'hgg:img:' + cacheKey;
        const cached = lsGet(key);
        if (cached) return cached;
        const uri = await withTimeout(coverToDataUri(rawUrl, maxWidth, quality), COVER_TIMEOUT);
        if (uri) cachePut(key, uri);
        return uri || '';
    }

    function batchGetPics(idUrls, maxWidth, quality) {
        return mapLimit(idUrls, COVER_CONCURRENCY, function (iu) {
            return getPicDataUri(iu.id, iu.url, maxWidth, quality);
        });
    }

    /** 批量解析签名封面 URL：POST /api/media/covers（type+id → 签名 URL）。
        带 COVERS_TIMEOUT 兜底：接口卡住也返回空，不让整页等死。 */
    function fetchCovers(idList) {
        return new Promise(function (resolve) {
            const out = {};
            if (!idList || !idList.length) return resolve(out);
            const ctl = typeof AbortController === 'function' ? new AbortController() : null;
            const timer = setTimeout(function () {
                if (ctl) ctl.abort();
                resolve(out);
            }, COVERS_TIMEOUT);
            fetch(SITE + '/api/media/covers', {
                method: 'POST',
                headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({
                    items: idList.map(function (id) {
                        return {type: 'video', id: parseInt(id, 10)};
                    })
                }),
                signal: ctl ? ctl.signal : undefined
            }).then(function (r) {
                return r.json();
            }).then(function (j) {
                const covers = (j && j.data && j.data.covers) || {};
                Object.keys(covers).forEach(function (k) {
                    const m = k.match(/^video:(\d+)$/);
                    if (m) out[m[1]] = covers[k];
                });
                clearTimeout(timer);
                resolve(out);
            }).catch(function () {
                clearTimeout(timer);
                resolve(out);
            });
        });
    }

    // ==================== 页面工具 ====================

    /** 页面可能输出多个 JSON-LD 块；拍平成 @graph 节点数组。 */
    function getLdNodes() {
        const nodes = [];
        [].forEach.call(document.querySelectorAll('script[type="application/ld+json"]'), function (s) {
            let data = null;
            try {
                data = JSON.parse(s.textContent);
            } catch (e) {
                return;
            }
            [].forEach.call((data && data['@graph']) || [], function (n) {
                nodes.push(n);
            });
        });
        return nodes;
    }

    /** 按 @type 取第一个 JSON-LD 节点（ItemList 列表条目、VideoObject 详情）。 */
    function getLdNode(type) {
        const nodes = getLdNodes();
        for (let i = 0; i < nodes.length; i++) {
            const types = Array.isArray(nodes[i]['@type']) ? nodes[i]['@type'] : [nodes[i]['@type']];
            if (types.indexOf(type) >= 0) return nodes[i];
        }
        return null;
    }

    /** 从页面 JSON-LD 中提取 ItemList 条目（首页 #home-itemlist、分类页等）。 */
    function getLdItemList() {
        const node = getLdNode('ItemList');
        return (node && Array.isArray(node.itemListElement)) ? node.itemListElement : null;
    }

    /** 视频链接取 id：2026-10-11 改版前列表是 /detail/<id>/，现在是 /video/<id>/。 */
    function videoIdFromUrl(url) {
        const m = (url || '').match(/\/video\/(\d+)\//);
        return m ? m[1] : '';
    }

    /** 卡片标题：去掉 "全集在线观看" 这类只给读屏用的补全文案（.sr-only）。 */
    function cardTitle(card) {
        const a = card.querySelector('.hg-drama-card__title a');
        if (!a) return '';
        const clone = a.cloneNode(true);
        const sr = clone.querySelector('.sr-only');
        if (sr) sr.parentNode.removeChild(sr);
        return clone.textContent.trim();
    }

    /**
     * DOM 卡片数据源：搜索页没有 JSON-LD，只有卡片。
     * 只取 .hg-card-grid 内的卡片（搜索结果），跳过 .hg-search-suggest__guess（"猜你想搜"，不是命中）。
     * 卡片自带明文封面 img[data-src] 和集数角标 data-ep-base，不用再问 covers 接口。
     */
    function getDomItems() {
        const items = [];
        [].forEach.call(document.querySelectorAll('.hg-card-grid .hg-drama-card'), function (card) {
            if (card.closest('.hg-search-suggest__guess')) return;
            const link = card.querySelector('.hg-drama-card__cover-link') || card.querySelector('.hg-drama-card__title a');
            const id = videoIdFromUrl(link && link.getAttribute('href'));
            if (!id) return;
            const img = card.querySelector('img[data-src]');
            const badge = card.querySelector('.hg-drama-card__episode');
            items.push({
                id: id,
                name: cardTitle(card),
                pic: (img && img.getAttribute('data-src')) || '',
                remarks: badge ? (badge.getAttribute('data-ep-base') || badge.textContent || '').trim() : ''
            });
        });
        return items;
    }

    /** 卡片 id → {pic, remarks}：分类页 LD 不带封面和集数，从同页 DOM 卡片补。 */
    function domCardMap() {
        const map = {};
        getDomItems().forEach(function (it) {
            if (!map[it.id]) map[it.id] = it;
        });
        return map;
    }

    /** JSON-LD ItemList → 去重条目（LD 条目只有 name/url，封面留空，回头用 covers 接口补）。 */
    function ldItems(list) {
        const items = [];
        const seen = {};
        [].forEach.call(list || [], function (it) {
            const id = videoIdFromUrl(it.url);
            if (!id || seen[id]) return;
            seen[id] = 1;
            items.push({id: id, name: (it.name || '').trim(), pic: '', remarks: ''});
        });
        return items;
    }

    /**
     * 视频列表（首页/分类/搜索共用）：JSON-LD ItemList 优先——名称干净（DOM 标题带"全集在线观看"
     * 之类的后缀）、条目比渲染出的卡片全；无 LD（搜索页）或 LD 里没有 /video/ 条目时退回 DOM 卡片。
     * 封面：签名 URL（covers 接口或 data-src）→ 站点 worker 解密 → 降采样 data URI。
     */
    async function buildList() {
        let items = ldItems(getLdItemList());
        if (items.length) {
            const cards = domCardMap();
            items.forEach(function (it) {
                const card = cards[it.id];
                if (!card) return;
                it.pic = card.pic;
                it.remarks = card.remarks;
            });
        } else {
            items = getDomItems();
        }
        if (!items.length) return [];
        const needCover = items.filter(function (it) {
            return !it.pic;
        });
        if (needCover.length) {
            const covers = await fetchCovers(needCover.map(function (it) {
                return it.id;
            }));
            needCover.forEach(function (it) {
                it.pic = covers[it.id] || '';
            });
        }
        const pics = await batchGetPics(items.map(function (it) {
            return {id: it.id, url: it.pic};
        }), LIST_MAX_W, LIST_QUALITY);
        return items.map(function (it, i) {
            return {vod_id: it.id, vod_name: it.name, vod_pic: pics[i] || '', vod_remarks: it.remarks || ''};
        });
    }

    const GmSpider = (function () {
        return {
            homeContent: async function () {
                // ai-huanlian / ai-mogai 已下线（410）
                const categories = [
                    {type_id: 'recommend', type_name: '热门推荐'},
                    {type_id: 'newest', type_name: '最近上新'},
                    {type_id: 'original', type_name: '黄果原创'},
                    {type_id: 'ai-duanju', type_name: 'AI成人短剧'},
                    {type_id: 'ai-manju', type_name: 'AI成人漫剧'}
                ];
                return {
                    class: categories,
                    list: await buildList()
                };
            },

            categoryContent: async function (tid, pg, filter, extend) {
                // 分类页同首页：默认 application/ld+json 的 ItemList 为数据源；
                // 不解析分页导航（pagecount 固定 1），翻页靠 loadUrl 模板里的 ${pg}。
                return {
                    list: await buildList(),
                    pagecount: 1000
                };
            },

            searchContent: async function (key, pg, quick) {
                // 搜索页没有 JSON-LD，buildList 会退回 DOM 卡片（只取结果网格，不含"猜你想搜"）
                return {list: await buildList()};
            },

            detailContent: async function (ids) {
                const id = ids[0];
                // 2026-10-11 改版：详情页 /detail/<id>/ → /video/<id>/，页面本身即播放页
                // （hg-web-detail__* 全族换成 hg-web-play__*），简介/日期改从 JSON-LD 取。
                const titleEl = document.querySelector('.hg-web-play__title') || document.querySelector('h1');
                const vo = getLdNode('VideoObject') || {};
                const wp = getLdNode('WebPage') || {};

                // 选集：a[data-ep-id]（第 1 集 href 就是 /video/<id>/，之后是 /video/<id>/ep-N/）。
                const eps = [];
                [].forEach.call(document.querySelectorAll('a[data-ep-id]'), function (el) {
                    const ep = parseInt(el.getAttribute('data-ep-id'), 10);
                    if (ep > 0) eps.push(ep);
                });
                if (!eps.length) eps.push(1);   // 没有选集网格时按单集处理
                eps.sort(function (a, b) {
                    return a - b;
                });

                // 播放地址在点击时才向接口申请（签名约 2 小时过期），这里只给分集页
                const media = eps.map(function (ep) {
                    return {
                        name: '第' + (ep < 10 ? '0' + ep : ep) + '集',
                        type: 'webview',
                        ext: {url: SITE + '/video/' + id + '/' + (ep > 1 ? 'ep-' + ep + '/' : '')}
                    };
                });

                // 备注：侧栏标题下的 "更新至 N 集"（已完结/全集同理），回退到选集数量
                const sideHead = document.querySelector('.hg-web-play__side-head');
                const rm = ((sideHead && sideHead.textContent) || '').match(/(已完结|更新至\s*\d+\s*集|全\s*\d+\s*集)/);
                const remarks = rm ? rm[1].replace(/\s+/g, '') : '更新至' + eps.length + '集';

                // 年份：JSON-LD 的发布日期
                const dm = ((vo.uploadDate || wp.datePublished) || '').match(/(20\d{2})-/);

                // 类型标签：页面 .hg-web-play__tags 里的可点击标签（LD 的 genre 只有中文名、没有 slug，
                // 生成不了跳转，所以只用来核对）
                const tags = [];
                const tv = getLdNode('TVSeries') || {};
                const tagEls = document.querySelectorAll('.hg-web-play__tags .hg-tag');
                [].forEach.call(tagEls.length ? tagEls : [], function (el) {
                    const name = el.textContent.trim();
                    if (!name) return;
                    // [a=cr] 可点击标签：id 取 /tag/{slug}/ 的路径（如 tag/chaonengli），点击触发 categoryContent
                    const tagId = (el.getAttribute('href') || '').split('/').filter(Boolean).join('/');
                    tags.push(`[a=cr:{"id":"${tagId}/page","name":"${name}"}/]#${name}[/a]`);
                });

                if (!tags.length && Array.isArray(tv.genre)) {
                    tv.genre.forEach(function (g) {
                        tags.push('#' + g);
                    });
                }
                // 简介：TVSeries/VideoObject 是全文，WebPage.description 是截断版，只作兜底
                const content = (tv.description || vo.description || wp.description || '').trim();
                // 详情页没有自己的封面元素，海报走 covers 接口拿当前签名 URL
                const covers = await fetchCovers([id]);
                const pic = await getPicDataUri('detail:' + id, covers[id] || '', DETAIL_MAX_W, 0.7);

                const name = (titleEl && titleEl.textContent.trim())
                    || ((vo.isPartOf && vo.isPartOf.name) || '');   // LD 的 name 带"第N集"，只用系列名兜底

                const vod = {
                    vod_id: id,
                    vod_name: name,
                    vod_pic: pic,
                    vod_remarks: remarks,
                    vod_year: dm ? dm[1] : '',
                    type_name: tags.join(' '),
                    vod_content: content,
                    vod_play_data: [{from: '黄果', media: media}]
                };
                return {list: [vod]};
            },

            playerContent: async function (flag, id, vipFlags) {
                // 2026-12 起旧 GET /api/videos/<id>/play 的 video_url 恒为空；
                // 改为在分集页 POST /api/videos/<id>/episodes/<ep>/playback，取 data.streams.main。
                const m = location.pathname.match(/^\/video\/(\d+)\/(?:ep-(\d+)\/)?/);
                if (!m) return {type: 'finalUrl', ext: {url: ''}};
                const ep = m[2] || '1';
                let d = {};
                try {
                    const r = await withTimeout(fetch(SITE + '/api/videos/' + m[1] + '/episodes/' + ep + '/playback', {
                        method: 'POST',
                        headers: {'Content-Type': 'application/json'},
                        body: '{}'
                    }).then(function (res) {
                        return res.json();
                    }), PLAYBACK_TIMEOUT);
                    d = (r && r.data) || {};
                } catch (e) {
                }
                const url = (d.streams && d.streams.main) || '';
                if (!url) return {type: 'finalUrl', ext: {url: ''}};
                const header = {Referer: SITE + '/', 'User-Agent': navigator.userAgent};
                const cdn = d.cdn || {};
                // 站点播放器只给 .m3u8 请求带鉴权头；当前不带也能拉，带上与站点行为一致
                if (cdn.m3u8Enabled && cdn.authKey && cdn.authValue && cdn.app) {
                    header[cdn.authKey] = cdn.authValue;
                    header['x-cdn-app'] = cdn.app;
                }
                return {type: 'finalUrl', ext: {url: url, header: header}};
            }
        };
    })();

    // 站点自身的 jQuery 是 require.js AMD 模块，全局可用时机不可控；
    // 用原生 DOMContentLoaded 触发，任何失败都回写空结果，避免 app 干等超时。
    function run() {
        GmSpider[GMSpiderArgs.fName](...GMSpiderArgs.fArgs).then(function (result) {
            if (typeof GmSpiderInject !== 'undefined') {
                GmSpiderInject.SetSpiderResult(JSON.stringify(result));
            }
        }).catch(function () {
            if (typeof GmSpiderInject !== 'undefined') {
                GmSpiderInject.SetSpiderResult('{"list":[]}');
            }
        });
    }
    function onReady() {
        try {
            run();
        } catch (e) {
            if (typeof GmSpiderInject !== 'undefined') {
                GmSpiderInject.SetSpiderResult('{"list":[]}');
            }
        }
    }
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', onReady);
    } else {
        onReady();
    }
})();
