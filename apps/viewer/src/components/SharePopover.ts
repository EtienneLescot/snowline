// Responsive TopNav Share Popover (`REQ-SHR-03`):
// Exact state URL copy, optional 3D camera angle inclusion, active Explore pin badge,
// high-clarity 3D PNG snapshot download / clipboard copy, native Web Share API, and X / LinkedIn / Reddit links.

import { t } from '../i18n';
import {
  buildShareSummary,
  buildShareUrl,
  buildSocialIntentUrls,
  canCopyImageToClipboard,
  copyImageBlobToClipboard,
  copyTextToClipboard,
  downloadBlob,
} from '../services/shareService';
import { store } from '../state';

interface SharePopoverSession {
  includeCamera: boolean;
  copiedLink: boolean;
  copiedImg: boolean;
  capturing: 'download' | 'copy' | null;
  copiedLinkTimer: number | null;
  copiedImgTimer: number | null;
  listenersAttached: boolean;
  hostEl: HTMLElement | null;
}

const session: SharePopoverSession = {
  includeCamera: true,
  copiedLink: false,
  copiedImg: false,
  capturing: null,
  copiedLinkTimer: null,
  copiedImgTimer: null,
  listenersAttached: false,
  hostEl: null,
};

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function clearTimers(): void {
  if (session.copiedLinkTimer !== null) {
    window.clearTimeout(session.copiedLinkTimer);
    session.copiedLinkTimer = null;
  }
  if (session.copiedImgTimer !== null) {
    window.clearTimeout(session.copiedImgTimer);
    session.copiedImgTimer = null;
  }
}

function positionPopover(popoverEl: HTMLElement): void {
  const anchor = document.querySelector<HTMLElement>('#btn-share');
  const vw = window.innerWidth;
  const margin = 8;

  if (!anchor) {
    popoverEl.style.top = '58px';
    popoverEl.style.right = `${margin}px`;
    popoverEl.style.left = 'auto';
    popoverEl.style.maxHeight = `calc(100dvh - 70px)`;
    return;
  }

  const rect = anchor.getBoundingClientRect();
  const top = Math.max(margin, Math.round(rect.bottom + 8));
  const popW = Math.min(340, Math.max(220, vw - margin * 2));

  let right = Math.round(vw - rect.right);
  if (right < margin) right = margin;
  if (vw - right - popW < margin) {
    right = Math.max(margin, Math.round((vw - popW) / 2));
  }

  popoverEl.style.top = `${top}px`;
  popoverEl.style.right = `${right}px`;
  popoverEl.style.left = 'auto';
  popoverEl.style.maxHeight = `calc(100dvh - ${top + 12}px)`;
}

function onDocClick(e: MouseEvent): void {
  if (!store.state.sharePopoverOpen) return;
  const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
  for (const node of path) {
    if (
      node instanceof HTMLElement &&
      (node.id === 'share-popover' || node.id === 'btn-share')
    ) {
      return;
    }
  }
  const target = e.target as HTMLElement | null;
  if (target && (target.closest('#share-popover') || target.closest('#btn-share'))) return;
  store.closeSharePopover();
}

function onDocKeyDown(e: KeyboardEvent): void {
  if (!store.state.sharePopoverOpen) return;
  if (store.state.commandPaletteOpen) return;
  if (e.key === 'Escape') {
    e.preventDefault();
    store.closeSharePopover();
    document.querySelector<HTMLButtonElement>('#btn-share')?.focus();
  }
}

function onWinResize(): void {
  if (!store.state.sharePopoverOpen || !session.hostEl) return;
  const pop = session.hostEl.querySelector<HTMLElement>('#share-popover');
  if (pop) positionPopover(pop);
}

function attachGlobalListeners(): void {
  if (session.listenersAttached) return;
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onDocKeyDown);
  window.addEventListener('resize', onWinResize);
  session.listenersAttached = true;
}

