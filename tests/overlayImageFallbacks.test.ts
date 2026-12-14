import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bindOverlayImageFallbacks, renderBrandLogo } from '../src/content/overlays/brandLogo.ts';

interface FakeElement {
  style: Record<string, string>;
  dataset: Record<string, string>;
  complete?: boolean;
  naturalWidth?: number;
  nextElementSibling?: FakeElement | null;
  listeners: Record<string, Array<() => void>>;
  addEventListener: (type: string, cb: () => void, options?: { once?: boolean }) => void;
  dispatchError: () => void;
}

function createFakeImg(opts: {
  complete?: boolean;
  naturalWidth?: number;
  nextElementSibling?: FakeElement | null;
} = {}): FakeElement {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    style: { display: 'block' },
    dataset: {},
    complete: opts.complete ?? false,
    naturalWidth: opts.naturalWidth ?? 0,
    nextElementSibling: opts.nextElementSibling ?? null,
    listeners,
    addEventListener(type: string, cb: () => void) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(cb);
    },
    dispatchError() {
      for (const cb of listeners.error || []) cb();
    },
  };
}

test('renderBrandLogo emits no inline onerror handler', () => {
  const g = globalThis as unknown as { chrome?: unknown };
  const prevChrome = g.chrome;
  g.chrome = {
    runtime: {
      getURL: (p: string) => `chrome-extension://test-id/${p}`,
    },
  };
  try {
    const html = renderBrandLogo(32);
    assert.match(html, /class="fg-brand-logo"/);
    assert.doesNotMatch(html, /\sonerror\s*=/i);
  } finally {
    g.chrome = prevChrome;
  }
});

test('bindOverlayImageFallbacks attaches error listeners for brand and domain logos', () => {
  const fallbackSpan = createFakeImg();
  fallbackSpan.style.display = 'none';

  const brandImg = createFakeImg({ nextElementSibling: fallbackSpan });
  const domainImg = createFakeImg();
  const alreadyBrokenImg = createFakeImg({ complete: true, naturalWidth: 0 });

  const container = {
    querySelectorAll(selector: string) {
      if (selector === 'img.fg-brand-logo') return [brandImg];
      if (selector === 'img.domain-logo') return [domainImg, alreadyBrokenImg];
      return [];
    },
  } as unknown as ParentNode;

  bindOverlayImageFallbacks(container);

  // Idempotent re-bind should not duplicate listeners
  bindOverlayImageFallbacks(container);
  assert.equal(brandImg.listeners.error?.length, 1);
  assert.equal(domainImg.listeners.error?.length, 1);

  // Already-broken image is hidden immediately
  assert.equal(alreadyBrokenImg.style.display, 'none');

  // Pending images remain visible until an error event fires
  assert.equal(brandImg.style.display, 'block');
  assert.equal(domainImg.style.display, 'block');

  brandImg.dispatchError();
  assert.equal(brandImg.style.display, 'none');
  assert.equal(fallbackSpan.style.display, 'flex');

  domainImg.dispatchError();
  assert.equal(domainImg.style.display, 'none');
});

test('content overlay source files contain no inline HTML event handlers', () => {
  const overlaysDir = path.resolve('src/content/overlays');
  const files = fs.readdirSync(overlaysDir).filter((f) => f.endsWith('.ts'));
  for (const file of files) {
    const source = fs.readFileSync(path.join(overlaysDir, file), 'utf8');
    assert.doesNotMatch(
      source,
      /\son(error|click|load|change|submit|focus|blur|keydown|keyup|mouseover|mouseout|input)\s*=/i,
      `Unexpected inline event handler found in ${file}`
    );
  }
});
