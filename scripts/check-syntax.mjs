import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const roots = ['functions', 'public', 'scripts', 'test'];
const files = [];

function walk(directory) {
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) walk(full);
    else if (/\.(?:js|mjs)$/.test(entry)) files.push(full);
  }
}

for (const root of roots) {
  try {
    walk(root);
  } catch {
    // 测试目录可能还不存在，忽略即可。
  }
}

let failed = false;
for (const file of files) {
  const result = spawnSync(process.execPath, ['--check', file], { stdio: 'inherit' });
  if (result.status !== 0) failed = true;
}

if (failed) process.exit(1);
console.log(`syntax check passed: ${files.length} files`);
