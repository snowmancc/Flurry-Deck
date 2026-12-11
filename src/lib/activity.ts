/**
 * Deciding which blocks have news. A block that is printing is "working";
 * once it has been quiet for a while, any output that arrived while it was
 * not on screen makes it "unread" until it is looked at.
 */

export interface Activity {
  /** Output arrived within the last quiet period. */
  working: boolean;
  /** Something happened while the block was not on screen. */
  unread: boolean;
}

export const IDLE: Activity = { working: false, unread: false };

/** How long a block must be quiet before its output counts as finished. */
export const SETTLE_MS = 3000;

export interface TrackerOptions {
  settleMs?: number;
  /** Whether the block is the one on screen right now. */
  isVisible: (blockId: string) => boolean;
  onChange: (blockId: string, activity: Activity) => void;
}

interface Entry {
  activity: Activity;
  timer: ReturnType<typeof setTimeout> | null;
  /** Output arrived while hidden since the block was last looked at. */
  missed: boolean;
}

export class ActivityTracker {
  private entries = new Map<string, Entry>();
  private settleMs: number;

  constructor(private options: TrackerOptions) {
    this.settleMs = options.settleMs ?? SETTLE_MS;
  }

  get(blockId: string): Activity {
    return this.entries.get(blockId)?.activity ?? IDLE;
  }

  /** The block's program printed something. */
  output(blockId: string): void {
    const e = this.entry(blockId);
    if (!this.options.isVisible(blockId)) e.missed = true;
    if (e.timer !== null) clearTimeout(e.timer);
    e.timer = setTimeout(() => this.settled(blockId), this.settleMs);
    this.update(blockId, e, { working: true });
  }

  /** The block's terminal rang its bell: the program wants attention now. */
  bell(blockId: string): void {
    if (this.options.isVisible(blockId)) return;
    this.update(blockId, this.entry(blockId), { unread: true });
  }

  /** The block's program ended. */
  exited(blockId: string): void {
    const e = this.entry(blockId);
    if (e.timer !== null) clearTimeout(e.timer);
    e.timer = null;
    e.missed = false;
    this.update(blockId, e, {
      working: false,
      unread: e.activity.unread || !this.options.isVisible(blockId),
    });
  }

  /** The block came on screen. */
  seen(blockId: string): void {
    const e = this.entries.get(blockId);
    if (!e) return;
    e.missed = false;
    this.update(blockId, e, { unread: false });
  }

  /** The block is gone. */
  forget(blockId: string): void {
    const e = this.entries.get(blockId);
    if (!e) return;
    if (e.timer !== null) clearTimeout(e.timer);
    this.entries.delete(blockId);
  }

  private settled(blockId: string): void {
    const e = this.entries.get(blockId);
    if (!e) return;
    e.timer = null;
    const news = e.missed && !this.options.isVisible(blockId);
    e.missed = false;
    this.update(blockId, e, { working: false, unread: e.activity.unread || news });
  }

  private entry(blockId: string): Entry {
    let e = this.entries.get(blockId);
    if (!e) {
      e = { activity: IDLE, timer: null, missed: false };
      this.entries.set(blockId, e);
    }
    return e;
  }

  private update(blockId: string, e: Entry, change: Partial<Activity>): void {
    const next = { ...e.activity, ...change };
    if (next.working === e.activity.working && next.unread === e.activity.unread) return;
    e.activity = next;
    this.options.onChange(blockId, next);
  }
}
