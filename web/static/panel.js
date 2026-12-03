/*
 * Даты в панели показываем в локали и часовом поясе устройства, а не сервера.
 * Сервер отдаёт ISO в атрибуте datetime, здесь только форматирование.
 */

document.addEventListener("DOMContentLoaded", () => {
  const locale = navigator.language || undefined;
  const dateOnly = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  const withTime = new Intl.DateTimeFormat(locale, {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  for (const element of document.querySelectorAll("time[data-format]")) {
    const value = new Date(element.getAttribute("datetime") || "");
    if (Number.isNaN(value.getTime()) || value.getFullYear() < 2000) continue;
    element.textContent =
      element.dataset.format === "date" ? dateOnly.format(value) : withTime.format(value);
  }
});
