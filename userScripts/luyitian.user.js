// ==UserScript==
// @name         撸一天
// @namespace    gmspider
// @version      2026.12.24
// @description  luyitian.com GMSpider
// @author       Luomo
// @match        https://luyitian.com/*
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
    const PLAY_RE = /^\/vodplay\/(\d+)-(\d+)-(\d+)\/$/;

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

    function pathOf(href) {
        try {
            return new URL(href, location.href).pathname;
        } catch (e) {
            return '';
        }
    }

    function cardOf(link) {
        return link.closest('.video-box, .video-img-box, .video-list-item, li, article') || link.parentElement;
    }

    function listItems() {
        const items = [];
        const seen = {};
        const links = document.querySelectorAll('a[href*="/vodplay/"]');
        for (let i = 0; i < links.length; i++) {
            const link = links[i];
            const match = pathOf(link.getAttribute('href')).match(PLAY_RE);
            if (!match || seen[match[1]]) continue;
            const card = cardOf(link);
            if (!card) continue;
            const title = card.querySelector('h1, h2, h3, h4, h5, h6, .title, .video-title, a[title]');
            const name = cleanText((title && (title.getAttribute('title') || title.textContent)) || link.getAttribute('title'));
            if (!name) continue;
            seen[match[1]] = 1;
            const img = card.querySelector('img[data-src], img[src]');
            const duration = Array.from(card.querySelectorAll('span, time, .duration')).map(el => cleanText(el.textContent))
                .find(text => /^\d{1,2}:\d{2}(?::\d{2})?$/.test(text)) || '';
            items.push({
                vod_id: match[1],
                vod_name: name,
                vod_pic: absUrl(img && (img.getAttribute('data-src') || img.getAttribute('src'))),
                vod_remarks: duration
            });
        }
        return items;
    }

    function pageInfo() {
        const current = parseInt((location.pathname.match(/\/page\/(\d+)\//) ||
            location.pathname.match(/-(\d+)---\.html$/) || [])[1], 10) || 1;
        let pagecount = current;
        document.querySelectorAll('a[href]').forEach(link => {
            const path = pathOf(link.getAttribute('href'));
            const match = path.match(/\/page\/(\d+)\/$/) || path.match(/-(\d+)---\.html$/);
            const page = match ? parseInt(match[1], 10) : 0;
            if (page > pagecount) pagecount = page;
        });
        return {page: current, pagecount: pagecount};
    }

    function listResult() {
        const page = pageInfo();
        return {list: listItems(), page: page.page, pagecount: page.pagecount};
    }

    function playerData() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        if (root.player_aaaa && typeof root.player_aaaa === 'object') return root.player_aaaa;
        const scripts = document.querySelectorAll('script:not([src])');
        for (let i = 0; i < scripts.length; i++) {
            const text = scripts[i].textContent || '';
            const at = text.indexOf('player_aaaa');
            if (at < 0) continue;
            const start = text.indexOf('{', at);
            const end = text.lastIndexOf('}');
            if (start < 0 || end <= start) continue;
            try {
                return JSON.parse(text.slice(start, end + 1));
            } catch (e) {
            }
        }
        return {};
    }

    function decodeUrl(value, encrypt) {
        let url = String(value || '').replace(/\\\//g, '/');
        try {
            if (Number(encrypt) === 2) url = atob(url);
            if (Number(encrypt) > 0) url = decodeURIComponent(url);
        } catch (e) {
        }
        return /^https?:\/\//i.test(url) ? url : '';
    }

    function detailContent(ids) {
        const data = playerData();
        const id = String((ids && ids[0]) || data.id || (location.pathname.match(PLAY_RE) || [])[1] || '');
        if (!id) return {list: []};
        const poster = document.querySelector('.video-img-box img[data-src], .video-img-box img[src], .poster img');
        const content = document.querySelector('.detail-content, .video-info-content, .vod_content, .content-text');
        const title = cleanText((document.querySelector('h1, .page-title, .video-title') || {}).textContent || (data.vod_data || {}).vod_name);
        return {
            list: [{
                vod_id: id,
                vod_name: title || cleanText((data.vod_data || {}).vod_name),
                vod_pic: absUrl(poster && (poster.getAttribute('data-src') || poster.getAttribute('src'))),
                vod_remarks: cleanText((document.querySelector('.video-info .status, .video-info .remarks') || {}).textContent),
                type_name: cleanText((data.vod_data || {}).vod_class),
                vod_content: cleanText(content && content.textContent),
                vod_play_data: [{
                    from: cleanText(data.from) || '默认',
                    media: [{name: '正片', type: 'webview', ext: {url: location.href}}]
                }]
            }]
        };
    }

    function playerContent() {
        const data = playerData();
        const url = decodeUrl(data.url, data.encrypt);
        if (!url) return {name: '撸一天', type: 'match'};
        return {
            name: '撸一天',
            type: 'finalUrl',
            ext: {url: url, header: {Referer: SITE + '/', 'User-Agent': navigator.userAgent}}
        };
    }

    const GmSpider = {
        homeContent() {
            return {
                class: [
                    {type_id: '20', type_name: '国产'},
                    {type_id: '21', type_name: '日本有码'},
                    {type_id: '22', type_name: '日本无码'},
                    {type_id: '23', type_name: '欧美'},
                    {type_id: '24', type_name: '动漫'},
                    {type_id: '25', type_name: '伦理'},
                    {type_id: '28', type_name: '中文字幕'}
                ],
                list: listItems()
            };
        },
        categoryContent: listResult,
        searchContent: listResult,
        detailContent: detailContent,
        playerContent: playerContent
    };

    function setResult(result) {
        if (typeof GmSpiderInject === 'undefined' || !GmSpiderInject.SetSpiderResult) return;
        GmSpiderInject.SetSpiderResult(JSON.stringify(result));
    }

    function run() {
        const fn = GmSpider[GMSpiderArgs.fName];
        if (typeof fn !== 'function') return setResult({list: []});
        Promise.resolve(fn.apply(null, GMSpiderArgs.fArgs || []))
            .then(result => setResult(result || {list: []}))
            .catch(() => setResult(GMSpiderArgs.fName === 'playerContent' ? {type: 'match'} : {list: []}));
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(run, 0));
    } else {
        setTimeout(run, 0);
    }
})();
