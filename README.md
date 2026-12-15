# 积木

> 积木是一个用原生 HTML、CSS、JavaScript 和 Node.js 搭建的个人站。一个进程提供前台、Markdown 发布后台和 API，SQLite 保存草稿与已发布内容。

[本机启动](#本机启动) · [写博客](#写博客) · [发布工具](#发布工具) · [博客归档](#博客归档) · [静态导出](#静态导出) · [部署计划](#部署计划)

- [code/](code/) 包含前台、发布后台、API、工具、构建脚本和测试。
- [blog/](blog/) 收录已发布的 Markdown 文章和对应配图。
- [designs/](designs/) 保存[首页方案](designs/index.html)和[顶部导航方案](designs/tabs.html)。

## 本机启动

使用 Node.js 24 或更高版本。在仓库根目录运行以下命令。

```sh
npm --prefix code ci
npm --prefix code test
npm --prefix code start
```

打开[首页](http://127.0.0.1:4178/)或[发布后台](http://127.0.0.1:4178/admin)。首次启动自动创建空数据库。日常运行只需在仓库根目录执行 `npm --prefix code start`，也可以进入 `code/` 后执行 `npm start`。目前可发布博客和工具，视频和商业仅保留栏目入口。

**当前版本仅供本机使用。** 服务只监听 `127.0.0.1:4178`，尚未实现管理员登录，请勿直接转发到公网。停服后备份 `code/data/` 和 `code/apps/`，保留草稿、图片、工具数据和应用源码。

旧版升级时，请先停服并备份原有的 `data/` 和 `apps/`。如需沿用原路径，可将 `JIMU_DATA` 和 `JIMU_APPS` 设为对应的绝对路径，再启动服务。

## 写博客

1. 打开[写博客](http://127.0.0.1:4178/admin?new=blog)，输入标题和 Markdown 正文，或导入 `.md`。标题留空时优先采用文件中的一级标题。
2. 可直接粘贴图片，也可点「插入图片」。导入文稿不会自动读取相邻文件或下载外链图片，请在编辑器内重新插入。导出 `.md` 保留图片路径，图片文件在 `code/data/images/`。
3. 按 `⌘ S` 保存草稿，点「保存并预览」检查标题、代码块、表格和配图。点「发布到本机」后才在首页出现。
4. 修改后保存草稿，读者仍看到上一次发布的版本。点「更新发布」才会替换，原链接保持不变。「撤回发布」保留草稿。

## 发布工具

[添加工具](http://127.0.0.1:4178/admin?new=tools) 的说明区也支持 Markdown。按工具的运行方式选一种入口。

| 入口 | 准备什么 | 运行方式 |
| --- | --- | --- |
| HTML 文件 | 8 MB 以内的单个 HTML，内嵌脚本、样式和图片 | 在隔离页面中运行，不能直接联网 |
| 应用链接 | 现有应用的 HTTP 或 HTTPS 地址 | 新标签页打开，原服务需要运行 |
| 本机应用 | 在 `code/apps/应用名/` 放入 `index.html` 和 `server.mjs`，目录名使用英文、数字、下划线或短横线，以字母或数字开头 | 页面通过 `window.jimu.call` 调用本机后端，每个工具有独立的 SQLite 数据库 |

本机应用只加载这两个文件，修改后点「重新读取目录」再保存。前端调用 `await window.jimu.call('count', {})` 时，`server.mjs` 可以这样写。

```js
export default async function ({ action, db }) {
  if (action !== 'count') throw new Error('Unknown action');
  db.exec('CREATE TABLE IF NOT EXISTS visits (id INTEGER PRIMARY KEY)');
  db.exec('INSERT INTO visits DEFAULT VALUES');
  return db.prepare('SELECT count(*) AS n FROM visits').get().n;
}
```

后端还会收到 `input` 和 `preview`。预览与正式使用的数据库分开，预览仍会执行后端代码。只加载自己信任的代码，密钥从服务端环境变量读取，涉及外部写入或计费时先检查 `preview`。

## 博客归档

```mermaid
flowchart LR
    accTitle: 从发布后台到读者和 Git 仓库
    accDescr: 保存草稿只修改草稿字段。发布后前台可读取发布版本，归档命令将已发布的博客和引用的配图写入 blog 目录。
    E("发布后台") -->|保存| D[("SQLite 草稿")]
    D -->|发布| L[("已发布版本")]
    L -->|供 API 读取| R("前台")
    L -->|导出博客| M("blog/ 下的 Markdown 和配图")
    M -->|人工核对后提交| G("Git 仓库")
    classDef live fill:#e3f2ea,stroke:#36745b,color:#133e2c
    class L,M live
```

从运行站点的电脑上执行以下命令。`JIMU_DATA` 可指定站点使用的数据目录。

```sh
npm --prefix code run export:blog
git status --short --untracked-files=all -- blog/
```

[blog/](blog/) 收录已发布版本的 Markdown，文件名采用稳定的文章 ID。`blog/images/` 只收录这些文章引用的本地配图。新草稿、未发布文章、工具和数据库不会导出。导出不自动提交或推送。克隆仓库后不会自动将归档导入数据库。

- 提交前核对原文、隐藏注释、图片元数据和链接。可用 `git add -- blog/` 和 `git diff --cached -- blog/` 检查暂存内容。
- 本次导出不再引用的旧文件会列出并返回非零退出码，请先核对。站点撤回文章不会清除 Git 历史。

## 静态导出

运行 `npm --prefix code run build:blog`。命令会列出文章数、图片数和新生成的 `code/dist/blog-…/` 目录。这里只产生本机文件，不会上传。

- 每次打包包含**所有在本机已发布的博客**。打包前检查清单，将不想公开的文章撤回。草稿、本机工具、后台、源码和数据库不进发布目录。
- 部署时把**选中版本的子目录**作为域名根目录，文章路径为 `/blog/<文章 ID>/`。只传该版本的内容，保留上一版供回滚。
- 本机修改或撤回不会自动影响公网。重新打包后切换到新目录，避免旧文章和配图残留。回滚前先核对旧版本是否包含已撤回的内容。

## 部署计划

积木计划在同一台服务器上部署前台、后台和 API。Nginx 接收 `jimu.ink` 的 HTTPS 请求，转发到同机的 Node.js 服务（`127.0.0.1:4178`）。管理员登录 `/admin` 后可以直接发布、更新和撤回文章，读者只能看到已发布版本。发文章无需重新部署代码。

```mermaid
flowchart TB
    accTitle: 积木首版云端部署计划
    accDescr: Nginx 将读者和管理员的 HTTPS 请求转发给同机的 Node.js 服务。管理员通过身份验证后才能管理文章。数据保存在 SQLite 和持久化图片目录。
    U("读者") -->|浏览| P("Nginx · jimu.ink · HTTPS")
    A("站长") -->|登录后台| P
    P -->|转发请求| N("Node.js · 前台、后台和 API")
    N -->|验证管理员后写入| DB[("SQLite")]
    N -->|读写配图| IMG("持久化图片目录")
    DB -->|查询发布版| N
    classDef app fill:#e3f2ea,stroke:#36745b,color:#133e2c
    class N app
```

上线前需要给后台页面和管理 API 加上鉴权，适配 HTTPS 域名与请求来源校验，限制草稿配图和工具执行权限。代码与数据分目录部署，升级或回滚代码时保留数据，定期做异机备份和恢复演练。

### 第一期拍摄清单

**关掉写博客的电脑，别人还能打开「积木」吗？**

1. **开场** 在本机写一篇 Markdown，点发布。用另一台设备展示目前的访问边界。
2. **买域名和服务器** 录下候选域名、首年与续费价格、服务器地区和费用。下单前确认选择和总价，录屏避开个人资料、支付页和凭据。
3. **部署应用** 先私下验收前后台。具备开站条件后，配置域名解析和 HTTPS。
4. **证明真的上线了** 停掉本机服务，用手机移动网络打开域名。确认读者能看文章和图片，未登录时无法读取草稿或修改内容。
5. **再发一次** 在后台改一句话，分别保存草稿、发布和撤回。用另一台设备检查同一链接，记录实际花费和耗时。

### 实现入口

[本机 HTTP 服务](code/server.mjs#L24) · [草稿和发布版本](code/store.mjs#L139) · [前台渲染](code/site.js#L76) · [已发布博客](code/store.mjs#L36) · [Markdown 归档](code/export-blog.mjs) · [静态打包](code/build-blog.mjs#L46) · [发布回归测试](code/test/publish.test.mjs)
