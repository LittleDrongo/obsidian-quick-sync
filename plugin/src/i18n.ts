/** Локализация интерфейса: русский, английский, китайский (упрощённый). */
import { getLanguage, requireApiVersion } from "obsidian";

export type Lang = "ru" | "en" | "zh";

type Dict = Record<string, string>;

const ru: Dict = {
  "common.cancel": "Отмена",
  "common.confirm": "Подтвердить",
  "common.loading": "загрузка…",

  "command.syncNow": "Синхронизировать сейчас",
  "command.openPanel": "Открыть панель синхронизации",
  "ribbon.title": "Quick Sync: статус",

  "status.idle": "ожидание",
  "status.notPaired": "не подключено",
  "status.syncing": "синхронизация…",
  "status.error": "ошибка: {msg}",
  "status.synced": "синхронизировано {time}",
  "status.syncedFiles": "синхронизировано {time} · {count} файлов",

  "view.synced": "Синхронизировано",
  "view.error": "Ошибка синхронизации",
  "view.notPaired": "Не подключено",
  "view.ready": "Готово к первой синхронизации",
  "view.notPairedHint": "Вставьте ссылку из панели, чтобы начать",
  "view.readyHint": "Нажмите «Синхронизировать»",
  "view.sync": "Синхронизировать",
  "view.syncing": "Синхронизация…",
  "view.journal": "Журнал",
  "view.connect": "Связать с хранилищем",
  "view.connection": "Подключение",
  "view.cloud": "Облако",
  "view.server": "Сервер",
  "view.vault": "Хранилище",
  "view.device": "Устройство",
  "view.autoSync": "Автосинхронизация",
  "view.head": "Голова",
  "view.noCommits": "нет коммитов",
  "view.emptyHistory": "История пуста — первая синхронизация ещё не прошла",
  "view.lastCommit": "Последний коммит",
  "view.author": "Автор",
  "view.files": "Файлов",
  "view.type": "Тип",
  "view.merge": "объединение веток",
  "view.conflicts": "Конфликтов: {count}",

  "settings.notPaired": "Хранилище не подключено. Создайте его в панели Quick Sync, выпустите ссылку и вставьте её здесь.",
  "settings.pair": "Связать с хранилищем",
  "settings.server": "Сервер",
  "settings.vault": "Хранилище",
  "settings.device": "Устройство",
  "settings.lastSync": "Последняя синхронизация",
  "settings.neverSynced": "Синхронизация ещё не выполнялась",
  "settings.error": "Ошибка",
  "settings.syncNow": "Синхронизировать сейчас",
  "settings.syncNowDesc": "Полный цикл: проверить облако, слить изменения, загрузить новое.",
  "settings.sync": "Синхронизировать",
  "settings.journal": "Журнал",
  "settings.syncOnStart": "Синхронизировать при открытии Obsidian",
  "settings.syncOnStartDesc": "Проверять изменения сразу после запуска приложения.",
  "settings.poll": "Следить за изменениями на сервере",
  "settings.pollDesc": "Long-poll: забирать чужие правки через пару секунд после появления.",
  "settings.interval": "Синхронизировать каждые",
  "settings.intervalDesc": "Периодическая проверка: отправить свои правки и забрать чужие. 0 — выключено.",
  "settings.unitSeconds": "секунд",
  "settings.unitMinutes": "минут",
  "settings.unitHours": "часов",
  "settings.intervalUnit": "Единица",
  "settings.excludes": "Исключения",
  "settings.excludesDesc": "Пути или маски (*.tmp), по одному на строку. Служебная папка Obsidian не синхронизируется всегда.",
  "settings.excludesPlaceholder": "*.tmp\nАрхив/",
  "settings.share": "Ссылка для нового устройства",
  "settings.shareDesc": "Одноразовая ссылка с ключом: подключение без пароля.",
  "settings.shareButton": "Создать ссылку",
  "settings.unpair": "Отвязать устройство",
  "settings.unpairDesc": "Локальные заметки останутся на месте. Сервер перестанет принимать токен этого устройства.",
  "settings.unpairButton": "Отвязать",
  "settings.unpairConfirm": "Отвязать это устройство? Заметки не удалятся.",
  "settings.unpaired": "Quick Sync: устройство отвязано",
  "settings.language": "Язык",
  "settings.languageDesc": "Авто — как в Obsidian. Изменения применяются сразу.",
  "settings.langAuto": "Авто",
  "settings.langRu": "Русский",
  "settings.langEn": "English",
  "settings.langZh": "中文",

  "pair.title": "Подключение к хранилищу",
  "pair.desc": "Вставьте ссылку для нового устройства. Ключ лежит в самой ссылке и на сервер не отправляется.",
  "pair.linkPlaceholder": "https://sync.example.com/pair?v=…&t=…",
  "pair.devicePlaceholder": "Название устройства",
  "pair.deviceMobile": "Телефон",
  "pair.deviceMac": "Mac",
  "pair.devicePC": "Компьютер",
  "pair.submit": "Подключить",
  "pair.busy": "Подключаем…",
  "pair.checkingLink": "проверяем ссылку…",
  "pair.fetchingVault": "запрашиваем хранилище…",
  "pair.creatingKey": "создаём ключ хранилища…",
  "pair.pairing": "спариваем устройство…",
  "pair.errEmptyLink": "вставьте ссылку из панели Quick Sync",
  "pair.errBadLink": "ссылка не распознана",
  "pair.errNoParams": "в ссылке нет параметров v и t — скопируйте её целиком",
  "pair.connected": "Quick Sync: подключено к «{name}»",

  "pair.errBadKey": "ключ в ссылке повреждён",
  "pair.errLinkWithoutKey": "в этой ссылке нет ключа. Создайте ссылку в плагине на подключённом устройстве.",
  "pair.keyCreated": "Ключ хранилища создан на этом устройстве. Подключайте другие через «Ссылку для нового устройства».",

  "share.title": "Подключение нового устройства",
  "share.desc": "Вставьте эту ссылку в плагине на новом устройстве. Она одноразовая и содержит ключ: пароль не нужен.",
  "share.loading": "создаём ссылку…",
  "share.expires": "Ссылка одноразовая, действует до {time}",
  "share.error": "Не удалось создать ссылку: {msg}",
  "share.noKey": "на этом устройстве нет ключа хранилища",
  "share.done": "Готово",

  "recovery.copy": "Скопировать",
  "recovery.copied": "Фраза скопирована",

  "journal.title": "Журнал синхронизации",
  "journal.notPaired": "Хранилище не подключено.",
  "journal.empty": "Коммитов пока нет.",
  "journal.error": "Не удалось загрузить журнал: {msg}",
  "journal.files": "{count} файлов",
  "journal.conflicts": "конфликтов: {count}",
  "journal.merge": "объединение",

  "sync.noKey": "нет ключа хранилища, подключите заново",
  "sync.badBlob": "повреждённый блоб: хэш не совпал",
  "sync.badManifest": "некорректный манифест",
  "sync.conflictLabel": "конфликт",
  "sync.deviceFallback": "устройство",
  "api.headConflict": "голова хранилища изменилась",

  "notice.conflicts": "Quick Sync: конфликтов {count}. Рядом с файлами сохранены копии.",
  "notice.panelFailed": "Quick Sync: не удалось открыть панель",
  "interval.off": "выключено",
  "interval.every": "каждые {value} {unit}",
  "unit.shortSeconds": "с",
  "unit.shortMinutes": "мин",
  "unit.shortHours": "ч",
};

