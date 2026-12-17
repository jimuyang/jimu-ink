import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { escapeHtml, publishedBlogs } from './store.mjs';

const root = import.meta.dirname;
const template = readFileSync(join(root,'index.html'),'utf8')
  .replace('<script src="site.js"></script>', '')
  .replace('href="post.css"', 'href="/post.css"');
const date = new Intl.DateTimeFormat('zh-CN', {
  year:'numeric', month:'2-digit', day:'2-digit', timeZone:'Asia/Shanghai'
});

function page(content, post) {
  const layout = post ? template.replaceAll('href="#', 'href="/#')
    .replace('<title>积木</title>', () => `<title>${escapeHtml(post.title)} · 积木</title>`) : template;
  return layout.replace('<!-- published-blog -->', () => content);
}
function article(post) {
  const title = escapeHtml(post.title);
  const intro = post.summary ? `<p class="lede">${escapeHtml(post.summary)}</p>` : '';
  return page(`<a class="return-link" href="/">← 返回博客</a>
    <article class="post"><h1 class="post-title">${title}</h1>
    <time class="post-date">${date.format(post.published)}</time>${intro}
    <div class="prose">${post.markup}</div></article>`, post);
}
function entry(post) {
  const intro = post.summary ? `<p>${escapeHtml(post.summary)}</p>` : '';
  return `<a class="entry" href="/blog/${post.id}/"><div><strong>${escapeHtml(post.title)}</strong>${intro}</div>
    <time>${date.format(post.published)}</time></a>`;
}

export function blogImages(posts) {
  const images = new Set();
  for (const post of posts) {
    for (const [,src] of post.markup.matchAll(/<img src="([^"]*)"/g)) {
      if (/^data:image\//i.test(src)) continue;
      const image = src.match(/^\/images\/([0-9a-f]{64}\.(?:jpeg|png|webp|gif))$/);
      if (!image) throw new Error(`《${post.title}》有未导入的图片，请在后台用「插入图片」替换后重新发布`);
      images.add(image[1]);
    }
  }
  return images;
}

export async function buildBlog({db,data=join(root,'data'),output=join(root,'dist')}={}) {
  const posts = await publishedBlogs(db);
  const images = blogImages(posts);
  // Never merge a new release into an old one. Withdrawn posts must disappear.
  mkdirSync(output,{recursive:true});
  const staging = mkdtempSync(join(output,'.building-'));
  const directory = join(output, 'blog-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+staging.slice(-6));
  copyFileSync(join(root,'post.css'),join(staging,'post.css'));
  writeFileSync(join(staging,'index.html'),page(posts.map(entry).join('\n')));
  for (const post of posts) {
    const path = join(staging,'blog',post.id);
    mkdirSync(path,{recursive:true});
    writeFileSync(join(path,'index.html'),article(post));
  }
  if (images.size) mkdirSync(join(staging,'images'));
  for (const image of images) copyFileSync(join(data,'images',image),join(staging,'images',image));
  renameSync(staging,directory);
  return {directory, count:posts.length, images:images.size};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  process.umask(0o077);
  const {directory,count,images} = await buildBlog({db:process.env.JIMU_DB,data:process.env.JIMU_DATA});
  console.log(`已在本机生成 ${count} 篇博客、${images} 张配图。未上传。`);
  console.log(directory);
}
