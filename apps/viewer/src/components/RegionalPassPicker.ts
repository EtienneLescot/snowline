// Modal triggered automatically when trying to open a non-single-block (> 40 km) domain in 3D (`REQ-UX-03`, SDD v1.2.1).

import { t } from '../i18n';
import { MAX_COMPARE_SLOTS, store } from '../state';
import { fmtAreaHa, fmtElevM, fmtLengthKm } from '../units';

export function renderRegionalPassPicker(container: HTMLElement): void {
  const s = store.state;
  const slug = s.regionalPickerDomainSlug;
  if (!slug) {
    container.innerHTML = '';
    return;
  }

  const domain = s.catalogBySlug.get(slug);
  if (!domain) {
    container.innerHTML = '';
    return;
  }

  const isStatic = !s.health.on_demand_3d;
  const fr = s.lang === 'fr';

  const children = domain.child_domain_ids
    .map((id) => s.catalogById.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e && e.is_single_block_3d_eligible))
    .sort((a, b) => {
      if (isStatic) {
        const packDiff = Number(b.has_3d_pack) - Number(a.has_3d_pack);
        if (packDiff !== 0) return packDiff;
      }
      return b.groomed_surface_3d_ha - a.groomed_surface_3d_ha;
    });

  const initialDefault = children.slice(0, Math.min(4, children.length)).map((c) => c.slug);
  const selected = new Set<string>(initialDefault);
  const limitLabel = fmtLengthKm(40, s.units, s.lang, 0);
  const maxPickable = Math.min(MAX_COMPARE_SLOTS, children.length);

  container.innerHTML = `
    <div class="modal-backdrop" id="rp-backdrop">
      <div class="rp-modal" role="dialog" aria-modal="true" aria-label="${domain.name}">
        <div class="rp-header">
          <div>
            <span class="kind-chip kind-regional_pass">${
              fr
                ? `Forfait régional / > ${limitLabel}`
                : `Regional Pass / > ${limitLabel}`
            }</span>
            <h3>${domain.name} (${fmtLengthKm(domain.span_max_m / 1000, s.units, s.lang, 1)})</h3>
          </div>
          <button class="btn-ghost" id="rp-close" aria-label="${t(s.lang, 'close')}">×</button>
        </div>
        <p class="rp-desc">
          ${
            fr
              ? `Ce forfait régional regroupe plusieurs secteurs non reliés skis aux pieds sur plus de ${limitLabel}. Sélectionnez jusqu’à ${MAX_COMPARE_SLOTS} secteurs à poser en maquettes 3D 1:1 (grille multi-rangées automatique au-delà de 4) :`
              : `This regional pass spans multiple non-ski-linked sectors over ${limitLabel}. Select up to ${MAX_COMPARE_SLOTS} sectors to place as 1:1 3D dioramas (automatic multi-row grid above 4):`
          }
        </p>
        ${
          children.length > 0
            ? `
          <div class="rp-toolbar">
            <span class="rp-count tabular" id="rp-count"></span>
            <div class="rp-toolbar-actions">
              <button type="button" class="btn-secondary btn-xs" id="rp-select-all">
                ${
                  fr
                    ? `Tout sélectionner (max ${maxPickable})`
                    : `Select all (up to ${maxPickable})`
                }
              </button>
              <button type="button" class="btn-ghost btn-xs" id="rp-select-none">
                ${fr ? 'Tout désélectionner' : 'Clear'}
              </button>
            </div>
          </div>`
            : ''
        }
        <div class="rp-list" id="rp-list">
          ${
            children.length === 0
              ? `<div class="rp-empty">${
                  fr
                    ? 'Aucun sous-secteur individuel détecté dans OpenSkiData pour ce forfait.'
                    : 'No individual child sectors mapped in OpenSkiData for this regional pass.'
                }</div>`
              : children
                  .map(
                    (c) => `
                  <label class="rp-item">
                    <input type="checkbox" value="${c.slug}" ${selected.has(c.slug) ? 'checked' : ''} />
                    <span class="rp-item-name">
                      ${c.name}
                      ${c.has_3d_pack || !isStatic ? '<span class="chip-3d" style="margin-left:5px">3D</span>' : ''}
                    </span>
                    <span class="rp-item-meta tabular">
                      ${fmtAreaHa(c.groomed_surface_3d_ha, s.units, s.lang)} ·
                      ${fmtLengthKm(c.effective_linear_3d_km, s.units, s.lang)} ·
                      ${fmtElevM(c.elevation_max_m, s.units, s.lang)} ·
                      ${fmtLengthKm(c.span_max_m / 1000, s.units, s.lang, 1)}
                    </span>
                  </label>
                `,
                  )
                  .join('')
          }
        </div>
        <div class="rp-footer">
          <button class="btn-secondary" id="rp-versus">
            ${fr ? 'Voir dans Face-à-Face 2D' : 'Open in 2D Head-to-Head'}
          </button>
          <button class="btn-primary" id="rp-open-3d" ${selected.size === 0 ? 'disabled' : ''}>
            🏔 ${fr ? 'Poser ces secteurs en 3D 1:1' : 'Place Selected Sectors in 3D 1:1'}
          </button>
        </div>
      </div>
    </div>
  `;

  const checkboxes = Array.from(
    container.querySelectorAll<HTMLInputElement>('#rp-list input[type="checkbox"]'),
  );
  const countEl = container.querySelector<HTMLElement>('#rp-count');
  const openBtn = container.querySelector<HTMLButtonElement>('#rp-open-3d');

  const syncSelectionUi = () => {
    if (countEl) {
      countEl.textContent = fr
        ? `${selected.size} / ${MAX_COMPARE_SLOTS} sélectionnés (${children.length} dispo.)`
        : `${selected.size} / ${MAX_COMPARE_SLOTS} selected (${children.length} available)`;
    }
    if (openBtn) {
      openBtn.disabled = selected.size === 0;
    }
  };
  syncSelectionUi();

  const close = () => store.update({ regionalPickerDomainSlug: null }, { syncUrl: false });
  container.querySelector('#rp-close')?.addEventListener('click', close);
  container.querySelector('#rp-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'rp-backdrop') close();
  });

  checkboxes.forEach((cb) => {
    cb.onchange = () => {
      if (cb.checked) {
        if (selected.size >= MAX_COMPARE_SLOTS) {
          cb.checked = false;
          store.showToast(
            fr
              ? `Maximum ${MAX_COMPARE_SLOTS} secteurs simultanés en 3D.`
              : `Maximum ${MAX_COMPARE_SLOTS} simultaneous 3D sectors.`,
          );
          return;
        }
        selected.add(cb.value);
      } else {
        selected.delete(cb.value);
      }
      syncSelectionUi();
    };
  });

  container.querySelector('#rp-select-all')?.addEventListener('click', () => {
    selected.clear();
    const toPick = children.slice(0, MAX_COMPARE_SLOTS);
    for (const c of toPick) selected.add(c.slug);
    for (const cb of checkboxes) cb.checked = selected.has(cb.value);
    syncSelectionUi();
  });

  container.querySelector('#rp-select-none')?.addEventListener('click', () => {
    selected.clear();
    for (const cb of checkboxes) cb.checked = false;
    syncSelectionUi();
  });

  container.querySelector('#rp-versus')?.addEventListener('click', () => {
    if (!s.compareSlugs.includes(domain.slug) && s.compareSlugs.length < MAX_COMPARE_SLOTS) {
      store.toggleCompareSlug(domain.slug);
    }
    store.update({ regionalPickerDomainSlug: null, route: 'versus' }, { pushHistory: true });
  });

  container.querySelector('#rp-open-3d')?.addEventListener('click', () => {
    const picked = Array.from(selected).slice(0, MAX_COMPARE_SLOTS);
    if (picked.length === 0) return;
    store.update({ regionalPickerDomainSlug: null }, { syncUrl: false });
    store.openCompare3D(picked);
  });
}