function detachGlobalListeners(): void {
  if (!session.listenersAttached) return;
  document.removeEventListener('click', onDocClick);
  document.removeEventListener('keydown', onDocKeyDown);
  window.removeEventListener('resize', onWinResize);
  session.listenersAttached = false;
}

function computeShareContext() {
  const s = store.state;
  const is3DRoute = s.route === 'compare-3d' || s.route === 'explore';
  const provider = store.getShareProvider();
  const camera = is3DRoute ? (provider?.getShareCameraState?.() ?? null) : null;
  const pin = s.route === 'explore' ? (provider?.getSharePinState?.() ?? null) : null;
  const url = buildShareUrl(s, window.location.origin, {
    includeCamera: is3DRoute && session.includeCamera && Boolean(camera),
    camera,
    pin,
  });
  const summary = buildShareSummary(s, pin);
  const intents = buildSocialIntentUrls(url, summary.shortTitle || summary.title);
  const hasSnapshotFn = is3DRoute && typeof provider?.captureShareSnapshot === 'function';
  const canCapture = hasSnapshotFn && Boolean(camera);
  return { s, is3DRoute, provider, camera, pin, url, summary, intents, canCapture };
}

function syncDynamicButtonStates(container: HTMLElement): void {
  const lang = store.state.lang;
  const copyUrlBtn = container.querySelector<HTMLButtonElement>('#share-copy-url');
  if (copyUrlBtn) {
    copyUrlBtn.textContent = session.copiedLink
      ? t(lang, 'share_copied_btn')
      : t(lang, 'share_copy_btn');
    copyUrlBtn.classList.toggle('is-copied', session.copiedLink);
  }

  const ctx = computeShareContext();
  const busy = session.capturing !== null;

  const dlBtn = container.querySelector<HTMLButtonElement>('#share-download-png');
  if (dlBtn) {
    dlBtn.disabled = busy || !ctx.canCapture;
    const lbl = dlBtn.querySelector<HTMLElement>('.share-act-label');
    if (lbl) {
      lbl.textContent =
        session.capturing === 'download'
          ? t(lang, 'share_capturing_png')
          : t(lang, 'share_download_png');
    }
  }

  const imgBtn = container.querySelector<HTMLButtonElement>('#share-copy-img');
  if (imgBtn) {
    imgBtn.disabled = busy || !ctx.canCapture;
    imgBtn.classList.toggle('is-copied', session.copiedImg);
    const lbl = imgBtn.querySelector<HTMLElement>('.share-act-label');
    if (lbl) {
      lbl.textContent =
        session.capturing === 'copy'
          ? t(lang, 'share_capturing_png')
          : session.copiedImg
            ? t(lang, 'share_image_copied')
            : t(lang, 'share_copy_image');
    }
  }
}

