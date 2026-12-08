import { DEFAULT_EDITOR, editorChoice, editorLink } from "./overlay/editorLinks";
import { DEFAULT_CHANGE_REQUESTS_FOLDER, noteName, noteText } from "./overlay/changeRequest";
import { OwnWrites } from "./overlay/ownWrites";
import { App, Notice, Plugin, TFile, apiVersion, normalizePath, type Events } from "obsidian";
import { diagnoseRender } from "./render/diagnose";
import { createRenderHost, renderFile, RenderedNote } from "./render/renderNote";
import { findStaticHazards, probeHtml, ProbeResult } from "./render/probe";
import { probeStylesheets } from "./render/cssProbe";
import { waitForDataviewIndex } from "./render/settle";
import { countInvalidNesting } from "./publish/normalize";
import {
  buildSite,
  BuildResult,
  SiteConfig,
  isScopeChosen,
  selectNotes,
  siteLinkTargets,
} from "./publish/buildSite";
import {
  SourceLinkSettings,
  resolveSourceUrl,
} from "./publish/sourceLink";
import { formatBytes } from "./publish/drift";
import { pruneStale } from "./publish/prune";
import { DEFAULT_THEME } from "./publish/themes";
import { normalizeCustomCssPath } from "./publish/customCss";
import {
  MAIN_PUBLISH,
  MANIFEST_PATH,
  manifestOwner,
  diffAgainstManifest,
  parseManifest,
  type Manifest,
} from "./publish/incremental";
import {
  TokenState,
  describeStorage,
  describeTokenState,
  protectToken,
  revealToken,
  storageMode,
  tokenForStorage,
} from "./platform/secrets";
import { openExternal } from "./platform/openExternal";
import {
  TERMINUS_READY_EVENT,
  notePathForPreview,
  openInTerminus,
  previewPathOf,
  registerWithTerminus,
  terminusBrowserAvailable,
} from "./platform/terminus";
import { AutoRunMode, VaultPublisherSettingsTab } from "./ui/settingsTab";
import {
  ReviewImportError,
  parseExport,
  reviewNote,
  reviewNoteName,
  splitReviewInputs,
} from "./overlay/importReview";
import { lockSite } from "./publish/lockSite";
import { RETIRED_SERVICE_WORKER, SERVICE_WORKER_PATH } from "./publish/serviceWorker";
import {
  PAGE_MAP_FILE,
  buildPageMap,
  parsePageMap,
  resolveToNotes,
} from "./overlay/pageMap";
import {
  OVERLAY_SCHEMA_VERSION,
  OverlayComment,
  OverlayExport,
  OverlayExternalIssue,
} from "./overlay/types";
import {
  SharedConfig,
  SharedIssue,
  applyShared,
  commentFromIssue,
  githubWebFor,
  normalizeSigninUrl,
} from "./overlay/shared";
import {
  EditStore,
  RelayOutcome,
  ReviewServer,
  ReviewServerAddress,
  ReviewStore,
} from "./overlay/server";
import {
  DEFAULT_JIRA_ISSUE_TYPE,
  DEFAULT_RELAY_LABELS,
  IssueContext,
  IssueDraft,
  IssueRef,
  IssueState,
  JIRA_CREDENTIAL_NAME,
  JiraAuth,
  RelayProvider,
  RelayTarget,
  SyncResults,
  TRACKER_NAME,
  applyExternals,
  applySync,
  asanaState,
  closableComments,
  externalFor,
  filedComments,
  githubState,
  issueDraft,
  issueKey,
  issueRef,
  jiraDescription,
  jiraSite,
  jiraState,
  pendingComments,
  resolveTarget,
  withdrawnIssues,
  toMarkdown,
  toText,
} from "./overlay/relay";
import { AsanaClient } from "./tracker/asana";
import { JiraClient } from "./tracker/jira";
import { FiledIssue, TrackerError } from "./tracker/request";
import {
  findLegacyFolder,
  hasStoredSettings,
  migrateLegacySettings,
} from "./platform/migrate";
import {
  probeBackgroundThrottling,
  suspendBackgroundThrottling,
} from "./platform/backgroundThrottling";
import {
  GITHUB_COM_API,
  GitHubClient,
  BranchMovedError,
  FolderTakenError,
  GitHubError,
  type PagesInfo,
  type PublishFile,
  type RepoInfo,
} from "./github/client";
import { callMethod, prop } from "./platform/dynamic";
import { parseExcludeFolders } from "./publish/excludeFolders";
import { wholeFolderUrl } from "./publish/wholeFolders";
import {
  baseHref,
  baseHrefHazard,
  isHtmlFilePath,
  reservedPathReason,
} from "./publish/htmlFiles";
import { inArea, normalizeArea } from "./github/treePlan";
import { dropRootOnlyFiles } from "./publish/siteFolder";
import { confirmRemoveOldCopy, confirmTakeover } from "./ui/confirmTakeover";
import {
  concernsFolder,
  isOwnManifest,
  nestedSites,
  ownerIdFor,
  parseExtraPublishes,
  siteLinks,
  sitesToPublish,
  urlBetweenSites,
  type ExtraPublish,
  type SiteSpec,
} from "./publish/extraPublish";
import { registerCaptureView } from "./render/basesCaptureView";
import { WhatsNewModal, latestRelease, releaseToShow } from "./ui/whatsNew";

/**
 * Renders a vault through Obsidian, builds a static site from the result,
 * and commits it to GitHub.
 *
 * `autoRun` runs one thing when the plugin loads. Its two useful settings,
 * a preview build and a publish, are in the settings panel; the rest exist
 * so the whole loop can be driven from a shell during development, by
 * writing data.json and touching the build. Obsidian offers no way to invoke
 * a command from outside, and clicking through the UI for every iteration
 * would make the measurements no one can reproduce.
 */

const OUTPUT_FOLDER = "_vault-publisher";
const PREVIEW_FOLDER = "_site-preview";
/**
 * The live comments file, inside the review folder.
 *
 * Distinct from the `*.json` someone may still drop there by hand: this one
 * is written continuously by the review server and must never be renamed out
 * from under it, which is why `importReview` treats it separately.
 */
const LIVE_COMMENTS = "comments.json";

/**
 * Which vault file each as-is page in the preview was copied from, kept in
 * the plugin's own folder so the edit notch still finds its files after
 * Obsidian restarts. Not in the review folder: every `.json` there is read
 * as a review to import.
 */
const PREVIEW_SOURCES_FILE = "preview-pages.json";

/** Inside the review folder, where an edited file's original is kept. */
const EDIT_BACKUPS = "edit-backups";

interface Settings {
  autoRun: AutoRunMode;
  /** The plugin version the what's new popup last ran for. */
  lastSeenVersion?: string;
  /** Note the diagnose run samples, as a vault path. */
  diagnosePath?: string;
  site: SiteConfig;
  /**
   * The review overlay.
   *
   * Deliberately not inside `site`. `publish()` hands `settings.site`
   * straight to `buildSite`, so a flag living there could reach a published
   * page the moment anyone set it; a flag living here cannot, because the
   * only code that turns it into a `SiteConfig` field is `buildToPreview`.
   * The structure is the guarantee, not the care of whoever edits this next.
   */
  commentOverlay: {
    enabled: boolean;
    /**
     * Put the overlay in published builds as well as previews.
     *
     * Off until asked for. A published page with the overlay on it carries
     * the bundle to every reader of the site, which is a decision about the
     * site rather than about how its owner works -- so it is opt-in, like
     * every other thing here that reaches the public build.
     *
     * The vault path never travels with it: see `published` in
     * `buildSite.ts` for the substitution that makes this safe.
     */
    onPublish: boolean;
    /**
     * Let a reader of the published site write comments, not only read them.
     *
     * Off, and nested under `onPublish`: shipping the overlay is one
     * decision and inviting the public to write into it is another. With
     * this off the published overlay is a reader -- pins, the panel, import
     * and export -- and nothing in it writes a comment.
     */
    publishComments: boolean;
    /**
     * Where a reader of the published site should send an exported review.
     *
     * An email address or a URL, or empty. It reaches the published page,
     * so it is a thing the owner is choosing to publish -- which is why it
     * is typed in rather than taken from the GitHub settings, where the
     * address is one somebody gave us for a different purpose.
     */
    publishContact: string;
    /**
     * Share the published site's comments through GitHub issues on the
     * site's own repository: a reader posts one through GitHub's own form,
     * and every visitor sees them as pins. See `overlay/shared.ts`.
     *
     * Nested under `onPublish`, and refused for a locked site, whose
     * comments would otherwise sit in public issues.
     */
    shareThroughIssues: boolean;
    /**
     * The owner's own sign-in Worker (see `examples/github-signin-worker`),
     * or empty. With one, readers sign in with GitHub once and post from
     * the page, and the repository may be private -- its comments are then
     * read by signed-in readers only. Without one, each comment goes
     * through GitHub's prefilled form, and the repository must be public.
     */
    signinUrl: string;
    /**
     * Opening a comment that was left in a sheet or popup that is now shut
     * makes the tap that opened it, rather than offering a Reopen button.
     * On by default: a reviewer opening a comment wants to see its pin.
     * Turned off for a prototype where a tap can change something.
     */
    autoReopen: boolean;
    /** Prefills the comment author in the overlay. */
    reviewer: string;
    /** Vault folder the review file is saved in, and imported from. */
    reviewFolder: string;
    /**
     * Which editor Edit mode's Code section opens a file in: an id from
     * `EDITORS`, "custom" for `codeEditorTemplate`, or "none".
     */
    codeEditor: string;
    /** A link template of the owner's own, for "custom". See `editorLinks.ts`. */
    codeEditorTemplate: string;
    /** Vault folder Edit mode's Describe stack saves change requests in. */
    changeRequestsFolder: string;
  };
  /**
   * A link from the published site to the repository it came from.
   *
   * Outside `site` like the overlay above, but for the opposite reason: this
   * one is *meant* to reach a published page. It is here because what is
   * stored is a question -- should there be a link, and to what -- and what
   * `SiteConfig` carries is the answer. Resolving the two into one address
   * needs the GitHub section as well, which is a thing the build is
   * deliberately not handed. See `sourceLink.ts`.
   */
  sourceLink: SourceLinkSettings;
  /**
   * A password the published site is encrypted behind, or empty.
   *
   * Outside `site` on purpose, like `commentOverlay` above and for the
   * same structural reason: nothing that becomes a `SiteConfig` field can
   * reach a page by accident, and this is the one value in the plugin that
   * must never be published. The build never sees it. `lockSite` runs over
   * the finished files afterwards, which is also why a preview is never
   * locked -- you are reading your own vault.
   *
   * Stored through the same keychain the tracker token uses, so what sits
   * in the vault's data file is ciphertext wherever the platform has
   * somewhere to keep a key.
   */
  publishPassword: string;
  /**
   * Vault folders published as they are, each into its own folder of the
   * site, each on its own. See `publish/extraPublish.ts`.
   */
  extraPublishes: ExtraPublish[];
  /**
   * Filing a review comment as an issue in a tracker.
   *
   * Off unless somebody turns it on, and that is the whole of the design: a
   * `provider` of "none" means no command does anything, no action appears in
   * the overlay, and no request is ever made. A review that stays in the
   * vault is the normal case and should cost nothing.
   */
  relay: {
    provider: RelayProvider;
    /**
     * Whether the review and the tracker are kept in step on their own.
     *
     * On means a comment resolved here closes its issue, a comment deleted
     * here closes its issue, and an issue finished there resolves its
     * comment -- without anybody asking for it. Off leaves all of that to
     * the command and the button, and changes nothing else: filing is a
     * separate action either way.
     */
    sync: boolean;
    /** Comma-separated labels every filed issue carries. */
    labels: string;
    github: {
      /** Blank means the repository the site publishes to. */
      owner: string;
      /** Blank means the repository the site publishes to. */
      repo: string;
    };
    jira: {
      /** Where the API is, context path included. */
      site: string;
      /** Optional. Where a person opens Jira, if the API is somewhere else. */
      browseUrl: string;
      /** Project key, e.g. ENG */
      project: string;
      /** Issue type name. Blank means Task. */
      issueType: string;
      /** Which Jira this is, which decides the credential and the API. */
      auth: JiraAuth;
      /** The Atlassian account, on Cloud. */
      email: string;
      /** The account, with basic auth on a Jira somebody runs themselves. */
      username: string;
    };
    asana: {
      /** Project gid tasks are created in. */
      project: string;
      /** Workspace gid. Optional. */
      workspace: string;
    };
    /**
     * The Jira credential or the Asana token, encrypted on disk.
     *
     * GitHub is not in here: it files with the token the publish already
     * uses, since it is the same kind of credential for the same account and
     * usually the same repository. The other two have nothing to borrow.
     */
    token: string;
  };
  github: {
    apiBase: string;
    owner: string;
    repo: string;
    branch: string;
    /**
     * The folder of the site the vault is published into, `""` for the
     * root. A publish replaces only this folder: everything else on the
     * branch is left as it is.
     */
    siteFolder: string;
    token: string;
    /** Pages cannot serve a private repository on a free plan. */
    private: boolean;
  };
}

/**
 * How long an automatic sync stays quiet for afterwards.
 *
 * Long enough that reloading a preview a few times is one round of requests
 * rather than five, short enough that someone resolving a comment and
 * looking at their board sees it closed. The command and the button ignore
 * it: asking explicitly means now.
 */
const AUTO_SYNC_INTERVAL = 60_000;
/** How many pages of a hundred issues a sync reads from the site's repo. */
const SHARED_SYNC_PAGES = 5;

const DEFAULT_SETTINGS: Settings = {
  autoRun: "none",
  site: {
    // No site name and no scope: both have to be chosen. A placeholder name
    // would tick the first-run checklist's own box, and either possible
    // default for the scope is wrong in a way the user would not find out
    // about until after they had published. See `isScopeChosen`.
    siteName: "",
    folder: null,
    requireFrontmatterFlag: null,
    updatedProperty: "updated",
    pinnedProperty: "pinned",
    // Nothing excluded until somebody says so. The empty list is also what
    // makes the setting safe to add to an existing vault: a build after an
    // upgrade publishes exactly what the build before it did.
    excludeFolders: [],
    // Likewise empty: a folder published whole is a thing somebody asks for
    // by naming it, so an upgrade changes nothing about what goes out.
    publishWholeFolders: [],
    theme: DEFAULT_THEME,
    // Empty, so a build after an upgrade looks exactly like the build before
    // it: one of the curated themes and nothing of anybody's own on the end.
    customCssPath: "",
  },
  commentOverlay: {
    enabled: false,
    onPublish: false,
    publishComments: false,
    publishContact: "",
    shareThroughIssues: false,
    signinUrl: "",
    autoReopen: true,
    reviewer: "",
    reviewFolder: `${OUTPUT_FOLDER}/review`,
    codeEditor: DEFAULT_EDITOR,
    codeEditorTemplate: "",
    changeRequestsFolder: DEFAULT_CHANGE_REQUESTS_FOLDER,
  },
  // Blank, so a build after an upgrade publishes in the clear exactly as the
  // build before it did. A site is only encrypted once somebody has typed a
  // password and knows they will need it again to read their own pages.
  publishPassword: "",
  // None: an added folder is something somebody sets up by naming a folder.
  extraPublishes: [],
  // Off, and blank. Off because a link in the bar is a decision about the
  // published site and not one to make on somebody's behalf; blank because
  // the repository the site publishes to is the right guess once the link is
  // asked for, and no guess at all before that.
  sourceLink: { enabled: false, url: "" },
  relay: {
    provider: "none",
    // On, because a tracker that is configured at all is one somebody wants
    // to be right. It does nothing at all while the provider is "none".
    sync: true,
    labels: DEFAULT_RELAY_LABELS,
    github: { owner: "", repo: "" },
    jira: {
      site: "",
      browseUrl: "",
      project: "",
      issueType: DEFAULT_JIRA_ISSUE_TYPE,
      // Cloud, because it is the Jira most people have, and because it is
      // what this did before the other two existed.
      auth: "cloud",
      email: "",
      username: "",
    },
    asana: { project: "", workspace: "" },
    token: "",
  },
  github: {
    apiBase: GITHUB_COM_API,
    owner: "",
    repo: "",
    branch: "gh-pages",
    // The root, which is where every site published before this setting
    // existed already is.
    siteFolder: "",
    token: "",
    private: false,
  },
};

interface NoteReport {
  render: RenderedNote;
  probes: ProbeResult[];
}

export default class VaultPublisherPlugin extends Plugin {
  settings: Settings = DEFAULT_SETTINGS;

  /**
   * Where progress goes while a build or publish runs.
   *
   * A publish renders every note in the vault and then talks to GitHub, which
   * on a large vault is long enough that silence reads as a hang. Notices
   * scroll away and cannot show a proportion, so the settings screen
   * registers a sink here and shows the steps as they happen.
   */
  progress: ((step: string, done?: number, total?: number) => void) | null = null;

  /**
   * One sync at a time, and not too often.
   *
   * Both of these guard the same thing: a tracker being asked the same
   * questions twice over because two triggers fired close together. A
   * preview page that loads, pulls and saves within a second is three
   * triggers for one person opening one page.
   */
  private syncing = false;
  private lastSync = 0;

  /**
   * The local server that serves the preview and holds its comments.
   *
   * Started on demand rather than on load: it is a listening socket, and one
   * that can write inside the vault, so it exists only while someone is
   * actually reviewing.
   */
  private reviewServer: ReviewServer | null = null;

