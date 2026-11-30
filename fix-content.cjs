const fs = require('fs');
const path = 'src/content.ts';
let content = fs.readFileSync(path, 'utf8');

content = content.replace(/background: rgba\(248, 250, 252, 0\.95\);/g, 'background: rgba(226, 232, 240, 0.98);');
content = content.replace(/box-shadow: 0 4px 6px -1px rgba\(0, 0, 0, 0\.05\);/g, 'box-shadow: 0 8px 16px -4px rgba(0, 0, 0, 0.1), 0 4px 6px -2px rgba(0, 0, 0, 0.05);');
content = content.replace(/border: 1px solid rgba\(0,0,0,0\.05\);/g, 'border: 1px solid rgba(0,0,0,0.1);');
content = content.replace(/border: 1px solid rgba\(0,0,0,0\.1\);/g, 'border: 1px solid rgba(0,0,0,0.15);');

fs.writeFileSync(path, content, 'utf8');
