// ==UserScript==
// @name         夜社
// @namespace    gmspider
// @version      2026.12.23
// @description  夜社视频与 AI 短剧 GMSpider
// @author       Luomo
// @match        https://xn---5faxbcshqj-7y9qw37kb64aobt.bazhakecoffee.com/*
// @match        https://yeshex.com/*
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
    'use strict';

    const GMSpiderArgs = {fName: 'homeContent', fArgs: [true]};
    if (typeof GmSpiderInject !== 'undefined') {
        try {
            const args = JSON.parse(GmSpiderInject.GetSpiderArgs());
            GMSpiderArgs.fName = args.shift();
            GMSpiderArgs.fArgs = args;
        } catch (e) {
        }
    }

    const SITE = location.origin;
    const PLAY_RE = /^\/play\/(\d+)\/1\/1\.html$/;
    let pageDoc = document;

    // 移动端 UA 拿到的是 gzip+base64 压缩页，依赖外部 pako 解压；这里自行解压，不依赖它加载成功
    function payloadBytes() {
        const scripts = document.querySelectorAll('script:not([src])');
        for (let i = 0; i < scripts.length; i++) {
            const match = (scripts[i].textContent || '').match(/atob\("([^"]+)"\)/);
            if (!match) continue;
            const binary = atob(match[1]);
            const bytes = new Uint8Array(binary.length);
            for (let j = 0; j < binary.length; j++) bytes[j] = binary.charCodeAt(j);
            return bytes;
        }
        return null;
    }

    function decodePayload() {
        const bytes = payloadBytes();
        if (!bytes) return Promise.resolve(null);
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        let htmlPromise;
        if (typeof DecompressionStream !== 'undefined') {
            const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
            htmlPromise = new Response(stream).text();
        } else if (root.pako && root.pako.inflate) {
            htmlPromise = Promise.resolve(root.pako.inflate(bytes, {toText: true}));
        } else {
            return Promise.resolve(null);
        }
        return htmlPromise.then(html => new DOMParser().parseFromString(html, 'text/html'));
    }

    function preparePage() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (root.player_aaaa || document.querySelector('a[href*="/play/"]')) return Promise.resolve();
        return decodePayload().then(doc => {
            if (doc && doc.body) pageDoc = doc;
        }).catch(() => {});
    }

    function cleanText(value) {
        return String(value || '').replace(/\s+/g, ' ').trim();
    }

    function absUrl(value) {
        if (!value) return '';
        try {
            return new URL(value, location.href).href;
        } catch (e) {
            return '';
        }
    }

    function imageUrl(scope) {
        const img = scope.querySelector('img');
        if (!img) return '';
        return absUrl(img.getAttribute('data-original') || img.getAttribute('data-src') || img.getAttribute('src'));
    }

    function cardScope(link) {
        return link.closest('li, article, .module-item, .module-card-item, .public-list-box, .vodlist_item') ||
            link.parentElement || link;
    }

    function cardName(link, scope) {
        const title = scope.querySelector('[title], h2, h3, .module-card-item-title, .public-list-exp');
        return cleanText(link.getAttribute('title') || (title && title.getAttribute('title')) ||
            (title && title.textContent) || link.textContent);
    }

    function cardRemarks(scope) {
        const nodes = scope.querySelectorAll('.module-item-note, .module-card-item-note, .public-list-prb, .pic-text, .duration, .remarks, span');
        for (let i = 0; i < nodes.length; i++) {
            const text = cleanText(nodes[i].textContent);
            const match = text.match(/(?:\d+\s*集|\d{1,2}:\d{2}(?::\d{2})?|已完结|更新至\s*\d+\s*集)/);
            if (match) return match[0].replace(/\s+/g, '');
        }
        return '';
    }

    function cardStyle(pic) {
        return {
            type: 'rect',
            ratio: /\/short\/vod\//.test(pic) ? 0.75 : 1.52
        };
    }

    function listItems() {
        const items = [];
        const seen = {};
        const links = pageDoc.querySelectorAll('a[href*="/play/"]');
        for (let i = 0; i < links.length; i++) {
            const link = links[i];
            let path = '';
            try {
                path = new URL(link.getAttribute('href'), location.href).pathname;
            } catch (e) {
                continue;
            }
            const match = path.match(PLAY_RE);
            if (!match || seen[match[1]]) continue;
            const scope = cardScope(link);
            const name = cardName(link, scope);
            if (!name) continue;
            seen[match[1]] = 1;
            const pic = imageUrl(scope);
            items.push({
                vod_id: match[1],
                vod_name: name,
                vod_pic: pic,
                style: cardStyle(pic),
                vod_remarks: cardRemarks(scope)
            });
        }
        return items;
    }

    function pageInfo() {
        const text = cleanText(pageDoc.body && pageDoc.body.textContent);
        const match = text.match(/当前\s*(\d+)\s*\/\s*(\d+)\s*页/);
        if (match) {
            return {page: parseInt(match[1], 10), pagecount: parseInt(match[2], 10)};
        }
        const current = parseInt((location.pathname.match(/\/page\/(\d+)/) || [])[1], 10) || 1;
        const hasNext = !!pageDoc.querySelector('a[href*="/page/' + (current + 1) + '"]');
        return {page: current, pagecount: hasNext ? current + 1 : current};
    }

    function buildList() {
        const page = pageInfo();
        return {list: listItems(), page: page.page, pagecount: page.pagecount};
    }

    function playerData() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (root.player_aaaa && typeof root.player_aaaa === 'object') return root.player_aaaa;
        const scripts = pageDoc.querySelectorAll('script:not([src])');
        for (let i = 0; i < scripts.length; i++) {
            const text = scripts[i].textContent || '';
            const at = text.indexOf('player_aaaa');
            if (at < 0) continue;
            const start = text.indexOf('{', at);
            if (start < 0) continue;
            const ends = [text.indexOf('};', start), text.lastIndexOf('}')];
            for (let j = 0; j < ends.length; j++) {
                if (ends[j] <= start) continue;
                try {
                    return JSON.parse(text.slice(start, ends[j] + 1));
                } catch (e) {
                }
            }
        }
        return {};
    }

    function decodeUrl(value, encrypt) {
        let url = String(value || '').replace(/\\\//g, '/').replace(/\\u0026/gi, '&');
        try {
            if (Number(encrypt) === 2) url = atob(url);
            if (Number(encrypt) > 0) url = decodeURIComponent(url);
        } catch (e) {
        }
        return /^https?:\/\//i.test(url) ? url : '';
    }

    function metaDescription() {
        const meta = pageDoc.querySelector('meta[property="og:description"], meta[name="description"]');
        return cleanText(meta && meta.getAttribute('content'));
    }

    function episodeMedia(id) {
        const episodes = {};
        const links = pageDoc.querySelectorAll('a[href*="/play/' + id + '/1/"]');
        for (let i = 0; i < links.length; i++) {
            let path = '';
            try {
                path = new URL(links[i].getAttribute('href'), location.href).pathname;
            } catch (e) {
                continue;
            }
            const match = path.match(new RegExp('^/play/' + id + '/1/(\\d+)\\.html$'));
            if (match) episodes[parseInt(match[1], 10)] = absUrl(path);
        }
        const bodyText = cleanText(pageDoc.body && pageDoc.body.textContent);
        const countMatch = bodyText.match(/章节目录\s*[（(]共\s*(\d+)\s*集[）)]/);
        const count = countMatch ? parseInt(countMatch[1], 10) : 0;
        for (let episode = 1; episode <= count; episode++) {
            if (!episodes[episode]) episodes[episode] = SITE + '/play/' + id + '/1/' + episode + '.html';
        }
        const numbers = Object.keys(episodes).map(Number).sort((left, right) => left - right);
        if (!numbers.length) {
            return [{name: '正片', type: 'webview', ext: {url: SITE + '/play/' + id + '/1/1.html'}}];
        }
        return numbers.map(episode => ({
            name: '第' + (episode < 10 ? '0' + episode : episode) + '集',
            type: 'webview',
            ext: {url: episodes[episode]}
        }));
    }

    function buildDetail(ids) {
        const data = playerData();
        const vodData = data.vod_data || {};
        const id = String((ids && ids[0]) || data.id ||
            ((location.pathname.match(/^\/play\/(\d+)/) || [])[1] || ''));
        if (!id) return {list: []};
        const heading = Array.from(pageDoc.querySelectorAll('h1')).map(element => cleanText(element.textContent))
            .find(text => text && text !== '夜社') || '';
        const name = cleanText(vodData.vod_name || heading).replace(/\s*-\s*第\s*\d+\s*集\s*$/, '');
        const media = episodeMedia(id);
        return {
            list: [{
                vod_id: id,
                vod_name: name,
                vod_pic: absUrl(vodData.vod_pic || ''),
                vod_remarks: media.length > 1 ? '共' + media.length + '集' : '',
                type_name: cleanText(vodData.vod_class),
                vod_content: metaDescription(),
                vod_play_data: [{from: '夜社', media: media}]
            }]
        };
    }

    function currentMediaUrl() {
        const video = document.querySelector('video');
        const sources = [
            video && video.currentSrc,
            video && video.getAttribute('src'),
            document.querySelector('video source[src], source[src]') &&
                document.querySelector('video source[src], source[src]').getAttribute('src')
        ];
        for (let i = 0; i < sources.length; i++) {
            const url = absUrl(sources[i]);
            if (/^https?:\/\//i.test(url)) return url;
        }
        const data = playerData();
        const direct = decodeUrl(data.url || data.video_url || data.videoSrc, data.encrypt);
        if (direct) return direct;
        const html = pageDoc.documentElement ? pageDoc.documentElement.innerHTML : '';
        const match = html.match(/"(?:video_url|videoSrc|url)"\s*:\s*"(https?:\\?\/\\?\/[^"<]+)"/);
        return match ? decodeUrl(match[1], 0) : '';
    }

    const GmSpider = {
        homeContent() {
            return {
                class: [
                    {type_id: '2', type_name: '视频'},
                    {type_id: '13', type_name: 'AI短剧'},
                    {type_id: '11', type_name: '国产视频'},
                    {type_id: '12', type_name: '日本AV'},
                    {type_id: '14', type_name: '欧美无码'},
                    {type_id: '35', type_name: '韩国BJ'},
                    {type_id: '1', type_name: '动漫'},
                    {type_id: '7', type_name: '同人作品'},
                    {type_id: '8', type_name: '动画卡通'},
                    {type_id: '10', type_name: '3D动漫'},
                    {type_id: '9', type_name: '中文动漫'},
                    {type_id: '32', type_name: '里番'},
                    {type_id: '33', type_name: '泡面番'}
                ],
                list: listItems()
            };
        },
        categoryContent() {
            return buildList();
        },
        searchContent() {
            return buildList();
        },
        detailContent(ids) {
            return buildDetail(ids);
        },
        playerContent() {
            const url = currentMediaUrl();
            if (!url) return {name: '夜社', type: 'match'};
            return {
                name: '夜社',
                type: 'finalUrl',
                ext: {
                    url: url,
                    header: {Referer: SITE + '/', 'User-Agent': navigator.userAgent}
                }
            };
        }
    };

    function setResult(result) {
        if (typeof GmSpiderInject === 'undefined' || !GmSpiderInject.SetSpiderResult) return;
        GmSpiderInject.SetSpiderResult(JSON.stringify(result));
    }

    function run() {
        const fn = GmSpider[GMSpiderArgs.fName];
        if (typeof fn !== 'function') {
            setResult({list: []});
            return;
        }
        preparePage()
            .then(() => fn.apply(null, GMSpiderArgs.fArgs || []))
            .then(result => setResult(result || {list: []}))
            .catch(() => setResult(GMSpiderArgs.fName === 'playerContent' ? {type: 'match'} : {list: []}));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(run, 0));
    } else {
        setTimeout(run, 0);
    }
})();