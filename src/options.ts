import { debugLoggingKey, readDebugLogging } from './common/settings';

async function setupOptions() {
  const checkbox = document.querySelector<HTMLInputElement>('#debug-logging');
  const status = document.querySelector('[role="status"]');
  if (!checkbox || !status) return;

  try {
    checkbox.checked = await readDebugLogging();
  } catch {
    status.textContent = 'Could not load options. Reload this page to retry.';
    return;
  }

  checkbox.disabled = false;
  checkbox.addEventListener('change', async () => {
    const checked = checkbox.checked;
    checkbox.disabled = true;
    status.textContent = '';
    try {
      await chrome.storage.local.set({ [debugLoggingKey]: checked });
      status.textContent = 'Saved.';
    } catch {
      checkbox.checked = !checked;
      status.textContent = 'Could not save. Try again.';
    } finally {
      checkbox.disabled = false;
    }
  });
}

void setupOptions();
