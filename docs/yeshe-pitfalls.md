# 夜社（YESHE）接入踩坑记录

相关文件：

- `userScripts/yeshe.user.js`
- `index.json` 中 `key` 为 `YESHE` 的条目

## 1. 手机端一直转圈：移动 UA 拿到的是压缩页

**现象**

在电脑浏览器里，列表、详情和播放都正常。导入手机后，源一直转圈，60 秒后超时。

**原因**

站点会根据 User-Agent 返回不同的 HTML：

- 桌面 UA：普通 HTML，页面里能直接找到 `/play/...` 链接和 `player_aaaa`。
- Android UA：HTML 中只有一段 gzip+base64 数据，以及一个外部脚本 `https://registry.npmmirror.com/pako/.../pako_inflate.umd.min.js`。页面内联脚本会先 `atob`，再调用 `pako.inflate`，最后用 `document.write` 写出真正的页面。

`webViewSettings` 开启了 `blockCssAndFont`，allowList 里也没有 `npmmirror`，导致 `pako` 加载失败。页面报 `ReferenceError: pako is not defined`，DOM 里没有任何内容。

**修复**

- 脚本先检查当前页面。如果没有 `/play/` 链接，也没有 `player_aaaa`，就自己找出 `atob("...")` 中的数据，用 `DecompressionStream('gzip')` 解压，再用 `DOMParser` 解析成 `pageDoc`。所有解析都基于 `pageDoc`。
- 如果 WebView 不支持 `DecompressionStream`，就改用页面已经加载的 `pako`。
- allowList 中加入 `https://registry.npmmirror.com/pako/*`，作为第二道保障。

**注意**

`DOMParser` 生成的文档不会执行脚本，所以 `window.player_aaaa` 不存在。播放地址必须从 `pageDoc` 的 `<script>` 文本里解析，不能只读 `window` 上的变量。

## 2. 解析失败时不回结果，宿主只能等到超时

**现象**

页面为空时没有报错，只是一直转圈。

**原因**

最初的列表方法为了避免重定向的中间页提前回空结果，加了 `shouldAnswer()`：没有找到列表就不调用 `SetSpiderResult`。页面因为第 1 个问题一直为空时，脚本就永远不会回结果，宿主只能等满 `timeout: 60`。

**修复**

去掉这个判断。无论成功还是失败，都立即回结果：

- 列表和详情失败时返回 `{list: []}`。
- 播放失败时返回 `{type: 'match'}`，由宿主嗅探。

**经验**

宁可尽快返回空结果，也不要不回结果。返回空列表能直接看出“解析失败”，一直转圈则无法区分是网络问题还是解析问题。

## 3. 只在电脑浏览器验证会漏掉问题

第 1 个问题在桌面浏览器里无法复现，即使把视口改成手机尺寸也不行，因为关键是 User-Agent，不是屏幕尺寸。

快速判断站点是否对移动端返回不同内容：

```powershell
$ua = 'Mozilla/5.0 (Linux; Android 12; TV) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.0.0 Mobile Safari/537.36'
$r = Invoke-WebRequest -Uri 'https://yeshex.com/filter/2.html' -UserAgent $ua -UseBasicParsing
([regex]::Matches($r.Content, '/play/\d+/1/1\.html')).Count  # 为 0 说明拿到的不是普通 HTML
$r.Content.Substring(0, 500)                                 # 检查是否是 atob/pako 加载器
```

如果需要在 PowerShell 里解压查看真实 HTML：

```powershell
$m = [regex]::Match($r.Content, 'atob\("([^"]+)"\)')
$bytes = [Convert]::FromBase64String($m.Groups[1].Value)
$gz = New-Object IO.Compression.GZipStream((New-Object IO.MemoryStream(,$bytes)), [IO.Compression.CompressionMode]::Decompress)
$html = (New-Object IO.StreamReader($gz, [Text.Encoding]::UTF8)).ReadToEnd()
```

## 4. 在浏览器里模拟手机宿主环境

下面的方法可以复现“Android UA + `pako` 被拦截”的环境，并实际运行脚本：

