const CONSENT_KEY = 'aurora_consent_v1';
export const CONSENT_EVENT = 'aurora:consentchange';

export function getConsent() {
  try {
    const value = window.localStorage.getItem(CONSENT_KEY);
    return value === 'all' || value === 'essential' ? value : null;
  } catch {
    return null;
  }
}

// Analytics runs unless the visitor explicitly chose "Essential only".
export function hasAnalyticsConsent() {
  return getConsent() !== 'essential';
}

export function setConsent(value) {
  if (value !== 'all' && value !== 'essential') return;
  try { window.localStorage.setItem(CONSENT_KEY, value); } catch {}
  window.dispatchEvent(new CustomEvent(CONSENT_EVENT, { detail: { consent: value } }));
}

const COPY = {
  en: {
    text: 'We use essential storage for sign-in and language preferences, plus lightweight analytics and performance checks to improve the site.',
    link: 'Disclaimer',
    essential: 'Essential only',
    accept: 'Accept all'
  },
  zh: {
    text: '本網站使用必要儲存空間以記住登入狀態及語言偏好，並使用輕量瀏覽與效能統計以改善體驗。',
    link: '免責聲明',
    essential: '僅限必要',
    accept: '全部接受'
  }
};

const lang = () => (localStorage.getItem('aurora_lang') === 'zh' ? 'zh' : 'en');

export function initConsentBanner() {
  if (getConsent() !== null) return;
  if (document.getElementById('aurora-consent-banner')) return;

  const style = document.createElement('style');
  style.textContent = `
    .aurora-consent {
      position: fixed; left: 50%; bottom: 20px; transform: translateX(-50%);
      z-index: 4500; width: min(680px, calc(100% - 32px));
      display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;
      padding: 14px 18px; border-radius: 16px;
      background: rgba(8, 22, 29, 0.96); border: 1px solid rgba(127, 233, 240, 0.35);
      box-shadow: 0 14px 40px rgba(0, 0, 0, 0.55);
      font-family: 'Manrope', sans-serif; color: #dff6f2; font-size: 0.84rem; line-height: 1.5;
    }
    .aurora-consent-text { flex: 1 1 300px; color: rgba(223, 246, 242, 0.88); }
    .aurora-consent-text a { color: #7fe9f0; text-underline-offset: 2px; margin-left: 6px; }
    .aurora-consent-actions { display: flex; gap: 8px; flex: none; }
    .aurora-consent-btn {
      font-family: inherit; font-size: 0.82rem; font-weight: 600; padding: 7px 14px;
      border-radius: 999px; cursor: pointer; color: #eafffb;
      border: 1px solid rgba(127, 233, 240, 0.38); background: transparent;
      transition: background-color .18s ease, border-color .18s ease;
    }
    .aurora-consent-btn:hover { background: rgba(127, 233, 240, 0.14); border-color: rgba(127, 233, 240, 0.8); }
    .aurora-consent-btn.primary { background: rgba(46, 230, 184, 0.2); border-color: rgba(46, 230, 184, 0.65); }
    @media (max-width: 768px) {
      .aurora-consent { bottom: 72px; }
    }
  `;
  document.head.appendChild(style);

  const banner = document.createElement('aside');
  banner.id = 'aurora-consent-banner';
  banner.className = 'aurora-consent';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Cookie and storage preferences');
  banner.innerHTML = `
    <div class="aurora-consent-text">
      <span data-consent-copy></span>
      <a href="/disclaimer.html" data-consent-link></a>
    </div>
    <div class="aurora-consent-actions">
      <button type="button" class="aurora-consent-btn" data-consent-choice="essential"></button>
      <button type="button" class="aurora-consent-btn primary" data-consent-choice="all"></button>
    </div>`;

  const renderCopy = () => {
    const t = COPY[lang()];
    banner.querySelector('[data-consent-copy]').textContent = t.text;
    banner.querySelector('[data-consent-link]').textContent = t.link;
    banner.querySelector('[data-consent-choice="essential"]').textContent = t.essential;
    banner.querySelector('[data-consent-choice="all"]').textContent = t.accept;
  };
  renderCopy();

  const onLang = () => renderCopy();
  window.addEventListener('aurora:langchange', onLang);

  banner.addEventListener('click', (event) => {
    const choice = event.target?.dataset?.consentChoice;
    if (!choice) return;
    setConsent(choice);
    window.removeEventListener('aurora:langchange', onLang);
    banner.remove();
  });

  document.body.appendChild(banner);
}
