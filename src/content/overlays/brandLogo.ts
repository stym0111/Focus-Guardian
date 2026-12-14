export function getExtensionLogoUrl(): string {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      return chrome.runtime.getURL('icons/icon128.png');
    }
  } catch {
    // Ignore outside extension context
  }
  return '';
}

export function renderBrandLogo(sizePx: number = 28): string {
  const logoUrl = getExtensionLogoUrl();
  const radius = Math.max(6, Math.round(sizePx * 0.28));
  const fallbackSvg = `<svg width="${sizePx}" height="${sizePx}" viewBox="0 0 24 24" fill="none" stroke="#10b981" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" style="display:block;"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`;

  if (!logoUrl) {
    return `<div class="fg-brand-logo" style="width:${sizePx}px;height:${sizePx}px;border-radius:${radius}px;background:rgba(16,185,129,0.14);display:flex;align-items:center;justify-content:center;padding:4px;">${fallbackSvg}</div>`;
  }

  return `
    <span class="fg-brand-logo-wrap" style="position:relative;display:inline-flex;align-items:center;justify-content:center;width:${sizePx}px;height:${sizePx}px;flex-shrink:0;">
      <img
        src="${logoUrl}"
        alt="Focus Guardian logo"
        class="fg-brand-logo"
        style="width:${sizePx}px;height:${sizePx}px;border-radius:${radius}px;object-fit:cover;display:block;"
      />
      <span class="fg-brand-logo-fallback" style="display:none;width:${sizePx}px;height:${sizePx}px;border-radius:${radius}px;background:rgba(16,185,129,0.14);align-items:center;justify-content:center;padding:4px;">
        ${fallbackSvg}
      </span>
    </span>
  `;
}

function bindSingleImageFallback(
  container: ParentNode,
  selector: string,
  onError: (img: HTMLImageElement) => void
): void {
  container.querySelectorAll(selector).forEach((node) => {
    const img = node as HTMLImageElement;
    if (img.dataset.fgFallbackBound === '1') return;
    img.dataset.fgFallbackBound = '1';

    const handle = () => onError(img);
    img.addEventListener('error', handle, { once: true });
    if (img.complete && img.naturalWidth === 0) {
      handle();
    }
  });
}

/**
 * Attaches CSP-safe `error` listeners to overlay `<img>` elements so failed icon
 * loads fall back cleanly without triggering host-page inline script-src CSP violations.
 */
export function bindOverlayImageFallbacks(container: ParentNode): void {
  bindSingleImageFallback(container, 'img.fg-brand-logo', (img) => {
    img.style.display = 'none';
    const fallback = img.nextElementSibling;
    if (fallback && 'style' in fallback) {
      (fallback as HTMLElement).style.display = 'flex';
    }
  });

  bindSingleImageFallback(container, 'img.domain-logo', (img) => {
    img.style.display = 'none';
  });
}

export const CLOSE_CROSS_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;

export function escapeHtml(raw: string): string {
  return (raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