1. 在仓库根目录启动一个临时本地服务。响应头必须带 `Access-Control-Allow-Origin: *`，否则在站点页面里 `fetch` 本地脚本会被 CORS 拦截。
2. 在 Playwright 里设置 Android UA：`page.setExtraHTTPHeaders({'User-Agent': ua})`。
3. 用 `page.route('**/pako/**', r => r.abort())` 模拟手机上 `pako` 加载失败。
4. 用 `page.addInitScript` 先注入一个假的 `GmSpiderInject`：
   - `GetSpiderArgs` 返回 `['categoryContent', '2', '1', false, {}]` 之类的参数。
   - `SetSpiderResult` 把结果写到 `window.__result`。
   - 然后拼接上脚本内容。
5. 打开目标页面，等待 `window.__result` 出现，再检查结果。

在这个环境中，修复后的结果是：分类返回 30 条，约 60ms；两集短剧的详情正确；播放拿到 `play.m3u8` 直链。

补充：Playwright 的 `page.request.get` 在这个浏览器环境里会报 `Storage.getCookies` 错误，改用页面内的 `fetch` 就可以。

## 5. 改域名不是根因

第一次排查时，怀疑超长 Punycode 镜像域名（`xn---5faxbcshqj-...bazhakecoffee.com`）在手机 WebView 上有 DNS 或 TLS 问题，于是把所有 `loadUrl` 改成了主域 `yeshex.com`。改完后手机上仍然转圈，说明这不是根因。

主域仍然保留，因为它更短，而且是站方在 `llms.txt` 中声明的当前主站。脚本的 `@match` 同时包含镜像和主域，所有 URL 都由 `location.origin` 生成，两边都能用。

**经验**

先复现，再修改。第 1 个问题只需要一条带 Android UA 的请求就能看出来。

## 6. `player_aaaa` 解析

- 站点是 MacCMS。播放页的内联脚本里有 `var player_aaaa = {...}`，其中 `url` 是明文 HLS 地址，`encrypt` 为 `0`。`vod_data` 里还有标题、封面和分类。
- 最初用正则 `\{[^;]+\}` 截取 JSON。只要 JSON 中出现 `;`，比如标题或简介里有分号，解析就会失败。现在改为从 `player_aaaa` 后面第一个 `{` 开始截取，先尝试到第一个 `};`，再尝试到最后一个 `}`。
- `encrypt` 为 `1` 时需要 `decodeURIComponent`，为 `2` 时需要先 `atob` 再解码。当前站点是 `0`，代码中保留了这两种情况的处理。

## 7. `playUrlMatch` 不能写得太宽

封面图和视频在同一个 CDN 域名下：

- 封面：`https://vods3.wztswx5izri7ulks1e.com/.../cover.webp`
- 视频：`https://vods3.wztswx5izri7ulks1e.com/.../play.m3u8`

如果写成 `https://vods3.../*`，宿主可能把封面请求当成播放地址。当前规则只匹配 `https://vods3.wztswx5izri7ulks1e.com/*/play.m3u8*`。

## 8. 路由备忘

| 用途 | URL |
| --- | --- |
| 首页 | `/filter/2.html` |
| 分类 | `/filter/{tid}/page/{pg}.html`（`2` 为视频，`13` 为 AI短剧） |
| 搜索 | `/vod/search/page/{pg}/tid/2/wd/{key}.html` |
| 详情 | `/play/{id}/1/1.html` |
| 单集 | `/play/{id}/1/{episode}.html` |

- `/type/{id}.html` 是栏目首页，按“最近更新”“排行榜”等分区展示。分页列表使用 `/filter/...`，栏目首页上的“更多”链接也指向这里。
- 搜索加上 `tid/2` 后只搜索视频聚合分类，结果包含 AI短剧，但不会混入漫画、写真和小说。
- 分页文字格式是“当前 X/Y 页”，可以直接用正则解析出 `pagecount`。
- 短剧播放页只直接显示“下一集”，但“章节目录（共 N 集）”中有总集数，可以据此生成完整的选集列表。

## 9. 发布与缓存

- 手机读取的是 GitHub 仓库 `sjhfs3/TVBox-my-spider`。本地修改必须提交并推送，手机上才会生效。
- 推送后，需要在手机上清除源缓存，或删除后重新导入配置，否则可能继续使用旧脚本。

## 仍需注意

