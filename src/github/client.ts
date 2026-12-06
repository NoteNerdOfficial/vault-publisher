import type { SharedIssue } from "../overlay/shared";
import { requestUrl, RequestUrlResponse } from "obsidian";
import { bodyText, describeNotJson, jsonBody } from "../platform/response";
import { encodeUrlPath } from "../publish/urls";
import { findPublishes, inArea, isWithin, normalizeArea, planArea, type AreaPlan } from "./treePlan";

/**
 * Pushing a built site to GitHub without git, and without Actions.
 *
 * Three constraints drove this.
 *
 * Corporate networks often block GitHub Actions, and a build that runs in CI
 * is useless to us anyway: only a running Obsidian can render Dataview. So we
 * commit the *built* site and let Pages serve the branch directly, which
 * needs no workflow file and no `workflow` token scope.
 *
 * There is no git binary to rely on either -- Obsidian ships none, and a
 * corporate machine may not have one. The Git Data API covers it: blobs, a
 * tree, a commit, one ref update. That also makes a publish atomic, which
 * matters for a shared team repo where two people might publish at once.
 *
 * And requests go through Obsidian's `requestUrl` rather than `fetch`, since
 * that bypasses the renderer's CORS rules and honours system proxy settings.
 *
 * On a corporate network the thing that answers is not always GitHub. An
 * Enterprise Server behind a sign-on portal answers with the portal's login
 * page, which is not JSON and sometimes not even an error, so the body is
 * read through `platform/response` rather than by reaching for `.json`.
 */

/** Blob mode for a regular file. Git's other modes are not needed here. */
const FILE_MODE = "100644";

/**
 * The hint to give when the answer was a web page rather than the API.
 *
 * For GitHub that is nearly always one of two things: an Enterprise Server
 * whose API root was given as the site rather than as the API, or a sign-on
 * portal in front of it.
 */
const ENTERPRISE_HINT =
  "An Enterprise Server's API root ends in /api/v3, and is not the address " +
  "its web interface is at.";

export interface GitHubConfig {
  /** Host API root. Non-default values are what support GitHub Enterprise
   * Server, e.g. https://github.acme.com/api/v3 */
  apiBase: string;
  token: string;
  owner: string;
  repo: string;
}

export const GITHUB_COM_API = "https://api.github.com";

/** A file to publish. Text goes inline into the tree; binary needs a blob. */
export interface PublishFile {
  /** Path within the repository, with no leading slash. */
  path: string;
  content: string | ArrayBuffer;
  /**
   * Blob already in the repository holding exactly this content.
   *
   * When set, the tree entry points at it and the bytes are not sent again.
   * The tree stays complete either way, so a file simply absent from it is
   * still deleted; only the upload is skipped, never the entry.
   */
  existingSha?: string;
}

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
    /** Remaining core rate limit, when the response reported one. */
    readonly rateRemaining: number | null = null,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/**
 * The branch moved between preparing a publish and committing it.
 *
 * Its own class because it is the one failure with a specific remedy --
 * nothing was committed, so publishing again is right -- and a 409 alone
 * does not say it: Pages answers 409 too, after the commit has landed.
 */
export class BranchMovedError extends GitHubError {
  constructor(message: string) {
    super(message, 409, null);
    this.name = "BranchMovedError";
  }
}

/**
 * A publish into a folder that already holds files no publish to that
 * folder put there. Nothing was committed.
 *
 * Its own class because it is a question rather than a dead end: the files
 * are most often the main site's old copy of what is now published on its
 * own, and the caller can offer to take the folder over (`takeOver`).
 */
export class FolderTakenError extends Error {
  constructor(
    readonly area: string,
    /** Branch paths already in the folder. */
    readonly files: string[],
  ) {
    const shown = files.slice(0, 5).join(", ");
    const more = files.length > 5 ? `, and ${files.length - 5} more` : "";
    super(
      `${area}/ already holds ${files.length} file(s) that no publish to ` +
        `${area}/ put there (${shown}${more}), and publishing there would ` +
        "delete them. Choose another site folder. Nothing was committed.",
    );
    this.name = "FolderTakenError";
  }
}

