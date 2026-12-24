// ==UserScript==
// @name         第一动漫
// @namespace    gmspider
// @version      2026.12.24
// @description  1anime.me GMSpider
// @author       Luomo
// @match        https://1anime.me/*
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
    const DETAIL_RE = /^\/voddetail\/(\d+)\.html$/;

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

    function listItems() {
        const items = [];
        const seen = {};
        // 分类页是 .module-item，搜索页是 .module-search-item
        const cards = document.querySelectorAll('.module-item, .module-search-item');
        for (let i = 0; i < cards.length; i++) {
            const card = cards[i];
            const link = card.querySelector('h3 a[href*="/voddetail/"], .module-item-title, a[href*="/voddetail/"]');
            const match = link && pathOf(link.getAttribute('href')).match(DETAIL_RE);
            if (!match || seen[match[1]]) continue;
            const name = cleanText(link.getAttribute('title') || link.textContent);
            if (!name) continue;
            seen[match[1]] = 1;
            const img = card.querySelector('img');
            const note = card.querySelector('.module-item-text, .video-serial');
            items.push({
                vod_id: match[1],
                vod_name: name,
                vod_pic: absUrl(img && (img.getAttribute('data-src') || img.getAttribute('data-original'))),
                vod_remarks: cleanText(note && note.textContent)
            });
        }
        return items;
    }

    function pageInfo() {
        const current = document.querySelector('#page .page-current');
        const page = parseInt(current && current.textContent, 10) || 1;
        let pagecount = page;
        document.querySelectorAll('#page a[href]').forEach(link => {
            const match = pathOf(link.getAttribute('href')).match(/-(\d+)---\.html$/);
            const value = match ? parseInt(match[1], 10) : 0;
            if (value > pagecount) pagecount = value;
        });
        return {page: page, pagecount: pagecount};
    }

    function listResult() {
        const page = pageInfo();
        return {list: listItems(), page: page.page, pagecount: page.pagecount};
    }

    function infoValue(label) {
        const titles = document.querySelectorAll('.video-info-itemtitle');
        for (let i = 0; i < titles.length; i++) {
            if (cleanText(titles[i].textContent).indexOf(label) !== 0) continue;
            const value = titles[i].nextElementSibling;
            return cleanText(value && value.textContent).replace(/^\/\s*|\s*\/$/g, '').replace(/\s*\/\s*/g, ',');
        }
        return '';
    }

    function playData(id) {
        const tabs = Array.from(document.querySelectorAll('.module-tab-item[data-dropdown-value]'))
            .map(tab => cleanText(tab.getAttribute('data-dropdown-value')));
        const groups = document.querySelectorAll('[id^="sort-item-"]');
        const result = [];
        for (let i = 0; i < groups.length; i++) {
            const media = [];
            groups[i].querySelectorAll('a[href*="/vodplay/"]').forEach(link => {
                const path = pathOf(link.getAttribute('href'));
                if (!new RegExp('^/vodplay/' + id + '-\\d+-\\d+\\.html$').test(path)) return;
                media.push({name: cleanText(link.textContent) || '正片', type: 'webview', ext: {url: SITE + path}});
            });
            if (media.length) result.push({from: tabs[i] || '线路' + (i + 1), media: media});
        }
        if (!result.length) {
            result.push({from: '默认', media: [{name: '正片', type: 'webview', ext: {url: SITE + '/vodplay/' + id + '-1-1.html'}}]});
        }
        return result;
    }

    function detailContent(ids) {
        const id = String((ids && ids[0]) || (location.pathname.match(DETAIL_RE) || [])[1] || '');
        if (!id) return {list: []};
        const poster = document.querySelector('.module-item-pic img, .video-cover img');
        const meta = document.querySelector('meta[property="og:image"]');
        const content = document.querySelector('.vod_content span, .vod_content');
        const year = infoValue('上映').match(/\d{4}/);
        return {
            list: [{
                vod_id: id,
                vod_name: cleanText(document.querySelector('h1') && document.querySelector('h1').textContent),
                vod_pic: absUrl((poster && (poster.getAttribute('data-src') || poster.getAttribute('data-original'))) ||
                    (meta && meta.getAttribute('content'))),
                vod_remarks: infoValue('备注'),
                vod_year: year ? year[0] : '',
                vod_actor: infoValue('主演'),
                vod_director: infoValue('导演'),
                vod_content: cleanText(content && content.textContent).replace(/\s*收起$/, ''),
                vod_play_data: playData(id)
            }]
        };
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
        let url = String(value || '');
        try {
            if (Number(encrypt) === 2) url = atob(url);
            if (Number(encrypt) > 0) url = decodeURIComponent(url);
        } catch (e) {
        }
        return /^https?:\/\//i.test(url) ? url : '';
    }

    function playerContent() {
        const data = playerData();
        const url = decodeUrl(data.url, data.encrypt);
        if (!url) return {name: '第一动漫', type: 'match'};
        return {
            name: '第一动漫',
            type: 'finalUrl',
            ext: {url: url, header: {Referer: SITE + '/', 'User-Agent': navigator.userAgent}}
        };
    }

    const GmSpider = {
        homeContent() {
            return {
                class: [
                    {type_id: '3', type_name: '全部'},
                    {type_id: '20', type_name: '里番'},
                    {type_id: '21', type_name: '短片'},
                    {type_id: '22', type_name: '3D'}
                ],
                list: listItems()
            };
        },
        categoryContent() {
            return listResult();
        },
        searchContent() {
            return listResult();
        },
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
        Promise.resolve()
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