  /**
   * Preview path to vault path, for every as-is page in the last preview
   * build. Null until read from disk or set by a build.
   */
  private previewSources: Map<string, string> | null = null;
  /**
   * Preview path to vault path, for every page the last preview rendered
   * from a note, in every site. Apart from `previewSources` because that
   * map is also what edit mode may write, and a rendered note is not.
   */
  private previewNotes: Map<string, string> | null = null;
  /** Withdraws the preview from Terminus's browser; null while not offered. */
  private terminusUnregister: (() => void) | null = null;
  /** What Edit mode last wrote, for telling Terminus a page shows it already. */
  private readonly ownWrites = new OwnWrites();

  async onload(): Promise<void> {
    await this.loadSettings();

    this.addCommand({
      id: "show-whats-new",
      name: "Show what's new",
      callback: () => this.showWhatsNew(true),
    });
    // Once the workspace is up, so the popup is not the first thing to
    // fight a vault still opening.
    this.app.workspace.onLayoutReady(() => this.showWhatsNew(false));

    // Reads every row of a Bases table from its data rather than from the
    // grid, which only holds what fits in the window. Needs Obsidian 1.10;
    // without it the build reads the grid as before.
    registerCaptureView(this);

    this.addCommand({
      id: "report-render-timings",
      name: "Report render timings",
      callback: () => void this.runRenderReport(),
    });
    this.addCommand({
      id: "build-site",
      name: "Build site to preview folder",
      callback: () => void this.buildToPreview(),
    });
    this.addCommand({
      id: "publish-site",
      name: "Publish site to GitHub",
      callback: () => void this.publish(),
    });
    this.addCommand({
      id: "import-review-comments",
      name: "Import review comments",
      callback: () => void this.importReview(),
    });
    this.addCommand({
      id: "open-review-preview",
      name: "Open preview in browser",
      callback: () => void this.openPreview(),
    });
    this.addCommand({
      id: "open-preview-in-terminus",
      name: "Open preview in Terminus browser",
      // Only offered when the Terminus plugin is there to open it.
      checkCallback: (checking) => {
        if (!terminusBrowserAvailable(this.app)) return false;
        if (!checking) void this.openPreviewInTerminus();
        return true;
      },
    });
    this.addCommand({
      id: "relay-review-comments",
      name: "Send open review comments to the tracker",
      callback: () => void this.relayOpenComments(),
    });
    this.addCommand({
      id: "catch-up-filed-comments",
      name: "Sync review comments with the tracker now",
      callback: () => void this.syncWithTracker(),
    });

    // Rendering before the workspace is ready gives Dataview no index to
    // query and Bases no file list, which looks like a rendering failure but
    // is really a timing one.
    this.addSettingTab(new VaultPublisherSettingsTab(this.app, this));

    this.app.workspace.onLayoutReady(() => {
      void this.runAuto();
      // Every plugin has loaded by now, so Terminus is either here or not.
      this.offerPreviewToTerminus();
    });
    // And again whenever Terminus (re)loads after this plugin did.
    this.registerEvent(
      // Terminus's own event, so only the plain Events signature knows it.
      (this.app.workspace as Events).on(TERMINUS_READY_EVENT, () => this.offerPreviewToTerminus()),
    );
  }

  /**
   * Offers the preview to the Terminus browser, if Terminus is installed.
   *
   * What it registers is a way to open the preview, not an address: the
   * server starts only when someone opens it there, and the address with its
   * token goes straight to Terminus, which never shows it. That is what lets
   * a Claude session in Terminus open the preview with
   * `browser open --site vault-publisher-preview` when it could never have
   * got past the token by finding the port.
   */
  private offerPreviewToTerminus(): void {
    this.terminusUnregister?.();
    this.terminusUnregister = registerWithTerminus(this.app, {
      id: "vault-publisher-preview",
      name: "Vault Publisher preview",
      description: "The site as last built with Build preview, served from this computer, with comment and edit tools when they are on.",
      open: async () => {
        if (!(await this.app.vault.adapter.exists(normalizePath(`${PREVIEW_FOLDER}/index.html`)))) {
          throw new Error("Build a preview first (Vault Publisher settings → Build preview).");
        }
        return (await this.startReviewServer()).url;
      },
      // The vault file a page came from, so a review note left on it in
      // Terminus tells the agent which file to change: the source of an
      // as-is page, or the note a page was built from.
      sourceFor: (pageUrl) => {
        const path = previewPathOf(pageUrl);
        if (!path) return null;
        const asIs = this.previewSources?.get(path);
        if (asIs) return asIs;
        const note = this.previewNoteFor(path);
        return note && this.app.vault.getAbstractFileByPath(note) instanceof TFile ? note : null;
      },
      // An as-is page and what it carries are served from the vault file as
      // it is now (see `freshen` in the server), so a reload shows an edit
      // to one by itself. A page rendered from a note is not: it has to be
      // built again, and is, when the note changed after the page was built.
      refresh: async (pageUrl) => {
        const path = previewPathOf(pageUrl);
        if (!path) return;
        await this.loadPreviewSources();
        if (this.previewSources?.has(path)) return;
        const note = this.previewNoteFor(path);
        const file = note ? this.app.vault.getAbstractFileByPath(note) : null;
        if (!(file instanceof TFile)) return;
        const built = await this.app.vault.adapter.stat(normalizePath(`${PREVIEW_FOLDER}/${path}`));
        if (built && built.mtime >= file.stat.mtime) return;
        await this.rebuildPreview();
      },
      // Edit mode changes its page in place as it writes the file, so a
      // reload for that write would only lose the user's place: the slide
      // they're on, how far down they've scrolled. Anything else that
      // changes the file still reloads it.
      shouldReload: async (_pageUrl, vaultPath) => {
        const adapter = this.app.vault.adapter;
        const path = normalizePath(vaultPath);
        const own = await this.ownWrites.isOwn(path, async () =>
          (await adapter.exists(path)) ? adapter.read(path) : null,
        );
        return !own;
      },
    });
  }

  /** The preview build running now, so a second refresh waits for it
   *  rather than starting another over the same folder. */
  private previewRebuild: Promise<void> | null = null;

  private rebuildPreview(): Promise<void> {
    this.previewRebuild ??= this.buildToPreview().finally(() => {
      this.previewRebuild = null;
    });
    return this.previewRebuild;
  }

  /** Whether the Terminus browser is there to open the preview in. */
  terminusAvailable(): boolean {
    return terminusBrowserAvailable(this.app);
  }

  /** Opens the preview in a Terminus browser tab, inside Obsidian. False
   *  when it could not, having said why. */
  async openPreviewInTerminus(): Promise<boolean> {
    try {
      if (!this.terminusUnregister) this.offerPreviewToTerminus();
      await openInTerminus(this.app, "vault-publisher-preview");
      return true;
    } catch (error) {
      new Notice(`Vault Publisher: ${error instanceof Error ? error.message : String(error)}`, 10000);
      return false;
    }
  }

  /**
   * Closes the listening socket when the plugin goes away.
   *
   * Without this a disable-and-enable -- which is what hot reload does on
   * every build -- would leave the old server holding its port, and the next
   * one would come up on a different one while the browser tab kept talking
   * to a server whose store belongs to a plugin instance that no longer
   * exists.
   */
  onunload(): void {
    this.terminusUnregister?.();
    this.terminusUnregister = null;
    void this.stopReviewServer();
  }

  /**
   * Runs the configured autoRun mode and leaves a trace on disk either way.
   *
   * `void this.buildToPreview()` discarded the rejection, so a build that
   * threw produced exactly the same evidence as a build that never started:
   * no output folder, no report, nothing. An hour went into telling those two
   * apart in a vault whose devtools console was not readable from here. The
   * run log exists so the next failure says what it was.
   */
  private async runAuto(): Promise<void> {
    const mode = this.settings.autoRun;
    if (mode === "none") return;

    await this.appendRunLog(`start ${mode} (Obsidian ${apiVersion})`);
    const started = performance.now();
    try {
      if (mode === "spike") await this.runRenderReport();
      if (mode === "build") await this.buildToPreview();
      if (mode === "publish") await this.publish();
      if (mode === "diagnose") await this.diagnose();
      if (mode === "electron") await this.probeElectron();
      await this.appendRunLog(
        `done ${mode} in ${Math.round(performance.now() - started)}ms`,
      );
    } catch (error) {
      const detail =
        error instanceof Error
          ? `${error.message}\n\n${error.stack ?? "(no stack)"}`
          : String(error);
      await this.appendRunLog(
        `FAILED ${mode} after ${Math.round(performance.now() - started)}ms\n\n${detail}`,
      );
      new Notice(`Vault Publisher: ${mode} failed, see ${OUTPUT_FOLDER}/run-log.md`);
    }
  }

  /** Appends to the run log, creating the output folder if it is missing. */
  private async appendRunLog(entry: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const path = normalizePath(`${OUTPUT_FOLDER}/run-log.md`);
    try {
      if (!(await adapter.exists(OUTPUT_FOLDER))) await adapter.mkdir(OUTPUT_FOLDER);
      const previous = (await adapter.exists(path)) ? await adapter.read(path) : "";
      await adapter.write(
        path,
        `${previous}\n- ${new Date().toISOString()} ${entry}\n`,
      );
    } catch {
      // The log is diagnostics. Failing to write it must not replace the
      // error it was trying to record.
    }
  }

  /** True when this run found no settings of its own or the old plugin's. */
  private freshInstall = false;

  /*
   * The what's new popup: once after an update with notes, or whenever the
   * command asks. Either way, the version is marked seen.
   */
  private showWhatsNew(asked: boolean): void {
    const current = this.manifest.version;
    const release = asked
      ? latestRelease(current)
      : releaseToShow(current, this.settings.lastSeenVersion, this.freshInstall);
    if (this.settings.lastSeenVersion !== current) {
      this.settings.lastSeenVersion = current;
      void this.saveSettings();
    }
    if (!release) {
      if (asked) new Notice("Vault Publisher: nothing new to show for this version.");
      return;
    }
    new WhatsNewModal(this.app, release, () => {
      const setting = (this.app as unknown as { setting?: { open(): void; openTabById(id: string): void } }).setting;
      setting?.open();
      setting?.openTabById(this.manifest.id);
    }).open();
  }

  private async loadSettings(): Promise<void> {
    let stored = (await this.loadData()) as Partial<Settings> | null;

    // Renaming the plugin changed its id, and Obsidian keys plugin data by
    // id, so a renamed plugin starts with nothing. Pull the old settings
    // across once, on a run that has none of its own.
    if (!hasStoredSettings(stored)) {
      const migrated = await migrateLegacySettings(this.app);
      if (migrated.data) {
        stored = migrated.data as Partial<Settings>;
        this.legacyFolder = migrated.staleFolder;
        new Notice(
          `Vault Publisher: brought your settings over from ${migrated.from}.`,
          6000,
        );
      }
    }
    // Nothing stored and nothing brought over: a first run, which has
    // nothing new to be told about.
    this.freshInstall = !hasStoredSettings(stored);

    this.settings = {
      ...DEFAULT_SETTINGS,
      ...stored,
      site: { ...DEFAULT_SETTINGS.site, ...stored?.site },
      commentOverlay: {
        ...DEFAULT_SETTINGS.commentOverlay,
        ...stored?.commentOverlay,
      },
      sourceLink: { ...DEFAULT_SETTINGS.sourceLink, ...stored?.sourceLink },
      relay: {
        ...DEFAULT_SETTINGS.relay,
        ...stored?.relay,
        // One level deeper than the rest, because each tracker keeps its own
        // fields: a spread of the outer object alone would hand back a Jira
        // block with no project in it the first time somebody picks Jira.
        github: { ...DEFAULT_SETTINGS.relay.github, ...stored?.relay?.github },
        jira: { ...DEFAULT_SETTINGS.relay.jira, ...stored?.relay?.jira },
        asana: { ...DEFAULT_SETTINGS.relay.asana, ...stored?.relay?.asana },
      },
      github: { ...DEFAULT_SETTINGS.github, ...stored?.github },
      extraPublishes: parseExtraPublishes(stored?.extraPublishes),
    };
    // The token lives encrypted on disk and in the clear only in memory, so
    // everything downstream can use it without knowing about any of this.
    const revealed = revealToken(this.settings.github.token);
    this.settings.github.token = revealed.token;
    this.tokenState = revealed.state;
    this.sealedToken = revealed.sealed;

    const relay = revealToken(this.settings.relay.token);
    this.settings.relay.token = relay.token;
    this.relayTokenState = relay.state;
    this.sealedRelayToken = relay.sealed;
    const sitePassword = revealToken(this.settings.publishPassword);
    this.settings.publishPassword = sitePassword.token;
    this.sealedPassword = sitePassword.sealed;

    // Write straight away, so the next load finds our own data and the
    // migration does not run again -- including after a deliberate reset.
    if (this.legacyFolder) await this.saveSettings();

    // Independently of whether a migration just happened: if the old folder
    // is still on disk, the settings screen should keep offering to remove
    // it, because it still contains a copy of the token.
    this.legacyFolder = this.legacyFolder ?? (await findLegacyFolder(this.app));
  }

  /** Old plugin folder left behind by a rename, if there was one. */
  legacyFolder: string | null = null;

  /** Whether the stored token could be read, so the UI can say why not. */
  tokenState: TokenState = "none";

  /**
   * The token exactly as it sits on disk.
   *
   * Held so that a save can put back what it could not read. Without this, an
   * unreadable token became an empty one on the next write.
   */
  sealedToken = "";

  /**
   * Replaces the token, from the settings screen.
   *
   * Going through here rather than assigning to `settings.github.token` is
   * what makes the preservation in `saveSettings` safe: a deliberate edit
   * drops the sealed value, so clearing the field really does clear the
   * token, while an incidental save leaves it alone.
   */
  setToken(value: string): void {
    this.settings.github.token = value;
    this.tokenState = value ? "ready" : "none";
    this.sealedToken = "";
  }

  /** Whether the stored tracker token could be read. */
  relayTokenState: TokenState = "none";

  /** The tracker token exactly as it sits on disk. */
  sealedRelayToken = "";
  sealedPassword = "";

  /**
   * Sets the password the published site is encrypted behind.
   *
   * Held like the two tokens: in memory as typed, sealed on the way to
   * disk, and the sealed copy dropped the moment a new one is set so a
   * stale ciphertext cannot be written back over it.
   */
  setPublishPassword(value: string): void {
    this.settings.publishPassword = value;
    this.sealedPassword = "";
  }

  /** Replaces the tracker token, on the same terms as `setToken`. */
  setRelayToken(value: string): void {
    this.settings.relay.token = value;
    this.relayTokenState = value ? "ready" : "none";
    this.sealedRelayToken = "";
  }

