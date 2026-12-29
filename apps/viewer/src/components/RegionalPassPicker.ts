// Modal triggered automatically when trying to open a RegionalPass or > 35 km domain in 3D (`REQ-UX-03`).

import { t } from '../i18n';
import { store } from '../state';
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

  const children = domain.child_domain_ids
    .map((id) => s.catalogById.get(id))
    .filter((e): e is NonNullable<typeof e> => Boolean(e && e.is_single_block_3d_eligible))
    .sort((a, b) => b.groomed_surface_3d_ha - a.groomed_surface_3d_ha);

  const selected = new Set<string>(children.slice(0, Math.min(3, children.length)).map((c) => c.slug));
  const limitLabel = fmtLengthKm(35, s.units, s.lang, 0);

  container.innerHTML = `
    <div class="modal-backdrop" id="rp-backdrop">
      <div class="rp-modal" role="dialog" aria-modal="true" aria-label="${domain.name}">
        <div class="rp-header">
          <div>
            <span class="kind-chip kind-regional_pass">${
              s.lang === 'fr'
                ? `Forfait régional / > ${limitLabel}`
                : `Regional Pass / > ${limitLabel}`
            }</span>
            <h3>${domain.name} (${fmtLengthKm(domain.span_max_m / 1000, s.units, s.lang, 1)})</h3>
          </div>
          <button class="btn-ghost" id="rp-close" aria-label="${t(s.lang, 'close')}">×</button>
        </div>
        <p class="rp-desc">
          ${
            s.lang === 'fr'
              ? `Ce forfait régional regroupe plusieurs secteurs non reliés skis aux pieds sur plus de ${limitLabel}. Sélectionnez jusqu’à 4 secteurs à poser en maquettes 3D 1:1 côte à côte :`
              : `This regional pass spans multiple non-ski-linked sectors over ${limitLabel}. Select up to 4 sectors to place side-by-side as 1:1 3D dioramas:`
          }
        </p>
        <div class="rp-list" id="rp-list">
          ${
            children.length === 0
              ? `<div class="rp-empty">${
                  s.lang === 'fr'
                    ? 'Aucun sous-secteur individuel détecté dans OpenSkiData pour ce forfait.'
                    : 'No individual child sectors mapped in OpenSkiData for this regional pass.'
                }</div>`
              : children
                  .map(
                    (c) => `
                  <label class="rp-item">
                    <input type="checkbox" value="${c.slug}" ${selected.has(c.slug) ? 'checked' : ''} />
                    <span class="rp-item-name">${c.name}</span>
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
            ${s.lang === 'fr' ? 'Voir dans Face-à-Face 2D' : 'Open in 2D Head-to-Head'}
          </button>
          <button class="btn-primary" id="rp-open-3d" ${children.length === 0 ? 'disabled' : ''}>
            🏔 ${s.lang === 'fr' ? 'Poser ces secteurs en 3D 1:1' : 'Place Selected Sectors in 3D 1:1'}
          </button>
        </div>
      </div>
    </div>
  `;

  const close = () => store.update({ regionalPickerDomainSlug: null }, { syncUrl: false });
  container.querySelector('#rp-close')?.addEventListener('click', close);
  container.querySelector('#rp-backdrop')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'rp-backdrop') close();
  });

  container.querySelectorAll<HTMLInputElement>('#rp-list input[type="checkbox"]').forEach((cb) => {
    cb.onchange = () => {
      if (cb.checked) {
        if (selected.size >= 4) {
          cb.checked = false;
          store.showToast(
            s.lang === 'fr' ? 'Maximum 4 secteurs simultanés en 3D.' : 'Maximum 4 simultaneous 3D sectors.',
          );
          return;
        }
        selected.add(cb.value);
      } else {
        selected.delete(cb.value);
      }
    };
  });

  container.querySelector('#rp-versus')?.addEventListener('click', () => {
    if (!s.compareSlugs.includes(domain.slug) && s.compareSlugs.length < 4) {
      store.toggleCompareSlug(domain.slug);
    }
    store.update({ regionalPickerDomainSlug: null, route: 'versus' }, { pushHistory: true });
  });

  container.querySelector('#rp-open-3d')?.addEventListener('click', () => {
    const picked = Array.from(selected).slice(0, 4);
    if (picked.length === 0) return;
    store.update({ regionalPickerDomainSlug: null }, { syncUrl: false });
    store.openCompare3D(picked);
  });
}
