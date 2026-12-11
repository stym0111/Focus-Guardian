import fs from 'fs';
import path from 'path';

const distDir = path.resolve('dist');
const manifestPath = path.resolve('manifest.json');
const iconsDir = path.resolve('icons');

// Process and copy manifest.json with the unified Google OAuth Client ID
if (fs.existsSync(manifestPath)) {
  try {
    const manifestContent = fs.readFileSync(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestContent);

    const isDev = process.argv.includes('--dev');
    const isWebstore = process.argv.includes('--webstore');
    const oauthClientId = "223375201892-ghmerceer0500u09p0romaqjmtls6d3u.apps.googleusercontent.com";

    if (manifest.oauth2) {
      manifest.oauth2.client_id = oauthClientId;
    }

    // Chrome Web Store rejects packages containing manifest.key, whereas local unpacked
    // builds keep manifest.key so all developers and judges share the same Extension ID.
    if (isWebstore && manifest.key) {
      delete manifest.key;
    }

    fs.writeFileSync(
      path.join(distDir, 'manifest.json'),
      JSON.stringify(manifest, null, 2),
      'utf8'
    );
    console.log(
      `Configured and copied manifest.json successfully for ${
        isWebstore ? 'Chrome Web Store' : isDev ? 'Development (unpacked)' : 'Production (unpacked)'
      } (Client ID: ${oauthClientId})`
    );
  } catch (error) {
    console.error('Error processing manifest.json during build:', error);
    process.exit(1);
  }
}

// Copy icons directory
if (fs.existsSync(iconsDir)) {
  const distIconsDir = path.join(distDir, 'icons');
  if (!fs.existsSync(distIconsDir)) {
    fs.mkdirSync(distIconsDir, { recursive: true });
  }
  
  const files = fs.readdirSync(iconsDir);
  for (const file of files) {
    fs.copyFileSync(path.join(iconsDir, file), path.join(distIconsDir, file));
  }
  console.log('Copied icons/ to dist/icons/');
}

// Copy _locales directory
const localesDir = path.resolve('_locales');
if (fs.existsSync(localesDir)) {
  const distLocalesDir = path.join(distDir, '_locales');
  if (!fs.existsSync(distLocalesDir)) {
    fs.mkdirSync(distLocalesDir, { recursive: true });
  }
  
  // Need to recursively copy since _locales has subdirs (en, hi, etc.)
  const copyRecursiveSync = (src, dest) => {
    const exists = fs.existsSync(src);
    const stats = exists && fs.statSync(src);
    const isDirectory = exists && stats.isDirectory();
    if (isDirectory) {
      if (!fs.existsSync(dest)) fs.mkdirSync(dest);
      fs.readdirSync(src).forEach((childItemName) => {
        copyRecursiveSync(path.join(src, childItemName), path.join(dest, childItemName));
      });
    } else {
      fs.copyFileSync(src, dest);
    }
  };
  
  copyRecursiveSync(localesDir, distLocalesDir);
  console.log('Copied _locales/ to dist/_locales/');
}