const en: Dict = {
  "common.cancel": "Cancel",
  "common.confirm": "Confirm",
  "common.loading": "loading…",

  "command.syncNow": "Sync now",
  "command.openPanel": "Open sync panel",
  "ribbon.title": "Quick Sync: status",

  "status.idle": "idle",
  "status.notPaired": "not connected",
  "status.syncing": "syncing…",
  "status.error": "error: {msg}",
  "status.synced": "synced {time}",
  "status.syncedFiles": "synced {time} · {count} files",

  "view.synced": "Synced",
  "view.error": "Sync error",
  "view.notPaired": "Not connected",
  "view.ready": "Ready for the first sync",
  "view.notPairedHint": "Paste the link from the panel to start",
  "view.readyHint": "Press “Sync”",
  "view.sync": "Sync",
  "view.syncing": "Syncing…",
  "view.journal": "History",
  "view.connect": "Connect to storage",
  "view.connection": "Connection",
  "view.cloud": "Cloud",
  "view.server": "Server",
  "view.vault": "Storage",
  "view.device": "Device",
  "view.autoSync": "Auto sync",
  "view.head": "Head",
  "view.noCommits": "no commits",
  "view.emptyHistory": "History is empty — the first sync has not run yet",
  "view.lastCommit": "Last commit",
  "view.author": "Author",
  "view.files": "Files",
  "view.type": "Type",
  "view.merge": "branch merge",
  "view.conflicts": "Conflicts: {count}",

  "settings.notPaired": "Storage is not connected. Create it in the Quick Sync panel, issue a link and paste it here.",
  "settings.pair": "Connect to storage",
  "settings.server": "Server",
  "settings.vault": "Storage",
  "settings.device": "Device",
  "settings.lastSync": "Last sync",
  "settings.neverSynced": "No sync has run yet",
  "settings.error": "Error",
  "settings.syncNow": "Sync now",
  "settings.syncNowDesc": "Full cycle: check the cloud, merge changes, upload new ones.",
  "settings.sync": "Sync",
  "settings.journal": "History",
  "settings.syncOnStart": "Sync when Obsidian starts",
  "settings.syncOnStartDesc": "Check for changes right after the app launches.",
  "settings.poll": "Watch server changes",
  "settings.pollDesc": "Long-poll: pick up other devices' edits a couple of seconds after they appear.",
  "settings.interval": "Sync every",
  "settings.intervalDesc": "Periodic check: upload your edits and pull others'. 0 disables it.",
  "settings.unitSeconds": "seconds",
  "settings.unitMinutes": "minutes",
  "settings.unitHours": "hours",
  "settings.intervalUnit": "Unit",
  "settings.excludes": "Exclusions",
  "settings.excludesDesc": "Paths or masks (*.tmp), one per line. The Obsidian config folder is always skipped.",
  "settings.excludesPlaceholder": "*.tmp\nArchive/",
  "settings.share": "New device link",
  "settings.shareDesc": "One-time link with the key: pairs without a password.",
  "settings.shareButton": "Create link",
  "settings.unpair": "Disconnect device",
  "settings.unpairDesc": "Local notes stay in place. The server stops accepting this device's token.",
  "settings.unpairButton": "Disconnect",
  "settings.unpairConfirm": "Disconnect this device? Notes will not be deleted.",
  "settings.unpaired": "Quick Sync: device disconnected",
  "settings.language": "Language",
  "settings.languageDesc": "Auto follows Obsidian. Changes apply immediately.",
  "settings.langAuto": "Auto",
  "settings.langRu": "Русский",
  "settings.langEn": "English",
  "settings.langZh": "中文",

  "pair.title": "Connect to storage",
  "pair.desc": "Paste a link for a new device. The key travels inside the link and never reaches the server.",
  "pair.linkPlaceholder": "https://sync.example.com/pair?v=…&t=…",
  "pair.devicePlaceholder": "Device name",
  "pair.deviceMobile": "Phone",
  "pair.deviceMac": "Mac",
  "pair.devicePC": "Computer",
  "pair.submit": "Connect",
  "pair.busy": "Connecting…",
  "pair.checkingLink": "checking the link…",
  "pair.fetchingVault": "fetching storage…",
  "pair.creatingKey": "creating the storage key…",
  "pair.pairing": "pairing the device…",
  "pair.errEmptyLink": "paste the link from the Quick Sync panel",
  "pair.errBadLink": "the link could not be parsed",
  "pair.errNoParams": "the link has no v and t parameters — copy it entirely",
  "pair.connected": "Quick Sync: connected to “{name}”",

  "pair.errBadKey": "the key in the link is damaged",
  "pair.errLinkWithoutKey": "this link has no key. Create a link in the plugin on a connected device.",
  "pair.keyCreated": "The storage key was created on this device. Add other devices with “New device link”.",

  "share.title": "Add a new device",
  "share.desc": "Paste this link into the plugin on the new device. It is one-time and contains the key: no password needed.",
  "share.loading": "creating the link…",
  "share.expires": "One-time link, valid until {time}",
  "share.error": "Could not create the link: {msg}",
  "share.noKey": "this device has no storage key",
  "share.done": "Done",

  "recovery.copy": "Copy",
  "recovery.copied": "Phrase copied",

  "journal.title": "Sync history",
  "journal.notPaired": "Storage is not connected.",
  "journal.empty": "No commits yet.",
  "journal.error": "Could not load the history: {msg}",
  "journal.files": "{count} files",
  "journal.conflicts": "conflicts: {count}",
  "journal.merge": "merge",

  "sync.noKey": "no storage key, please connect again",
  "sync.badBlob": "damaged blob: hash mismatch",
  "sync.badManifest": "invalid manifest",
  "sync.conflictLabel": "conflict",
  "sync.deviceFallback": "device",
  "api.headConflict": "storage head has changed",

  "notice.conflicts": "Quick Sync: {count} conflict(s). Copies were saved next to the files.",
  "notice.panelFailed": "Quick Sync: could not open the panel",
  "interval.off": "off",
  "interval.every": "every {value} {unit}",
  "unit.shortSeconds": "s",
  "unit.shortMinutes": "min",
  "unit.shortHours": "h",
};

