/*
 * Панель Quick Sync: сборка ссылки для нового устройства.
 *
 * Ссылка состоит из приглашения (его выдаёт сервер) и ключа хранилища,
 * который вводит владелец. Ключ остаётся в памяти вкладки (sessionStorage)
 * и уходит только в адресную строку ссылки после #, то есть на сервер не
 * отправляется.
 */

document.addEventListener("DOMContentLoaded", () => {
  const box = document.getElementById("invite-box");
  if (!box) return;

  const form = document.getElementById("invite-form");
  const keyInput = document.getElementById("vault-key");
  const result = document.getElementById("invite-result");
  const error = document.getElementById("invite-error");
  const vaultId = box.dataset.vaultId;
  const storageKey = "qs-key-" + vaultId;

  try {
    const saved = sessionStorage.getItem(storageKey);
    if (saved) keyInput.value = saved;
  } catch {
    // sessionStorage может быть недоступен — работаем без запоминания.
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    error.textContent = "";
    const key = keyInput.value.trim();

    if (key) {
      try {
        sessionStorage.setItem(storageKey, key);
      } catch {
        // не критично
      }
    }

    try {
      const response = await fetch(`/api/v1/vaults/${vaultId}/invites`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      });
      if (!response.ok) {
        let message = `HTTP ${response.status}`;
        try {
          const body = await response.json();
          if (body && body.error) message = body.error;
        } catch {
          // тело не JSON
        }
        throw new Error(message);
      }
      const data = await response.json();
      result.value = key ? `${data.url}#k=${key}` : data.url;
      result.hidden = false;
      result.focus();
      result.select();
    } catch (err) {
      error.textContent = err instanceof Error ? err.message : String(err);
    }
  });
});
