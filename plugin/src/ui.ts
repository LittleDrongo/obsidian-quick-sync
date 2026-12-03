/** Модалки подключения, фразы восстановления и журнала. */
import { App, Modal, Notice, Platform } from "obsidian";
import { generateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { Api, ApiError } from "./api";
import {
  defaultKdf,
  deriveKek,
  normalizeMnemonic,
  parseKdf,
  randomBytes,
  toB64,
  unwrapMaster,
  wrapMaster,
} from "./crypto";
import { t } from "./i18n";
import type QuickSyncPlugin from "./main";
import type { Envelope } from "./types";

interface PairLink {
  serverUrl: string;
  vaultId: string;
  invite: string;
}

/** Разбирает ссылку вида https://host/pair?v=…&t=… */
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
  return { serverUrl: url.origin, vaultId, invite };
}

function defaultDeviceName(): string {
  if (Platform.isMobile) return t("pair.deviceMobile");
  if (Platform.isMacOS) return t("pair.deviceMac");
  return t("pair.devicePC");
}

export class PairModal extends Modal {
  private linkEl!: HTMLInputElement;
  private passwordEl!: HTMLInputElement;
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

    this.passwordEl = contentEl.createEl("input", {
      attr: {
        type: "password",
        placeholder: t("pair.passwordPlaceholder"),
        autocomplete: "new-password",
      },
    });
    this.passwordEl.addClass("qs-wide");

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
      const password = this.passwordEl.value;
      if (password.length < 8) throw new Error(t("pair.errShortPassword"));
      const deviceName = this.deviceEl.value.trim() || defaultDeviceName();

      const api = new Api(link.serverUrl);
      this.setStatus(t("pair.fetchingVault"));
      const info = await api.publicVault(link.vaultId, link.invite);
      const existing = await api.publicKey(link.vaultId, link.invite);

      let master: Uint8Array;
      let recovery: string | null = null;
      let payload: {
        invite: string;
        device_name: string;
        kdf: string;
        key_envelope: string;
        recovery_envelope?: string;
      };

      if (existing) {
        this.setStatus(t("pair.checkingPassword"));
        const kdf = parseKdf(existing.kdf);
        const kek = await deriveKek(password, kdf);
        let envelope: Envelope;
        try {
          envelope = JSON.parse(existing.key_envelope) as Envelope;
        } catch {
          throw new Error(t("pair.errBadEnvelope"));
        }
        try {
          master = unwrapMaster(envelope, kek);
        } catch {
          throw new Error(t("pair.errWrongPassword"));
        }
        payload = {
          invite: link.invite,
          device_name: deviceName,
          kdf: "",
          key_envelope: "",
        };
      } else {
        this.setStatus(t("pair.creatingKey"));
        const kdf = defaultKdf();
        const kek = await deriveKek(password, kdf);
        master = randomBytes(32);
        const envelope = wrapMaster(master, kek);

        recovery = generateMnemonic(wordlist, 256);
        const recoveryKdf = defaultKdf();
        const recoveryKek = await deriveKek(normalizeMnemonic(recovery), recoveryKdf);
        const recoveryEnvelope = wrapMaster(master, recoveryKek, true);

        payload = {
          invite: link.invite,
          device_name: deviceName,
          kdf: JSON.stringify(kdf),
          key_envelope: JSON.stringify(envelope),
          recovery_envelope: JSON.stringify({ ...recoveryEnvelope, kdf: recoveryKdf }),
        };
      }

      this.setStatus(t("pair.pairing"));
      const paired = await api.pair(payload);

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
      this.plugin.notifyUI();
      if (recovery) new RecoveryModal(this.app, recovery).open();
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

export class RecoveryModal extends Modal {
  constructor(
    app: App,
    private readonly mnemonic: string,
  ) {
    super(app);
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.createEl("h2", { text: t("recovery.title") });
    contentEl.createEl("p", { text: t("recovery.desc"), cls: "qs-muted" });
    const grid = contentEl.createDiv({ cls: "qs-words" });
    this.mnemonic.split(" ").forEach((word, index) => {
      const cell = grid.createSpan({ cls: "qs-word" });
      cell.createEl("b", { text: String(index + 1) });
      cell.createSpan({ text: word });
    });

    const buttons = contentEl.createDiv({ cls: "qs-buttons" });
    const copy = buttons.createEl("button", { text: t("recovery.copy") });
    copy.addEventListener("click", () => {
      void navigator.clipboard.writeText(this.mnemonic).then(() => new Notice(t("recovery.copied")));
    });
    const done = buttons.createEl("button", { text: t("recovery.done"), cls: "mod-cta" });
    done.addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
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
