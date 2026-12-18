/** Shared accessible dialog queue for the admin console. */
export function initAdminDialogs() {
  let queue = Promise.resolve();

  function openDialog(options) {
    const run = () => new Promise((resolve) => {
      const overlay = document.getElementById('ui-dialog');
      const box = document.getElementById('ui-dlg-box');
      const okButton = document.getElementById('ui-dlg-ok');
      const cancelButton = document.getElementById('ui-dlg-cancel');
      const inputWrap = document.getElementById('ui-dlg-input-wrap');
      const input = document.getElementById('ui-dlg-input');
      const kind = options.kind || 'info';
      box.className = `dlg ${kind}`;
      document.getElementById('ui-dlg-title').textContent = options.title || '';
      document.getElementById('ui-dlg-msg').textContent = options.message || '';
      okButton.textContent = options.okText || 'OK';
      okButton.className = `btn ${kind === 'danger' ? 'btn-danger' : 'btn-publish'}`;
      cancelButton.textContent = options.cancelText || 'Cancel';
      cancelButton.classList.toggle('hidden', !options.showCancel);
      inputWrap.classList.toggle('hidden', !options.input);
      if (options.input) {
        input.value = options.defaultValue || '';
        input.placeholder = options.placeholder || '';
        input.type = options.inputType || 'text';
      }
      overlay.classList.remove('hidden');
      setTimeout(() => (options.input ? input : okButton).focus(), 30);

      function done(value) {
        overlay.classList.add('hidden');
        okButton.removeEventListener('click', onOk);
        cancelButton.removeEventListener('click', onCancel);
        overlay.removeEventListener('mousedown', onBackdrop);
        document.removeEventListener('keydown', onKey, true);
        resolve(value);
      }
      const onOk = () => done(options.input ? input.value : true);
      const onCancel = () => done(options.input ? null : false);
      const onBackdrop = event => { if (event.target === overlay) onCancel(); };
      const onKey = event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        } else if (event.key === 'Enter') {
          event.preventDefault();
          event.stopPropagation();
          onOk();
        }
      };
      okButton.addEventListener('click', onOk);
      cancelButton.addEventListener('click', onCancel);
      overlay.addEventListener('mousedown', onBackdrop);
      document.addEventListener('keydown', onKey, true);
    });
    queue = queue.then(run, run);
    return queue;
  }

  const uiAlert = (message, options = {}) => openDialog({ title: 'Notice', kind: 'info', okText: 'Got it', ...options, message });
  const uiError = (message, title = 'Something went wrong') => openDialog({ title, kind: 'error', okText: 'Close', message });
  const uiConfirm = (message, options = {}) => openDialog({ title: 'Are you sure?', kind: 'danger', showCancel: true, okText: 'Confirm', ...options, message });
  const uiPrompt = (message, options = {}) => openDialog({ title: 'Enter a value', kind: 'prompt', showCancel: true, input: true, okText: 'Save', ...options, message });

  return { openDialog, uiAlert, uiError, uiConfirm, uiPrompt };
}