const zh: Dict = {
  "common.cancel": "取消",
  "common.confirm": "确认",
  "common.loading": "加载中…",

  "command.syncNow": "立即同步",
  "command.openPanel": "打开同步面板",
  "ribbon.title": "Quick Sync：状态",

  "status.idle": "空闲",
  "status.notPaired": "未连接",
  "status.syncing": "同步中…",
  "status.error": "错误：{msg}",
  "status.synced": "{time} 已同步",
  "status.syncedFiles": "{time} 已同步 · {count} 个文件",

  "view.synced": "已同步",
  "view.error": "同步出错",
  "view.notPaired": "未连接",
  "view.ready": "等待首次同步",
  "view.notPairedHint": "粘贴面板中的链接以开始",
  "view.readyHint": "点击「同步」",
  "view.sync": "同步",
  "view.syncing": "同步中…",
  "view.journal": "历史",
  "view.connect": "连接仓库",
  "view.connection": "连接",
  "view.cloud": "云端",
  "view.server": "服务器",
  "view.vault": "仓库",
  "view.device": "设备",
  "view.autoSync": "自动同步",
  "view.head": "最新提交",
  "view.noCommits": "暂无提交",
  "view.emptyHistory": "历史为空——尚未进行首次同步",
  "view.lastCommit": "最近提交",
  "view.author": "作者",
  "view.files": "文件",
  "view.type": "类型",
  "view.merge": "分支合并",
  "view.conflicts": "冲突：{count}",

  "settings.notPaired": "仓库尚未连接。请在 Quick Sync 面板中创建仓库、生成链接，然后粘贴到这里。",
  "settings.pair": "连接仓库",
  "settings.server": "服务器",
  "settings.vault": "仓库",
  "settings.device": "设备",
  "settings.lastSync": "上次同步",
  "settings.neverSynced": "尚未进行同步",
  "settings.error": "错误",
  "settings.syncNow": "立即同步",
  "settings.syncNowDesc": "完整流程：检查云端、合并更改、上传新内容。",
  "settings.sync": "同步",
  "settings.journal": "历史",
  "settings.syncOnStart": "启动 Obsidian 时同步",
  "settings.syncOnStartDesc": "应用启动后立即检查更改。",
  "settings.poll": "监听服务器更改",
  "settings.pollDesc": "长轮询：其他设备修改后几秒内获取。",
  "settings.interval": "定时同步",
  "settings.intervalDesc": "周期性检查：上传自己的更改并获取他人的更改。0 表示关闭。",
  "settings.unitSeconds": "秒",
  "settings.unitMinutes": "分钟",
  "settings.unitHours": "小时",
  "settings.intervalUnit": "单位",
  "settings.excludes": "排除规则",
  "settings.excludesDesc": "路径或通配符（*.tmp），每行一个。Obsidian 配置目录始终不同步。",
  "settings.excludesPlaceholder": "*.tmp\nArchive/",
  "settings.share": "新设备链接",
  "settings.shareDesc": "含密钥的一次性链接：无需密码即可配对。",
  "settings.shareButton": "创建链接",
  "settings.unpair": "解除设备连接",
  "settings.unpairDesc": "本地笔记会保留。服务器将不再接受此设备的令牌。",
  "settings.unpairButton": "解除连接",
  "settings.unpairConfirm": "解除此设备的连接？笔记不会被删除。",
  "settings.unpaired": "Quick Sync：设备已解除连接",
  "settings.language": "语言",
  "settings.languageDesc": "自动跟随 Obsidian。修改立即生效。",
  "settings.langAuto": "自动",
  "settings.langRu": "Русский",
  "settings.langEn": "English",
  "settings.langZh": "中文",

  "pair.title": "连接仓库",
  "pair.desc": "粘贴新设备的链接。密钥就在链接中，不会发送到服务器。",
  "pair.linkPlaceholder": "https://sync.example.com/pair?v=…&t=…",
  "pair.devicePlaceholder": "设备名称",
  "pair.deviceMobile": "手机",
  "pair.deviceMac": "Mac",
  "pair.devicePC": "电脑",
  "pair.submit": "连接",
  "pair.busy": "正在连接…",
  "pair.checkingLink": "正在检查链接…",
  "pair.fetchingVault": "正在获取仓库…",
  "pair.creatingKey": "正在生成仓库密钥…",
  "pair.pairing": "正在配对此设备…",
  "pair.errEmptyLink": "请粘贴 Quick Sync 面板中的链接",
  "pair.errBadLink": "无法识别链接",
  "pair.errNoParams": "链接缺少 v 和 t 参数——请完整复制",
  "pair.connected": "Quick Sync：已连接到“{name}”",

  "pair.errBadKey": "链接中的密钥已损坏",
  "pair.errLinkWithoutKey": "此链接没有密钥。请在已连接的设备上的插件中创建链接。",
  "pair.keyCreated": "仓库密钥已创建在此设备上。使用「新设备链接」添加其他设备。",

  "share.title": "添加新设备",
  "share.desc": "在新设备的插件中粘贴此链接。链接一次性且包含密钥，无需密码。",
  "share.loading": "正在创建链接…",
  "share.expires": "一次性链接，有效期至 {time}",
  "share.error": "无法创建链接：{msg}",
  "share.noKey": "此设备没有仓库密钥",
  "share.done": "完成",

  "recovery.copy": "复制",
  "recovery.copied": "短语已复制",

  "journal.title": "同步历史",
  "journal.notPaired": "仓库尚未连接。",
  "journal.empty": "暂无提交。",
  "journal.error": "无法加载历史：{msg}",
  "journal.files": "{count} 个文件",
  "journal.conflicts": "冲突：{count}",
  "journal.merge": "合并",

  "sync.noKey": "缺少仓库密钥，请重新连接",
  "sync.badBlob": "数据块已损坏：哈希不匹配",
  "sync.badManifest": "清单文件无效",
  "sync.conflictLabel": "冲突",
  "sync.deviceFallback": "设备",
  "api.headConflict": "仓库最新提交已变化",

  "notice.conflicts": "Quick Sync：冲突 {count} 个，文件旁已保存副本。",
  "notice.panelFailed": "Quick Sync：无法打开面板",
  "interval.off": "已关闭",
  "interval.every": "每 {value} {unit}",
  "unit.shortSeconds": "秒",
  "unit.shortMinutes": "分钟",
  "unit.shortHours": "小时",
};

