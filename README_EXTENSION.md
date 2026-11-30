# How to Deploy your Focus App as a Chrome Extension

Since you are not using GitHub, follow these steps to get your code and upload it to the Chrome Web Store.

## 1. Get the Code
1.  In the AI Studio interface, go to **Settings** (gear icon).
2.  Select **Download as ZIP**.
3.  Extract the ZIP file on your computer. You will see a clean project structure with `manifest.json` at the root.

## 2. Build the Extension Locally
**CRITICAL: You MUST build the project before loading it into Chrome. The source files (.tsx, .ts) will not work directly in the browser.**

1.  Open a terminal/command prompt in the extracted folder.
2.  Run `npm install` to install dependencies.
3.  Run `npm run build`.
4.  This will create a `dist` folder. **This `dist` folder is your extension.**
    - The `manifest.json` and `icons/` are automatically copied to the `dist` folder during this step.

## 3. Test Locally
**IMPORTANT: You must select the `dist` folder, NOT the root folder of the project.**

1.  Open Chrome and go to `chrome://extensions/`.
2.  Enable **Developer mode** (top right toggle).
3.  Click **Load unpacked**.
4.  Select the **`dist`** folder inside your project directory.
5.  The "Focus" extension should now appear in your extensions list and side panel.

## 4. Upload to Chrome Web Store
1.  Go to the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole/).
2.  Create a new item.
3.  Zip the contents of the `dist` folder (not the `dist` folder itself, but the files inside it).
4.  Upload the ZIP file to the dashboard.
5.  Fill in the store listing details (icons, screenshots, description).
6.  Submit for review.

### Notes
- The `manifest.json` is located at the root of the project. It is automatically copied to the `dist/` folder during the build process.
- Icons are located in the `icons/` folder at the root. You may want to replace them with your own designs before uploading.
- The extension uses the `sidePanel` API, so it will appear in the Chrome side panel.
