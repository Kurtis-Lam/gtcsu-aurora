const NOTICE_KEY = 'aurora_storage_notice_v1';

export function hasAcknowledgedNotice() {
  try {
    return window.localStorage.getItem(NOTICE_KEY) === '1';
  } catch {
    return false;
  }
}

export function acknowledgeNotice() {
  try { window.localStorage.setItem(NOTICE_KEY, '1'); } catch {}
}

const COPY = {
  en: {
    text: 'This website uses essential storage for sign-in and language preferences, along with site analytics and performance checks required by the Student Union.',
    link: 'Disclaimer',
    ok: 'Got it'
  },
  zh: {
    text: '本網站使用必要儲存空間以記住登入狀態及語言偏好，並啟用學生會所需的瀏覽與效能統計。',
    link: '免責聲明',
    ok: '明白了'
  }
};

const lang = () => (localStorage.getItem('aurora_lang') === 'zh' ? 'zh' : 'en');

export function initConsentBanner() {
  if (hasAcknowledgedNotice()) return;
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
      font-family: inherit; font-size: 0.82rem; font-weight: 600; padding: 7px 16px;
      border-radius: 999px; cursor: pointer; color: #eafffb;
      border: 1px solid rgba(46, 230, 184, 0.65); background: rgba(46, 230, 184, 0.2);
      transition: background-color .18s ease, border-color .18s ease;
    }
    .aurora-consent-btn:hover { background: rgba(46, 230, 184, 0.3); border-color: rgba(46, 230, 184, 0.9); }
    @media (max-width: 768px) {
      .aurora-consent { bottom: 72px; }
    }
  `;
  document.head.appendChild(style);

  const banner = document.createElement('aside');
  banner.id = 'aurora-consent-banner';
  banner.className = 'aurora-consent';
  banner.setAttribute('role', 'region');
  banner.setAttribute('aria-label', 'Site storage and analytics notice');
  banner.innerHTML = `
    <div class="aurora-consent-text">
      <span data-consent-copy></span>
      <a href="/disclaimer.html" data-consent-link></a>
    </div>
    <div class="aurora-consent-actions">
      <button type="button" class="aurora-consent-btn" data-consent-ok></button>
    </div>`;

  const renderCopy = () => {
    const t = COPY[lang()];
    banner.querySelector('[data-consent-copy]').textContent = t.text;
    banner.querySelector('[data-consent-link]').textContent = t.link;
    banner.querySelector('[data-consent-ok]').textContent = t.ok;
  };
  renderCopy();

  const onLang = () => renderCopy();
  window.addEventListener('aurora:langchange', onLang);

  banner.querySelector('[data-consent-ok]').addEventListener('click', () => {
    acknowledgeNotice();
    window.removeEventListener('aurora:langchange', onLang);
    banner.remove();
  });

  document.body.appendChild(banner);
}