const dicts: Record<Lang, Dict> = { ru, en, zh };

let current: Lang = "ru";

/** Приводит произвольный код языка к поддерживаемому. */
export function normalizeLang(value: string): Lang {
  const lower = (value || "").toLowerCase();
  if (lower.startsWith("ru")) return "ru";
  if (lower.startsWith("zh")) return "zh";
  return "en";
}

/** Язык по настройке: "auto" — как в Obsidian. */
export function resolveLang(setting: string): Lang {
  if (setting && setting !== "auto") return normalizeLang(setting);
  // getLanguage появился в 1.8.7; на более старых сборках остаёмся на английском.
  if (!requireApiVersion("1.8.7")) return "en";
  try {
    return normalizeLang(getLanguage());
  } catch {
    return "ru";
  }
}

/** Переключить язык интерфейса. */
export function setLang(lang: Lang): void {
  current = lang;
}

/** Текущий язык. */
export function currentLang(): Lang {
  return current;
}

/** Перевод по ключу; {name} подставляется из params. */
export function t(key: string, params?: Record<string, string | number>): string {
  let value = dicts[current][key] ?? dicts.ru[key] ?? key;
  if (params) {
    for (const [name, replacement] of Object.entries(params)) {
      value = value.split(`{${name}}`).join(String(replacement));
    }
  }
  return value;
}
