// Presentation only: never disables a control, changes its label, retries work or reads data.
const pending = new WeakMap();

export function beginButtonProgress(button) {
  if (!button?.classList?.add || !button.setAttribute) return () => {};
  let state = pending.get(button);
  if (!state) {
    if (button.getAttribute?.('aria-busy') === 'true') return () => {};
    state = { depth: 0, busy: button.getAttribute?.('aria-busy') };
    pending.set(button, state);
    button.classList.add('button-operation-pending');
    button.setAttribute('aria-busy', 'true');
  }
  state.depth++;
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    if (--state.depth) return;
    pending.delete(button);
    button.classList.remove('button-operation-pending');
    if (state.busy == null) button.removeAttribute?.('aria-busy');
    else button.setAttribute('aria-busy', state.busy);
  };
}

export function withButtonProgress(resolveButton, operation) {
  // Invoke immediately so preventDefault, validation and existing busy guards keep their order.
  const result = operation();
  if (!result || typeof result.then !== 'function') return result;
  let buttons;
  try {
    buttons = resolveButton();
  } catch {
    // A dialog may already be removed or a permission guard may have returned early.
  }
  const finish = (Array.isArray(buttons) ? buttons : [buttons]).map(beginButtonProgress);
  return Promise.resolve(result).finally(() => finish.forEach((end) => end()));
}