  /**
   * Deletes the folder the plugin used to live in.
   *
   * Only ever called from the settings screen, by someone who has read what
   * is in it. The folder is inside the vault's own config directory and was
   * written by an earlier version of this plugin, so this is not reaching
   * into anything that is not ours.
   */
  async removeLegacyFolder(): Promise<boolean> {
    if (!this.legacyFolder) return false;
    try {
      await this.app.vault.adapter.rmdir(this.legacyFolder, true);
      this.legacyFolder = null;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Persists settings with the token encrypted.
   *
   * The in-memory settings keep the plain token, because the publish path
   * needs it on every request; only what reaches disk is protected.
   */
  async saveSettings(): Promise<void> {
    const token = tokenForStorage(
      this.settings.github.token,
      this.sealedToken,
    );
    const relayToken = tokenForStorage(
      this.settings.relay.token,
      this.sealedRelayToken,
    );
    const password = tokenForStorage(
      this.settings.publishPassword,
      this.sealedPassword,
    );

    await this.saveData({
      ...this.settings,
      github: { ...this.settings.github, token },
      relay: { ...this.settings.relay, token: relayToken },
      publishPassword: password,
    });
  }

  /** Confirms the token works and says which account it belongs to. */
  async verifyToken(): Promise<string> {
    const { github } = this.settings;
    if (!github.token) throw new Error("No token set.");
    const client = new GitHubClient({
      apiBase: github.apiBase,
      token: github.token,
      owner: github.owner,
      repo: github.repo,
    });
    const viewer = await client.getViewer();
    return viewer.login;
  }

  // -- build ---------------------------------------------------------------

  /** What every site of a build shares: the settings, and our own folders. */
  private baseConfig(): SiteConfig {
    return {
      ...this.settings.site,
      // Named here rather than stored in settings, because these are this
      // plugin's own folders and not the user's business. Publishing HTML
      // files as-is makes the preview folder selectable input, and a build
      // that read its own last output would publish the site inside the
      // site, again on every build.
      outputFolders: [OUTPUT_FOLDER, PREVIEW_FOLDER],
      // Resolved here rather than in the build, for the same reason the
      // tracker's name is: the build is given an answer, and the settings
      // this question needs -- the publish target and its API host -- are
      // not ones it has. A preview resolves it too, which is the point of
      // a preview: the link is in the bar where it will be on the site.
      sourceUrl:
        resolveSourceUrl(this.settings.sourceLink, this.settings.github) ?? undefined,
    };
  }

  /**
   * Every site a build or publish makes: the main one, then each added
   * folder, which only a one-folder scope has. See `publish/extraPublish.ts`.
   */
  private sites(): SiteSpec[] {
    return sitesToPublish({
      scope: this.settings.site.folder,
      siteFolder: this.settings.github.siteFolder,
      rows: this.settings.extraPublishes,
      mainOwner: MAIN_PUBLISH,
    });
  }

  /** A site as the log and the report name it. */
  private siteLabel(site: SiteSpec): string {
    if (site.main) return "Main site";
    return `${site.folder}, at ${site.at ? `${site.at}/` : "the root"}`;
  }

  /**
   * One site's own config: its folder, the folders inside it that other
   * sites build, and where their pages are as seen from it.
   *
   * `placed` is where a site sits for the links between them: on the
   * branch for a publish, and for a preview, the main site at the top of
   * the preview folder and each added folder at its site path.
   */
  private siteConfig(
    site: SiteSpec,
    sites: SiteSpec[],
    placed: (site: SiteSpec) => string,
    listed: SiteSpec[] = [],
  ): SiteConfig {
    const base = this.baseConfig();
    const own = (s: SiteSpec): SiteConfig => ({
      ...base,
      // The main site's scope as stored: null is a scope made by a
      // frontmatter flag alone, which "" would widen to the whole vault.
      folder: s.main ? base.folder : s.folder,
      homeNote: s.main ? base.homeNote : undefined,
      publishedElsewhere: nestedSites(s, sites).map((o) => ({ folder: o.folder, at: o.at })),
      // An added folder keeps the entries that concern it, and only those.
      ...(s.main
        ? {}
        : {
            excludeFolders: parseExcludeFolders(base.excludeFolders).filter((entry) =>
              concernsFolder(entry, s.folder),
            ),
            publishWholeFolders: (Array.isArray(base.publishWholeFolders)
              ? base.publishWholeFolders
              : []
            ).filter((entry) => concernsFolder(String(entry?.folder ?? ""), s.folder)),
          }),
    });
    if (sites.length === 1) return own(site);
    // The sites at the top of the tree, in a preview: every one it puts
    // somewhere a link can reach. None for a publish (see `buildSites`).
    const links = siteLinks(site, listed, placed, base.siteName);
    const elsewhereTargets = sites
      .filter((other) => other !== site)
      .flatMap((other) =>
        siteLinkTargets(this.app, own(other)).map((target) => ({
          ...target,
          url: urlBetweenSites(placed(site), placed(other), target.url),
        })),
      );
    return { ...own(site), elsewhereTargets, sites: links };
  }

  /**
   * Builds every site, writes one report for them all, and returns each
   * site with what it built. `overrides` are per site: the comment key of
   * an added folder differs from the main site's.
   */
  private async buildSites(
    overrides: (site: SiteSpec) => Partial<SiteConfig>,
    preview: boolean,
    only?: string,
  ): Promise<Array<{ site: SiteSpec; result: BuildResult }>> {
    const sites = this.sites();
    const placed = (site: SiteSpec) => (preview && site.main ? "" : site.at);
    // The Sites list is for checking a preview, and only a preview has it:
    // a published site looks as it always did, its own tree and nothing
    // above it. A preview leaves out an added folder at the root, where it
    // puts the main site instead (see `buildToPreview`), so it lists none.
    const listed = preview ? sites.filter((s) => s.main || s.at) : [];
    const built: Array<{ site: SiteSpec; result: BuildResult }> = [];
    // One site alone still knows every other one: its links to them go to
    // where they are published, and it leaves out the folders they own.
    for (const site of sites.filter((s) => only === undefined || s.owner === only)) {
      const config = { ...this.siteConfig(site, sites, placed, listed), ...overrides(site) };
      built.push({ site, result: await this.build(config) });
    }
    await this.writeBuildReport(
      built.map(({ site, result }) => ({ label: this.siteLabel(site), result })),
    );
    return built;
  }

  private async build(config: SiteConfig): Promise<BuildResult> {
    // Chromium defers work in a window nobody is looking at, and publishing
    // is exactly when someone goes to do something else. Measured
    // backgrounded: a 50ms wait took 3,485ms. It is not only our waits that
    // suffer -- Dataview fills its cells from its own timers, so its work
    // lands late too, and no amount of care in our completion detection can
    // make another plugin's scheduler run sooner.
    //
    // So the window stops being throttled for the length of the build, and
    // is restored afterwards even if it throws.
    const restoreThrottling = suspendBackgroundThrottling();
    try {
      return await buildSite(this.app, config, (done, total, path) => {
        this.progress?.(`Rendering ${path}`, done, total);
        if (done % 25 === 0) new Notice(`Rendering ${done + 1}/${total}`, 1000);
      });
    } finally {
      restoreThrottling();
    }
  }

  /**
   * Describes the scope, for a message that tells someone what to change.
   *
   * "No notes matched" sends a user looking at their vault. Naming the folder
   * and the flag that did the filtering sends them to the setting.
   */
  private describeScope(): string {
    const { folder, requireFrontmatterFlag } = this.settings.site;
    const where =
      folder === null
        ? "no folder chosen"
        : folder === ""
          ? "the whole vault"
          : `the folder "${folder}"`;
    return requireFrontmatterFlag
      ? `${where}, with "${requireFrontmatterFlag}: true" required in frontmatter`
      : where;
  }

  async buildToPreview(): Promise<void> {
    if (!isScopeChosen(this.settings.site)) {
      new Notice(
        "Vault Publisher: choose what to publish in settings first.",
        6000,
      );
      return;
    }

    new Notice("Building site...");
    const overlay = this.settings.commentOverlay;
    // Resolved here rather than in the page: a relay turned on but pointed at
    // no repository would otherwise put a Send action in every preview that
    // could only ever answer with the reason it cannot work.
    const target = resolveTarget(this.settings.relay, this.settings.github);
    const reviewOverlay = overlay.enabled
      ? {
          reviewer: overlay.reviewer,
          autoReopen: overlay.autoReopen,
          tracker:
            typeof target === "string" ? undefined : TRACKER_NAME[target.provider],
        }
      : undefined;
    const built = await this.buildSites(() => ({ previewBuild: true, reviewOverlay }), true);
    const results = built.map((entry) => entry.result);
    const sum = (count: (result: BuildResult) => number) =>
      results.reduce((n, result) => n + count(result), 0);

    // A preview is how someone checks a filter, so an empty one is a result
    // rather than a fault. It still has to say so: an empty preview folder
    // and a preview that was never written look identical on disk.
    if (sum((r) => r.selectedCount) === 0 && sum((r) => r.htmlFiles.published) === 0) {
      new Notice(
        `Vault Publisher: no notes matched (${this.describeScope()}).`,
        8000,
      );
    }

    /*
     * Where each site goes in the preview: the main one at the top, which
     * is where every link to the preview and every comment already points,
     * and each added folder at its site path. An added folder at the root
     * of the site has no room beside the main site here, so it is left out
     * of the preview and said so.
     */
    const adapter = this.app.vault.adapter;
    const written = new Set<string>();
    const sources: Array<{ url: string; sourcePath: string }> = [];
    const notes: Array<{ url: string; sourcePath: string }> = [];
    for (const { site, result } of built) {
      const prefix = site.main ? "" : site.at;
      if (!site.main && !prefix) {
        new Notice(
          `Vault Publisher: ${site.folder} is published at the root of the site, ` +
            "where the preview shows the main site, so it is not in the preview.",
          10000,
        );
        continue;
      }
      const into = (path: string) => (prefix ? `${prefix}/${path}` : path);
      for (const file of result.files) {
        const target = normalizePath(`${PREVIEW_FOLDER}/${into(file.path)}`);
        const dir = target.slice(0, target.lastIndexOf("/"));
        if (dir && !(await adapter.exists(dir))) await adapter.mkdir(dir);
        if (typeof file.content === "string") {
          await adapter.write(target, file.content);
        } else {
          await adapter.writeBinary(target, file.content);
        }
        written.add(target);
      }
      for (const source of [
        ...result.htmlFiles.sources,
        ...result.htmlFiles.stylesheets,
        ...result.htmlFiles.scripts,
      ]) {
        sources.push({ url: into(source.url.replace(/^\/+/, "")), sourcePath: source.sourcePath });
      }
      for (const page of result.pages) {
        notes.push({ url: into(page.url.replace(/^\/+/, "")), sourcePath: page.sourcePath });
      }
    }

    // What the build stopped producing has to go, or a renamed note leaves a
    // page behind that the next build serves with a current stylesheet.
    const pruned = await pruneStale(adapter, PREVIEW_FOLDER, written);
    for (const failure of pruned.failed) {
      console.warn(`vault-publisher: could not remove ${failure.path}: ${failure.reason}`);
    }

    await this.savePreviewSources(sources, notes);

    const removed = pruned.removed.length
      ? `, removed ${pruned.removed.length} stale ${pruned.removed.length === 1 ? "file" : "files"}`
      : "";
    // Counted separately because they are built differently: an as-is page
    // was copied, not rendered, so folding it into the page count would
    // report a render that never happened.
    const asIsCount = sum((r) => r.htmlFiles.published);
    const asIs = asIsCount ? `, ${asIsCount} as-is` : "";
    const siteCount = built.length > 1 ? ` across ${built.length} sites` : "";
    new Notice(
      `Built ${sum((r) => r.pages.length)} pages${asIs}${siteCount} in ` +
        `${Math.round(sum((r) => r.totalMs))}ms${removed} -> ${PREVIEW_FOLDER}/`,
    );

    /*
     * A folder published whole that serves no page at its own address.
     * Said here as well as in the report, because this is the moment before
     * somebody opens the preview, clicks through to the app, and gets a 404
     * with nothing to explain it.
     */
    const headless = results.flatMap((r) =>
      r.wholeFolders.filter((tally) => tally.count && !tally.hasIndex),
    );
    if (headless.length) {
      new Notice(
        `Vault Publisher: ${headless.length} published folder(s) have no ` +
          `index.html at the top, so opening them gives a 404 -- ` +
          `${headless.map((tally) => tally.entry).join(", ")}. ` +
          `Point at the folder holding index.html (often a "browser" subfolder).`,
        12000,
      );
    }

    /*
     * The pages that published perfectly and will render nothing. Said here
     * as well as in the report and on the page itself: an unbuilt
     * `src/index.html` and a blank preview with no explanation anywhere
     * near it is how a day goes missing.
     */
    const shells = sum((r) => r.htmlFiles.appShells.length);
    if (shells) {
      new Notice(
        `Vault Publisher: ${shells} published ${shells === 1 ? "page is" : "pages are"} ` +
          `an application shell with none of its code, so ${shells === 1 ? "it" : "they"} ` +
          `will render blank. Publish what your build produces instead -- see ` +
          `${OUTPUT_FOLDER}/build-report.md.`,
        12000,
      );
    }

    const leftBehind = sum((r) =>
      r.htmlFiles.unreferenced.reduce((n, group) => n + group.files.length, 0),
    );
    if (leftBehind) {
      new Notice(
        `Vault Publisher: ${leftBehind} ${leftBehind === 1 ? "file" : "files"} ` +
          `beside a published HTML page ${leftBehind === 1 ? "was" : "were"} not ` +
          `published, because the page's HTML never names ${leftBehind === 1 ? "it" : "them"}. ` +
          `If a script loads ${leftBehind === 1 ? "it" : "them"}, add the folder to ` +
          `"Publish folders whole" -- see ${OUTPUT_FOLDER}/build-report.md.`,
        12000,
      );
    }

    // The other moment worth syncing on: a build is somebody about to look
    // at the review, and the overlay in the page they open reads the
    // document this is about to update.
    this.autoSync();
  }

  /** Reports which Electron paths exist. Reads only; changes nothing. */
  private async probeElectron(): Promise<void> {
    const probe = probeBackgroundThrottling();
    const lines = [
      "# Background throttling probe",
      "",
      `Run: ${new Date().toISOString()}`,
      `Obsidian ${apiVersion}, Electron ${probe.electronVersion ?? "unknown"}`,
      "",
      `**setBackgroundThrottling reachable: ${probe.reachable ? "YES" : "NO"}**`,
      `**token storage: ${storageMode()}** -- ${describeStorage()}`,
      "",
      ...(() => {
        // Round-trip a throwaway value: "the API exists" and "the API works
        // on this machine" are different claims, and only the second one
        // justifies telling a user their token is encrypted.
        const sample = "vault-publisher-probe-" + Date.now();
        const sealed = protectToken(sample);
        const opened = revealToken(sealed);
        return [
          `Round trip: ${opened.token === sample ? "OK" : `FAILED (${opened.state})`}`,
          `Stored form: \`${sealed.slice(0, 24)}${sealed.length > 24 ? "…" : ""}\``,
          "",
        ];
      })(),
      "| path | available | detail |",
      "|---|---|---|",
      ...probe.findings.map(
        (f) => `| \`${f.path}\` | ${f.available ? "yes" : "no"} | ${f.detail.replace(/\|/g, "\\|")} |`,
      ),
    ];
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(OUTPUT_FOLDER))) await adapter.mkdir(OUTPUT_FOLDER);
    await adapter.write(
      normalizePath(`${OUTPUT_FOLDER}/electron-probe.md`),
      lines.join("\n"),
    );
    new Notice(`Electron probe: throttling API ${probe.reachable ? "reachable" : "not reachable"}`);
  }

  // -- diagnose ------------------------------------------------------------

