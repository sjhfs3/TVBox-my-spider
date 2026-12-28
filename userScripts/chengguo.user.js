// ==UserScript==
// @name         橙果短剧
// @namespace    gmspider
// @version      2026.12.24
// @description  chengguodj.com GMSpider
// @author       Luomo
// @match        https://chengguodj.com/*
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
    const CARD_SELECTOR = 'article[data-xpch="card-drama"]';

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

    // 原始封面是密文字节；站点 /_img/<base64url(原地址)>.<扩展名> 会返回解密后的图片
    function coverUrl(cover) {
        if (!cover) return '';
        const url = cover.url || cover.fallback_url || '';
        if (!url || !cover.encrypted) return absUrl(url);
        const bytes = new TextEncoder().encode(url);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        const encoded = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
        const ext = (url.match(/\.(\w+)(?:[?#]|$)/) || [])[1] || 'png';
        return SITE + '/_img/' + encoded + '.' + ext;
    }

    function nuxtData() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const nuxt = root.__NUXT__ || window.__NUXT__ || {};
        const entries = Object.values(nuxt.data || {});
        for (let i = 0; i < entries.length; i++) {
            if (entries[i] && entries[i].data) return entries[i].data;
        }
        return {};
    }

    function remarks(item) {
        const total = Number(item.published_episode_count || item.latest_episode_number || item.total_episode_count || 0);
        if (!total) return '';
        return item.serial_status === 'completed' ? '全' + total + '集' : '更新至' + total + '集';
    }

    function itemsFromNuxt() {
        const data = nuxtData();
        const groups = [data.hot, data.latest, data.list, data.items, data.search, data.results];
        const raw = [];
        for (let i = 0; i < groups.length; i++) {
            const group = groups[i];
            if (Array.isArray(group)) raw.push.apply(raw, group);
            else if (group && Array.isArray(group.items)) raw.push.apply(raw, group.items);
        }
        const seen = {};
        return raw.filter(item => {
            const slug = item && item.slug;
            if (!slug || seen[slug]) return false;
            seen[slug] = 1;
            return true;
        }).map(item => ({
            vod_id: item.slug,
            vod_name: cleanText(item.title),
            vod_pic: coverUrl(item.cover),
            vod_remarks: remarks(item)
        }));
    }

    function itemsFromDom() {
        const items = [];
        const seen = {};
        const cards = document.querySelectorAll(CARD_SELECTOR);
        for (let i = 0; i < cards.length; i++) {
            const card = cards[i];
            const detail = card.querySelector('a[href^="/drama/"]');
            const match = detail && (detail.getAttribute('href') || '').match(/^\/drama\/([^/?#]+)/);
            if (!match || seen[match[1]]) continue;
            const name = cleanText(card.querySelector('h3') && card.querySelector('h3').textContent);
            if (!name) continue;
            seen[match[1]] = 1;
            const img = card.querySelector('img');
            const src = img ? (img.getAttribute('data-src') || img.getAttribute('src') || '') : '';
            const labels = Array.from(card.querySelectorAll('span')).map(el => cleanText(el.textContent));
            items.push({
                vod_id: match[1],
                vod_name: name,
                vod_pic: /^(blob:|data:)/.test(src) ? '' : absUrl(src),
                vod_remarks: labels.find(label => /(?:更新至|全)\s*\d+\s*集/.test(label)) || ''
            });
        }
        return items;
    }

    function listItems() {
        const nuxtItems = itemsFromNuxt();
        return nuxtItems.length ? nuxtItems : itemsFromDom();
    }

    function pageInfo() {
        const current = Number((location.pathname.match(/\/page-(\d+)/) || [])[1]) || 1;
        const links = Array.from(document.querySelectorAll('a[href*="/page-"]'));
        let pagecount = current;
        links.forEach(link => {
            const page = Number(((link.getAttribute('href') || '').match(/\/page-(\d+)/) || [])[1]);
            if (page > pagecount) pagecount = page;
        });
        return {page: current, pagecount: pagecount};
    }

    function listResult() {
        const page = pageInfo();
        return {list: listItems(), page: page.page, pagecount: page.pagecount};
    }

    function detailData() {
        const root = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
        const entries = Object.values((root.__NUXT__ || window.__NUXT__ || {}).data || {});
        const id = (location.pathname.match(/^\/drama\/([^/?#]+)/) || [])[1] || '';
        for (let i = 0; i < entries.length; i++) {
            const data = entries[i] && entries[i].data;
            const detail = data && (data.drama || data.detail || data);
            if (detail && detail.slug === id) return detail;
        }
        const data = nuxtData();
        return data.drama || data.detail || data;
    }

    function detailId(ids) {
        const value = String((ids && ids[0]) || '');
        if (value) return value;
        return (location.pathname.match(/^\/drama\/([^/?#]+)/) || [])[1] || '';
    }

    function episodeCount(data) {
        return Number(data.published_episode_count || data.latest_episode_number || data.total_episode_count || 0);
    }

    function detailContent(ids) {
        const id = detailId(ids);
        if (!id) return {list: []};
        const data = detailData();
        const count = episodeCount(data);
        const media = [];
        for (let episode = 1; episode <= Math.max(1, count); episode++) {
            media.push({
                name: count > 1 ? '第' + (episode < 10 ? '0' + episode : episode) + '集' : '正片',
                type: 'webview',
                ext: {url: SITE + '/play/' + id + '/' + episode}
            });
        }
        const tags = Array.isArray(data.tags) ? data.tags.map(tag => '#' + cleanText(tag.name)).join(' ') : '';
        return {
            list: [{
                vod_id: id,
                vod_name: cleanText(data.title || document.querySelector('h1') && document.querySelector('h1').textContent),
                vod_pic: coverUrl(data.cover),
                vod_remarks: remarks(data),
                type_name: tags || cleanText(data.channel && data.channel.name),
                vod_content: cleanText(data.description || data.intro || ''),
                vod_play_data: [{from: '橙果', media: media}]
            }]
        };
    }

    function playerData() {
        const data = nuxtData();
        return data.media || data.episode && data.episode.media || {};
    }

    function playerContent() {
        const media = playerData();
        const url = absUrl(media.source_url || media.h265_url || '');
        if (!url) return {name: '橙果', type: 'match'};
        return {
            name: '橙果',
            type: 'finalUrl',
            ext: {url: url, header: {Referer: SITE + '/', 'User-Agent': navigator.userAgent}}
        };
    }

    const GmSpider = {
        homeContent() {
            return {
                class: [
                    {type_id: 'yuanchuang', type_name: '橙果原创'},
                    {type_id: 'aiduanju', type_name: 'AI短剧'},
                    {type_id: 'manju', type_name: 'AI漫剧'},
                    {type_id: 'mogai', type_name: 'AI魔改'}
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
