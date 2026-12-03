/** Модалки подключения, ссылки для нового устройства, подтверждения и журнала. */
import { App, Modal, Notice, Platform } from "obsidian";
import { Api, ApiError } from "./api";
import { fromB64Url, randomBytes, toB64, toB64Url } from "./crypto";
import { t } from "./i18n";
import type QuickSyncPlugin from "./main";

interface PairLink {
  serverUrl: string;
  vaultId: string;
  invite: string;
  /** Мастер-ключ хранилища из фрагмента ссылки; на сервер не отправляется. */
  key?: Uint8Array;
}

/** Разбирает ссылку вида https://host/pair?v=…&t=…#k=… */
export function parsePairLink(raw: string): PairLink {
  const value = raw.trim();
  if (!value) throw new Error(t("pair.errEmptyLink"));
  const withScheme = value.includes("://") ? value : "https://" + value;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new Error(t("pair.errBadLink"));
  }
  const vaultId = url.searchParams.get("v");
  const invite = url.searchParams.get("t");
  if (!vaultId || !invite) {
    throw new Error(t("pair.errNoParams"));
  }

  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const rawKey = hash.get("k");
  let key: Uint8Array | undefined;
  if (rawKey) {
    try {
      key = fromB64Url(rawKey);
    } catch {
      throw new Error(t("pair.errBadKey"));
    }
    if (key.length !== 32) throw new Error(t("pair.errBadKey"));
  }

  return { serverUrl: url.origin, vaultId, invite, key };
}

function defaultDeviceName(): string {
  if (Platform.isMobile) return t("pair.deviceMobile");
  if (Platform.isMacOS) return t("pair.deviceMac");
  return t("pair.devicePC");
}

export class PairModal extends Modal {
  private linkEl!: HTMLInputElement;
  private deviceEl!: HTMLInputElement;
  private statusEl!: HTMLElement;
  private submitEl!: HTMLButtonElement;

  constructor(
    app: App,
    private readonly plugin: QuickSyncPlugin,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("pair.title") });
    contentEl.createEl("p", { text: t("pair.desc"), cls: "qs-muted" });

    this.linkEl = contentEl.createEl("input", {
      attr: {
        type: "text",
        placeholder: t("pair.linkPlaceholder"),
        spellcheck: "false",
      },
    });
    this.linkEl.addClass("qs-wide");

    this.deviceEl = contentEl.createEl("input", {
      attr: {
        type: "text",
        value: defaultDeviceName(),
        placeholder: t("pair.devicePlaceholder"),
      },
    });
    this.deviceEl.addClass("qs-wide");

    this.statusEl = contentEl.createDiv({ cls: "qs-status" });

    const buttons = contentEl.createDiv({ cls: "qs-buttons" });
    const cancel = buttons.createEl("button", { text: t("common.cancel") });
    cancel.addEventListener("click", () => this.close());
    this.submitEl = buttons.createEl("button", { text: t("pair.submit"), cls: "mod-cta" });
    this.submitEl.addEventListener("click", () => void this.connect());
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private setStatus(text: string, isError = false): void {
    this.statusEl.setText(text);
    this.statusEl.toggleClass("qs-error", isError);
  }

  private setBusy(busy: boolean): void {
    this.submitEl.setAttribute("disabled", String(busy));
    this.submitEl.setText(busy ? t("pair.busy") : t("pair.submit"));
  }

  private async connect(): Promise<void> {
    this.setBusy(true);
    this.setStatus(t("pair.checkingLink"));
    try {
      const link = parsePairLink(this.linkEl.value);
      const deviceName = this.deviceEl.value.trim() || defaultDeviceName();

      const api = new Api(link.serverUrl);
      this.setStatus(t("pair.fetchingVault"));
      const info = await api.publicVault(link.vaultId, link.invite);

      let master: Uint8Array;
      let createdKey = false;
      if (link.key) {
        master = link.key;
      } else if (!info.has_key) {
        // Первое устройство нового хранилища: ключ создаётся здесь и остаётся
        // только на устройствах. Сервер его не получает.
        this.setStatus(t("pair.creatingKey"));
        master = randomBytes(32);
        createdKey = true;
      } else {
        throw new Error(t("pair.errLinkWithoutKey"));
      }

      this.setStatus(t("pair.pairing"));
      const paired = await api.pair({
        invite: link.invite,
        device_name: deviceName,
        kdf: "",
        key_envelope: "",
      });

      const settings = this.plugin.settings;
      settings.serverUrl = link.serverUrl;
      settings.vaultId = paired.vault_id;
      settings.vaultName = paired.vault_name ?? info.name ?? "";
      settings.deviceId = paired.device_id;
      settings.deviceToken = paired.device_token;
      settings.deviceName = deviceName;
      settings.masterKey = toB64(master);
      settings.baseCommit = "";
      settings.baseManifest = null;
      settings.cache = {};
      settings.lastSync = 0;
      settings.lastError = "";
      await this.plugin.saveSettings();

      this.close();
      new Notice(t("pair.connected", { name: paired.vault_name ?? info.name }));
      if (createdKey) new Notice(t("pair.keyCreated"), 10000);
      this.plugin.notifyUI();
      void this.plugin.engine.run("pair");
      this.plugin.engine.startPolling();
      this.plugin.engine.applyInterval();
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : error instanceof Error
            ? error.message
            : String(error);
      this.setStatus(message, true);
    } finally {
      this.setBusy(false);
    }
  }
}