  private async diagnose(): Promise<void> {
    // No default. The note worth sampling is whichever one renders wrongly in
    // the vault at hand, so a built-in fallback could only ever name a file
    // from the machine it was written on.
    const path = this.settings.diagnosePath;
    if (!path) {
      new Notice(
        "Vault Publisher: set `diagnosePath` in data.json to the note to diagnose.",
        6000,
      );
      return;
    }

    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`Vault Publisher: no note at ${path}`);
      return;
    }

    await waitForDataviewIndex(this.app as never);
    new Notice(`Diagnosing ${path}...`);
    const result = await diagnoseRender(this.app, file);

    const lines = [
      "# Render timeline",
      "",
      `Note: ${result.path}`,
      `Run: ${new Date().toISOString()}`,
      `Attempts: ${result.runs.length}`,
      "",
      "## Summary",
      "",
      "| attempt | render ms | complete at | never completed |",
      "|---|---|---|---|",
      ...result.runs.map(
        (r) =>
          `| ${r.attempt} | ${Math.round(r.renderMs)} | ${r.completeAtMs === null ? "-" : r.completeAtMs + "ms"} | ${r.completeAtMs === null ? "**yes**" : "no"} |`,
      ),
      "",
    ];

    for (const run of result.runs) {
      lines.push(`## Attempt ${run.attempt}`, "");
      lines.push(
        "| at ms | complete | blocked by | pending | empty spans | text | mutations |",
      );
      lines.push("|---|---|---|---|---|---|---|");
      for (const s of run.samples) {
        lines.push(
          `| ${s.atMs} | ${s.complete ? "yes" : "no"} | ${s.reason ?? "-"} | ${s.pending} | ${s.emptySpans} | ${s.textLength} | ${s.mutationsSoFar} |`,
        );
      }
      lines.push("");
    }

    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(OUTPUT_FOLDER))) await adapter.mkdir(OUTPUT_FOLDER);
    await adapter.write(
      normalizePath(`${OUTPUT_FOLDER}/diagnose.md`),
      lines.join("\n"),
    );
    await adapter.write(
      normalizePath(`${OUTPUT_FOLDER}/diagnose-final.html`),
      result.finalHtml,
    );
    new Notice(`Diagnose written to ${OUTPUT_FOLDER}/diagnose.md`);
  }

  // -- review --------------------------------------------------------------

  /**
   * Records which note produced which published page.
   *
   * In the review folder, beside the comments, because that is the folder
   * that already holds the reviewer's working files and is not part of the
   * site. A failure here is said and not thrown: the site is published by
   * this point, and the worst a missing mapping does is leave a future
   * import linking to pages instead of notes.
   */
  private async writePageMap(
    pages: Array<{ url: string; sourcePath: string }>,
  ): Promise<void> {
    const adapter = this.app.vault.adapter;
    const folder = normalizePath(this.settings.commentOverlay.reviewFolder);
    try {
      if (!(await adapter.exists(folder))) await adapter.mkdir(folder);
      await adapter.write(
        normalizePath(`${folder}/${PAGE_MAP_FILE}`),
        JSON.stringify(buildPageMap(pages, new Date()), null, 2),
      );
    } catch {
      // Left undone. An import without it still works; it links a comment
      // to the page it was left on rather than to the note behind it.
    }
  }

  /**
   * Brings comments left on the published site into the vault.
   *
   * With sharing on, a reader's comment is an issue on the site's repository
   * and nowhere else, so this is the only way one reaches the preview, the
   * review note and the tracker sync. Each review issue not already in the
   * review file is added, against the note behind its page where the last
   * publish recorded one; from then on it is a filed comment like any other,
   * and the rest of the sync resolves it when its issue closes.
   *
   * Uses the publishing token, which can already read that repository.
   */
  private async pullSharedComments(store: ReviewStore, quiet: boolean): Promise<void> {
    const overlay = this.settings.commentOverlay;
    const github = this.settings.github;
    if (!overlay.onPublish || !overlay.shareThroughIssues) return;
    if (!github.owner || !github.repo || !github.token) return;

    const client = new GitHubClient({
      apiBase: github.apiBase,
      token: github.token,
      owner: github.owner,
      repo: github.repo,
    });

    const issues: SharedIssue[] = [];
    try {
      for (let page = 1; page <= SHARED_SYNC_PAGES; page++) {
        const batch = await client.listIssues(page);
        issues.push(...batch);
        if (batch.length < 100) break;
      }
    } catch (error) {
      if (!quiet) {
        new Notice(
          `Vault Publisher: could not read the site's shared comments: ${error instanceof Error ? error.message : String(error)}`,
          10000,
        );
      }
      return;
    }

    const pages = await this.readPageMap();
    const incoming = issues
      .map((issue) => commentFromIssue(issue, github.owner, github.repo, pages))
      .filter((comment): comment is OverlayComment => comment !== null);
    if (!incoming.length) return;

    try {
      const raw =
        (await store.readComments()) ??
        JSON.stringify({
          version: OVERLAY_SCHEMA_VERSION,
          site: this.settings.site.siteName,
          exportedAt: new Date().toISOString(),
          comments: [],
          withdrawn: [],
        });
      const next = applyShared(raw, incoming);
      if (!next) return;
      await store.writeComments(next);
      if (!quiet) {
        const count = (text: string): number =>
          ((JSON.parse(text) as { comments?: unknown[] }).comments ?? []).length;
        const added = count(next) - count(raw);
        new Notice(`Vault Publisher: brought in ${added} comment${added === 1 ? "" : "s"} from the published site.`, 6000);
      }
    } catch {
      // The rest of the sync still runs; the next one tries again.
    }
  }

  /** The mapping a past publish left behind, or nothing. */
  private async readPageMap(): Promise<Record<string, string>> {
    const adapter = this.app.vault.adapter;
    const path = normalizePath(
      `${this.settings.commentOverlay.reviewFolder}/${PAGE_MAP_FILE}`,
    );
    try {
      return parsePageMap((await adapter.exists(path)) ? await adapter.read(path) : null);
    } catch {
      return {};
    }
  }

  /** Everything the review server may touch, and nothing else. */
  private reviewStore(): ReviewStore {
    const adapter = this.app.vault.adapter;
    const folder = () => normalizePath(this.settings.commentOverlay.reviewFolder);
    const commentsPath = () => normalizePath(`${folder()}/${LIVE_COMMENTS}`);

    return {
      readComments: async () => {
        const path = commentsPath();
        return (await adapter.exists(path)) ? adapter.read(path) : null;
      },
      readPages: async () => {
        const path = normalizePath(`${folder()}/${PAGE_MAP_FILE}`);
        return (await adapter.exists(path)) ? adapter.read(path) : null;
      },
      writeComments: async (body: string) => {
        const dir = folder();
        if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
        await adapter.write(commentsPath(), body);
      },
      readPreview: async (path: string) => {
        // Every file read as bytes, text included: one path through here
        // means no chance of classifying a file wrongly and serving a page
        // as binary or an image as UTF-8.
        const target = normalizePath(`${PREVIEW_FOLDER}/${path}`);
        if (!(await adapter.exists(target))) return null;
        return adapter.readBinary(target);
      },
    };
  }

  /**
   * The note a preview page was rendered from, by the last preview's record
   * of it, in whichever site it is. Guessed from the main site's folder for
   * a page that record does not have: a preview built before it was kept,
   * or a note written since the last build, whose reload has to find it to
   * rebuild. The caller checks the guess against the vault.
   */
  private previewNoteFor(previewPath: string): string | null {
    return (
      this.previewNotes?.get(previewPath) ??
      notePathForPreview(previewPath, this.settings.site.folder)
    );
  }

  private previewSourcesPath(): string {
    return normalizePath(`${this.manifest.dir ?? ""}/${PREVIEW_SOURCES_FILE}`);
  }

  private async savePreviewSources(
    sources: Array<{ url: string; sourcePath: string }>,
    notes: Array<{ url: string; sourcePath: string }>,
  ): Promise<void> {
    const byUrl = (list: Array<{ url: string; sourcePath: string }>) =>
      new Map(list.map((page) => [page.url.replace(/^\/+/, ""), page.sourcePath]));
    this.previewSources = byUrl(sources);
    this.previewNotes = byUrl(notes);
    try {
      await this.app.vault.adapter.write(
        this.previewSourcesPath(),
        JSON.stringify(
          {
            pages: Object.fromEntries(this.previewSources),
            notes: Object.fromEntries(this.previewNotes),
          },
          null,
          2,
        ),
      );
    } catch (error) {
      // The map is still in memory for this session; only a restart loses it.
      console.warn("vault-publisher: could not save the preview's page sources", error);
    }
  }

  private async loadPreviewSources(): Promise<void> {
    if (this.previewSources) return;
    this.previewSources = new Map();
    this.previewNotes = new Map();
    const adapter = this.app.vault.adapter;
    const path = this.previewSourcesPath();
    try {
      if (!(await adapter.exists(path))) return;
      const parsed = JSON.parse(await adapter.read(path)) as {
        pages?: Record<string, unknown>;
        notes?: Record<string, unknown>;
      };
      for (const [url, source] of Object.entries(parsed.pages ?? {})) {
        if (typeof source === "string" && source) this.previewSources.set(url, source);
      }
      for (const [url, source] of Object.entries(parsed.notes ?? {})) {
        if (typeof source === "string" && source) this.previewNotes.set(url, source);
      }
    } catch {
      // Unreadable: the next preview build writes a good one.
    }
  }

  /**
   * What the edit notch may write: the vault files behind the preview's
   * as-is pages, named by the last preview build, and nothing else.
   */
  private editStore(): EditStore {
    const adapter = this.app.vault.adapter;
    const backups = () => normalizePath(`${this.settings.commentOverlay.reviewFolder}/${EDIT_BACKUPS}`);
    return {
      sourceFor: (previewPath) => this.previewSources?.get(previewPath.replace(/^\/+/, "")) ?? null,
      readSource: async (vaultPath) =>
        (await adapter.exists(vaultPath)) ? adapter.read(vaultPath) : null,
      writeSource: (vaultPath, text) => {
        this.ownWrites.note(normalizePath(vaultPath), text);
        return adapter.write(vaultPath, text);
      },
      writePreview: (previewPath, text) => {
        const path = normalizePath(`${PREVIEW_FOLDER}/${previewPath}`);
        this.ownWrites.note(path, text);
        return adapter.write(path, text);
      },
      backup: async (vaultPath, text) => {
        const dir = backups();
        if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        // Flattened, and not ending in .html, so a backup is never itself
        // picked up and published as a page.
        const name = `${stamp} ${vaultPath.replace(/\//g, "__")}.bak`;
        const path = normalizePath(`${dir}/${name}`);
        this.ownWrites.note(path, text);
        await adapter.write(path, text);
      },
      images: async (vaultPath) => {
        const dir = vaultPath.includes("/") ? vaultPath.slice(0, vaultPath.lastIndexOf("/") + 1) : "";
        return this.app.vault
          .getFiles()
          .map((file) => file.path)
          .filter((path) => path.startsWith(dir) && /\.(png|jpe?g|gif|webp|svg|avif)$/i.test(path))
          .sort();
      },
      // Read per request, so a change in the settings applies without a restart.
      editorLink: (vaultPath, line, column) => {
        const overlay = this.settings.commentOverlay;
        const choice = editorChoice(overlay.codeEditor, overlay.codeEditorTemplate);
        if (!choice) return null;
        const base = (adapter as { getBasePath?: () => string }).getBasePath?.();
        const url = editorLink(choice.template, {
          path: base ? `${base.replace(/\\/g, "/").replace(/\/$/, "")}/${vaultPath}` : null,
          file: vaultPath,
          vault: this.app.vault.getName(),
          line,
          column,
        });
        return url ? { url, name: choice.name } : null;
      },
      copyToPreview: async (vaultPath, previewPath) => {
        const target = normalizePath(`${PREVIEW_FOLDER}/${previewPath}`);
        const folder = target.slice(0, target.lastIndexOf("/"));
        if (folder && !(await adapter.exists(folder))) await adapter.mkdir(folder);
        await adapter.writeBinary(target, await adapter.readBinary(vaultPath));
      },
      readImage: async (vaultPath) =>
        (await adapter.exists(vaultPath)) ? adapter.readBinary(vaultPath) : null,
      saveChangeRequest: async (pageVaultPath, request) => {
        const folder = normalizePath(this.settings.commentOverlay.changeRequestsFolder?.trim() || DEFAULT_CHANGE_REQUESTS_FOLDER);
        if (!(await adapter.exists(folder))) await this.app.vault.createFolder(folder);
        const now = new Date();
        const taken = new Set((await adapter.list(folder)).files.map((f) => f.split("/").pop() ?? ""));
        const path = normalizePath(`${folder}/${noteName(pageVaultPath, now, (n) => taken.has(n))}`);
        await this.app.vault.create(path, noteText(pageVaultPath, request, now));
        new Notice(`Vault Publisher: saved a change request as ${path}`, 6000);
        return path;
      },
      noteLink: (vaultPath) =>
        `obsidian://open?vault=${encodeURIComponent(this.app.vault.getName())}&file=${encodeURIComponent(vaultPath)}`,
    };
  }

  /** Starts the review server if it is not already up. */
  async startReviewServer(): Promise<ReviewServerAddress> {
    await this.loadPreviewSources();
    if (!this.reviewServer) {
      this.reviewServer = new ReviewServer({
        store: this.reviewStore(),
        // Handed over whether or not a tracker is configured: the server is
        // started once and the setting can change under it, so "is there a
        // tracker" is a question answered per request rather than per socket.
        relay: (id) => this.relayComment(id),
        // Hung off the overlay's own reads and writes: a page being opened
        // or a comment being resolved is exactly when the two sides are
        // worth putting back in step, and it costs nothing when there is
        // nothing to do.
        touched: () => this.autoSync(),
        edit: this.editStore(),
      });
    }
    return this.reviewServer.start();
  }

  async stopReviewServer(): Promise<void> {
    const server = this.reviewServer;
    this.reviewServer = null;
    if (server) await server.stop();
  }

  /** Where the server is listening, or null while it is not running. */
  get reviewServerAddress(): ReviewServerAddress | null {
    return this.reviewServer?.listening ?? null;
  }

  /**
   * Opens the built preview in the real browser, through the local server.
   *
   * Through the server rather than as a file, because that is what lets the
   * overlay read and write the vault: same origin, so no CORS, and a page
   * that can ask the plugin for the comments instead of only remembering its
   * own.
   */
  async openPreview(): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(normalizePath(`${PREVIEW_FOLDER}/index.html`)))) {
      new Notice(
        "Vault Publisher: build a preview first (Build site to preview folder).",
        8000,
      );
      return;
    }

    try {
      const address = await this.startReviewServer();
      openExternal(address.url);
      new Notice(`Vault Publisher: preview at ${address.url.split("?")[0]}`, 6000);
    } catch (error) {
      new Notice(
        `Vault Publisher: could not start the review server: ${error instanceof Error ? error.message : String(error)}`,
        10000,
      );
    }
  }

  /**
   * Turns review comments into a note in the vault.
   *
   * Reads every `*.json` in the review folder rather than asking for one
   * through a file picker. The folder is a path the settings already name and
   * the one the overlay writes to as comments are left, so there is nothing
   * to pick and no Electron dialog to open. A file dropped there by hand --
   * copied off another machine, say -- is read on the same terms. Imported
   * files are renamed rather than deleted: an import that produced the wrong
   * note should be recoverable from the file that produced it.
   */
  async importReview(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const folder = normalizePath(this.settings.commentOverlay.reviewFolder);

    if (!(await adapter.exists(folder))) {
      await adapter.mkdir(folder);
      new Notice(
        `Vault Publisher: no comments yet. Open a preview and leave some, then run this again.`,
        10000,
      );
      return;
    }

    const listing = await adapter.list(folder);
    // The live file the review server writes, and any one-off file dropped
    // here by hand. Both are read; only the drops are renamed, because
    // renaming the live one would take the running review with it.
    const { live, drops } = splitReviewInputs(listing.files, LIVE_COMMENTS);
    const inputs = [...live, ...drops];

    if (!inputs.length) {
      new Notice(
        `Vault Publisher: nothing to import from ${folder}. Leave some comments in a preview first.`,
        8000,
      );
      return;
    }

    const comments: OverlayComment[] = [];
    let site = "";
    try {
      for (const path of inputs) {
        const data = parseExport(await adapter.read(path));
        comments.push(...data.comments);
        if (!site && data.site) site = data.site;
      }
    } catch (error) {
      // A rejected file stops the whole import, deliberately: a half-written
      // review note is worse than none, because it looks finished.
      new Notice(
        `Vault Publisher: ${error instanceof ReviewImportError ? error.message : String(error)}`,
        12000,
      );
      return;
    }

    if (!comments.length) {
      new Notice("Vault Publisher: the review folder holds no comments.", 8000);
      return;
    }

    // The live file and a hand-dropped copy of it hold the same comments, so
    // importing both would put every one of them in the note twice.
    const seen = new Set<string>();
    const unique = comments.filter((comment) => {
      if (seen.has(comment.id)) return false;
      seen.add(comment.id);
      return true;
    });

    /*
     * A review that came back from the published site names pages, because
     * a published page is keyed on its own URL and never on the vault path
     * behind it. The mapping a publish left in this folder is what turns
     * those back into notes, so the note written below links to the writing
     * rather than to the HTML. A comment from a preview already names its
     * note and passes through untouched.
     */
    const resolved = resolveToNotes(unique, await this.readPageMap());

    // Two reviews in a day is the normal case -- read, import, fix some of
    // it, go round again -- so the second one must not overwrite the first.
    const existing = new Set(listing.files);
    const now = new Date();
    const name = reviewNoteName(now, (candidate) =>
      existing.has(normalizePath(`${folder}/${candidate}`)),
    );
    const target = normalizePath(`${folder}/${name}`);
    await adapter.write(target, reviewNote({ comments: resolved, site, now }));

    for (const path of drops) {
      // Renaming rather than deleting, and tolerating a failure: the note is
      // written by this point, and a file that could not be renamed would
      // only be imported twice, which is a duplicate rather than a loss.
      try {
        await adapter.rename(path, path.replace(/\.json$/, ".imported.json"));
      } catch {
        // Leave it; the note above is what mattered.
      }
    }

    const notes = new Set(unique.map((comment) => comment.sourcePath)).size;
    new Notice(
      `Vault Publisher: imported ${unique.length} comment(s) on ${notes} note(s) into ${target}`,
      8000,
    );
  }

  // -- the tracker ---------------------------------------------------------

  /**
   * Where to file and what it will be called, or a sentence saying what is
   * missing before anything can be.
   *
   * GitHub files with the publish token: one credential rather than two,
   * since it is a GitHub token either way and usually the same repository.
   * The cost is that it has to be allowed to open issues as well, which the
   * settings panel says. Jira and Asana have nothing to borrow, so they keep
   * a token of their own.
   */
  private relayReady(): { target: RelayTarget; where: string } | string {
    const target = resolveTarget(this.settings.relay, this.settings.github);
    if (typeof target === "string") return target;

    const missing = this.missingCredential(target);
    if (missing) return missing;

    return { target, where: describeTarget(target) };
  }

  /** The sentence to show when the tracker has no usable credential. */
  private missingCredential(target: RelayTarget): string | null {
    if (target.provider === "github") {
      if (this.settings.github.token) return null;
      return this.tokenState === "none"
        ? "Add a GitHub token in settings before filing issues."
        : "The stored GitHub token could not be read. Restart Obsidian, or paste it again.";
    }

    if (this.settings.relay.token) return null;
    // Named as the thing the panel asks for: a Jira set up for a personal
    // access token has no "Jira token" field for somebody to go looking for.
    const name =
      target.provider === "jira"
        ? `Jira ${JIRA_CREDENTIAL_NAME[target.auth]}`
        : `${TRACKER_NAME[target.provider]} token`;
    return this.relayTokenState === "none"
      ? `Add your ${name} in settings before filing anything.`
      : `The stored ${name} could not be read. Restart Obsidian, or paste it again.`;
  }

  /**
   * Files one draft, in whichever tracker the target names.
   *
   * The body is rendered here rather than upstream: each tracker takes a
   * different document, and the draft is the one shape all three are made
   * from.
   */
  /** Whether each GitHub repository issues are filed in is public, by key. */
  private repoIsPublic = new Map<string, boolean>();

  /*
   * What an issue draft needs to know about where it is going: chiefly
   * whether that is a public repository, where the vault path stays out.
   * Asked of GitHub once per repository per session; a repository that
   * cannot be asked about is treated as public, which only costs a line.
   */
  private async issueContext(target: RelayTarget, site: string): Promise<IssueContext> {
    if (target.provider !== "github") return { site };
    const key = `${target.owner}/${target.repo}`;
    let open = this.repoIsPublic.get(key);
    if (open === undefined) {
      try {
        const repo = await new GitHubClient({
          apiBase: this.settings.github.apiBase,
          token: this.settings.github.token,
          owner: target.owner,
          repo: target.repo,
        }).getRepo();
        open = repo ? !repo.private : true;
      } catch {
        open = true;
      }
      this.repoIsPublic.set(key, open);
    }
    return { site, publicRepo: open };
  }

  private async fileIssue(
    target: RelayTarget,
    draft: IssueDraft,
  ): Promise<FiledIssue> {
    if (target.provider === "github") {
      const client = new GitHubClient({
        apiBase: this.settings.github.apiBase,
        token: this.settings.github.token,
        owner: target.owner,
        repo: target.repo,
      });
      const issue = await client.createIssue({
        title: draft.title,
        body: toMarkdown(draft.blocks),
        labels: draft.labels,
      });
      return {
        key: issueKey(target.owner, target.repo, issue.number),
        url: issue.html_url,
      };
    }

    if (target.provider === "jira") {
      const client = new JiraClient({
        site: target.site,
        browseUrl: target.browseUrl,
        project: target.project,
        issueType: target.issueType,
        auth: target.auth,
        user: target.user,
        token: this.settings.relay.token,
      });
      return client.createIssue({
        summary: draft.title,
        description: jiraDescription(draft.blocks, target.auth),
        labels: draft.labels,
      });
    }

    const client = new AsanaClient({
      token: this.settings.relay.token,
      project: target.project,
      workspace: target.workspace,
    });
    return client.createTask({ name: draft.title, notes: toText(draft.blocks) });
  }

  /**
   * Files one comment, by id, and records the issue on it.
   *
   * This is what the overlay's Send action calls, through the review server.
   * A comment that already carries an issue is answered with that issue
   * rather than filed again -- the check is here rather than in the browser
   * because the browser's copy can be out of date, and a duplicate issue is
   * not something an undo exists for.
   */
  async relayComment(id: string): Promise<RelayOutcome> {
    const ready = this.relayReady();
    if (typeof ready === "string") return { ok: false, error: ready };

    const store = this.reviewStore();
    const raw = await store.readComments();
    if (!raw) {
      return { ok: false, error: "No comments have reached the vault yet." };
    }

    let document: OverlayExport;
    try {
      document = parseExport(raw);
    } catch (error) {
      return {
        ok: false,
        error: error instanceof ReviewImportError ? error.message : String(error),
      };
    }

    const comment = document.comments.find((row) => row.id === id);
    if (!comment) {
      return { ok: false, error: "That comment has not been saved to the vault yet." };
    }
    if (comment.external) return { ok: true, external: comment.external };

    let external: OverlayExternalIssue;
    try {
      const filed = await this.fileIssue(
        ready.target,
        issueDraft(comment, ready.target, await this.issueContext(ready.target, document.site)),
      );
      external = externalFor(ready.target.provider, filed, new Date());
    } catch (error) {
      return { ok: false, error: relayFailure(error, ready.where) };
    }

    // The issue exists now, so this is reported as a success whatever the
    // write does. A write that failed is not a lost record either: the
    // browser is told the issue's key, sets it on its own copy, and saves
    // the document itself a moment later.
    await this.writeExternals(store, new Map([[id, external]]));
    return { ok: true, external };
  }

  /**
   * Files every open comment that has not been filed yet.
   *
   * Sequential, and it stops at the first refusal. A loop that carried on
   * would turn one wrong setting into thirty rejected requests, and the
   * thirty-first would be the one that explained why.
   */
  async relayOpenComments(): Promise<void> {
    const ready = this.relayReady();
    if (typeof ready === "string") {
      new Notice(`Vault Publisher: ${ready}`, 8000);
      return;
    }

    const store = this.reviewStore();
    const raw = await store.readComments();
    if (!raw) {
      new Notice("Vault Publisher: no review comments have reached the vault yet.", 8000);
      return;
    }

    let document: OverlayExport;
    try {
      document = parseExport(raw);
    } catch (error) {
      new Notice(
        `Vault Publisher: ${error instanceof ReviewImportError ? error.message : String(error)}`,
        12000,
      );
      return;
    }

    const pending = pendingComments(document.comments);
    if (!pending.length) {
      new Notice(
        "Vault Publisher: nothing to send. Every open comment has been filed already.",
        8000,
      );
      return;
    }

    const where = ready.where;
    const filed = new Map<string, OverlayExternalIssue>();
    let refusal: string | null = null;

    for (const comment of pending) {
      this.progress?.(`Filing in ${where}`, filed.size, pending.length);
      try {
        const issue = await this.fileIssue(
          ready.target,
          issueDraft(comment, ready.target, await this.issueContext(ready.target, document.site)),
        );
        filed.set(comment.id, externalFor(ready.target.provider, issue, new Date()));
      } catch (error) {
        refusal = relayFailure(error, where);
        break;
      }
    }

    // Written even after a refusal, so the issues that were filed are
    // recorded as filed. Without this, a run that failed half way would file
    // the first half again the next time it ran.
    const saved = filed.size === 0 || (await this.writeExternals(store, filed));

    const parts = [
      filed.size
        ? `filed ${filed.size} of ${pending.length} comment(s) in ${where}`
        : `filed nothing in ${where}`,
    ];
    if (refusal) parts.push(refusal);
    if (!saved) {
      parts.push(
        "the issues could not be recorded on the comments, so check them before sending again",
      );
    }
    new Notice(`Vault Publisher: ${parts.join(" \u2014 ")}`, refusal || !saved ? 14000 : 8000);
  }

  /** Puts the issue records onto the saved comments. False if it could not. */
  /**
   * Keeps the review and the trackers in step, in both directions, once.
   *
   * Three things happen here, in this order, because the order is what makes
   * the result stable: issues are closed for comments resolved here, issues
   * are closed for comments deleted here, and comments are resolved for
   * issues finished there. Writing first means a comment resolved in the
   * browser a second ago is not read straight back as "still open over
   * there" and left alone.
   *
   * The safety rules are the same in both directions, and neither is
   * negotiable. A comment can be resolved from a tracker but never reopened.
   * An issue can be closed from here but never deleted and never reopened.
   * An issue closed *without* the work being done -- not planned, won't do,
   * duplicate -- does not resolve its comment: it is counted in the report
   * instead, because a review that ticks itself off on the strength of a
   * decision not to act is worse than one that is out of date.
   *
   * `quiet` is what makes an automatic run bearable: it reports only when
   * something changed or something failed, so a preview opened twice does
   * not produce two notices saying nothing happened.
   */
  async syncWithTracker(options: { quiet?: boolean } = {}): Promise<void> {
    if (this.syncing) return;
    this.syncing = true;
    try {
      await this.runSync(Boolean(options.quiet));
    } finally {
      this.syncing = false;
      this.lastSync = Date.now();
    }
  }

  /**
   * The automatic run, which is the same work with a gate in front of it.
   *
   * Hung off the two moments that matter -- a preview being built, and the
   * overlay in a browser reading or writing the review -- rather than off a
   * timer, because those are the moments somebody is actually looking at the
   * thing being kept in step. The interval is what stops a page reloaded
   * five times firing five rounds of requests at somebody's board.
   */
  private autoSync(): void {
    const overlay = this.settings.commentOverlay;
    // Sharing brings the site's comments in on the same schedule, whether
    // or not a tracker is set up: they have no other way into the vault.
    const sharing = overlay.onPublish && overlay.shareThroughIssues;
    if (!sharing) {
      if (!this.settings.relay.sync) return;
      if (this.settings.relay.provider === "none") return;
    }
    if (this.syncing) return;
    if (Date.now() - this.lastSync < AUTO_SYNC_INTERVAL) return;
    // Not awaited: this runs behind a request a browser is waiting on, and a
    // round of HTTP to a tracker is not worth holding a page open for.
    void this.syncWithTracker({ quiet: true });
  }

  private async runSync(quiet: boolean): Promise<void> {
    const store = this.reviewStore();
    await this.pullSharedComments(store, quiet);
    const raw = await store.readComments();
    if (!raw) {
      if (!quiet) {
        new Notice("Vault Publisher: no review comments have reached the vault yet.", 8000);
      }
      return;
    }

    let document: OverlayExport;
    try {
      document = parseExport(raw);
    } catch (error) {
      if (!quiet) {
        new Notice(
          `Vault Publisher: ${error instanceof ReviewImportError ? error.message : String(error)}`,
          12000,
        );
      }
      return;
    }

    const withdrawn = withdrawnIssues(document.withdrawn);
    const closable = closableComments(document.comments);
    const askable = filedComments(document.comments);

    const resolved = new Set<string>();
    const closed = new Set<string>();
    const settled = new Set<string>();
    const refused = new Set<string>();
    const failures: string[] = [];
    let declined = 0;

    // Closing, for the comments somebody resolved here.
    for (const comment of closable) {
      const ref = comment.external ? issueRef(comment.external) : null;
      if (!ref || refused.has(ref.provider)) continue;
      try {
        await this.closeIssue(ref, "done");
        closed.add(comment.id);
      } catch (error) {
        this.noteFailure(error, ref.provider, refused, failures);
      }
    }

    // And for the ones somebody deleted. Closed as not done: the comment
    // that asked for the work is gone, so nobody here is claiming it was.
    for (const row of withdrawn) {
      const ref = issueRef(row.external);
      if (!ref || refused.has(ref.provider)) continue;
      try {
        await this.closeIssue(ref, "declined");
        settled.add(`${row.external.provider}:${row.external.key}`);
      } catch (error) {
        this.noteFailure(error, ref.provider, refused, failures);
      }
    }

    // Reading, for the comments still open here.
    let asked = 0;
    for (const comment of askable) {
      const ref = comment.external ? issueRef(comment.external) : null;
      if (!ref || refused.has(ref.provider)) continue;
      // Closed by this same run, so the answer is already known.
      if (closed.has(comment.id)) continue;
      try {
        const state = await this.issueState(ref);
        asked += 1;
        if (state === "done") resolved.add(comment.id);
        else if (state === "declined") declined += 1;
      } catch (error) {
        this.noteFailure(error, ref.provider, refused, failures);
      }
    }

    const results: SyncResults = {
      resolved,
      closed,
      settled,
      at: new Date().toISOString(),
    };
    const changed = resolved.size + closed.size + settled.size;
    const saved = changed === 0 || (await this.writeSync(store, results));

    if (quiet && !changed && !failures.length) return;

    const parts: string[] = [];
    if (closed.size) parts.push(`closed ${closed.size} issue(s) for resolved comment(s)`);
    if (settled.size) {
      parts.push(`closed ${settled.size} issue(s) whose comment was deleted`);
    }
    if (resolved.size) {
      parts.push(`resolved ${resolved.size} comment(s) finished in the tracker`);
    }
    if (!parts.length) parts.push(`checked ${asked} filed comment(s), nothing to change`);
    if (declined) {
      parts.push(
        `${declined} closed without the work being done, left open for you to look at`,
      );
    }
    parts.push(...failures);
    if (!saved) parts.push("the review document could not be updated");
    if (resolved.size && saved) parts.push("reload the preview to see them");

    new Notice(
      `Vault Publisher: ${parts.join(" — ")}`,
      failures.length || !saved ? 14000 : 8000,
    );
  }

  /**
   * Records a tracker's refusal, once.
   *
   * One refusal from a tracker is the whole answer about that tracker:
   * asking again for every remaining comment would turn one wrong setting
   * into a hundred requests.
   */
  private noteFailure(
    error: unknown,
    provider: Exclude<RelayProvider, "none">,
    refused: Set<string>,
    failures: string[],
  ): void {
    const name = TRACKER_NAME[provider];
    refused.add(provider);
    failures.push(`${name} refused: ${relayFailure(error, name)}`);
  }

  /** Closes one issue, in whichever tracker holds it. */
  private async closeIssue(ref: IssueRef, as: "done" | "declined"): Promise<void> {
    if (ref.provider === "github") {
      await this.githubFor(ref).closeIssue(
        ref.number,
        as === "done" ? "completed" : "not_planned",
      );
      return;
    }

    if (ref.provider === "jira") {
      await this.jiraClient().closeIssue(ref.key, as);
      return;
    }

    // Asana has one notion of finished and no reason to attach to it, so a
    // withdrawn task and a done one arrive looking the same. The task's body
    // says where it came from, which is the only place that can say more.
    await this.asanaClient().completeTask(ref.gid);
  }

  /** What one tracker says about one issue. */
  private async issueState(ref: IssueRef): Promise<IssueState> {
    if (ref.provider === "github") {
      return githubState(await this.githubFor(ref).getIssue(ref.number));
    }
    if (ref.provider === "jira") {
      return jiraState(await this.jiraClient().issueStatus(ref.key));
    }
    return asanaState(await this.asanaClient().taskStatus(ref.gid));
  }

  /**
   * A GitHub client for the repository the issue is actually in.
   *
   * Built per issue rather than once, because the comment carries the
   * repository it was filed in: a review whose relay settings have moved on
   * since is still talking about the issue it created.
   */
  private githubFor(ref: { owner: string; repo: string }): GitHubClient {
    if (!this.settings.github.token) {
      throw new TrackerError("no GitHub token is stored", 0);
    }
    return new GitHubClient({
      apiBase: this.settings.github.apiBase,
      token: this.settings.github.token,
      owner: ref.owner,
      repo: ref.repo,
    });
  }

  private jiraClient(): JiraClient {
    if (!this.settings.relay.token) {
      throw new TrackerError("no token is stored for it", 0);
    }
    const jira = this.settings.relay.jira;
    const site = jiraSite(jira.site);
    if (!site) throw new TrackerError("its site is not set in settings", 0);
    return new JiraClient({
      site,
      browseUrl: jira.browseUrl,
      project: jira.project,
      issueType: jira.issueType || DEFAULT_JIRA_ISSUE_TYPE,
      auth: jira.auth,
      user: jira.auth === "basic" ? jira.username : jira.email,
      token: this.settings.relay.token,
    });
  }

  private asanaClient(): AsanaClient {
    if (!this.settings.relay.token) {
      throw new TrackerError("no token is stored for it", 0);
    }
    return new AsanaClient({
      token: this.settings.relay.token,
      project: this.settings.relay.asana.project,
      workspace: this.settings.relay.asana.workspace,
    });
  }

  /** The sibling of `writeExternals`, for the fields a sync sets. */
  private async writeSync(store: ReviewStore, results: SyncResults): Promise<boolean> {
    try {
      // Read again, for the same reason: a reviewer in a browser may have
      // saved over the document while the requests were in flight.
      const fresh = await store.readComments();
      if (!fresh) return false;
      const next = applySync(fresh, results);
      if (!next) return false;
      await store.writeComments(next);
      return true;
    } catch {
      return false;
    }
  }

  private async writeExternals(
    store: ReviewStore,
    filed: Map<string, OverlayExternalIssue>,
  ): Promise<boolean> {
    try {
      // Read again rather than reusing the document the issues were built
      // from: a reviewer in a browser may have saved over it while the
      // requests were in flight, and their comments must not be rolled back
      // by this write.
      const fresh = await store.readComments();
      if (!fresh) return false;
      const next = applyExternals(fresh, filed);
      if (!next) return false;
      await store.writeComments(next);
      return true;
    } catch {
      return false;
    }
  }

  // -- publish -------------------------------------------------------------

  /**
   * Publishes one added folder on its own, from the button on its row.
   * Everything else on the site is left as it is.
   */
  async publishFolder(row: ExtraPublish): Promise<void> {
    const owner = ownerIdFor(row);
    if (!this.sites().some((site) => site.owner === owner)) {
      new Notice(
        "Vault Publisher: this folder cannot be published yet -- see what its row in settings says.",
        8000,
      );
      return;
    }
    await this.publish(owner);
  }

  /** Every site, or with `only`, the one site with that owner. */
  async publish(only?: string): Promise<void> {
    const { github } = this.settings;
    if (!isScopeChosen(this.settings.site)) {
      new Notice(
        "Vault Publisher: choose what to publish in settings first.",
        6000,
      );
      return;
    }
    let area: string;
    try {
      area = normalizeArea(github.siteFolder);
    } catch (e) {
      new Notice(
        `Vault Publisher: ${e instanceof Error ? e.message : String(e)} Check the site folder in settings.`,
        8000,
      );
      return;
    }

    const client = this.publishClient();
    if (!client) return;

    const log: string[] = [];
    const say = (line: string) => {
      log.push(line);
      this.progress?.(line);
      new Notice(`Vault Publisher: ${line}`, 3000);
    };

    try {
      const repo = await this.openRepo(client, say);

      const overlay = this.settings.commentOverlay;

      /*
       * Shared comments, checked against the repository as it actually is
       * rather than as the settings remember it: a repository made private
       * on GitHub since would hide every comment from every visitor, and a
       * locked site would publish its review as public issues.
       */
      let shared: SharedConfig | undefined;
      if (overlay.onPublish && overlay.shareThroughIssues) {
        const signin = normalizeSigninUrl(overlay.signinUrl);
        if (repo.private && !signin) {
          say(
            `shared comments: off, because ${repo.full_name} is private and no ` +
              "sign-in service is set: visitors could not read the comments",
          );
        } else if (this.settings.publishPassword && !repo.private) {
          say(
            "shared comments: off, because the site is locked with a password " +
              `and ${repo.full_name} is public, so its comments would not be`,
          );
        } else {
          const [owner, name] = repo.full_name.split("/");
          shared = {
            owner,
            repo: name,
            api: github.apiBase || GITHUB_COM_API,
            web: githubWebFor(github.apiBase || GITHUB_COM_API),
            ...(signin ? { signin } : {}),
            ...(repo.private ? { private: true } : {}),
          };
          say(
            `shared comments: kept as issues on ${repo.full_name}` +
              (signin ? ", with sign-in" : "") +
              (repo.private ? " (private: readers sign in to see them)" : ""),
          );
        }
      }

      const built = await this.buildSites(
        (site) => ({
          /*
           * The overlay in the published site, when it was asked for.
           *
           * `published` is what keeps the vault out of it: the comment key
           * becomes each page's own URL rather than the note behind it. And
           * commenting is a second switch, so the normal shape of this is a
           * site whose readers can read a review and not write one.
           */
          reviewOverlay: overlay.onPublish
            ? {
                // No reviewer name: that is the owner's own name for their
                // preview. Written into every published page, it prefilled
                // every reader's comments with it -- so readers were never
                // asked for theirs -- and published it besides.
                published: true,
                // Sharing is a way of writing comments, so it turns writing on.
                comments: overlay.publishComments || Boolean(shared),
                // Only for the file route. With sharing on its field is not
                // shown, and an address nobody can see must not be published.
                contact: shared ? undefined : overlay.publishContact,
                autoReopen: overlay.autoReopen,
                shared,
                keyPrefix: this.commentKeyPrefix(site),
              }
            : undefined,
        }),
        false,
        only,
      );

      for (const { site, result } of built) {
        if (built.length > 1) say(`-- ${this.siteLabel(site)}`);
        if (!(await this.prepareSite(site, result, say))) {
          if (built.length > 1) say("nothing was committed, for any site");
          await this.writePublishLog(log);
          return;
        }
      }

      /*
       * What this publish published, written into the vault.
       *
       * The pages carry their own URL as the key a comment is grouped
       * under, so that no vault path reaches a reader. This is the other
       * half of that: the mapping back, kept where it is safe to keep it,
       * so an imported review links to the writing rather than to the
       * page. Written before the upload rather than after, because it
       * describes the build either way and a failed upload does not make
       * the mapping wrong.
       */
      // Only after a publish of every site: the map is written whole, and one
      // site alone would leave the others' pages out of it.
      if (overlay.onPublish && only === undefined) {
        const pages = built.flatMap(({ site, result }) =>
          result.pages.map((page) => ({
            url: `${this.commentKeyPrefix(site) ?? ""}${page.url}`,
            sourcePath: page.sourcePath,
          })),
        );
        await this.writePageMap(pages);
        say(`recorded ${pages.length} page sources for review imports`);
      }


      for (const { site, result } of built) {
        if (built.length > 1) say(`-- committing ${this.siteLabel(site)}`);
        await this.commitToSite(client, {
          files: result.files,
          area: site.at,
          // The site path, not the vault folder: the message is on the branch.
          // Pages and prototypes both: an added folder may be a prototype
          // alone, and "Publish 0 pages" reads as a publish of nothing.
          message: site.main
            ? `Publish ${result.pages.length} pages from Obsidian`
            : `Publish ${result.pages.length + result.htmlFiles.published} pages to ` +
              `${site.at ? `${site.at}/` : "the root"} from Obsidian`,
          say,
          log,
          owner: site.owner,
          isOwn: site.main
            ? (holder) => holder === MAIN_PUBLISH
            : (holder) => isOwnManifest(holder, site, site.at),
          protectMainSite: !site.main,
          /*
           * A site that was locked and is not any more still has a worker
           * registered in every browser that unlocked it, and a browser keeps
           * a worker whose script has gone. So the script is replaced with
           * one that removes itself, and kept from then on: there is no
           * telling when the last of those browsers will come back.
           */
          beforeDiff: (previous) => {
            if (
              !this.settings.publishPassword &&
              previous.files[SERVICE_WORKER_PATH] &&
              !result.files.some((file) => file.path === SERVICE_WORKER_PATH)
            ) {
              result.files.push({ path: SERVICE_WORKER_PATH, content: RETIRED_SERVICE_WORKER });
            }
          },
        });
      }
      await this.announceSites(
        client,
        built.map((entry) => entry.site),
        say,
        log,
      );
    } catch (e) {
      this.reportPublishFailure(e, log, say);
    }

    await this.writePublishLog(log);
  }

  /**
   * One built site, before anything is committed: locked when the site has
   * a password, kept to its own folder, reported, and checked. False when a
   * check refuses it, which stops the whole publish, so no site goes out
   * beside one that could not.
   */
  private async prepareSite(
    site: SiteSpec,
    result: BuildResult,
    say: (line: string) => void,
  ): Promise<boolean> {
    say(`built ${result.pages.length} pages, ${result.files.length} files`);

    /*
     * Encrypting the site, when one was asked for.
     *
     * After the build and before the manifest, so that what is diffed,
     * uploaded and recorded is what will actually be served. In place,
     * because every count and every check below this point should be
     * about the files going out rather than the ones that were built.
     *
     * Note what this is not: a login. See `encrypt.ts`.
     */
    // Already in the clear: settings are revealed once at load, like the
    // two tokens beside it.
    const password = this.settings.publishPassword;
    if (password) {
      const locked = await lockSite(
        result.files,
        password,
        undefined,
        this.settings.site.startTheme,
      );
      result.files.length = 0;
      result.files.push(...locked.files);
      say(
        `locked ${locked.pages} pages and ${locked.assets} attachments behind a password`,
      );
    }

    // A site in a folder leaves the root's files to the root. After the
    // lock, which passes these through untouched.
    if (site.at) {
      say(`publishing into ${site.at}/ of the site`);
      const dropped = dropRootOnlyFiles(result.files);
      if (dropped.includes("CNAME")) {
        say(
          `custom domain not written: only a publish at the root of the site ` +
            `sets it, and this one is in ${site.at}/`,
        );
      }
    }

    // Before anything else is checked. A publish sends a complete tree, so
    // committing a build that selected nothing does not publish an empty
    // site -- it replaces a live one with an empty site. The likeliest
    // cause is a folder that does not exist, which is a typo away.
    // A site of nothing but hand-written HTML pages is a real site, so
    // the guard asks whether the build produced *any* page -- it exists to
    // stop an empty tree replacing a live site, not to insist on notes.
    if (result.selectedCount === 0 && result.htmlFiles.published === 0) {
      say(
        `ABORTED: no notes matched (${site.main ? this.describeScope() : `the folder "${site.folder}"`})`,
      );
      return false;
    }

    // Said here as well as in the build report: a note or an attachment
    // that did not make it is exactly the thing someone needs to be told
    // without going looking.
    for (const skip of result.skipped) {
      say(`SKIPPED ${skip.path}: ${skip.reason}`);
    }

    // Folders published whole, which is the setting most likely to put
    // something on a live site that nobody looked at: the files were never
    // referenced, so nobody has clicked them either. The count is the
    // thing to read, and an entry that matched nothing is a warning
    // because it means the application did not go out at all.
    if (result.wholeFolders.length) {
      say(
        `published ${result.wholeFolderFiles} file(s) whole from ` +
          `${result.wholeFolders.length} folder(s)`,
      );
      for (const tally of result.wholeFolders.filter((row) => !row.count)) {
        say(
          `WARNING: "${tally.entry}" is set to be published whole but holds ` +
            `no files -- check the path, or build the app first`,
        );
      }
      // The one that changes an address somebody may have shared.
      for (const tally of result.wholeFolders.filter((row) => row.at === "" && row.count)) {
        say(`"${tally.entry}" is the front page of this site`);
      }
    }

    // What the author asked to be left out, and what it cost. A publish is
    // the moment this matters: a folder excluded is a folder that was on
    // the live site until now, and one that excluded nothing is a setting
    // that is not protecting what its author thinks it is.
    // Each added folder inside this one, which is a site of its own.
    for (const row of result.elsewhere) {
      say(
        `left out ${row.folder} (${row.leftOut} file(s)): published as its own ` +
          `site at ${row.at ? `${row.at}/` : "the root"}`,
      );
    }

    if (result.excluded.length) {
      const kept = result.excluded.reduce((n, row) => n + row.count, 0);
      say(`excluded folders left out ${kept} file(s)`);
      const missed = result.excluded.filter((row) => row.count === 0);
      for (const row of missed) {
        say(
          `WARNING: nothing in this build matched the excluded path "${row.entry}" ` +
            `-- check it against the vault`,
        );
      }
    }

    // Somebody else's code, which is not published and is worth one line
    // when it is there. A prototype in the vault brings its dependencies
    // with it, and a build that quietly rendered every package's README
    // was the slowest thing this plugin did.
    if (result.dependencies.files) {
      say(
        `skipped ${result.dependencies.files} file(s) in ` +
          `${result.dependencies.folders.length} dependency folder(s): ` +
          result.dependencies.folders.slice(0, 3).join(", ") +
          (result.dependencies.folders.length > 3 ? ", ..." : ""),
      );
    }

    // Said for the same reason as the skips: a page that went out
    // untouched is a page none of the checks below apply to.
    if (result.htmlFiles.published) {
      say(
        `published ${result.htmlFiles.published} HTML file(s) as-is` +
          (result.htmlFiles.companions
            ? `, with ${result.htmlFiles.companions} referenced file(s)`
            : ""),
      );
      // Where they went, and that the file tree is not where to look for
      // them. Without this the next step is hunting the tree for a page
      // that published perfectly well.
      for (const page of result.htmlFiles.publishedPages) say(`  ${page}`);
      say("  these are in the site's file tree; everything else is notes only");
    }
    if (result.htmlFilesNotEnabled) {
      say(
        `${result.htmlFilesNotEnabled} HTML file(s) in scope were not published: ` +
          "turn on 'Publish HTML files as-is' in settings",
      );
    }
    if (result.htmlFiles.appShells.length) {
      say(
        `WARNING: ${result.htmlFiles.appShells.length} HTML file(s) are an ` +
          `application's shell with no code in them -- publish your build's ` +
          `output, not its src/index.html -- see the build report`,
      );
    }
    if (result.htmlFiles.unreferenced.length) {
      const count = result.htmlFiles.unreferenced.reduce(
        (n, group) => n + group.files.length,
        0,
      );
      say(
        `${count} file(s) beside a published HTML page were not published, ` +
          `because nothing in its HTML names them -- if a script loads them, ` +
          `add the folder to 'Publish folders whole' -- see the build report`,
      );
    }
    if (result.htmlFiles.baseHrefs.length) {
      say(
        `WARNING: ${result.htmlFiles.baseHrefs.length} HTML file(s) set a base href ` +
          `that will not find their own files -- see the build report`,
      );
    }
    if (result.htmlFiles.localResourceUrls.length) {
      say(
        `WARNING: ${result.htmlFiles.localResourceUrls.length} HTML file(s) hold an ` +
          `app:// URL, which contains the path of your vault -- see the build report`,
      );
    }
    if (result.htmlFilesBlockedByFlag) {
      say(
        `${result.htmlFilesBlockedByFlag} HTML file(s) not published: a frontmatter ` +
          `flag is required and an HTML file cannot carry one`,
      );
    }

    // Every one of these means the built site differs from what Obsidian
    // shows, which is the one promise this plugin exists to keep.
    const privacyNotes = new Set(
      result.privacyLeaks.map((leak) => leak.sourcePath),
    );
    if (privacyNotes.size) {
      say(
        `WARNING: ${privacyNotes.size} unpublished note(s) appear on published pages, see the build report`,
      );
    }

    if (this.settings.site.failOnPrivacyLeak && privacyNotes.size) {
      say(`ABORTED: refusing to publish with ${privacyNotes.size} unpublished note(s) exposed`);
      return false;
    }

    // Always reported, whether or not it stops the publish. A shortened
    // Bases view is the quietest way this can be wrong: the table looks
    // perfectly well-formed and is simply missing rows. The page now says
    // so itself, so this is the operator's copy of the same fact.
    if (result.basesTruncated.length) {
      say(
        `${result.basesTruncated.length} bases view(s) published shortened, see the build report`,
      );
      for (const view of result.basesTruncated) say(`  shortened: ${view}`);
    }

    // Published as a note saying the view cannot be shown, which is honest
    // on the page but easy to miss from here, so it is named here too.
    if (result.basesUnhandled.length) {
      say(
        `${result.basesUnhandled.length} bases view(s) of an unsupported type published as a notice, see the build report`,
      );
      for (const view of result.basesUnhandled) say(`  unsupported: ${view}`);
    }

    if (this.settings.site.failOnTruncatedBase && result.basesTruncated.length) {
      say(
        `ABORTED: refusing to publish with ${result.basesTruncated.length} shortened bases view(s)`,
      );
      return false;
    }

    if (
      result.invalidNesting > 0 ||
      result.incompletePages > 0 ||
      result.loadingPlaceholders > 0
    ) {
      say(
        `ABORTED: ${result.invalidNesting} blocks would break on reparse, ${result.incompletePages} pages serialized incomplete, ${result.loadingPlaceholders} blocks still loading`,
      );
      for (const page of result.culprits.incomplete) say(`  incomplete: ${page}`);
      for (const page of result.culprits.loadingPlaceholders) {
        say(`  still loading: ${page}`);
      }
      for (const page of result.culprits.invalidNesting) {
        say(`  would break on reparse: ${page}`);
      }
      return false;
    }
    return true;
  }

  /**
   * What goes before a published page's URL in its comment key: nothing for
   * the main site, whose keys are what they always were, and an added
   * folder's site path for it. One at the root is "/", so that it is still
   * not the main site's.
   */
  private commentKeyPrefix(site: SiteSpec): string | undefined {
    if (site.main) return undefined;
    return site.at ? `${site.at}/` : "/";
  }

  /**
   * Who is publishing and to which repository, creating it on the first
   * publish. Shared by the main publish and the extra ones.
   */
  private async openRepo(client: GitHubClient, say: (line: string) => void): Promise<RepoInfo> {
    const { github } = this.settings;
    const viewer = await client.getViewer();
    say(`authenticated as ${viewer.login}`);

    let repo = await client.getRepo();
    if (!repo) {
      repo = await client.createRepo({
        private: github.private,
        description: "Published from Obsidian by vault-publisher.",
      });
      say(`created ${repo.full_name}`);
    } else {
      say(`using ${repo.full_name}`);
    }

    // A publish makes a handful of requests plus one blob per changed
    // binary, so a few hundred left is fine and a few dozen is not. Said
    // before the work starts, because failing half way through leaves the
    // branch committed and Pages rebuilding.
    const remaining = client.rateRemaining;
    if (remaining !== null && remaining < 100) {
      say(`WARNING: only ${remaining} GitHub API requests left this hour`);
    }
    return repo;
  }

  /** The main site's folder, or the root when the setting cannot be read. */
  private mainSiteFolder(): string {
    try {
      return normalizeArea(this.settings.github.siteFolder);
    } catch {
      return "";
    }
  }

  /**
   * The GitHub client for a publish, or null after saying what is missing.
   */
  private publishClient(): GitHubClient | null {
    const { github } = this.settings;
    // Said separately from the generic gate below: "your token is there but
    // unreadable" calls for restarting Obsidian, not for pasting a new token.
    if (!github.token && this.tokenState !== "none") {
      new Notice(
        `Vault Publisher: ${describeTokenState(this.tokenState) ?? "token unavailable"}`,
        12000,
      );
      return null;
    }
    if (!github.token || !github.owner || !github.repo) {
      new Notice("Vault Publisher: set the repository and token in settings first");
      return null;
    }
    return new GitHubClient({
      apiBase: github.apiBase,
      token: github.token,
      owner: github.owner,
      repo: github.repo,
    });
  }

  /** The end of a failed publish, worded the same for every kind. */
  private reportPublishFailure(e: unknown, log: string[], say: (line: string) => void): void {
    // The one failure with a specific remedy: nothing was committed, and
    // publishing again rebuilds against what is now on the branch.
    if (e instanceof BranchMovedError) {
      say("ABORTED: the branch moved while this publish was being prepared");
      say("nothing was committed -- publish again to rebuild against it");
      return;
    }
    const message =
      e instanceof GitHubError
        ? `${e.message} [status ${e.status}]`
        : e instanceof Error
          ? e.message
          : String(e);
    log.push(`FAILED: ${message}`);
    new Notice(`Vault Publisher failed: ${message}`, 8000);
  }

  /**
   * The part of a publish that is the same for every kind: compare what is
   * going out against what this publish sent last time, commit it into its
   * own folder of the site, and say what that came to.
   *
   * `files` are relative to `area`. Throws what the commit throws; the
   * caller's catch turns that into the log line and the notice.
   */
  private async commitToSite(
    client: GitHubClient,
    options: {
      files: PublishFile[];
      area: string;
      message: string;
      say: (line: string) => void;
      log: string[];
      /**
       * Which publish this is, written into its manifest: `MAIN_PUBLISH` or
       * an added folder's owner id. How a folder another publish left
       * behind, or one this publish used to be in, is told apart.
       */
      owner: string;
      /** Whether a manifest's owner is this publish, a past name of it included. */
      isOwn: (holder: string | undefined) => boolean;
      /** Runs once the last manifest is read, before anything is compared. */
      beforeDiff?: (previous: Manifest) => void;
      /**
       * For an added folder: refuse to take over files that are the main
       * site's own stylesheets, scripts and fonts, whatever the answer would
       * be. Replacing those breaks the main site at once.
       */
      protectMainSite?: boolean;
    },
  ): Promise<void> {
    const { github } = this.settings;
    const { files: built, area, say, log } = options;

    // Incremental: compare the bytes against what was published last time,
    // and point unchanged entries at blobs the branch already holds. Only
    // the upload shrinks; what is deleted is decided at the commit.
    //
    // The tip the diff is computed against. If the branch moves between
    // these reads and the commit below, the commit is refused rather than
    // made on top of something this publish never looked at -- another
    // device, a second window, a direct edit on GitHub.
    const baseSha = await client.getRef(github.branch);

    const [previousRaw, existingBlobs] = await Promise.all([
      client.readFile(github.branch, inArea(area, MANIFEST_PATH)),
      client.getTreeBlobs(github.branch, area),
    ]);
    const previous = parseManifest(previousRaw);
    // Whose the area is now. Another publish's, and every file in it is
    // that publish's until someone says otherwise -- including the hashes,
    // which only describe what it sent.
    const holder = manifestOwner(previousRaw);
    const ownedByAnother = holder !== undefined && !options.isOwn(holder);
    options.beforeDiff?.(previous);

    const diff = diffAgainstManifest(built, previous, existingBlobs);

    const files: PublishFile[] = [
      ...built,
      {
        path: MANIFEST_PATH,
        content: JSON.stringify({ ...diff.next, publish: options.owner }, null, 0),
      },
    ];

    if (previousRaw) {
      say(
        `${diff.changed.length} changed, ${diff.unchanged} unchanged` +
          (diff.removed.length ? `, ${diff.removed.length} removed` : ""),
      );
    }
    // Up to date only if the manifest already says whose it is: one written
    // before it did is rewritten once, to say so.
    if (
      diff.changed.length === 0 &&
      diff.removed.length === 0 &&
      previous.publish === options.owner
    ) {
      say("nothing to publish: the site is already up to date");
      return;
    }

    const commitWith = (takeOver: boolean) =>
      client.commitFiles({
        branch: github.branch,
        message: options.message,
        files,
        area,
        ensureRootNojekyll: Boolean(area),
        takeOver,
        ownedByAnother,
        expectedHeadSha: baseSha,
        // One request per changed file, so a whole-vault publish is a few
        // hundred of them. Said through `progress` rather than `say`, which
        // would put a few hundred notices on screen.
        onProgress: (done, total, path) => {
          this.progress?.(`Uploading ${path}`, done, total);
        },
      });

    let commit;
    try {
      commit = await commitWith(false);
    } catch (e) {
      if (!(e instanceof FolderTakenError)) throw e;
      // A question, not a failure: the folder holds files nobody here put
      // there, which is most often the main site's old copy of this.
      if (options.protectMainSite) {
        const main = this.mainSiteFolder();
        const own = e.files.filter((path) => {
          if (main && !path.startsWith(`${main}/`)) return false;
          return reservedPathReason(main ? path.slice(main.length + 1) : path) !== null;
        });
        if (own.length) {
          say(
            `ABORTED: ${e.area}/ holds the main site's own files (${own.slice(0, 3).join(", ")}` +
              `${own.length > 3 ? ", ..." : ""}), which this publish must not replace -- ` +
              "choose another site folder. Nothing was committed.",
          );
          return;
        }
      }
      const by = ownedByAnother && holder ? this.publishName(holder) : undefined;
      if (!(await confirmTakeover(this.app, e.area, e.files, by))) {
        say(`ABORTED: ${e.area ? `${e.area}/` : "the root"} was left as it was. Nothing was committed.`);
        return;
      }
      say(
        `replacing ${e.files.length} file(s) already in ` +
          `${e.area ? `${e.area}/` : "the root"}${by ? `, published there by ${by}` : ""}`,
      );
      commit = await commitWith(true);
    }
    say(`committed ${commit.commitSha.slice(0, 7)} to ${github.branch}`);
    // Folders another publish owns. Said, because "the site kept a folder
    // I did not publish" should never be a surprise.
    if (commit.leftAlone.length) {
      say(
        `left alone, published separately: ` +
          commit.leftAlone.map((folder) => `${folder}/`).join(", "),
      );
    }

    // Anything else on the branch, named so that a site folder changed in
    // settings does not leave the old copy behind unnoticed.
    const others = commit.otherPublishes.filter((folder) => folder !== area);
    if (others.length) {
      say(
        `also on ${github.branch}, not touched: ` +
          others.map((folder) => (folder ? `${folder}/` : "/ (the root)")).join(", "),
      );
    }
    if (commit.nojekyll === "added") say("added .nojekyll at the root of the branch");
    if (commit.nojekyll === "missing") {
      say(
        "WARNING: the root of the site has no .nojekyll, so Pages builds it with " +
          "Jekyll, which does not serve files or folders whose names start " +
          `with an underscore -- in ${area}/ as anywhere else`,
      );
    }

    await this.offerToRemoveOldCopies(client, {
      owner: options.owner,
      folders: [...commit.leftAlone, ...commit.otherPublishes].filter((f) => f !== area),
      say,
    });

  }

  /**
   * Pages, once every site is committed, and the address of each site.
   *
   * Each address is Pages' own plus the site's folder: Pages' address is
   * the root of the branch, which is the main site's only when the main
   * site is at the root.
   */
  private async announceSites(
    client: GitHubClient,
    sites: SiteSpec[],
    say: (line: string) => void,
    log: string[],
  ): Promise<void> {
    const pages = await this.servePages(client, this.settings.github.branch, say);
    const status = pages?.status ?? "building";
    for (const site of sites) {
      const siteUrl = pages?.html_url
        ? `${pages.html_url.replace(/\/*$/, "/")}${site.at ? `${site.at}/` : ""}`
        : "(see repo settings)";
      const label = sites.length > 1 ? `${this.siteLabel(site)}: ` : "";
      if (pages) say(`pages: ${label}${pages.html_url ? siteUrl : pages.url} (${status})`);
      log.push(`\nSite URL: ${label}${siteUrl}`);
    }
  }

  /**
   * Pages, after a publish has committed.
   *
   * Turned on when it is not set up at all, because then nothing else on
   * the branch has a say. Never re-pointed: Pages serving another branch or
   * folder is a decision about the whole site, which is not a publish's to
   * make, so it is reported instead. This is also what a publish at the root
   * always did in effect -- asking GitHub to turn Pages on while it served
   * another branch was answered with a 409, which then read as "the branch
   * moved, nothing was committed" after a commit that had landed.
   *
   * Nothing here throws: by now the files are committed, and a publish that
   * succeeded must not read as one that failed (see `enablePages`).
   */
  /** A publish as a person would name it, from what its manifest says. */
  private publishName(owner: string): string {
    if (owner === MAIN_PUBLISH) return "the main site";
    const row = this.settings.extraPublishes.find((r) => ownerIdFor(r) === owner);
    if (row) return `the added folder ${row.folder}`;
    if (owner.startsWith("publish-extra-")) return "an extra publish from version 0.4.0";
    return "an added folder no longer in settings";
  }

  /**
   * After a commit: any other folder on the branch whose manifest names this
   * publish is where it used to be, before its site folder changed. Nothing
   * else will ever remove it -- every publish, this one included, leaves a
   * claimed folder alone -- so it is offered here, once per folder per
   * publish, and kept unless the answer is yes.
   *
   * Nothing here throws: the publish has landed, and declining or failing
   * to tidy up after it must not read as the publish failing.
   */
  private async offerToRemoveOldCopies(
    client: GitHubClient,
    options: { owner: string; folders: string[]; say: (line: string) => void },
  ): Promise<void> {
    const { branch } = this.settings.github;
    const { say } = options;
    for (const folder of [...new Set(options.folders)].sort()) {
      try {
        const raw = await client.readFile(branch, inArea(folder, MANIFEST_PATH));
        if (manifestOwner(raw) !== options.owner) continue;
        const where = folder ? `${folder}/` : "the root";
        if (!(await confirmRemoveOldCopy(this.app, folder))) {
          say(`kept the old copy of this publish at ${where}`);
          continue;
        }
        const removed = await client.commitFiles({
          branch,
          message: `Remove the old copy at ${where} after it moved`,
          files: [],
          area: folder,
        });
        say(
          `removed the old copy at ${where} (${removed.deleted} file(s)), ` +
            `committed ${removed.commitSha.slice(0, 7)}`,
        );
      } catch (e) {
        say(
          `WARNING: could not remove the old copy at ${folder ? `${folder}/` : "the root"}: ` +
            (e instanceof Error ? e.message : String(e)),
        );
      }
    }
  }

  private async servePages(
    client: GitHubClient,
    branch: string,
    say: (line: string) => void,
  ): Promise<PagesInfo | null> {
    try {
      const live = await client.getPages();
      const source = live.source;
      if (source && (source.branch !== branch || source.path !== "/")) {
        say(
          `WARNING: Pages serves ${source.branch}${source.path === "/" ? "" : ` ${source.path}`}, ` +
            `not ${branch}, so this publish is committed but not on the site. ` +
            "Change it in the repository's Pages settings.",
        );
      }
      return live;
    } catch (e) {
      if (!(e instanceof GitHubError && e.status === 404)) {
        say(`WARNING: could not read the Pages settings: ${e instanceof Error ? e.message : String(e)}`);
        return null;
      }
    }
    try {
      return await client.enablePages(branch);
    } catch (e) {
      say(`WARNING: could not turn on Pages: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }

  private async writePublishLog(log: string[]): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(OUTPUT_FOLDER))) await adapter.mkdir(OUTPUT_FOLDER);
    await adapter.write(
      normalizePath(`${OUTPUT_FOLDER}/publish-log.md`),
      ["# Publish log", "", `Run: ${new Date().toISOString()}`, "", ...log.map((l) => `- ${l}`)].join(
        "\n",
      ),
    );
  }

  /**
   * The build report, for every site one build or publish made: the main
   * site, then each added folder under its own heading.
   */
  private async writeBuildReport(
    reports: Array<{ label: string; result: BuildResult }>,
  ): Promise<void> {
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(OUTPUT_FOLDER))) await adapter.mkdir(OUTPUT_FOLDER);
    const lines: string[] = ["# Build report", "", `Run: ${new Date().toISOString()}`];
    for (const { label, result } of reports) {
      const own = this.reportLines(result);
      if (reports.length === 1) {
        lines.push(...own);
        continue;
      }
      lines.push("", `## ${label}`, "");
      lines.push(...own.map((line) => (line.startsWith("## ") ? `#${line}` : line)));
    }
    await adapter.write(normalizePath(`${OUTPUT_FOLDER}/build-report.md`), lines.join("\n"));
  }

  private reportLines(result: BuildResult): string[] {
    const lines: string[] = [];
    lines.push(`Pages: ${result.pages.length}, files: ${result.files.length}`);
    lines.push(`Total: ${Math.round(result.totalMs)}ms`);
    lines.push(`Blocks that would break on reparse: ${result.invalidNesting}`);
    lines.push(`Pages serialized incomplete: ${result.incompletePages}`);
    for (const page of result.culprits.incomplete) lines.push(`- ${page}`);
    lines.push(`Blocks still showing a loading placeholder: ${result.loadingPlaceholders}`);
    // Said whether or not it worked. A stylesheet that did not load looks
    // from the site exactly like one whose rules do not work, and the
    // skipped list below carries the reason when there is one.
    if (result.customCss) {
      lines.push(
        `Custom stylesheet: ${result.customCss.path} ` +
          `(${result.customCss.bytes} bytes), appended to assets/site.css`,
      );
    } else if (normalizeCustomCssPath(this.settings.site.customCssPath)) {
      lines.push("Custom stylesheet: named in settings but not used -- see Skipped below");
    }
    lines.push(
      `Media files: ${result.assetsPublished} (${Math.round(result.assetBytes / 1024)} KB)` +
        (result.assetsUnresolved.length
          ? `, ${result.assetsUnresolved.length} unresolved`
          : ""),
    );
    // An added folder inside this one is its own site, so its files are not
    // in this one's counts. Said so a smaller site is not a surprise.
    if (result.elsewhere.length) {
      lines.push("Added folders inside this one, published as sites of their own:");
      for (const row of result.elsewhere) {
        lines.push(
          `- \`${row.folder}\`, at ${row.at ? `${row.at}/` : "the root"}: ` +
            `${row.leftOut} file(s) left out of this site`,
        );
      }
    }
    if (result.dependencies.files) {
      lines.push(
        `Left out as installed dependencies: ${result.dependencies.files} file(s) in ` +
          `${result.dependencies.folders.length} folder(s)`,
      );
      for (const folder of result.dependencies.folders.slice(0, 10)) {
        lines.push(`- \`${folder}\``);
      }
      if (result.dependencies.folders.length > 10) {
        lines.push(`- and ${result.dependencies.folders.length - 10} more`);
      }
      lines.push(
        "These are code rather than content: a package's `README.md` is not a " +
          "note and its bundled demo is not a page. Nothing inside them is " +
          "published, and a file one of your own pages *references* is still " +
          "carried beside it.",
      );
    }
    if (result.wholeFolders.length) {
      lines.push(
        `Published whole: ${result.wholeFolderFiles} file(s) carried from ` +
          `${result.wholeFolders.length} folder(s), ${formatBytes(result.wholeFolderBytes)}`,
      );
      for (const tally of result.wholeFolders) {
        const where =
          tally.at === null
            ? ""
            : tally.at === ""
              ? ", at the front page of the site"
              : `, at \`/${tally.at}/\``;
        lines.push(
          tally.count
            ? `- \`${tally.entry}\`: ${tally.count} file(s), ` +
                `${formatBytes(tally.bytes)}${where}`
            : `- \`${tally.entry}\`: nothing -- no file in the vault is inside it`,
        );
      }
      lines.push(
        "Everything in these folders is published whether or not anything " +
          "references it, which is what a built application needs: a lazily " +
          "loaded chunk is named only inside the JavaScript, so no scan will " +
          "find it. Each folder's own pages are counted with the pages above.",
      );
      if (result.wholeFolders.some((tally) => !tally.count)) {
        lines.push(
          "A folder that matched nothing is either a path with a typo in it " +
            "or a build that has not been run yet -- the two look identical " +
            "from here.",
        );
      }
      /*
       * The near miss, which the count above cannot show.
       *
       * A folder aimed one level above the build -- `dist/app` where the
       * build wrote `dist/app/browser` -- publishes every file correctly
       * and serves nothing at its own address, because the page is one
       * folder further down. Healthy count, healthy bytes, 404.
       */
      const headless = result.wholeFolders.filter((tally) => tally.count && !tally.hasIndex);
      if (headless.length) {
        lines.push(
          "",
          `**${headless.length} folder(s) published files but no \`index.html\` at ` +
            "the top.** Opening where they were published gives a 404 rather " +
            "than a page: the folder named is one level above the build. " +
            "Point it at the folder that holds `index.html` -- for Angular " +
            "that is usually a `browser` subfolder of the configured " +
            "`outputPath`.",
          "",
        );
        for (const tally of headless) lines.push(`- \`${tally.entry}\``);
      }
    }

    if (result.excluded.length) {
      const kept = result.excluded.reduce((n, row) => n + row.count, 0);
      lines.push(
        `Left out by excluded folders: ${kept} file(s) across ` +
          `${result.excluded.length} entr${result.excluded.length === 1 ? "y" : "ies"}`,
      );
      for (const row of result.excluded) {
        // An entry that excluded nothing is the one worth reading: it is
        // almost always a path that is not in the vault, and a setting for
        // keeping things out has no other way of saying it did not work.
        lines.push(
          `- \`${row.entry}\` — ${row.count === 0 ? "**nothing matched this path**" : `${row.count} file(s)`}`,
        );
      }
    }

    lines.push("");

    lines.push(
      "| Page | url | render ms | total ms | pending | incomplete | guarded | errored | unresolved links |",
    );
    lines.push("|---|---|---|---|---|---|---|---|---|");
    for (const p of result.pages) {
      lines.push(
        `| ${p.title} | ${p.url} | ${Math.round(p.renderMs)} | ${Math.round(p.totalMs)} | ${p.pending} | ${p.incomplete} | ${p.guarded} | ${p.errored} | ${p.unresolvedTargets.join(", ")} |`,
      );
    }

    const reasons = new Map<string, { n: number; ms: number }>();
    for (const page of result.pages) {
      const row = reasons.get(page.settleReason) ?? { n: 0, ms: 0 };
      row.n++;
      row.ms += page.totalMs;
      reasons.set(page.settleReason, row);
    }
    if (reasons.size) {
      lines.push("", "## How notes finished", "");
      lines.push("| reason | notes | total s | mean ms |");
      lines.push("|---|---|---|---|");
      for (const [reason, row] of [...reasons].sort((a, b) => b[1].ms - a[1].ms)) {
        lines.push(
          `| ${reason} | ${row.n} | ${(row.ms / 1000).toFixed(1)} | ${Math.round(row.ms / row.n)} |`,
        );
      }
      lines.push(
        "",
        "`fast-path` and `content-complete` finish from the content. `quiet` and",
        "`timeout` finish from a clock, and a hidden window clamps clocks to one",
        "wake-up a minute, so those two are where a backgrounded build loses time.",
      );
    }

    const drift = result.drift;
    if (drift && drift.ratio !== null) {
      lines.push("", "## Drift", "");
      lines.push(
        `Control notes: ${drift.samples.length} (identical, no async content)`,
      );
      lines.push(`First third: ${Math.round(drift.firstMs ?? 0)}ms mean render`);
      lines.push(`Last third:  ${Math.round(drift.lastMs ?? 0)}ms mean render`);
      lines.push(`Ratio: ${drift.ratio.toFixed(2)}x`);
      if (drift.heapGrowthBytes !== null) {
        lines.push(`Heap growth: ${formatBytes(drift.heapGrowthBytes)}`);
      }
      lines.push(
        drift.degraded
          ? "\n**DEGRADED.** The build slowed as it ran, so every other timing here is suspect."
          : "\nStable. Render time did not drift materially across the build.",
      );
      lines.push("", "| # | control | render ms | heap |");
      lines.push("|---|---|---|---|");
      for (const s of drift.samples) {
        lines.push(
          `| ${s.index} | ${s.path.split("/").pop()} | ${Math.round(s.renderMs)} | ${s.heapBytes === null ? "-" : formatBytes(s.heapBytes)} |`,
        );
      }
    }

    if (result.privacyLeaks.length) {
      const byNote = new Map<string, { kinds: Set<string>; pages: Set<string> }>();
      for (const leak of result.privacyLeaks) {
        const row = byNote.get(leak.sourcePath) ?? { kinds: new Set(), pages: new Set() };
        row.kinds.add(leak.kind);
        row.pages.add(leak.page);
        byNote.set(leak.sourcePath, row);
      }
      lines.push("", "## Privacy", "");
      lines.push(
        `**${byNote.size} unpublished note(s) appear on published pages.**`,
        "",
        "A query inside a published note reaches the whole vault, so it can print",
        "the name or fields of a note that is not itself published.",
        "",
        "| unpublished note | appears as | on pages |",
        "|---|---|---|",
      );
      for (const [note, row] of byNote) {
        lines.push(
          `| ${note} | ${Array.from(row.kinds).join(", ")} | ${Array.from(row.pages).slice(0, 4).join(", ")}${row.pages.size > 4 ? ` +${row.pages.size - 4}` : ""} |`,
        );
      }
    }

    const basesPages = result.pages.filter((p) => p.bases.views > 0);
    if (basesPages.length) {
      lines.push("", "## Bases", "");
      lines.push(
        "| Page | views | read from data | tables | cards | lists | rows | input values recovered | measurement rows dropped | unhandled |",
      );
      lines.push("|---|---|---|---|---|---|---|---|---|---|");
      for (const p of basesPages) {
        const b = p.bases;
        lines.push(
          `| ${p.title} | ${b.views} | ${b.fromApi} | ${b.tables} | ${b.cards} | ${b.lists} | ${b.rows} | ${b.inputValues} | ${b.measurementDropped} | ${b.unhandled.join(", ") || "-"} |`,
        );
      }
      if (result.basesTruncated.length) {
        lines.push("", "Truncated views (emitted/total):", "");
        for (const v of result.basesTruncated) lines.push(`- ${v}`);
      }
      if (result.basesUnhandled.length) {
        lines.push("", "Unsupported views, published as a notice:", "");
        for (const v of result.basesUnhandled) lines.push(`- ${v}`);
      }
    }

    const html = result.htmlFiles;
    if (html.published || result.htmlFilesBlockedByFlag || result.htmlFilesNotEnabled) {
      lines.push("", "## HTML files published as-is", "");
      lines.push(
        `Pages: ${html.published}, referenced files carried: ${html.companions} ` +
          `(${formatBytes(html.companionBytes)})`,
      );
      lines.push("");
      lines.push(
        "These are published byte for byte, at their own path, with the files they",
        "reference copied to matching paths. Nothing else in this report applies to",
        "them: they are not rendered, not wrapped in the site's shell, not scanned",
        "for content from unpublished notes, and not styled by the site's CSS.",
      );
      if (html.publishedPages.length) {
        lines.push(
          "",
          "**Where each one went.** Each of these has a row in the site's file",
          "tree, under the folder its path puts it in, labelled with the page's own",
          "`<title>` and marked with the angle-bracket icon -- so the tree is the",
          "whole published vault, and the site's search finds these pages too.",
          "",
          "The rest of the navigation is notes only: no browse entry, no tag page,",
          "no graph node, and no place in the recently-updated list. Those are all",
          "claims about a note -- a date the author wrote, tags, an outline, what",
          "links here -- and an as-is page has none of them. The list below stays",
          "because the tree shows that a page is published without saying where it",
          "went, and this is the only place that mapping is written down.",
          "",
        );
        for (const page of html.publishedPages) lines.push(`- ${page}`);
      }
      if (result.htmlFilesNotEnabled) {
        lines.push(
          "",
          `**${result.htmlFilesNotEnabled} HTML file(s) in scope were not published.** ` +
            "**Publish HTML files as-is** is off, which is its default: a vault " +
            "scoped whole usually holds HTML nobody wrote as a web page. Turn it " +
            "on in settings to publish these.",
        );
      }
      if (result.htmlFilesBlockedByFlag) {
        lines.push(
          "",
          `**${result.htmlFilesBlockedByFlag} HTML file(s) were not published.** ` +
            "A frontmatter flag is required to publish, and an HTML file has no " +
            "frontmatter to carry it. Clear the flag to publish them, or leave it " +
            "set and publish them from a folder scope instead.",
        );
      }
      if (html.localResourceUrls.length) {
        lines.push(
          "",
          `**${html.localResourceUrls.length} page(s) hold an \`app://\` URL.** That is ` +
            "Obsidian's own resource scheme: it contains the absolute path of your " +
            "vault, so your home directory and account name, and it resolves for " +
            "nobody but you. These pages are published as written, so this one is " +
            "yours to fix:",
          "",
        );
        for (const page of html.localResourceUrls) lines.push(`- ${page}`);
      }
      if (html.appShells.length) {
        lines.push(
          "",
          `**${html.appShells.length} page(s) are an application's shell with none ` +
            "of its code.** Each one holds the element a framework mounts into and " +
            "no `<script>` at all, which means it is the `src/index.html` of a " +
            "project rather than a page: the application's entry point is named in " +
            "`angular.json` or `vite.config`, never in the HTML, so there is " +
            "nothing here to publish and nothing here that compiles. Publish what " +
            "your build produces instead -- `ng build --base-href ./`, " +
            "`vite build --base=./`, or `\"homepage\": \".\"` for create-react-app " +
            "-- and point the site at the folder *above* the output, so the app " +
            "keeps its own `assets/` folder. Published as it is, this file loads " +
            "and shows an empty page, which is the one failure nothing else in " +
            "this report can see: everything about publishing it worked.",
          "",
        );
        for (const page of html.appShells) lines.push(`- ${page}`);
      }
      if (html.baseHrefs.length) {
        lines.push(
          "",
          `**${html.baseHrefs.length} page(s) set a \`<base href>\` that will not find ` +
            "their own files.** This is the one that looks like nothing is wrong: " +
            "every reference on such a page can be relative, so every file it " +
            "needs is published beside it, and the browser then resolves all of " +
            "them somewhere else and the page is blank. A build with a relative " +
            "base and one without produce output that is otherwise identical.",
          "",
        );
        for (const page of html.baseHrefs) lines.push(`- ${page}`);
      }
      if (html.unreferenced.length) {
        const count = html.unreferenced.reduce((n, group) => n + group.files.length, 0);
        lines.push(
          "",
          `**${count} file(s) sit beside a published page and were not published.** ` +
            "A page takes with it the files its HTML names in `src`, `href`, " +
            "`srcset` or a CSS `url()`. A path its script builds while it runs -- " +
            "`\"img/\" + name + \".jpg\"` -- is never seen, so that file stays " +
            "behind and the page shows a broken image or fails to load its data. " +
            "If the page needs these, add its folder to **Publish folders whole** " +
            "in settings and publish again. If it does not, there is nothing to do.",
        );
        if (this.settings.publishPassword) {
          lines.push(
            "",
            "This site is password-locked. Files published this way are served " +
              "to the page by the site's service worker once it is unlocked, " +
              "which needs https (GitHub Pages has it) and a browser that allows " +
              "service workers. Some private windows do not, and there a file a " +
              "script asks for after the page opens will still fail.",
          );
        }
        for (const group of html.unreferenced) {
          lines.push(
            "",
            `- \`${group.folder || "(vault root)"}\`, beside ` +
              group.pages.map((page) => `\`${page}\``).join(", "),
          );
          const shown = group.files.slice(0, 20);
          for (const file of shown) lines.push(`  - ${file}`);
          if (group.files.length > shown.length) {
            lines.push(`  - ...and ${group.files.length - shown.length} more`);
          }
        }
      }
      if (html.unresolved.length) {
        lines.push(
          "",
          "References that will not reach what the file meant by them -- from a",
          "page, or from a stylesheet one of them carries. Each is published",
          "exactly as written, so these are yours to fix:",
          "",
        );
        for (const reference of html.unresolved.slice(0, 40)) lines.push(`- ${reference}`);
        if (html.unresolved.length > 40) {
          lines.push(`- ... and ${html.unresolved.length - 40} more`);
        }
      }
    }

    if (result.skipped.length) {
      lines.push("", "## Skipped", "");
      for (const s of result.skipped) lines.push(`- ${s.path}: ${s.reason}`);
    }
    return lines;
  }

  // -- render timings ------------------------------------------------------

  /**
   * Renders every note in the publish scope and reports what each step cost.
   *
   * The scope is the one already chosen in settings rather than a folder of
   * its own. A diagnostic that reads somewhere else measures a vault nobody
   * is publishing, and the question this answers -- why is my publish slow,
   * or why did that note come out hollow -- is only ever about the notes
   * that actually go out.
   */
  private async runRenderReport(): Promise<void> {
    if (!isScopeChosen(this.settings.site)) {
      new Notice(
        "Vault Publisher: choose what to publish in settings first.",
        6000,
      );
      return;
    }

    const app = this.app as App & { plugins?: { plugins?: Record<string, unknown> } };
    const started = performance.now();
    const scope = this.settings.site.folder ?? "";

    new Notice("Vault Publisher: starting");

    const dataviewReady = await waitForDataviewIndex(app as never);
    /*
     * The notes the publish would render, through the selector the publish
     * uses, rather than a scope filter of this report's own.
     *
     * The doc comment above has always claimed this measures the notes that
     * actually go out, and a scope filter is not that: it rendered the
     * build's own output folders, hidden folders, folders the author
     * excluded, notes a frontmatter flag keeps out -- and, worst of all for
     * a report whose question is "why is my publish slow", every `README.md`
     * in a `node_modules`. The diagnostic for a slow build was the slowest
     * thing in the plugin. One selector, so the two cannot disagree about
     * what is being published.
     */
    const files = selectNotes(this.app, this.settings.site);

    if (!files.length) {
      new Notice(
        scope === ""
          ? "Vault Publisher: no notes in this vault"
          : `Vault Publisher: no notes under ${scope}/`,
      );
      return;
    }

    const host = createRenderHost();
    const reports: NoteReport[] = [];

    try {
      for (const file of files) {
        const render = await renderFile(this.app, file, host);
        reports.push({ render, probes: probeHtml(render.html) });
      }
    } finally {
      host.remove();
    }

    const css = probeStylesheets();
    const elapsed = performance.now() - started;

    await this.writeOutput(reports, {
      dataviewReady,
      css,
      elapsedMs: elapsed,
      pluginIds: Object.keys(app.plugins?.plugins ?? {}),
      obsidianVersion: apiVersion,
    });

    new Notice(
      `Vault Publisher: ${reports.length} notes in ${Math.round(elapsed)}ms. See ${OUTPUT_FOLDER}/report.md`,
    );
  }

  private async writeOutput(
    reports: NoteReport[],
    meta: {
      dataviewReady: boolean;
      css: ReturnType<typeof probeStylesheets>;
      elapsedMs: number;
      pluginIds: string[];
      obsidianVersion: string;
    },
  ): Promise<void> {
    const adapter = this.app.vault.adapter;
    const dir = normalizePath(OUTPUT_FOLDER);
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);

    for (const { render } of reports) {
      const name = render.path.replace(/[/\\]/g, "__").replace(/\.md$/, "");
      await adapter.write(normalizePath(`${dir}/${name}.html`), render.html);
    }

    await adapter.write(normalizePath(`${dir}/report.md`), buildReport(reports, meta));
    await adapter.write(
      normalizePath(`${dir}/report.json`),
      JSON.stringify({ meta, reports }, null, 2),
    );
  }
}

