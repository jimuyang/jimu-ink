import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { publishedBlogs } from './store.mjs';
import { blogImages } from './build-blog.mjs';

const root = import.meta.dirname;

function markdown(post, images) {
  const header = [
    '---',
    'title: '+JSON.stringify(post.title),
    'summary: '+JSON.stringify(post.summary),
    'published: '+new Date(post.published).toISOString(),
    '---', ''
  ].join('\n');
  const body = post.body.replace(/(^|[<(\s])\/images\/([0-9a-f]{64}\.(?:jpeg|png|webp|gif))/gm,
    (match, prefix, name) => images.has(name) ? prefix+'images/'+name : match);
  return header+body+(body.endsWith('\n') ? '' : '\n');
}

function directory(path) {
  mkdirSync(path,{recursive:true});
  if (!lstatSync(path).isDirectory()) throw new Error('导出路径必须是普通目录');
}

export async function exportBlog({db, data=join(root,'data'), output=join(root,'..','blog')}={}) {
  const posts = await publishedBlogs(db,{source:true});
  const images = blogImages(posts);
  const files = new Map();
  for (const post of posts) {
    if (!/^[0-9a-f]{16}$/.test(post.id)) throw new Error('文章 ID 无效');
    files.set(post.id+'.md',markdown(post,images));
  }
  for (const name of images) {
    const path = join(data,'images',name);
    if (!lstatSync(path).isFile()) throw new Error('配图必须是普通文件');
    const bytes = readFileSync(path);
    if (createHash('sha256').update(bytes).digest('hex')!==name.split('.')[0]) {
      throw new Error('配图内容与文件名不一致，请重新插入');
    }
    files.set('images/'+name,bytes);
  }
  directory(output);
  const assets = join(output,'images');
  if (images.size || existsSync(assets)) directory(assets);
  // Another checkout can have a different database. Never delete published files automatically.
  const previous = readdirSync(output).filter(f=>/^[0-9a-f]{16}\.md$/.test(f));
  if (existsSync(assets)) {
    for (const name of readdirSync(assets)) {
      if (/^[a-f0-9]{64}\.(?:jpeg|png|webp|gif)$/.test(name)) previous.push('images/'+name);
    }
  }
  for (const name of files.keys()) {
    const stat = lstatSync(join(output,name),{throwIfNoEntry:false});
    if (stat && !stat.isFile()) throw new Error('导出目标必须是普通文件');
  }
  for (const [name,content] of files) writeFileSync(join(output,name),content);
  return {count:posts.length,images:images.size,stale:previous.filter(f=>!files.has(f))};
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  const {count,images,stale} = await exportBlog({db:process.env.JIMU_DB,data:process.env.JIMU_DATA});
  console.log(`已导出 ${count} 篇博客、${images} 张配图到 blog/。未提交或推送。`);
  if (stale.length) {
    console.error('以下旧文件不在本次发布清单内，请在提交前核对并处理：');
    for (const name of stale) console.error('blog/'+name);
    process.exitCode=1;
  }
}
