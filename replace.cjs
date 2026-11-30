const fs = require('fs');

const glob = require('fs').promises;
const path = require('path');

async function processFile(filePath) {
  let content = await fs.promises.readFile(filePath, 'utf8');
  
  // Outer and Inner background
  content = content.replace(/bg-zinc-50 dark:bg-black/g, 'bg-slate-100 dark:bg-black');
  content = content.replace(/bg-white dark:bg-zinc-950/g, 'bg-slate-50 dark:bg-zinc-950');
  content = content.replace(/bg-white\/80 dark:bg-zinc-950\/80/g, 'bg-slate-50/80 dark:bg-zinc-950/80');
  content = content.replace(/bg-white\/90 dark:bg-zinc-950\/90/g, 'bg-slate-50/90 dark:bg-zinc-950/90');
  
  // Text colors
  content = content.replace(/text-zinc-900/g, 'text-slate-800');
  content = content.replace(/text-zinc-800/g, 'text-slate-700');
  content = content.replace(/text-zinc-700/g, 'text-slate-600');
  content = content.replace(/text-zinc-600/g, 'text-slate-500');
  content = content.replace(/text-zinc-500/g, 'text-slate-400');
  
  // Borders
  content = content.replace(/border-zinc-100/g, 'border-slate-200');
  content = content.replace(/border-zinc-200/g, 'border-slate-300');
  
  // Inner elements backgrounds (like inputs, secondary buttons)
  content = content.replace(/bg-zinc-100/g, 'bg-slate-200');
  content = content.replace(/bg-zinc-50/g, 'bg-white'); // Inputs inside bg-slate-50 should be white for contrast
  
  // Specific buttons / items that were white should probably stay white or use slate-50
  content = content.replace(/bg-white dark:bg-zinc-800/g, 'bg-white shadow-sm dark:shadow-none dark:bg-zinc-800');
  content = content.replace(/bg-white dark:bg-zinc-900/g, 'bg-white shadow-sm dark:shadow-none dark:bg-zinc-900');
  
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
