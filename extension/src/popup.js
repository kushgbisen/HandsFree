import {
  DEFAULT_MODEL,
  listModels,
  modelWasMigrated,
  resolveModel,
  resolveProvider,
  validateKey,
} from './llm.js';
const KEY_HELP = {
  aistudio:
    'Free key — <a href="https://aistudio.google.com/app/apikey" target="_blank">aistudio.google.com/apikey →</a>',
  opencode:
    'Key from <a href="https://opencode.ai/console/go" target="_blank">opencode.ai/console/go →</a>',
};
/** OpenCode Go has no audio transcription → separate Gemini voice key. */
const TEXT_ONLY = new Set(['opencode']);
const VOICE_HINT = {
  aistudio: 'Voice ✓ — this key transcribes speech (Gemini).',
};
const STORAGE_KEYS = [
  'provider',
  'model',
  'apiKey',
  'aistudioKey',
  'opencodeKey',
  'AISTUDIO_API_KEY',
  'aistudioModel',
];
const providerSel = document.getElementById('provider');
const modelSelect = document.getElementById('model');
const modelHint = document.getElementById('modelHint');
const voiceNote = document.getElementById('voiceNote');
const keyHint = document.getElementById('keyHint');
const keyInput = document.getElementById('key');
const saveBtn = document.getElementById('save');
const testBtn = document.getElementById('test');
const statusEl = document.getElementById('status');
const badgeEl = document.getElementById('badge');
const badgeText = document.getElementById('badgeText');
const eyeBtn = document.getElementById('eye');
const modePill = document.getElementById('modePill');
const modeText = document.getElementById('modeText');
const voiceCard = document.getElementById('voiceCard');
const voiceInput = document.getElementById('voiceKey');
const voiceSaveBtn = document.getElementById('voiceSave');
const voiceTestBtn = document.getElementById('voiceTest');
const voiceStatus = document.getElementById('voiceStatus');
const voiceEyeBtn = document.getElementById('voiceEye');
/** Everything currently in storage — the source of truth for "is it saved?". */
let stored = {};
function maskKey(k) {
  if (k.length <= 8) return '•'.repeat(k.length);
  return k.slice(0, 6) + '•'.repeat(Math.min(8, k.length - 10)) + k.slice(-4);
}
/** The saved key that belongs to provider p — never another provider's key. */
function keyFor(p, data) {
  const explicit = data[`${p}Key`];
  if (explicit) return explicit;
  if (p === 'aistudio' && data.AISTUDIO_API_KEY) return data.AISTUDIO_API_KEY;
  // legacy single-key installs: the generic key belongs to whoever was active
  if (data.apiKey && (!data.provider || data.provider === p)) return data.apiKey;
  return '';
}
function voiceKeySaved(data) {
  return data.aistudioKey || data.AISTUDIO_API_KEY || '';
}
function setStatus(el, text, cls) {
  el.textContent = text;
  el.className = cls;
}
/** Header pill reflects the SAVED state of the selected provider, not the field. */
function updateModePill() {
  const p = providerSel.value;
  const smart = !!keyFor(p, stored);
  modePill.classList.toggle('smart', smart);
  modeText.textContent = smart ? 'Smart' : 'Basic';
}
function updateSavedUI() {
  const p = providerSel.value;
  const saved = keyFor(p, stored);
  if (saved) {
    badgeEl.classList.remove('none');
    badgeText.textContent = `✓ ${p} · ${maskKey(saved)}`;
  } else {
    badgeEl.classList.add('none');
  }
  updateModePill();
}
function refreshProviderHelp() {
  const p = providerSel.value;
  keyHint.innerHTML = KEY_HELP[p];
  keyInput.placeholder = p === 'aistudio' ? 'AIza…' : 'oc-…';
  const textOnly = TEXT_ONLY.has(p);
  voiceCard.hidden = !textOnly;
  voiceNote.hidden = textOnly;
  if (!textOnly) voiceNote.textContent = VOICE_HINT[p];
  if (textOnly) renderVoiceState();
}
function renderVoiceState() {
  const saved = voiceKeySaved(stored);
  voiceInput.placeholder = saved ? `Saved · ${maskKey(saved)}` : 'AIza…';
  if (saved) setStatus(voiceStatus, `Voice ready ✓ ${maskKey(saved)}`, 'ok');
  else setStatus(voiceStatus, '', '');
}
providerSel.addEventListener('change', () => {
  const p = providerSel.value;
  // the provider owns its own model list; the saved choice always stays selectable
  void loadModels(p, keyFor(p, stored), resolveModel(stored, p));
  // load the key that belongs to THIS provider (switching must not reuse another)
  keyInput.value = keyFor(p, stored);
  refreshProviderHelp();
  updateSavedUI();
  setStatus(statusEl, '', '');
  saveBtn.textContent = 'Save';
  saveBtn.classList.remove('saved');
});
async function refresh() {
  stored = await chrome.storage.local.get(STORAGE_KEYS);
  const p = resolveProvider(stored);
  providerSel.value = p;
  refreshProviderHelp();
  keyInput.value = keyFor(p, stored);
  void loadModels(p, keyFor(p, stored), resolveModel(stored, p));
  updateSavedUI();
  const removed = !!stored.provider && stored.provider !== p;
  if (removed) {
    const label = p === 'opencode' ? 'OpenCode' : 'Gemini';
    setStatus(statusEl, `Unsupported provider — using ${label} · hit Save`, 'err');
  } else if (modelWasMigrated(stored, p)) {
    setStatus(
      statusEl,
      `Saved model was too slow for live use — now ${DEFAULT_MODEL[p]} · hit Save to keep it`,
      'ok',
    );
  } else if (keyInput.value) {
    setStatus(statusEl, '', '');
  }
}
const EYE_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_OFF_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
function wireEye(btn, input) {
  btn.addEventListener('click', () => {
    input.type = input.type === 'password' ? 'text' : 'password';
    btn.innerHTML = input.type === 'password' ? EYE_SVG : EYE_OFF_SVG;
  });
}
wireEye(eyeBtn, keyInput);
wireEye(voiceEyeBtn, voiceInput);
// typing/pasting a key loads that provider's model list
keyInput.addEventListener('change', () => {
  void loadModels(providerSel.value, keyInput.value.trim(), modelSelect.value);
});
function readForm() {
  return {
    provider: providerSel.value,
    model: modelSelect.value.trim() || DEFAULT_MODEL[providerSel.value],
    key: keyInput.value.trim(),
  };
}
/** Fill the Model dropdown; the saved choice always stays selectable. */
function renderModels(models, current) {
  const p = providerSel.value;
  const wanted = current || models[0] || DEFAULT_MODEL[p];
  const names = models.includes(wanted) ? models : [wanted, ...models];
  modelSelect.innerHTML = '';
  for (const name of names) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    modelSelect.appendChild(option);
  }
  modelSelect.value = wanted;
}
let modelRequest = 0;
/**
 * Fetch the provider's model list for the dropdown. The saved/default model is
 * rendered first so the field is never empty, and a failed discovery keeps it
 * with an explanatory hint instead of blocking Save/Test.
 */
