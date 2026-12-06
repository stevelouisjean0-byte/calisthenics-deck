// Added to the app by the gated build: an Account link (sign out, delete
// account), which Apple and Google require inside an app with accounts.
(() => {
  if (document.getElementById('cd-account')) return;
  const a = document.createElement('a');
  a.id = 'cd-account';
  a.href = '/account';
  a.textContent = 'Account';
  a.setAttribute('style', [
    'position:fixed', 'top:calc(env(safe-area-inset-top,0px) + 10px)', 'right:12px', 'z-index:9999',
    'padding:8px 12px', 'border-radius:999px', 'background:rgba(20,22,27,.85)', 'color:#f3f1ec',
    'border:1px solid #30343d', 'font:600 13px system-ui,-apple-system,sans-serif', 'text-decoration:none',
  ].join(';'));
  document.body.appendChild(a);
})();
