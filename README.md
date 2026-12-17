# 积木

> 积木是一个用原生 HTML、CSS、JavaScript 和 Node.js 搭建的个人站。同一个程序提供前台、Markdown 发布后台和 API，草稿、发布版本和登录状态存在 MySQL。程序可以同时跑多份，由 Nginx 分发请求。

[阶段版本](#阶段版本) · [本机启动](#本机启动) · [后台登录](#后台登录) · [写博客](#写博客) · [发布工具](#发布工具) · [博客归档](#博客归档) · [静态导出](#静态导出) · [部署计划](#部署计划)

- [code/](code/) 包含前台、发布后台、API、工具、构建脚本和测试。
- [blog/](blog/) 收录已发布的 Markdown 文章和对应配图。
- [designs/](designs/) 保存[首页方案](designs/index.html)和[顶部导航方案](designs/tabs.html)。

## 阶段版本

**第一阶段（进行中）· 单台服务器直接部署代码。** 目标是在一台服务器上运行前台、发布后台、API 和 SQLite。关掉开发电脑后，读者仍能访问 `jimu.ink`，站长仍能登录后台发布内容。具体步骤见[部署计划](#部署计划)。

**第二阶段（开发中）· 水平扩展。** 同一个程序跑两份，Nginx 轮流分发请求，内容和登录状态放进独立的 MySQL。任何一份停掉或重启，读者都照常访问。先在本机用 Docker Compose 验证，见[本机启动](#本机启动)，再搬到服务器。

阶段按部署架构划分。每个阶段验收通过后，推送对应的代码和阶段标签。以下两个旧标签都保留在原提交，记录第一阶段内的开发进度。

| 开发进度 | 代码快照 | 可以验证的功能 |
| --- | --- | --- |
| 本机个人站 | [`0ce0209`](https://github.com/jimuyang/jimu-ink/tree/stage-01-local-site) | 本机写作、发布工具、导出博客。该版没有登录保护，只在本机试用。 |
| 后台鉴权 | [`09aa864`](https://github.com/jimuyang/jimu-ink/tree/stage-02-admin-auth) | 管理员登录、退出、会话失效、草稿与图片访问控制。 |

可以单独下载任一标签的源码。复现旧版时请在新目录里使用空数据库，避免旧版后台读取日常站点的数据。

## 本机启动

本机用 Docker Compose 一次起齐 MySQL、两个应用容器和 Nginx，需要先装好 Docker Desktop。在仓库根目录运行以下命令。第一行生成数据库密码，写进被 Git 忽略的 `.env`。

```sh
printf 'MYSQL_PASSWORD=%s\nMYSQL_ROOT_PASSWORD=%s\n' "$(openssl rand -hex 16)" "$(openssl rand -hex 16)" > .env
docker compose up -d --build
docker compose exec app1 npm run admin:password
```

打开[首页](http://localhost:8080/)或[发布后台](http://localhost:8080/admin)。首次启动自动建表。目前可发布博客和工具，视频和商业仅保留栏目入口。`docker compose down` 停止服务，数据留在 `mysql` 和 `files` 两个卷里；加 `-v` 会连数据一起删除。

```mermaid
flowchart LR
    accTitle: 第二阶段在本机的架构
    accDescr: Nginx 把请求轮流转给两个应用容器。两个容器共用一个 MySQL 和一个文件卷，所以哪个容器都能接下一个请求。
    U("浏览器") -->|localhost:8080| N("Nginx · 负载均衡")
    N --> A1("应用容器 app1")
    N --> A2("应用容器 app2")
    A1 & A2 -->|文章、登录、共享文件| DB[("MySQL")]
    A1 & A2 -->|配图、工具| F[("共享文件卷")]
    classDef app fill:#e3f2ea,stroke:#36745b,color:#133e2c
    class A1,A2 app
```

用下面几条命令验证负载均衡。Nginx 日志每行末尾是接这次请求的容器地址。

```sh
docker compose logs -f nginx   # 两个容器的地址轮流出现
docker compose stop app1       # 停掉一个，网站照常访问
docker compose start app1
docker compose restart app2    # 一次重启一个，正在访问的读者不受影响
```

测试在 Compose 网络里运行，每个用例新建一个临时库，跑完删除。

```sh
docker compose run --rm test
```

不用 Docker 时，自备 MySQL 8.4，把 `JIMU_DB` 设为站点数据库地址、`JIMU_TEST_DB` 设为有建库权限的账号地址，再运行 `npm --prefix code ci`、`npm --prefix code test` 和 `npm --prefix code start`。服务默认只监听 `127.0.0.1:4178`。

当前限制：

- 两个容器在同一台机器上，机器宕机全站就停，出口带宽也不变。
- 配图和工具文件放在本机的共享卷里，换成多台机器时要改用对象存储。工具后端仍然各用一个 SQLite 文件。
- 还没有把第一阶段 SQLite 数据导入 MySQL 的脚本，搬到服务器前补上。
- 备份要同时覆盖 MySQL 和 `files` 卷，两者都含敏感数据。

## 后台登录

首次设置或重设密码时，在仓库根目录执行以下命令。

```sh
docker compose exec app1 npm run admin:password
```

按提示输入两次相同的非空密码。输入时终端不显示字符。本机和服务器各自设置密码。不用 Docker 时，设置密码与启动服务要连同一个 `JIMU_DB`。

打开[本机发布后台](http://localhost:8080/admin)，用固定账号 `admin` 登录。如果页面仍显示设置提示，点「已设置，刷新登录」。没有默认密码或网页注册入口。重设密码会立即注销所有设备，无需重启服务。

```mermaid
flowchart LR
    accTitle: 积木后台与读者的访问权限
    accDescr: 管理员登录后拿到会话凭据，服务端检查会话后才允许管理内容。读者可以直接访问已发布的内容和配图。
    A("站长") -->|输入账号和密码| S("登录")
    S -->|签发会话 Cookie| V{"会话有效？"}
    V -->|是| M("后台、管理 API 和草稿配图")
    V -->|否| S
    R("读者") -->|匿名访问| P("已发布内容和配图")
    M -->|发布| P
    classDef guarded fill:#e3f2ea,stroke:#36745b,color:#133e2c
    class M guarded
```

- 会话有效期为 12 小时。选择「退出登录」可立即注销当前会话。如果编辑时登录过期，重新登录后请再保存一次，刷新页面会丢失未保存的文字。
- 所有应用容器合计，一分钟内累计 5 次登录失败会暂停登录，窗口结束后可重试。其他已登录设备可以继续使用。
- MySQL 的 `admin` 表保存密码的加盐 scrypt 哈希，`sessions` 表保存会话令牌摘要。博客导出不会读取它们。
- 配图被已发布的 Markdown 正文引用时才对读者开放。撤回后，其他已发布文章仍引用的同一张图会继续公开。

## 共享文件

管理员登录后，从「工具」或后台的[共享文件](http://localhost:8080/admin/share)进入。新建目录时设置 4 位数字密码，可以用 0 开头。其他人即使知道密码和地址也无法访问。

每个目录单独解锁，授权绑定当前管理员会话，2 小时后失效。可随时点「锁定目录」。同一目录连续输错 5 次后暂停验证 15 分钟。文件保存在 MySQL 的 `files` 表中，随数据库一起备份，不进入博客导出。单文件上限 20 MiB，每个目录上限 200 MiB、200 个文件，全部目录合计上限 1 GiB、10000 个文件。重名文件需改名后上传。

## 写博客

1. 打开[写博客](http://localhost:8080/admin?new=blog)，输入标题和 Markdown 正文，或导入 `.md`。标题留空时优先采用文件中的一级标题。
2. 可直接粘贴图片，也可点「插入图片」。导入文稿不会自动读取相邻文件或下载外链图片，请在编辑器内重新插入。导出 `.md` 保留图片路径，图片文件在 `files` 卷的 `data/images/`。
3. 按 `⌘ S` 保存草稿，点「保存并预览」检查标题、代码块、表格和配图。点「发布到本机」后才在首页出现。
4. 修改后保存草稿，读者仍看到上一次发布的版本。点「更新发布」才会替换，原链接保持不变。「撤回发布」保留草稿。

## 发布工具

[添加工具](http://localhost:8080/admin?new=tools) 的说明区也支持 Markdown。按工具的运行方式选一种入口。

| 入口 | 准备什么 | 运行方式 |
| --- | --- | --- |
| HTML 文件 | 8 MB 以内的单个 HTML，内嵌脚本、样式和图片 | 在隔离页面中运行，不能直接联网 |
| 应用链接 | 现有应用的 HTTP 或 HTTPS 地址 | 新标签页打开，原服务需要运行 |
| 本机应用 | 在 `code/apps/应用名/` 放入 `index.html` 和 `server.mjs`，目录名使用英文、数字、下划线或短横线，以字母或数字开头 | 页面通过 `window.jimu.call` 调用本机后端，每个工具有独立的 SQLite 数据库 |

用 Compose 运行时，应用目录在 `files` 卷的 `apps/` 下，可以用 `docker compose cp 应用名 app1:/var/lib/jimu-ink/apps/` 放进去。本机应用只加载这两个文件，修改后点「重新读取目录」再保存。前端调用 `await window.jimu.call('count', {})` 时，`server.mjs` 可以这样写。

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
    E("发布后台") -->|保存| D[("MySQL 草稿")]
    D -->|发布| L[("已发布版本")]
    L -->|供 API 读取| R("前台")
    L -->|导出博客| M("blog/ 下的 Markdown 和配图")
    M -->|人工核对后提交| G("Git 仓库")
    classDef live fill:#e3f2ea,stroke:#36745b,color:#133e2c
    class L,M live
```

在仓库根目录执行以下命令，从本机 Compose 里的站点导出。不用 Docker 时，设好 `JIMU_DB` 和 `JIMU_DATA` 后运行 `npm --prefix code run export:blog`。

```sh
docker compose run --rm -v ./blog:/app/blog app1 node export-blog.mjs
git status --short --untracked-files=all -- blog/
```

[blog/](blog/) 收录已发布版本的 Markdown，文件名采用稳定的文章 ID。`blog/images/` 只收录这些文章引用的本地配图。新草稿、未发布文章、工具和数据库不会导出。导出不自动提交或推送。克隆仓库后不会自动将归档导入数据库。

- 提交前核对原文、隐藏注释、图片元数据和链接。可用 `git add -- blog/` 和 `git diff --cached -- blog/` 检查暂存内容。
- 本次导出不再引用的旧文件会列出并返回非零退出码，请先核对。站点撤回文章不会清除 Git 历史。

## 静态导出

运行 `docker compose run --rm -v ./code/dist:/app/code/dist app1 node build-blog.mjs`。命令会列出文章数、图片数和新生成的 `code/dist/blog-…/` 目录。这里只产生本机文件，不会上传。

- 每次打包包含**所有在本机已发布的博客**。打包前检查清单，将不想公开的文章撤回。草稿、本机工具、后台、源码和数据库不进发布目录。
- 部署时把**选中版本的子目录**作为域名根目录，文章路径为 `/blog/<文章 ID>/`。只传该版本的内容，保留上一版供回滚。
- 本机修改或撤回不会自动影响公网。重新打包后切换到新目录，避免旧文章和配图残留。回滚前先核对旧版本是否包含已撤回的内容。

## 部署计划

> 本节是第一阶段的做法，对应 `main` 分支上用 SQLite 的版本。第二阶段的服务器部署步骤，等本机验证完再补。

第一阶段把 Git 中的 `code/` 直接部署到一台 Ubuntu 服务器。前台、后台和 API 共用一个 Node.js 进程，由 [systemd](code/deploy/jimu-ink.service) 管理。先通过 SSH 验收，完成备案和 HTTPS 配置后再对外开放。

Nginx 接收 `jimu.ink` 的 HTTPS 请求，转发到同机的 Node.js 服务（`127.0.0.1:4178`）。管理员登录 `/admin` 后可以直接发布、更新和撤回文章，读者只能看到已发布版本。发文章无需重新部署代码。

```mermaid
flowchart TB
    accTitle: 积木第一阶段单服务器部署
    accDescr: Nginx 将读者和管理员的 HTTPS 请求转发给同机的 Node.js 服务。管理员通过身份验证后才能管理文章。数据保存在 SQLite 和持久化图片目录。
    subgraph server["单台服务器"]
        P("Nginx · jimu.ink · HTTPS") -->|转发请求| N("Node.js · 前台、后台和 API")
        N -->|读写内容和登录状态| DB[("SQLite")]
        N -->|读写配图| IMG("持久化图片目录")
    end
    U("读者") -->|浏览| P
    A("站长") -->|登录后台| P
    classDef app fill:#e3f2ea,stroke:#36745b,color:#133e2c
    class N app
```

### 首次安装和私下验收

使用一台运行 systemd 的 Ubuntu 服务器，准备好 `curl`、`xz-utils`、`iproute2` 和可使用免密 sudo 的普通账号。在本机仓库根目录执行以下命令，把 `JIMU_HOST` 设为实际的 SSH 目标。

```sh
export JIMU_HOST=ubuntu@your-server
git archive --format=tar.gz HEAD code/ | ssh "$JIMU_HOST" 'set -e; dir=$(mktemp -d); cd "$dir"; tar xzf -; bash code/deploy/first-install.sh'
```

[首次安装脚本](code/deploy/first-install.sh) 校验 Node.js 安装包，按锁文件安装依赖并运行测试。测试通过后，它将代码放到 `/opt/jimu-ink/current/code`，将数据和工具放在 `/var/lib/jimu-ink/` 下。已有安装会中止。此时服务只监听服务器本机的 `127.0.0.1:14178`。

在本机终端运行下面两条命令。第一条在服务器上设置独立的管理员密码，第二条建立 SSH 隧道。保持隧道开启，用浏览器打开[服务器首页](http://127.0.0.1:14178/)和[服务器后台](http://127.0.0.1:14178/admin)。按 `Ctrl+C` 结束隧道后，服务器上的应用会继续运行。

```sh
ssh -t "$JIMU_HOST" 'sudo -u jimu-ink env JIMU_DATA=/var/lib/jimu-ink/data /opt/jimu-ink/node/bin/node /opt/jimu-ink/current/code/admin-password.mjs'
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:14178:127.0.0.1:14178 "$JIMU_HOST"
```

### 通过 Nginx 开放 HTTPS

确认[腾讯云备案条件](https://cloud.tencent.com/document/faq/243/20220)已满足，准备好域名解析和有效证书，再启用 [Nginx 站点配置](code/deploy/nginx.conf)。核对证书路径，将 `/etc/jimu-ink.env` 中的端口改为 `PORT=4178`，另起一行加上 `JIMU_ORIGIN=https://jimu.ink`，然后重启 `jimu-ink.service`。将站点配置装入 Nginx 的 `conf.d/`，通过 `nginx -t` 后再加载。

Nginx 必须保留原始 Host，覆盖 `X-Forwarded-Proto` 为实际协议，并将 HTTP 请求重定向到 HTTPS。此模式只接受配置的 HTTPS 来源，并使用带 `Secure` 标记的会话 Cookie。本机直接访问时不设置 `JIMU_ORIGIN`。

备案通过后，在 `/etc/jimu-ink.env` 再加一行网站备案号，例如 `JIMU_ICP=京ICP备00000000号-1`，然后重启 `jimu-ink.service`。首页底部会居中显示备案号，并链接到[工信部备案系统](https://beian.miit.gov.cn/)。不设置时不显示，格式不对时服务拒绝启动。

上线前还需检查已发布工具的后端调用权限和用量限制。代码与数据分目录部署，升级或回滚代码时保留数据，定期做异机备份和恢复演练。

### 第一期拍摄清单

**关掉写博客的电脑，别人还能打开「积木」吗？**

1. **开场** 在本机写一篇 Markdown，点发布。用另一台设备展示目前的访问边界。
2. **买域名和服务器** 录下候选域名、首年与续费价格、服务器地区和费用。下单前确认选择和总价，录屏避开个人资料、支付页和凭据。
3. **部署应用** 先私下验收前后台。具备开站条件后，配置域名解析和 HTTPS。
4. **证明真的上线了** 停掉本机服务，用手机移动网络打开域名。确认读者能看文章和图片，未登录时无法读取草稿或修改内容。
5. **再发一次** 在后台改一句话，分别保存草稿、发布和撤回。用另一台设备检查同一链接，记录实际花费和耗时。

### 实现入口

[HTTP 服务](code/server.mjs#L30) · [数据库连接](code/db.mjs) · [密码和会话](code/auth.mjs) · [草稿和发布版本](code/store.mjs#L148) · [前台渲染](code/site.js#L76) · [已发布博客](code/store.mjs#L44) · [Markdown 归档](code/export-blog.mjs) · [静态打包](code/build-blog.mjs#L46) · [容器编排](compose.yaml) · [负载均衡](code/deploy/nginx.compose.conf) · [登录测试](code/test/auth.test.mjs) · [发布回归测试](code/test/publish.test.mjs) · [多实例测试](code/test/instances.test.mjs)

鉴权设计参考 [OWASP 密码存储指南](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)和[会话管理指南](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。