async function loadModels(provider, key, current) {
  const request = ++modelRequest;
  const wanted = current || DEFAULT_MODEL[provider];
  renderModels([DEFAULT_MODEL[provider]], wanted);
  if (!key) {
    modelHint.textContent = `Paste your ${provider === 'aistudio' ? 'Gemini' : 'OpenCode'} key to list its models`;
    return;
  }
  modelHint.textContent = 'Loading models…';
  try {
    const models = await listModels(provider, key);
    if (request !== modelRequest) return;
    renderModels(models, wanted);
    modelHint.textContent = `${models.length} models · fastest first`;
  } catch (error) {
    if (request !== modelRequest) return;
    renderModels([DEFAULT_MODEL[provider]], wanted);
    modelHint.textContent = `${error instanceof Error ? error.message : 'Model list unavailable'} · using ${wanted}`;
  }
}
/** Tell every open tab the key changed so the pill re-checks itself live. */
function notifyTabs() {
  try {
    const runtime = chrome.runtime;
    const p = runtime?.sendMessage?.({ type: 'configSaved' });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch {
    // no runtime (test harness) — nothing to notify
  }
}
saveBtn.addEventListener('click', async () => {
  const { provider, model, key } = readForm();
  if (!key) {
    setStatus(statusEl, 'Paste a key first', 'err');
    return;
  }
  const providerKeyField = `${provider}Key`;
  const values = {
    provider,
    model,
    apiKey: key,
    ...(provider === 'aistudio' ? { AISTUDIO_API_KEY: key, aistudioModel: model } : {}),
    [providerKeyField]: key,
    hfKeyOk: false, // force a fresh validity probe on next page load
  };
  await chrome.storage.local.set(values);
  Object.assign(stored, values);
  setStatus(statusEl, 'Saved ✓ — close and use the on-page pill', 'ok');
  badgeEl.classList.remove('none');
  badgeText.textContent = `✓ ${provider} · ${maskKey(key)}`;
  saveBtn.textContent = 'Saved ✓';
  saveBtn.classList.add('saved');
  updateModePill();
  notifyTabs();
  setTimeout(() => window.close(), 800);
});
/** Shared validity probe; OpenCode uses a tiny completion, never /models. */
testBtn.addEventListener('click', async () => {
  const { provider, model, key } = readForm();
  if (!key) {
    setStatus(statusEl, 'Paste a key first', 'err');
    return;
  }
  testBtn.disabled = true;
  setStatus(statusEl, 'Testing…', '');
  try {
    await validateKey({ provider, model, apiKey: key });
    setStatus(statusEl, 'Key works ✓ — hit Save', 'ok');
  } catch (e) {
    setStatus(statusEl, e instanceof Error ? e.message : 'Test failed', 'err');
  } finally {
    testBtn.disabled = false;
  }
});
keyInput.addEventListener('input', () => {
  saveBtn.textContent = 'Save';
  saveBtn.classList.remove('saved');
  setStatus(statusEl, '', '');
});
keyInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveBtn.click();
});
voiceSaveBtn.addEventListener('click', async () => {
  const key = voiceInput.value.trim();
  if (!key) {
    setStatus(voiceStatus, 'Paste a Gemini key first', 'err');
    return;
  }
  const values = { aistudioKey: key, AISTUDIO_API_KEY: key };
  if (!stored.aistudioModel) values.aistudioModel = DEFAULT_MODEL.aistudio;
  await chrome.storage.local.set(values);
  Object.assign(stored, values);
  voiceInput.value = '';
  renderVoiceState();
  setStatus(voiceStatus, `Voice ready ✓ ${maskKey(key)}`, 'ok');
  notifyTabs();
});
voiceTestBtn.addEventListener('click', async () => {
  const key = voiceInput.value.trim() || voiceKeySaved(stored);
  if (!key) {
    setStatus(voiceStatus, 'Paste a Gemini key first', 'err');
    return;
  }
  voiceTestBtn.disabled = true;
  setStatus(voiceStatus, 'Testing…', '');
  try {
    await validateKey({
      provider: 'aistudio',
      model: stored.aistudioModel || DEFAULT_MODEL.aistudio,
      apiKey: key,
    });
    setStatus(voiceStatus, 'Voice key works ✓', 'ok');
  } catch (e) {
    setStatus(voiceStatus, e instanceof Error ? e.message : 'Test failed', 'err');
  } finally {
    voiceTestBtn.disabled = false;
  }
});
voiceInput.addEventListener('input', () => setStatus(voiceStatus, '', ''));
voiceInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') voiceSaveBtn.click();
});
refresh();
