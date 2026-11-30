const fs = require('fs');
const glob = require('fs').promises;
const path = require('path');

async function processFile(filePath) {
  let content = await fs.promises.readFile(filePath, 'utf8');
  content = content.replace(/bg-slate-50/g, 'bg-slate-100');
  await fs.promises.writeFile(filePath, content, 'utf8');
}

async function main() {
  const files = [
    'src/App.tsx',
    ...await getFiles('src/components'),
  ];
  for (const f of files) {
    if (f.endsWith('.tsx') || f.endsWith('.ts')) {
      await processFile(f);
    }
  }
}

async function getFiles(dir) {
  const dirents = await glob.readdir(dir, { withFileTypes: true });
  const files = await Promise.all(dirents.map((dirent) => {
    const res = path.resolve(dir, dirent.name);
    return dirent.isDirectory() ? getFiles(res) : res;
  }));
  return Array.prototype.concat(...files);
}

main();
