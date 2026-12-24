const analytics = {
  key: 'abl-analytics-consent', event: 'abl:analytics-consent',
  fallbackChoice: null, pendingWithdrawal: false,
};
const marketing = {
  key: 'abl-marketing-consent', event: 'abl:marketing-consent',
  fallbackChoice: null, pendingWithdrawal: false,
};
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

let mountedRoot = null;
let mountedMode = null;
let mountedVersion = null;
let mountedMarketing = null;
let mountedMarketingVersion = null;
let opener = null;
let listenersInstalled = false;

function configuration() {
  if (typeof document === 'undefined') return null;
  const roots = document.querySelectorAll('[data-abl-consent]');
  if (roots.length !== 1) return null;

  const root = roots[0];
  const { ablConsentMode: mode, ablConsentVersion: version } = root.dataset;
  const enabled = (mode === 'opt-in' || mode === 'notice') && versionPattern.test(version ?? '');
  return { root, mode, version: enabled ? version : null, purpose: analytics };
}

function marketingConfiguration(config) {
  const root = config?.root.querySelector('[data-abl-marketing]');
  const version = root?.dataset.ablConsentVersion;
  return versionPattern.test(version ?? '') ? { root, mode: 'opt-in', version, purpose: marketing } : null;
}

function grantValue(config) {
  return `accepted:${config.mode}:${config.version}`;
}

function parseChoice(value, config) {
  if (value === declineValue(config)) return 'declined';
  return value === grantValue(config) ? 'accepted' : null;
}

function declineValue(config) {
  return config.purpose === marketing ? `declined:${config.version}` : 'declined';
}

function storedChoice(config) {
  try {
    const storage = window.localStorage;
    const { key } = config.purpose;
    let choice = parseChoice(storage.getItem(key), config);
    if (choice === 'accepted' || (choice === null && config.mode === 'notice')) {
      storage.removeItem(`${key}-storage-check`);
      choice = parseChoice(storage.getItem(key), config);
    }
    return { choice, available: true };
  } catch {
    return { choice: null, available: false };
  }
}

function saveChoice(choice, config) {
  try {
    const storage = window.localStorage;
    const { key } = config.purpose;
    const value = choice === 'accepted' ? grantValue(config) : declineValue(config);
    if (choice === 'accepted') storage.removeItem(`${key}-storage-check`);
    storage.setItem(key, value);
    return storage.getItem(key) === value;
  } catch {
    return false;
  }
}

function isGrant(value) {
  return value === 'accepted' || value?.startsWith('accepted:');
}

function dispatchChange(purpose) {
  const granted = purpose === marketing ? marketingAllowed() : analyticsAllowed();
  window.dispatchEvent(new CustomEvent(purpose.event, { detail: { granted } }));
}

export function getConsentChoice() {
  return getChoice(configuration());
}

function getChoice(config) {
  if (!config?.version) return null;
  return config.purpose.fallbackChoice ?? storedChoice(config).choice;
}

export function analyticsAllowed() {
  return allowed(configuration());
}

export function marketingAllowed() {
  return allowed(marketingConfiguration(configuration()));
}

function allowed(config) {
  if (!config?.version) return false;
  const { purpose } = config;

  if (purpose.pendingWithdrawal) {
    if (!saveChoice('declined', config)) return false;
    purpose.pendingWithdrawal = false;
    purpose.fallbackChoice = null;
  }

  if (purpose.fallbackChoice !== null) return false;
  const { choice, available } = storedChoice(config);
  return available && (choice === 'accepted' || (config.mode === 'notice' && choice !== 'declined'));
}

export function setConsentChoice(choice) {
  return setChoice(configuration(), choice);
}

function setChoice(config, choice) {
  if (!config?.version || (choice !== 'accepted' && choice !== 'declined')) return false;
  const { purpose } = config;

  let saved = saveChoice(choice, config);
  let grantCleared = false;
  if (!saved && choice === 'declined' && config.mode === 'opt-in') {
    try {
      const storage = window.localStorage;
      if (isGrant(storage.getItem(purpose.key))) storage.removeItem(purpose.key);
      const current = storage.getItem(purpose.key);
      grantCleared = !isGrant(current);
      saved = current === declineValue(config);
    } catch {}
  }

  purpose.pendingWithdrawal = !saved && !grantCleared && (choice === 'declined' || purpose.pendingWithdrawal);
  purpose.fallbackChoice = saved ? null : 'declined';
  dispatchChange(purpose);
  return saved || (choice === 'declined' && purpose.fallbackChoice === null);
}

function syncStorage(event) {
  for (const purpose of [analytics, marketing]) {
    if (event.key !== purpose.key && event.key !== null) continue;
    try {
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      if (!purpose.pendingWithdrawal) purpose.fallbackChoice = null;
    } catch {}
    if (purpose === analytics || mountedMarketing || marketingConfiguration(configuration())) dispatchChange(purpose);
  }
}