/** What `GET /user` answers that a publish uses. */
export interface Viewer {
  login: string;
  /** The account's number, which GitHub's noreply addresses begin with. */
  id?: number;
}

/**
 * The account's GitHub noreply address, which GitHub ties to the account
 * without showing anyone a real one.
 *
 * On github.com it is `<id>+<login>@users.noreply.github.com`. On a server of
 * its own the domain follows the server's host -- the API's host with any
 * leading `api.` dropped -- which is GitHub's pattern there as well. Without
 * an id it falls back to the login alone, which GitHub also accepts.
 */
export function noreplyAddress(viewer: Viewer, apiBase: string): string {
  let host = "github.com";
  try {
    const url = new URL(apiBase);
    host = url.hostname === "api.github.com" ? "github.com" : url.hostname.replace(/^api\./, "");
  } catch {
    // An unreadable base reached GitHub anyway to get here; github.com it is.
  }
  const local = typeof viewer.id === "number" ? `${viewer.id}+${viewer.login}` : viewer.login;
  return `${local}@users.noreply.${host}`;
}

export class GitHubClient {
  constructor(private readonly config: GitHubConfig) {}

  private lastRateRemaining: number | null = null;

  /**
   * Requests left in the hour, as of the last response, or null if this host
   * does not report it. Read after the preflight calls so a publish can warn
   * before it starts uploading rather than fail part way through.
   */
  get rateRemaining(): number | null {
    return this.lastRateRemaining;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
  ): Promise<T> {
    const url = path.startsWith("https://")
      ? path
      : `${this.config.apiBase}${path}`;

    let response: RequestUrlResponse;
    try {
      response = await requestUrl({
        url,
        method,
        headers: {
          Authorization: `Bearer ${this.config.token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "Content-Type": "application/json",
          // Without these a second publish fails with "Update is not a fast
          // forward". GitHub serves refs with an ETag, the HTTP stack
          // answers the next read from cache, and the branch tip we commit
          // against is the one from *before* the previous publish moved it.
          // Measured: two publishes sixteen seconds apart, the second
          // rejected. A stale read here is not a slow cache, it is a wrong
          // parent commit.
          "Cache-Control": "no-cache, no-store, max-age=0",
          Pragma: "no-cache",
          "If-None-Match": "",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        // We handle non-2xx ourselves so the error carries GitHub's own
        // message, which is far more useful than a generic status failure.
        throw: false,
      });
    } catch (e) {
      // A genuine transport failure: offline, DNS, TLS interception, a proxy
      // refusing the connection. Worth distinguishing from an API rejection.
      throw new GitHubError(
        `Could not reach ${url}: ${e instanceof Error ? e.message : String(e)}`,
        0,
        null,
      );
    }

    const rateRemaining = parseRate(response.headers);
    // Every response carries this, and until now it was read and thrown away
    // unless the request failed -- so a publish could not warn before it ran
    // out, only explain afterwards.
    if (rateRemaining !== null) this.lastRateRemaining = rateRemaining;

    // Read before the status is judged: a refusal by the API reads nothing
    // like something else answering in its place, and only one of the two
    // has a message in it worth repeating.
    const answer = jsonBody(response);
    const text = bodyText(response);
    // Not JSON, and not empty either: whatever answered, it was not the API.
    // An empty body is left to fall through, because that is a 204 and the
    // statuses below already describe it.
    if (answer === undefined && text.trim()) {
      throw new GitHubError(
        describeNotJson(text, url, response.status, ENTERPRISE_HINT),
        response.status,
        text.slice(0, 500),
        rateRemaining,
      );
    }

    if (response.status >= 400) {
      const apiMessage =
        (answer as { message?: string } | undefined)?.message ??
        `HTTP ${response.status}`;
      // A 403 with nothing left in the quota is a rate limit, not a
      // permissions problem, and GitHub's own message says "rate limit
      // exceeded" only sometimes. Saying when it refills is the useful part.
      const exhausted =
        rateRemaining === 0 &&
        (response.status === 403 || response.status === 429);
      const reset = exhausted ? parseRateReset(response.headers) : null;
      const message = exhausted
        ? `GitHub API rate limit reached${reset ? `, refills at ${reset}` : ""}. Nothing was committed.`
        : `${method} ${path} failed: ${apiMessage}`;
      throw new GitHubError(message, response.status, answer ?? text, rateRemaining);
    }

    return answer as T;
  }

  // -- repository and Pages setup ------------------------------------------

  async getRepo(): Promise<RepoInfo | null> {
    try {
      return await this.request<RepoInfo>(
        "GET",
        `/repos/${this.config.owner}/${this.config.repo}`,
      );
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }

  /**
   * Creates the repository under the authenticated user. `autoInit` gives it
   * a first commit, which matters because an empty repository has no ref for
   * a commit to descend from.
   */
  async createRepo(options: {
    private: boolean;
    description?: string;
  }): Promise<RepoInfo> {
    return this.request<RepoInfo>("POST", "/user/repos", {
      name: this.config.repo,
      private: options.private,
      description: options.description,
      auto_init: true,
    });
  }

  /**
   * Points Pages at a branch. This is the step that replaces a deploy
   * workflow: GitHub serves the committed files as they are.
   */
  async enablePages(branch: string, path: "/" | "/docs" = "/"): Promise<PagesInfo> {
    try {
      return await this.request<PagesInfo>(
        "POST",
        `/repos/${this.config.owner}/${this.config.repo}/pages`,
        { source: { branch, path } },
      );
    } catch (e) {
      /*
       * Ask what is actually true before reporting a failure.
       *
       * 409 is the documented "already on", and was the only case handled
       * here. But this endpoint also answers 500 while having done the work,
       * which is not a hypothetical: enabling Pages on a branch created
       * seconds earlier in the same publish returned 500 on a repository
       * that was serving from that branch a moment later.
       *
       * This is the last call of a publish. Everything is committed by the
       * time it runs, so throwing here reports a publish that succeeded as
       * one that failed, and the remedy a reader reaches for -- publish
       * again -- is the thing that already worked. So: read the state back,
       * and believe that over the status code. If Pages is live on the
       * branch we asked for, the step is done however it answered.
       */
      if (e instanceof GitHubError) {
        try {
          const live = await this.getPages();
          if (live.source?.branch === branch) return live;
        } catch {
          // Pages genuinely is not set up; the original error is the honest
          // one to raise, not whatever the second call said about it.
        }
      }
      throw e;
    }
  }

  async getPages(): Promise<PagesInfo> {
    return this.request<PagesInfo>(
      "GET",
      `/repos/${this.config.owner}/${this.config.repo}/pages`,
    );
  }

  // -- the commit itself ---------------------------------------------------

  async getRef(branch: string): Promise<string | null> {
    try {
      const ref = await this.request<{ object: { sha: string } }>(
        "GET",
        `/repos/${this.config.owner}/${this.config.repo}/git/ref/heads/${branch}`,
      );
      return ref.object.sha;
    } catch (e) {
      if (e instanceof GitHubError && e.status === 404) return null;
      throw e;
    }
  }

  /** Uploads one binary file and returns its blob SHA. */
  private async createBlob(content: ArrayBuffer): Promise<string> {
    const blob = await this.request<{ sha: string }>(
      "POST",
      `/repos/${this.config.owner}/${this.config.repo}/git/blobs`,
      { content: arrayBufferToBase64(content), encoding: "base64" },
    );
    return blob.sha;
  }

  /**
   * Uploads a text file and returns its blob sha.
   *
   * `utf-8` rather than base64, which the blobs API takes directly: the
   * content goes up as the string it already is, with no encoding step to
   * get wrong and a third less to send.
   */
  private async createTextBlob(content: string): Promise<string> {
    const blob = await this.request<{ sha: string }>(
      "POST",
      `/repos/${this.config.owner}/${this.config.repo}/git/blobs`,
      { content, encoding: "utf-8" },
    );
    return blob.sha;
  }

  /**
   * Commits `files` as the complete contents of this publish's area of
   * `branch`, and leaves the rest of the branch as it was.
   *
   * **The area is the root unless `area` says otherwise**, and within it the
   * rule has not changed: whatever this build did not produce is deleted, so
   * a note deleted in the vault disappears from the site without anyone
   * tracking deletions. What changed is that the area can be smaller than
   * the branch, and that a folder inside it claimed by another publish is
   * never touched -- see `treePlan.ts`. With no other publish on the branch
   * the result is exactly the tree this used to build from scratch.
   *
   * **The commit is made on top of the current tree** (`base_tree`), naming
   * only the files written and the files to delete. A path the listing did
   * not cover is therefore kept rather than lost, which is the safe way for
   * a listing to be wrong. The listing must still be complete, because a
   * claim it missed is a folder whose files would be deleted. A branch too
   * big for one listing is listed folder by folder (`walkTree`); only one
   * that cannot be listed whole even so stops the publish, before anything
   * is written.
   *
   * **Every file's content goes up as its own blob, and the tree carries
   * nothing but shas.** Text used to travel inline in the tree request
   * instead, which let GitHub create the blobs server side and cost one
   * request for the whole site rather than one per file. That is a fine
   * trade right up to the point where it stops working, and it stops working
   * without warning: a page carries the client script inlined, so it is
   * around 150 KB whatever the note says, and a vault published whole turns
   * into a tree request of tens of megabytes. Measured on a 231-page vault:
   * roughly 36 MB in one POST, answered with
   * `400 Problems parsing JSON` -- an error that says nothing about size and
   * sends you looking for a malformed character instead.
   *
   * One blob per file has no such cliff: each request carries one file, so
   * the only limit that can be reached is the one on a single file, which
   * `assetSkipReason` already enforces before anything is read. The cost is
   * a request per *changed* file -- `diffAgainstManifest` points unchanged
   * ones at the blobs the branch already holds, so a publish after a small
   * edit still sends almost nothing.
   */
  async commitFiles(options: {
    branch: string;
    message: string;
    /** Paths relative to the area. */
    files: PublishFile[];
    /**
     * The folder of the site this publish owns, `""` or omitted for the
     * root. Every file path is placed inside it.
     */
    area?: string;
    /** Ref the new commit must descend from; a mismatch means someone else
     * published in the meantime. Omit to descend from the branch's current
     * tip. */
    expectedHeadSha?: string | null;
    /**
     * For a publish into a folder: make sure the branch has a `.nojekyll` at
     * its root, which is the only place Pages reads it.
     *
     * Added only when the branch holds nothing outside this area. Anything
     * else at the root is somebody else's site, and if it has no
     * `.nojekyll` it may be a Jekyll site on purpose, which one file would
     * quietly stop building. That case is reported as `"missing"` instead.
     */
    ensureRootNojekyll?: boolean;
    /**
     * Publish into a folder that holds files no publish to it put there,
     * deleting them. Only after somebody has been asked: without it that
     * case is a `FolderTakenError` and nothing is committed.
     */
    takeOver?: boolean;
    /**
     * The area's manifest names another publish, so its files are that
     * publish's and are refused like any others this one did not put there.
     */
    ownedByAnother?: boolean;
    /**
     * Called as each file's content is uploaded.
     *
     * A publish of a whole vault uploads one blob per changed file, in order,
     * and a few hundred of those is a minute of a progress bar that is not
     * moving otherwise. The caller is the only thing that knows how to tell
     * anyone, so it is told rather than guessed at.
     */
    onProgress?: (done: number, total: number, path: string) => void;
  }): Promise<CommitResult> {
    const { branch, message, files } = options;
    const area = normalizeArea(options.area);
    const base = `/repos/${this.config.owner}/${this.config.repo}`;

    const headSha = await this.getRef(branch);
    if (
      options.expectedHeadSha !== undefined &&
      options.expectedHeadSha !== headSha
    ) {
      throw new BranchMovedError(
        `${branch} moved since this publish was prepared (expected ${options.expectedHeadSha ?? "no branch"}, found ${headSha ?? "no branch"}). Someone else may have published.`,
      );
    }

    // What is on the branch now, and so what this publish may delete and
    // what it must leave alone. Decided before a single blob is sent, so a
    // refusal costs nothing.
    const written = files.map((file) => inArea(area, file.path));
    let baseTree: string | null = null;
    let plan: AreaPlan = { deletions: [], claims: [], intrusions: [], foreign: [] };
    let otherPublishes: string[] = [];
    // Only for a folder: a publish at the root writes its own `.nojekyll`.
    const wantsNojekyll = Boolean(options.ensureRootNojekyll && area);
    let nojekyll: CommitResult["nojekyll"] = wantsNojekyll ? "added" : undefined;
    if (headSha) {
      const listing = await this.listTree(headSha);
      if (listing.truncated) {
        throw new Error(
          `A folder on ${branch} holds more files than GitHub will list in one ` +
            "answer, even listed on its own, so this publish cannot tell which of " +
            "them belong to another publish. Nothing was committed.",
        );
      }
      baseTree = listing.treeSha;
      const paths = [...listing.blobs.keys()];
      plan = planArea(paths, area, written, options.ownedByAnother);
      otherPublishes = findPublishes(paths).filter((folder) => !isWithin(folder, area));
      if (wantsNojekyll) {
        nojekyll = listing.blobs.has(".nojekyll")
          ? "present"
          : paths.some((path) => !isWithin(path, area))
            ? "missing"
            : "added";
      }
      if (plan.foreign.length && !options.takeOver) {
        throw new FolderTakenError(area, plan.foreign);
      }
      if (plan.intrusions.length) {
        const { claims, intrusions } = plan;
        const owners = claims
          .filter((claim) => intrusions.some((path) => isWithin(path, claim)))
          .map((claim) => `${claim}/`)
          .join(", ");
        const shown = intrusions.slice(0, 10).join(", ");
        const more = intrusions.length > 10 ? `, and ${intrusions.length - 10} more` : "";
        throw new Error(
          `this publish would overwrite files another publish put in ${owners}: ` +
            `${shown}${more}. Nothing was committed.`,
        );
      }
    }

    const tree: TreeEntry[] = [];
    // What is actually sent, which is what a progress count has to be about:
    // a file the branch already holds costs no request at all.
    const uploads = files.filter((file) => !file.existingSha).length;
    let uploaded = 0;

    for (const [index, file] of files.entries()) {
      const path = written[index];
      if (!file.existingSha) {
        options.onProgress?.(uploaded, uploads, file.path);
        uploaded++;
      }
      const sha = file.existingSha
        ? file.existingSha
        : typeof file.content === "string"
          ? await this.createTextBlob(file.content)
          : await this.createBlob(file.content);
      tree.push({ path, mode: FILE_MODE, type: "blob", sha });
    }
    if (nojekyll === "added") {
      tree.push({ path: ".nojekyll", mode: FILE_MODE, type: "blob", sha: await this.createTextBlob("") });
    }
    // A null sha is how the trees API deletes a path from the base tree.
    for (const path of plan.deletions) {
      tree.push({ path, mode: FILE_MODE, type: "blob", sha: null });
    }

    const created = await this.request<{ sha: string }>("POST", `${base}/git/trees`, {
      ...(baseTree ? { base_tree: baseTree } : {}),
      tree,
    });

    const identity = await this.commitIdentity();
    const commit = await this.request<{ sha: string }>("POST", `${base}/git/commits`, {
      message,
      tree: created.sha,
      parents: headSha ? [headSha] : [],
      author: identity,
      committer: identity,
    });

    if (headSha) {
      await this.request("PATCH", `${base}/git/refs/heads/${branch}`, {
        sha: commit.sha,
        // No force: a rejection here means a concurrent publish, which the
        // caller should surface rather than overwrite.
        force: false,
      });
    } else {
      await this.request("POST", `${base}/git/refs`, {
        ref: `refs/heads/${branch}`,
        sha: commit.sha,
      });
    }

    return {
      commitSha: commit.sha,
      treeSha: created.sha,
      previousSha: headSha,
      deleted: plan.deletions.length,
      leftAlone: plan.claims,
      otherPublishes,
      ...(nojekyll ? { nojekyll } : {}),
    };
  }

  /**
   * Every file in a commit's tree, path to blob sha, and whether GitHub cut
   * the listing short.
   *
   * Kept per commit: a commit's tree never changes, so the listing the
   * incremental diff read and the one the commit plans its deletions from
   * are the same answer, and the second costs no request.
   */
  private readonly listings = new Map<string, TreeListing>();

  private async listTree(commitSha: string): Promise<TreeListing> {
    const cached = this.listings.get(commitSha);
    if (cached) return cached;

    const base = `/repos/${this.config.owner}/${this.config.repo}`;
    const commit = await this.request<{ tree: { sha: string } }>(
      "GET",
      `${base}/git/commits/${commitSha}`,
    );
    const blobs = new Map<string, string>();
    const complete = await this.walkTree(commit.tree.sha, "", blobs);
    const listing = { treeSha: commit.tree.sha, blobs, truncated: !complete };
    this.listings.set(commitSha, listing);
    return listing;
  }

  /**
   * Every file under one tree, added to `blobs` with `prefix` in front.
   * Answers whether the listing is complete.
   *
   * One recursive request when GitHub will answer it whole, which is every
   * site but the largest: it stops at about 100,000 entries or 7 MB and says
   * `truncated`. Then this level is listed on its own and each folder in it
   * is walked the same way, so only a folder too big to list whole is split
   * again. Incomplete only when a single folder holds more entries than
   * GitHub lists at once, which nothing here can get around.
   *
   * A truncated listing used to be harmless -- a missing file was only
   * uploaded again -- but a commit now decides what to delete from it, so a
   * large site would otherwise not publish at all.
   */
  private async walkTree(
    treeSha: string,
    prefix: string,
    blobs: Map<string, string>,
  ): Promise<boolean> {
    type Listing = { tree: { path: string; type: string; sha: string }[]; truncated?: boolean };
    const base = `/repos/${this.config.owner}/${this.config.repo}`;
    const add = (listing: Listing) => {
      for (const entry of listing.tree) {
        if (entry.type === "blob") blobs.set(`${prefix}${entry.path}`, entry.sha);
      }
    };

    const whole = await this.request<Listing>("GET", `${base}/git/trees/${treeSha}?recursive=1`);
    if (!whole.truncated) {
      add(whole);
      return true;
    }

    const level = await this.request<Listing>("GET", `${base}/git/trees/${treeSha}`);
    add(level);
    let complete = !level.truncated;
    // One folder at a time: a site this size is already near the hourly
    // request budget, and the walk is a few requests next to its uploads.
    for (const entry of level.tree) {
      if (entry.type !== "tree") continue;
      if (!(await this.walkTree(entry.sha, `${prefix}${entry.path}/`, blobs))) complete = false;
    }
    return complete;
  }

  /**
   * Every file in an area of a branch, as path (relative to the area) to
   * blob sha.
   *
   * Used to point a tree entry at bytes the repository already has instead of
   * uploading them again. Returns an empty map for a branch that does not
   * exist yet, which is the first publish.
   */
  async getTreeBlobs(branch: string, area?: string): Promise<Map<string, string>> {
    const folder = normalizeArea(area);
    const head = await this.getRef(branch);
    if (!head) return new Map();

    try {
      // A truncated listing is missing entries, and a missing entry here
      // only means that file gets uploaded again. Correct, just less
      // thrifty. (The commit itself refuses a truncated listing: there a
      // missing entry would be a deletion decided blind.)
      const listing = await this.listTree(head);
      if (!folder) return new Map(listing.blobs);
      const blobs = new Map<string, string>();
      for (const [path, sha] of listing.blobs) {
        if (path.startsWith(`${folder}/`)) blobs.set(path.slice(folder.length + 1), sha);
      }
      return blobs;
    } catch {
      // Losing this costs bandwidth, never correctness: without it every
      // file is simply sent in full.
      return new Map();
    }
  }

  /** Reads one file from a branch, or null when it is not there. */
  async readFile(branch: string, path: string): Promise<string | null> {
    const base = `/repos/${this.config.owner}/${this.config.repo}`;
    try {
      const response = await this.request<{ content?: string; encoding?: string }>(
        "GET",
        // Per segment, not encodeURI: that leaves "%", "#" and "?" alone, so a
        // note called "50% done" produced a malformed request URL.
        `${base}/contents/${encodeUrlPath(path)}?ref=${encodeURIComponent(branch)}`,
      );
      if (!response.content) return null;
      const cleaned = response.content.replace(/\n/g, "");
      // `decodeURIComponent(escape(...))` was the old way to get UTF-8 out of
      // a byte string; `escape` is deprecated and TextDecoder says what this
      // is actually doing.
      const bytes = Uint8Array.from(atob(cleaned), (char) => char.charCodeAt(0));
      return new TextDecoder().decode(bytes);
    } catch {
      return null;
    }
  }

  private viewer: Promise<Viewer> | null = null;

  /**
   * The authenticated user, used to confirm the token and fill in the owner.
   * Asked once per client: a publish asks before it starts and again when it
   * commits, and the answer cannot change in between.
   */
  async getViewer(): Promise<Viewer> {
    if (!this.viewer) {
      const asking = this.request<Viewer>("GET", "/user");
      this.viewer = asking;
      // A failure is not remembered, so a retry asks again.
      asking.catch(() => {
        if (this.viewer === asking) this.viewer = null;
      });
    }
    return this.viewer;
  }

  /**
   * Who a publish commit says made it: the account's login, at its noreply
   * address.
   *
   * Named outright because a commit made through the API without an author
   * gets the account's own email, unless the account has turned on email
   * privacy -- and a publish commit is public as soon as the repository is.
   * The login rather than the profile name, which is often a legal name.
   */
  async commitIdentity(): Promise<{ name: string; email: string }> {
    const viewer = await this.getViewer();
    return { name: viewer.login, email: noreplyAddress(viewer, this.config.apiBase) };
  }

  // -- issues --------------------------------------------------------------

  /**
   * Files one issue and returns it.
   *
   * A label the repository does not have yet is created by GitHub as part of
   * this call, which is what lets a priority label work with no setup step
   * first. A request refused outright over its labels is retried once without
   * them: an issue with no labels is worth a great deal more than no issue,
   * and the caller has a comment in front of someone waiting on it.
   */
  /**
   * Closes one issue, saying why.
   *
   * "completed" for a comment that was resolved, "not_planned" for one that
   * was deleted: the second is a different thing to read on a board, and it
   * is also what stops a later sync counting that issue as done work.
   */
  async closeIssue(
    number: number,
    reason: "completed" | "not_planned",
  ): Promise<void> {
    await this.request("PATCH", `/repos/${this.config.owner}/${this.config.repo}/issues/${number}`, {
      state: "closed",
      state_reason: reason,
    });
  }

  /**
   * One issue as it stands now.
   *
   * `state_reason` comes back with it because closed and done are not the
   * same thing: an issue closed as "not planned" is a decision not to do the
   * work.
   */
  /**
   * One page of the repository's issues, open and closed, newest first.
   *
   * The issues endpoint lists pull requests too; the caller tells them apart
   * by the `pull_request` field, which only they carry.
   */
  async listIssues(page: number): Promise<SharedIssue[]> {
    return this.request<SharedIssue[]>(
      "GET",
      `/repos/${this.config.owner}/${this.config.repo}/issues` +
        `?state=all&per_page=100&sort=created&direction=desc&page=${page}`,
    );
  }

  async getIssue(
    number: number,
  ): Promise<{ state: string; state_reason: string | null }> {
    const issue = await this.request<{ state?: string; state_reason?: string | null }>(
      "GET",
      `/repos/${this.config.owner}/${this.config.repo}/issues/${number}`,
    );
    return { state: issue.state ?? "", state_reason: issue.state_reason ?? null };
  }

  async createIssue(options: {
    title: string;
    body: string;
    labels?: string[];
  }): Promise<IssueInfo> {
    const path = `/repos/${this.config.owner}/${this.config.repo}/issues`;
    const labels = options.labels?.length ? options.labels : undefined;
    const base = { title: options.title, body: options.body };

    try {
      return await this.request<IssueInfo>("POST", path, { ...base, labels });
    } catch (e) {
      if (!labels || !(e instanceof GitHubError) || e.status !== 422) throw e;
      return this.request<IssueInfo>("POST", path, base);
    }
  }
}

export interface CommitResult {
  commitSha: string;
  treeSha: string;
  previousSha: string | null;
  /** How many files on the branch this publish deleted. */
  deleted: number;
  /** Folders inside the area that another publish owns, which were kept. */
  leftAlone: string[];
  /**
   * Every other publish on the branch outside this area, `""` for the root.
   * Not touched; said so that a site folder changed in settings does not
   * leave the old copy behind unnoticed.
   */
  otherPublishes: string[];
  /** What became of `.nojekyll` at the root, when `ensureRootNojekyll` asked. */
  nojekyll?: "present" | "added" | "missing";
}

interface TreeListing {
  treeSha: string;
  blobs: Map<string, string>;
  truncated: boolean;
}

export interface IssueInfo {
  number: number;
  html_url: string;
  title: string;
}

export interface RepoInfo {
  name: string;
  full_name: string;
  private: boolean;
  default_branch: string;
  html_url: string;
}

export interface PagesInfo {
  url: string;
  status: string | null;
  html_url?: string;
  cname?: string | null;
  /**
   * What Pages is actually serving from.
   *
   * Read by `enablePages` to decide whether a failed POST really failed.
   * Optional because only the read answers carry it, and because a stub in
   * a test should not have to invent one to stand in for a response whose
   * branch is beside the point.
   */
  source?: { branch: string; path: string };
}

interface TreeEntry {
  path: string;
  mode: string;
  type: "blob";
  /** Null deletes the path from the base tree. */
  sha: string | null;
}

function parseNumericHeader(
  headers: Record<string, string>,
  name: string,
): number | null {
  // Header casing varies between GitHub.com and Enterprise Server.
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    }
  }
  return null;
}

function parseRate(headers: Record<string, string>): number | null {
  return parseNumericHeader(headers, "x-ratelimit-remaining");
}

/** When the quota refills, as a local time, or null if the header is absent. */
function parseRateReset(headers: Record<string, string>): string | null {
  const seconds = parseNumericHeader(headers, "x-ratelimit-reset");
  if (seconds === null) return null;
  return new Date(seconds * 1000).toLocaleTimeString();
}

/**
 * Chunked so a large attachment cannot blow the argument limit of
 * String.fromCharCode, which a spread of a multi-megabyte array would.
 */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