/** Одноразовая ссылка для нового устройства: ключ во фрагменте #. */
export class ShareModal extends Modal {
  constructor(
    app: App,
    private readonly plugin: QuickSyncPlugin,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("share.title") });
    contentEl.createEl("p", { text: t("share.desc"), cls: "qs-muted" });
    const status = contentEl.createDiv({ cls: "qs-status", text: t("share.loading") });
    void this.create(status);
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async create(status: HTMLElement): Promise<void> {
    try {
      const key = this.plugin.masterKeyBytes();
      if (!key) throw new Error(t("share.noKey"));

      const invite = await this.plugin.api().createInvite(this.plugin.settings.vaultId);
      const link = `${invite.url}#k=${toB64Url(key)}`;

      status.setText(
        t("share.expires", {
          time: new Date(invite.expires_at).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        }),
      );

      const input = this.contentEl.createEl("input", {
        attr: { type: "text", readonly: "true", spellcheck: "false" },
      });
      input.value = link;
      input.addClass("qs-wide");
      input.addEventListener("focus", () => input.select());

      const buttons = this.contentEl.createDiv({ cls: "qs-buttons" });
      const copy = buttons.createEl("button", { text: t("recovery.copy") });
      copy.addEventListener("click", () => {
        void navigator.clipboard.writeText(link).then(() => new Notice(t("recovery.copied")));
      });
      const done = buttons.createEl("button", { text: t("share.done"), cls: "mod-cta" });
      done.addEventListener("click", () => this.close());

      // Тот же ключ нужен веб-панели, чтобы создавать ссылки прямо там.
      this.contentEl.createEl("h4", { text: t("share.keyLabel") });
      this.contentEl.createEl("p", { text: t("share.keyHint"), cls: "qs-muted" });
      const keyInput = this.contentEl.createEl("input", {
        attr: { type: "text", readonly: "true", spellcheck: "false" },
      });
      keyInput.value = toB64Url(key);
      keyInput.addClass("qs-wide");
      keyInput.addEventListener("focus", () => keyInput.select());
      const keyButtons = this.contentEl.createDiv({ cls: "qs-buttons" });
      const copyKey = keyButtons.createEl("button", { text: t("share.copyKey") });
      copyKey.addEventListener("click", () => {
        void navigator.clipboard
          .writeText(toB64Url(key))
          .then(() => new Notice(t("recovery.copied")));
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      status.setText(t("share.error", { msg: message }));
      status.addClass("qs-error");
    }
  }
}

export class ConfirmModal extends Modal {
  constructor(
    app: App,
    private readonly message: string,
    private readonly onConfirm: () => void,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("p", { text: this.message });
    const buttons = contentEl.createDiv({ cls: "qs-buttons" });
    const cancel = buttons.createEl("button", { text: t("common.cancel") });
    cancel.addEventListener("click", () => this.close());
    const confirm = buttons.createEl("button", {
      text: t("common.confirm"),
      cls: "mod-warning",
    });
    confirm.addEventListener("click", () => {
      this.close();
      this.onConfirm();
    });
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

export class JournalModal extends Modal {
  private listEl!: HTMLElement;

  constructor(
    app: App,
    private readonly plugin: QuickSyncPlugin,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("journal.title") });
    this.listEl = contentEl.createDiv({ cls: "qs-journal" });
    this.listEl.setText(t("common.loading"));
    void this.load();
  }

  onClose(): void {
    this.contentEl.empty();
  }

  private async load(): Promise<void> {
    const settings = this.plugin.settings;
    if (!settings.deviceToken) {
      this.listEl.setText(t("journal.notPaired"));
      return;
    }
    try {
      const commits = await this.plugin.api().journal(settings.vaultId, 50);
      this.listEl.empty();
      if (commits.length === 0) {
        this.listEl.setText(t("journal.empty"));
        return;
      }
      for (const commit of commits) {
        const row = this.listEl.createDiv({ cls: "qs-commit" });
        const head = row.createDiv({ cls: "qs-commit-head" });
        const date = new Date(commit.created_at);
        head.createEl("b", { text: commit.device });
        head.createSpan({
          text: `${date.toLocaleDateString()} ${date.toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}`,
        });
        const stats = commit.stats ?? {};
        const parts = [
          t("journal.files", { count: stats.files ?? 0 }),
          `+${stats.added ?? 0}`,
          `~${stats.modified ?? 0}`,
          `−${stats.deleted ?? 0}`,
        ];
        if (stats.conflicts) parts.push(t("journal.conflicts", { count: stats.conflicts }));
        if (commit.parents.length > 1) parts.push(t("journal.merge"));
        row.createDiv({ cls: "qs-commit-stats", text: parts.join(" · ") });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.listEl.setText(t("journal.error", { msg: message }));
    }
  }
}