- 以上修复已在“Android UA + 拦截 `pako`”的浏览器环境中验证，尚未在真机上验证。
- 如果手机 WebView 不支持 `DecompressionStream`，而 `pako` 也加载失败，脚本会立即返回空列表，不会转圈，但不会显示内容。如果遇到这种情况，可以把 `pako_inflate.min.js` 放到 `Spiders-Lib/`，再通过 `@require` 引入。
- 站点以后如果更换压缩方式，比如改用 `deflate` 或其他加载器，需要同步修改 `decodePayload()`。

---

# 附：黄果短剧（HuangGuoAi）更换网址清单

相关文件：

- `userScripts/huangguoai.user.js`
- `index.json` 中 `key` 为 `HuangGuoAi` 的条目

## 只改 `index.json` 不会生效

2026-12 网址从 `huangguoai.com` 换成 `klhs.sugkkcrg.cc` 时，只改了 `index.json` 里的 `loadUrl`，手机上没有任何变化。原因是脚本的 `@match` 仍然只匹配旧域名。宿主打开新域名后，脚本根本没有注入，也就没人回结果。

**网址变了，至少要改下面两个文件。**

## 必须修改的地方

### 1. `userScripts/huangguoai.user.js` 的 `@match`

在头部注释里加一行新域名，旧域名可以保留：

```js
// @match        https://huangguoai.com/*
// @match        https://klhs.sugkkcrg.cc/*
// @match        https://<新域名>/*
```

脚本其他地方都不用改。所有站内地址都由 `const SITE = location.origin` 生成，包括接口、分集页和 `Referer`，会自动跟着当前域名变化。

### 2. `index.json` 中 `HuangGuoAi` 的 4 个 `loadUrl`

把域名部分替换掉，路径保持不变：

| 字段 | 当前值 |
| --- | --- |
| `homeContent` | `https://klhs.sugkkcrg.cc/` |
| `categoryContent` | `https://klhs.sugkkcrg.cc/${tid}/${pg:-1}/` |
| `detailContent` | `https://klhs.sugkkcrg.cc/video/${id}/` |
| `searchContent` | `https://klhs.sugkkcrg.cc/search/video/${key}/` |

`playerContent` 的 `loadUrl` 是 `${url}`，不用改。

## 可能需要修改的地方

### 3. 图片域名 `webViewSettings.allowList`

封面图片不在站点域名下，而是在单独的图片 CDN 上，当前是 `*.xafakw.cn`。站点换网址时，图片 CDN 不一定会跟着换。

检查方法：打开新站点的分类页，看卡片 `img` 的 `data-src` 指向哪个域名。如果不在 allowList 里，就加进去。

WebP 封面的域名可以在页面里找到，位置是 `#crypto-image-config` 的 `cdn.webp.base`，当前是 `new2.xafakw.cn`，也包含在 `*.xafakw.cn` 中。

### 4. 站点改版时需要检查的代码

只换域名不需要动这些地方。但如果换网址时站点也改版了，下面几项要逐个检查：

| 检查项 | 当前实现 | 失效时的表现 |
| --- | --- | --- |
| 分类 | `recommend`、`newest`、`original`、`ai-duanju`、`ai-manju` | 某个分类返回 410 或为空。`ai-huanlian` 和 `ai-mogai` 就是这样下线的 |
| 列表卡片 | `.hg-card-grid .hg-drama-card`，封面在 `img[data-src]` | 列表为空，或者全都没有封面 |
| 封面解密 | AES-CBC，密钥从 `window.CryptoImageProtocol` 读取，读不到时用 `KEY_FALLBACK` 和 `IV_FALLBACK` | 封面为空。解密后的数据不是图片 |
| 播放 | `POST /api/videos/<id>/episodes/<ep>/playback`，取 `data.streams.main` | 返回 `url: ''`，点击后无法播放 |
| 分集页 | 第 1 集是 `/video/<id>/`，后面是 `/video/<id>/ep-N/` | 只能播放第 1 集，或者打开 404 |

## 换网址后的验证顺序

1. 用 Android UA 请求新域名首页，确认返回 200，页面里有 `/video/` 链接。没有就先排查重定向或挑战页。
2. 运行 `node --check userScripts/huangguoai.user.js`，并用 Node 解析 `index.json`，确认语法正确。
3. 在新域名的分类页里取一个 `img[data-src]`，下载后检查开头字节。原图是密文；解密后应该以 `ffd8ff`（JPEG）或 `89504e47`（PNG）开头。
4. 在分集页执行 `fetch('/api/videos/<id>/episodes/1/playback', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'})`，确认 `data.streams.main` 能拿到 m3u8 地址。
5. 提交并推送到 GitHub，再清除手机上的源缓存。

