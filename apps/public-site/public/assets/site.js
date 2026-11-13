const config = window.REEKNEE_PUBLIC_CONFIG ?? {};
const email = typeof config.supportEmail === 'string' && /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(config.supportEmail) ? config.supportEmail : null;
document.querySelectorAll('[data-support]').forEach(element => {
  if (email) {
    const link = document.createElement('a'); link.href = `mailto:${email}`; link.textContent = email;
    element.replaceChildren(link);
  }
});
document.querySelectorAll('[data-operator]').forEach(element => {
  if (typeof config.operatorName === 'string' && config.operatorName.trim()) element.textContent = config.operatorName;
});
document.querySelectorAll('[data-effective-date]').forEach(element => {
  if (typeof config.privacyEffectiveDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(config.privacyEffectiveDate)) element.textContent = config.privacyEffectiveDate;
});
document.querySelectorAll('[data-app-link]').forEach(element => {
  try { const url = new URL(config.appUrl); if (url.protocol === 'https:' && !url.username && !url.password) { element.href = url.href; element.hidden = false; } } catch { /* An unset app link is hidden. */ }
});
