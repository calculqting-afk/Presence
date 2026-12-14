// Mirror the existing pending-request counts; never subscribe or read data here.
export function renderAdminNavigationBadge(document, view, count) {
  const badges = document?.querySelectorAll?.(`[data-admin-menu-count="${view}"]`) || [];
  for (const badge of badges) {
    badge.hidden = count === 0;
    badge.textContent = count > 99 ? '99+' : String(count);
    badge.setAttribute('aria-label', `${count} pending`);
  }
  const pending = Array.from(document?.querySelectorAll?.('[data-admin-menu-count]') || []).some(
    (badge) => !badge.hidden && !badge.closest('button')?.hidden
  );
  for (const badge of document?.querySelectorAll?.('[data-admin-more-pending]') || [])
    badge.hidden = !pending;
}