export function renderSharePopover(container: HTMLElement): void {
  session.hostEl = container;
  const s = store.state;

  if (!s.sharePopoverOpen) {
    detachGlobalListeners();
    clearTimers();
    session.copiedLink = false;
    session.copiedImg = false;
    session.capturing = null;
    if (container.innerHTML !== '') {
      container.innerHTML = '';
    }
    return;
  }

  attachGlobalListeners();

  const lang = s.lang;
  const ctx = computeShareContext();
  const { is3DRoute, camera, pin, url, summary, intents, canCapture } = ctx;
  const hasCamera = Boolean(camera);
  const supportsImgClipboard = canCopyImageToClipboard();
  const supportsNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';
  const heading = summary.shortTitle || summary.title;
  const busy = session.capturing !== null;

  container.innerHTML = `
    <div
      class="share-popover"
      id="share-popover"
      role="dialog"
      aria-modal="false"
      aria-label="${escHtml(t(lang, 'share_dialog_aria'))}"
    >
      <div class="share-pop-head">
        <div class="share-pop-title" title="${escHtml(heading)}">${escHtml(heading)}</div>
        <button
          type="button"
          class="share-pop-close"
          id="share-close-btn"
          title="${escHtml(t(lang, 'close'))}"
          aria-label="${escHtml(t(lang, 'close'))}"
        >×</button>
      </div>

      <div class="share-section">
        <div class="share-section-label">${escHtml(t(lang, 'share_link_label'))}</div>
        <div class="share-url-row">
          <input
            type="text"
            class="share-url-input"
            id="share-url-input"
            readonly
            value="${escHtml(url)}"
            aria-label="${escHtml(t(lang, 'share_url_input_aria'))}"
          />
          <button
            type="button"
            class="btn-primary btn-sm share-copy-btn ${session.copiedLink ? 'is-copied' : ''}"
            id="share-copy-url"
          >${escHtml(session.copiedLink ? t(lang, 'share_copied_btn') : t(lang, 'share_copy_btn'))}</button>
        </div>

        ${
          is3DRoute
            ? `<label class="share-check-row ${!hasCamera ? 'is-disabled' : ''}">
                <input
                  type="checkbox"
                  id="share-include-cam"
                  ${session.includeCamera && hasCamera ? 'checked' : ''}
                  ${!hasCamera ? 'disabled' : ''}
                />
                <span>${escHtml(t(lang, 'share_include_camera'))}</span>
              </label>`
            : ''
        }

        ${
          pin
            ? `<div class="share-pin-badge" title="${escHtml(pin.label)}">
                <span class="share-pin-ico" aria-hidden="true">📍</span>
                <span class="share-pin-lbl">${escHtml(t(lang, 'share_pin_included'))}</span>
                <strong class="share-pin-name">${escHtml(pin.label)}</strong>
              </div>`
            : ''
        }
      </div>

      ${
        is3DRoute
          ? `<div class="share-section share-section-sep">
              <div class="share-section-label">${escHtml(t(lang, 'share_snapshot_section'))}</div>
              <div class="share-snap-actions">
                <button
                  type="button"
                  class="btn-secondary btn-sm share-act-btn"
                  id="share-download-png"
                  ${busy || !canCapture ? 'disabled' : ''}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"></path>
                    <circle cx="12" cy="13" r="4"></circle>
                  </svg>
                  <span class="share-act-label">${escHtml(
                    session.capturing === 'download'
                      ? t(lang, 'share_capturing_png')
                      : t(lang, 'share_download_png'),
                  )}</span>
                </button>
                ${
                  supportsImgClipboard
                    ? `<button
                        type="button"
                        class="btn-secondary btn-sm share-act-btn ${session.copiedImg ? 'is-copied' : ''}"
                        id="share-copy-img"
                        ${busy || !canCapture ? 'disabled' : ''}
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                        </svg>
                        <span class="share-act-label">${escHtml(
                          session.capturing === 'copy'
                            ? t(lang, 'share_capturing_png')
                            : session.copiedImg
                              ? t(lang, 'share_image_copied')
                              : t(lang, 'share_copy_image'),
                        )}</span>
                      </button>`
                    : ''
                }
              </div>
            </div>`
          : ''
      }

      <div class="share-section share-section-sep">
        <div class="share-section-label">${escHtml(t(lang, 'share_quick_section'))}</div>
        <div class="share-quick-col">
          ${
            supportsNativeShare
              ? `<button type="button" class="btn-secondary btn-sm share-native-btn" id="share-native-btn">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"></path>
                    <polyline points="16 6 12 2 8 6"></polyline>
                    <line x1="12" y1="2" x2="12" y2="15"></line>
                  </svg>
                  <span>${escHtml(t(lang, 'share_native_btn'))}</span>
                </button>`
              : ''
          }
          <div class="share-social-grid">
            <a
              class="share-social-link"
              id="share-x-link"
              href="${escHtml(intents.x)}"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="${escHtml(t(lang, 'share_social_x_aria'))}"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
              </svg>
              <span>X</span>
            </a>
            <a
              class="share-social-link"
              id="share-li-link"
              href="${escHtml(intents.linkedin)}"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="${escHtml(t(lang, 'share_social_linkedin_aria'))}"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M19 3a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14m-.5 15.5v-5.3a3.26 3.26 0 0 0-3.26-3.26c-.85 0-1.84.52-2.28 1.3v-1.11h-2.79v8.37h2.79v-4.93c0-.77.62-1.4 1.39-1.4a1.4 1.4 0 0 1 1.4 1.4v4.93h2.75M6.88 8.56a1.68 1.68 0 0 0 1.68-1.68c0-.93-.75-1.69-1.68-1.69a1.69 1.69 0 0 0-1.69 1.69c0 .93.76 1.68 1.69 1.68m1.39 9.94v-8.37H5.5v8.37h2.77z"/>
              </svg>
              <span>LinkedIn</span>
            </a>
            <a
              class="share-social-link"
              id="share-rd-link"
              href="${escHtml(intents.reddit)}"
              target="_blank"
              rel="noopener noreferrer"
              aria-label="${escHtml(t(lang, 'share_social_reddit_aria'))}"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2zm5.8 11.4a1.5 1.5 0 0 1 .1.5c0 2.5-2.9 4.5-6.4 4.5s-6.4-2-6.4-4.5a1.5 1.5 0 0 1 .1-.5 1.4 1.4 0 0 1-.8-1.2 1.4 1.4 0 0 1 2.4-1 7.4 7.4 0 0 1 3.9-1.2l.7-3.4a.3.3 0 0 1 .4-.2l2.4.5a1 1 0 1 1-.1.7l-2.1-.4-.6 2.8a7.4 7.4 0 0 1 3.8 1.2 1.4 1.4 0 1 1 1.6 2.2zM9.2 12.6a1.1 1.1 0 1 0 1.1 1.1 1.1 1.1 0 0 0-1.1-1.1zm5.6 0a1.1 1.1 0 1 0 1.1 1.1 1.1 1.1 0 0 0-1.1-1.1zm-5.1 3.2a.3.3 0 0 0 0 .5 4.1 4.1 0 0 0 4.6 0 .3.3 0 0 0-.4-.5 3.4 3.4 0 0 1-3.8 0 .3.3 0 0 0-.4 0z"/>
              </svg>
              <span>Reddit</span>
            </a>
          </div>
        </div>
      </div>
    </div>
  `;

  const popoverEl = container.querySelector<HTMLElement>('#share-popover');
  if (popoverEl) {
    positionPopover(popoverEl);
  }

  // Close button
  container.querySelector<HTMLButtonElement>('#share-close-btn')?.addEventListener('click', () => {
    store.closeSharePopover();
  });

  // URL input: select all on click/focus
  const urlInput = container.querySelector<HTMLInputElement>('#share-url-input');
  urlInput?.addEventListener('click', () => {
    urlInput.select();
  });

  // Copy exact link
  container.querySelector<HTMLButtonElement>('#share-copy-url')?.addEventListener('click', async () => {
    const live = computeShareContext();
    const ok = await copyTextToClipboard(live.url);
    if (ok) {
      session.copiedLink = true;
      if (session.copiedLinkTimer !== null) window.clearTimeout(session.copiedLinkTimer);
      syncDynamicButtonStates(container);
      store.showToast(t(store.state.lang, 'share_copied_toast'));
      session.copiedLinkTimer = window.setTimeout(() => {
        session.copiedLink = false;
        session.copiedLinkTimer = null;
        if (store.state.sharePopoverOpen && session.hostEl) {
          syncDynamicButtonStates(session.hostEl);
        }
      }, 2000);
    } else {
      urlInput?.focus();
      urlInput?.select();
      store.showToast(t(store.state.lang, 'share_copy_failed_toast'));
    }
  });

  // Toggle Include 3D Camera Angle (live-updates URL & social links in place)
  const camChk = container.querySelector<HTMLInputElement>('#share-include-cam');
  camChk?.addEventListener('change', () => {
    session.includeCamera = camChk.checked;
    const live = computeShareContext();
    if (urlInput) urlInput.value = live.url;
    const xLink = container.querySelector<HTMLAnchorElement>('#share-x-link');
    const liLink = container.querySelector<HTMLAnchorElement>('#share-li-link');
    const rdLink = container.querySelector<HTMLAnchorElement>('#share-rd-link');
    if (xLink) xLink.href = live.intents.x;
    if (liLink) liLink.href = live.intents.linkedin;
    if (rdLink) rdLink.href = live.intents.reddit;
  });

  // Download 3D PNG Snapshot
  container.querySelector<HTMLButtonElement>('#share-download-png')?.addEventListener('click', async () => {
    if (session.capturing !== null) return;
    const live = computeShareContext();
    if (!live.provider?.captureShareSnapshot) {
      store.showToast(t(store.state.lang, 'share_snapshot_unavailable_toast'));
      return;
    }
    session.capturing = 'download';
    syncDynamicButtonStates(container);
    try {
      const snap = await live.provider.captureShareSnapshot();
      if (snap && snap.blob) {
        downloadBlob(snap.blob, snap.filename);
        store.showToast(t(store.state.lang, 'share_image_downloaded_toast'));
      } else {
        store.showToast(t(store.state.lang, 'share_snapshot_unavailable_toast'));
      }
    } catch {
      store.showToast(t(store.state.lang, 'share_snapshot_unavailable_toast'));
    } finally {
      session.capturing = null;
      if (store.state.sharePopoverOpen && session.hostEl) {
        syncDynamicButtonStates(session.hostEl);
      }
    }
  });

  // Copy 3D PNG Image to Clipboard
  container.querySelector<HTMLButtonElement>('#share-copy-img')?.addEventListener('click', async () => {
    if (session.capturing !== null) return;
    const live = computeShareContext();
    if (!live.provider?.captureShareSnapshot) {
      store.showToast(t(store.state.lang, 'share_snapshot_unavailable_toast'));
      return;
    }
    session.capturing = 'copy';
    syncDynamicButtonStates(container);
    try {
      const snap = await live.provider.captureShareSnapshot();
      if (!snap || !snap.blob) {
        store.showToast(t(store.state.lang, 'share_snapshot_unavailable_toast'));
        return;
      }
      const ok = await copyImageBlobToClipboard(snap.blob);
      if (ok) {
        session.copiedImg = true;
        if (session.copiedImgTimer !== null) window.clearTimeout(session.copiedImgTimer);
        store.showToast(t(store.state.lang, 'share_image_copied_toast'));
        session.copiedImgTimer = window.setTimeout(() => {
          session.copiedImg = false;
          session.copiedImgTimer = null;
          if (store.state.sharePopoverOpen && session.hostEl) {
            syncDynamicButtonStates(session.hostEl);
          }
        }, 2000);
      } else {
        store.showToast(t(store.state.lang, 'share_copy_image_failed_toast'));
      }
    } catch {
      store.showToast(t(store.state.lang, 'share_copy_image_failed_toast'));
    } finally {
      session.capturing = null;
      if (store.state.sharePopoverOpen && session.hostEl) {
        syncDynamicButtonStates(session.hostEl);
      }
    }
  });

  // Native Web Share API
  container.querySelector<HTMLButtonElement>('#share-native-btn')?.addEventListener('click', async () => {
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') return;
    const live = computeShareContext();
    try {
      await navigator.share({
        title: live.summary.title,
        text: live.summary.text,
        url: live.url,
      });
    } catch (err) {
      // Silently ignore user cancellation
      if ((err as Error | null)?.name === 'AbortError') return;
    }
  });
}