function verdictMark(v: ProbeResult["verdict"]): string {
  const marks: Record<string, string> = {
    ok: "OK",
    partial: "PARTIAL",
    empty: "EMPTY",
    error: "ERROR",
    blocked: "BLOCKED",
  };
  return marks[v] ?? "-";
}

function buildReport(
  reports: NoteReport[],
  meta: {
    dataviewReady: boolean;
    css: ReturnType<typeof probeStylesheets>;
    elapsedMs: number;
    pluginIds: string[];
    obsidianVersion: string;
  },
): string {
  const lines: string[] = [];
  lines.push("# Render timings report", "");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push(`Obsidian API version: ${meta.obsidianVersion}`);
  lines.push(`Dataview index ready before rendering: ${meta.dataviewReady}`);
  lines.push(`Enabled plugins: ${meta.pluginIds.join(", ") || "(none)"}`);
  lines.push(`Total time: ${Math.round(meta.elapsedMs)}ms for ${reports.length} notes`);
  lines.push("");

  lines.push("## Per note", "");
  lines.push(
    "| Note | total ms | render | settle | assets | normalize | serialize | mutations | skipped wait | <p> fixed | still invalid |",
  );
  lines.push("|---|---|---|---|---|---|---|---|---|---|---|");
  for (const { render } of reports) {
    const r = (n: number) => Math.round(n);
    lines.push(
      `| ${render.path} | ${r(render.totalMs)} | ${r(render.renderMs)} | ${r(render.settle.elapsedMs - render.settle.assetMs)} | ${r(render.settle.assetMs)} | ${r(render.normalizeMs)} | ${r(render.serializeMs)} | ${render.settle.mutations} | ${render.settle.skipped} | ${render.normalize.paragraphsRewritten} | ${render.normalize.remaining} |`,
    );
  }
  lines.push("");

  const errored = reports.filter((r) => r.render.error);
  if (errored.length) {
    lines.push("### Render errors", "");
    for (const { render } of errored) {
      lines.push(`- ${render.path}: ${render.error?.split("\n")[0]}`);
    }
    lines.push("");
  }

  lines.push("## Feature probes", "");
  const featureIds = Array.from(
    new Set(reports.flatMap((r) => r.probes.map((p) => p.id))),
  );
  lines.push(`| Note | ${featureIds.join(" | ")} |`);
  lines.push(`|---|${featureIds.map(() => "---").join("|")}|`);
  for (const { render, probes } of reports) {
    const cells = featureIds.map((id) => {
      const p = probes.find((x) => x.id === id);
      if (!p || p.verdict === "missing") return "-";
      const detail = Object.entries(p.breakdown)
        .map(([v, n]) => `${n} ${v}`)
        .join(", ");
      return `${verdictMark(p.verdict)} (${detail})`;
    });
    lines.push(`| ${render.path} | ${cells.join(" | ")} |`);
  }
  lines.push("");

  const problems = reports.flatMap(({ render, probes }) =>
    probes
      .filter((p) => p.verdict !== "ok" && p.verdict !== "missing")
      .map((p) => `- ${render.path} / ${p.id}: ${p.verdict} - ${p.note}`),
  );
  if (problems.length) {
    lines.push("### Problems", "", ...problems, "");
  }

  lines.push("## Static hazards", "");
  lines.push(
    "| Note | inline handlers | css vars | app:// urls | controls | data-* | embeds emptied by reparse |",
  );
  lines.push("|---|---|---|---|---|---|---|");
  for (const { render } of reports) {
    const h = findStaticHazards(render.html);
    lines.push(
      `| ${render.path} | ${h.inlineHandlers} | ${h.cssVarReferences} | ${h.appUrls} | ${h.interactiveControls} | ${h.rehydrationHooks} | ${countInvalidNesting(render.html)} |`,
    );
  }
  lines.push("");

  lines.push("## Stylesheets", "");
  lines.push(
    `${meta.css.readableSheets} of ${meta.css.totalSheets} sheets readable, ${meta.css.totalRules} rules total.`,
    "",
  );
  lines.push("| Origin | Source | Rules | Error |");
  lines.push("|---|---|---|---|");
  for (const s of meta.css.sheets) {
    lines.push(
      `| ${s.origin} | ${s.source.slice(0, 80)} | ${s.rules ?? "-"} | ${s.error ?? ""} |`,
    );
  }

  return lines.join("\n");
}

/**
 * A GitHub refusal, said in terms of what to change.
 *
 * `GitHubError` already carries GitHub's own message, which is accurate and
 * frequently useless: "Not Found" for a repository the token cannot see is
 * true and tells nobody what to do about it. The three statuses worth
 * translating are the three that are nearly always a setting.
 */
function relayFailure(error: unknown, where: string): string {
  const status =
    error instanceof GitHubError || error instanceof TrackerError
      ? error.status
      : null;

  if (status === 401) return `the token was rejected by ${where}`;
  if (status === 403) return `the token is not allowed to file in ${where}`;
  if (status === 404) return `${where} is not there, or the token cannot see it`;
  if (status === 410) return `issues are turned off in ${where}`;
  return error instanceof Error ? error.message : String(error);
}

/** The target in the words somebody would use for it. */
function describeTarget(target: RelayTarget): string {
  if (target.provider === "github") return `${target.owner}/${target.repo}`;
  if (target.provider === "jira") return `${target.project} on ${hostOf(target.site)}`;
  return `Asana project ${target.project}`;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}
