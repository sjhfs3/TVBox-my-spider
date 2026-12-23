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
