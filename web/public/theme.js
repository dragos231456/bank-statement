// Apply the saved theme before first paint (a file, not an inline script, so the Content-Security-Policy can forbid inline scripts).
const t = localStorage.getItem('theme');
if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