function render(config) {
  if (!config?.version) return;
  const { root } = config;
  const { dataset } = root;
  const status = root.querySelector('[data-abl-consent-status]');
  const title = root.querySelector('[data-abl-consent-title]');
  const accept = root.querySelector('[data-abl-consent-accept]');
  const decline = root.querySelector('[data-abl-consent-decline]');
  if (status) status.textContent = '';
  if (!accept || !decline) return;

  const granted = allowed(config);
  const declined = getChoice(config) === 'declined';
  const titleText = granted ? dataset.ablConsentAllowedTitle
    : declined ? dataset.ablConsentDeclinedTitle : dataset.ablConsentInitialTitle;
  const acceptText = granted ? dataset.ablConsentKeepAllowedLabel : dataset.ablConsentAcceptLabel;
  const declineText = granted ? dataset.ablConsentWithdrawLabel
    : declined ? dataset.ablConsentKeepOffLabel : dataset.ablConsentDeclineLabel;
  if (title && titleText !== undefined) title.textContent = titleText;
  if (acceptText !== undefined) accept.textContent = acceptText;
  if (declineText !== undefined) decline.textContent = declineText;
}

function close(root, restoreFocus = true) {
  const focusWasInside = root.contains(document.activeElement);
  root.hidden = true;
  if (restoreFocus) {
    if (opener?.isConnected) {
      opener.focus();
    } else if (focusWasInside) {
      const main = document.querySelector('main');
      if (main) {
        if (!main.hasAttribute('tabindex')) main.tabIndex = -1;
        main.focus({ preventScroll: true });
      }
    }
  }
  opener = null;
}

function undecided(...choices) {
  return choices.find((item) => item?.version && getChoice(item) === null);
}

function choose(root, selected, choice, other) {
  const keepGrant = choice === 'accepted' && allowed(selected) && getChoice(selected) === 'accepted';
  if (keepGrant || setChoice(selected, choice)) {
    if (undecided(other)) other.root.querySelector('h3')?.focus();
    else close(root);
    return;
  }

  const status = selected.root.querySelector('[data-abl-consent-status]');
  if (status) status.textContent = selected.root.dataset.ablConsentStorageError ?? '';
}

function handleClick(event) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const config = configuration();
  if (!config || !(event.target instanceof Element)) return;
  const { root } = config;
  const marketingConfig = marketingConfiguration(config);
  const trigger = event.target.closest('[data-abl-consent-open]');
  if (root.id && trigger?.getAttribute('href') === `#${root.id}`) {
    event.preventDefault();
    opener = trigger;
    render(config);
    render(marketingConfig);
    root.hidden = false;
    const choice = undecided(config, marketingConfig) ?? (config.version ? config : marketingConfig);
    const focusTarget = choice?.root.querySelector('[data-abl-consent-accept]') ?? root.querySelector('[data-abl-consent-close]');
    focusTarget?.focus();
    return;
  }

  if (root.hidden) return;
  if (!root.contains(event.target)) {
    close(root, false);
    return;
  }

  if (event.target.closest('[data-abl-consent-close]')) {
    close(root);
    return;
  }
  const inMarketing = event.target.closest('[data-abl-marketing]');
  const selected = inMarketing ? marketingConfig : config;
  const other = inMarketing ? config : marketingConfig;
  if (!selected?.version) return;
  if (event.target.closest('[data-abl-consent-accept]')) choose(root, selected, 'accepted', other);
  if (event.target.closest('[data-abl-consent-decline]')) choose(root, selected, 'declined', other);
}

function handleKeydown(event) {
  const root = configuration()?.root;
  if (!root || root.hidden || !root.contains(document.activeElement)) return;
  if (event.repeat && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    close(root);
  }
}

export function initConsent() {
  if (typeof document === 'undefined') return;
  if (!listenersInstalled) {
    document.addEventListener('click', handleClick);
    document.addEventListener('keydown', handleKeydown);
    window.addEventListener('storage', syncStorage);
    window.addEventListener(analytics.event, () => render(configuration()));
    window.addEventListener(marketing.event, () => render(marketingConfiguration(configuration())));
    listenersInstalled = true;
  }

  const config = configuration();
  const root = config?.root ?? null;
  const mode = config?.mode ?? null;
  const version = config?.version ?? null;
  const marketingConfig = marketingConfiguration(config);
  const marketingRoot = marketingConfig?.root ?? null;
  const marketingVersion = marketingConfig?.version ?? null;
  const analyticsChanged = root !== mountedRoot || mode !== mountedMode || version !== mountedVersion;
  const marketingChanged = marketingRoot !== mountedMarketing || marketingVersion !== mountedMarketingVersion;
  if (!analyticsChanged && !marketingChanged) return;
  const hadRoot = mountedRoot !== null;
  const hadMarketing = mountedMarketing !== null;
  if (mountedRoot && mountedRoot !== root) close(mountedRoot, false);
  mountedRoot = root;
  mountedMode = mode;
  mountedVersion = version;
  mountedMarketing = marketingRoot;
  mountedMarketingVersion = marketingVersion;

  render(config);
  render(marketingConfig);
  if (root) root.hidden = !undecided(config, marketingConfig);
  if (analyticsChanged && (hadRoot || version)) dispatchChange(analytics);
  if (marketingChanged && (hadMarketing || marketingConfig)) dispatchChange(marketing);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initConsent, { once: true });
  } else {
    initConsent();
  }
}