## 封面显示不出来时

如果图片 CDN 返回 403，并且内容是：

```
access area mismatch, deploy_area:'Oversea', node_area:'Domestic'
```

说明这个 CDN 只面向海外部署，会拒绝被识别为国内网络的请求。这不是脚本问题，站点网页自己的封面也会显示不出来。手机开代理后再试。

---

# 附：橙果短剧（ChengGuo）部分详情没有选集

相关文件：

- `userScripts/chengguo.user.js`
- `index.json` 中 `key` 为 `ChengGuo` 的条目

## 现象

手机端有些短剧能正常显示全部选集，有些短剧详情页只有一个“正片”，没有完整选集。例如：

- 详情页：`https://chengguodj.com/drama/dj-f94a9d6f`
- 播放页：`https://chengguodj.com/play/dj-f94a9d6f/1`
- 页面实际显示“共 10 集”，但脚本最初只生成了一个“正片”。

## 原因

橙果是 Nuxt 页面，详情数据在 `window.__NUXT__.data` 中。这个对象可能同时包含多项页面载荷，顺序并不保证详情数据排在第一项。

以“替嫁将军府”为例，页面中有两项数据：

1. 第一项只有 `items`、`total` 和 `pagination`，属于推荐列表。
2. 第二项才包含 `slug`、`title`、`total_episode_count` 和 `episodes`，属于当前短剧详情。

原来的 `nuxtData()` 遇到第一项带 `data` 的载荷就立即返回。`detailData()` 因而读到推荐列表，`episodeCount()` 无法找到任何集数字段，得到 `0`。生成选集时使用了 `Math.max(1, count)`，所以最终只显示一个“正片”。

## 修复

详情解析不能默认使用 `__NUXT__.data` 的第一项。应先从当前路由 `/drama/<id>` 提取短剧 ID，再遍历所有 Nuxt 数据项，选择 `slug === id` 的详情对象：

```js
const entries = Object.values((window.__NUXT__ || {}).data || {});
const id = (location.pathname.match(/^\/drama\/([^/?#]+)/) || [])[1] || '';

for (let i = 0; i < entries.length; i++) {
   const data = entries[i] && entries[i].data;
   const detail = data && (data.drama || data.detail || data);
   if (detail && detail.slug === id) return detail;
}
```

保留原来的 `nuxtData()` 作为兜底，避免站点以后恢复为单项载荷或把详情包进 `data.drama`、`data.detail` 时直接返回空数据。

## 验证方法

不能只确认网页上肉眼可见选集，还要验证脚本实际选中的 Nuxt 数据项。使用 Android UA 打开详情页后检查：

```js
const entries = Object.values((window.__NUXT__ || {}).data || {});
const id = location.pathname.match(/^\/drama\/([^/?#]+)/)?.[1] || '';
const detail = entries
   .map(entry => entry && entry.data)
   .map(data => data && (data.drama || data.detail || data))
   .find(data => data && data.slug === id);

console.log({
   id,
   selectedSlug: detail && detail.slug,
   total: detail && detail.total_episode_count,
   episodes: detail && detail.episodes && detail.episodes.length
});
```

“替嫁将军府”的验证结果应为：

- `selectedSlug: "dj-f94a9d6f"`
- `total: 10`
- `episodes: 10`
- `detailContent()` 最终生成 10 个 `media` 项

修改后还要运行：

```powershell
node --check userScripts/chengguo.user.js
```

## 经验

- `window.__NUXT__.data` 是页面载荷集合，不是固定结构的单个详情对象。
- 不要依赖对象遍历顺序判断哪一项是详情，应使用路由 ID、`slug` 等稳定标识匹配。
- “有些视频正常、有些没有选集”通常说明解析逻辑依赖了数据顺序或可选字段，而不是播放规则整体失效。
- 页面 DOM 中的 `/play/<id>/<episode>` 链接可以作为排查依据，但当前修复应优先读取结构化详情数据中的 `total_episode_count` 和 `episodes`。
- 本地修复后仍需提交并推送到 GitHub，再清除手机端源缓存。
